# 已有 Web 应用迁移为 Mortix 子应用实战手册

本文档提炼自两个真实改造案例，适合 Vue / React / Svelte / 原生项目的迁移落地：

- **AwesTuner**：Vue 3 + PWA，自带 Service Worker、History 路由、主题与设置存储，改造为普通 PWA / Mortix 子应用双构建共存。
- **XYZ Domain Finder**：Vue 3 + Cloudflare Workers 后端，配置散落在多个 `localStorage` 键，改造为 Mortix 子应用并接入 GitHub Actions Release。

核心原则：**尽量不改业务代码，用构建期切换隔离差异；不破坏原有部署，另产出一份 Mortix 包。**

---

## 1. 推荐策略：双构建共存

不要直接把原项目改成纯 Mortix 产物。为已有项目增加一个独立构建模式：

| | 普通构建 `npm run build` | Mortix 构建 `npm run build:mortix` |
| --- | --- | --- |
| 命令 | `vite build` | `vite build --mode mortix` |
| 产物目录 | 原目录（如 `cloudflare-workers/public/`） | `dist/`（独立，不覆盖原部署） |
| `base` | `/`（或原配置） | `./`（严禁 `'/'`） |
| 静态清单 | 原 PWA manifest 或没有 | 由插件生成 `mortix-manifest.json` |
| 路由 | History / 原路由 | 状态驱动或 Hash 路由 |
| 存储 | `localStorage` / 原方案 | `mortix.storage`（构建期 alias 替换） |
| 离线 | 自有 SW / 无 | 由 Mortix 根 SW 接管，产物里不能有 SW |
| 主题 / 提示 | 原实现 | 同步宿主主题 + `mortix.notify` |

好处：

1. 原站点部署完全不受影响；
2. 普通产物不会混进 Mortix SDK，Mortix 产物不会残留 `localStorage.setItem`、SW 注册、PWA manifest；
3. CI 只需要额外跑 `build:mortix` + 校验 + 打包即可。

可复制的双模式配置模板见 [../assets/vite-config-mortix.example.ts](../assets/vite-config-mortix.example.ts)。

---

## 2. Vite 双模式配置要点

```ts
export default defineConfig(({ mode }) => {
  const mortix = mode === 'mortix'

  return {
    // 1. Mortix 托管在 /p/<appId>/ 下，必须相对路径；普通构建保持原样
    base: mortix ? './' : '/',

    define: {
      __MORTIX__: JSON.stringify(mortix),
      __APP_VERSION__: JSON.stringify(pkg.version),
      // 2. 依赖后端的应用：Mortix 产物不能假设同源，注入线上 HTTPS 默认地址
      __DEFAULT_API_URL__: JSON.stringify(mortix ? 'https://api.example.com' : '')
    },

    plugins: [
      vue(),
      // 3. 原 PWA 插件/自有 SW 插件只给普通构建
      ...(mortix
        ? [
            mortixHtml(),
            mortixAppPlugin({
              id: MORTIX_APP_ID,
              name: '应用名',
              shortName: '应用名',
              version: pkg.version,
              description: '……',
              themeColor: '#2563eb',
              backgroundColor: '#f9fafb',
              icons: [
                { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
                { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }
              ],
              permissions: ['storage', 'notify']
            })
          ]
        : [pwaPlugin()])
    ],

    resolve: {
      alias: [
        // 4. 用文件级替换隔离宿主桥接层，而不是在运行时 if (__MORTIX__)
        ...(mortix
          ? [
              {
                find: '@/lib/host',
                replacement: fileURLToPath(new URL('./src/lib/host.mortix.ts', import.meta.url))
              }
            ]
          : []),
        { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) }
      ]
    },

    build: {
      outDir: mortix ? 'dist' : 'cloudflare-workers/public',
      emptyOutDir: true
    }
  }
})
```

### 2.1 为什么要构建期 alias

不要在 `storage.ts` 里写 `if (__MORTIX__) mortix.storage.set(...) else localStorage.setItem(...)`：

- 运行时分支会把 Mortix SDK 打进普通包；
- 也会把 `localStorage.setItem` 残留进 Mortix 包，触发严格校验失败；
- 业务代码每处都要判断，容易漏。

正确做法是定义统一接口（`@/lib/host`），提供 `host.ts`（网页版）与 `host.mortix.ts`（宿主版），构建期切换文件。若原项目有自己的 SW 更新模块，同理替换成 Mortix 空实现。

### 2.2 入口 HTML 清理

- 删除 `<link rel="manifest">` 与 `<base>`（宿主会动态注入）；
- 删除根绝对路径资源，如 `<link rel="icon" href="/vite.svg">`（否则校验报根绝对路径错误）；图标交给宿主或使用随包本地图标；
- 增加 `<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />`；
- Vite 会给入口脚本/样式加 `crossorigin`，`mortixAppPlugin` 的 `transformIndexHtml` 会自动剥离，无需手工处理，但不要自己再加。

### 2.3 路由与自有 SW

- 路由用 `createWebHashHistory()`（或组件状态），可通过 `define` 的 `__MORTIX__` 在构建期选择：
  `const history = __MORTIX__ ? createWebHashHistory() : createWebHistory(import.meta.env.BASE_URL)`；
- `history.replaceState` 只同步 query 参数时，务必保留当前完整 URL（`new URL(window.location.href)`）并包一层 `try/catch`，不要写死根路径；
- 不要在 Mortix 构建里打包 PWA 的 SW 注册/更新逻辑。

---

## 3. 宿主桥接层：同步 API 桥接异步存储

已有 Web 应用通常在模块初始化 / 组件 `setup()` 里同步读 `localStorage`。而 Mortix 的 `mortix.storage` 是异步的（容器内 `postMessage` RPC，独立模式 IndexedDB），直接改造会大面积异步化业务代码。

### 3.1 统一接口

`src/lib/host.ts`（网页版）与 `src/lib/host.mortix.ts`（Mortix 版）暴露相同的同步接口：

```ts
export async function initHost(): Promise<void>     // 启动前预加载（网页版空实现）
export function startHost(): void                   // 主题等副作用（网页版空实现）
export function getItem(key: string): string | null
export function setItem(key: string, value: string): void
export function removeItem(key: string): void
export function notifyHost(message: string, variant?: 'info' | 'success' | 'warning' | 'error'): void
// 可选：替换原 SW 更新器
export function startHostUpdater(): void
```

- `host.ts`：`getItem/setItem/removeItem` 直接包 `try/catch` 调用 `localStorage`；`notifyHost` 可做一个轻量 DOM Toast（替代 `alert`）。
- `host.mortix.ts`：使用 `createMortixApp({ appId })`，内部维护内存 `Map` 缓存，业务代码仍然同步读写。

### 3.2 Mortix 版实现骨架

```ts
import { createMortixApp } from './mortix-client'

export const MORTIX_APP_ID = 'my-tool' // 必须与 mortix-manifest.json 的 id 完全一致
const mortix = createMortixApp({ appId: MORTIX_APP_ID })

const cache = new Map<string, string>()
const dirtyKeys = new Set<string>()
let hydration: Promise<void> | null = null

export function initHost() {
  if (!hydration) {
    hydration = (async () => {
      try {
        const keys = await mortix.storage.keys()
        const entries = await Promise.all(
          keys.map(async (key) => [key, await mortix.storage.get(key)] as const)
        )
        for (const [key, value] of entries) {
          if (value === undefined) continue
          // 水合期间用户可能已改过该键，不能用旧值覆盖
          if (dirtyKeys.has(key) || cache.has(key)) continue
          cache.set(key, typeof value === 'string' ? value : JSON.stringify(value))
        }
      } catch (error) {
        console.warn('[mortix] 读取本地数据失败，本次使用默认配置：', error)
      }
    })()
  }
  return hydration
}

export function getItem(key: string) {
  return cache.has(key) ? cache.get(key)! : null
}

export function setItem(key: string, value: string) {
  cache.set(key, value)
  dirtyKeys.add(key)
  void mortix.storage.set(key, value).catch((error) => {
    console.warn(`[mortix] 保存配置失败 (${key})：`, error)
  })
}

export function removeItem(key: string) {
  cache.delete(key)
  dirtyKeys.add(key)
  void mortix.storage.remove(key).catch(() => {})
}

export function notifyHost(message: string, variant: 'info' | 'success' | 'warning' | 'error' = 'info') {
  void mortix.notify(message, variant).catch(() => {})
}

let started = false
export function startHost() {
  if (started) return
  started = true
  const applyTheme = (theme: 'light' | 'dark') => {
    document.documentElement.dataset.theme = theme
  }
  void mortix.theme.get().then(applyTheme).catch(() => {})
  mortix.theme.onChange(applyTheme)
}
```

### 3.3 启动顺序与超时保护

```ts
const HYDRATE_TIMEOUT_MS = 1500 // SDK 自身 RPC 超时是 8 秒，别让用户白屏干等

async function bootstrap() {
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    initHost(),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, HYDRATE_TIMEOUT_MS)
    })
  ])
  if (timer !== undefined) clearTimeout(timer)

  startHost() // 主题同步等
  createApp(App).mount('#app')
}

void bootstrap()
```

关键注意：

1. **必须在挂载前水合**：否则组件初始化读到默认值，首个 `watch` 可能把默认值写回并覆盖用户数据；
2. **避免 `watch(..., { immediate: true })` 在未完成水合时写回默认值**；如必须使用，增加 `hydrated` 门闩；
3. **dirty 保护**：超时后用户已操作产生的写入，不能被迟到的水合结果覆盖；
4. **值保持可结构化克隆的纯数据**：字符串最稳；存对象/数组时先展开成普通对象，禁止直接传 Vue/React Proxy；
5. **写入失败降级**：`mortix.storage.set` 失败只 `console.warn`，不要阻塞交互或导致白屏；
6. **读取异常降级**：宿主异常时用默认值继续渲染，超时后数据晚到也不会覆盖已写入的键。

---

## 4. 主题、样式与通知的快速适配

### 4.1 已有 Tailwind 项目的暗色主题

如果组件里大量使用 `bg-white` / `text-gray-900` 等静态工具类，不必逐组件补 `dark:`。在 CSS 中保留 `@tailwind utilities;`，在其**之后**追加 CSS 变量与定向覆盖：

```css
:root {
  --app-bg: #f9fafb;
  --app-surface: #ffffff;
  --app-subtle: #f3f4f6;
  --app-border: #e5e7eb;
  --app-text: #111827;
  --app-muted: #6b7280;
  --app-accent: #2563eb;
}

:root[data-theme="dark"] {
  --app-bg: #111214;
  --app-surface: #1a1c20;
  --app-subtle: #23262c;
  --app-border: #2a2d34;
  --app-text: #f4f4f5;
  --app-muted: #a1a1aa;
  --app-accent: #3b82f6;
}

:root[data-theme="dark"] input,
:root[data-theme="dark"] select,
:root[data-theme="dark"] textarea {
  background-color: var(--app-subtle);
  color: var(--app-text);
  border-color: var(--app-border);
  color-scheme: dark;
}

:root[data-theme="dark"] .bg-gray-50 { background-color: var(--app-bg); }
:root[data-theme="dark"] .bg-white { background-color: var(--app-surface); }
:root[data-theme="dark"] .text-gray-900,
:root[data-theme="dark"] .text-gray-800,
:root[data-theme="dark"] .text-gray-700 { color: var(--app-text); }
:root[data-theme="dark"] .text-gray-600,
:root[data-theme="dark"] .text-gray-500 { color: var(--app-muted); }
:root[data-theme="dark"] .border-gray-200,
:root[data-theme="dark"] .border-gray-300 { border-color: var(--app-border); }
```

原因：`:root[data-theme="dark"] .bg-white` 比 `.bg-white` 优先级高，且写在 `@tailwind utilities` 之后必然覆盖。记得同时覆盖 `hover:*` / `disabled:*` 与输入框。完整示意可参考 XYZ Domain Finder 的 `src/styles/index.css`。

### 4.2 移动端最低加固

```css
html, body, #app { max-width: 100%; overflow-x: clip; -webkit-text-size-adjust: 100%; }
input, select, textarea { min-width: 0; max-width: 100%; }
@media (max-width: 640px) {
  input, select, textarea { font-size: 16px !important; } /* 防 iOS 聚焦自动放大 */
}
```

安全区用 `env(safe-area-inset-*)`（根容器上下左右留白），详细清单见 [ui-and-mobile-guidelines.md](ui-and-mobile-guidelines.md)。

### 4.3 用宿主通知替换 `alert`

- 把业务里的 `alert(...)` 统一替换为 `notifyHost(message, 'success' | 'warning' | 'error')`；
- 容器内 `mortix.notify` 会自动加应用名前缀，消息本身不要再写应用名；
- 普通网页版 `host.ts` 用轻量 Toast 或保留原行为，避免阻塞主线程/iframe；
- 面向用户文案清掉 `PWA`、`Service Worker`、`IndexedDB`、`manifest`、`Workers API` 等技术词，改成「本地保存」「查询服务地址」等产品语言。

---

## 5. 依赖后端 / 网络的应用（重要）

Mortix 缓存的是**静态包**，不会把后端 API 也本地化离线。

1. **不要假设同源 API**：原网页用 `fetch('/api/...')`，安装进 Mortix 后来源可能变成任意静态托管域名。
   - 构建期注入线上 HTTPS 默认地址：`__DEFAULT_API_URL__`；
   - 界面保留「查询服务地址」配置项并走 `host` 持久化，允许用户覆盖；
   - 默认地址优先取 `host.getItem()` 中已保存的值，没有才用默认值（`null` 判断，不要用 `||` 把用户清空覆盖掉）。
2. **后端必须开启 CORS**：`Access-Control-Allow-Origin: *`、`Access-Control-Allow-Methods: GET, POST, OPTIONS`、`Access-Control-Allow-Headers: Content-Type`，并正确响应 `OPTIONS` 预检。
3. **URL 拼接避坑**：不要用 `.replace('//', '/')` 处理完整 URL，它会把 `https://host` 变成 `https:/host`。统一使用：

   ```ts
   const getApiUrl = (path: string) => `${baseUrl.trim().replace(/\/+$/, '')}${path}`
   ```

4. **错误要带出实际请求地址**：`连接失败 HTTP 522 @ https://...` 能快速定位用户配了失效地址或域名问题。
5. **提供连接测试**：输入服务地址后可点「测试连接」请求 `/health`。
6. **产品文案如实说明**：静态界面可离线打开，但域名查询等联网能力需要网络；断网时给出可重试的友好错误，不要吞异常。

---

## 6. 校验与常见首次失败

把校验脚本复制到项目内（例如 `scripts/validate-mortix.mjs`），避免 CI 依赖技能目录：

```json
{
  "scripts": {
    "build:mortix": "vite build --mode mortix",
    "validate:mortix": "node scripts/validate-mortix.mjs dist --strict"
  }
}
```

首次改造常见报错与修复：

| 报错/警告 | 原因 | 修复 |
| --- | --- | --- |
| 根绝对路径 `/assets/...` / `/vite.svg` | `base` 不是 `'./'`，或 HTML 写死根路径 | 设置 `base: './'`，删除/相对化入口资源 |
| `crossorigin` 属性 | Vite 构建自动加，或手工保留 | 使用 `mortixAppPlugin` 的 HTML 清理，或手工去掉 |
| 缺少 `viewport-fit=cover` | 旧 `index.html` 的 viewport 未更新 | 更新 meta viewport |
| 图标文件缺失/尺寸不符/不是 PNG | 只有 SVG 或改后缀假 PNG | 用 `scripts/generate-icons.mjs` 生成真实 PNG |
| `files` 与磁盘不一致 | 复用旧产物目录未清空，或插件未接入 | `emptyOutDir: true`，确认 `mortixAppPlugin` 在构建插件里 |
| JS 直接改写 `localStorage` | 业务代码未走 host 适配层 | 通过 alias 全量替换 host 模块 |
| `serviceWorker.register()` | 原 PWA 注册逻辑被打进 Mortix 包 | Mortix 构建排除 PWA 插件/替换更新模块 |
| HTML 有 `manifest` / `base` | 原 PWA HTML 残留 | `mortixHtml` 清理或从源文件移除 |
| 外链 CDN 字体/脚本/图标 | 离线不可用 | 改为本地资源或系统字体 |
| 保留虚拟文件名冲突 | 产物含 `manifest.webmanifest` / `_mortix_*` | 重命名或不要输出这类文件 |

每次迁移完成后，除了 `build:mortix` + `--strict` 校验，还要**回归一次普通构建**，确认原部署产物正常且未混入 Mortix SDK（可 grep `mortix:rpc:v1` 确认普通包为 0）。

---

## 7. GitHub Actions 自动打包与 Release

可直接复制模板：[../assets/mortix-release-workflow.yml](../assets/mortix-release-workflow.yml)。核心流程：

1. `checkout` + `setup-node`（开 npm/pnpm 缓存，Node 22）；
2. 安装依赖（npm 项目 `npm ci`，pnpm 项目 `pnpm install --frozen-lockfile`）；国内网络可在 `.npmrc` 配置 `registry=https://registry.npmmirror.com` 并使用镜像源锁文件；
3. 跑单测；
4. `npm run build:mortix`；
5. `npm run validate:mortix`；
6. 打包 zip，**`mortix-manifest.json` 必须在压缩包根目录**：

   ```bash
   VERSION=$(node -p "require('./package.json').version")
   ZIP="my-app-mortix-v${VERSION}.zip"
   (cd dist && zip -qr "../${ZIP}" .)
   unzip -l "${ZIP}"   # 本地自检：应是 index.html / mortix-manifest.json / assets/...
   ```

7. 上传 `actions/upload-artifact`（PR 也能下载检查）；
8. 仅在 `push` 时发布 Release（PR 的 token 只读，不要尝试发版）：
   - `permissions: contents: write`；
   - `concurrency` 防止重复运行；
   - `softprops/action-gh-release@v2`，`tag_name` 对 tag 推送取 `github.ref_name`，对 main 推送取 `v${version}`；同版本重复构建会自动覆盖资产；
   - 建议在 `main` push 与 `v*` tag 都触发，tag 名需与 `package.json` 版本保持一致，避免资产名与 Release tag 不一致。
9. 可选：在 Mortix 管理中心「用户管理 → Deploy Token」创建用户级 Token，在仓库配置 `MORTIX_URL`（Actions Variable）与 `MORTIX_DEPLOY_TOKEN`（Actions Secret），推送时用 `curl -X POST "$MORTIX_URL/api/deploy/apps/<appId>" -H "Authorization: Bearer $MORTIX_DEPLOY_TOKEN" -F "package=@app.zip"` 直接上传/更新应用（模板已内置该步骤，未配置时自动跳过）。

注意事项：

- **版本是更新的唯一依据**：Mortix 通过 `manifest.version !== installed.version` 判断更新，发新版本前要同步提升 `package.json` 的 `version`（插件与界面版本徽标都从它读取），且 `id` 永远不能改；
- **Release zip 的用法**：作为可下载的分发包，用户在 Mortix「添加应用 → 手动安装」里直接导入本地 `.zip`（无需 CORS）；若要通过 URL 远程安装/自动更新，则把它解压部署到支持 CORS 的 HTTPS 静态目录（或托管一个带 CORS 的 zip 直链），用目录 URL 或 zip URL 安装；
- **不要提交构建产物**：`dist/` 保持在 `.gitignore`，由 CI 构建打包；
- **测试真实产物**：在 Mortix 壳中至少验证：容器内运行、深浅主题切换、刷新后配置保留、独立窗口 `/p/<appId>/` 数据互通、断网刷新、卸载清理，以及联网功能（若有）的 CORS 与默认地址。

---

## 8. 推荐执行顺序

1. 定 `appId`、名称、主题色与描述；准备 192/512 真实 PNG 图标；
2. 复制 `mortix-client.ts`、`vite-plugin-mortix.ts`、`validate-subapp.mjs` 到项目；
3. 增加 `build:mortix` 与双模式 `vite.config`，确保普通构建不回归；
4. 搭 `host` 适配层，替换 `localStorage`、`alert`、SW/更新模块，加入启动水合；
5. 补主题变量/暗色覆盖、移动端加固与产品化文案；
6. 联网应用配置默认 API 地址、CORS 与错误提示；
7. `build:mortix` → `validate:mortix --strict` → 回归普通构建；
8. 加 CI 工作流，推送后检查 Release 资产并做一次 Mortix 真机安装验证。
