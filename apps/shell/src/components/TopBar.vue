<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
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

const props = defineProps<{
  themeMode: ThemeMode
  user: MortixAccount | null
  authLoading: boolean
  checkingUpdates?: boolean
  updateCount?: number
  editingLauncher?: boolean
}>()

const emit = defineEmits<{
  (e: 'home'): void
  (e: 'openAdmin'): void
  (e: 'changeTheme', mode: ThemeMode): void
  (e: 'login'): void
  (e: 'logout'): void
  (e: 'checkUpdates'): void
  (e: 'toggleEditLauncher'): void
}>()

const themeOptions: { value: ThemeMode; label: string }[] = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
]

const logoSrc = withBase('favicon.svg')
const shellVersion = SHELL_APP_VERSION
const accountMenuOpen = ref(false)
const accountMenuRef = ref<HTMLElement | null>(null)
const accountMenuPos = ref({ top: 0, right: 12 })

const themeLabel = computed(
  () => themeOptions.find((item) => item.value === props.themeMode)?.label ?? '跟随系统',
)

const updateCountLabel = computed(() => {
  const count = props.updateCount ?? 0
  return count > 99 ? '99+' : String(count)
})

const updateCheckTitle = computed(() => {
  if (props.checkingUpdates) return '正在检查应用更新...'
  const count = props.updateCount ?? 0
  if (count > 0) return `${count} 个应用有新版本，点击检查更新`
  return '检查应用更新'
})

const userDisplayName = computed(() => props.user?.displayName || props.user?.username || '')
const userInitial = computed(() => userDisplayName.value.slice(0, 1).toUpperCase())

const roleLabel = computed(() => {
  if (props.user?.role === 'admin') return '管理员'
  if (props.user?.role === 'installer') return '安装员'
  return '普通用户'
})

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

const accountMenuStyle = computed(() => ({
  top: `${accountMenuPos.value.top}px`,
  right: `${accountMenuPos.value.right}px`,
  maxHeight: `calc(100dvh - ${accountMenuPos.value.top}px - 12px)`,
}))

function updateAccountMenuPosition() {
  if (typeof window === 'undefined') return
  const rect = accountMenuRef.value?.getBoundingClientRect()
  if (!rect) return
  accountMenuPos.value = {
    top: Math.round(rect.bottom + 8),
    right: Math.max(8, Math.round(window.innerWidth - rect.right)),
  }
}

function closeAccountMenu() {
  accountMenuOpen.value = false
}

function toggleAccountMenu() {
  if (accountMenuOpen.value) {
    accountMenuOpen.value = false
    return
  }
  updateAccountMenuPosition()
  accountMenuOpen.value = true
}

function handleEditLauncher() {
  accountMenuOpen.value = false
  emit('toggleEditLauncher')
}

function openAdminCenter() {
  accountMenuOpen.value = false
  emit('openAdmin')
}

function handleLogout() {
  accountMenuOpen.value = false
  emit('logout')
}

function handleDocumentKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    accountMenuOpen.value = false
  }
}

function handleViewportResize() {
  if (accountMenuOpen.value) {
    updateAccountMenuPosition()
  }
}

watch(
  () => props.user,
  () => {
    accountMenuOpen.value = false
  },
)

onMounted(() => {
  document.addEventListener('keydown', handleDocumentKeydown)
  window.addEventListener('resize', handleViewportResize)
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', handleDocumentKeydown)
  window.removeEventListener('resize', handleViewportResize)
})
</script>

<template>
  <header class="topbar">
    <div class="topbar-inner">
      <button type="button" class="brand brand-btn" aria-label="返回 Mortix 首页" @click="emit('home')">
        <img :src="logoSrc" alt="Mortix" class="brand-logo" width="28" height="28" />
        <span class="brand-text">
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
        </span>
      </button>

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
          id="btn-check-app-updates"
          type="button"
          class="icon-btn update-check-btn"
          :class="{ 'has-updates': (updateCount ?? 0) > 0, 'is-checking': checkingUpdates }"
          :disabled="checkingUpdates"
          :title="updateCheckTitle"
          :aria-label="updateCheckTitle"
          :aria-busy="checkingUpdates"
          @click="emit('checkUpdates')"
        >
          <svg
            class="update-check-icon"
            :class="{ spinning: checkingUpdates }"
            aria-hidden="true"
            viewBox="0 0 24 24"
            width="17"
            height="17"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M21 12a9 9 0 0 1-15.5 6.2L3 16" />
            <path d="M3 21v-5h5" />
            <path d="M3 12a9 9 0 0 1 15.5-6.2L21 8" />
            <path d="M21 3v5h-5" />
          </svg>
          <span
            v-if="(updateCount ?? 0) > 0 && !checkingUpdates"
            class="update-check-badge"
            aria-hidden="true"
          >
            {{ updateCountLabel }}
          </span>
        </button>

        <button
          id="btn-theme-cycle"
          type="button"
          class="icon-btn"
          :title="`切换外观（当前：${themeLabel}）`"
          :aria-label="`切换外观，当前${themeLabel}`"
          @click="cycleTheme(themeMode)"
        >
          <svg
            v-if="themeMode === 'dark'"
            aria-hidden="true"
            viewBox="0 0 24 24"
            width="17"
            height="17"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
          </svg>
          <svg
            v-else-if="themeMode === 'light'"
            aria-hidden="true"
            viewBox="0 0 24 24"
            width="17"
            height="17"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2M12 20v2M4.93 4.93l1.42 1.42M17.65 17.65l1.42 1.42M2 12h2M20 12h2M4.93 19.07l1.42-1.42M17.65 6.35l1.42-1.42" />
          </svg>
          <svg
            v-else
            aria-hidden="true"
            viewBox="0 0 24 24"
            width="17"
            height="17"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <rect x="3" y="4" width="18" height="12" rx="2" />
            <path d="M8 20h8M12 16v4" />
          </svg>
        </button>

        <div v-if="user" ref="accountMenuRef" class="account-menu">
          <button
            id="btn-account-menu"
            type="button"
            class="account-trigger"
            aria-haspopup="menu"
            :aria-expanded="accountMenuOpen"
            :title="`已登录：${user.username}`"
            @click.stop="toggleAccountMenu"
          >
            <span class="account-avatar">{{ userInitial }}</span>
            <span class="account-name">{{ userDisplayName }}</span>
            <svg
              class="account-chevron"
              aria-hidden="true"
              viewBox="0 0 24 24"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
        </div>

        <button
          v-else
          id="btn-login"
          type="button"
          class="btn btn-sm btn-primary"
          :disabled="authLoading"
          :aria-busy="authLoading"
          @click="emit('login')"
        >
          <span v-if="authLoading" class="btn-spinner" aria-hidden="true" />
          {{ authLoading ? '加载中...' : '登录' }}
        </button>
      </div>
    </div>
  </header>

  <Teleport to="body">
    <template v-if="accountMenuOpen && user">
      <div
        class="account-menu-backdrop"
        @click="closeAccountMenu"
        @contextmenu.prevent="closeAccountMenu"
      />
      <div class="account-dropdown" role="menu" :style="accountMenuStyle">
        <div class="account-meta">
          <strong>{{ userDisplayName }}</strong>
          <span>@{{ user.username }} · {{ roleLabel }}</span>
        </div>
        <button
          id="btn-account-edit-launcher"
          type="button"
          class="menu-item"
          role="menuitem"
          @click="handleEditLauncher"
        >
          {{ editingLauncher ? '完成编辑' : '编辑应用排序' }}
        </button>
        <button
          v-if="user.role === 'admin'"
          id="btn-account-admin"
          type="button"
          class="menu-item"
          role="menuitem"
          @click="openAdminCenter"
        >
          管理中心
        </button>
        <button
          id="btn-logout"
          type="button"
          class="menu-item danger"
          role="menuitem"
          @click="handleLogout"
        >
          退出登录
        </button>
      </div>
    </template>
  </Teleport>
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
  max-width: 1120px;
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
}

.brand-btn {
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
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

.topbar-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-shrink: 0;
  flex-wrap: nowrap;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  padding: 0;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}

.icon-btn:hover:not(:disabled) {
  background: var(--bg-subtle);
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.icon-btn:disabled {
  cursor: wait;
  opacity: 0.75;
}

.update-check-btn {
  position: relative;
}

.update-check-btn.has-updates {
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
}

.update-check-icon.spinning {
  animation: topbar-spin 0.85s linear infinite;
}

.update-check-badge {
  position: absolute;
  top: -5px;
  right: -5px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--accent);
  color: #ffffff;
  font-size: 10px;
  font-weight: 700;
  line-height: 16px;
  text-align: center;
  box-shadow: 0 0 0 2px var(--bg-canvas);
  pointer-events: none;
}

.btn-spinner {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  border: 2px solid color-mix(in srgb, currentColor 30%, transparent);
  border-top-color: currentColor;
  flex-shrink: 0;
  animation: topbar-spin 0.75s linear infinite;
}

@keyframes topbar-spin {
  to {
    transform: rotate(360deg);
  }
}

.account-menu {
  position: relative;
}

.account-trigger {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 34px;
  padding: 0 9px 0 4px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 600;
  max-width: 190px;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.account-trigger:hover {
  background: var(--bg-subtle);
  border-color: var(--border-strong);
}

.account-avatar {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 12px;
  font-weight: 700;
  flex-shrink: 0;
}

.account-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.account-chevron {
  color: var(--text-muted);
  flex-shrink: 0;
}

.account-menu-backdrop {
  position: fixed;
  inset: 0;
  z-index: 88;
  background: transparent;
}

.account-dropdown {
  position: fixed;
  z-index: 89;
  min-width: 190px;
  max-width: calc(100vw - 16px);
  overflow-y: auto;
  padding: 6px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
  gap: 2px;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.account-dropdown::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}

.account-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px 10px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 4px;
}

.account-meta strong {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.account-meta span {
  font-size: 11px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.menu-item {
  width: 100%;
  border: none;
  background: transparent;
  color: var(--text-primary);
  text-align: left;
  padding: 8px 10px;
  border-radius: 7px;
  font-size: 13px;
  font-weight: 500;
}

.menu-item:hover {
  background: var(--bg-subtle);
}

.menu-item.danger {
  color: var(--danger);
}

.menu-item.danger:hover {
  background: var(--danger-soft);
}

@media (max-width: 680px) {
  .topbar-inner {
    padding: 9px max(14px, env(safe-area-inset-right, 0px)) 9px max(14px, env(safe-area-inset-left, 0px));
    gap: 8px 10px;
  }

  .brand {
    flex: 1 1 auto;
    min-width: 0;
  }

  .topbar-actions {
    gap: 6px;
  }
}

@media (max-width: 540px) {
  .version-pill,
  .status-pill {
    display: none;
  }

  .account-name {
    display: none;
  }

  .account-trigger {
    padding: 0 5px 0 4px;
    max-width: none;
  }

  .account-chevron {
    display: none;
  }
}

@media (max-width: 420px) {
  .install-brand-suffix {
    display: none;
  }
}
</style>
