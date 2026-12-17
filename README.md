# Mortix

轻量级纯前端 **Web-App 插件容器与离线应用平台（PWA）**，基于 **Vue 3 + Vite + TypeScript** 构建。

Mortix 允许用户直接通过 **远程 URL**（应用目录、`mortix-manifest.json` 或 `.zip` 压缩包）、**本地 `.zip` 导入** 或 **静态 JSON 应用商店索引** 安装独立的 Web 应用，将其静态资源完整缓存到本地，并由宿主根 Service Worker 在隔离的子路径作用域下托管运行——从而同时实现：

- **轻量离线宿主壳（Shell PWA）**：壳本身支持离线启动与桌面安装（`/shell/`）。
- **远程 / ZIP 本地化安装**：自动拉取 `mortix-manifest.json`（或解压远程/本地 `.zip` 安装包）及其声明的全部静态资源，离线后彻底脱离原远程服务器运行。
- **子应用独立桌面安装（PC / 手机）**：每个已安装应用拥有互不冲突的独立入口（`/p/<appId>/`）与动态合成的 `manifest.webmanifest`，可单独添加到电脑桌面或手机主屏幕。
- **容器内 / 独立运行共享数据**：无论在 Mortix 容器内 `<iframe>` 中运行，还是从桌面独立图标启动，应用通过 `@mortix/sdk` 读写同一份按 `appId` 隔离的本地 IndexedDB 数据。
- **彻底卸载**：一键清空该应用的 Cache Storage 静态包缓存，并可选择同步清理其本地 IndexedDB 业务数据；桌面残留的旧快捷方式打开时会显示友好的已卸载提示页。

---

## 目录结构

```text
Mortix/
├── apps/
│   └── shell/               # @mortix/shell: 宿主 PWA 壳、根 Service Worker 与应用管理界面
├── packages/
│   └── sdk/                 # @mortix/sdk: 浏览器端协议/存储/RPC SDK 与 Vite 构建插件 (@mortix/sdk/vite)
├── examples/
│   ├── app-notes/           # 示例应用 1：轻笔记 (quick-notes, Vue 3 + Vite)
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
        ShellRoute["/shell/* (Shell 作用域)"]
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

1. **解决跨域 `iframe` 无法离线与无法卸载清理的问题**：如果只是直接用 `<iframe>` 嵌套外部网址，宿主既不能缓存对方资源，也无法控制其离线安装与卸载后的本地数据清理。Mortix 在安装时把远程静态包一次性拉入 `mortix-app-<appId>`，运行与远程源完全解耦。
2. **宿主与子应用互不抢占 PWA 安装名额**：浏览器按 Manifest 的 `id` / `scope` 区分不同应用。Mortix Shell 使用 `/shell/`，每个子应用使用 `/p/<appId>/`，彼此严格互斥不重叠。
3. **同源沙箱与数据一致**：容器内 `<iframe>` 携带 `sandbox="allow-scripts allow-same-origin ..."`（必须保留 `allow-same-origin` 才能受根 Service Worker 拦截），并通过严格的 `origin` + `event.source` 校验绑定 `activeAppId`；独立打开 `/p/<appId>/` 时，`@mortix/sdk` 自动切换为直连 `mortix-app-data`，两套入口读写完全一致的本地数据。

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

`pnpm build` 会依次构建 `@mortix/sdk`、两个示例 Vue 3 应用（`quick-notes` 与 `focus-timer`）、生成示例商店目录 `examples/registry/dist/`，并最终编译 `@mortix/shell` 及其包含精确预缓存清单的 `dist/sw.js`。

### 2. 开发模式启动

```bash
pnpm dev
```

这会同时启动：
- **Mortix Shell 开发服务器**：`http://localhost:5173/shell/`
- **本地 CORS 示例应用商店**：`http://localhost:4174/`（`http://localhost:4174/registry.json`）

### 3. 生产预览与真实离线测试（推荐）

由于 Vite 开发服务器依赖实时模块编译，完整测试 Service Worker 预缓存与断网离线运行请使用生产预览模式：

```bash
pnpm build
pnpm preview:all
```

- 打开 `http://localhost:4173/`（会自动跳转到 `/shell/`）。
- 前往 **发现与安装**：
  - 可以直接在文本框输入 `http://localhost:4173/store/apps/quick-notes/` 或 `http://localhost:4173/store/apps/quick-notes.zip` 测试 **远程 URL / ZIP 安装**，也可点击「导入本地 .zip」或直接拖入 `.zip` 安装包；
  - 也可以在下方 **Mortix 官方示例商店** 卡片列表中一键安装 `番茄专注`。
- 在 **轻笔记** 中新建一条笔记并置顶，确认顶部/右下角宿主提示与自动保存。
- 点击 **安装到桌面 → 在独立窗口打开并安装**，在新窗口打开 `http://localhost:4173/p/quick-notes/`：
  - 验证刚刚在容器内创建的笔记立即出现在独立模式中；
  - 在 Chrome / Edge 下会看到右下角浮动条提供的 **「安装到桌面」** 按钮（iOS Safari 下会提示通过分享菜单「添加到主屏幕」）。
- **断网/失联验证**：此时关掉 `4174` 远程商店进程（或直接在浏览器 DevTools 勾选 `Offline`），重新刷新 `/shell/` 与 `/p/quick-notes/`，应用依然 100% 正常可用。
- **卸载验证**：回到 Mortix 点击 **卸载** 并勾选「同时清除该应用的本地数据」，再访问 `/p/quick-notes/`，Service Worker 会返回友好的 **「应用未安装或已卸载」** 提示页。

### 4. 类型检查与单元测试

```bash
pnpm typecheck
pnpm test
```

---

## 部署到 Cloudflare Workers（单项目静态资源部署）

仓库根目录已包含 [wrangler.jsonc](file:///home/antigravity/ai-is-fun/Mortix/wrangler.jsonc) 与 Cloudflare `_headers` / `404.html` 配置，并将官方应用商店自动打包至 `apps/shell/dist/store/`。

### 方式一：Git 自动部署（Cloudflare Workers Builds）

在 Cloudflare Dashboard → **Workers & Pages → Create → Import a repository** 中连接本仓库，使用以下构建配置：

- **Root directory**：`/`
- **Build command**：`pnpm build`
- **Deploy command**：`npx wrangler deploy`
- **Node version**（可选环境变量）：`NODE_VERSION=22`（`package.json` 已固定 `packageManager: "pnpm@12.21.0"`）

### 方式二：本地 CLI 一键部署

```bash
pnpm install
pnpm build
npx wrangler deploy
```

> **提示**：默认内置的 `/store/registry.json` 已带 CORS 响应头，部署后即可直接在线体验浏览商店、安装应用、独立 PWA 桌面安装、断网离线运行与卸载。后续若将应用商店拆为独立域名，只需在部署宿主壳时设置环境变量 `VITE_DEFAULT_REGISTRY_URL=https://你的商店域名/registry.json` 即可。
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

只需维护一个静态 JSON 文件即可接入 Mortix 的 **发现与安装 → 添加源**（支持 `manifestUrl` 或 `.zip` 形式的可选 `packageUrl`）：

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

- **桌面端 Chrome / Edge**：完全支持为 Mortix 壳（`/shell/`）和各个子应用（`/p/<appId>/`）分别生成独立窗口桌面应用并离线运行。
- **iOS Safari**：可通过底部分享菜单 → **「添加到主屏幕」** 为子应用创建独立主屏图标，并结合 Service Worker 完整离线运行。
- **Android Chrome**：由于 Android Chrome 安装真 WebAPK 时其云端服务会尝试直接回源抓取 `manifest.webmanifest`，纯前端无后端场景下可能会降级为主屏快捷方式（仍可独立打开与离线使用）。若后续需要 Android 完整 WebAPK，只需在边缘网关（如 Cloudflare Workers）对 `/p/<appId>/manifest.webmanifest` 返回真实静态清单即可。

### 后续演进方向

- **应用商店与版本治理**：支持多商店订阅、更新提醒徽标、清单数字签名校验与更细粒度的权限弹窗授权。
- **非可信第三方应用强隔离**：当前 v0.1 侧重自建或可信来源的个人工具（同源子路径共享 SW）。若未来开放任意未审核第三方上架商店，建议采用子域名通配符（`<appId>.apps.example.com`）实现浏览器级 Origin 隔离。
- **Local-First 数据同步**：在宿主与 `@mortix/sdk` 层统一扩展增量同步协议（如 TinyBase / CRDT / WebDAV），让所有已安装插件天然获得跨设备同步能力。
