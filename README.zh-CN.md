<div align="center">

<img src="frontend/public/logo.svg" alt="Atlas Logo" width="120" height="120">

# Atlas

**开源聚合搜索引擎 — JAV / 动漫 / 影视 / 漫画/小说，一站式搜索**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Version](https://img.shields.io/badge/version-1.10.0-blue.svg)](https://github.com/Zoroaaa/Atlas)
[![Cloudflare](https://img.shields.io/badge/Powered%20by-Cloudflare-orange.svg)](https://www.cloudflare.com/)
[![Frontend](https://img.shields.io/badge/Frontend-React%2019%20%2B%20TypeScript-green.svg)](/)
[![Backend](https://img.shields.io/badge/Backend-Hono%20%2B%20TypeScript-blue.svg)](/)

</div>

## 目录

- [快速访问](#-快速访问)
- [v1.10.0 版本亮点](#v1100-版本亮点)
- [项目文档](#-项目文档)
- [项目特色](#-项目特色)
- [技术栈概览](#️-技术栈概览)
- [快速开始](#-快速开始)
- [性能优化](#-性能优化)
- [安全特性](#-安全特性)
- [许可证](#-许可证)
- [致谢](#-致谢)
- [联系与支持](#-联系与支持)

## 快速访问

<div align="center">

| 资源类型 | 链接 | 备注 |
|---------|------|------|
| 在线体验 | [https://atlas.wort.uk/](https://atlas.wort.uk/) | 体验完整功能 |

</div>

## v1.10.0 版本亮点

- **搜索刷新可信**：刷新动作真正绕过 10 分钟边缘缓存；统一错误契约新增 `errorId`、`errorKinds` 与 `retryable`，源站故障不再被展示成「无结果」。
- **CI 质量门禁**：每次 push 与 PR 都跑前后端 typecheck / lint / 测试、前端构建与产物体积预算。
- **后端分层**：路由内联 SQL 归零；管理端路由/仓储与动漫搜索拆成独立模块，并补齐对应测试。
- **前端性能**：主包只同步默认语言，其余语言按需加载；Modal 补齐键盘可访问性，结果面板共用统一外壳。
- **Web Push**：可选启用 VAPID 浏览器推送，按通知类型控制开关，与站内通知、邮件并存。
- **关键词订阅**：内容订阅收敛为本地库自由文本关键词；女优、导演、制作商、系列与标签统一在「关注」里管理。

## 项目文档

所有项目文档统一放在 [`docs/`](docs/README.md)，按定位分层维护；下表为唯一索引入口。

| 文档 | 说明 | 链接 |
|------|------|------|
| **文档索引** | 目录结构、常青文档与历史归档的划分，以及文档维护约定 | [docs/README.md](docs/README.md) |
| **配置说明文档** | 前端配置、后端配置、环境变量、代理服务、数据库配置、角色权限配置 | [docs/config.md](docs/config.md) |
| **部署指南文档** | 环境要求、本地开发、后端部署、前端部署、数据库配置、常见问题解答 | [docs/deploy.md](docs/deploy.md) |
| **单机 Docker 部署** | 单台 Linux 服务器：Node 运行时、SQLite、本地/S3 封面存储、进程内定时任务、Nginx 静态托管与备份 | [docs/node-deploy.md](docs/node-deploy.md) |
| **版本变更日志** | 完整的版本变更记录：v1.0.0（首个公开发布）、v1.1.0（动漫&影视搜索+架构升级）、v1.2.0（漫画搜索+架构优化）、v1.3.0（小说搜索+聚合视图+观测体系）、v1.4.0（JAV 女优搜索+数据存储管理+社区完善）、v1.5.0（一体化工作台+三语国际化+榜单与推荐）、v1.6.0（帮助中心+统一通知收件箱+邮件投递）、v1.7.0（本地库优先+JAV推荐标签+PWA/移动端+单 Worker 部署）、v1.8.0（跨语言查询别名+实体关注+本地库详情卡+D1 读取治理）、v1.9.0（移动端首页精简+PC 全局侧栏+发现页面化+本地库优先点击）、**v1.10.0（搜索刷新绕过缓存+统一错误契约+CI 门禁+后端分层+语言包拆分+Web Push+关键词订阅）** | [docs/CHANGELOG.md](docs/CHANGELOG.md) |
| **GitHub 推送指南** | Git 操作流程、提交规范、分支管理、GitHub Actions 自动部署配置 | [docs/github_push.md](docs/github_push.md) |
| **客户端打包与签名** | Windows/Android 客户端壳、版本号规则、签名密钥与发版流程 | [docs/app-packaging.md](docs/app-packaging.md) |
| **Toast 通知组件** | Toast 通知组件的使用方法、API 文档、配置选项和最佳实践 | [docs/frontend/notification.md](docs/frontend/notification.md) |
| **历史归档** | 带日期的审查、一次性方案与设计原型，仅作历史参考 | [docs/archive/README.md](docs/archive/README.md) |

## 项目特色

### 核心优势

#### 1. 开源聚合搜索引擎
- **JAV 搜索**: DMM/FANZA 元数据聚合 + JavBus/JavDB 磁力多源搜索，新增女优搜索子模式（v1.4.0 新增，数据源 JavBus）。番号搜索命中本地库磁力时优先返回本地数据，详情卡可一键回源 JavBus 并写回本地库。导演、制作商、发行商、系列与标签可直接点击查看作品，列表同步写回本地库（v1.8.0）。
- **动漫搜索**: Bangumi 番剧信息 + Mikan 字幕组 + DMHY 订阅（nyaa 源因部署环境限制已禁用，v1.4.0 调整）
- **影视搜索**: TMDB 电影剧集 + YTS 电影种子 + EZTV 剧集种子 + TPB 兜底磁力
- **漫画搜索**: MangaDex 漫画元数据 + MangaUpdates 补充信息 + 13个搜索源聚合
- **小说搜索**: 知轩藏书（zxcs.zip）/ 奇书网（qishuxia.com）/ 笔趣阁（biqugezwx.com）三站 TXT 直链 + Anna's Archive 等电子书源卡片（v1.3.0 新增）
- **一站式体验**: 五大类别统一入口，一次搜索聚合多源结果

#### 2. 现代化技术架构
- **React 19 + TypeScript**: 采用最新的 React 特性，配合 TypeScript 实现完整的类型安全
- **Vite 极速构建**: 毫秒级热更新，开发体验丝滑流畅
- **Tailwind CSS**: 原子化 CSS 方案，支持亮色/暗色主题无缝切换
- **Zustand 状态管理**: 轻量级状态管理方案，自动持久化存储

#### 3. 云原生边缘计算
- **Cloudflare 全栈部署**: 单个 Worker 同时托管前端静态资源（Workers Static Assets）与 API，数据库 D1，完全 Serverless 架构
- **全球 CDN 加速**: 利用 Cloudflare 全球 300+ 边缘节点，用户就近访问
- **零运维成本**: 无需购买服务器，免费额度即可支撑中小型应用
- **自动弹性伸缩**: 流量高峰自动扩容，无需担心服务器宕机

#### 4. 企业级安全防护
- **JWT 无状态认证**: 基于 jose 库实现的 Token 认证，支持自动刷新
- **完整邮箱验证**: 注册验证、密码重置、邮箱更改、账户删除，全流程邮箱确认
- **多层安全机制**: 登录失败锁定、验证码频率限制、临时邮箱黑名单、安全事件日志
- **RBAC 权限系统**: 四级角色权限（超级管理员/管理员/用户/访客），细粒度权限控制

#### 5. 通知与内置帮助（v1.6.0）
- **统一通知中心**: 社区互动、关注对象动态与站点公告共用一个收件箱、一个未读角标和一套站内/邮件偏好
- **内置帮助中心**: `/help` 覆盖所有用户可见模块，每类均含功能介绍、使用步骤与注意事项

### 技术亮点

#### 前端技术栈
```
React 19              → 并发渲染、Suspense、自动批处理
TypeScript            → 完整类型推断、泛型约束、类型守卫
Vite                  → ESM 原生支持、按需编译、极速 HMR
Tailwind CSS          → JIT 编译、暗色模式、响应式设计
Zustand               → 极简 API、中间件支持、持久化存储
@codeseek/shared      → Monorepo 共享包 (类型、工具、验证规则)
React Router          → 数据路由、懒加载、嵌套布局
Lucide React          → 1000+ 精美图标、Tree-shaking 优化
date-fns              → 轻量级日期处理、国际化支持
```

#### 后端技术栈
```
Hono 4.x              → 超轻量 Web 框架、多运行时支持
TypeScript            → 类型安全、接口定义、泛型约束
Cloudflare Workers    → 边缘计算、V8 隔离环境、零冷启动
Cloudflare D1         → SQLite 兼容、全球分布、自动备份
JWT (jose)            → 标准化认证、多种算法支持
Cloudflare Email Sending / Mailtrap / Resend / Brevo → 事务邮件，支持服务商优先级与每日限额
```

### 用户体验

#### 完美响应式设计
- **移动端优先**: 从 320px 到 4K 显示器，完美适配所有设备尺寸
- **触摸优化**: 手势操作、滑动菜单、长按交互，移动端体验媲美原生 APP
- **性能优先**: 首屏加载 <1s，交互响应 <100ms，Lighthouse 评分 90+

#### 智能交互体验
- **Toast 通知系统**: 统一的消息提示，支持成功/错误/警告/信息四种类型
- **自动数据同步**: 跨设备同步搜索历史、收藏夹、个人设置
- **主题定制**: 亮色/暗色/跟随系统，一键切换，状态持久化
- **快捷键支持**: 常用操作支持键盘快捷键，提升操作效率

## 核心功能

### 1. 智能搜索系统 (v1.5.0 五大类别 + JAV 女优子模式 + 聚合视图)

#### 五大搜索类别

| 类别 | 数据源 | 说明 |
|------|--------|------|
| **JAV** | DMM/FANZA / JavBus / JavDB / **JavBus（女优资料，v1.4.0 新增）** | 成人影片元数据 + 磁力聚合 + 女优资料搜索（统一称「JAV搜索」） |
| **动漫** | Bangumi / Mikan / ShowRSS | 番剧元数据 + 字幕组（nyaa 源因部署环境限制已禁用，v1.4.0 调整） |
| **影视** | TMDB / YTS / EZTV / TPB | 电影剧集元数据 + 种子资源 |
| **漫画** | MangaDex / 13个搜索源 | 漫画元数据 + 资源聚合 |
| **小说** | 知轩藏书 / 奇书网 / 笔趣阁 / Anna's Archive | 三站 TXT 直链资源 + Anna's Archive 等电子书源卡片（v1.3.0 新增） |

#### JAV 子模式（v1.4.0 新增）

JAV 搜索细化为三个子模式，URL `sub` 参数持久化，刷新 / 前进后退 / 分享链接均可还原：

| 子模式 | 说明 |
|--------|------|
| **code**（番号搜索） | 默认模式，按番号精准匹配元数据 + 磁力资源 |
| **actress**（女优搜索） | 数据源 JavBus 女优搜索（/searchstar → /star；原 minnano-av 已上线反爬不可用），解析女优资料（名字 / 生日 / 年龄 / 三围 / 出身地 / 爱好 / 头像），并自动补充 JavBus 作品列表，点击作品卡跳转番号搜索 |
| **title**（标题搜索） | 按标题关键词模糊匹配 |

女优搜索关键词自动转日文（映射表 + opencc 简日转换兜底），支持中文俗称直接搜索；女优卡片支持收藏与分享到社区。

#### 三层搜索架构

```
Category (大类)        Classification (分类)         Source (源实例)
┌─────────────┐       ┌──────────────────┐       ┌──────────────┐
│    jav      │ ────> │ metadata         │ ────> │ DMM/FANZA    │
│             │       │ magnet           │       │ JavBus       │
│             │       │                  │       │ JavDB        │
├─────────────┤       ├──────────────────┤       ├──────────────┤
│   anime     │ ────> │ bangumi          │ ────> │ Bangumi API  │
│             │       │ mikan            │       │ Mikan Project│
│             │       │ nyaa             │       │ Nyaa.si      │
│             │       │ showrss          │       │ ShowRSS      │
├─────────────┤       ├──────────────────┐       ├──────────────┤
│   movie     │ ────> │ tmdb             │ ────> │ TMDB API     │
│             │       │ yts              │       │ YTS          │
│             │       │ eztv             │       │ EZTV         │
│             │       │ tpb              │       │ TPB          │
├─────────────┤       ├──────────────────┐       ├──────────────┤
│   manga     │ ────> │ mangadex         │ ────> │ MangaDex API │
│             │       │ sources          │       │ 13个搜索源   │
├─────────────┤       ├──────────────────┐       ├──────────────┤
│   novel     │ ────> │ anna-archive     │ ────> │ Anna's Archive│
│             │       │ qishu            │       │ 奇书网       │
└─────────────┘       └──────────────────┘       └──────────────┘
```

**核心设计：**
- **Provider 注册模式**：新增搜索类别只需创建 Provider 类并在 `backend/src/index.ts` 注册一行
- **分类独立路由**：每个分类有独立的搜索逻辑和结果面板
- **数据库驱动源管理**：搜索源的启用/禁用/权重通过后台管理

#### 多源聚合搜索
- **一键聚合**: 选择类别和分类，输入关键词，结果统一展示
- **智能排序**: 根据搜索源优先级、使用频率、可用状态智能排序结果
- **分类筛选**: 支持按大类（JAV/动漫/影视/漫画/小说）和子分类筛选搜索源
- **固定源管理**: 一键固定常用搜索源，个性化定制（v1.2.0新增）
- **聚合视图**: 作品级资源归组聚合，同一作品多源资源合并展示（v1.3.0新增）
- **异步数据采集**: 搜索结果异步落库去重、多源合并，匿名设计不保存用户信息（v1.4.0 新增）
- **历史记录**: 自动保存搜索历史（含封面图），支持快速重搜和历史统计

#### 搜索建议与热门
- **智能提示**: 输入关键词时自动提示相关搜索建议
- **热门搜索**: 实时展示热门搜索关键词，发现热门资源
- **搜索统计**: 个人搜索统计，了解自己的搜索习惯

#### 搜索源管理
- **启用/禁用**: 自由控制哪些搜索源参与搜索
- **优先级调整**: 自定义搜索源的显示顺序
- **状态监控**: 实时查看搜索源可用性状态
- **自定义添加**: 支持添加自定义搜索源（URL 模板）

### 2. 用户系统

#### 认证与安全
- **GitHub OAuth 登录**: 一键使用 GitHub 账号登录，自动创建/关联账号
- **Google OAuth 登录**: 支持 Google 账号一键登录（v1.3.0 新增）
- **JWT Token 认证**: 无状态认证，支持 Token 自动刷新
- **登录保护**: 连续失败 5 次自动锁定 15 分钟
- **会话管理**: 查看活跃会话，支持强制登出

#### 个人数据管理
- **收藏夹**: 收藏常用搜索结果（支持 JAV/动漫/影视/漫画/小说 全类别），支持分类管理
- **搜索历史**: 自动记录搜索历史（含封面缩略图），支持清空和删除
- **数据同步**: 跨设备同步收藏、历史、设置
- **数据导出**: 支持导出个人数据（JSON 格式）
- **收藏/历史分页（v1.6.0）**: 改为服务端分页并返回总数，控制台统计走服务端聚合

#### 通知中心（v1.6.0）
- **统一收件箱**: 关注动态（女优、导演、制作商、发行商、系列、标签；`follow.new_work` / `follow.release_soon`）、社区点赞/评论/收藏/举报处理结果、站点公告统一进入 `/dashboard/notifications`
- **公告读时合并**: 公告仍存放在 `site_announcements`，收件箱读取时合并，仅用 `user_announcement_reads` 记录每个用户的已读/删除状态
- **按类型偏好**: 每种通知类型独立控制「站内 / 邮件」开关；邮箱未验证时不能开启邮件通知
- **邮箱验证入口**: 通知偏好页可直接发送并校验邮箱验证码，无需跳转
- **收件箱操作**: 全部/未读筛选、标记已读、单条删除、清除全部已读，导航栏显示未读角标
- **测试邮件**: 偏好页可发送测试邮件（每人每分钟 1 次）
- **静默时段与摘要**: 支持按用户设置免打扰时段，邮件摘要可选即时 / 每日 / 每周；收件箱筛选、发售提醒与合并推送共用同一套偏好

### 3. 社区功能

#### 搜索源分享
- **分享搜索源**: 将自己发现的好用搜索源分享给社区
- **分享类别扩展至 6 类**：支持 JAV / 动漫 / 影视 / 漫画 / 小说 / 女优 全类别内容分享（v1.4.0 完善，原 manga / actress / novel 链路断裂已修复）
- **标签管理**: 为搜索源添加标签，方便分类查找
- **审核机制**: 管理员审核后才能上架，保证质量

#### 互动功能
- **评论评分**: 对搜索源发表评价，帮助他人选择
- **点赞收藏**: 为优质搜索源点赞，收藏到个人列表
- **举报机制**: 发现违规内容可举报，管理员处理
- **浏览去重（v1.6.0）**: 同一用户对同一帖子 24 小时内只计一次浏览量，作者本人访问不计数；表结构见 `database/migrations/0003_community.sql`
- **通知统一（v1.6.0）**: 点赞、评论、收藏、举报处理结果统一投递到通知收件箱；原社区通知 Tab 及旧接口已删除

#### 贡献统计
- **个人贡献**: 查看自己分享的搜索源数量、下载量、评分
- **社区排行**: 热门分享、活跃贡献者排行

### 4. 用户反馈

#### 反馈提交
- **多种反馈类型**: 问题反馈、优化建议、其他
- **匿名支持**: 未登录用户也可提交反馈
- **自动收集**: 自动记录页面 URL、浏览器信息

#### 反馈管理
- **状态跟踪**: 查看反馈处理状态（待处理/处理中/已解决/已关闭）
- **邮件通知**: 反馈处理完成后自动发送邮件通知
- **历史记录**: 查看自己的反馈历史

### 5. 管理员功能

#### 用户管理
- **用户列表**: 分页查询、搜索筛选、状态查看
- **角色权限**: 四级角色（超级管理员/管理员/用户/访客）
- **状态控制**: 启用/禁用用户账户
- **登录日志**: 查看用户登录记录和 IP 信息

#### 内容管理
- **搜索源管理**: 增删改查系统搜索源和分类（支持五大类别）
- **数据存储管理**: 搜索结果异步落库去重、多源合并，按类型查阅 / 隐藏 / 清理过期数据，含统计概览（v1.4.0 新增）
- **社区审核**: 审核用户分享的搜索源
- **举报处理**: 处理用户举报内容
- **公告管理**: 发布 / 编辑 / 删除公告；发布时公告邮件入队，删除时同步清理待发送队列（v1.6.0）
- **播放平台管理**: 在线播放平台（名称、URL 模板、顺序、启用状态）改由管理后台维护，不再写死在前端

#### 邮件运维（v1.6.0）
- **邮件发送日志**: 后台按类型/状态查看每封邮件的发送结果、用户、IP 与错误信息（`GET /api/config/email/logs`）
- **邮件队列**: 查看 pending / sent / skipped / failed 的摘要任务及最近一次失败原因（`GET /api/config/email/queue`）
- **统一发送器**: 事务邮件与通知邮件统一走同一发送器，支持 Cloudflare Email Sending / Mailtrap / Resend / Brevo，服务商优先级与每日限额可在管理端配置，并记录发送日志与限流元数据

#### 系统监控
- **仪表盘**: 一览系统运行状态、用户活跃度
- **趋势分析**: 用户增长、搜索趋势、活跃度变化
- **行为日志**: 用户操作行为记录和分析
- **配置管理**: 动态修改系统配置，无需重新部署

### 6. 最近热播 / TOP250

#### 最近热播（周榜 / 月榜）
- **JavDB 周榜/月榜**: 有码、无码各一组，每个组合展示 20 条
- **定时导入**: Worker 内定时任务每天抓取并导入周榜与月榜快照；JavDB 登录态在管理后台托管并按天自动续期
- **历史保留**: 榜单作品不删除；当前榜单只展示每个周期的最新快照，历史名次进入榜单归档
- **热门女优榜**: 站内近 30 天收藏/搜索热度 + 周榜/月榜上榜作品聚合，不再随机抽样
- **完整目录**: 标签全量列表与女优完整目录均可分页浏览

#### TOP250
- **总榜**: 全部、有码、无码、欧美、FC2 五类，每月错开日期各同步一次
- **年度榜**: 2008–当前年份，每月错开日期各同步一次；每年自动顺延新增年份
- **分批限速**: 每个榜单 13 页，按批次抓取并在批次间等待；只新增作品，不覆盖已入库数据

#### 智能推荐
- **番号建议**: 输入关键词自动匹配番号
- **数据来源**: 支持多数据源聚合展示
- **登录可见**: 需要用户登录认证后才能访问

### 7. 帮助中心（v1.6.0 引入，随功能持续同步）

- **入口**: `/help`，主导航提供入口
- **分类**: 快速开始（概览 / 界面与导航 / 三步开始 / 客户端与安装）、发现（发现页 / 为你推荐 / 最近热播 / TOP250 / 标签 / 热门女优）、搜索与浏览、内容栏目（含源站收录）、条目详情（含本地库详情卡 / 在线播放）、社区、关注与订阅、通知与邮件、个人中心（概览 / 统计 / 设置）、账号与安全、通用注意事项、常见问题与故障排查
- **结构**: 每个章节统一为「功能介绍 + 使用步骤 + 注意事项」，FAQ 类章节以排查步骤为主
- **一致性**: 面向用户的功能变更须在同一次改动内同步三语文案，由 `frontend/src/pages/help/__tests__/helpContent.test.ts` 守卫；规范见 `AGENTS.md` 第 7 节

## 技术栈概览

**前端层 (v1.6.0)**
- React 19 + TypeScript
- Vite / Tailwind CSS / Zustand / React Router
- AnimeSearchResultPanel / MovieSearchResultPanel
- MangaSearchResultPanel（v1.2.0）
- NovelSearchResultPanel（v1.3.0）
- JavActressResultsPanel + ActressesPanel（v1.4.0）
- DataStorageTab（v1.4.0）
- 工作台组件 + 三语国际化（v1.5.0）
- HelpCenterPage + 帮助内容定义（v1.6.0）
- 通知铃铛 / 收件箱 / 通知偏好页面（v1.6.0）
- 部署：Cloudflare Workers（Workers Builds 直连 GitHub）

**Provider 层 (v1.6.0)**
- SearchProvider 接口 + ProviderRegistry 注册中心
- anime-provider（Bangumi / Mikan / ShowRSS）
- movie-provider（TMDB / YTS / EZTV / TPB）
- manga-provider（MangaDex / 13 个搜索源）
- novel-provider（Anna's Archive / 奇书网 / 知轩藏书）
- jav-provider（Metadata / Magnet + 女优子模式）
- 推荐与榜单服务（v1.5.0）

**后端服务层 (v1.6.0)**
- Hono 框架 / TypeScript
- Cloudflare Workers / D1
- JWT Token 认证（jose）/ Cloudflare Email Sending / Mailtrap / Resend / Brevo
- D1 持久化限流（v1.3.0）
- Google OAuth 登录（v1.3.0）
- 数据存储管理（v1.4.0）
- opencc 简日转换（v1.4.0）
- 搜索档位配额 + JavDB 榜单（v1.5.0）
- 统一通知服务 + 关注动态 + 邮件发送器/队列/日志（v1.6.0）
- Monorepo 共享包：TypeScript `paths` + Vite alias 直接指向 `packages/shared/src`（v1.6.0）

## 快速开始

### 环境要求

- **Node.js**: >= 18.0.0
- **npm**: >= 9（仓库使用 npm workspaces，根目录提交了 `package-lock.json`）
- **Cloudflare 账号**: 用于部署 Workers 和 D1 数据库
- **Wrangler CLI**: Cloudflare 开发工具 (>= 3.x)

### 快速部署

```bash
# 克隆项目
git clone https://github.com/Zoroaaa/Atlas.git
cd Atlas

# 安装依赖（npm workspaces）
npm install

# 创建 D1 数据库，将返回的 database_id 填入 backend/wrangler.toml
npx wrangler d1 create codeseek

# 应用结构迁移（d1_migrations 记录已执行文件，重复执行不会重复建表）
npm run db:migrate --workspace=backend

# 仅全新环境：导入默认业务数据。
# 生产环境已调整过数据时绝对不要执行。
npm run db:seed --workspace=backend

# 本地开发（两个终端；前端运行在 :3000，并把 /api 代理到 :8787）
npm run dev --workspace=backend
npm run dev --workspace=frontend

# 生产部署
npm run build --workspace=frontend
npm run deploy --workspace=backend
```

### 单机 Docker 部署（可选）

除 Cloudflare Workers 外，也可以在一台 Linux 服务器上用 Docker 运行（保留 Workers 部署能力，两条路径并存）：

```bash
cp .env.example .env        # 填写 JWT_SECRET、站点地址等
docker compose build
docker compose up -d
# 仅全新环境首次执行默认数据种子
docker compose exec app node --disable-warning=ExperimentalWarning /app/backend/scripts/seed.mjs
```

Nginx 托管前端静态资源并直出 `/media` 本地封面，Node 进程承载 API、代理与进程内 Cron，数据落在本地 SQLite（WAL）。详见 [单机 Docker 部署文档](docs/node-deploy.md)。

[查看详细部署指南](docs/deploy.md)
[查看配置说明](docs/config.md)
[查看 v1.10.0 变更日志](docs/CHANGELOG.md)

## 性能优化

### 前端性能优化
- React 19 并发特性 + Vite 快速构建
- 代码分割、路由级懒加载、Tree-shaking
- Zustand 持久化状态 + API 响应缓存
- React.memo 和 useMemo 优化减少重渲染
- 搜索缓存层，减少重复请求（v1.3.0新增）

### 后端性能优化
- Cloudflare 全球边缘节点就近处理
- 数据库索引优化 + 参数化查询
- 响应压缩 (gzip/brotli) + 批量操作支持
- 请求限流 + 并发控制 + 降级策略
- D1 持久化多级限流（v1.3.0新增）

## 安全特性

### 前端安全
- XSS 防护 + CSRF 防护
- 内容安全策略 (CSP) + 子资源完整性 (SRI)
- JWT Token 认证 + 请求签名验证
- 前端错误监控自建观测系统（v1.3.0新增）

### 后端安全
- JWT Token 认证 (jose 库) + RBAC 权限控制
- SQL 注入防护 + 密码加密存储 (bcrypt)
- 登录失败锁定机制 + 安全事件日志
- CORS 配置 + 限流 + IP 记录
- 邮箱注册白名单校验（v1.3.0新增）

## 许可证

本项目基于 [MIT 许可证](LICENSE) 开源。

您可以自由地：
- **使用** — 任何目的，包括商业用途
- **修改** — 修改源代码以适应您的需求
- **分发** — 分享项目或其修改版本
- **私人使用** — 在私人项目中使用

但您必须：
- **保留版权声明** — 保留原始版权声明和许可证文本
- **说明修改** — 注明对源代码所做的更改

## 致谢

### 技术平台
- **[Cloudflare](https://www.cloudflare.com/)** — 提供优秀的边缘计算平台
- **[GitHub](https://github.com/)** — 代码托管与协作平台
- **[Cloudflare Email Service](https://developers.cloudflare.com/email-service/)** — 邮件发送
- **[Mailtrap](https://mailtrap.io/)** — 邮件发送服务
- **[Brevo](https://www.brevo.com/)** — 邮件发送服务
- **[Resend](https://resend.com/)** — 邮件发送服务

### 开源社区
感谢所有为开源社区贡献的开发者！

## 联系与支持

### 官方渠道
- **项目主页**: [GitHub - Atlas](https://github.com/Zoroaaa/Atlas)
- **问题反馈**: [GitHub Issues](https://github.com/Zoroaaa/Atlas/issues)
- **功能建议**: [GitHub Discussions](https://github.com/Zoroaaa/Atlas/discussions)

### 如何贡献
我们欢迎所有形式的贡献：
- 报告 Bug
- 提出新功能
- 改进文档
- 提交代码
- 翻译文档

#### 贡献步骤
1. Fork 本仓库
2. 创建功能分支 (`git checkout -b feature/AmazingFeature`)
3. 提交更改 (`git commit -m 'Add some AmazingFeature'`)
4. 推送到分支 (`git push origin feature/AmazingFeature`)
5. 打开 Pull Request

---

<div align="center">

### Atlas — 开源聚合搜索引擎

**JAV / 动漫 / 影视 / 漫画/小说，一站式搜索**

Made with ❤️ by [Zoro](https://github.com/Zoroaaa)

</div>
