# Atlas 全局功能审计与优化方案（2026-12-01）

> 基线：`main @ efb1d7d`（`feat: extend follow tracking to Bangumi anime and TMDB TV series`）
> 方法：静态代码审查 + 结构统计。未读取生产 D1 数据，未做压测、未复现反爬；涉及成本与延迟的结论均由代码路径推导。
> 关联文档：`docs/project-review-2026-11-10.md`、`docs/code-review-issues-2026-11-18.md`。
> 这两份中的大量问题已修复。**本文只列当前仍成立的问题**，已修复项见附录，避免重复投入。

---

## 一、结论先行

### 1.1 最该做的五件事（按收益 / 成本排序）

| 优先级 | 事项 | 为什么现在做 | 证据 |
|---|---|---|---|
| P0 | 聚合搜索「刷新」必须真正绕过缓存，并打通失败语义 | 用户点击刷新后 10 分钟内仍拿到旧结果/旧失败，直接伤搜索信任；两处改动可一起做 | `backend/src/routes/search.ts:124-150`、`frontend/src/components/search/SearchWorkspace.tsx:167-173` |
| P0 | 统一错误契约：返回 `errorId`，把 `errorKinds` 真正落地 | 当前用户只能看到「搜索失败」；后端已把错误写入 `system_errors` 却不回传编号，反馈无法定位 | `backend/src/index.ts:150-168`、`backend/src/services/search-provider.ts:51-57` |
| P1 | 测试进入 CI，并补核心链路集成测试 | 28+40 个测试全在本机跑；搜索、认证、限流、缓存四大链路零集成覆盖，任何重构都没有安全网 | `.github/workflows/backend-deploy.yml:39-47`、`backend/vitest.config.ts:1-5` |
| P1 | 后端分层收口 + 拆 5 个超大文件 | 145 处路由内联 SQL 让接口不可单测；单文件千行导致回归成本高 | 见 2.5、2.6 |
| P1 | 前端先砍包体与长列表，不先做视觉改版 | i18n 三语全量进主包（原始约 696KB），是当前最确定的首屏成本 | `frontend/src/i18n/index.ts:11-13,31` |

**最短路径判断**：不要先做「全面 UI 改版」再补测试。先修搜索信任 + 建立 CI 测试门禁（第 1 批），再做分层与体验（第 2、3 批），最后才是新功能（第 4 批）。否则每次改动都在没有回归保护的情况下扩大风险。

### 1.2 当前规模

| 模块 | 规模 | 说明 |
|---|---|---|
| `backend/src` | 28 个路由文件、约 60 个 service、5 个 Provider、13 个 repository | 单 Worker：Hono + D1 + R2 |
| `frontend/src` | 69 个页面、108 个组件、19 个 `components/ui` 原语 | React 19 + Vite + TanStack Query + Zustand + i18next |
| `packages/shared` | 前后端共享类型 / zod schema | 修改即契约变更 |
| `database/migrations` | `0001`–`0010` | 其中 `0010` 为 FTS5 本地库搜索 |
| 测试 | 后端 28 个、前端 40 个 | 全部为单元/组件级，无集成、无 E2E |
| 国际化 | 三语各 3755 个 key，完全对齐 | 已用脚本逐 key 比对验证 |

### 1.3 已修复、不要重复做（摘要）

社区写限流、`contentData` 结构化校验、搜索缓存键含用户/子模式/禁用源/版本号、数据生命周期清理、搜索落库写放大、`warn_author` 处置闭环、Service Worker 缓存白名单、路由懒加载与手动分包。详见附录。

---

## 二、功能优化（现有功能，先修正确性）

### O1 · 聚合搜索的「刷新」按钮不绕过缓存（P0）

**现状**：搜索响应缓存 10 分钟，缓存键由类别、关键词、页码、子模式、用户、禁用源、源版本、结构版本组成（`backend/src/routes/search.ts:124-150`），但**没有刷新旁路参数**。前端刷新按钮直接再次调用 `handleSearch`（`frontend/src/components/search/SearchWorkspace.tsx:167-173`），因此点击后仍命中同一条边缘缓存；`refresh=1` 只在 JAV 详情、榜单、女优、题材推荐里实现（`frontend/src/hooks/useJavSearchFlow.ts:4`）。

**影响**：某个源刚才超时，用户点刷新仍看到「源不可用」，会认为是产品坏了。

**方案**：
- 在 `schemas.search.search` 增加 `refresh?: boolean`，缓存键追加 `&r=1`，并在命中判断前跳过 `cache.match`，写回时刷新 TTL。
- 前端刷新动作传 `refresh: true`；普通翻页与关键词变化不带。

**验收**：同一关键词 10 分钟内首次 MISS、第二次 HIT、点刷新后 MISS 且源状态更新。

---

### O2 · 失败语义契约只落地了 JAV 一半（P0）

**现状**：
- 后端结果基类声明了 `errors` 与 `errorKinds`（`backend/src/services/search-provider.ts:42-58`），但 5 个 Provider **没有任何一个写入 `errorKinds`**。
- 前端只有 JAV 使用 `searchErrorKind` 区分「源不可用 / 未找到」（`frontend/src/hooks/useSearchFlow.ts:165-175`）；动漫/影视/漫画/小说仅按 `errors` 文案渲染 Notice。
- 当所有源都失败且 `total=0` 时，统一弹「无相关资源」（`useSearchFlow.ts:251-259`），与真正的「无结果」不可区分。

**影响**：源故障被用户理解为「这个站没有资源」，是聚合搜索最伤信任的一类错误。

**方案**：
- 各 Provider 在捕获源错误时同时写 `errors[source]` 与 `errorKinds[source]`（复用 `classifySearchError`，`backend/src/utils/error.ts:47-53`）。
- 前端面板按 `errorKinds` 选择提示：`SOURCE_UNAVAILABLE` → 「N 个源暂时不可用，已有 M 个源返回结果」+ 重试；`NOT_FOUND` → 「无结果」。
- 部分成功时保留结果，不弹全失败提示。

**验收**：模拟 2/5 源超时时显示「2 个源不可用」且结果仍展示；全部超时时不显示「无结果」。

---

### O3 · 错误不可追溯：`errorId` 只落库不返回（P0）

**现状**：`app.onError` 生成 `errorId` 写入 `system_errors`，但响应体只有 `{code:'SERVER_ERROR', message:'服务器内部错误'}`（`backend/src/index.ts:150-168`）。用户截图反馈时无法与日志对应。

**方案**：
- 响应增加 `errorId`（不暴露堆栈）；前端错误提示展示可复制的短编号，并在一键反馈时带上 `errorId + path + method`。
- 管理员观测页支持按 `errorId` 检索（`system_errors` 已有该列）。

**验收**：制造一次 500，前端 Toast 可见编号，后台观测页能按编号查到同一条记录。

---

### O4 · 三个内容类别缺少排序/筛选（P1）

**现状**：动漫与影视的分组视图已支持按做种数/日期/大小排序与画质筛选（`frontend/src/components/search/AnimeGroupedView.tsx:141-159`、`MovieGroupedView.tsx:47,135-148`）；JAV 组件内没有任何排序实现（全目录无 `sortBy`），小说与漫画也没有。

**方案**：抽 `ResultSortFilterBar`，统一四个类别的排序/筛选语义；JAV 磁力列表至少补「做种数 / 大小 / 发布日期」。

**验收**：五类搜索结果的排序控件行为一致，刷新与翻页保持排序参数。

---

### O5 · 前端服务端状态双轨（P1）

**现状**：`useQuery` 只出现在 6 个 hook（收藏、通知、关注、历史、源、本地库搜索），其余 7 个 hook 仍手写 `useState + useEffect + apiClient`（`useSearchFlow`、`useJavDetail`、`useJavSearchFlow`、`useJavTop250`、`useJavRankings`、`useSearchSuggestions`、`useActresses`）。

**影响**：loading/error/重试/去重策略各写一套；同数据在不同页面不能共享缓存，返回列表会重复请求。

**方案（分步，不追求一次改完）**：
1. 榜单、女优、Top250 先迁到 `useQuery`（无跨页写操作，风险低）。
2. 搜索主流程保留状态机（有请求序号与内联详情优先级），但把 `fetch` 抽成 `searchApi` 的可复用 mutation，避免各 hook 重复拼 URL。
3. 新增服务端数据时一律走 `hooks/*Query.ts`，在评审清单里拦截。

**验收**：同一榜单在搜索页与发现页 5 分钟内共享缓存；返回页面不重复请求。

---

### O6 · 后端分层与超大文件（P1）

**现状**：
- 路由层仍有 **145 处** `DB.prepare`，集中在 `config.ts`(26)、`user.ts`(33)、`data-storage.ts`(18)、`feedback.ts`(16)、`follows.ts`(12)、`notifications.ts`(10)，违反「SQL 只允许出现在 repositories」。
- 超大文件（行数）：

| 文件 | 行数 |
|---|---:|
| `backend/src/repositories/admin-repository.ts` | 1370 |
| `backend/src/routes/admin.ts` | 1237 |
| `backend/src/services/anime-search.ts` | 1078 |
| `backend/src/routes/config.ts` | 888 |
| `backend/src/routes/community.ts` | 876 |
| `backend/src/routes/auth.ts` | 862 |
| `backend/src/routes/data-storage.ts` | 834 |
| `frontend/src/components/sources/SourceManagementPage.tsx` | 1212 |
| `frontend/src/components/search/SourceBoard.tsx` | 1075 |
| `frontend/src/pages/admin/ConfigTab.tsx` | 915 |
| `frontend/src/pages/dashboard/FavoritesHistoryManager.tsx` | 881 |
| `frontend/src/pages/dashboard/SettingsManager.tsx` | 822 |
| `frontend/src/pages/community/PostDetail.tsx` | 783 |

**方案**：按主题把内联 SQL 迁到 repository（先 `user.ts`、`config.ts`、`notifications.ts`，这三处最容易写测试）；`admin.ts` 按「用户 / 社区 / 系统」拆子路由；`SourceBoard` 与 `SourceManagementPage` 先抽数据层 hook，再拆展示。

**验收**：路由内 `DB.prepare` 归零；新增/修改接口只改 repository；拆分后相关页面行数低于 400。

---

### O7 · 文档漂移（P2）

`AGENTS.md` 写「D1 迁移编号已排到 0007」，实际已到 `0010`；`docs/` 下两份旧审查仍被当作现状引用。建议在 AGENTS 常见坑里改为「以 `database/migrations` 实际文件为准」，并在旧文档顶部加「历史文档」标记。

---

## 三、功能增强（不新增数据模型）

| 编号 | 增强项 | 现状证据 | 价值 |
|---|---|---|---|
| E1 | 五类结果统一排序/筛选栏 | 仅动漫/影视有（见 O4） | 降低跨类别认知成本 |
| E2 | 源健康接入搜索决策 | `backend/src/services/source-health.ts:4` 明确「只展示，不自动禁用」 | 减少把请求浪费在持续故障的源上 |
| E3 | 榜单排名变化与历史趋势 | 后端全库无 `previous_rank / rank_change` 命中 | 榜单从「一次性列表」变成可回看的产品 |
| E4 | 部分成功可视化 | 见 O2 | 让用户知道「不是没资源，是某个源坏了」 |
| E5 | 通知频率与静默时段 | `notification_settings` 只有 `email_hide_details`（`database/migrations/0005_system_notifications.sql:96-101`） | 降低邮件/提醒噪音，提升留存 |
| E6 | 收藏合集/自定义分组 | 本地库 schema 无 collection/folder 结构 | 收藏量大后仍可管理 |
| E7 | 高频搜索一键转订阅 | 关注仅覆盖实体（`follow_targets` 视图按 `watch_key` 归类，`0005:260-265`） | 把「反复搜」变成「被动收」，依赖 N2 |

**不建议**把 E2 做成「自动禁用系统源」：源是否可用受地域、反爬、时段影响，自动禁用会误伤；先做「降权 + 在结果里标注」，并保留管理员开关。

---

## 四、新功能建议

### N1 · Web Push 即时通知（推荐，成本中）

- **问题**：关注新作检测跑在 `*/30` cron，站内通知 + 邮件摘要都有，但用户关掉页面后没有任何即时提醒；PWA 的 Service Worker 没有 `push` / `notificationclick` 监听（前端全库无 `pushManager` / `VAPID` 命中）。
- **为什么现在**：订阅、通知收件箱、邮件、PWA 安装引导都已存在，缺的只是最后一公里。
- **代价**：VAPID 密钥、`push_subscriptions` 表、`sw.js` 推送处理、权限引导。
- **风险**：iOS 需「添加到主屏幕」后才支持；必须提供按类型的开关，避免变成骚扰。

### N2 · 关键词 / 系列 / 制作商订阅（推荐，成本中）

- **问题**：当前关注只支持实体（女优/作品/Bangumi/TMDB 剧集，见最近提交），用户对「某个系列/制作商/关键词」只能反复搜索。
- **为什么现在**：`data_records` 已按 dedup key 持续累积，通知与去重基础设施已跑通，新增维度主要是匹配 + 去重键。
- **代价**：订阅表、匹配 cron、频率上限；复用现有 `emitNotification` 的 dedup。
- **风险**：通知噪音，需要默认只有站内、按天汇总。

### N3 · 榜单公开订阅（RSS / JSON）（可选，成本低）

- **问题**：榜单目前只能在站内看，外部无法订阅。
- **为什么现在**：`routes/rankings.ts` 与快照数据已存在，加只读公开端点即可。
- **风险**：需要限流与缓存，避免被当成免费 API 刷；如果产品目标是站内流量，可不做。

### N4 · 年度/季度报告（可选，成本低-中）

- **问题**：`analytics_events`、收藏、搜索历史已积累足够数据，但没有面向用户的回顾。
- **价值**：分享传播、留存；实现只需聚合查询 + 一个可分享页面。

### 不建议现在做

- **AI 语义搜索 / 自然语言查询**：会引入外部模型成本与不确定性，而当前首要矛盾是搜索源可靠性与失败语义，不是排序智能。
- **自建全文爬虫替代现有源**：合规与运维成本远高于收益，现有「多源聚合 + 本地库」路径更短。

---

## 五、前端 UI 优化

### U1 · 设计系统真正落地（P1）

- 现状：全库 **280 处原生 `<button>`**，只有 13 个文件引用 `components/ui/Button`；共享 `Modal` 没有 `role="dialog"` / `aria-modal` / 焦点陷阱（`frontend/src/components/ui/Modal.tsx:116-170`），而 `ImagePreview`、`NotificationBell` 等自绘弹窗反而有（`ImagePreview.tsx:186-187`）。
- 方案：
  1. `Modal` 补 `role/aria-modal`、初始聚焦、Tab 循环、关闭后焦点归还；这是单点收益最高的一处。
  2. `Button` 增加 `variant/size/loading/iconOnly` 后，按「表单页 → 管理页 → 搜索页」分批替换，不一次性重排样式。
  3. 统一 `Notice` 的 error/warning/info 语义，禁止各面板自绘错误条。

**验收**：键盘可完整操作所有弹窗；新代码评审不再接受自绘主按钮。

### U2 · 结果面板抽象（P1）

动漫（约 29KB）、影视（约 25KB）、小说、漫画四个结果面板各自实现工具栏、分源错误 Notice、空态、分页与排序。建议抽 `ResultPanelShell`（标题/工具区/错误区/列表/分页），各面板只保留差异渲染。收益是错误提示与加载态自动一致，而不是视觉重做。

### U3 · 大页面拆分（P1）

拆分顺序按「使用频率 × 行数」：`FavoritesHistoryManager`（881）→ `SettingsManager`（822）→ `ConfigTab`（915）→ `PostDetail`（783）→ `SourceBoard`（1075）。拆法统一为「页面只做组合，数据在 hook，展示拆区块」，与 `MainSearchPage`（301 行）已完成的模式一致。

### U4 · 三态与提示位置统一（P2）

`components/workbench` 已有 `LoadingBlock / EmptyBlock / Notice`，但不少页面仍用裸 spinner 或 `return null`。规定：列表必须三态齐全；面板级错误放在面板顶部，不弹全局 Toast；只有用户主动动作失败才用 Toast。

### U5 · 移动端与桌面一致性（P2）

移动壳已有底部 Tab、下拉刷新、底部弹层（`Modal` 的拖拽关闭）；建议统一「危险操作二次确认」与「批量操作入口」在移动端的位置，避免管理页在窄屏只能横向滚动。

### U6 · 可访问性基线（P2）

全库 `aria-*` / `role=` 命中仅数十处，与 108 个组件不匹配。先做四件事：弹窗焦点管理、图标按钮补 `aria-label`、表单错误与输入框 `aria-describedby` 关联、可见 focus ring。对比度作为检查项，不做全站视觉改版。

### U7 · 搜索工作台信息层级（P2）

当前工具栏同时承载分源统计、分享、刷新、视图切换、退出（`SearchWorkspace.tsx:159-185`），错误 Notice 与结果区混杂。建议固定为「标题行 → 状态行（源可用数/错误）→ 结果」，把低频动作收进「更多」。

---

## 六、运行流畅度优化

### 前端

| 编号 | 问题 | 证据 | 方案 |
|---|---|---|---|
| F1 | 三语语言包全量同步进主包 | `frontend/src/i18n/index.ts:11-13,31`；`zh-CN 229KB / zh-TW 230KB / en 237KB`，合计约 696KB 原始 JSON | 只同步打包默认语言，其余 `import()` 动态加载；切换语言时加载并缓存；i18next 用 `partialBundled` 或按 namespace 拆 |
| F2 | 包体无预算 | 已有路由懒加载与 `manualChunks`（`App.tsx:27-44`、`vite.config.ts:54-67`），但无体积门禁 | CI 增加 `dist/assets` 体积预算（主包 + 单路由 chunk），超限失败；记录基线 |
| F3 | 长列表未虚拟化 | `LazyMount` 仅用于 2 个文件；收藏/历史/社区列表一次性渲染 | 超过 100 条的列表用虚拟滚动或分页；先做收藏/历史 |
| F4 | 重渲染缺少边界 | 全库 `React.memo` 仅 4 处；搜索页大面板随输入/分页整体重渲染 | 对结果卡片、分源分组做 memo；把搜索状态拆成更小的 selector，避免整个工作台重渲染 |
| F5 | 图片与请求瀑布 | 图片懒加载仅 11 个文件使用；详情常在列表返回后再请求 | 封面统一 `loading=lazy` + 固定宽高占位；hover/进入视口再预取详情 |
| F6 | 输入与筛选卡顿 | 已有防抖/建议，但大列表筛选在渲染期同步计算 | 用 `useDeferredValue` 或 memo 化过滤结果；筛选重计算放到 `useMemo` |

### 后端

| 编号 | 问题 | 证据 | 方案 |
|---|---|---|---|
| B1 | 只有时间预算，没有 D1 查询预算 | `backend/src/utils/search-budget.ts:12-27` 只管外部请求时长 | dev 环境记录单请求 D1 查询数；为搜索与 cron 设查询上限，超限降级；`db.batch` 已用 47 处，继续保持 |
| B2 | 外部源稳定性策略不统一 | JAV 已有错误分类与负缓存（`jav-utils.ts:242-260`），其他源主要靠超时 | 把「超时 / 网络 / 解析失败 / 限流」分类与短负缓存下沉到统一抓取工具；源级熔断 |
| B3 | 缓存一致性 | 缓存键已含源版本（`search.ts:129-145`），但无强制刷新 | 见 O1；把「缓存版本递增」写进功能变更清单 |
| B4 | 可观测性只有错误表 | `system_errors` + 管理观测页已有；无搜索 P95、源成功率、cron 耗时 | 增加轻量指标表或结构化日志：搜索耗时/源命中率/缓存命中率/cron 时长 |
| B5 | 索引与 FTS | `0010` 已有 FTS5，`ANALYZE` 定期执行 | 保持；新增列表查询前先看执行计划，避免全表扫 |

---

## 七、错误提醒优化

### R1 · 统一错误契约（P0）

后端所有错误响应统一为：

```json
{ "success": false, "error": { "code": "SOURCE_UNAVAILABLE", "message": "数据源暂时不可用", "errorId": "uuid", "retryable": true } }
```

- `message` 面向用户、中文；`code` 供前端分支；`errorId` 供反馈；`retryable` 决定是否展示重试。
- `validateBody` 的校验错误继续返回 `VALIDATION_ERROR`，但补 `field` 便于定位输入框。

### R2 · 前端错误映射矩阵（P0）

| 场景 | 现状 | 目标提示 |
|---|---|---|
| 离线 | `apiClient` 抛 i18n 文案（`client.ts:162-164`） | 已有，补「恢复网络后自动重试」 |
| 超时 | `ApiError(408)`（`client.ts:251-253`） | 明确「请求超时」+ 重试 |
| 401 | 静默刷新失败后登出（`client.ts:186-205`） | 提示「登录已过期」，保留当前 URL |
| 403 | 区分「未登录」与「无权限」 | 现在部分接口统一 403，需后端拆分 |
| 429 | 有 `Retry-After` 重试（`client.ts:219-234`） | 展示倒计时，禁用按钮 |
| 5xx | 兜底文案可能带英文 `HTTP error! status`（`client.ts:244`） | 一律用中文兜底 + `errorId` |
| 源不可用 | 只有 JAV 区分（见 O2） | 分源 Notice + 部分成功提示 |
| 无结果 | 与源故障混淆 | 明确「没有找到，换个关键词」 |

### R3 · 清理静默失败（P1）

前端仍有 9 处 `catch(() => {})`（`App.tsx`、`useSearchFlow.ts`、`LoginPage.tsx`、`UsersTab.tsx`、`RolesTab.tsx`、`AnnouncementBar.tsx`、`sourceUsage.ts`、`nativeShell.ts`、`useServiceWorkerUpdate.ts`）。区分两类处理：埋点/统计可以静默但必须打点；用户动作失败必须 Toast 或内联提示。

### R4 · 用户反馈闭环（P2）

错误 Toast / 错误页提供「复制错误编号」与「反馈」入口，预填 `errorId + path`，复用现有反馈接口（`routes/feedback.ts`）。这能把「用户说打不开」变成可检索的一条记录。

---

## 八、测试体系建立

### T1 · 现状

- 后端 28 个测试，全部是纯函数/服务单测；`vitest.config.ts` 明确「仅覆盖纯函数，不启动 Workers 运行时」（`backend/vitest.config.ts:1-5`）。
- 前端 40 个测试（Testing Library + jsdom），覆盖 API 客户端、搜索 hook、收藏、布局、帮助中心等关键点，质量基础不错。
- **缺口**：无路由级集成测试、无 D1/Workers 运行时测试、无 E2E、无覆盖率配置；CI 只跑 `typecheck + lint + build`（`backend-deploy.yml:39-47`），**不跑任何测试**；前端没有 CI 工作流。

### T2 · 分层策略与工具

| 层 | 工具 | 覆盖对象 | 是否需新增依赖 |
|---|---|---|---|
| 单元 | 现有 Vitest | Provider 解析、zod schema、纯工具、i18n 对齐 | 否 |
| 后端集成 | `@cloudflare/vitest-pool-workers` | 路由 + D1 + 缓存 + 限流 + cron | 是（需说明理由） |
| 前端组件 | Vitest + Testing Library + MSW | 搜索流程、错误态、空态、分页 | MSW 需新增 |
| E2E | Playwright | 登录 → 搜索 → 详情 → 收藏 → 社区发帖 5 条冒烟 | 是 |
| 契约 | shared schema 单测 | 前后端共用 zod 与类型 | 否 |

集成测试用真实迁移建库（`0001`–`0010` + 最小 seed），禁止依赖生产 seed；每个用例独立库或事务回滚。

### T3 · 首批必测清单（10 条，按风险排序）

1. 搜索缓存：MISS → HIT → 刷新后 MISS（O1）。
2. 搜索失败语义：部分源超时 / 全部超时 / 真无结果，三种响应结构正确（O2）。
3. 限流边界：并发请求下不得超过配额（现有实现是先读后写，需测出边界）。
4. 认证：401 刷新一次、刷新失败登出、匿名请求不刷新。
5. 社区写限流与 `contentData` 结构校验。
6. 搜索缓存键：源开关、个人源变更后不复用旧缓存。
7. 错误指纹与 `errorId` 落库/回传一致。
8. i18n 三语 key 对齐（现有前端测试可扩展到全部命名空间）。
9. 收藏/历史导入导出的边界（空文件、重复项、非法 JSON）。
10. cron 锁：重叠触发时第二轮跳过。

### T4 · CI 门禁

- PR 流水线：`typecheck`（前后端）→ `lint`（前后端）→ 单元测试 → 后端集成测试 → `build` → E2E 冒烟（可只在主分支或 nightly）。
- 部署流水线在现有 `typecheck/lint/build` 之后、部署之前加 `test` 与集成测试；失败即阻断。
- 前端补一个独立 workflow（当前完全没有）。

### T5 · 质量门槛

- 覆盖率不追求全量数字，先设「改动文件覆盖率」门槛：新增/修改文件不低于 70%，核心链路（搜索、认证、限流、缓存）列为必测。
- 新增测试必须能在 CI 稳定通过；flaky 用例隔离并限期修，不允许长期 skip。

### T6 · 数据与环境

- 集成测试固定最小数据集（分类、2 个源、1 个用户、1 个帖子）。
- 迁移变更必须同时更新测试库初始化；`0001`–`0010` 顺序执行作为回归。
- 禁止在测试中使用生产 seed 或真实外部网络；外部源统一 mock。

---

## 九、实施路线图

| 批次 | 目标 | 范围 | 验收 |
|---|---|---|---|
| 第 1 批 | 修搜索信任 + 建立安全网 | O1、O2、O3、R1、R2；CI 跑测试；搜索缓存与失败语义集成测试 | 刷新真刷新；分源失败可区分；错误编号可查；PR 测试必过 |
| 第 2 批 | 后端可测与可维护 | O6 分层收口；拆 `admin.ts` / `admin-repository.ts` / `anime-search.ts`；首批 10 条测试补齐 | 路由无内联 SQL；核心链路集成覆盖；千行文件降到 5 个以内 |
| 第 3 批 | 前端体验与性能 | F1 i18n 拆分、F2 体积预算、F3 长列表、U1 Modal a11y、U2 结果面板抽象 | 主包显著下降；列表滚动稳定；弹窗键盘可用 |
| 第 4 批 | 增长功能 | N1 Web Push、N2 订阅、E3 榜单趋势（按产品优先级取舍） | 每项独立开关、可灰度、有邮件/站内降级 |

**依赖关系**：第 4 批的推送依赖第 1 批的错误契约（推送失败要有可见状态）；订阅依赖 O6 的通知服务拆分。

---

## 十、附录：旧审计已修复项（避免重复投入）

| 旧问题 | 现状证据 |
|---|---|
| 社区写接口无限流 | 已按动作分级限流，13 处调用（`routes/community.ts:69-115,155-948`） |
| `contentData` 允许 500KB 任意 JSON | 已限 128KB 且按 `postType` 结构校验（`packages/shared/src/schemas/community.ts:17,138-146`） |
| 搜索缓存键未包含源开关 | 已含用户、禁用源、个人/系统源版本、结构版本（`routes/search.ts:129-145`） |
| `rate_limits` / 浏览记录 / `data_records` 只增不减 | 已有数据保留任务（`backend/src/index.ts:304-317`、`services/data-retention.ts`） |
| 搜索落库写放大 | 已改 `db.batch`，`content_data` 不再重复存磁力（`services/data-storage.ts:186-218,874`） |
| `warn_author` 无效 | 已通知作者并计数（`routes/admin.ts:555-563`） |
| Service Worker 缓存错误路径 | 已收敛为白名单，仅 `/api/config/public` SWR（`public/sw.js:15-32`） |
| 首页/路由整包加载 | 已路由懒加载 + `manualChunks`（`frontend/src/App.tsx:27-44`、`vite.config.ts:54-67`） |
| JavBus 失败被当成「未找到」 | 已有失败分类与短负缓存（`services/jav-utils.ts:242-260`） |
| 三语 key 缺失 | 脚本比对 3755 个 key 三语完全一致 |
| 迁移编号记录 | 实际已到 `0010`，`AGENTS.md` 的 `0007` 需更新（见 O7） |

---

## 附：本次审查未覆盖

- 未读取生产 D1 的行数、表大小与慢查询日志，因此「增长/延迟」结论是代码路径推导。
- 未做并发压测，未复现 JavBus / 其他源的反爬行为。
- 未验证 iOS Web Push、Electron 壳与 Capacitor 壳的运行时差异。
- 未逐条复核 `docs/code-review-issues-2026-11-18.md` 中 B/E/F 类全部条目，只复核了与本次结论相关的部分。
