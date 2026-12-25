# 单机 Docker 部署（Node 运行时）

> 适用版本：v1.10.0+  
> 目标形态：单台 Linux 服务器（4C8G / NVMe），Nginx + 若干 Node 进程 + 本地 SQLite + 本地封面目录；Cloudflare Workers 部署路径保持不变，两条路径通过运行入口与配置并存。

---

## 一、与 Workers 部署的关系

| 形态 | 入口 | 数据库 | 封面存储 | 静态资源 |
|---|---|---|---|---|
| Cloudflare Workers | `backend/src/index.ts` + `wrangler.toml` | D1 | R2 | Workers Static Assets |
| Node 单机（本方案） | `backend/src/node/server.ts` | 本地 SQLite 文件（WAL） | 本地目录（默认）或 S3 兼容存储 | Nginx 直接托管 `frontend/dist`，Node 亦可在 `STATIC_DIR` 下兜底 |

- Node 运行时不修改路由、服务与仓储逻辑，只替换运行时绑定：`env.DB` 换成 SQLite 的 D1 兼容层，`env.MEDIA` 换成存储抽象驱动，并补齐 `caches`、`ExecutionContext` 与进程内 Cron。
- `wrangler.toml`、`.github/workflows/backend-deploy.yml` 与 `npm run deploy --workspace=backend` 行为不变。
- 环境变量名与 Workers 的 `[vars]` / Secrets 基本一致，便于同一份配置在两种形态间迁移。

---

## 二、目录与数据卷

| 容器路径 | 说明 |
|---|---|
| `/data/atlas.sqlite3` | SQLite 主库（`-wal` / `-shm` 同目录） |
| `/data/media/` | 本地封面目录（`MEDIA_STORAGE_DRIVER=local` 时使用） |
| `/data/media/covers/...` | 对象 key 原样落盘，路径与 R2 对象 key 保持一致 |
| `/data/media/.meta/` | 对象元数据侧车文件（Nginx 已禁止访问） |
| `/app/frontend/dist` | 前端构建产物（Nginx 与 Node 可选静态托管共用） |
| `/app/backend/dist/server.mjs` | 打包后的 Node 运行时单文件产物（依赖已内联，无需 node_modules） |

持久化统一使用 compose 的命名卷 `atlas_data`；后续外部 rSync 备份该卷即可（见第六节）。

---

## 三、环境变量

完整示例见仓库根 `.env.example`。必填与常用项：

| 变量 | 必填 | 说明 |
|---|---|---|
| `JWT_SECRET` | 是 | 登录令牌签名密钥；缺失时 Node 进程拒绝启动 |
| `SITE_URL` / `FRONTEND_URL` / `BACKEND_URL` | 建议 | 站点对外地址，邮件与 OAuth 回调使用 |
| `MEDIA_PUBLIC_BASE` | 否 | 封面公网前缀；本地驱动由 Nginx 直出时设为 `http(s)://<域名>/media`；留空则由应用直接回传图片字节 |
| `MEDIA_STORAGE_DRIVER` | 否 | `local`（默认）或 `s3` |
| `S3_ENDPOINT` / `S3_REGION` / `S3_BUCKET` / `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` / `S3_FORCE_PATH_STYLE` | `s3` 时必填 | S3 兼容存储配置（AWS S3 / Cloudflare R2 S3 API / MinIO 等） |
| `SCHEDULER_ENABLED` | 否 | 默认 `true`；进程内 Cron 开关 |
| `AUTO_MIGRATE` | 否 | 默认 `true`；启动前自动执行 `database/migrations` |
| `HTTP_PORT` | 否 | compose 对外暴露的 Nginx 端口，默认 `8080` |
| `VITE_PROXY_SERVER` | 否 | 前端站内代理地址构建参数，自托管默认 `/proxy`（同源） |

其他邮件（`RESEND_API_KEY` / `MAILTRAP_*` / `BREVO_API_KEY`）、OAuth、`TMDB_API_KEY`、`VAPID_*` 等配置与 Workers 版相同，填在 `.env` 即可。Cloudflare 邮件绑定（`EMAIL`）与 Workers AI 绑定在 Node 运行时不存在，邮件需配置上述外部服务商；`ENABLE_ALIAS_AI` 在 Node 端默认关闭。

---

## 四、启动与升级

```bash
# 1. 准备环境变量（至少改 JWT_SECRET 与站点地址）
cp .env.example .env
vim .env

# 2. 构建并启动（app 为 Node，nginx 为静态站点与 /media 直出）
docker compose build
docker compose up -d
docker compose ps
docker compose logs -f app

# 3. 仅全新环境执行一次默认业务数据（系统配置 / 搜索源 / 分类 / 标签 / 邮件模板）
#    已调整过数据的环境不要再执行
docker compose exec app node --disable-warning=ExperimentalWarning /app/backend/scripts/seed.mjs
```

- 启动脚本 `backend/scripts/start.mjs` 会先执行未应用的迁移，再启动 HTTP 服务；设置 `AUTO_MIGRATE=false` 可关闭自动迁移。
- 升级：`git pull && docker compose build && docker compose up -d`，启动时自动补齐新迁移。
- 独立迁移：`docker compose run --rm app node --disable-warning=ExperimentalWarning /app/backend/scripts/migrate.mjs`。
- 不经过 Docker 的本地验证：
  ```bash
  npm install
  npm run build --workspace=frontend
  npm run build:node --workspace=backend
  npm run db:migrate:node --workspace=backend -- --db data/atlas.sqlite3
  JWT_SECRET=dev-secret npm run start:node --workspace=backend
  ```
  `start:node` 默认落库 `data/atlas.sqlite3`、封面 `data/media`，若存在 `frontend/dist` 也会一并托管静态资源；可用 `DATABASE_PATH`、`MEDIA_LOCAL_DIR`、`STATIC_DIR`、`PORT` 覆盖。

---

## 五、关键机制

### 1. SQLite 适配

`backend/src/node/d1.ts` 用 Node 24 内置 `node:sqlite` 实现 D1 API（`prepare/bind/first/all/run/batch/exec`）：

- 启动时启用 `WAL`、`synchronous=NORMAL`、`busy_timeout=5000`、`foreign_keys=ON`，支持多进程并发读写同一个库文件。
- 迁移与硬编码键一致落在 `d1_migrations` 表，由 `backend/scripts/db-tools.mjs` 按文件名顺序在独立事务中执行；已验证 FTS5 可用。

### 2. 封面存储驱动

`backend/src/node/storage/` 提供统一 `MediaBucket` 接口：

- **local（默认）**：按 key 落 `MEDIA_LOCAL_DIR`，先写临时文件再 rename；元数据写 `.meta/` 侧车文件；`list` 跳过 `.meta`、按 key 字典序支持游标分页。Nginx 的 `/media/` 直接读取 `/data/media/<key>`，并屏蔽 `/media/.meta/`。
- **s3**：通过 `@aws-sdk/client-s3` 实现 head/get/put/delete/list，支持自定义 endpoint、path-style 开关，适配 AWS S3 / R2 S3 API / MinIO。
- 业务代码仍通过 `env.MEDIA` 访问，对象 key 与 URL 访问路径不变；`MEDIA_PUBLIC_BASE` 存在时封面接口 302 到公网地址，否则由应用直接回传字节。

### 3. 进程内 Cron 与单实例

- `backend/src/node/scheduler.ts` 按分钟对齐触发与 `wrangler.toml` 相同的两条 Cron：每分钟 `* * * * *`，每小时第 5 分钟追加 `5 * * * *`。
- 通过 `cron_locks` 表写入 `node.scheduler` 租约（5 分钟 TTL，每分钟续租），多 Node 进程/多副本部署时同一时刻只有一个进程执行定时任务；各子任务自身仍保留原有的 `withCronLock` 业务锁。
- 多进程部署只需让所有进程连接同一个 `DATABASE_PATH`；无需手动指定主节点。`SCHEDULER_ENABLED=false` 可显式关闭某进程的调度。

### 4. Workers API 兜底

- `caches.default`：进程内 LRU 内存缓存（最多 2000 条 / 64MB，按响应 `Cache-Control: max-age` 过期），仅作性能缓存；多进程间不共享。
- `ExecutionContext.waitUntil`：由 Node 入口提供并跟踪后台任务，优雅退出时最多等待 20 秒；`passThroughOnException` 为空实现。
- `CF-Connecting-IP`：Nginx 通过 `proxy_set_header` 写入；Node 入口也会在缺失时从 `X-Forwarded-For` / `X-Real-IP` 归一。
- Node 入口不依赖 `HTMLRewriter`、Durable Objects、KV 等 Workers 专有绑定。

### 5. 静态资源与 Nginx

- Nginx 配置在 `deploy/nginx/atlas.conf`：`/api`、`/proxy` 反代到 `app:8787`；`/media/` 直出本地封面；其余路径 `try_files $uri $uri/ /index.html` 支持 SPA 回退。
- 设置 `STATIC_DIR` 时 Node 也会托管同一份 `frontend/dist`（带扩展名缺失返回 404，其余回退 `index.html`），便于不启用 Nginx 的本地验证；生产以 Nginx 为准。

---

## 六、备份建议

- 优先保证 SQLite 一致性：`docker compose stop app` 后 rSync `/data/atlas.sqlite3*` 与 `/data/media/`，再 `docker compose start app`；或在宿主机对 SQLite 执行 `.backup` / `VACUUM INTO` 后再同步。
- 只同步 `atlas.sqlite3` 而不带 `-wal` 会在有未合并 WAL 时丢失最近写入。

---

## 七、故障排查

| 现象 | 排查方向 |
|---|---|
| `app` 启动即退出 | 查看 `docker compose logs app`：多为 `JWT_SECRET` 未设置或 `s3` 驱动缺必填变量 |
| `nginx` 502 | `app` 未通过健康检查或仍在迁移；`/api/health` 应返回 `{"success":true,...}` |
| 封面 404 | 本地驱动确认 `/data/media/<key>` 存在且 Nginx 以只读卷挂载 `/data`；设置 `MEDIA_PUBLIC_BASE` 时同时检查 `/media/` 转发到 Nginx |
| SQLite `SQLITE_BUSY` | 多进程共享同一库文件时确认 WAL 生效；避免外部程序长时间持有写事务 |
| 定时任务不执行 | 检查 `SCHEDULER_ENABLED`、`cron_locks` 中 `node.scheduler` 租约是否被其他进程持有；查看 `app` 日志中的 `[scheduler]` 输出 |
| 图片写入失败 | 容器以 `node` 用户运行，绑定宿主机目录时确保 uid 1000 有写权限 |
