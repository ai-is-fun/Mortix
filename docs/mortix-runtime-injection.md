# Mortix 子应用能力统一注入方案（mortix 对象单一来源）

## 1. 背景与问题

### 现象

子应用（如 Tally）在 Mortix Shell 的 iframe 中运行时，同步请求被发往 `/my/api/auth/me`、`/my/api/sync/push`、`/my/api/sync/pull`，而 Worker 只在根路径处理 API，导致同步失败。

### 根因

问题不在单个子应用，而在 SDK 的交付方式：

1. `@mortix/sdk` 未发布到公共 npm，技能 `create-mortix-app` 要求外部子应用把 `skills/create-mortix-app/assets/mortix-client.ts` 复制进自己的仓库。
2. 这份 vendored 副本已经落后于真实 SDK：没有 `sync` 能力、RPC 方法表里没有 `sync.*`，也没有 `fetchMe` 缓存与并发合并。
3. 因此需要同步的外部子应用只能自己再实现一份同步引擎（如 `src/lib/mortix-sync.ts`）。
4. 同一套同步能力出现两份实现：嵌入态执行宿主 Shell 里的 SDK 引擎，独立态执行子应用自己的副本。两份代码漂移后，子应用侧的修复对嵌入态无效。
5. SDK 的 `resolveMortixApiBase` 只识别 `shell`、`admin`、`p/<appId>`，漏掉了 Shell 的 `/my/` 入口。

### 本次已完成的止血修复

- `packages/sdk/src/sync.ts`：`resolveMortixApiBase` 增加 `my` 路由识别。
- `apps/shell/src/core/sync.ts`：Shell 创建同步引擎时显式传入 `getMortixBasePath()` 作为 `apiBase`，不再依赖 pathname 正则猜测。
- `packages/sdk/src/sync.ts`：`fetchMe` 增加并发请求合并（同一时刻只发一次 `/api/auth/me`）。

以上只修复了路径解析，没有解决「子应用各自实现同步能力」的结构性问题，需要按下面的方案收敛。

## 2. 目标架构

核心原则：

> **所有 Mortix 通用能力由 SDK 实现一份，并注入到子应用可直接获取的 `mortix` 对象中；子应用只调用 `mortix.xxx`，不实现、不打包、不判断运行模式。**

- **单一实现来源**：同步、存储、主题、通知等能力只存在于 `@mortix/sdk` / 宿主运行时中。
- **子应用零基础设施代码**：子应用仓库中不再出现 `mortix-sync.ts`、手写的 `mortix-client.ts` 或对 `IndexedDB` / `/api/sync/*` 的直接访问。
- **模式透明**：`embedded` 与 `standalone` 对子应用暴露完全一致的 `mortix` API 与语义，差异只在 SDK 内部传输层：
  - `embedded`：`mortix` 对象通过 `postMessage` RPC 把调用转发给宿主 Shell，由宿主按当前 `appId` 执行。
  - `standalone`（`/p/<appId>/`、PWA、本地 dev）：同一份 SDK 实现直接操作本地 IndexedDB 与同源 API。
- **能力可扩展**：新增通用能力时只扩展 `mortix` 对象，子应用按需调用，无需升级自己的基础设施代码。

## 3. 注入方式

由 Mortix 宿主负责把 `mortix` 运行时注入子应用，而不是让子应用复制 SDK：

### 3.1 嵌入态（iframe）

1. Shell 加载子应用 iframe 时，Service Worker 在返回子应用 HTML 的 `<head>` 最前面注入运行时脚本 `<script src="<scope>_mortix_runtime.js" data-app-id="<appId>"></script>`。
2. 该脚本由 `@mortix/sdk` 的 `createMortixApp({ appId })` 打包生成，同步设置 `window.Mortix` 与 `window.mortix`；在 iframe 中自动进入 embedded 模式，通过现有 `mortix:rpc:v1` 通道调用宿主能力。
3. 子应用直接使用 `window.Mortix.sync.upsert(...)`、`window.Mortix.storage.get(...)` 等，不再调用 `createMortixApp()` 创建本地引擎。

### 3.2 独立态（`/p/<appId>/`、PWA、本地 dev）

1. Mortix 虚拟主机（Service Worker）在返回子应用 HTML 时注入同一份 `_mortix_runtime.js`，`createMortixApp` 在独立窗口中自动进入 standalone 模式，直连本地 IndexedDB 与同源 API。
2. 本地 Vite 开发环境的 SW 由 `apps/shell/vite.config.ts` 用 esbuild 现场打包同一份运行时，保持 `Mortix` API 一致。
3. 子应用业务代码不需要区分两种模式。

### 3.3 兼容入口

保留 `createMortixApp({ appId })` 作为兼容 shim：

- 若宿主已注入 `window.mortix`，直接返回它（必要时校验 `appId` 一致）。
- 未注入时（例如尚未接入新运行时的旧宿主），才回退到 SDK 本地实现。
- 缺失能力必须显式报错，不能静默降级为「无同步」。

## 4. `mortix` 能力清单（契约）

| 能力 | API | 说明 |
| --- | --- | --- |
| 元信息 | `mortix.appId`、`mortix.mode`、`mortix.sdkVersion` | 当前应用与运行模式、SDK 版本 |
| 本地存储 | `mortix.storage.{get,set,remove,keys,clear}` | 按 `appId` 隔离，容器与独立态共享同一份数据 |
| 数据同步 | `mortix.sync.{status,upsert,delete,flush,pull,getCursor,setCursor,getPendingCount,getConflicts,resolveConflict,clear}` | 登录态、请求、离线 outbox、游标、冲突全部由 SDK 处理 |
| 主题 | `mortix.theme.{get,onChange}` | 跟随宿主或系统主题 |
| 通知 | `mortix.notify(message, variant)` | 宿主统一 Toast / 独立态浮动提示 |
| 应用信息 | `mortix.getInfo()` | 返回 id、name、version、mode、sdkVersion、hostVersion |
| 宿主菜单（可选收口） | `mortix.hostMenu.{register,open,openAppSwitcher}` | 子应用在自身 header 声明并唤起壳子菜单 / 应用切换弹窗；宿主默认隐藏自身 header，未探测到声明时自动恢复显示 |
| 应用更新（可选收口） | `mortix.update.{check,apply}` | 由宿主/运行时统一处理子应用更新 |

约束：

- 所有写操作幂等、可离线，返回可结构化克隆的纯数据。
- 能力签名变更只通过 SDK 版本演进，不通过子应用自定义实现绕过。
- 子应用不得直接访问 `/api/sync/*` 或共享的 `mortix-sync` IndexedDB。
- 子应用不得使用会阻止同源脚本执行的严格 CSP（例如仅允许 nonce/hash 的 `script-src`），因为宿主会在 HTML 头部注入同源 `_mortix_runtime.js`。

## 5. 版本与兼容策略

- SDK 版本随宿主一起发布，注入的 runtime 带明确版本号，子应用可读取 `mortix.sdkVersion`，`mortix.getInfo()` 同时返回 `sdkVersion` 与 `hostVersion`。
- 子应用 manifest 可声明 `minHostVersion`；宿主在安装、更新与启动（含 SW 虚拟主机）阶段校验，不兼容时拒绝安装/更新并给出明确提示。
- 强制更新由管理员在 Mortix 管理中心的「应用管理」中按应用开启（`apps.force_update`），宿主会跳过自动更新开关强制更新，更新完成前阻止旧版本打开，更新弹窗不可取消；应用包清单中的 `forceUpdate` 声明会被忽略。
- 线上宿主运行时版本可通过 `/api/host/version`（或构建产物 `host-version.json`）核对 `version`、`shellVersion`、`runtimeSha256` 与 `sourceCommit`，仓库提供 `pnpm verify:host <URL>` 与本地 HEAD 比对。
- 旧子应用的 vendored client 在过渡期内继续工作，但技能与文档明确禁止再新增自建同步实现。
- 过渡期结束后移除 `skills/create-mortix-app/assets/mortix-client.ts`，改为由 SDK 构建产物生成或直接不再分发。

## 6. 迁移步骤

1. **止血（已完成）**：修复 `resolveMortixApiBase`、Shell 显式 `apiBase`、`fetchMe` 并发合并。
2. **技能与文档纠偏**：在 `create-mortix-app` 技能中明确说明 `mortix.sync` 是通用能力，禁止子应用自建同步引擎；补齐 `mortix.sync` 用法。
3. **宿主注入运行时（已完成基础版）**：SW 虚拟主机统一注入 `_mortix_runtime.js`，设置 `window.Mortix` / `window.mortix`；后续可补充 `createMortixApp` 对已注入对象的兼容 shim 与 `sdkVersion` 字段。
4. **收敛技能资产**：把 `assets/mortix-client.ts` 改为由 SDK 构建自动生成（加 CI 漂移校验），或从技能中移除。
5. **迁移现有子应用**：以 Tally 为首个样例，删除 `src/lib/mortix-sync.ts`，业务代码只保留 `mortix.sync.*` 调用；验证嵌入态与独立态行为一致。
6. **补契约测试**：覆盖 `/my/`、`/proxy/<port>/my/`、`/p/<appId>/` 下的能力注入与 API 路径解析。

## 7. 验收标准

- 子应用仓库中不存在自建同步引擎；全局搜索 `mortix-sync` 只命中 SDK 与文档。
- 在 `/my/?app=<id>` 嵌入态下，`/api/auth/me`、`/api/sync/*` 命中根路径；独立态同样正常。
- 通过技能模板新建的子应用天然拥有完整 `mortix.sync`，无需复制或手写任何同步代码。
- 新增通用能力只需修改 SDK 与宿主，子应用按需调用 `mortix.xxx` 即可生效。
