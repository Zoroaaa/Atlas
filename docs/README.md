# Atlas 文档索引

本文件是仓库文档的唯一入口。所有项目文档统一放在 `docs/` 下，按定位分层；根目录只保留 `README.md`、`README.zh-CN.md`、`AGENTS.md` 与 `LICENSE`。

## 目录结构

```
docs/
├── README.md            # 本索引与维护约定
├── CHANGELOG.md         # 版本变更记录
├── config.md            # 配置说明
├── deploy.md            # 部署与运维（Cloudflare Workers）
├── node-deploy.md       # 单机 Docker 部署（Node 运行时 / SQLite / 本地封面）
├── github_push.md       # Git 流程与发布
├── app-packaging.md     # 客户端打包与签名
├── frontend/            # 前端组件级专项文档
│   └── notification.md
└── archive/             # 带日期的一次性方案、审计与原型（不代表现状）
```

## 文档定位

| 文档 | 定位 | 维护时机 |
|---|---|---|
| [README.md](../README.md) / [README.zh-CN.md](../README.zh-CN.md) | 面向使用者：功能清单、数据源、快速开始（英文 / 中文两份） | 用户可见功能、入口、数据源或部署步骤变化时，两份同步修改 |
| [AGENTS.md](../AGENTS.md) | 面向 AI agent 与开发者的协作规范（架构、注释、帮助中心、文档同步） | 规范本身变化时 |
| [config.md](./config.md) | 配置分层：`wrangler.toml` 变量、Secrets（含 VAPID）、D1 运行时配置、邮件服务商与权限 | 新增配置项、调整默认值时 |
| [deploy.md](./deploy.md) | 从零部署：Cloudflare 资源、迁移与种子、Workers Builds、Cron、验收与故障排查 | 部署流程、迁移编号、Cron 变化时 |
| [node-deploy.md](./node-deploy.md) | 单机 Linux + Docker 部署：Node 运行时、SQLite、封面本地/S3 驱动、进程内 Cron、Nginx 与备份 | Node 运行时、单机部署配置或目录变化时 |
| [github_push.md](./github_push.md) | Git 提交流程、分支约定、版本发布步骤、CI 与部署方式 | 发布流程或 CI 变化时 |
| [app-packaging.md](./app-packaging.md) | Windows / Android / iOS 客户端壳、版本号规则、签名与发版 | 客户端壳或版本算法变化时 |
| [CHANGELOG.md](./CHANGELOG.md) | 版本变更记录，最新版本在最上方 | 每次发版，不按单次提交追加 |
| [frontend/notification.md](./frontend/notification.md) | 全局 Toast 通知组件：API、示例、最佳实践 | 组件 API 或用法变化时 |
| [archive/](./archive/README.md) | 带日期的审查、专项方案与设计原型，仅作历史参考 | 一次性方案实施完成或结论过期后归档 |

## 维护约定

1. 文档随项目实时更新：功能、入口、配置、部署流程变化时，必须在同一次改动内更新对应文档，不允许「先上功能、文档后补」。
2. 用户可见行为先同步 `/help` 三语文案（规范见 `AGENTS.md` 第 7 节），再更新双 README。
3. 双 README 必须同步修改，不允许只改中文或英文。
4. 新增文档一律放进 `docs/` 对应子目录，并在本索引登记；不允许在 `frontend/`、`mobile/`、`desktop/` 下另建文档目录。
5. 文档与代码不一致时以代码为准，优先修正文档；迁移编号、Cron 表达式等以 `database/migrations/` 与 `backend/wrangler.toml` 实际内容为准。
6. 一次性方案、审计与原型写入 `docs/archive/` 并同步登记 [archive/README.md](./archive/README.md)；不要放在 `docs/` 根目录。
7. 版本发布时同步 `package.json`（根与各 workspace）、`APP_VERSION`、前端版本常量、README 徽章与 CHANGELOG。
