/**
 * 关注动态「即将发售」同步（GitHub Actions）
 *
 * 流程：
 *   1. 从 Atlas 内部接口取本轮需要刷新的关注对象（按最后尝试时间轮转）；
 *   2. 抓 javdb.com 搜索结果页，按名称解析实体（结果会回传缓存）；
 *   3. 抓实体页作品列表，只保留发售日为今天及以后的条目；
 *   4. 回传快照，由 Worker 写入 follow_upcoming。
 *
 * 抓取方式：官方 App API 已改为原生签名协议（X-JD-*），旧签名客户端登录一律
 * UpgradeRequired，因此改抓允许匿名访问的网页搜索与实体页。
 *
 * 限流：单轮最多 20 个对象，按 5 个一批执行，批间等待 10 秒；
 * 批内串行请求，每次至少间隔 4 秒并带随机抖动；403 由公共模块长退避重试。
 *
 * 环境变量：
 *   ATLAS_RANKING_IMPORT_URL  已有榜单导入地址，用于推导站点 origin
 *   RANKINGS_IMPORT_SECRET    已有内部同步密钥
 *   可选：JAVDB_WEB_BASE（默认 https://javdb.com）、UPCOMING_TARGET_LIMIT
 */
import fs from 'node:fs';
import { entityPath, fetchHtml, parseEntitySearch, parseMovieItems, searchPath } from '../lib/javdb-web.mjs';

const REQUEST_INTERVAL_MS = 4_000;
const GROUP_SIZE = 5;
const GROUP_DELAY_MS = 10_000;

const API_ORIGIN = (() => {
  const raw = process.env.ATLAS_RANKING_IMPORT_URL || '';
  if (!raw) return '';
  try {
    return new URL(raw).origin;
  } catch {
    return '';
  }
})();
const INTERNAL_SECRET = process.env.RANKINGS_IMPORT_SECRET || '';
const TARGET_LIMIT = Math.min(20, Math.max(1, parseInt(process.env.UPCOMING_TARGET_LIMIT || '20', 10) || 20));

const TYPE_MAP = {
  actress: 'actor',
  director: 'director',
  studio: 'maker',
  series: 'series',
};

let lastRequestAt = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shanghaiDate(offsetDays = 0) {
  return new Date(Date.now() + 8 * 3600 * 1000 + offsetDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/** 串行限速：所有网页请求共享同一间隔，避免瞬时并发触发风控 */
async function pace() {
  const wait = lastRequestAt + REQUEST_INTERVAL_MS + Math.random() * 500 - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
}

function normalizeName(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s·・.\-_/（）()【】\[\]]+/g, '');
}

/** 去括号注释、去“系列/シリーズ”后缀等常见差异，供搜索和比对使用 */
function nameVariants(value) {
  const text = String(value || '').normalize('NFKC').trim();
  if (!text) return [];
  const variants = new Set();
  const add = (raw) => {
    const normalized = normalizeName(raw);
    if (normalized) variants.add(normalized);
  };
  const noBrackets = text.replace(/[（(【\[][^）)】\]]*[）)】\]]/g, ' ').trim();
  const noSuffix = (raw) => raw.replace(/(系列|シリーズ|series)$/i, '').trim();
  add(text);
  add(noBrackets);
  add(noSuffix(text));
  add(noSuffix(noBrackets));
  // 别名写法：A / B、A, B、A、B
  for (const part of text.split(/[\/,、;；|]+/)) add(part);
  return [...variants];
}

function bigrams(value) {
  const set = new Set();
  for (let i = 0; i < value.length - 1; i++) set.add(value.slice(i, i + 2));
  return set;
}

/** 名称相似度：完全一致 1；包含关系给高分；其余用二元组 Dice 系数 */
function nameSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length >= 2 && b.length >= 2 && (a.includes(b) || b.includes(a))) {
    return 0.5 + 0.45 * (Math.min(a.length, b.length) / Math.max(a.length, b.length));
  }
  const ga = bigrams(a);
  const gb = bigrams(b);
  if (!ga.size || !gb.size) return 0;
  let shared = 0;
  for (const gram of ga) if (gb.has(gram)) shared++;
  return (2 * shared) / (ga.size + gb.size);
}

function splitNameList(value) {
  if (typeof value === 'string') {
    return value.split(/[,，、;；|]+/).map((part) => part.trim()).filter(Boolean);
  }
  if (Array.isArray(value)) return value.filter((part) => typeof part === 'string');
  return [];
}

/** 搜索结果候选的主名称与别名集合（网页搜索的 title 已包含别名） */
function itemNameSets(item) {
  const primary = new Set();
  const aliases = new Set();
  for (const variant of nameVariants(item?.name)) primary.add(variant);
  for (const raw of [item?.other_name, item?.alias, item?.aliases]) {
    for (const part of splitNameList(raw)) {
      for (const variant of nameVariants(part)) aliases.add(variant);
    }
  }
  return { primary, aliases };
}

function candidateNames(item) {
  const names = [];
  if (typeof item?.name === 'string') names.push(item.name);
  for (const raw of [item?.other_name, item?.alias, item?.aliases]) {
    names.push(...splitNameList(raw));
  }
  return names.filter(Boolean);
}

function candidateLabel(item) {
  return `${candidateNames(item)[0] || '?'}#${item?.id ?? '?'}`;
}

function describeCandidates(items, max = 3) {
  return items.slice(0, max).map(candidateLabel).join(' | ');
}

/**
 * 只用搜索结果里的名称做匹配：精确优先，其次近似且明显领先。
 * 搜索结果 title 已带别名，因此不再额外请求详情页比对。
 */
function pickEntity(items, targetName) {
  const valid = items.filter((item) => item?.id);
  if (valid.length === 0) return null;
  const wanted = nameVariants(targetName);
  const scored = valid
    .map((item) => {
      const { primary, aliases } = itemNameSets(item);
      let score = 0;
      let kind = '';
      for (const want of wanted) {
        for (const candidate of primary) {
          const value = nameSimilarity(want, candidate);
          if (value > score) { score = value; kind = 'primary'; }
        }
        for (const candidate of aliases) {
          // 别名命中略低于同名主条目，避免「同名演员 vs 被合并条目」选错
          const value = nameSimilarity(want, candidate) * 0.97;
          if (value > score) { score = value; kind = 'alias'; }
        }
      }
      return { item, score, kind };
    })
    .sort((a, b) => b.score - a.score);

  const top = scored[0];
  const runnerUp = scored[1];
  if (top.score >= 0.999) return { item: top.item, method: 'exact' };
  if (top.kind === 'alias' && top.score >= 0.96) return { item: top.item, method: 'alias' };
  if (top.score >= 0.7 && (!runnerUp || top.score - runnerUp.score >= 0.08)) {
    return { item: top.item, method: top.kind === 'alias' ? 'alias' : 'fuzzy' };
  }
  return null;
}

/**
 * 搜索词候选：原始名 → 去括号名 → 截断名。
 * JavDB 对超长系列名经常搜不到（如 40+ 字的日文标题），
 * 截断到 18/12 字可命中，再用完整名比对结果，避免误选。
 */
function queryVariants(value) {
  const text = String(value || '').normalize('NFKC').trim();
  if (!text) return [];
  const stripped = text.replace(/[（(【\[][^）)】\]]*[）)】\]]/g, ' ').trim();
  const chars = [...(stripped || text)];
  const variants = [{ keyword: text, truncated: false }];
  if (stripped && stripped !== text) variants.push({ keyword: stripped, truncated: false });
  for (const size of [18, 12]) {
    if (chars.length > size) variants.push({ keyword: chars.slice(0, size).join(''), truncated: true });
  }
  const seen = new Set();
  return variants.filter((item) => {
    if (!item.keyword || seen.has(item.keyword)) return false;
    seen.add(item.keyword);
    return true;
  });
}

async function searchEntities(kind, keyword) {
  await pace();
  const html = await fetchHtml(searchPath(keyword, kind));
  return parseEntitySearch(html, kind);
}

/** 解析关注对象在 JavDB 的实体 ID；返回命中的名称与匹配方式用于日志核对 */
async function resolveEntity(target) {
  const kind = TYPE_MAP[target.entityType];
  if (!kind) throw new Error(`UNSUPPORTED_TYPE: ${target.entityType}`);

  if (target.javdbEntityId) {
    return { id: String(target.javdbEntityId), name: target.name, method: 'cached' };
  }

  let items = [];
  let query = '';
  let lastCandidates = '';
  for (const candidate of queryVariants(target.name)) {
    query = candidate.keyword;
    items = await searchEntities(kind, query);
    if (items.length === 0) continue;
    lastCandidates = describeCandidates(items);

    const picked = pickEntity(items, target.name);
    if (picked) {
      return {
        id: String(picked.item.id),
        name: candidateNames(picked.item)[0] || target.name,
        method: candidate.truncated ? `${picked.method}-truncated` : picked.method,
        query,
        candidateCount: items.length,
      };
    }
  }

  // 系列名在 JavDB 的实体搜索里偶尔搜不到，退回全类型搜索再取 series 维度
  if (kind === 'series') {
    await pace();
    const html = await fetchHtml(searchPath(query || target.name));
    items = parseEntitySearch(html, 'series');
    lastCandidates = describeCandidates(items);
    const picked = pickEntity(items, target.name);
    if (picked) {
      return {
        id: String(picked.item.id),
        name: candidateNames(picked.item)[0] || target.name,
        method: picked.method,
        query: `${target.name} (all)`,
        candidateCount: items.length,
      };
    }
  }

  const reason = [...String(target.name || '').trim()].length < 2 ? '; reason=NAME_TOO_SHORT' : '';
  throw new Error(
    `ENTITY_NOT_FOUND (q=${query}${reason}; candidates=${lastCandidates || 'none'})`
  );
}

async function fetchUpcoming(target, entityId) {
  const kind = TYPE_MAP[target.entityType];
  if (!kind) return [];
  await pace();
  // 实体页按发售日倒序，第一页即可覆盖全部未发售作品
  const html = await fetchHtml(entityPath(kind, entityId));
  const today = shanghaiDate();

  return parseMovieItems(html)
    .map((movie) => ({
      code: movie.code,
      title: movie.title || movie.code,
      cover: movie.cover || undefined,
      releaseDate: movie.releaseDate,
    }))
    .filter((movie) => (
      movie.code
      && /^\d{4}-\d{2}-\d{2}$/.test(movie.releaseDate)
      && movie.releaseDate >= today
    ));
}

async function readJson(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${response.status}: invalid JSON response`);
  }
}

async function atlasRequest(path, init = {}) {
  const response = await fetch(`${API_ORIGIN}${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'x-rankings-secret': INTERNAL_SECRET,
      'user-agent': 'Atlas-Follow-Sync/1.0',
      ...(init.headers || {}),
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error(`Atlas API HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
  }
  const payload = await readJson(response);
  if (!payload.success) {
    throw new Error(`Atlas API: ${payload.error?.code || 'ERROR'} ${payload.error?.message || ''}`);
  }
  return payload.data;
}

async function postImport(targets) {
  const body = JSON.stringify({ fetchedAt: Date.now(), targets });
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await atlasRequest('/api/internal/follows/upcoming/import', { method: 'POST', body });
    } catch (err) {
      lastError = err;
      if (attempt === 0) await sleep(5_000);
    }
  }
  throw lastError;
}

async function main() {
  if (!API_ORIGIN || !INTERNAL_SECRET) {
    console.error('Missing ATLAS_RANKING_IMPORT_URL or RANKINGS_IMPORT_SECRET');
    process.exit(1);
  }

  const data = await atlasRequest(`/api/internal/follows/upcoming/targets?limit=${TARGET_LIMIT}`);
  const targets = Array.isArray(data.targets) ? data.targets : [];
  if (targets.length === 0) {
    console.log('No followed targets due for upcoming sync.');
    return;
  }

  console.log(`Syncing ${targets.length} followed target(s).`);

  const results = [];
  let fetchedWorks = 0;

  // 20 个对象拆成 4 批，每批 5 个；批内串行限速，批间固定等待 10 秒
  for (let groupStart = 0; groupStart < targets.length; groupStart += GROUP_SIZE) {
    const group = targets.slice(groupStart, groupStart + GROUP_SIZE);
    for (const target of group) {
      try {
        let entity;
        let works;
        try {
          entity = await resolveEntity(target);
          works = await fetchUpcoming(target, entity.id);
        } catch (err) {
          // 缓存的实体 ID 可能已失效：清掉缓存重新解析一次
          if (!target.javdbEntityId) throw err;
          entity = await resolveEntity({ ...target, javdbEntityId: undefined });
          works = await fetchUpcoming(target, entity.id);
        }
        fetchedWorks += works.length;
        results.push({
          watchKey: target.watchKey,
          entityType: target.entityType,
          ok: true,
          name: target.name,
          resolvedName: entity.name,
          javdbEntityId: entity.id,
          works,
        });
        console.log(
          `${target.watchKey} (${target.name}): matched "${entity.name}" [${entity.method}] ` +
          `via "${entity.query || '-'}" -> ${works.length} upcoming work(s)`
        );
      } catch (err) {
        const error = String(err?.message || err).slice(0, 300);
        results.push({
          watchKey: target.watchKey,
          entityType: target.entityType,
          ok: false,
          name: target.name,
          error,
        });
        console.warn(`${target.watchKey} (${target.name}): failed (${error})`);
      }
    }

    if (groupStart + GROUP_SIZE < targets.length) {
      console.log(`Waiting ${GROUP_DELAY_MS / 1000}s before next group...`);
      await sleep(GROUP_DELAY_MS);
    }
  }

  const imported = await postImport(results);
  const failed = results.filter((item) => !item.ok).length;
  console.log(`Import done: works=${imported.works ?? fetchedWorks} failed=${failed}`);

  if (process.env.GITHUB_STEP_SUMMARY) {
    const failures = results.filter((item) => !item.ok);
    const lines = [
      '## Follow upcoming sync',
      '',
      `- Targets: ${results.length}`,
      `- Upcoming works: ${imported.works ?? fetchedWorks}`,
      `- Failed: ${failed}`,
    ];
    if (failures.length > 0) {
      lines.push('', '### Failed targets', '');
      for (const item of failures) {
        lines.push(`- \`${item.watchKey}\` ${item.name || ''}: ${item.error || 'unknown error'}`);
      }
    }
    lines.push('');
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n'));
  }

  // 单个对象失败交给退避重试；只有全部失败才让 workflow 变红，避免偶发抖动刷失败记录
  if (failed === results.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error('Upcoming sync failed:', err);
  process.exit(1);
});
