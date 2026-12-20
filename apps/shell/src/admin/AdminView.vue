<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { authInitialized, currentUser } from '../core/api.js'
import { pushToast } from '../core/toasts.js'
import { getOverview } from './api.js'
import type { OverviewStats } from './types.js'
import AppsPanel from './components/AppsPanel.vue'
import SettingsPanel from './components/SettingsPanel.vue'
import SyncPanel from './components/SyncPanel.vue'
import UsersPanel from './components/UsersPanel.vue'

type AdminSection = 'overview' | 'users' | 'apps' | 'sync' | 'settings'

const props = defineProps<{
  embedded?: boolean
}>()

const emit = defineEmits<{
  (e: 'require-login'): void
  (e: 'logout'): void
}>()

const activeSection = ref<AdminSection>('overview')
const stats = ref<OverviewStats | null>(null)
const statsLoading = ref(false)
const statsError = ref<string | null>(null)
const syncInitialUserId = ref('')

async function loadStats() {
  if (currentUser.value?.role !== 'admin') return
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

function switchSection(section: AdminSection) {
  activeSection.value = section
  if (section === 'overview') {
    void loadStats()
  }
}

function openSyncForUser(userId?: string) {
  syncInitialUserId.value = userId ?? ''
  activeSection.value = 'sync'
}

function notify(message: string, variant: 'info' | 'success' | 'warning' | 'error' = 'info') {
  pushToast(message, variant)
}

watch(
  () => currentUser.value?.role,
  (role) => {
    if (role === 'admin') {
      void loadStats()
    } else {
      stats.value = null
    }
  },
)

onMounted(() => {
  if (currentUser.value?.role === 'admin') {
    void loadStats()
  }
})
</script>

<template>
  <div v-if="!authInitialized" class="admin-state">
    <p class="muted">正在加载管理中心...</p>
  </div>

  <div v-else-if="!currentUser" class="admin-state">
    <div class="surface-card state-card">
      <span class="badge">管理中心</span>
      <h1>需要管理员账号</h1>
      <p class="muted">请先登录 Mortix 管理员账号，登录后即可在此管理用户、应用与系统设置。</p>
      <button class="btn btn-primary" type="button" @click="emit('require-login')">登录管理员账号</button>
    </div>
  </div>

  <div v-else-if="currentUser.role !== 'admin'" class="admin-state">
    <div class="surface-card state-card">
      <span class="badge">管理中心</span>
      <h1>无管理员权限</h1>
      <p class="muted">
        当前账号 <strong>{{ currentUser.username }}</strong> 不是管理员，无法访问管理中心。
      </p>
      <button class="btn" type="button" @click="emit('logout')">退出并切换账号</button>
    </div>
  </div>

  <section v-else class="admin-view">
    <div class="admin-head" :class="{ 'is-embedded': props.embedded }">
      <div v-if="!props.embedded">
        <h1 class="page-title">管理中心</h1>
        <p class="page-subtitle">账号管理、应用分发、权限授权与系统设置。</p>
      </div>
      <nav class="admin-tabs" aria-label="管理中心导航">
        <button
          id="admin-tab-overview"
          type="button"
          class="admin-tab"
          :class="{ active: activeSection === 'overview' }"
          @click="switchSection('overview')"
        >
          概览
        </button>
        <button
          id="admin-tab-users"
          type="button"
          class="admin-tab"
          :class="{ active: activeSection === 'users' }"
          @click="switchSection('users')"
        >
          用户管理
        </button>
        <button
          id="admin-tab-apps"
          type="button"
          class="admin-tab"
          :class="{ active: activeSection === 'apps' }"
          @click="switchSection('apps')"
        >
          应用管理
        </button>
        <button
          id="admin-tab-sync"
          type="button"
          class="admin-tab"
          :class="{ active: activeSection === 'sync' }"
          @click="openSyncForUser()"
        >
          同步数据
        </button>
        <button
          id="admin-tab-settings"
          type="button"
          class="admin-tab"
          :class="{ active: activeSection === 'settings' }"
          @click="switchSection('settings')"
        >
          系统设置
        </button>
      </nav>
    </div>

    <div v-if="activeSection === 'overview'" class="overview-section">
      <div class="overview-bar">
        <p class="muted">运行概览与当前实例的基础规则。</p>
        <button class="btn btn-sm" type="button" :disabled="statsLoading" @click="loadStats">
          {{ statsLoading ? '刷新中...' : '刷新数据' }}
        </button>
      </div>

      <p v-if="statsError" class="error-banner">{{ statsError }}</p>

      <div class="stat-grid">
        <button class="stat-card surface-card" type="button" @click="switchSection('users')">
          <span class="stat-label">注册用户</span>
          <strong class="stat-value">{{ stats?.users ?? '—' }}</strong>
          <span class="stat-desc">点击进入用户与授权管理</span>
        </button>
        <button class="stat-card surface-card" type="button" @click="switchSection('apps')">
          <span class="stat-label">已上架应用</span>
          <strong class="stat-value">{{ stats?.apps ?? '—' }}</strong>
          <span class="stat-desc">支持 public / protected / private</span>
        </button>
        <button class="stat-card surface-card" type="button" @click="openSyncForUser()">
          <span class="stat-label">同步变更日志</span>
          <strong class="stat-value">{{ stats?.syncChanges ?? '—' }}</strong>
          <span class="stat-desc">按 user_id + app_id 严格隔离，点击审核数据</span>
        </button>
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
    </div>

    <UsersPanel
      v-else-if="activeSection === 'users'"
      @notify="notify"
      @changed="loadStats"
      @view-sync="openSyncForUser"
    />

    <SyncPanel
      v-else-if="activeSection === 'sync'"
      :initial-user-id="syncInitialUserId"
    />

    <SettingsPanel
      v-else-if="activeSection === 'settings'"
      @notify="notify"
      @changed="loadStats"
    />

    <AppsPanel
      v-else
      @notify="notify"
      @changed="loadStats"
    />
  </section>
</template>

<style scoped>
.admin-state {
  min-height: 45vh;
  display: grid;
  place-items: center;
  padding: 24px 0;
}

.state-card {
  width: min(440px, 100%);
  padding: 24px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
}

.state-card h1 {
  margin: 0;
  font-size: 22px;
  letter-spacing: -0.02em;
}

.state-card p {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
}

.admin-view {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.admin-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.admin-head.is-embedded {
  align-items: center;
  justify-content: flex-start;
}

.page-title {
  margin: 0 0 5px;
  font-size: 24px;
  font-weight: 700;
  letter-spacing: -0.02em;
}

.page-subtitle {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.admin-tabs {
  display: inline-flex;
  align-items: center;
  padding: 3px;
  border-radius: 10px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  max-width: 100%;
  overflow-x: auto;
}

.admin-tab {
  border: none;
  background: transparent;
  border-radius: 7px;
  height: 30px;
  padding: 0 13px;
  font-size: 13px;
  font-weight: 550;
  color: var(--text-secondary);
  white-space: nowrap;
  transition: background-color 140ms ease, color 140ms ease;
}

.admin-tab.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-sm);
}

.overview-section {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.overview-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.overview-bar p {
  margin: 0;
  font-size: 13px;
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
  .admin-head {
    align-items: stretch;
  }

  .admin-tabs {
    width: 100%;
  }

  .admin-tab {
    flex: 1;
    padding: 0 8px;
  }
}
</style>
