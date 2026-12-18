<script setup lang="ts">
import { onMounted, ref } from 'vue'
import {
  getMe,
  getOverview,
  login as apiLogin,
  logout as apiLogout,
} from './api.js'
import type { OverviewStats } from './types.js'
import AppsPanel from './components/AppsPanel.vue'
import SettingsPanel from './components/SettingsPanel.vue'
import UsersPanel from './components/UsersPanel.vue'

type TabKey = 'overview' | 'users' | 'apps' | 'settings'

interface ToastItem {
  id: number
  message: string
  variant: 'info' | 'success' | 'warning' | 'error'
}

const embedded =
  typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('embed') === '1'
const booting = ref(true)
const user = ref<{ id: string; username: string; displayName: string | null; role: string } | null>(null)
const activeTab = ref<TabKey>('overview')

const loginUsername = ref('')
const loginPassword = ref('')
const loggingIn = ref(false)
const loginError = ref<string | null>(null)

const stats = ref<OverviewStats | null>(null)
const statsLoading = ref(false)
const statsError = ref<string | null>(null)

const toasts = ref<ToastItem[]>([])
let toastSeq = 0

function notify(message: string, variant: ToastItem['variant'] = 'info') {
  const id = ++toastSeq
  toasts.value.push({ id, message, variant })
  setTimeout(() => {
    toasts.value = toasts.value.filter((t) => t.id !== id)
  }, 3600)
}

async function loadSession() {
  booting.value = true
  try {
    const me = await getMe()
    user.value = me.authenticated && me.user ? me.user : null
    if (user.value?.role === 'admin') {
      await loadStats()
    }
  } catch {
    user.value = null
  } finally {
    booting.value = false
  }
}

async function loadStats() {
  statsLoading.value = true
  statsError.value = null
  try {
    stats.value = await getOverview()
  } catch (err) {
    statsError.value = err instanceof Error ? err.message : '加载概览失败'
  } finally {
    statsLoading.value = false
  }
}

async function handleLogin() {
  if (loggingIn.value) return
  loginError.value = null
  if (!loginUsername.value.trim() || !loginPassword.value) {
    loginError.value = '请输入用户名和密码'
    return
  }
  loggingIn.value = true
  try {
    await apiLogin(loginUsername.value.trim(), loginPassword.value)
    const me = await getMe()
    user.value = me.authenticated && me.user ? me.user : null
    loginPassword.value = ''
    activeTab.value = 'overview'
    if (user.value?.role === 'admin') {
      await loadStats()
    }
  } catch (err) {
    loginError.value = err instanceof Error ? err.message : '登录失败'
  } finally {
    loggingIn.value = false
  }
}

async function handleLogout() {
  await apiLogout()
  user.value = null
  stats.value = null
  loginUsername.value = ''
  if (embedded && typeof window !== 'undefined' && window.parent !== window) {
    window.parent.postMessage({ type: 'mortix-admin:logout' }, window.location.origin)
  }
}

function switchTab(tab: TabKey) {
  activeTab.value = tab
  if (tab === 'overview') {
    void loadStats()
  }
}

onMounted(() => {
  void loadSession()
})
</script>

<template>
  <div v-if="booting" class="boot-screen">正在加载 Mortix 管理中心...</div>

  <div v-else-if="!user" class="login-page">
    <div class="login-card surface-card">
      <div class="login-brand">
        <div class="brand-mark">M</div>
        <div>
          <h1>Mortix 管理中心</h1>
          <p>管理用户、应用分发、权限授权与系统设置</p>
        </div>
      </div>

      <form class="login-form" @submit.prevent="handleLogin">
        <label class="field">
          <span class="field-label">管理员用户名</span>
          <input
            v-model="loginUsername"
            class="input"
            type="text"
            autocomplete="username"
            placeholder="例如 admin"
            required
          />
        </label>
        <label class="field">
          <span class="field-label">密码</span>
          <input
            v-model="loginPassword"
            class="input"
            type="password"
            autocomplete="current-password"
            placeholder="请输入密码"
            required
          />
        </label>
        <p v-if="loginError" class="error-banner">{{ loginError }}</p>
        <button class="btn btn-primary login-submit" type="submit" :disabled="loggingIn">
          {{ loggingIn ? '登录中...' : '登录管理中心' }}
        </button>
      </form>

      <p class="login-hint">
        管理员账号由部署配置初始化。普通用户请前往 Mortix 登录。
      </p>
      <a class="back-link" href="../shell/">← 返回 Mortix</a>
    </div>
  </div>

  <div v-else-if="user.role !== 'admin'" class="login-page">
    <div class="login-card surface-card">
      <h1 class="denied-title">无管理员权限</h1>
      <p class="muted">
        当前登录账号 <strong>{{ user.username }}</strong> 不是管理员，无法访问管理中心。
      </p>
      <div class="modal-foot">
        <button class="btn" type="button" @click="handleLogout">退出登录</button>
        <a class="btn btn-primary" href="../shell/">返回 Mortix</a>
      </div>
    </div>
  </div>

  <div v-else class="admin-shell" :class="{ embedded }">
    <header class="admin-header">
      <div class="header-inner">
        <div class="header-brand">
          <div class="brand-mark small">M</div>
          <div class="header-title">
            <strong>Mortix 管理中心</strong>
            <span class="header-sub">账号管理 · 应用分发 · 权限授权</span>
          </div>
        </div>

        <nav class="header-tabs">
          <button
            type="button"
            class="header-tab"
            :class="{ active: activeTab === 'overview' }"
            @click="switchTab('overview')"
          >
            概览
          </button>
          <button
            type="button"
            class="header-tab"
            :class="{ active: activeTab === 'users' }"
            @click="switchTab('users')"
          >
            用户管理
          </button>
          <button
            type="button"
            class="header-tab"
            :class="{ active: activeTab === 'apps' }"
            @click="switchTab('apps')"
          >
            应用管理
          </button>
          <button
            type="button"
            class="header-tab"
            :class="{ active: activeTab === 'settings' }"
            @click="switchTab('settings')"
          >
            系统设置
          </button>
        </nav>

        <div class="header-user">
          <span class="header-username">{{ user.displayName || user.username }}</span>
          <a class="btn btn-sm btn-ghost header-open-shell" href="../shell/">打开 Mortix</a>
          <button class="btn btn-sm btn-ghost" type="button" @click="handleLogout">退出</button>
        </div>
      </div>
    </header>

    <main class="admin-main">
      <section v-if="activeTab === 'overview'" class="overview-section">
        <div class="page-head">
          <div>
            <h1 class="page-title">运行概览</h1>
            <p class="page-subtitle">
              Mortix 管理中心负责账号管理、应用包分发授权以及子应用增量同步服务。
            </p>
          </div>
          <button class="btn btn-sm" type="button" :disabled="statsLoading" @click="loadStats">
            {{ statsLoading ? '刷新中...' : '刷新数据' }}
          </button>
        </div>

        <p v-if="statsError" class="error-banner">{{ statsError }}</p>

        <div class="stat-grid">
          <button class="stat-card surface-card" type="button" @click="switchTab('users')">
            <span class="stat-label">注册用户</span>
            <strong class="stat-value">{{ stats?.users ?? '—' }}</strong>
            <span class="stat-desc">点击进入用户与授权管理</span>
          </button>
          <button class="stat-card surface-card" type="button" @click="switchTab('apps')">
            <span class="stat-label">已上架应用</span>
            <strong class="stat-value">{{ stats?.apps ?? '—' }}</strong>
            <span class="stat-desc">支持 public / protected / private</span>
          </button>
          <div class="stat-card surface-card">
            <span class="stat-label">同步变更日志</span>
            <strong class="stat-value">{{ stats?.syncChanges ?? '—' }}</strong>
            <span class="stat-desc">按 user_id + app_id 严格隔离</span>
          </div>
        </div>

        <div class="info-grid">
          <div class="surface-card info-card">
            <h2>应用可见性规则</h2>
            <ul>
              <li><span class="badge badge-public">public</span> 所有用户可直接看到并安装</li>
              <li><span class="badge badge-protected">protected</span> 所有人可见，登录并获管理员授权后才可安装</li>
              <li><span class="badge badge-private">private</span> 仅管理员、安装员或被授权用户可见并可安装</li>
            </ul>
            <p class="muted">
              安装员角色可查看并安装全部应用；未登录用户始终可以在 Mortix 中通过远程 URL 或本地 .zip 自行安装应用。
            </p>
          </div>
          <div class="surface-card info-card">
            <h2>统一增量同步协议</h2>
            <ul>
              <li>服务端仅保存通用变更日志信封（Change Envelope）与单调递增游标</li>
              <li>子应用通过 <code>@mortix/sdk</code> 的 <code>mortix.sync</code> 接口写入与拉取</li>
              <li>Shell 统一代理登录态与离线 Outbox，子应用无需关心鉴权细节</li>
            </ul>
          </div>
        </div>
      </section>

      <UsersPanel
        v-else-if="activeTab === 'users'"
        @notify="notify"
        @changed="loadStats"
      />

      <SettingsPanel
        v-else-if="activeTab === 'settings'"
        @notify="notify"
        @changed="loadStats"
      />

      <AppsPanel
        v-else
        @notify="notify"
        @changed="loadStats"
      />
    </main>
  </div>

  <div class="toast-stack">
    <div
      v-for="toast in toasts"
      :key="toast.id"
      class="toast-item"
      :class="toast.variant"
    >
      {{ toast.message }}
    </div>
  </div>
</template>

<style scoped>
.boot-screen {
  min-height: 100vh;
  display: grid;
  place-items: center;
  color: var(--text-muted);
  font-size: 14px;
}

.login-page {
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 24px;
  background:
    radial-gradient(circle at 18% 12%, rgba(37, 99, 235, 0.14), transparent 36%),
    radial-gradient(circle at 82% 88%, rgba(21, 128, 61, 0.1), transparent 34%),
    var(--bg-canvas);
}

.login-card {
  width: min(420px, 100%);
  padding: 26px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.login-brand {
  display: flex;
  align-items: center;
  gap: 12px;
}

.login-brand h1 {
  margin: 0 0 3px;
  font-size: 21px;
  letter-spacing: -0.02em;
}

.login-brand p {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.brand-mark {
  width: 42px;
  height: 42px;
  border-radius: 12px;
  background: #18181b;
  color: #fff;
  display: grid;
  place-items: center;
  font-weight: 800;
  font-size: 20px;
  flex-shrink: 0;
}

.brand-mark.small {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  font-size: 15px;
}

.login-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.login-submit {
  width: 100%;
  height: 38px;
}

.login-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-muted);
}

.back-link {
  font-size: 12px;
  text-decoration: none;
}

.denied-title {
  margin: 0;
  font-size: 19px;
}

.admin-shell {
  min-height: 100vh;
}

.admin-shell.embedded {
  min-height: 0;
}

.admin-shell.embedded .header-brand,
.admin-shell.embedded .header-open-shell {
  display: none;
}

.admin-shell.embedded .admin-main {
  padding-top: 18px;
}

.admin-header {
  position: sticky;
  top: 0;
  z-index: 40;
  background: color-mix(in srgb, var(--bg-surface) 88%, transparent);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--border);
}

.header-inner {
  max-width: 1180px;
  margin: 0 auto;
  padding: 10px 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.header-brand {
  display: flex;
  align-items: center;
  gap: 10px;
}

.header-title {
  display: flex;
  flex-direction: column;
  line-height: 1.25;
}

.header-title strong {
  font-size: 15px;
  letter-spacing: -0.01em;
}

.header-sub {
  font-size: 11px;
  color: var(--text-muted);
}

.header-tabs {
  display: inline-flex;
  align-items: center;
  padding: 3px;
  border-radius: 10px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
}

.header-tab {
  border: none;
  background: transparent;
  border-radius: 7px;
  height: 30px;
  padding: 0 14px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
  cursor: pointer;
}

.header-tab.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-sm);
}

.header-user {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.header-username {
  font-size: 12px;
  font-weight: 600;
  color: var(--success);
  background: var(--success-soft);
  padding: 4px 9px;
  border-radius: 999px;
}

.admin-main {
  max-width: 1180px;
  margin: 0 auto;
  padding: 22px 20px 48px;
}

.overview-section {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.page-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.page-title {
  margin: 0 0 5px;
  font-size: 23px;
  font-weight: 700;
  letter-spacing: -0.02em;
}

.page-subtitle {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.stat-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
}

.stat-card {
  text-align: left;
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  color: inherit;
  cursor: default;
}

button.stat-card {
  cursor: pointer;
}

button.stat-card:hover {
  border-color: var(--border-strong);
}

.stat-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.stat-value {
  font-size: 30px;
  font-weight: 750;
  letter-spacing: -0.03em;
}

.stat-desc {
  font-size: 12px;
  color: var(--text-muted);
}

.info-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
  gap: 12px;
}

.info-card {
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.info-card h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
}

.info-card ul {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  font-size: 13px;
  color: var(--text-secondary);
}

.info-card p {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
}

@media (max-width: 720px) {
  .header-inner {
    padding: 10px 14px;
  }

  .header-tabs {
    order: 3;
    width: 100%;
  }

  .header-tab {
    flex: 1;
  }

  .admin-main {
    padding: 18px 14px 40px;
  }
}
</style>
