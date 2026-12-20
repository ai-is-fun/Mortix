# Mortix SDK 与底层协议参考

本文档说明子应用如何通过 `@mortix/sdk` 或独立客户端资产 `assets/mortix-client.ts` 与 Mortix 宿主及本地存储交互，并给出纯原生 JS 可用的底层协议定义。

---

## 1. 两种接入方式（独立外部项目 vs. 仓库内开发）

### 方式 A：独立外部项目（推荐给绝大多数子应用）

目前 `@mortix/sdk` 未发布到公共 npm，因此本技能在 `assets/` 目录内置了两份零依赖单文件副本，与 `@mortix/sdk` 协议和类型 **100% 兼容**：

- 客户端 SDK：`assets/mortix-client.ts` → 复制到子应用 `src/lib/mortix-client.ts`（或直接从其中抽取所需 JS 逻辑）
- Vite 构建插件：`assets/vite-plugin-mortix.ts` → 复制到子应用 `vite-plugin-mortix.ts`（非 Vite 项目请改用 `scripts/generate-manifest.mjs`）

未来若 `@mortix/sdk` 发布到 npm，只需把导入路径从 `./lib/mortix-client` 替换为 `@mortix/sdk`，无需改动任何业务调用代码。

### 方式 B：Mortix Monorepo 内部开发（`examples/app-*`）

在 Mortix 仓库内部新增示例应用时，直接使用 workspace 包：

- `package.json`：`"dependencies": { "@mortix/sdk": "workspace:*" }`
- 业务代码：`import { createMortixApp, type ResolvedTheme } from '@mortix/sdk'`
- `vite.config.ts`：`import { mortixAppPlugin } from '@mortix/sdk/vite'`

---

## 2. `MortixAppClient` API 全量用法

```ts
import { createMortixApp, type ResolvedTheme } from './lib/mortix-client'
// 若在 Mortix Monorepo 内开发：import { createMortixApp, type ResolvedTheme } from '@mortix/sdk'

// 强烈建议显式传入与 mortix-manifest.json 完全一致的 appId！
const mortix = createMortixApp({ appId: 'my-tool' })
```

### 运行模式 (`mortix.mode`)

- `'embedded'`：在 Mortix 壳内的 `<iframe sandbox="allow-scripts allow-same-origin ...">` 中运行。所有 `storage`、`notify`、`theme`、`getInfo` 调用都通过 `postMessage` RPC 转发给宿主，由宿主按当前激活子应用的 `appId` 读写数据与弹出全局 Toast。
- `'standalone'`：通过 `/p/<appId>/` 独立浏览器窗口、桌面/手机已安装 PWA，或本地 `vite dev` 运行。`storage` 直接读写同源 IndexedDB `mortix-app-data`；`notify` 自动渲染右下角安全区浮动提示条；`theme` 读取 `mortix-meta` / `localStorage('mortix:theme')` / 系统深浅色并监听系统切换。

### 本地隔离存储 (`mortix.storage`)

数据在浏览器中按 `appId` 严格隔离，容器内与独立 PWA 窗口读写同一份数据，且卸载勾选清除数据时会被一并清理：

```ts
// 读取（不存在返回 undefined）
const items = (await mortix.storage.get<Item[]>('items')) ?? []

// 写入（⚠️ 必须先剥离 Vue/React 响应式 Proxy，转为纯对象/数组！）
await mortix.storage.set('items', items.map((item) => ({ ...item })))

// 删除单键
await mortix.storage.remove('draft')

// 列出当前应用所有键名
const allKeys = await mortix.storage.keys()

// 清空当前应用全部存储键
await mortix.storage.clear()
```

### 同步 API 迁移：启动水合与 host 适配层

`mortix.storage` 全异步（容器内 RPC / 独立模式 IndexedDB），而很多已有应用在模块初始化 / `setup()` 里同步读 `localStorage`。推荐不要在业务代码里大面积改成 `await`，而是建立统一 `@/lib/host` 适配层：

```ts
// host.ts（网页版）：getItem/setItem 直接包 localStorage；initHost/startHost 为空实现
// host.mortix.ts（Mortix 版）：createMortixApp({ appId }) + 内存 Map 缓存
// 读取：挂载前 await initHost()（内部用 storage.keys() + storage.get() 灌入缓存），
//       getItem(key) 始终同步读缓存；
// 写入：setItem 先更新缓存，再 fire-and-forget mortix.storage.set(key, value)，
//       并记录 dirtyKeys，防止迟到的水合结果覆盖用户刚改的值。
```

在 `main.js` / `main.ts` 中按以下顺序启动，避免白屏等待：

```ts
const HYDRATE_TIMEOUT_MS = 1500 // SDK 自身 RPC 超时 8 秒，超时后先用默认值渲染
let timer
await Promise.race([
  initHost(),
  new Promise<void>((resolve) => { timer = setTimeout(resolve, HYDRATE_TIMEOUT_MS) })
])
if (timer !== undefined) clearTimeout(timer)

startHost() // 同步宿主主题等
createApp(App).mount('#app')
```

注意：

- 挂载前必须先水合，否则组件的 `watch(..., { immediate: true })` 可能把默认值写回并覆盖历史数据；无法避免时加 `hydrated` 门闩；
- 写入 `mortix.storage` 的值保持可结构化克隆的纯数据（字符串/纯对象/数组），不要传 Vue/React Proxy；
- 读写失败只 `console.warn` 降级使用默认值，不要阻塞渲染；
- 完整可复制骨架与迁移场景见 [migration-playbook.md](migration-playbook.md) 第 3 节。

### 消息提示 (`mortix.notify`)

```ts
await mortix.notify('保存成功', 'success') // 'info' | 'success' | 'warning' | 'error'
```

- 在容器内调用时，Mortix 宿主会自动拼接应用名（例如 `轻笔记：保存成功`），所以子应用传入的消息本身 **不要再重复写应用名称**。

### 主题同步 (`mortix.theme`)

```ts
function applyTheme(next: ResolvedTheme) {
  document.documentElement.dataset.theme = next // 'light' | 'dark'
}

// 初始化获取一次
applyTheme(await mortix.theme.get())

// 监听宿主切换（在组件卸载时务必执行返回的取消订阅函数）
const unsubscribeTheme = mortix.theme.onChange(applyTheme)
```

### 应用元信息 (`mortix.getInfo`)

```ts
const info = await mortix.getInfo()
// { id: 'my-tool', name: '我的工具', version: '0.1.0', mode: 'embedded' | 'standalone' }
```

### 宿主菜单（壳子 header 合并，`mortix.hostMenu`）

壳子全屏容器内的 header（返回 Mortix、应用切换、重载、安装到桌面 / 新窗口、卸载）默认隐藏。如果子应用自己的 header 已经能承载这些入口，可以在子应用 header 中放一个触发按钮，并向壳子声明能力；壳子探测到声明后会保持隐藏自身 header，把菜单改为从子应用按钮触发。如果启动后未检测到声明（或为跨域在线网址应用），壳子会自动恢复显示自身 header：

```ts
// 应用启动时声明：本应用 header 已提供 Mortix 宿主菜单触发按钮
const registration = await mortix.hostMenu.register()
// { supported: true, shellHeaderHidden: true }；standalone 或旧宿主返回 false

// 触发按钮点击时调用，可选传入按钮的 getBoundingClientRect() 让菜单位置贴靠按钮
mortix.hostMenu.open(buttonEl.getBoundingClientRect())

// 移动端长按按钮时，直接弹出应用切换列表（若宿主暂不支持该视图会回退为普通菜单）
mortix.hostMenu.openAppSwitcher(buttonEl.getBoundingClientRect())

// 等价于：mortix.hostMenu.open(anchor, { view: 'switcher' })
```

- 常见做法：模块初始化时先用 `mortix.mode === 'embedded'` 控制按钮初始显隐，挂载后再以 `registration.supported` 为准；独立窗口（`/p/<appId>/`、PWA、本地 dev）下按钮应隐藏。
- 壳子菜单会展示当前壳子 header 的全部功能，子应用不需要自己实现返回、重载、卸载或切换应用逻辑。
- 未调用 `register()` 的子应用（以及跨域在线网址应用）会在探测超时后显示原有壳子 header，互不影响。
- 长按手势由子应用触发按钮自行绑定（`pointerdown` 计时约 `450ms`，`pointermove` 偏移超过阈值或 `pointerup/cancel/leave` 时取消，并 `@contextmenu.prevent` 防止系统菜单），长按触发后需拦截紧随其后的 `click`，避免再次打开完整菜单。

---

## 3. 底层协议规范（无打包器 / 原生 JS 场景）

如果子应用是纯原生 HTML + JS 且不想引入 TypeScript 文件，可以直接按如下规范通信，或直接裁剪 `assets/mortix-client.ts` 的逻辑。

### 3.1 容器内 `postMessage` RPC (`mortix:rpc:v1`)

1. 判断模式：`const isEmbedded = window.self !== window.top`
2. 宿主会严格校验 `event.origin === window.location.origin` 与 `event.source === iframe.contentWindow`，并绑定 `activeAppId`。
3. 请求结构（子应用 → `window.parent.postMessage(req, window.location.origin)`）：

```json
{
  "channel": "mortix:rpc:v1",
  "type": "request",
  "requestId": "req_1_1734400000000",
  "method": "storage.get",
  "params": { "key": "items" }
}
```

支持的方法与参数：
- `storage.get`：`{ key: string }` → 返回存储值或 `undefined`
- `storage.set`：`{ key: string, value: unknown }` → 无返回值
- `storage.remove`：`{ key: string }` → 无返回值
- `storage.keys`：无参数 → 返回 `string[]`
- `storage.clear`：无参数 → 无返回值
- `notify`：`{ message: string, variant?: 'info' | 'success' | 'warning' | 'error' }`
- `theme.get`：无参数 → 返回 `'light' | 'dark'`
- `app.getInfo`：无参数 → 返回 `{ id, name, version, mode: 'embedded' }`
- `host.menu.register`：无参数 → 返回 `{ supported: boolean, shellHeaderHidden: boolean }`；宿主收到后隐藏自身 header

4. 响应结构（宿主 → 子应用）：

```json
{
  "channel": "mortix:rpc:v1",
  "type": "response",
  "requestId": "req_1_1734400000000",
  "ok": true,
  "result": []
}
```

5. 主题变更事件（宿主 → 子应用）：

```json
{
  "channel": "mortix:rpc:v1",
  "type": "event",
  "event": "theme-change",
  "payload": { "theme": "dark" }
}
```

6. 唤起宿主菜单事件（子应用 → 宿主，一般由 `mortix.hostMenu.open()` / `mortix.hostMenu.openAppSwitcher()` 发出）：

```json
{
  "channel": "mortix:rpc:v1",
  "type": "event",
  "event": "host-menu-open",
  "payload": {
    "anchor": { "top": 12, "right": 360, "bottom": 46, "left": 326, "width": 34, "height": 34 },
    "view": "switcher"
  }
}
```

`view` 可选，缺省为 `"menu"`（完整宿主菜单）；`"switcher"` 表示直接展示应用切换列表。

建议对每个 RPC 请求设置 `8000ms` 超时以防死等。

### 3.2 独立模式 IndexedDB 结构

当不在 `iframe` 中时，读写与宿主完全相同的 IndexedDB 数据库与表结构：

- **业务数据库**：`mortix-app-data`（version `1`）
  - Object Store：`kv`，`keyPath: 'compoundKey'`
  - Index：`by_app`，`keyPath: 'appId'`，`{ unique: false }`
  - 记录结构：`{ compoundKey: "${appId}:${key}", appId, key, value, updatedAt: Date.now() }`
- **只读元数据库（主题与信息查询）**：`mortix-meta`（version `1`）
  - Store `settings`（`keyPath: 'key'`）：读取 `key === 'theme'` 的 `{ key: 'theme', value: 'system' | 'light' | 'dark' }`；若无记录再读取 `localStorage.getItem('mortix:theme')`，仍无则回退 `matchMedia('(prefers-color-scheme: dark)')`。
  - Store `apps`（`keyPath: 'id'`）：读取 `id === appId` 的已安装记录。

---

## 4. 关键避坑清单

1. **Vue 3 / 响应式 Proxy `DataCloneError`**：`postMessage` 和 IndexedDB 都依赖浏览器的结构化克隆算法（Structured Clone）。直接传入 Vue `ref`/`reactive` 代理对象会导致克隆报错！务必使用 `{ ...item }`、`items.map((x) => ({ ...x }))` 或 `structuredClone(toRaw(data))` 转为普通 JS 对象后再调用 `mortix.storage.set`。
2. **显式传入 `appId`**：虽然 `createMortixApp()` 在 `/p/<appId>/` 下能从路径自动解析 `appId`，但在本地 `vite dev`（`http://localhost:5175/`）开发时路径中没有 `/p/<appId>/`，不传参数会回退为 `'dev-local'`。**务必写死 `createMortixApp({ appId: '<你的-app-id>' })`**。
3. **禁止直接写 `localStorage` 或自建 IndexedDB 存业务数据**：直接写 `localStorage` 会导致多个子应用在同源下键名互相覆盖，且用户在 Mortix 卸载应用时无法自动清理这些残留数据。**请只读写 `mortix.storage`**（唯一允许：只读 `localStorage.getItem('mortix:theme')` 用作独立主题降级）。
4. **禁止注册子应用自己的 Service Worker**：子应用托管在 Mortix 根 Service Worker（scope `/`）下，自己调用 `navigator.serviceWorker.register()` 会与宿主 SW 抢占作用域并破坏离线托管与卸载机制。
5. **iframe 沙箱权限边界**：宿主加载子应用的 `<iframe sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals">`——常规表单、文件下载（`Blob` + `a.download`）、`alert/confirm`、新标签外链都可用，但不要依赖 `document.domain` 或写入父窗口全局变量。
6. **卸载时清理资源**：在 `onBeforeUnmount` / `useEffect` cleanup 中调用 `unsubscribeTheme()` 并清理所有 `setInterval` / `setTimeout`。
7. **同步读取需先水合**：`mortix.storage.get` 是异步的；如果业务代码在模块顶层或组件 `setup()` 同步读配置，必须先 `await initHost()` 预加载缓存，并用超时兜底，防止宿主异常时白屏或默认值覆盖用户数据。
8. **不要用运行时 `if (__MORTIX__)` 切换存储实现**：用 Vite `resolve.alias` 做文件级替换（`host.ts` ↔ `host.mortix.ts`），否则普通构建会混入 Mortix SDK，Mortix 构建则可能残留 `localStorage.setItem` 导致严格校验失败。
9. **联网应用不要假设同源 API**：Mortix 缓存的是静态资源，不是后端；`fetch('/api')` 在任意静态托管源下会失效，应通过 `define` 注入 HTTPS 默认地址并允许用户配置，后端需开启 CORS。
