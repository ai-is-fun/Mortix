<script setup lang="ts">
import { computed } from 'vue'
import type { ThemeMode } from '@mortix/sdk'
import { withBase } from '../core/base-url.js'
import {
  canInstallShell,
  isOnline,
  promptInstallShell,
  runtimeCapabilities,
  swReady,
} from '../core/pwa.js'
import { pushToast } from '../core/toasts.js'

export type ShellTab = 'launcher' | 'store'

defineProps<{
  activeTab: ShellTab
  installedCount: number
  themeMode: ThemeMode
}>()

const emit = defineEmits<{
  (e: 'update:activeTab', tab: ShellTab): void
  (e: 'changeTheme', mode: ThemeMode): void
}>()

const themeOptions: { value: ThemeMode; label: string }[] = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
]

const logoSrc = withBase('favicon.svg')

const statusPill = computed(() => {
  if (!isOnline.value) {
    return {
      cls: 'offline',
      label: '离线模式',
      title: '当前处于离线状态',
    }
  }
  if (!runtimeCapabilities.value.ok) {
    return {
      cls: 'warning',
      label: runtimeCapabilities.value.issueCode === 'insecure-context' ? '需 HTTPS' : '离线不可用',
      title: runtimeCapabilities.value.title,
    }
  }
  return {
    cls: 'online',
    label: swReady.value ? '离线就绪' : '在线',
    title: swReady.value ? 'Service Worker 与本地缓存已就绪' : '正在初始化离线运行时',
  }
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
          <span class="status-pill" :class="statusPill.cls" :title="statusPill.title">
            <span class="dot" />
            {{ statusPill.label }}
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
