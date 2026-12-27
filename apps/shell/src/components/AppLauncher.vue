<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import draggable from 'vuedraggable/src/vuedraggable'
import type { InstalledAppRecord } from '@mortix/sdk'
import { withBase } from '../core/base-url.js'
import {
  getIframeAppUrl,
  isIframeApp,
  shouldOpenIframeAppInNewWindow,
} from '../core/app-mode.js'
import { getAppIconSrc } from '../core/iframe-apps.js'
import AppIcon from './AppIcon.vue'

const emptyLogoSrc = withBase('favicon.svg')

const props = defineProps<{
  apps: InstalledAppRecord[]
  checkingAppId: string | null
  updateVersions?: Record<string, string>
  forcedUpdateIds?: string[]
  autoUpdateApps?: Record<string, boolean>
  autoUpdatingIds?: string[]
}>()

const emit = defineEmits<{
  (e: 'open', app: InstalledAppRecord): void
  (e: 'openInFrame', app: InstalledAppRecord): void
  (e: 'installDesktop', app: InstalledAppRecord): void
  (e: 'checkUpdate', app: InstalledAppRecord): void
  (e: 'toggleAutoUpdate', app: InstalledAppRecord, enabled: boolean): void
  (e: 'toggleOpenInNewWindow', app: InstalledAppRecord, enabled: boolean): void
  (e: 'edit', app: InstalledAppRecord): void
  (e: 'uninstall', app: InstalledAppRecord): void
  (e: 'reorder', orderIds: string[]): void
  (e: 'openDiscover'): void
}>()

const query = ref('')
const draggingId = ref<string | null>(null)

interface ContextMenuState {
  appId: string
  x: number
  y: number
}

const contextMenu = ref<ContextMenuState | null>(null)

const filteredApps = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return props.apps
  return props.apps.filter(
    (app) =>
      app.manifest.name.toLowerCase().includes(q) ||
      app.manifest.description.toLowerCase().includes(q) ||
      app.id.toLowerCase().includes(q),
  )
})

const displayApps = computed<InstalledAppRecord[]>({
  get: () => filteredApps.value,
  set: (next) => {
    if (!canDragNow()) return
    emit(
      'reorder',
      next.map((app) => app.id),
    )
  },
})

const menuApp = computed<InstalledAppRecord | null>(() => {
  const state = contextMenu.value
  if (!state) return null
  return props.apps.find((app) => app.id === state.appId) ?? null
})

const menuIsIframe = computed(() => (menuApp.value ? isIframeApp(menuApp.value) : false))
const menuIframeUrl = computed(() => (menuApp.value ? getIframeAppUrl(menuApp.value) : ''))
const menuOpenInNewWindow = computed(() => Boolean(menuApp.value?.openInNewWindow))
const menuIsLocalZip = computed(() => {
  const app = menuApp.value
  if (!app) return false
  return app.sourceType === 'local-zip' || app.sourceUrl.startsWith('local-zip://')
})
const menuChecking = computed(
  () => Boolean(menuApp.value && props.checkingAppId === menuApp.value.id),
)
const menuAutoUpdating = computed(
  () => Boolean(menuApp.value && props.autoUpdatingIds?.includes(menuApp.value.id)),
)
const menuAutoUpdate = computed(
  () => Boolean(menuApp.value && props.autoUpdateApps?.[menuApp.value.id]),
)
const menuUpdateVersion = computed(() =>
  menuApp.value ? props.updateVersions?.[menuApp.value.id] : undefined,
)
const menuForceUpdate = computed(() =>
  Boolean(menuApp.value && props.forcedUpdateIds?.includes(menuApp.value.id)),
)
const menuUpdateDisabled = computed(
  () => menuIsLocalZip.value || menuChecking.value || menuAutoUpdating.value,
)
const menuAutoUpdateDisabled = computed(
  () => menuIsLocalZip.value || menuAutoUpdating.value,
)

function canDragNow(): boolean {
  return !query.value.trim() && props.apps.length > 1 && !contextMenu.value
}

let suppressClickUntil = 0

function activateTile(app: InstalledAppRecord) {
  if (Date.now() < suppressClickUntil) return
  emit('open', app)
}

function handleTileContextMenu(app: InstalledAppRecord, event: MouseEvent) {
  if (Date.now() < ignoreTouchContextMenuUntil) return
  openContextMenu(app, event.clientX, event.clientY)
}

function openContextMenu(app: InstalledAppRecord, x: number, y: number) {
  if (typeof window === 'undefined') return
  const margin = 8
  const menuWidth = 200
  const menuHeight = isIframeApp(app) ? 320 : 250
  const left = Math.min(Math.max(margin, x), Math.max(margin, window.innerWidth - menuWidth - margin))
  const top = Math.min(Math.max(margin, y), Math.max(margin, window.innerHeight - menuHeight - margin))
  contextMenu.value = { appId: app.id, x: left, y: top }
}

function openContextMenuForTile(app: InstalledAppRecord, tile: HTMLElement) {
  if (typeof window === 'undefined') return
  const rect = tile.getBoundingClientRect()
  const margin = 8
  const menuWidth = 200
  const menuHeight = isIframeApp(app) ? 320 : 250
  const left = Math.min(
    Math.max(margin, rect.left + rect.width / 2 - menuWidth / 2),
    Math.max(margin, window.innerWidth - menuWidth - margin),
  )
  const spaceAbove = rect.top - margin
  const spaceBelow = window.innerHeight - rect.bottom - margin
  let top: number
  if (spaceAbove >= menuHeight) {
    top = rect.top - menuHeight - 6
  } else if (spaceBelow >= menuHeight || spaceBelow >= spaceAbove) {
    top = rect.bottom + 6
  } else {
    top = Math.max(margin, spaceAbove - 6)
  }
  top = Math.min(Math.max(margin, top), Math.max(margin, window.innerHeight - menuHeight - margin))
  contextMenu.value = { appId: app.id, x: left, y: top }
}

function openContextMenuFromElement(app: InstalledAppRecord, event: Event) {
  const current = event.currentTarget as HTMLElement | null
  const tile = current?.closest('.launcher-tile') as HTMLElement | null
  if (tile) {
    openContextMenuForTile(app, tile)
  } else {
    openContextMenu(app, window.innerWidth / 2, window.innerHeight / 2)
  }
}

function closeContextMenu() {
  contextMenu.value = null
  clearLongPressReleaseGuard()
  if (!draggingId.value) {
    suppressClickUntil = 0
  }
}

function menuOpen(app: InstalledAppRecord) {
  closeContextMenu()
  emit('open', app)
}

function menuOpenInFrame(app: InstalledAppRecord) {
  closeContextMenu()
  emit('openInFrame', app)
}

function menuToggleOpenInNewWindow(app: InstalledAppRecord) {
  const next = !(app.openInNewWindow === true)
  closeContextMenu()
  emit('toggleOpenInNewWindow', app, next)
}

function menuCheckUpdate(app: InstalledAppRecord) {
  closeContextMenu()
  emit('checkUpdate', app)
}

function menuToggleAutoUpdate(app: InstalledAppRecord) {
  const next = !(props.autoUpdateApps?.[app.id] === true)
  closeContextMenu()
  emit('toggleAutoUpdate', app, next)
}

function menuInstallDesktop(app: InstalledAppRecord) {
  closeContextMenu()
  emit('installDesktop', app)
}

function menuEdit(app: InstalledAppRecord) {
  closeContextMenu()
  emit('edit', app)
}

function menuUninstall(app: InstalledAppRecord) {
  closeContextMenu()
  emit('uninstall', app)
}

let ignoreBackdropClickUntil = 0
let ignoreTouchContextMenuUntil = 0
let longPressCleanup: (() => void) | null = null
let longPressGuardTimer: ReturnType<typeof setTimeout> | null = null

const LONG_PRESS_DELAY_MS = 420

function clearLongPressReleaseGuard() {
  longPressCleanup?.()
  longPressCleanup = null
  if (longPressGuardTimer !== null) {
    clearTimeout(longPressGuardTimer)
    longPressGuardTimer = null
  }
}

function armLongPressReleaseGuard() {
  clearLongPressReleaseGuard()
  const onRelease = () => {
    ignoreBackdropClickUntil = Date.now() + 400
    suppressClickUntil = Date.now() + 400
    clearLongPressReleaseGuard()
  }
  window.addEventListener('pointerup', onRelease, true)
  window.addEventListener('pointercancel', onRelease, true)
  window.addEventListener('touchend', onRelease, true)
  window.addEventListener('touchcancel', onRelease, true)
  longPressCleanup = () => {
    window.removeEventListener('pointerup', onRelease, true)
    window.removeEventListener('pointercancel', onRelease, true)
    window.removeEventListener('touchend', onRelease, true)
    window.removeEventListener('touchcancel', onRelease, true)
  }
  longPressGuardTimer = setTimeout(() => {
    longPressCleanup?.()
    longPressCleanup = null
    longPressGuardTimer = null
  }, 5000)
}

function handleMenuBackdropClick() {
  if (Date.now() < ignoreBackdropClickUntil) return
  closeContextMenu()
}

const dragOptions = computed(() => ({
  animation: 180,
  easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
  forceFallback: true,
  fallbackOnBody: true,
  fallbackTolerance: 6,
  ghostClass: 'tile-ghost',
  chosenClass: 'tile-chosen',
  dragClass: 'tile-drag',
  delay: LONG_PRESS_DELAY_MS,
  delayOnTouchOnly: true,
  supportPointer: false,
  touchStartThreshold: 8,
  filter: '.tile-menu-btn',
  preventOnFilter: false,
  disabled: !canDragNow(),
}))

function isTouchOriginalEvent(originalEvent?: Event): boolean {
  if (!originalEvent) return false
  const pointerType = (originalEvent as PointerEvent).pointerType
  if (pointerType) return pointerType === 'touch'
  return 'touches' in originalEvent
}

function handleDragChoose(event: { item?: HTMLElement; originalEvent?: Event }) {
  if (!event.item) return
  if (!isTouchOriginalEvent(event.originalEvent)) return
  const app = props.apps.find((item) => item.id === event.item?.dataset.appId)
  if (!app) return
  suppressClickUntil = Number.MAX_SAFE_INTEGER
  ignoreTouchContextMenuUntil = Date.now() + 900
  openContextMenuForTile(app, event.item)
  armLongPressReleaseGuard()
}

function handleDragStart(event: { item?: HTMLElement }) {
  closeContextMenu()
  draggingId.value = event.item?.dataset.appId ?? null
  suppressClickUntil = Number.MAX_SAFE_INTEGER
}

function handleDragEnd() {
  draggingId.value = null
  suppressClickUntil = Date.now() + 300
}

function handleDocumentKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  if (contextMenu.value) {
    closeContextMenu()
  }
}

function handleViewportChange() {
  closeContextMenu()
}

onMounted(() => {
  document.addEventListener('keydown', handleDocumentKeydown)
  window.addEventListener('resize', handleViewportChange)
  window.addEventListener('scroll', handleViewportChange, true)
})

onBeforeUnmount(() => {
  clearLongPressReleaseGuard()
  document.removeEventListener('keydown', handleDocumentKeydown)
  window.removeEventListener('resize', handleViewportChange)
  window.removeEventListener('scroll', handleViewportChange, true)
})
</script>

<template>
  <section class="launcher-section">
    <div class="launcher-controls">
      <input
        v-if="apps.length >= 2"
        id="input-search-installed"
        v-model="query"
        type="search"
        class="input search-input"
        placeholder="搜索应用..."
      />
      <button
        id="btn-open-discover"
        type="button"
        class="btn btn-primary add-app-btn"
        @click="emit('openDiscover')"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          width="15"
          height="15"
          fill="none"
          stroke="currentColor"
          stroke-width="2.2"
          stroke-linecap="round"
        >
          <path d="M12 5v14M5 12h14" />
        </svg>
        添加应用
      </button>
    </div>

    <div v-if="apps.length === 0" class="surface-card empty-state">
      <div class="empty-icon" aria-hidden="true">
        <img :src="emptyLogoSrc" alt="" width="44" height="44" />
      </div>
      <h2 class="empty-title">还没有安装任何应用</h2>
      <button id="btn-empty-open-discover" type="button" class="btn btn-primary" @click="emit('openDiscover')">
        添加应用
      </button>
    </div>

    <div v-else-if="displayApps.length === 0" class="surface-card empty-state">
      <p class="empty-desc">没有找到匹配「{{ query }}」的已安装应用。</p>
      <button type="button" class="btn" @click="query = ''">清除筛选</button>
    </div>

    <template v-else>
      <draggable
        v-model="displayApps"
        item-key="id"
        tag="div"
        class="launcher-grid"
        :class="{ 'is-dragging': draggingId }"
        v-bind="dragOptions"
        @choose="handleDragChoose"
        @start="handleDragStart"
        @end="handleDragEnd"
      >
        <template #item="{ element: app }">
          <div
            class="launcher-tile"
            draggable="false"
            :class="{
              'update-available': Boolean(updateVersions?.[app.id]),
              'menu-open': contextMenu?.appId === app.id,
            }"
            :data-app-id="app.id"
            :data-launcher-app-id="app.id"
            role="button"
            tabindex="0"
            :aria-label="`打开 ${app.manifest.name}`"
            @click="activateTile(app)"
            @keydown.enter.prevent="activateTile(app)"
            @keydown.space.prevent="activateTile(app)"
            @contextmenu.prevent.stop="handleTileContextMenu(app, $event)"
            @dragstart.prevent
          >
            <div class="tile-icon-wrap">
              <AppIcon
                :src="getAppIconSrc(app)"
                :name="app.manifest.name"
                :theme-color="app.manifest.themeColor"
                :size="64"
              />
              <span
                v-if="isIframeApp(app)"
                class="tile-web-badge"
                title="第三方 URL 应用"
                aria-hidden="true"
              >
                <svg
                  viewBox="0 0 24 24"
                  width="11"
                  height="11"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <circle cx="12" cy="12" r="9" />
                  <path d="M3 12h18" />
                  <ellipse cx="12" cy="12" rx="4" ry="9" />
                </svg>
              </span>
              <span
                v-if="shouldOpenIframeAppInNewWindow(app)"
                class="tile-new-window-badge"
                title="默认在新窗口打开"
                aria-hidden="true"
              >
                <svg
                  viewBox="0 0 24 24"
                  width="11"
                  height="11"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <path d="M14 4h6v6" />
                  <path d="M20 4l-9 9" />
                  <path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />
                </svg>
              </span>
              <span
                v-if="checkingAppId === app.id || autoUpdatingIds?.includes(app.id)"
                class="tile-spinner"
                :title="autoUpdatingIds?.includes(app.id) ? '自动更新中...' : '检查更新中...'"
                aria-hidden="true"
              />
              <span
                v-else-if="updateVersions?.[app.id]"
                class="tile-badge"
                :title="forcedUpdateIds?.includes(app.id) ? `必须更新到 v${updateVersions[app.id]}` : `可更新到 v${updateVersions[app.id]}`"
              >
                {{ forcedUpdateIds?.includes(app.id) ? '必' : '新' }}
              </span>
            </div>
            <span class="tile-name" :title="app.manifest.name">{{ app.manifest.name }}</span>
            <button
              type="button"
              class="tile-menu-btn"
              :aria-label="`${app.manifest.name} 操作菜单`"
              title="应用操作"
              @pointerdown.stop
              @click.stop="openContextMenuFromElement(app, $event)"
            >
              ⋯
            </button>
          </div>
        </template>
      </draggable>
      <p v-if="apps.length > 1 && query.trim()" class="launcher-hint">
        清除搜索后可拖拽调整图标顺序
      </p>
    </template>

    <Teleport to="body">
      <div
        v-if="contextMenu && menuApp"
        class="launcher-menu-backdrop"
        @click="handleMenuBackdropClick"
        @contextmenu.prevent="handleMenuBackdropClick"
      />
      <div
        v-if="contextMenu && menuApp"
        class="launcher-menu"
        role="menu"
        :aria-label="`${menuApp.manifest.name} 操作`"
        :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
      >
        <div class="menu-app-head">
          <strong>{{ menuApp.manifest.name }}</strong>
          <span>{{ menuIsIframe ? '在线应用' : `v${menuApp.manifest.version}` }}</span>
        </div>
        <button type="button" class="launcher-menu-item" role="menuitem" @click="menuOpen(menuApp)">
          打开应用
        </button>
        <button
          v-if="!menuIsIframe"
          type="button"
          class="launcher-menu-item"
          role="menuitem"
          :disabled="menuUpdateDisabled"
          :title="menuIsLocalZip ? '本地 ZIP 导入，请重新导入新版 ZIP 更新' : undefined"
          @click="menuCheckUpdate(menuApp)"
        >
          {{
            menuAutoUpdating
              ? '自动更新中...'
              : menuChecking
                ? '检查中...'
                : menuUpdateVersion
                  ? `${menuForceUpdate ? '必须更新到' : '更新到'} v${menuUpdateVersion}`
                  : '检查更新'
          }}
        </button>
        <button
          v-if="menuIsIframe && menuOpenInNewWindow"
          type="button"
          class="launcher-menu-item"
          role="menuitem"
          @click="menuOpenInFrame(menuApp)"
        >
          在容器内打开
        </button>
        <a
          v-if="menuIsIframe && menuIframeUrl && !menuOpenInNewWindow"
          class="launcher-menu-item"
          role="menuitem"
          :href="menuIframeUrl"
          target="_blank"
          rel="noopener noreferrer"
          title="部分网站禁止 iframe 嵌入，如容器内显示空白可在此新窗口打开"
          @click="closeContextMenu"
        >
          新窗口打开
        </a>
        <button
          v-else-if="!menuIsIframe"
          type="button"
          class="launcher-menu-item"
          role="menuitem"
          @click="menuInstallDesktop(menuApp)"
        >
          安装到桌面
        </button>
        <button
          v-if="menuIsIframe"
          type="button"
          class="launcher-menu-item"
          role="menuitemcheckbox"
          :aria-checked="menuOpenInNewWindow"
          @click="menuToggleOpenInNewWindow(menuApp)"
        >
          <span class="menu-check-box" :class="{ checked: menuOpenInNewWindow }" aria-hidden="true">
            <svg
              v-if="menuOpenInNewWindow"
              viewBox="0 0 24 24"
              width="11"
              height="11"
              fill="none"
              stroke="currentColor"
              stroke-width="3"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M4 12l5 5L20 6" />
            </svg>
          </span>
          默认以新窗口打开
        </button>
        <button
          v-if="!menuIsIframe"
          type="button"
          class="launcher-menu-item"
          role="menuitemcheckbox"
          :aria-checked="menuAutoUpdate"
          :disabled="menuAutoUpdateDisabled"
          :title="menuIsLocalZip ? '本地 ZIP 导入的应用无法自动检查更新' : undefined"
          @click="menuToggleAutoUpdate(menuApp)"
        >
          <span class="menu-check-box" :class="{ checked: menuAutoUpdate }" aria-hidden="true">
            <svg
              v-if="menuAutoUpdate"
              viewBox="0 0 24 24"
              width="11"
              height="11"
              fill="none"
              stroke="currentColor"
              stroke-width="3"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M4 12l5 5L20 6" />
            </svg>
          </span>
          自动更新
        </button>
        <button
          v-if="menuIsIframe"
          type="button"
          class="launcher-menu-item"
          role="menuitem"
          @click="menuEdit(menuApp)"
        >
          编辑应用
        </button>
        <div class="menu-divider" />
        <button
          type="button"
          class="launcher-menu-item danger"
          role="menuitem"
          @click="menuUninstall(menuApp)"
        >
          卸载应用
        </button>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.launcher-section {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.launcher-controls {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  flex-wrap: wrap;
  min-height: 36px;
  max-width: 100%;
}

.search-input {
  width: 200px;
  min-width: 0;
  height: 36px;
}

.add-app-btn {
  height: 36px;
}

.launcher-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  gap: 20px 8px;
  padding: 0;
}

.launcher-tile {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 10px 4px 8px;
  border-radius: 14px;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  -webkit-user-drag: none;
  -webkit-touch-callout: none;
  touch-action: pan-y;
  outline: none;
  transition: background-color 140ms ease, opacity 140ms ease;
}

.launcher-tile:hover {
  background: var(--bg-subtle);
}

.launcher-tile:focus-visible {
  box-shadow: 0 0 0 2px var(--accent);
}

.launcher-tile:active {
  background: var(--bg-subtle);
}

.launcher-tile.menu-open {
  background: var(--bg-subtle);
}

.launcher-grid.is-dragging .launcher-tile {
  cursor: grabbing;
}

.launcher-tile img {
  -webkit-user-drag: none;
  pointer-events: none;
}

.launcher-tile.tile-ghost {
  background: var(--accent-soft);
  opacity: 0.35;
  outline: 1.5px dashed color-mix(in srgb, var(--accent) 50%, transparent);
  outline-offset: -1px;
}

.launcher-tile.tile-chosen {
  cursor: grabbing;
}

.launcher-tile.tile-drag {
  cursor: grabbing !important;
  border-radius: 14px;
  background: var(--bg-surface);
  box-shadow: 0 18px 42px rgba(0, 0, 0, 0.22), 0 0 0 1px var(--border);
  transition: none;
  pointer-events: none;
}

.tile-icon-wrap {
  position: relative;
  display: inline-flex;
}

.tile-icon-wrap :deep(.app-icon) {
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.12), inset 0 0 0 1px rgba(0, 0, 0, 0.06);
}

.tile-name {
  width: 100%;
  max-width: 100%;
  font-size: 12px;
  font-weight: 550;
  line-height: 1.35;
  text-align: center;
  color: var(--text-primary);
  overflow: hidden;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

.tile-web-badge {
  position: absolute;
  right: -5px;
  bottom: -5px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--bg-surface);
  color: var(--accent);
  border: 1px solid var(--border);
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.14);
  pointer-events: none;
}

.tile-new-window-badge {
  position: absolute;
  left: -5px;
  bottom: -5px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--accent);
  color: #ffffff;
  border: 1px solid var(--bg-surface);
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.14);
  pointer-events: none;
}

.tile-badge {
  position: absolute;
  top: -6px;
  right: -8px;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--accent);
  color: #ffffff;
  font-size: 10px;
  font-weight: 700;
  line-height: 18px;
  text-align: center;
  box-shadow: 0 0 0 2px var(--bg-surface);
}

.tile-spinner {
  position: absolute;
  top: -4px;
  right: -4px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 2px solid var(--bg-surface);
  border-top-color: var(--accent);
  border-right-color: var(--accent);
  background: var(--bg-surface);
  animation: launcher-spin 0.8s linear infinite;
}

@keyframes launcher-spin {
  to {
    transform: rotate(360deg);
  }
}

.tile-menu-btn {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 22px;
  height: 22px;
  padding: 0;
  border-radius: 50%;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1;
  display: grid;
  place-items: center;
  opacity: 0;
  pointer-events: none;
  transition: opacity 140ms ease, background-color 140ms ease, color 140ms ease;
}

.launcher-tile:hover .tile-menu-btn,
.launcher-tile:focus-within .tile-menu-btn {
  opacity: 1;
  pointer-events: auto;
}

@media (hover: none), (pointer: coarse) {
  .tile-menu-btn {
    display: none;
  }
}

.tile-menu-btn:hover {
  background: var(--bg-subtle);
  color: var(--text-primary);
}

.launcher-hint {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.empty-state {
  padding: 44px 24px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}

.empty-icon {
  width: 60px;
  height: 60px;
  border-radius: 16px;
  background: var(--bg-subtle);
  display: flex;
  align-items: center;
  justify-content: center;
}

.empty-title {
  margin: 4px 0 0;
  font-size: 18px;
  font-weight: 650;
}

.empty-desc {
  margin: 0;
  max-width: 460px;
  font-size: 14px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.launcher-menu-backdrop {
  position: fixed;
  inset: 0;
  z-index: 65;
  background: color-mix(in srgb, var(--bg-canvas) 24%, transparent);
  backdrop-filter: blur(6px) saturate(115%);
  -webkit-backdrop-filter: blur(6px) saturate(115%);
  animation: launcher-backdrop-in 180ms ease;
}

.launcher-menu {
  position: fixed;
  z-index: 66;
  width: 200px;
  padding: 6px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.24), var(--shadow-lg);
  display: flex;
  flex-direction: column;
  gap: 2px;
  transform-origin: center;
  animation: launcher-menu-in 200ms cubic-bezier(0.22, 1, 0.36, 1);
}

@keyframes launcher-backdrop-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

@keyframes launcher-menu-in {
  from {
    opacity: 0;
    transform: translateY(6px) scale(0.96);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .launcher-menu-backdrop,
  .launcher-menu {
    animation: none;
  }
}

.menu-app-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px 9px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 4px;
}

.menu-app-head strong {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.menu-app-head span {
  font-size: 11px;
  color: var(--text-muted);
}

.launcher-menu-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 7px;
  border: none;
  background: transparent;
  color: var(--text-primary);
  text-align: left;
  padding: 8px 10px;
  border-radius: 7px;
  font-size: 13px;
  font-weight: 500;
  text-decoration: none;
  transition: background-color 120ms ease, color 120ms ease;
}

.launcher-menu-item:hover:not(:disabled) {
  background: var(--bg-subtle);
}

.launcher-menu-item:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.launcher-menu-item.danger {
  color: var(--danger);
}

.launcher-menu-item.danger:hover:not(:disabled) {
  background: var(--danger-soft);
}

.menu-check-box {
  width: 14px;
  height: 14px;
  border-radius: 4px;
  border: 1px solid var(--border-strong);
  background: var(--bg-surface);
  display: inline-grid;
  place-items: center;
  flex-shrink: 0;
  color: #ffffff;
}

.menu-check-box.checked {
  background: var(--accent);
  border-color: var(--accent);
}

.menu-divider {
  height: 1px;
  margin: 4px 2px;
  background: var(--border);
}

@media (max-width: 640px) {
  .launcher-controls {
    width: 100%;
  }

  .search-input {
    flex: 1 1 140px;
    width: auto;
  }

  .launcher-grid {
    grid-template-columns: repeat(auto-fill, minmax(80px, 1fr));
    gap: 16px 6px;
    padding: 0;
  }
}
</style>
