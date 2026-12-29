/**
 * 本地库 JAV 预览图按需回源。
 *
 * 旧记录 content_data 没有 sampleImages 时，搜索/查看详情链路抓一次 JavBus 详情页补写；
 * 字段已有值（含空数组，代表已回源确认无图）直接读本地，不再访问外部站点。
 */
import { inspectJavCode } from '@codeseek/shared/utils';
import { fetchJavbusDetailHtml, parseJavSampleImages } from './jav-utils';

/** 回源只取预览图，超时压低到 8 秒，避免本地命中的搜索/详情请求被源站拖太久 */
const SAMPLE_BACKFILL_TIMEOUT_MS = 8000;

function parseContent(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * 确保本地库 JAV 记录已有可用的预览图列表。
 *
 * 返回值：
 * - 本地已有预览图 → 直接返回本地列表（不访问 JavBus）；
 * - 本地缺失 → 回源解析并写回 content_data，返回新图片列表；
 * - 本地已确认无图 / 回源失败 / 记录不存在 → undefined。
 */
export async function ensureJavSampleImages(
  db: D1Database,
  rawCode: string
): Promise<string[] | undefined> {
  const info = inspectJavCode(rawCode);
  if (!info.recognized) return undefined;
  const code = info.code;
  const dedupKey = `jav:${code}`;

  const row = await db
    .prepare(
      `SELECT content_data FROM data_records
       WHERE record_type = 'jav' AND dedup_key = ? LIMIT 1`
    )
    .bind(dedupKey)
    .first<{ content_data: string | null }>();
  if (!row) return undefined;

  const content = parseContent(row.content_data);
  if (Array.isArray(content.sampleImages)) {
    const local = content.sampleImages.filter(
      (v): v is string => typeof v === 'string' && v.trim() !== ''
    );
    return local.length > 0 ? local : undefined;
  }

  let fetched: Awaited<ReturnType<typeof fetchJavbusDetailHtml>>;
  try {
    fetched = await fetchJavbusDetailHtml(code, SAMPLE_BACKFILL_TIMEOUT_MS);
  } catch (err) {
    console.error('[jav-sample] fetch detail failed:', err);
    return undefined;
  }
  if (!fetched.ok) {
    // 暂时失败不落库：下次查看还能重试，源站抖动的短时负缓存由 fetch 层负责
    return undefined;
  }

  const images = parseJavSampleImages(fetched.html);
  try {
    // 只改 sampleImages 字段：json_set 避免整段覆盖 content_data 时冲掉并发写入的其他元数据。
    // 空数组也要写入，用于标记该记录已回源确认无图，避免每次查看都重复抓取。
    await db
      .prepare(
        `UPDATE data_records
            SET content_data = json_set(
              CASE WHEN json_valid(content_data) THEN content_data ELSE '{}' END,
              '$.sampleImages', json(?)
            )
          WHERE record_type = 'jav' AND dedup_key = ?`
      )
      .bind(JSON.stringify(images), dedupKey)
      .run();
  } catch (err) {
    console.error('[jav-sample] persist sampleImages failed:', err);
  }

  return images.length > 0 ? images : undefined;
}
