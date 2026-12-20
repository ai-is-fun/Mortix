# Mortix

轻量级纯前端 **Web-App 插件容器与离线应用平台（PWA）**，基于 **Vue 3 + Vite + TypeScript** 构建。

Mortix 允许用户直接通过 **远程 URL**（应用目录、`mortix-manifest.json` 或 `.zip` 压缩包）、**本地 `.zip` 导入** 或 **静态 JSON 应用商店索引** 安装独立的 Web 应用，将其静态资源完整缓存到本地，并由宿主根 Service Worker 在隔离的子路径作用域下托管运行——从而同时实现：

- **轻量离线宿主壳（Shell PWA）**：壳本身支持离线启动与桌面安装。根路径 `/` 默认展示 Mortix 项目介绍页，启动台位于 `/apps/`。
- **远程 / ZIP 本地化安装**：自动拉取 `mortix-manifest.json`（或解压远程/本地 `.zip` 安装包）及其声明的全部静态资源，离线后彻底脱离原远程服务器运行。
- **在线网址子应用（iframe）**：在「添加应用 → 手动安装 → 添加网址应用」中可直接输入一个现成应用网址作为子应用，在容器内通过 `iframe` 嵌入运行；Shell 会通过后端 `/api/url-meta` 自动抓取目标网页的标题、描述与图标并回填表单（可手动修改）。此类应用需要联网访问，不缓存离线资源，也不提供安装到桌面 / 独立 PWA 入口；若目标网站禁止 iframe 嵌入，可使用「新窗口打开」。
- **子应用独立桌面安装（PC / 手机）**：每个已安装的离线应用拥有互不冲突的独立入口（`/p/<appId>/`）与动态合成的 `manifest.webmanifest`，可单独添加到电脑桌面或手机主屏幕。
- **容器内 / 独立运行共享数据**：无论在 Mortix 容器内 `<iframe>` 中运行，还是从桌面独立图标启动，应用通过 `@mortix/sdk` 读写同一份按 `appId` 隔离的本地 IndexedDB 数据。
- **彻底卸载**：一键清空该应用的 Cache Storage 静态包缓存，并可选择同步清理其本地 IndexedDB 业务数据；桌面残留的旧快捷方式打开时会显示友好的已卸载提示页。

---

## 目录结构

```text
Mortix/
├── apps/
│   ├── shell/               # @mortix/shell: 单一 SPA（首页 / 应用工作区 / 内置管理中心）与根 Service Worker
│   └── worker/              # @mortix/worker: Cloudflare Worker 后端（认证、权限、增量同步、D1/R2）
├── packages/
│   └── sdk/                 # @mortix/sdk: 浏览器端协议/存储/同步/RPC SDK 与 Vite 构建插件 (@mortix/sdk/vite)
├── examples/
│   ├── app-notes/           # 示例应用 1：轻笔记 (quick-notes, Vue 3 + Vite，已接入统一同步 API)
│   ├── app-pomodoro/        # 示例应用 2：番茄专注 (focus-timer, Vue 3 + Vite)
│   └── registry/            # 示例静态 CORS 应用商店构建与本地服务脚本
└── scripts/                 # 图标生成与双进程 dev/preview 启动脚本
```

---

## 核心架构原理

```mermaid
flowchart TB
    User["用户浏览器 / 桌面快捷方式"]
    SW["Mortix 根 Service Worker (scope: /)"]

    subgraph Origin["同源静态托管 Origin"]
        ShellRoute["/ (介绍页) · /apps/ (启动台) · 管理中心弹窗"]
        AppRoute["/p/<appId>/* (子应用独立作用域)"]
    end

    subgraph Storage["浏览器本地存储"]
        ShellCache["Cache Storage: mortix-shell-<ver>"]
        AppCache["Cache Storage: mortix-app-<appId>"]
        MetaDB["IndexedDB: mortix-meta (应用元数据 / 商店源 / 设置)"]
        DataDB["IndexedDB: mortix-app-data (按 appId 隔离的 KV 数据)"]
    end

    Remote["远程静态站点 / CDN / 商店 (CORS)"]

    User --> SW
    SW --> ShellRoute
    SW --> AppRoute
    ShellRoute <--> ShellCache
    AppRoute <--> AppCache
    AppRoute --> MetaDB
    ShellRoute -->|"1. 安装拉取 manifest 与静态文件"| Remote
    ShellRoute -->|"2. 原子写入缓存"| AppCache
    ShellRoute -->|"3. 记录安装清单"| MetaDB
    ShellRoute -->|"postMessage RPC"| DataDB
    AppRoute -->|"standalone 直连读写"| DataDB
```

### 为什么采用「本地化缓存 + 同源子路径 Service Worker 虚拟托管」？

1. **解决跨域 `iframe` 无法离线与无法卸载清理的问题**：如果只是直接用 `<iframe>` 嵌套外部网址，宿主既不能缓存对方资源，也无法控制其离线安装与卸载后的本地数据清理。Mortix 在安装时把远程静态包一次性拉入 `mortix-app-<appId>`，运行与远程源完全解耦。对于无需离线、只想快速聚合的现成网站，Mortix 也保留「在线网址应用」模式（`sourceType: 'iframe'`），仅记录入口并在容器内直接 iframe 加载，不写入离线缓存、不提供桌面安装。
2. **宿主与子应用互不抢占 PWA 安装名额**：浏览器按 Manifest 的 `id` / `scope` 区分不同应用。Mortix 壳使用 `/apps/` 作为启动入口（`id` 为 `./apps/`），每个子应用使用 `/p/<appId>/`，彼此严格互斥不重叠。
3. **同源沙箱与数据一致**：容器内 `<iframe>` 携带 `sandbox="allow-scripts allow-same-origin ..."`（必须保留 `allow-same-origin` 才能受根 Service Worker 拦截），并通过严格的 `origin` + `event.source` 校验绑定 `activeAppId`；独立打开 `/p/<appId>/` 时，`@mortix/sdk` 自动切换为直连 `mortix-app-data`，两套入口读写完全一致的本地数据。

---

## 管理中心与统一数据同步（Cloudflare Workers）

仓库现内置基于 **Cloudflare Workers + D1 + R2** 的后端与管理中心，提供：

- **账号与登录**：用户在 Mortix Shell 右上角登录后自动拥有同步能力；未登录仍可正常离线使用本地应用、通过远程 URL 或本地 `.zip` 安装应用，完全不受限制。关闭自助注册后，Shell 登录弹窗不再显示注册入口。
- **管理中心**：已内置于 Mortix 同一个 SPA（不再是独立应用或 iframe），与首页、启动台共用主题切换和 Service Worker 离线预缓存。管理员登录后点击右上角用户图标菜单中的「管理中心」会打开大尺寸管理弹窗，关闭后即回到当前页面，不再保留独立的 `/admin/` 页面路由；管理员可创建/禁用/删除用户、重置密码、管理应用包上传与可见性/标签编辑、按用户或按应用授权、为每个用户创建多个 Deploy Token 并查看最近使用时间、在「同步数据」中按用户与应用审核同步记录与变更历史，并可在「系统设置」中覆盖 `ALLOW_REGISTRATION` 与 `SESSION_TTL_DAYS`（未覆盖时回退环境变量默认值）。
- **启动台**：`/apps/` 以手机桌面式图标格子展示已安装应用，支持搜索过滤、拖拽自由排序、右键 / 长按图标菜单（打开应用、检查更新 / 更新、自动更新、安装到桌面 / 新窗口打开、卸载）。排序保存在本地，登录后按账号云同步（云端优先，云端无记录时自动上传本地排序），后端通过 `user_launcher_order` 表与 `/api/launcher/order` 接口存储。
- **发现应用弹窗**：启动台顶部「添加应用」按钮打开三 Tab 弹窗——应用中心、第三方商店、手动安装（远程 URL / ZIP、本地 ZIP、在线网址应用）。
- **Deploy Token（CI 直接发版）**：每个用户可拥有多个 Deploy Token（仅创建时显示完整明文，服务端只存 SHA-256 哈希），在应用 GitHub Actions 中通过 `Authorization: Bearer <token>` 调用 `POST /api/deploy/apps` 或 `POST /api/deploy/apps/:appId` 直接上传新应用或更新该用户创建的应用，无需再手动下载 zip 到管理中心上传；每次调用会记录 Token 的最近使用时间，删除 Token 后立即失效。
- **用户角色**：
  - `admin` 管理员：拥有管理中心全部权限，可查看并安装全部应用。
  - `installer` 安装员：默认允许查看并安装全部应用（含 `private`），无管理中心权限。
  - `user` 普通用户：按应用可见性与授权规则查看和安装。
- **应用中心**：Shell 的「添加应用 → 应用中心」会展示管理员上传的应用（含可见性与授权控制），并同时展示随仓库构建的内置示例应用「轻笔记」与「番茄专注」；「第三方商店」Tab 保留添加第三方静态 JSON 应用商店的能力。
- **自动检查与自动更新**：进入启动台 `/apps/` 后会自动检查已安装应用是否有新版本，在对应图标上标记「新」并可通过右键菜单更新；每个应用可在右键菜单中单独开启「自动更新」，开启后打开启动台或子应用页面时若检测到新版本会自动完成更新并刷新应用；在线 iframe 与本地 ZIP 导入的应用会自动跳过。
- **应用可见性**：

  | 可见性 | 普通用户（未授权） | 普通用户（管理员授权后） | 未登录用户 |
  | --- | --- | --- | --- |
  | `public` | 可见、可直接安装 | 可见、可直接安装 | 可见、可直接安装 |
  | `protected` | 可见、不可安装 | 可见、可安装 | 可见、不可安装 |
  | `private` | 不可见 | 可见、可安装 | 不可见 |

  > 管理员与安装员角色不受上表限制，始终可查看并安装全部应用。

- **应用版本与标签**：当前只保留并分发最新版本；上传 `.zip` 后会自动解析包内 `mortix-manifest.json` 的 `visibility`（初始可见性）与 `tags`（标签）并填入上传表单。重复上传相同 `app.id` 的 `.zip` 会创建新版本并清理旧安装包，同时自动沿用旧版本可见性，并合并旧版本标签与包内 `mortix-manifest.json` 的 `tags`（上传时填写的补充标签也会合并去重）。数据库通过 `app_versions` 表（含 `version` / `is_current` / `status`）预留未来多版本能力。
- **统一增量同步接口**：Shell 通过 `@mortix/sdk` 向子应用统一暴露 `mortix.sync`，子应用无需处理登录态、请求、离线队列与冲突存储。

### 同步架构（极简服务端增量同步）

服务端不解析任何子应用的业务字段，只保存通用「变更日志信封（Change Envelope）」与全局单调递增游标 `seq`，并按 `user_id + app_id` 严格隔离不同用户、不同应用的数据：

```text
子应用本地表 (mortix.storage / 自有 IndexedDB)
        │  mortix.sync.upsert / delete
        ▼
Shell 统一同步层 (mortix-sync IndexedDB)
  ├── outbox      待推送变更队列（支持离线）
  ├── cursors     每个用户 + appId 的 lastPulledSeq
  ├── revs        已知服务端记录版本（用于乐观并发）
  └── conflicts   冲突草稿（conflict-copy 策略）
        │  POST /api/sync/push  /  GET /api/sync/pull
        ▼
Cloudflare Worker (D1)
  ├── sync_changes  变更日志信封 + seq + eventId 幂等键 + (user_id, app_id) 索引
  └── sync_records  当前最新态快照（便于导出或未来对接 ERP）
```

- `push`：按 `eventId` 幂等去重；当服务端当前 `rev > baseRev` 时返回 `conflicts[]`（附服务端最新记录与 `seq`），不会静默覆盖。
- `pull`：按 `sinceSeq` 增量拉取，返回 `{ changes, nextSeq, hasMore }`。
- SDK 冲突策略：`lww`（自动 rebase 重试，适合 settings/filters）与默认的 `conflict-copy`（保留服务端权威版本，本地改动进入冲突草稿等待用户处理）。
- 单条 `payload` 仅建议存放轻量 JSON，大附件请走对象存储并在信封中保存 `fileKey` / `sha256`。

### 子应用接入同步 API

```ts
import { createMortixApp } from '@mortix/sdk'

const mortix = createMortixApp({ appId: 'my-tool' })

// 当前账号同步状态（未登录时 loggedIn=false，不抛错）
const status = await mortix.sync.status()

// 写入本地同步队列（登录后自动防抖 flush；离线时保留在 outbox）
await mortix.sync.upsert('orders', order.id, order)
await mortix.sync.delete('orders', order.id)

// 立即推送；未登录/离线会安全跳过并保留队列
await mortix.sync.flush()

// 拉取该 appId 的增量变更并按需应用
const { changes, nextSeq } = await mortix.sync.pull({ limit: 200 })

// 冲突处理
const conflicts = await mortix.sync.getConflicts()
await mortix.sync.resolveConflict(conflicts[0].id, 'keep-local')
```

> 容器内（iframe）调用会通过 `postMessage` RPC 转发给 Mortix Shell 执行；独立窗口 `/p/<appId>/` 使用同一套引擎直连同源 API，两套入口行为一致。示例应用 `examples/app-notes` 已接入该接口。

### 主要 HTTP API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/auth/register` | 注册账号（`ALLOW_REGISTRATION=false` 或管理中心关闭后不可用） |
| `POST` | `/api/auth/login` / `logout` | 登录 / 退出（HttpOnly Cookie 会话） |
| `GET` | `/api/auth/me` | 当前登录用户 |
| `GET` | `/api/auth/config` | 公开认证配置（当前是否允许自助注册） |
| `GET` | `/api/apps` | 当前调用者可见的应用列表（含 `access.canInstall`） |
| `GET` | `/api/apps/:id/mortix-manifest.json` | 应用清单 |
| `GET` | `/api/apps/:id/package.zip` | 应用安装包（受授权校验保护） |
| `GET` | `/api/apps/:id/icon` | 应用图标 |
| `GET/PUT` | `/api/launcher/order` | 读取 / 保存当前登录用户的启动台应用排序（需登录） |
| `GET` | `/api/url-meta?url=` | 服务端抓取目标网页的 `title` / `description` / `iconUrl` / `siteName`（仅限公网 http/https，含 SSRF 防护） |
| `GET` | `/api/url-meta/config` | 公开读取当前生效的在线网址信息代理模板（`urlMetaProxy`，未配置时为 `null`） |
| `POST` | `/api/sync/push` | 批量推送变更信封（需登录） |
| `GET` | `/api/sync/pull?appId=&sinceSeq=&limit=` | 增量拉取变更（需登录） |
| `POST` | `/api/deploy/apps` / `/api/deploy/apps/:id` | 使用用户 Deploy Token（`Authorization: Bearer <token>`）上传新应用或更新指定应用 |
| `GET/POST/PATCH/DELETE` | `/api/admin/users...` | 管理员用户管理 |
| `GET/POST` | `/api/admin/users/:id/deploy-tokens` | 查看/创建指定用户的 Deploy Token（创建时返回一次明文） |
| `DELETE` | `/api/admin/users/:id/deploy-tokens/:tokenId` | 删除（吊销）指定 Deploy Token |
| `PUT/POST` | `/api/admin/users/:id/grants` | 管理用户的应用授权 |
| `GET/POST/PATCH/DELETE` | `/api/admin/apps...` | 管理员应用包上传、可见性与标签调整及删除 |
| `PUT` | `/api/admin/apps/:id/grants` | 管理应用可访问的用户集合 |
| `GET` | `/api/admin/sync` | 查看用户同步数据概览（按 user_id + app_id 聚合） |
| `GET` | `/api/admin/sync/records` | 查看同步当前记录（支持 `userId` / `appId` / `collection` 过滤与分页） |
| `GET` | `/api/admin/sync/changes` | 查看同步变更历史（支持 `userId` / `appId` / `collection` 过滤与分页） |
| `GET/PUT` | `/api/admin/settings` | 查看/覆盖系统设置（`allowRegistration`、`sessionTtlDays`、`urlMetaProxy`，传 `null` 恢复环境变量默认） |

### Deploy Token 与 GitHub Actions 直接发版

在管理中心「用户管理 → Deploy Token」为应用作者创建 Token 后，可在应用的 GitHub Actions 中直接上传/更新应用（无需手工下载 zip 再上传）：

```yaml
- name: 上传到 Mortix
  if: github.event_name == 'push'
  env:
    MORTIX_URL: ${{ vars.MORTIX_URL }}
    MORTIX_DEPLOY_TOKEN: ${{ secrets.MORTIX_DEPLOY_TOKEN }}
  run: |
    curl --fail-with-body -sS -X POST "${MORTIX_URL%/}/api/deploy/apps/my-app-id" \
      -H "Authorization: Bearer ${MORTIX_DEPLOY_TOKEN}" \
      -F "package=@my-app-mortix-v1.0.0.zip"
```

- `POST /api/deploy/apps` 直接按应用包内 `mortix-manifest.json` 的 `id` 新建或更新应用；`POST /api/deploy/apps/:appId` 会额外校验应用包 ID 与目标应用一致。
- 管理员 Token 可更新任意应用；普通用户的 Token 只能新建应用或更新由该用户创建的应用，且仍会沿用旧版本可见性并合并标签。
- 每次成功鉴权的请求都会更新对应 Token 的「最近使用时间」；Token 仅创建时显示一次明文，请保存到仓库 Secrets（`MORTIX_DEPLOY_TOKEN`）与 Variables（`MORTIX_URL`）。

### 本地全栈运行

```bash
pnpm install
pnpm build
echo 'ADMIN_PASSWORD=mortix-admin' > .dev.vars   # 可选：本地管理员密码（已加入 .gitignore）
pnpm dev:worker                                  # 启动 Worker（默认 http://127.0.0.1:8787）
```

- Mortix 首页（项目介绍）：`http://127.0.0.1:8787/`
- Mortix 启动台：`http://127.0.0.1:8787/apps/`
- 管理中心：登录管理员账号后通过右上角用户菜单 →「管理中心」打开弹窗
- 本地首次访问 `/api/*` 时，Worker 会自动在本地 D1 中建表（无需手动执行 `db:migrate:local`）
- 配置 `.dev.vars` 后管理员为 `admin` / `mortix-admin`；不配置时首个注册账号会自动成为管理员
- 本地开发也可用 `pnpm db:migrate:local` 手动执行迁移文件，效果等价
- 应用上传包结构：`mortix-manifest.json` 位于 `.zip` 根目录或单层子目录，与 Mortix 安装包规范一致。

---

## 快速开始

### 环境要求

- Node.js `>= 20`（当前使用 `v22`）
- `pnpm` `>= 10`

### 1. 安装依赖与全量构建

```bash
pnpm install
pnpm build
```

`pnpm build` 会依次构建 `@mortix/sdk`、两个示例 Vue 3 应用（`quick-notes` 与 `focus-timer`）、生成示例第三方商店目录 `examples/registry/dist/`，并最终编译统一的 `@mortix/shell` SPA（产出 `/apps/` 启动台入口）及其包含精确预缓存清单的 `dist/sw.js`。

首页展示行为可通过构建期环境变量 `VITE_HOME_MODE` 控制：

- 默认（未设置或 `intro`）：`/` 展示 Mortix 项目介绍页，`/apps/` 展示启动台；
- 设为 `apps`（兼容旧值 `my`）：`/` 直接展示启动台，不展示项目介绍页，例如：

```bash
VITE_HOME_MODE=apps pnpm build
```

在 Cloudflare Workers Builds 中可在构建环境变量里设置 `VITE_HOME_MODE=apps`。

### 2. 开发模式启动

```bash
pnpm dev
```

这会同时启动：
- **Mortix 开发服务器**：`http://localhost:5173/`（介绍页）与 `http://localhost:5173/apps/`（启动台；管理中心从右上角用户菜单打开弹窗）
- **本地 CORS 示例第三方应用商店**：`http://localhost:4174/`（`http://localhost:4174/registry.json`）

### 3. 生产预览与真实离线测试（推荐）

由于 Vite 开发服务器依赖实时模块编译，完整测试 Service Worker 预缓存与断网离线运行请使用生产预览模式：

```bash
pnpm build
pnpm preview:all
```

- 打开 `http://localhost:4173/`（默认展示 Mortix 介绍页，点击「打开 Mortix」进入 `/apps/`；若使用 `VITE_HOME_MODE=apps` 构建则首页直接是启动台）。
- 在启动台点击顶部 **添加应用** 打开「发现应用」弹窗：
  - **应用中心** Tab 内置展示「轻笔记」与「番茄专注」两个示例应用，可直接点击安装（安装包来自同源静态目录 `/store/`，联网刷新后即可离线使用）；
  - **手动安装** Tab 提供「从 URL / ZIP 安装」与「添加网址应用」：前者可输入 `http://localhost:4174/apps/quick-notes/` 或 `http://localhost:4174/apps/quick-notes.zip` 测试 **远程 URL / ZIP 安装**，也可导入本地 `.zip` 安装包；后者可直接把任意 `http(s)` 网址添加为在线 iframe 子应用（需要联网，不支持离线与安装到桌面）；
  - **第三方商店** Tab 中添加 `http://localhost:4174/registry.json`（`pnpm dev` / `pnpm preview:all` 会启动示例商店服务），即可浏览示例第三方商店应用。
- 在 **轻笔记** 中新建一条笔记并置顶，确认顶部/右下角宿主提示与自动保存。
- 点击 **安装到桌面 → 在独立窗口打开并安装**，在新窗口打开 `http://localhost:4173/p/quick-notes/`：
  - 验证刚刚在容器内创建的笔记立即出现在独立模式中；
  - 在 Chrome / Edge 下会看到右下角浮动条提供的 **「安装到桌面」** 按钮（iOS Safari 下会提示通过分享菜单「添加到主屏幕」）。
- **断网/失联验证**：此时关掉 `4174` 远程商店进程（或直接在浏览器 DevTools 勾选 `Offline`），重新刷新 `/`、`/apps/` 与 `/p/quick-notes/`，静态资源都来自同一个 Service Worker 预缓存，壳与管理中心弹窗资源同样可离线加载；应用依然 100% 正常可用。
- **排序与卸载验证**：回到启动台拖动图标调整顺序（登录后会同步到账号）；右键 / 长按图标选择 **卸载应用** 并勾选「同时清除该应用的本地数据」，再访问 `/p/quick-notes/`，Service Worker 会返回友好的 **「应用未安装或已卸载」** 提示页。

### 4. 类型检查与单元测试

```bash
pnpm typecheck
pnpm test
```

---

## 部署到 Cloudflare Workers（单项目静态资源部署）

仓库根目录已包含 [wrangler.jsonc](file:///workspace/wrangler.jsonc)：同一 Worker 通过 `ASSETS` 绑定托管 `apps/shell/dist`（含 `/` 介绍页与 `/apps/` 启动台静态页面，管理中心为 SPA 内弹窗），并处理 `/api/*` 动态接口。

**D1 与 R2 已按 cika 的方式配置为首次部署自动创建，无需手动创建或填写 ID：**

- D1 绑定省略了 `database_id`，Wrangler 在首次 `wrangler deploy` 时自动创建并绑定名为 `mortix-db` 的数据库
- R2 绑定保留 `bucket_name: mortix-app-packages`，桶不存在时 Wrangler 部署时自动创建并绑定
- Worker 首次处理 `/api/*` 请求时通过 [db.ts](file:///workspace/apps/worker/src/db.ts) 自动执行版本化建表迁移，因此无需手动运行 `wrangler d1 migrations apply --remote`
- `keep_vars = true` 会保留你在 Cloudflare Dashboard 配置的变量与 Secret，Git 自动部署不会清除它们

> 前提：Cloudflare 账号需先开通 R2（免费额度内不收费）。若账号无自动创建权限导致首次部署失败，可手动执行 `npx wrangler d1 create mortix-db` 与 `npx wrangler r2 bucket create mortix-app-packages` 后重新部署，无需修改 `wrangler.jsonc`。后续新增数据库表结构时，请同步维护 `apps/worker/migrations/` 与 `apps/worker/src/db.ts` 两处迁移定义。

### 方式一：Git 自动部署（Cloudflare Workers Builds，零手动资源创建）

在 Cloudflare Dashboard → **Workers & Pages → Create → Import a repository** 中连接本仓库，使用以下构建配置：

- **Root directory**：`/`
- **Build command**：`pnpm build`
- **Deploy command**：`npx wrangler deploy`
- **Node version**（可选环境变量）：`NODE_VERSION=22`（`package.json` 已固定 `packageManager: "pnpm@12.21.0"`）

首次部署会自动创建并绑定 D1 `mortix-db` 与 R2 `mortix-app-packages`，随后在 Worker → **Settings → Variables and Secrets** 添加 Secret：

- `ADMIN_PASSWORD`：管理中心管理员登录密码（必需，避免使用弱密码）
- 可选普通变量：`ADMIN_USERNAME`（默认 `admin`）、`ALLOW_REGISTRATION`（设 `false` 关闭自助注册）、`SESSION_TTL_DAYS`（默认 `30`）
- 可选变量 `URL_META_PROXY`：在线网址应用的公共代理模板（须为包含 `{url}` 占位符的 http/https 地址，如 `https://any.paddings.cn/gh-proxy/{url}`），`{url}` 会被替换为完整目标网址。配置后前端会优先通过该代理直接抓取目标页面信息，失败或未配置时回退到 CF 后端 `/api/url-meta`；也可在「用户菜单 → 管理中心 → 系统设置」中覆盖
- 以上配置也可登录后在「用户菜单 → 管理中心 → 系统设置」页面中覆盖并保存到 D1，重复保存可随时清除覆盖恢复环境变量默认值

首次访问 `/api/*`（打开 Shell 或 `/apps/` 即可）会自动建表并写入管理员账号。若未配置 `ADMIN_PASSWORD`，首个注册账号会自动成为管理员。

### 方式二：本地 CLI 部署

```bash
pnpm install
pnpm build
npx wrangler deploy                 # 自动创建并绑定 D1 + R2，首次访问时自动建表
npx wrangler secret put ADMIN_PASSWORD
```

首次部署后访问：

- `https://<你的 worker 域名>/`：Mortix 首页（项目介绍）
- `https://<你的 worker 域名>/apps/`：Mortix 启动台（应用图标网格）
- 管理中心：登录管理员账号后通过右上角用户菜单 →「管理中心」打开弹窗

> `wrangler.jsonc` 已移除明文 `ADMIN_PASSWORD`，请通过 Secret 配置；本地开发使用 `.dev.vars`（已忽略提交）。
>
> **重要（HTTPS 要求）**：由于浏览器安全规范将 Cache Storage（`caches`）与 Service Worker 限制在 **安全上下文（Secure Context）** 中（即 `https://` 或本机 `http://localhost`），**线上部署版本必须通过 `https://` 访问**，否则应用安装与离线托管将无法使用。绑定自定义域名时，请在 Cloudflare 开启 **Always Use HTTPS**；若自建服务器托管，请通过 Nginx / Caddy 等反向代理配置有效 TLS 证书并跳转 HTTPS。

---

## 开发并发布自己的远程 Mortix 应用

### 使用 AI Agent Skill 快速开发规范子应用（推荐）

仓库在 [skills/create-mortix-app/](./skills/create-mortix-app/SKILL.md) 内置了标准的 Agent Skill（含零依赖客户端 SDK、Vite 清单插件、已有 Web 应用迁移手册、GitHub Release 打包工作流模板、`mortix-manifest.json` 生成器与规范校验脚本），可直接分发给任意 AI Coding Agent：

- **使用 `npx skills` 一键添加**（支持 Claude Code、Cursor、Codex、OpenCode、CodeBuddy 等 50+ Agent）：
  ```bash
  npx skills add ai-is-fun/Mortix --skill create-mortix-app
  ```
- **在 WorkBuddy 中添加**：直接从 [GitHub Release (`skills-latest`)](https://github.com/ai-is-fun/Mortix/releases/download/skills-latest/create-mortix-app.zip) 下载 CI 自动构建的 `create-mortix-app.zip`（或本地执行 `pnpm pack:skill` 生成 `dist/skills/create-mortix-app.zip`，`SKILL.md` 已位于压缩包根目录），在 WorkBuddy **「专家·技能·连接器 → 技能 → 添加技能 → 上传技能」** 直接上传导入；或复制到 `~/.workbuddy/skills/create-mortix-app/`。

详细说明与提问示例见 [skills/README.md](./skills/README.md)。

---

### 手动开发步骤（Vue 3 + Vite 示例）

任何支持 CORS 的静态托管（GitHub Pages、Cloudflare Pages、Vercel、Nginx 等）都可以作为 Mortix 的远程应用源。以 **Vue 3 + Vite** 为例：

1. 在项目中配置相对路径构建（`base: './'`），并接入 `@mortix/sdk/vite` 插件：

```ts
// vite.config.ts
import vue from '@vitejs/plugin-vue'
import { mortixAppPlugin } from '@mortix/sdk/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  plugins: [
    vue(),
    mortixAppPlugin({
      id: 'my-tool',
      name: '我的小工具',
      version: '0.1.0',
      description: '支持离线运行的个人工具',
      themeColor: '#2563eb',
      icons: [
        { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      ],
      permissions: ['storage', 'notify'],
    }),
  ],
})
```

2. 在应用代码中通过 `@mortix/sdk` 与宿主及本地存储交互（容器内和独立桌面窗口写法完全一致）：

```ts
import { createMortixApp } from '@mortix/sdk'

const mortix = createMortixApp({ appId: 'my-tool' })

// 读写本地隔离 KV 存储
const items = (await mortix.storage.get<string[]>('items')) ?? []
await mortix.storage.set('items', [...items, '新条目'])

// 发送提示（容器内调用宿主 Toast，独立模式自动降级为应用内 Toast）
await mortix.notify('保存成功', 'success')

// 同步宿主浅色 / 深色主题
const theme = await mortix.theme.get()
mortix.theme.onChange((nextTheme) => {
  document.documentElement.dataset.theme = nextTheme
})
```

3. 执行 `vite build` 后会在 `dist/` 下自动生成 `mortix-manifest.json`。你可以：
   - 将 `dist/` 直接部署到开启 CORS（`Access-Control-Allow-Origin: *`）的静态地址，把该 URL 填入 Mortix 安装；
   - 或将 `dist/` 打包为 `.zip`（支持 `mortix-manifest.json` 在包根目录或单层子目录，如 `dist/mortix-manifest.json`），通过带 CORS 的 `.zip` 直链安装，或在无 CORS 条件下直接本地导入 `.zip`。

### 静态应用商店索引 (`registry.json`)

只需维护一个静态 JSON 文件即可接入 Mortix 的 **添加应用 → 第三方商店 → 添加源**（支持 `manifestUrl` 或 `.zip` 形式的可选 `packageUrl`）：

```json
{
  "schemaVersion": 1,
  "name": "我的应用商店",
  "updatedAt": "2026-12-16T00:00:00Z",
  "apps": [
    {
      "id": "my-tool",
      "name": "我的小工具",
      "version": "0.1.0",
      "description": "支持离线运行的个人工具",
      "tags": ["效率"],
      "manifestUrl": "./apps/my-tool/mortix-manifest.json",
      "packageUrl": "./apps/my-tool.zip",
      "iconUrl": "./apps/my-tool/icons/icon-192.png"
    }
  ]
}
```

---

## 平台 PWA 安装说明与后续演进方向

### 平台差异说明

- **桌面端 Chrome / Edge**：完全支持为 Mortix 壳（`/apps/`）和各个子应用（`/p/<appId>/`）分别生成独立窗口桌面应用并离线运行。
- **iOS Safari**：可通过底部分享菜单 → **「添加到主屏幕」** 为子应用创建独立主屏图标，并结合 Service Worker 完整离线运行。
- **Android Chrome**：由于 Android Chrome 安装真 WebAPK 时其云端服务会尝试直接回源抓取 `manifest.webmanifest`，纯前端无后端场景下可能会降级为主屏快捷方式（仍可独立打开与离线使用）。若后续需要 Android 完整 WebAPK，只需在边缘网关（如 Cloudflare Workers）对 `/p/<appId>/manifest.webmanifest` 返回真实静态清单即可。

### 后续演进方向

- **应用商店与版本治理**：支持多商店订阅、更新提醒徽标、清单数字签名校验与更细粒度的权限弹窗授权。
- **非可信第三方应用强隔离**：当前 v0.1 侧重自建或可信来源的个人工具（同源子路径共享 SW）。若未来开放任意未审核第三方上架商店，建议采用子域名通配符（`<appId>.apps.example.com`）实现浏览器级 Origin 隔离。
- **Local-First 数据同步**：已通过 `@mortix/sdk` 的 `mortix.sync` 与 Cloudflare Worker + D1 落地增量同步（离线 Outbox、游标、幂等、冲突草稿与 `lww` 策略）；后续可扩展配额计费、多版本应用与 CRDT/大附件对象存储。
