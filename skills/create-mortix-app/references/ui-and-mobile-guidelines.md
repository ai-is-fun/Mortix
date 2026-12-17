# Mortix 子应用 UI 规范、移动端适配与离线自包含指南

本文档提炼自 Mortix 宿主壳（`apps/shell/src/styles/tokens.css`、`AppViewport.vue`）与两款官方示例应用（`examples/app-notes`、`examples/app-pomodoro`），用于保证所有子应用在容器内（PC / 手机）与独立 PWA 窗口下都具有统一、克制且无溢出的专业体验。

---

## 1. 视觉风格与主题 Token

Mortix 推崇**克制、高对比度、无多余视觉噪音**的工具美学：

- **中性底色与卡片分层**：
  - 浅色主题（`:root`）：微暖或微冷中性画布（如 `#fffdf8` / `#fcfaf9` / `#f7f7f5`）配纯白卡片 `#ffffff`，细边框 `#e4e4df` / `#e7dfd0`。
  - 深色主题（`:root[data-theme="dark"]`）：深炭黑画布（如 `#111214` / `#141416`）配略浅表面 `#1a1c20` / `#1f2024`，细边框 `#2a2d34`。
- **单品牌强调色**：每个子应用选定 **1 个主强调色**，并与 `mortix-manifest.json` 的 `themeColor` 保持一致（例如轻笔记 `#d97706`，番茄专注 `#dc2626`）。
- **字体栈与等宽数字**：
  ```css
  font-family: "Inter", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, -apple-system, sans-serif;
  ```
  倒计时、计数器、版本徽标、统计数字统一加上 `font-variant-numeric: tabular-nums;`，避免数字变化时界面抖动。
- **产品化文案**：面向用户的界面文案只讲清楚功能与结果（如“内容自动保存在本地”），**不要**出现 `Service Worker`、`Cache Storage`、`PWA`、`IndexedDB`、`manifest` 等底层技术术语。

### 推荐双主题 CSS Token 模板

```css
:root {
  --app-bg: #f7f7f5;
  --app-surface: #ffffff;
  --app-subtle: #efefea;
  --app-border: #e4e4df;
  --app-text: #18181b;
  --app-muted: #71717a;
  --app-accent: #2563eb;
  --app-accent-hover: #1d4ed8;
  --app-danger: #dc2626;
}

:root[data-theme="dark"] {
  --app-bg: #111214;
  --app-surface: #1a1c20;
  --app-subtle: #23262c;
  --app-border: #2a2d34;
  --app-text: #f4f4f5;
  --app-muted: #a1a1aa;
  --app-accent: #3b82f6;
  --app-accent-hover: #60a5fa;
  --app-danger: #ef4444;
}
```

### 已有 Tailwind 项目的暗色快速适配

组件里大量使用 `bg-white` / `text-gray-900` 等静态工具类时，不必逐组件补 `dark:`：在 `index.css` 中保留 `@tailwind utilities;`，在其后追加 CSS 变量与定向覆盖。`:root[data-theme="dark"] .bg-white` 的优先级高于 `.bg-white`，且顺序更靠后，能够稳定覆盖：

```css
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
:root[data-theme="dark"] .text-gray-700 { color: var(--app-text); }
:root[data-theme="dark"] .text-gray-600,
:root[data-theme="dark"] .text-gray-500 { color: var(--app-muted); }
:root[data-theme="dark"] .border-gray-200,
:root[data-theme="dark"] .border-gray-300 { border-color: var(--app-border); }
```

同时覆盖 `hover:*` / `disabled:*` 与输入框，深色下避免出现白底或亮色块。弹窗提示替换 `alert` 为 `mortix.notify`（普通网页版可回退轻量 Toast），消息不要重复应用名。更多模板见 [migration-playbook.md](migration-playbook.md)。

### 版本徽标规范

参考 `app-notes` 与 `app-pomodoro`，建议在应用头部或侧栏展示轻量圆角版本徽标（如 `v0.1.0`）：
- 在 `vite.config.ts` 中通过 `define: { __APP_VERSION__: JSON.stringify(pkg.version) }` 注入，与 `mortixAppPlugin({ version: pkg.version, ... })` 共用 `package.json` 的 `version` 作为唯一数据源；
- 或异步调用 `mortix.getInfo()` 获取 `info.version`。

---

## 2. 两种经过验证的响应式布局范式

### 范式 A：全高工作区 / 主从双栏（适合笔记、清单、编辑器、数据表格）

参考 `examples/app-notes/src/App.vue`：
- **桌面端**：`html, body, #app { height: 100%; }`，主容器采用 `display: grid; grid-template-columns: 280px minmax(0, 1fr); height: 100%; overflow: hidden;`，左侧列表独立 `overflow-y: auto; min-height: 0;`，右侧编辑/详情区自适应剩余空间。
- **移动端（`<= 720px`）**：切为单栏视图状态（`mobileView: 'list' | 'detail'`），列表页隐藏详情面板，进入详情后显示 `← 列表` 返回按钮并隐藏侧栏。

### 范式 B：居中卡片流工具（适合计时器、计算器、转换器、看板、小工具）

参考 `examples/app-pomodoro/src/App.vue`：
- **容器**：`html, body, #app { min-height: 100%; }`，主容器 `width: 100%; max-width: 560px; margin: 0 auto;`（内容较宽的表单/仪表盘可扩展至 `720px`~`960px`），内含若干圆角卡片（`border-radius: 16px~18px`）。
- **窄屏操作栏（`<= 480px`）**：底部按钮组由横向 Flex 转为两列 Grid，主操作按钮通过 `grid-column: 1 / -1` 占满首行，避免小屏按钮文字折行或被挤扁。

---

## 3. 移动端防溢出与交互加固清单（320px~430px 必过）

Mortix 宿主在移动端会在顶部保留 46px 的工具栏（`AppViewport.vue`），子应用占满剩余视口高度；独立 PWA 模式下还会显示右下角浮动安装条。请务必落实现有全部防护规则：

1. **全局盒模型与禁止横向溢出**：
   ```css
   *, *::before, *::after {
     box-sizing: border-box;
   }
   html, body, #app {
     margin: 0;
     padding: 0;
     width: 100%;
     overflow-x: clip;
     -webkit-text-size-adjust: 100%;
   }
   ```
2. **Grid / Flex 子元素防撑破**：
   - Grid 轨道使用 `minmax(0, 1fr)` 而非裸 `1fr`；
   - Flex 子容器加上 `min-width: 0; max-width: 100%;`；
   - 长文本/URL/ID 使用 `overflow-wrap: anywhere;` 或单行省略（`white-space: nowrap; overflow: hidden; text-overflow: ellipsis;`）。
3. **Viewport 与安全区适配**：
   - `index.html` 必须包含：
     ```html
     <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
     ```
   - 贴边区域使用安全区内边距，并为独立窗口底部的 PWA 提示条预留底部呼吸空间（如 `padding-bottom: calc(28px + env(safe-area-inset-bottom, 0px))`）。
4. **防止 iOS Safari 输入自动放大**：
   - 在 `@media (max-width: 640px)` 下，所有 `<input>`、`<textarea>`、`<select>` 的 `font-size` **必须 >= `16px`**。
5. **触控体验**：
   ```css
   button, a {
     touch-action: manipulation;
     -webkit-tap-highlight-color: transparent;
   }
   ```
   主要可点击控件最小高度建议 `>= 36px`（移动端工具栏按钮建议 `>= 40px`），避免 300ms 点击延迟与双击误缩放。

---

## 4. 路由规范（严禁根目录 History 路由）

子应用在独立安装时运行在 **`/p/<appId>/`** 作用域下（而非 `/`）：

- **单页 / 状态驱动（推荐）**：用组件状态（如 `activeTab`、`mobileView`）管理视图，完全不修改 URL 路径。
- **多视图路由**：若必须使用路由（如 `vue-router`、`react-router`），请使用 **Hash 路由**（`createWebHashHistory()` / `createHashRouter`），保证 URL 始终停留在 `/p/<appId>/#/subroute`。
- **禁止**：绝对不要使用无基准路径的根目录 History API（如 `history.pushState(null, '', '/settings')`），这会把 URL 改写到 `/settings`，离开 `/p/<appId>/` 作用域后一旦刷新就会脱离当前子应用！

---

## 5. 离线自包含与图标制作指南

### 零外部运行时依赖

子应用在离线环境下必须 100% 正常工作，因此：
- **禁止** 在 HTML/CSS 中引用外部 CDN 字体（Google Fonts、fontcdn）、外链脚本或外链图片/图标（FontAwesome CDN 等）；
- 图标请使用内联 SVG 或随构建打包的本地资源；
- 音效提示可用浏览器原生 Web Audio API 合成（参考 `app-pomodoro` 的 `playOfflineChime()`）；
- 导出功能请用前端 `Blob` + `URL.createObjectURL` 触发下载（参考 `app-notes` 的 `exportMarkdown()`）。

### 图标规范 (`192x192` & `512x512` PNG)

每个子应用应在 `public/icons/` 下提供两枚与主题色协调的圆角方形 PNG 图标：
- `public/icons/icon-192.png`（实际像素尺寸 `192×192`）
- `public/icons/icon-512.png`（实际像素尺寸 `512×512`）

**快速生成方法（纯 Node.js，零外部依赖）**：
- 直接运行本技能随附的零依赖图标生成脚本（支持 `grid` / `note` / `timer` / `check` / `list` / `spark` / `code` / `chart` 等抗锯齿图形，无需安装 Python 或原生依赖）：
  ```bash
  node <path-to-skill>/scripts/generate-icons.mjs --out public/icons --bg "#2563eb" --symbol check
  ```
- 如需自定义复杂插画，可用 Node.js（Canvas / SVG 导出工具）或设计软件导出真实 PNG；**切勿**把 SVG 文本改名成 `.png`（`validate-subapp.mjs` 会校验 PNG 文件头与 `IHDR` 真实像素宽高）。
