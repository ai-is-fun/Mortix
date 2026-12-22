# Mortix 清单规范、商店索引与发布指南

本文档汇总 `mortix-manifest.json`、Mortix 虚拟托管规则、`registry.json` 商店索引以及静态 CORS 托管配置（与 `@mortix/sdk/src/validation.ts`、`apps/shell/src/sw/virtual-host.ts` 及 `apps/shell/src/core/installer.ts` 严格对齐）。

---

## 1. `mortix-manifest.json` 字段规范

Mortix 在安装、预检与更新子应用时，会按 `validateAppManifest` 校验远程根目录或指定 URL 返回的 `mortix-manifest.json`：

| 字段 | 类型 | 必填 | 校验规则与说明 |
| --- | --- | --- | --- |
| `schemaVersion` | `1` | 是 | 固定为数字 `1` |
| `id` | `string` | 是 | 正则 `/^[a-z0-9][a-z0-9-]{1,48}$/`（总长 2~49 位，小写字母/数字/连字符，字母或数字开头），全局唯一，决定子应用虚拟路径 `/p/<appId>/` 与 Cache 名 `mortix-app-<appId>` |
| `name` | `string` | 是 | 非空字符串，用于应用卡片、顶部栏及通知前缀 |
| `shortName` | `string` | 否 | 桌面 PWA 短名称（缺省回退为 `name`） |
| `version` | `string` | 是 | 非空字符串（建议 SemVer，如 `"0.1.0"`）；Mortix 通过 `remote.version !== installed.version` 判断是否有更新 |
| `description` | `string` | 是 | 字符串（允许空串，但建议填写简洁功能描述） |
| `author` | `string` | 否 | 作者或组织名称 |
| `themeColor` | `string` | 否 | 十六进制颜色（如 `"#2563eb"`），用于状态栏、卡片主题色与降级图标底色；缺省在 PWA 清单中回退为 `#18181b` |
| `backgroundColor` | `string` | 否 | PWA 启动页背景色（缺省 `#ffffff`） |
| `tags` | `string[]` | 否 | 应用标签（最多 20 个，自动去重）；上传到管理中心时会自动读取并填入标签输入框，同时与旧版本标签合并 |
| `visibility` | `'public' \| 'protected' \| 'private'` | 否 | 应用初始可见性；上传到管理中心时会自动读取并填入「初始可见性」下拉框（更新已有应用时仍沿用旧版本可见性） |
| `minHostVersion` | `string` | 否 | 应用要求的最低 Mortix 宿主版本（语义化版本，如 `"0.3.2"`）；宿主版本过低时会拒绝安装/更新并在启动阶段拦截应用 |
| `forceUpdate` | `boolean` | 否 | 新版本是否要求旧版本强制升级；为 `true` 时宿主会跳过用户自动更新开关直接更新，更新前阻止旧版本继续打开 |
| `entry` | `string` | 否 | 相对入口文件路径，默认 `"index.html"`；必须通过安全相对路径校验且包含在 `files` 中 |
| `icons` | `MortixAppIcon[]` | 是 | 至少包含 1 个图标对象；推荐同时提供 `192x192` 与 `512x512` PNG |
| `files` | `string[]` | 是 | 非空静态资源相对路径列表；所有构建产物都必须列出，否则离线访问会 404 |
| `permissions` | `('storage' \| 'notify')[]` | 否 | 仅允许 `'storage'` 与 `'notify'`，声明其他字符串会校验失败 |

### `MortixAppIcon` 结构

```json
{
  "src": "icons/icon-192.png",
  "sizes": "192x192",
  "type": "image/png",
  "purpose": "any"
}
```

- `src`：必填，安全相对路径，会自动加入并校验于 `files` 列表。
- `sizes`：必填，如 `"192x192"`、`"512x512"`。
- `type`：可选，推荐显式写 `"image/png"` 或 `"image/svg+xml"`。
- `purpose`：可选，`'any' | 'maskable' | 'monochrome' | 'any maskable'`。

> **注意**：如果缺少 `192x192` 或 `512x512` PNG 图标，Mortix 安装器会在本地通过 Canvas 兜底生成 `_mortix_icon_192.png` / `_mortix_icon_512.png`（优先尝试栅格化首个 `.svg` 图标，否则绘制首字母色块），但为了展示品质，**强烈建议直接提供原生 192×192 与 512×512 PNG**。

### 完整 `mortix-manifest.json` 示例

```json
{
  "schemaVersion": 1,
  "id": "markdown-deck",
  "name": "轻简白板",
  "shortName": "轻简白板",
  "version": "0.1.0",
  "description": "离线可用的本地卡片笔记与草稿整理工具。",
  "author": "Your Name",
  "themeColor": "#2563eb",
  "backgroundColor": "#ffffff",
  "tags": ["效率", "笔记"],
  "visibility": "public",
  "entry": "index.html",
  "icons": [
    {
      "src": "icons/icon-192.png",
      "sizes": "192x192",
      "type": "image/png",
      "purpose": "any"
    },
    {
      "src": "icons/icon-512.png",
      "sizes": "512x512",
      "type": "image/png",
      "purpose": "any"
    }
  ],
  "files": [
    "assets/index-abc123.css",
    "assets/index-def456.js",
    "icons/icon-192.png",
    "icons/icon-512.png",
    "index.html"
  ],
  "permissions": ["storage", "notify"]
}
```

---

## 2. 安全路径、保留虚拟文件与 MIME 规则

### 安全相对路径 (`isSafeRelativePath`)

`entry`、`icons[].src` 与 `files[]` 中每一项必须满足：

- 非空，且首尾无空白字符；
- 不能以 `/` 开头，不能包含 `\`；
- 不能包含 `:`、`?`、`#` 或 ASCII 控制字符（`< 32`）；
- 按 `/` 切分后，任何段不能为空、`.` 或 `..`（禁止 `./assets/a.js`，请写成 `assets/a.js`）。

### Mortix 保留虚拟文件名（禁止碰撞）

Mortix 根 Service Worker 会在 `/p/<appId>/` 下动态合成或使用以下路径，子应用产物绝对不能包含同名文件：

- `manifest.webmanifest`
- `_mortix_pwa_helper.js`
- `_mortix_app_meta.json`
- `_mortix_icon_192.png`
- `_mortix_icon_512.png`

### 支持的扩展名与 MIME 映射

安装静态资源时按扩展名推断 `Content-Type`：
`html`/`htm`, `js`/`mjs`, `css`, `json`, `webmanifest`, `svg`, `png`, `jpg`/`jpeg`, `webp`, `gif`, `ico`, `woff2`, `woff`, `ttf`, `wasm`, `txt`, `md`（未知扩展名回退为响应头 `Content-Type` 或 `application/octet-stream`）。

### 运行时 HTML 头部注入行为

当 Service Worker 提供子应用 HTML（`/p/<appId>/` 或导航回退到 `entry`）时，会自动：
1. 移除原 HTML 中已有的 `<link rel="manifest">` 与 `<base>` 标签；
2. 注入 `<base href="/p/<appId>/">`（若宿主部署在子路径，则为 `<basePath>p/<appId>/`）；
3. 注入动态生成的 `<link rel="manifest" href="/p/<appId>/manifest.webmanifest">`、`icon`、`apple-touch-icon`、`theme-color` 与 `/p/<appId>/_mortix_pwa_helper.js`。

因此：**子应用自身不要编写 `<base>`、`<link rel="manifest">` 或带 `crossorigin` 的资源标签，且必须使用相对路径构建（如 Vite `base: './'`）**。

---

## 3. 安装方式、更新机制与缓存清理

- **URL 归一化与 ZIP 识别**：
  - 用户输入目录 URL（`https://example.com/my-app` 或 `https://example.com/my-app/`）时，Mortix 自动补全为 `.../mortix-manifest.json`；也可以直接填写 `.json` 清单 URL 或 `.zip` 压缩包 URL（`.zip` 后缀或返回 `application/zip` / ZIP 魔数的动态直链）。
  - 同时支持在「添加应用 → 手动安装」直接拖入或选择本地 `.zip` 文件离线导入（无需 CORS）。
- **`.zip` 压缩包结构规范**：
  - 需包含合规的 `mortix-manifest.json` 及清单 `files` 声明的全部文件（自动兼容 `mortix-manifest.json` 位于根目录或单层包裹目录如 `dist/`）；
  - 使用标准 Store (0) 或 Deflate (8) 压缩，不支持加密 ZIP、ZIP64、分卷或符号链接，且会校验路径穿越与保留虚拟文件名。
- **版本检测**：`checkAppUpdate` 会以 `cache: 'no-store'` 拉取远程 `sourceUrl`（支持目录/JSON 清单和远程 `.zip` URL）并比对 `manifest.version !== installed.manifest.version`；`id` 不允许变更，否则更新会报错。本地导入的 `.zip` 应用不支持远程检查更新，需重新导入新版 `.zip`。
- **原子替换**：新版本资源先全部下载或解压并写入 `mortix-app-<appId>`，随后写入 `entry` 与元数据，最后再清理旧版本的冗余缓存键，同时 **完整保留 `mortix-app-data` 中的用户业务数据**。
- **彻底卸载**：卸载时删除 `mortix-app-<appId>` 缓存；若用户勾选清理数据，再按 `appId` 清除 `mortix-app-data` 数据。

---

## 4. 静态应用商店索引 (`registry.json`)

用户可在 Mortix **添加应用 → 第三方商店 → 添加源** 订阅任何支持 CORS 的 `registry.json`（也可只输入目录 URL，Mortix 会自动补全 `/registry.json`）。

### 字段规范

| 字段 | 级别 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- | --- |
| `schemaVersion` | 根 | `1` | 是 | 固定 `1` |
| `name` | 根 | `string` | 是 | 商店名称 |
| `description` | 根 | `string` | 否 | 商店简介 |
| `updatedAt` | 根 | `string` | 是 | ISO 时间戳字符串，如 `"2026-12-17T00:00:00Z"` |
| `apps` | 根 | `RegistryAppEntry[]` | 是 | 应用列表 |
| `id` | 应用 | `string` | 是 | 必须与对应 `mortix-manifest.json` 的 `id` 一致 |
| `name` | 应用 | `string` | 是 | 展示名称 |
| `shortName` | 应用 | `string` | 否 | 短名称 |
| `version` | 应用 | `string` | 是 | 展示版本号 |
| `description` | 应用 | `string` | 是 | 简介 |
| `author` | 应用 | `string` | 否 | 作者 |
| `manifestUrl` | 应用 | `string` | 条件必填 | 支持相对 `registry.json` 的路径（如 `./apps/my-tool/mortix-manifest.json` 或 `./apps/my-tool.zip`）或完整 `http(s)://` URL；若省略则必须提供 `packageUrl` |
| `packageUrl` | 应用 | `string` | 否 | 可选 `.zip` 安装包地址（支持相对或完整 URL）；提供时商店卡片将优先使用该地址安装 |
| `iconUrl` | 应用 | `string` | 否 | 支持相对或完整 URL，建议提供以便在商店卡片直接渲染图标 |
| `tags` | 应用 | `string[]` | 否 | 分类标签，如 `["效率", "工具"]` |
| `themeColor` | 应用 | `string` | 否 | 主题色 |

### `registry.json` 示例

```json
{
  "schemaVersion": 1,
  "name": "我的 Mortix 应用源",
  "description": "个人维护的离线效率工具集",
  "updatedAt": "2026-12-17T00:00:00Z",
  "apps": [
    {
      "id": "markdown-deck",
      "name": "轻简白板",
      "shortName": "轻简白板",
      "version": "0.1.0",
      "description": "离线可用的本地卡片笔记与草稿整理工具。",
      "author": "Your Name",
      "themeColor": "#2563eb",
      "tags": ["效率", "笔记"],
      "manifestUrl": "./apps/markdown-deck/mortix-manifest.json",
      "packageUrl": "./apps/markdown-deck.zip",
      "iconUrl": "./apps/markdown-deck/icons/icon-192.png"
    }
  ]
}
```

---

## 5. 静态托管与 CORS 配置

由于 Mortix 壳运行在独立 Origin 上并通过 `fetch(..., { mode: 'cors', cache: 'no-store' })` 安装远程子应用（目录资源与远程 `.zip` 包均需允许跨域读取），静态服务器 **必须** 返回：
- `Access-Control-Allow-Origin: *`
- `Access-Control-Allow-Methods: GET, HEAD, OPTIONS`
- 推荐为 `mortix-manifest.json` 与 `registry.json` 设置较低缓存（如 `Cache-Control: no-store` 或 `public, max-age=60`），确保更新可及时被检测到。

### Cloudflare Pages / Workers Static Assets (`public/_headers`)

```text
/*
  Access-Control-Allow-Origin: *
  Access-Control-Allow-Methods: GET, HEAD, OPTIONS

/mortix-manifest.json
  Cache-Control: no-store

/registry.json
  Cache-Control: no-store
```

### Vercel (`vercel.json`)

```json
{
  "headers": [
    {
      "source": "/(.*)",
      "headers": [
        { "key": "Access-Control-Allow-Origin", "value": "*" },
        { "key": "Access-Control-Allow-Methods", "value": "GET, HEAD, OPTIONS" }
      ]
    },
    {
      "source": "/(mortix-manifest|registry)\\.json",
      "headers": [
        { "key": "Cache-Control", "value": "no-store" }
      ]
    }
  ]
}
```

### Nginx

```nginx
location / {
    add_header Access-Control-Allow-Origin * always;
    add_header Access-Control-Allow-Methods "GET, HEAD, OPTIONS" always;
    if ($request_method = OPTIONS) {
        return 204;
    }
}
```

### GitHub Pages

GitHub Pages 默认对静态资源返回 `Access-Control-Allow-Origin: *`，可直接将构建产物（含 `mortix-manifest.json`、`registry.json`、`.zip` 包或子应用资源）部署到 GitHub Pages 并在 Mortix 中通过 HTTPS 安装。

### 本地 CORS 联调服务器（零依赖 Node.js）

`vite preview` 默认不一定带 CORS 头，可用如下命令临时启动带 `Access-Control-Allow-Origin: *` 的本地静态服务进行真机/壳内安装联调：

```bash
node -e "
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const root = path.resolve(process.argv[1] || 'dist'), port = Number(process.argv[2] || 4175);
const mime = { '.html':'text/html; charset=utf-8', '.js':'application/javascript; charset=utf-8', '.mjs':'application/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json; charset=utf-8', '.zip':'application/zip', '.png':'image/png', '.svg':'image/svg+xml', '.webp':'image/webp', '.ico':'image/x-icon', '.woff2':'font/woff2', '.txt':'text/plain; charset=utf-8' };
http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  let rel = decodeURIComponent((req.url || '/').split('?')[0]);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.join(root, path.normalize(rel).replace(/^(\.\.[/\\\\])+/, ''));
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not Found'); }
  res.writeHead(200, { 'Content-Type': mime[path.extname(file).toLowerCase()] || 'application/octet-stream' });
  req.method === 'HEAD' ? res.end() : fs.createReadStream(file).pipe(res);
}).listen(port, '0.0.0.0', () => console.log('CORS static server at http://localhost:' + port));
" ./dist 4175
```

---

## 6. Mortix 仓库内置应用（Monorepo 模式清单）

如果开发者是在 `Mortix` 主仓库内部新建内置示例子应用（位于 `examples/app-<name>/`），除遵循以上全部标准外，还需同步接入以下 3 处仓库配置：

1. **`examples/app-<name>/package.json`**：依赖 `"@mortix/sdk": "workspace:*"`，并在 `scripts` 提供 `dev`、`build`、`typecheck`。
2. **`examples/registry/scripts/build-demo-store.mjs`**：在 `SOURCES` 数组中添加新应用构建目录与 `tags`，以便打包到 `/store/` 与 `apps/shell/dist/store/`。
3. **根目录 `package.json`**：将新包过滤参数加入 `build:store` 与 `typecheck` 脚本，确保 `pnpm build` 与 `pnpm typecheck` 覆盖新应用。
