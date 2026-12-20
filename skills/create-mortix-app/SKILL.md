---
name: create-mortix-app
display_name: Mortix 子应用开发助手
display_name_en: Create Mortix App
description: Build, migrate, validate, and publish compliant Mortix sub-apps (offline web-app plugins). Use when creating a new Mortix sub-app, adapting an existing web app for Mortix, configuring mortix-manifest.json or registry.json, or integrating Mortix SDK storage, theme sync, and notifications.
description_zh: 从零创建、迁移改造、自动校验并发布符合 Mortix 规范的纯前端离线子应用，内置零依赖 SDK、Vite 插件、图标生成与校验脚本。
description_en: Build, migrate, validate, and publish compliant Mortix offline web-app plugins with bundled zero-dependency SDK, Vite plugin, icon generator, and validator scripts.
examples_zh:
  - "帮我从零创建一个 Mortix 待办清单子应用（id 为 todo-board），用 Vue 3 + Vite 实现并通过规范校验"
  - "把这个现有的 React 小工具改造成 Mortix 离线子应用，接入本地数据存储和深浅色主题同步"
  - "帮我检查 dist 目录下的 Mortix 子应用构建产物是否合规，并生成对应的 registry.json"
examples_en:
  - "Create a new Mortix offline sub-app for a habit tracker (id: habit-tracker) with Vue 3 + Vite and validate the build"
  - "Migrate this existing web tool into a Mortix sub-app with isolated storage and light/dark theme sync"
  - "Validate my Mortix sub-app dist build and generate a static registry.json with CORS hosting config"
version: 0.2.0
author: Mortix
metadata:
  author: Mortix
  version: "0.2.0"
---

# Mortix 子应用开发指南

本技能用于指导 AI Agent 从零创建、迁移改造、自动化校验并发布符合 **Mortix** 规范的纯前端离线子应用（支持 Vue / React / Svelte / 原生 HTML+JS）。

---

## 1. Mortix 运行时心智模型

开发任何子应用前，先理解宿主运行的 5 个核心事实：

1. **安装即本地化缓存**：用户在 Mortix 输入远程 URL 或商店条目后，宿主按 `mortix-manifest.json` 的 `files` 列表将全部静态资源一次性拉取并存入浏览器 `Cache Storage`（`mortix-app-<appId>`），运行时完全脱离原远程服务器。
2. **双入口同源子路径托管**：宿主根 Service Worker（scope `/`）把每个已安装子应用虚拟托管在独立子路径 **`/p/<appId>/`** 下，并在返回 HTML 时动态注入 `<base href="/p/<appId>/">`、独立 PWA `manifest.webmanifest` 与安装助手脚本。
3. **容器内 / 独立窗口双模式运行**：子应用既在宿主 `<iframe>`（`embedded` 模式）中打开，也能从桌面/手机主屏独立窗口（`standalone` 模式）打开，甚至直接用 `vite dev` 本地调试。
4. **按 `appId` 隔离且双端共享同一份数据**：通过 Mortix SDK 读写数据时，`embedded` 模式走 `postMessage` RPC（`mortix:rpc:v1`），`standalone` 模式自动直连同源 IndexedDB `mortix-app-data`（以 `${appId}:${key}` 隔离），两套入口数据实时互通，且卸载应用时可一并清空。
5. **版本比对即更新**：宿主通过 `remoteManifest.version !== installedManifest.version` 检测更新；更新时只替换静态包缓存，完整保留用户的 `mortix-app-data` 数据。

---

## 2. 先判断工作模式

动手前确认当前项目处于哪种场景：

- **场景 A：独立外部项目（默认推荐）**：在独立仓库或任意新目录中开发，最终部署到任意支持 CORS 的静态托管（GitHub Pages、Cloudflare Pages/Workers、Vercel、Nginx 等）。
  - 使用本技能内置的零依赖资产：[assets/mortix-client.ts](assets/mortix-client.ts) 与 [assets/vite-plugin-mortix.ts](assets/vite-plugin-mortix.ts)（非 Vite 构建则用 [scripts/generate-manifest.mjs](scripts/generate-manifest.mjs)）。
- **场景 B：Mortix Monorepo 内部示例（`examples/app-*`）**：在 Mortix 主仓库内开发官方示例应用。
  - 直接依赖 workspace 包 `@mortix/sdk` 与 `@mortix/sdk/vite`，构建后按 [references/manifest-and-registry.md](references/manifest-and-registry.md) 第 6 节接入官方演示商店脚本与根目录脚本。
- **场景 C：改造已有 Web 应用 / PWA**：已有线上部署，需要额外产出 Mortix 子应用而不破坏原站点。
  - 推荐**双构建共存**（原 `build` 保持不动，新增 `vite build --mode mortix` 输出到 `dist/`），用构建期 alias 替换存储/主题/SW 模块，不写运行时分支。
  - 完整改造模式（双模式 Vite 配置、同步 API 桥接异步存储、启动水合、Tailwind 暗色覆盖、联网应用默认 API 地址、CI Release 发布）见 [references/migration-playbook.md](references/migration-playbook.md)，可直接复用 [assets/vite-config-mortix.example.ts](assets/vite-config-mortix.example.ts)。

---

## 3. 标准开发与迁移流程（6 步）

### 第 1 步：确定应用身份与元数据

为子应用确定唯一标识与品牌色：
- `id`：必须匹配 `/^[a-z0-9][a-z0-9-]{1,48}$/`（2~49 位小写字母、数字或连字符，字母或数字开头，如 `markdown-deck`），发布后不可变更。
- `name` / `shortName`：简洁中文或英文名称；`version` 建议从 `package.json` 单一来源读取（如 `"0.1.0"`）。
- `themeColor` / `backgroundColor`：选定 1 个主强调色（如 `#2563eb`）及对应浅色启动底色。
- `tags`：可选应用标签数组（如 `["效率", "笔记"]`），上传到管理中心时会自动读取并填入标签输入框，同时与旧版本标签合并。
- `visibility`：可选初始可见性（`public` / `protected` / `private`），上传到管理中心时会自动读取并填入初始可见性下拉框。
- `icons`：准备真实的 `192×192` 与 `512×512` PNG 图标，放置于 `public/icons/icon-192.png` 与 `public/icons/icon-512.png`（可直接用 [scripts/generate-icons.mjs](scripts/generate-icons.mjs) 零依赖生成）。

### 第 2 步：配置构建与相对路径

**Vite 项目**：
1. 在 `vite.config.ts` 中强制设置 **`base: './'`**（严禁使用默认 `'/'`）。已有项目的推荐做法是新增 `--mode mortix` 双构建（普通构建保持原 `base` 与输出目录，Mortix 构建输出到独立 `dist/`），模板见 [assets/vite-config-mortix.example.ts](assets/vite-config-mortix.example.ts)。
2. 复制 [assets/vite-plugin-mortix.ts](assets/vite-plugin-mortix.ts) 到项目（或 Monorepo 中从 `@mortix/sdk/vite` 导入 `mortixAppPlugin`），并配置 `mortixAppPlugin({ id, name, shortName, version, description, themeColor, backgroundColor, icons, permissions: ['storage', 'notify'] })`。
3. 推荐通过 `define: { __APP_VERSION__: JSON.stringify(pkg.version) }` 注入版本号供界面徽标显示（并在 `src/env.d.ts` 声明 `declare const __APP_VERSION__: string`）；原 PWA 的 `<link rel="manifest">`、`<base>` 与根绝对路径 favicon 在 Mortix 构建中移除。
4. 在 `index.html` 中加入 `<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />`，**不要**保留 `<base>` 或 `<link rel="manifest">`。

**非 Vite / 原生静态项目**：
- 确保所有 HTML/CSS/JS 资源引用均为相对路径（如 `./app.js`、`./icons/icon-192.png`），不要包含 `crossorigin` 属性。
- 构建完成后运行 [scripts/generate-manifest.mjs](scripts/generate-manifest.mjs) 生成 `mortix-manifest.json` 并自动清理 HTML 中的 `crossorigin`。

完整清单字段、安全路径规则、保留文件名与 CORS 配置见 [references/manifest-and-registry.md](references/manifest-and-registry.md)。

### 第 3 步：接入 Mortix 客户端能力

复制 [assets/mortix-client.ts](assets/mortix-client.ts) 到 `src/lib/mortix-client.ts`（Monorepo 则 `import { createMortixApp } from '@mortix/sdk'`）：

```ts
import { createMortixApp, type ResolvedTheme } from './lib/mortix-client'

// 务必显式传入与 mortix-manifest.json 一致的 appId
const mortix = createMortixApp({ appId: 'my-tool' })
```

在应用生命周期中完成三项核心集成：
1. **主题同步**：挂载时 `applyTheme(await mortix.theme.get())` 设置 `document.documentElement.dataset.theme = theme`，并注册 `mortix.theme.onChange(applyTheme)`，卸载时执行取消订阅函数。
2. **数据持久化**：用 `await mortix.storage.get<T>(key)` / `await mortix.storage.set(key, plainValue)` 读写数据。**写入前必须把 Vue `ref`/`reactive` 等响应式 Proxy 转为纯对象/数组**（如 `.map(x => ({ ...x }))` 或 `structuredClone(toRaw(val))`），防止 `DataCloneError`。
3. **轻提示通知**：用 `await mortix.notify('操作成功', 'success')` 代替侵入式弹窗；容器内宿主会自动加应用名前缀，消息本身无需重复应用名。
4. **宿主菜单（可选）**：壳子 header 默认隐藏，未检测到能力时会自动恢复显示。如果应用自身 header 想接管壳子 header（避免双层 header），在 header 放一个菜单触发按钮，启动时调用 `await mortix.hostMenu.register()` 声明能力，点击按钮时调用 `mortix.hostMenu.open(buttonEl.getBoundingClientRect())`；壳子探测到后会保持隐藏自身 header，并从该按钮弹出包含返回 Mortix、切换应用、重载、安装 / 新窗口、卸载的完整菜单。移动端长按该按钮时调用 `mortix.hostMenu.openAppSwitcher(buttonEl.getBoundingClientRect())` 可直接弹出应用切换列表。独立窗口下按钮应隐藏。

完整 API 说明与原生 JS 底层 RPC/IndexedDB 协议见 [references/sdk-and-protocol.md](references/sdk-and-protocol.md)。

**已有项目迁移补充**：业务代码若原本同步读写 `localStorage`，不要大面积异步化；建立统一 `@/lib/host` 适配层（网页版走 `localStorage`，Mortix 版走 `mortix.storage` 内存缓存 + 异步写穿），在 `main.js` 中于挂载前 `Promise.race([initHost(), timeout])` 预加载并接入 `startHost()` 同步主题，同时注意 `alert` 替换为 `notifyHost`。完整骨架与避坑见 [references/migration-playbook.md](references/migration-playbook.md) 第 3、4 节。

### 第 4 步：打磨界面、移动端适配与离线自包含

- 编写 `:root` 与 `:root[data-theme="dark"]` 双套 CSS 变量，界面风格保持克制、对比度清晰，数字使用 `font-variant-numeric: tabular-nums`。
- 移动端（320px~430px）**零横向溢出**：全局 `box-sizing: border-box`、`overflow-x: clip`，Grid 使用 `minmax(0, 1fr)`，Flex 子项加 `min-width: 0`，`<= 640px` 时输入框 `font-size >= 16px` 防止 iOS 放大，并预留 `env(safe-area-inset-*)` 安全区。
- 多视图使用组件状态或 Hash 路由（`#/...`），禁止无基准路径的根目录 History API。
- 面向用户的文案保持产品语言，不出现 `PWA`、`Service Worker`、`IndexedDB` 等技术词；不引用任何外网 CDN 字体/脚本/图片。

设计 Token、双栏/单卡布局模板与移动端加固清单见 [references/ui-and-mobile-guidelines.md](references/ui-and-mobile-guidelines.md)。

### 第 5 步：构建与自动化规范校验

执行项目构建与类型检查后，**必须**运行本技能自带的校验脚本（建议开启 `--strict` 零警告通过）：

```bash
node <path-to-skill>/scripts/validate-subapp.mjs ./dist --strict
```

该脚本会自动检查：
- `mortix-manifest.json` 全字段合法性、`id` 格式与权限白名单；
- `files` 与磁盘产物的双向完整性（防止漏文件导致离线 404）以及保留虚拟文件名冲突；
- HTML 是否存在 `crossorigin`、根绝对路径（`/assets/...`）、缺失 `viewport-fit=cover` 或遗留 `manifest`/`base`；
- PNG 图标二进制头与实际宽高是否与声明的 `sizes` 一致；
- CSS/JS 是否存在外链 CDN、直接篡改 `localStorage` 或非法注册 Service Worker。

建议把校验脚本复制到项目内（如 `scripts/validate-mortix.mjs`）并配置 `package.json` 脚本 `"validate:mortix": "node scripts/validate-mortix.mjs dist --strict"`，方便本地与 CI 复用；迁移项目首次校验常见失败项（根绝对路径、`crossorigin`、PNG 尺寸、残留 `localStorage.setItem` 等）见 [references/migration-playbook.md](references/migration-playbook.md) 第 6 节。

若是非 Vite 项目需要生成清单，先执行：

```bash
node <path-to-skill>/scripts/generate-manifest.mjs \
  --dir ./dist \
  --id my-tool \
  --name "我的工具" \
  --version "0.1.0" \
  --description "离线可用的效率小工具" \
  --theme-color "#2563eb" \
  --background-color "#ffffff" \
  --tags "效率,工具" \
  --permissions "storage,notify"
```

### 第 6 步：本地 CORS 联调与发布

1. 校验通过后，在构建目录启动带 `Access-Control-Allow-Origin: *` 的本地静态服务（见 [references/manifest-and-registry.md](references/manifest-and-registry.md) 第 5 节）。
2. 在 Mortix 壳中安装测试，依次验证：容器内运行、深浅主题切换、新建/刷新数据持久化、独立窗口 `/p/<appId>/` 打开数据互通、断网离线刷新以及卸载清理。
3. 将 `dist/` 部署到开启 CORS 的 HTTPS 静态托管；若维护多应用合集，同步更新 `registry.json`。
4. 推荐用 GitHub Actions 自动测试、构建、严格校验并打包 zip，推送到 `main` 或 `v*` 标签时发布到 Release（清单在 zip 根目录）。可复制模板见 [assets/mortix-release-workflow.yml](assets/mortix-release-workflow.yml)，完整发布注意事项见 [references/migration-playbook.md](references/migration-playbook.md) 第 7 节。
5. 如需跳过手动上传，可在 Mortix 管理中心「用户管理 → Deploy Token」创建用户级 Token，并在 GitHub 仓库配置 `MORTIX_URL`（Actions Variable）与 `MORTIX_DEPLOY_TOKEN`（Actions Secret）；模板工作流会在推送时调用 `POST /api/deploy/apps/<appId>` 直接上传新应用或更新指定应用。

---

## 4. 不可违背的红线（Hard Constraints）

| 类别 | 红线要求 |
| --- | --- |
| 路径基准 | 构建产物必须使用相对路径（Vite `base: './'`）；HTML 禁止 `src="/..."` / `href="/..."` 根绝对资源路径 |
| 资源标签 | 入口 HTML 的 `<script>` / `<link>` 禁止带 `crossorigin` 属性 |
| 数据隔离 | 业务数据必须走 `mortix.storage`；禁止用 `localStorage.setItem` 或自定义 IndexedDB 库存业务数据 |
| 克隆安全 | 写入 `mortix.storage.set` 前必须去除 Vue/React `Proxy`，只传可结构化克隆的纯数据 |
| SW 独占 | 严禁在子应用内调用 `navigator.serviceWorker.register()` |
| 路由安全 | 严禁调用根目录 History API（如 `history.pushState(..., '/foo')`）；仅用状态或 Hash 路由 |
| 保留文件 | 产物禁止包含 `manifest.webmanifest`、`_mortix_pwa_helper.js`、`_mortix_app_meta.json`、`_mortix_icon_192.png`、`_mortix_icon_512.png` |
| 离线自包含 | 禁止引用 Google Fonts、外链 CDN JS/CSS/图标等在线运行时资源 |
| 图标真实 | 必须提供真实合法的 PNG（建议 `192×192` + `512×512`），禁止 SVG 改后缀假冒 PNG |
| 显式标识 | `createMortixApp({ appId })` 必须传入与清单 `id` 完全一致的 `appId` |

---

## 5. 随附资源索引

- 清单规范、`registry.json` 与静态 CORS 部署：[references/manifest-and-registry.md](references/manifest-and-registry.md)
- SDK 接入与底层 RPC/IndexedDB 协议：[references/sdk-and-protocol.md](references/sdk-and-protocol.md)
- UI 规范、移动端适配与离线自包含指南：[references/ui-and-mobile-guidelines.md](references/ui-and-mobile-guidelines.md)
- 已有 Web 应用迁移实战手册（双构建、host 适配层、水合、暗色主题、联网应用、CI 发布）：[references/migration-playbook.md](references/migration-playbook.md)
- 零依赖客户端 SDK 模板：[assets/mortix-client.ts](assets/mortix-client.ts)
- 零依赖 Vite 清单构建插件：[assets/vite-plugin-mortix.ts](assets/vite-plugin-mortix.ts)
- Vite 双模式构建配置示例：[assets/vite-config-mortix.example.ts](assets/vite-config-mortix.example.ts)
- GitHub Actions 打包发布工作流模板：[assets/mortix-release-workflow.yml](assets/mortix-release-workflow.yml)
- 零依赖 PNG 图标生成脚本：[scripts/generate-icons.mjs](scripts/generate-icons.mjs)
- 通用静态清单生成脚本：[scripts/generate-manifest.mjs](scripts/generate-manifest.mjs)
- 子应用自动化规范校验脚本：[scripts/validate-subapp.mjs](scripts/validate-subapp.mjs)
