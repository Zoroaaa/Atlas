# 文档索引

本目录只保留与当前代码一致的常青文档；带日期的审计、方案与原型统一放入 [archive/](./archive/)，仅作历史参考，不再代表现状。

## 常青文档

| 文档 | 说明 | 维护时机 |
|---|---|---|
| [config.md](./config.md) | 配置分层：`wrangler.toml` 变量、Secrets（含 VAPID）、D1 运行时配置、邮件服务商与权限 | 新增配置项、调整默认值时 |
| [deploy.md](./deploy.md) | 从零部署：Cloudflare 资源、迁移与种子、Workers Builds、Cron、验收与故障排查 | 部署流程、迁移编号、Cron 变化时 |
| [app-packaging.md](./app-packaging.md) | Windows / Android / iOS 客户端壳、版本号规则、签名与发版 | 客户端壳或版本算法变化时 |
| [github_push.md](./github_push.md) | Git 提交流程、分支约定、版本发布步骤、CI 与部署方式 | 发布流程或 CI 变化时 |
| [CHANGELOG.md](./CHANGELOG.md) | 版本变更记录，最新版本在最上方 | 每次发版 |

仓库根目录的 [README.md](../README.md) 与 [README.zh-CN.md](../README.zh-CN.md) 面向使用者，介绍功能与技术栈；协作规范见 [AGENTS.md](../AGENTS.md)。

## 历史归档

以下文档记录特定时间点的审查、方案或原型，结论可能已被后续实现覆盖。需要了解演进过程时查阅，不要当作当前实现依据：

- 项目与代码审查：`project-review-2026-11-10.md`、`code-review-issues-2026-11-18.md`、`global-audit-2026-12-01.md`
- 专项方案：`community-upgrade-plan.md`、`media-enhancement-plan.md`、`r2-cover-migration-plan.md`、`search-architecture-2026-11-20.md`、`search-four-category-plan-2026-11-20.md`、`workers-consolidation-assessment.md`
- 审计记录：`source-audit-2026-11-12.md`、`responsive-audit-2026-11-14.md`
- 设计原型：`mobile-home-redesign.html`、`pc-home-redesign.html`

## 维护约定

1. 结构变更先写到 `database/migrations/`，文档里的编号以实际文件为准。
2. 用户可见功能变化必须同步 `/help` 三语文案，再更新 README 与 CHANGELOG。
3. 版本发布时同步 `package.json`（根与各 workspace）、`APP_VERSION`、前端版本常量、README 徽章与 CHANGELOG。
4. 新增一次性方案或审计写到 `docs/archive/`，不要放在 `docs/` 根目录。
