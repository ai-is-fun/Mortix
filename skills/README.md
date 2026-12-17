# Mortix Agent Skills

本目录存放遵循开放 [Agent Skills 规范 (`agentskills.io`)](https://agentskills.io/specification) 的 Mortix 官方技能包，无需发布 NPM 包即可直接通过 GitHub、`npx skills` 或 WorkBuddy 压缩包导入到各类 AI Agent 中。

## 包含技能

| 技能名称 | 路径 | 用途说明 |
| --- | --- | --- |
| `create-mortix-app` | `skills/create-mortix-app/` | 指导 AI Agent 从零创建、迁移改造、校验并发布符合 Mortix 规范的纯前端离线子应用（内含零依赖 SDK 副本、Vite 插件、双构建迁移手册、GitHub Release 工作流模板、`mortix-manifest.json` 生成器与自动校验脚本） |

---

## 安装与添加方式

### 方式一（推荐）：使用 `npx skills` CLI 一键安装

适用于 Claude Code、Cursor、Codex、OpenCode、CodeBuddy、Windsurf、Trae、Qoder、Gemini CLI、Antigravity 等 50+ 主流 AI Agent：

```bash
# 从 GitHub 仓库直接安装（推荐）
npx skills add ai-is-fun/Mortix

# 仅安装指定技能
npx skills add ai-is-fun/Mortix --skill create-mortix-app

# 安装到指定 Agent 并全局生效（以 claude-code / codebuddy 为例）
npx skills add ai-is-fun/Mortix --skill create-mortix-app -g -a claude-code
```

如果你已经在本地克隆了 Mortix 仓库，也可以直接从本地路径安装：

```bash
npx skills add ./skills
```

> **提示**：由于 `skills/create-mortix-app/` 遵循标准 `skills/<name>/SKILL.md` 目录约定，`npx skills add` 会自动识别并按各 Agent 路径部署，无需额外发布 NPM 包。

---

### 方式二：在 WorkBuddy 中添加

#### 方法 A（推荐）：图形界面上传 `.zip` 技能包

WorkBuddy 要求上传的 `.zip` 压缩包**根目录直接包含 `SKILL.md`**（不能多套一层文件夹）。获取方式二选一：

1. **直接下载 GitHub CI 自动构建的最新版 ZIP（无需克隆仓库）**：
   - 滚动发布直链：[create-mortix-app.zip（GitHub Release `skills-latest`）](https://github.com/ai-is-fun/Mortix/releases/download/skills-latest/create-mortix-app.zip)
   - 也可在仓库 **Actions → `Build Agent Skills`** 工作流的 `mortix-workbuddy-skills` 构建产物（Artifact）中下载。
2. **本地自行打包**（在仓库根目录执行，零外部依赖）：
   ```bash
   pnpm pack:skill
   # 或直接用 Node.js：node scripts/pack-skill.mjs
   ```
   将在 `dist/skills/create-mortix-app.zip` 生成可直接上传的压缩包。

拿到 `.zip` 后：
1. 打开 **WorkBuddy**，在左侧边栏进入 **「专家·技能·连接器 → 技能」**。
2. 点击 **「添加技能 → 上传技能」**，拖入或选择 `create-mortix-app.zip` 完成导入，并在「已安装」页确认开关处于启用状态。

#### 方法 B：手动放入 WorkBuddy 本地技能目录

适合开发调试或批量管理（注意：**WorkBuddy 使用 `.workbuddy/skills/`，不要误放到 CodeBuddy 的 `.codebuddy/skills/`**）：

- **个人全局生效**（所有项目可用）：
  - macOS / Linux：复制到 `~/.workbuddy/skills/create-mortix-app/`
  - Windows：复制到 `%USERPROFILE%\.workbuddy\skills\create-mortix-app\`
- **仅当前项目生效**：
  - 复制到 `<你的项目目录>/.workbuddy/skills/create-mortix-app/`

复制后请确认目录结构第一层就是 `SKILL.md`（例如 `~/.workbuddy/skills/create-mortix-app/SKILL.md`），然后**新开一个任务或重启 WorkBuddy** 即可生效。

---

### 方式三：手动复制到其他 Agent

对于兼容开放 Agent Skills 规范但暂未通过 CLI 安装的工具，只需把 `skills/create-mortix-app/` 整个文件夹复制到对应目录：
- 通用项目级目录：`<项目根目录>/.agents/skills/create-mortix-app/`
- Claude Code：`~/.claude/skills/create-mortix-app/` 或 `.claude/skills/create-mortix-app/`
- CodeBuddy：`~/.codebuddy/skills/create-mortix-app/` 或 `.codebuddy/skills/create-mortix-app/`

---

## 安装后如何对 AI Agent 提问

安装并启用 `create-mortix-app` 后，你可以直接在对话中这样指示 AI Agent：

- **新建子应用**：「使用 `create-mortix-app` 技能，帮我创建一个支持离线运行的 Mortix 子应用“待办清单”（id 为 `todo-board`），用 Vue 3 + Vite 实现并跑通校验。」
- **迁移已有 Web 应用**：「按 `create-mortix-app` 规范把这个 React/HTML 小工具改造成 Mortix 子应用，接入本地数据存储和深浅色同步，并用验证脚本检查打包产物。」
- **生成商店索引与发布**：「帮我为这两个已构建的子应用生成 `registry.json` 并配置 Cloudflare Pages / Vercel 的 CORS 响应头。」

> 如果需要在独立项目中手工检查构建产物是否完全合规，随时可直接运行：
> ```bash
> node skills/create-mortix-app/scripts/validate-subapp.mjs <你的-dist-目录> --strict
> ```
