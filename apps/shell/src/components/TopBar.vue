<script setup lang="ts">
import { computed } from 'vue'
import type { MortixAccount, ThemeMode } from '@mortix/sdk'
import { withBase } from '../core/base-url.js'
import {
  canInstallShell,
  isOnline,
  promptInstallShell,
  runtimeCapabilities,
  SHELL_APP_VERSION,
} from '../core/pwa.js'
import { pushToast } from '../core/toasts.js'

export type ShellTab = 'launcher' | 'store'

defineProps<{
  activeTab: ShellTab
  installedCount: number
  themeMode: ThemeMode
  user: MortixAccount | null
}>()

const emit = defineEmits<{
  (e: 'update:activeTab', tab: ShellTab): void
  (e: 'changeTheme', mode: ThemeMode): void
  (e: 'login'): void
  (e: 'logout'): void
}>()

const adminUrl = withBase('admin/')

const themeOptions: { value: ThemeMode; label: string }[] = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
]

const logoSrc = withBase('favicon.svg')
const shellVersion = SHELL_APP_VERSION

const alertPill = computed(() => {
  if (!isOnline.value) {
    return {
      cls: 'offline',
      label: '当前离线',
      title: '当前处于离线状态',
    }
  }
  if (!runtimeCapabilities.value.ok) {
    return {
      cls: 'warning',
      label: runtimeCapabilities.value.issueCode === 'insecure-context' ? '需 HTTPS' : '环境受限',
      title: runtimeCapabilities.value.title,
    }
  }
  return null
})

async function handleInstallShell() {
  const outcome = await promptInstallShell()
  if (outcome === 'accepted') {
    pushToast('Mortix 已加入桌面安装队列', 'success')
  }
}

function cycleTheme(current: ThemeMode) {
  const idx = themeOptions.findIndex((t) => t.value === current)
  const next = themeOptions[(idx + 1) % themeOptions.length]
  if (next) {
    emit('changeTheme', next.value)
  }
}
</script>

<template>
  <header class="topbar">
    <div class="topbar-inner">
      <div class="brand" @click="emit('update:activeTab', 'launcher')">
        <img :src="logoSrc" alt="Mortix" class="brand-logo" width="28" height="28" />
        <div class="brand-text">
          <span class="brand-name">Mortix</span>
          <span id="shell-version-badge" class="version-pill" :title="`Mortix v${shellVersion}`">
            v{{ shellVersion }}
          </span>
          <span
            v-if="alertPill"
            class="status-pill"
            :class="alertPill.cls"
            :title="alertPill.title"
          >
            <span class="dot" />
            {{ alertPill.label }}
          </span>
        </div>
      </div>

      <nav class="nav-tabs" aria-label="主导航">
        <button
          id="tab-launcher"
          type="button"
          class="tab-btn"
          :class="{ active: activeTab === 'launcher' }"
          @click="emit('update:activeTab', 'launcher')"
        >
          我的应用
          <span v-if="installedCount > 0" class="tab-count">{{ installedCount }}</span>
        </button>
        <button
          id="tab-store"
          type="button"
          class="tab-btn"
          :class="{ active: activeTab === 'store' }"
          @click="emit('update:activeTab', 'store')"
        >
          发现与安装
        </button>
      </nav>

      <div class="topbar-actions">
        <template v-if="user">
          <span class="account-pill" :title="`已登录：${user.username}，数据同步已开启`">
            <span class="account-dot" />
            <span class="account-name">{{ user.displayName || user.username }}</span>
          </span>
          <a
            v-if="user.role === 'admin'"
            id="link-admin-center"
            class="btn btn-sm"
            :href="adminUrl"
            target="_blank"
            rel="noopener"
          >
            管理中心
          </a>
          <button
            id="btn-logout"
            type="button"
            class="btn btn-sm btn-ghost"
            @click="emit('logout')"
          >
            退出
          </button>
        </template>
        <button
          v-else
          id="btn-login"
          type="button"
          class="btn btn-sm btn-primary"
          @click="emit('login')"
        >
          登录 / 同步
        </button>
        <button
          v-if="canInstallShell"
          id="btn-install-shell"
          type="button"
          class="btn btn-sm btn-primary"
          @click="handleInstallShell"
        >
          安装<span class="install-brand-suffix"> Mortix</span>
        </button>
        <button
          id="btn-theme-cycle"
          type="button"
          class="btn btn-sm"
          :title="`切换外观（当前：${themeOptions.find((t) => t.value === themeMode)?.label}）`"
          @click="cycleTheme(themeMode)"
        >
          {{ themeMode === 'dark' ? '深色' : themeMode === 'light' ? '浅色' : '自动主题' }}
        </button>
      </div>
    </div>
  </header>
</template>

<style scoped>
.topbar {
  position: sticky;
  top: 0;
  z-index: 40;
  padding-top: env(safe-area-inset-top, 0px);
  background: color-mix(in srgb, var(--bg-canvas) 88%, transparent);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--border);
}

.topbar-inner {
  max-width: 1080px;
  margin: 0 auto;
  padding: 10px max(20px, env(safe-area-inset-right, 0px)) 10px max(20px, env(safe-area-inset-left, 0px));
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex-shrink: 1;
  cursor: pointer;
}

.brand-logo {
  border-radius: 7px;
  display: block;
  flex-shrink: 0;
}

.brand-text {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.brand-name {
  font-size: 16px;
  font-weight: 700;
  letter-spacing: -0.02em;
  white-space: nowrap;
}

.version-pill {
  font-size: 11px;
  font-family: var(--font-mono);
  font-weight: 550;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--bg-subtle);
  color: var(--text-secondary);
  white-space: nowrap;
  flex-shrink: 0;
}

.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 550;
  background: var(--bg-subtle);
  color: var(--text-secondary);
  white-space: nowrap;
  flex-shrink: 0;
}

.status-pill .dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--success);
}

.status-pill.offline .dot {
  background: var(--warning);
}

.status-pill.warning {
  background: var(--warning-soft);
  color: var(--warning);
}

.status-pill.warning .dot {
  background: var(--warning);
}

.nav-tabs {
  display: inline-flex;
  align-items: center;
  padding: 3px;
  border-radius: 10px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
}

.tab-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 550;
  transition: background-color 140ms ease, color 140ms ease;
}

.tab-btn.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-sm);
}

.tab-count {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  background: var(--bg-subtle);
  color: var(--text-secondary);
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  flex-wrap: wrap;
}

.account-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 10px;
  border-radius: 999px;
  background: var(--success-soft);
  color: var(--success);
  font-size: 12px;
  font-weight: 600;
  max-width: 180px;
}

.account-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--success);
  flex-shrink: 0;
}

.account-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

a.btn {
  text-decoration: none;
}

@media (max-width: 680px) {
  .topbar-inner {
    padding: 10px max(14px, env(safe-area-inset-right, 0px)) 10px max(14px, env(safe-area-inset-left, 0px));
  }

  .nav-tabs {
    order: 3;
    width: 100%;
    justify-content: stretch;
  }

  .tab-btn {
    flex: 1;
    justify-content: center;
    height: 36px;
  }
}

@media (max-width: 420px) {
  .install-brand-suffix {
    display: none;
  }
}
</style>
