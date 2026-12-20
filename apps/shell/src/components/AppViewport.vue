<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { InstalledAppRecord, MortixHostMenuAnchor, MortixHostMenuView } from '@mortix/sdk'
import { getIframeAppUrl, isIframeApp } from '../core/app-mode.js'
import { getAppRouteBase } from '../core/base-url.js'
import { getAppIconSrc } from '../core/iframe-apps.js'
import AppIcon from './AppIcon.vue'

const props = defineProps<{
  app: InstalledAppRecord
  allApps: InstalledAppRecord[]
  active?: boolean
  shellHeaderVisible?: boolean
  hostMenuRequest?: {
    id: number
    anchor?: MortixHostMenuAnchor
    view?: MortixHostMenuView
  } | null
}>()

const emit = defineEmits<{
  (e: 'back'): void
  (e: 'switchApp', app: InstalledAppRecord): void
  (e: 'installDesktop', app: InstalledAppRecord): void
  (e: 'uninstall', app: InstalledAppRecord): void
  (e: 'iframeReady', iframe: HTMLIFrameElement | null): void
}>()

const iframeEl = ref<HTMLIFrameElement | null>(null)
const reloadNonce = ref(0)
const menuOpen = ref(false)
const hostMenuOpen = ref(false)
const hostMenuView = ref<MortixHostMenuView>('menu')
const hostMenuFromMenu = ref(false)
const hostMenuAnchor = ref<MortixHostMenuAnchor | null>(null)
const hostMenuRef = ref<HTMLElement | null>(null)

const iframeApp = computed(() => isIframeApp(props.app))
const iframeUrl = computed(() => getIframeAppUrl(props.app))

const appSrc = computed(() => {
  if (iframeApp.value) return iframeUrl.value ?? ''
  const base = getAppRouteBase(props.app.id)
  return reloadNonce.value > 0 ? `${base}?_r=${reloadNonce.value}` : base
})

const frameKey = computed(() => `${props.app.id}:${reloadNonce.value}`)
const iconSrc = computed(() => getAppIconSrc(props.app))

const hostMenuStyle = computed<Record<string, string>>(() => {
  const anchor = hostMenuAnchor.value
  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 0
  const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 0
  const margin = 8
  const preferredWidth = hostMenuView.value === 'switcher' ? 300 : 260
  const menuWidth = Math.min(preferredWidth, Math.max(200, viewportWidth - margin * 2))
  if (!anchor || viewportWidth <= 0 || viewportHeight <= 0) {
    return {
      width: `${menuWidth}px`,
      top: 'calc(10px + env(safe-area-inset-top, 0px))',
      right: 'max(10px, env(safe-area-inset-right, 0px))',
    }
  }

  const clamp = (value: number, min: number, max: number) =>
    Math.min(Math.max(value, min), Math.max(min, max))
  const style: Record<string, string> = { width: `${menuWidth}px` }

  const spaceBelow = viewportHeight - anchor.bottom - margin
  const spaceAbove = anchor.top - margin
  const openAbove = spaceBelow < 280 && spaceAbove > spaceBelow
  if (openAbove) {
    style.bottom = `${clamp(viewportHeight - anchor.top + 6, margin, viewportHeight - margin)}px`
    style.maxHeight = `${Math.max(160, Math.min(380, spaceAbove))}px`
  } else {
    style.top = `${clamp(anchor.bottom + 6, margin, viewportHeight - margin)}px`
    style.maxHeight = `${Math.max(160, Math.min(380, spaceBelow))}px`
  }

  const anchorCenter = anchor.left + (anchor.width ?? 0) / 2
  if (anchorCenter <= viewportWidth / 2) {
    style.left = `${clamp(anchor.left, margin, viewportWidth - menuWidth - margin)}px`
  } else {
    style.right = `${clamp(viewportWidth - anchor.right, margin, viewportWidth - menuWidth - margin)}px`
  }
  return style
})

watch(
  () => props.app.id,
  () => {
    menuOpen.value = false
    hostMenuOpen.value = false
    hostMenuFromMenu.value = false
    hostMenuAnchor.value = null
  },
)

watch(
  () => props.active,
  (active) => {
    if (active === false) {
      menuOpen.value = false
      hostMenuOpen.value = false
      hostMenuFromMenu.value = false
      hostMenuAnchor.value = null
    }
  },
)

watch(
  () => props.hostMenuRequest?.id,
  () => {
    const request = props.hostMenuRequest
    if (!request || props.active === false) return
    hostMenuAnchor.value = request.anchor ?? null
    hostMenuView.value = request.view ?? 'menu'
    hostMenuFromMenu.value = false
    hostMenuOpen.value = true
    menuOpen.value = false
  },
)

watch(
  () => props.shellHeaderVisible,
  (visible) => {
    if (!visible) hostMenuOpen.value = false
  },
)

watch(hostMenuOpen, (open) => {
  if (!open) return
  void nextTick(() => {
    hostMenuRef.value?.focus()
  })
})

watch(
  [iframeEl, () => props.app.id],
  () => {
    emit('iframeReady', iframeEl.value)
  },
  { flush: 'post' },
)

function handleKeydown(ev: KeyboardEvent) {
  if (ev.key !== 'Escape') return
  if (hostMenuOpen.value) {
    hostMenuOpen.value = false
  }
  if (menuOpen.value) {
    menuOpen.value = false
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown)
  emit('iframeReady', null)
})

function reloadFrame() {
  reloadNonce.value++
  menuOpen.value = false
}

defineExpose({ reloadFrame })

function handleInstallFromMenu() {
  menuOpen.value = false
  emit('installDesktop', props.app)
}

function handleUninstallFromMenu() {
  menuOpen.value = false
  emit('uninstall', props.app)
}

function closeHostMenu() {
  hostMenuOpen.value = false
}

function handleHostMenuBack() {
  hostMenuOpen.value = false
  emit('back')
}

function openHostSwitcher(anchor?: MortixHostMenuAnchor, fromMenu = false) {
  hostMenuAnchor.value = anchor ?? null
  hostMenuView.value = 'switcher'
  hostMenuFromMenu.value = fromMenu
  hostMenuOpen.value = true
  menuOpen.value = false
}

function openHostSwitcherFromHeader(ev: MouseEvent) {
  const target = ev.currentTarget
  openHostSwitcher(
    target instanceof HTMLElement ? target.getBoundingClientRect() : undefined,
  )
}

function openHostSwitcherFromMenu() {
  hostMenuView.value = 'switcher'
  hostMenuFromMenu.value = true
}

function backToHostMenu() {
  hostMenuView.value = 'menu'
  hostMenuFromMenu.value = false
}

function handleHostSwitcherPick(item: InstalledAppRecord) {
  hostMenuOpen.value = false
  if (item.id !== props.app.id) {
    emit('switchApp', item)
  }
}

function reloadFrameFromHostMenu() {
  hostMenuOpen.value = false
  reloadFrame()
}

function handleInstallFromHostMenu() {
  hostMenuOpen.value = false
  emit('installDesktop', props.app)
}

function handleUninstallFromHostMenu() {
  hostMenuOpen.value = false
  emit('uninstall', props.app)
}
</script>

<template>
  <div class="viewport-shell">
    <header v-if="shellHeaderVisible" class="viewport-bar">
      <div class="bar-inner">
        <div class="bar-left">
          <button
            id="btn-viewport-back"
            type="button"
            class="btn btn-sm back-btn"
            aria-label="返回 Mortix"
            @click="emit('back')"
          >
            <span class="back-arrow" aria-hidden="true">←</span>
            <span class="back-text">Mortix</span>
          </button>

          <div class="active-app-chip">
            <AppIcon
              :src="iconSrc"
              :name="app.manifest.name"
              :theme-color="app.manifest.themeColor"
              :size="24"
            />
            <button
              v-if="allApps.length > 1"
              id="btn-viewport-switcher"
              type="button"
              class="app-switcher"
              aria-label="切换已安装应用"
              aria-haspopup="dialog"
              @click="openHostSwitcherFromHeader"
            >
              <span class="app-switcher-label">{{ app.manifest.name }}</span>
              <span class="app-switcher-chevron" aria-hidden="true">▾</span>
            </button>
            <span v-else class="active-app-name">{{ app.manifest.name }}</span>
            <span class="app-ver">{{ iframeApp ? '在线' : `v${app.manifest.version}` }}</span>
          </div>
        </div>

        <div class="bar-right">
          <div class="desktop-actions">
            <button id="btn-viewport-reload" type="button" class="btn btn-sm btn-ghost" @click="reloadFrame">
              重载
            </button>
            <a
              v-if="iframeApp && iframeUrl"
              id="btn-viewport-external"
              :href="iframeUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="btn btn-sm btn-primary"
              title="部分网站禁止 iframe 嵌入，如容器内显示空白可在此新窗口打开"
            >
              新窗口打开
            </a>
            <button
              v-else
              id="btn-viewport-desktop"
              type="button"
              class="btn btn-sm btn-primary"
              @click="emit('installDesktop', app)"
            >
              安装到桌面
            </button>
            <button
              id="btn-viewport-uninstall"
              type="button"
              class="btn btn-sm btn-ghost danger-link"
              @click="emit('uninstall', app)"
            >
              卸载
            </button>
          </div>

          <div class="mobile-actions">
            <a
              v-if="iframeApp && iframeUrl"
              id="btn-viewport-external-mobile"
              :href="iframeUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="btn btn-sm btn-primary mobile-install-btn"
            >
              新窗口
            </a>
            <button
              v-else
              id="btn-viewport-desktop-mobile"
              type="button"
              class="btn btn-sm btn-primary mobile-install-btn"
              @click="emit('installDesktop', app)"
            >
              装桌面
            </button>
            <button
              id="btn-viewport-more"
              type="button"
              class="btn btn-sm mobile-more-btn"
              aria-label="更多操作"
              aria-haspopup="menu"
              :aria-expanded="menuOpen"
              @click="menuOpen = !menuOpen"
            >
              ⋯
            </button>
          </div>
        </div>
      </div>

      <div v-if="menuOpen" class="menu-backdrop" @click="menuOpen = false" />
      <div v-if="menuOpen" class="mobile-menu" role="menu" aria-label="应用操作菜单">
        <div class="menu-header">
          <span class="menu-app-name">{{ app.manifest.name }}</span>
          <span class="menu-app-ver">{{ iframeApp ? '在线' : `v${app.manifest.version}` }}</span>
        </div>
        <button
          id="btn-mobile-menu-reload"
          type="button"
          class="menu-item"
          role="menuitem"
          @click="reloadFrame"
        >
          重新加载应用
        </button>
        <a
          v-if="iframeApp && iframeUrl"
          id="btn-mobile-menu-external"
          :href="iframeUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="menu-item menu-item-link"
          role="menuitem"
        >
          在新窗口打开
        </a>
        <button
          v-else
          id="btn-mobile-menu-desktop"
          type="button"
          class="menu-item"
          role="menuitem"
          @click="handleInstallFromMenu"
        >
          安装到桌面 (独立 PWA)
        </button>
        <div class="menu-divider" />
        <button
          id="btn-mobile-menu-uninstall"
          type="button"
          class="menu-item menu-item-danger"
          role="menuitem"
          @click="handleUninstallFromMenu"
        >
          卸载此应用
        </button>
      </div>
    </header>

    <div class="frame-wrap">
      <iframe
        :key="frameKey"
        ref="iframeEl"
        class="app-frame"
        :title="app.manifest.name"
        :src="appSrc"
        allowfullscreen
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"
      />
    </div>

    <Teleport to="body">
      <div v-if="hostMenuOpen" class="host-menu-backdrop" @click="closeHostMenu" />
      <div
        v-if="hostMenuOpen"
        ref="hostMenuRef"
        class="host-menu"
        :style="hostMenuStyle"
        :role="hostMenuView === 'switcher' ? 'dialog' : 'menu'"
        :aria-label="hostMenuView === 'switcher' ? '切换应用' : 'Mortix 应用菜单'"
        tabindex="-1"
      >
        <template v-if="hostMenuView === 'switcher'">
          <div class="host-menu-head host-switcher-head">
            <div class="host-switcher-title">
              <button
                v-if="hostMenuFromMenu"
                id="btn-host-switcher-back"
                type="button"
                class="host-switcher-back"
                aria-label="返回 Mortix 菜单"
                @click="backToHostMenu"
              >
                ←
              </button>
              <span class="host-menu-app-name">切换应用</span>
            </div>
            <span class="host-menu-app-ver">{{ allApps.length }} 个</span>
          </div>
          <div
            v-if="allApps.length > 1"
            class="host-switcher-list"
            role="listbox"
            aria-label="选择要切换的应用"
          >
            <button
              v-for="item in allApps"
              :key="item.id"
              type="button"
              class="host-switcher-item"
              :class="{ active: item.id === app.id }"
              role="option"
              :aria-selected="item.id === app.id"
              @click="handleHostSwitcherPick(item)"
            >
              <AppIcon
                :src="getAppIconSrc(item)"
                :name="item.manifest.name"
                :theme-color="item.manifest.themeColor"
                :size="32"
              />
              <span class="host-switcher-info">
                <span class="host-switcher-name">{{ item.manifest.name }}</span>
                <span class="host-switcher-meta">
                  {{ isIframeApp(item) ? '在线' : `v${item.manifest.version}` }}
                </span>
              </span>
              <span v-if="item.id === app.id" class="host-switcher-current">当前</span>
            </button>
          </div>
          <div v-else class="host-switcher-empty">还没有其他已安装应用</div>
        </template>

        <template v-else>
          <div class="host-menu-head">
            <AppIcon
              :src="iconSrc"
              :name="app.manifest.name"
              :theme-color="app.manifest.themeColor"
              :size="28"
            />
            <div class="host-menu-title">
              <span class="host-menu-app-name">{{ app.manifest.name }}</span>
              <span class="host-menu-app-ver">{{ iframeApp ? '在线' : `v${app.manifest.version}` }}</span>
            </div>
          </div>

          <button
            v-if="allApps.length > 1"
            id="btn-host-menu-switch-app"
            type="button"
            class="host-menu-item host-menu-item-action"
            role="menuitem"
            aria-haspopup="dialog"
            @click="openHostSwitcherFromMenu"
          >
            <span>切换应用</span>
            <span class="host-menu-item-hint" aria-hidden="true">›</span>
          </button>

          <div class="host-menu-divider" />

          <button
            id="btn-host-menu-back"
            type="button"
            class="host-menu-item"
            role="menuitem"
            @click="handleHostMenuBack"
          >
            返回 Mortix
          </button>
          <button
            id="btn-host-menu-reload"
            type="button"
            class="host-menu-item"
            role="menuitem"
            @click="reloadFrameFromHostMenu"
          >
            重新加载应用
          </button>
          <a
            v-if="iframeApp && iframeUrl"
            id="btn-host-menu-external"
            :href="iframeUrl"
            target="_blank"
            rel="noopener noreferrer"
            class="host-menu-item host-menu-item-link"
            role="menuitem"
            @click="closeHostMenu"
          >
            在新窗口打开
          </a>
          <button
            v-else
            id="btn-host-menu-desktop"
            type="button"
            class="host-menu-item"
            role="menuitem"
            @click="handleInstallFromHostMenu"
          >
            安装到桌面 (独立 PWA)
          </button>

          <div class="host-menu-divider" />

          <button
            id="btn-host-menu-uninstall"
            type="button"
            class="host-menu-item host-menu-item-danger"
            role="menuitem"
            @click="handleUninstallFromHostMenu"
          >
            卸载此应用
          </button>
        </template>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.viewport-shell {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 100%;
  height: 100%;
  height: 100dvh;
  overflow: hidden;
  background: var(--bg-canvas);
}

.viewport-bar {
  position: relative;
  z-index: 40;
  padding-top: env(safe-area-inset-top, 0px);
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.bar-inner {
  height: 46px;
  padding-left: max(12px, env(safe-area-inset-left, 0px));
  padding-right: max(12px, env(safe-area-inset-right, 0px));
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}

.bar-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
}

.bar-right {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.desktop-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.mobile-actions {
  display: none;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.back-btn {
  flex-shrink: 0;
}

.active-app-chip {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
}

.active-app-name {
  font-size: 13px;
  font-weight: 650;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.app-switcher {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  height: 30px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 600;
  min-width: 0;
  max-width: 180px;
  cursor: pointer;
}

.app-switcher:hover {
  border-color: var(--border-strong);
  background: var(--bg-hover);
}

.app-switcher-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.app-switcher-chevron {
  font-size: 10px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.app-ver {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.menu-backdrop {
  position: fixed;
  inset: 0;
  z-index: 49;
  background: transparent;
}

.mobile-menu {
  position: fixed;
  top: calc(50px + env(safe-area-inset-top, 0px));
  right: max(10px, env(safe-area-inset-right, 0px));
  z-index: 60;
  min-width: 196px;
  max-width: calc(100vw - 20px);
  padding: 6px;
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  border: 1px solid var(--border);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.menu-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px 8px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 4px;
}

.menu-app-name {
  font-size: 13px;
  font-weight: 650;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.menu-app-ver {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.menu-item {
  width: 100%;
  text-align: left;
  border: none;
  border-radius: 8px;
  padding: 9px 10px;
  background: transparent;
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 500;
}

.menu-item:hover {
  background: var(--bg-subtle);
}

.menu-item-link {
  display: block;
  text-decoration: none;
  box-sizing: border-box;
}

.menu-divider {
  height: 1px;
  background: var(--border);
  margin: 4px 0;
}

.menu-item-danger {
  color: var(--danger);
}

.menu-item-danger:hover {
  background: var(--danger-soft);
}

.host-menu-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: transparent;
}

.host-menu {
  position: fixed;
  z-index: 100;
  max-width: calc(100vw - 16px);
  padding: 6px;
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  border: 1px solid var(--border);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow-y: auto;
  outline: none;
  box-sizing: border-box;
}

.host-menu-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px 10px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 4px;
}

.host-switcher-head {
  justify-content: space-between;
  align-items: center;
}

.host-switcher-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.host-switcher-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 48px;
  padding: 8px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-primary);
  text-align: left;
  box-sizing: border-box;
  flex-shrink: 0;
}

.host-switcher-item:hover {
  background: var(--bg-subtle);
}

.host-switcher-item.active {
  background: var(--accent-soft);
}

.host-switcher-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.host-switcher-name {
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.host-switcher-meta {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
}

.host-switcher-current {
  font-size: 11px;
  font-weight: 600;
  color: var(--accent);
  flex-shrink: 0;
}

.host-switcher-empty {
  padding: 16px 12px;
  text-align: center;
  font-size: 13px;
  color: var(--text-muted);
}

.host-menu-title {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.host-menu-app-name {
  font-size: 13px;
  font-weight: 650;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.host-menu-app-ver {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
}

.host-switcher-title {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.host-switcher-back {
  width: 26px;
  height: 26px;
  padding: 0;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 15px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.host-switcher-back:hover {
  background: var(--bg-subtle);
  color: var(--text-primary);
}

.host-menu-divider {
  height: 1px;
  background: var(--border);
  margin: 4px 0;
}

.host-menu-item {
  width: 100%;
  box-sizing: border-box;
  text-align: left;
  border: none;
  border-radius: 8px;
  padding: 9px 10px;
  background: transparent;
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 500;
  text-decoration: none;
  flex-shrink: 0;
}

.host-menu-item:hover {
  background: var(--bg-subtle);
}

.host-menu-item-action {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.host-menu-item-hint {
  color: var(--text-muted);
  font-size: 16px;
  line-height: 1;
  flex-shrink: 0;
}

.host-menu-item-link {
  display: block;
}

.host-menu-item-danger {
  color: var(--danger);
}

.host-menu-item-danger:hover {
  background: var(--danger-soft);
}

.frame-wrap {
  flex: 1;
  width: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  position: relative;
}

.app-frame {
  width: 100%;
  height: 100%;
  border: none;
  display: block;
  background: var(--bg-canvas);
}

.danger-link:hover {
  color: var(--danger);
  background: var(--danger-soft);
}

@media (max-width: 640px) {
  .bar-inner {
    padding-left: max(8px, env(safe-area-inset-left, 0px));
    padding-right: max(8px, env(safe-area-inset-right, 0px));
    gap: 6px;
  }

  .bar-left {
    gap: 6px;
  }

  .back-btn {
    width: 34px;
    height: 34px;
    padding: 0;
    justify-content: center;
  }

  .back-text {
    display: none;
  }

  .active-app-chip {
    gap: 6px;
  }

  .app-switcher {
    font-size: 16px;
    height: 34px;
    max-width: 100%;
  }

  .app-ver {
    display: none;
  }

  .desktop-actions {
    display: none;
  }

  .mobile-actions {
    display: flex;
  }

  .mobile-install-btn {
    height: 34px;
    padding: 0 10px;
  }

  .mobile-more-btn {
    width: 34px;
    height: 34px;
    padding: 0;
    font-size: 16px;
    line-height: 1;
  }
}
</style>
