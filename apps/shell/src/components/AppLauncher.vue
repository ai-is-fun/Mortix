<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { InstalledAppRecord } from '@mortix/sdk'
import { withBase } from '../core/base-url.js'
import { getIframeAppUrl, isIframeApp } from '../core/app-mode.js'
import { getAppIconSrc } from '../core/iframe-apps.js'
import AppIcon from './AppIcon.vue'

const emptyLogoSrc = withBase('favicon.svg')

const props = defineProps<{
  apps: InstalledAppRecord[]
  editing?: boolean
  checkingAppId: string | null
  updateVersions?: Record<string, string>
  autoUpdateApps?: Record<string, boolean>
  autoUpdatingIds?: string[]
}>()

const emit = defineEmits<{
  (e: 'open', app: InstalledAppRecord): void
  (e: 'installDesktop', app: InstalledAppRecord): void
  (e: 'checkUpdate', app: InstalledAppRecord): void
  (e: 'toggleAutoUpdate', app: InstalledAppRecord, enabled: boolean): void
  (e: 'uninstall', app: InstalledAppRecord): void
  (e: 'reorder', orderIds: string[]): void
  (e: 'openDiscover'): void
  (e: 'doneEdit'): void
}>()

const query = ref('')
const draggingId = ref<string | null>(null)
const dragOrderIds = ref<string[] | null>(null)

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

const displayApps = computed(() => {
  if (!dragOrderIds.value) return filteredApps.value
  const byId = new Map(filteredApps.value.map((app) => [app.id, app]))
  const ordered: InstalledAppRecord[] = []
  for (const id of dragOrderIds.value) {
    const app = byId.get(id)
    if (!app) continue
    ordered.push(app)
    byId.delete(id)
  }
  for (const app of filteredApps.value) {
    if (!byId.has(app.id)) continue
    ordered.push(app)
    byId.delete(app.id)
  }
  return ordered
})

const menuApp = computed<InstalledAppRecord | null>(() => {
  const state = contextMenu.value
  if (!state) return null
  return props.apps.find((app) => app.id === state.appId) ?? null
})

const menuIsIframe = computed(() => (menuApp.value ? isIframeApp(menuApp.value) : false))
const menuIframeUrl = computed(() => (menuApp.value ? getIframeAppUrl(menuApp.value) : ''))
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
const menuUpdateDisabled = computed(
  () => menuIsLocalZip.value || menuChecking.value || menuAutoUpdating.value,
)
const menuAutoUpdateDisabled = computed(
  () => menuIsLocalZip.value || menuAutoUpdating.value,
)

function canDragNow(): boolean {
  return (props.editing || !query.value.trim()) && props.apps.length > 1 && !contextMenu.value
}

let suppressClickUntil = 0

function activateTile(app: InstalledAppRecord) {
  if (props.editing) return
  if (Date.now() < suppressClickUntil) return
  emit('open', app)
}

function handleTileContextMenu(app: InstalledAppRecord, event: MouseEvent) {
  if (props.editing) return
  openContextMenu(app, event.clientX, event.clientY)
}

function openContextMenu(app: InstalledAppRecord, x: number, y: number) {
  if (typeof window === 'undefined') return
  const margin = 8
  const menuWidth = 200
  const menuHeight = isIframeApp(app) ? 220 : 290
  const left = Math.min(Math.max(margin, x), Math.max(margin, window.innerWidth - menuWidth - margin))
  const top = Math.min(Math.max(margin, y), Math.max(margin, window.innerHeight - menuHeight - margin))
  contextMenu.value = { appId: app.id, x: left, y: top }
}

function openContextMenuFromElement(app: InstalledAppRecord, event: Event) {
  const current = event.currentTarget as HTMLElement | null
  const tile = current?.closest('.launcher-tile') as HTMLElement | null
  const rect = (tile ?? current)?.getBoundingClientRect()
  if (rect) {
    openContextMenu(app, rect.right - 12, rect.top + 16)
  } else {
    openContextMenu(app, window.innerWidth / 2, window.innerHeight / 2)
  }
}

function closeContextMenu() {
  contextMenu.value = null
}

function menuOpen(app: InstalledAppRecord) {
  closeContextMenu()
  emit('open', app)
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

function menuUninstall(app: InstalledAppRecord) {
  closeContextMenu()
  emit('uninstall', app)
}

interface PointerSession {
  appId: string
  pointerId: number
  startX: number
  startY: number
  lastX: number
  lastY: number
  isTouch: boolean
  dragging: boolean
  longPressArmed: boolean
  longPressTimer: ReturnType<typeof setTimeout> | null
  targetEl: HTMLElement | null
}

let pointerSession: PointerSession | null = null
let dragStartOrder: string[] | null = null
const DRAG_THRESHOLD_PX = 6
const LONG_PRESS_MS = 480

watch(
  () => props.editing,
  (editing) => {
    if (editing) {
      query.value = ''
    }
    closeContextMenu()
    cancelPointerSession()
    draggingId.value = null
    dragOrderIds.value = null
    dragStartOrder = null
  },
)

function detachPointerListeners() {
  if (typeof window === 'undefined') return
  window.removeEventListener('pointermove', handleGlobalPointerMove)
  window.removeEventListener('pointerup', handleGlobalPointerUp)
  window.removeEventListener('pointercancel', handleGlobalPointerCancel)
}

function cancelPointerSession() {
  if (pointerSession?.longPressTimer) {
    clearTimeout(pointerSession.longPressTimer)
  }
  pointerSession = null
  detachPointerListeners()
}

function beginDrag(session: PointerSession) {
  if (!canDragNow()) return
  session.dragging = true
  draggingId.value = session.appId
  dragStartOrder = props.apps.map((app) => app.id)
  dragOrderIds.value = [...dragStartOrder]
  startLongPressDragCapture(session)
}

function startLongPressDragCapture(session: PointerSession) {
  if (!session.targetEl) return
  try {
    session.targetEl.setPointerCapture(session.pointerId)
  } catch {
    // 某些浏览器不支持指针捕获时仍可用全局事件完成拖拽
  }
}

function handleTilePointerDown(app: InstalledAppRecord, event: PointerEvent) {
  if (event.pointerType === 'mouse' && event.button !== 0) return
  if (contextMenu.value) closeContextMenu()
  cancelPointerSession()
  suppressClickUntil = 0

  const isTouch = event.pointerType === 'touch'
  const session: PointerSession = {
    appId: app.id,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    lastX: event.clientX,
    lastY: event.clientY,
    isTouch,
    dragging: false,
    longPressArmed: false,
    longPressTimer: null,
    targetEl: (event.currentTarget as HTMLElement | null) ?? null,
  }
  if (isTouch) {
    if (props.editing) {
      session.longPressArmed = true
      startLongPressDragCapture(session)
    } else {
      session.longPressTimer = setTimeout(() => {
        session.longPressTimer = null
        if (pointerSession !== session) return
        session.longPressArmed = true
        startLongPressDragCapture(session)
      }, LONG_PRESS_MS)
    }
  } else {
    startLongPressDragCapture(session)
  }
  pointerSession = session
  window.addEventListener('pointermove', handleGlobalPointerMove)
  window.addEventListener('pointerup', handleGlobalPointerUp)
  window.addEventListener('pointercancel', handleGlobalPointerCancel)
}

function updateDragTarget(clientX: number, clientY: number) {
  const currentId = draggingId.value
  const order = dragOrderIds.value
  if (!currentId || !order) return
  const el = document.elementFromPoint(clientX, clientY)
  const tile = el?.closest('[data-launcher-app-id]') as HTMLElement | null
  const targetId = tile?.dataset.launcherAppId
  if (!targetId || targetId === currentId) return
  const from = order.indexOf(currentId)
  const to = order.indexOf(targetId)
  if (from < 0 || to < 0 || from === to) return
  const next = [...order]
  next.splice(from, 1)
  next.splice(to, 0, currentId)
  dragOrderIds.value = next
}

function handleGlobalPointerMove(event: PointerEvent) {
  const session = pointerSession
  if (!session || event.pointerId !== session.pointerId) return
  session.lastX = event.clientX
  session.lastY = event.clientY
  if (!session.dragging) {
    const distance = Math.hypot(event.clientX - session.startX, event.clientY - session.startY)
    if (distance <= DRAG_THRESHOLD_PX) return
    if (session.isTouch) {
      if (!session.longPressArmed) {
        cancelPointerSession()
        return
      }
      beginDrag(session)
    } else {
      if (!canDragNow()) return
      beginDrag(session)
    }
    if (!session.dragging) return
  }
  event.preventDefault()
  updateDragTarget(event.clientX, event.clientY)
}

function handleGlobalPointerUp(event: PointerEvent) {
  const session = pointerSession
  if (!session || event.pointerId !== session.pointerId) return
  const wasDragging = session.dragging
  const wasLongPress = session.longPressArmed
  const nextOrder = dragOrderIds.value ? [...dragOrderIds.value] : null
  const orderChanged = Boolean(
    wasDragging &&
      nextOrder &&
      dragStartOrder &&
      nextOrder.join('\u0000') !== dragStartOrder.join('\u0000'),
  )
  const appId = session.appId
  cancelPointerSession()
  draggingId.value = null
  dragOrderIds.value = null
  dragStartOrder = null

  if (wasDragging) {
    suppressClickUntil = Date.now() + 400
    if (orderChanged && nextOrder) {
      emit('reorder', nextOrder)
    }
    return
  }
  if (session.isTouch && wasLongPress && !props.editing) {
    suppressClickUntil = Date.now() + 500
    const app = props.apps.find((item) => item.id === appId)
    if (app) openContextMenu(app, event.clientX, event.clientY)
  }
}

function handleGlobalPointerCancel() {
  cancelPointerSession()
  draggingId.value = null
  dragOrderIds.value = null
  dragStartOrder = null
}

function handleDocumentKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  if (contextMenu.value) {
    closeContextMenu()
    return
  }
  if (props.editing) {
    emit('doneEdit')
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
  cancelPointerSession()
  document.removeEventListener('keydown', handleDocumentKeydown)
  window.removeEventListener('resize', handleViewportChange)
  window.removeEventListener('scroll', handleViewportChange, true)
})
</script>

<template>
  <section class="launcher-section">
    <div class="launcher-controls">
      <template v-if="editing">
        <span class="launcher-edit-hint">拖动图标调整顺序</span>
        <button
          id="btn-done-edit-launcher"
          type="button"
          class="btn btn-sm btn-primary"
          @click="emit('doneEdit')"
        >
          完成
        </button>
      </template>
      <template v-else>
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
      </template>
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
      <div
        class="launcher-grid"
        :class="{ 'is-dragging': draggingId, 'is-editing': editing }"
      >
        <div
          v-for="app in displayApps"
          :key="app.id"
          class="launcher-tile"
          draggable="false"
          :class="{
            dragging: draggingId === app.id,
            'is-editing': editing,
            'update-available': Boolean(updateVersions?.[app.id]),
            'menu-open': contextMenu?.appId === app.id,
          }"
          :data-app-id="app.id"
          :data-launcher-app-id="app.id"
          role="button"
          tabindex="0"
          :aria-label="editing ? `${app.manifest.name}，拖动可调整顺序` : `打开 ${app.manifest.name}`"
          @click="activateTile(app)"
          @keydown.enter.prevent="activateTile(app)"
          @keydown.space.prevent="activateTile(app)"
          @contextmenu.prevent.stop="handleTileContextMenu(app, $event)"
          @dragstart.prevent
          @pointerdown="handleTilePointerDown(app, $event)"
        >
          <div class="tile-icon-wrap">
            <AppIcon
              :src="getAppIconSrc(app)"
              :name="app.manifest.name"
              :theme-color="app.manifest.themeColor"
              :size="64"
            />
            <span
              v-if="checkingAppId === app.id || autoUpdatingIds?.includes(app.id)"
              class="tile-spinner"
              :title="autoUpdatingIds?.includes(app.id) ? '自动更新中...' : '检查更新中...'"
              aria-hidden="true"
            />
            <span
              v-else-if="updateVersions?.[app.id]"
              class="tile-badge"
              :title="`可更新到 v${updateVersions[app.id]}`"
            >
              新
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
      </div>
      <p v-if="apps.length > 1 && query.trim() && !editing" class="launcher-hint">
        清除搜索后可拖拽调整图标顺序
      </p>
    </template>

    <Teleport to="body">
      <div
        v-if="contextMenu && menuApp"
        class="launcher-menu-backdrop"
        @click="closeContextMenu"
        @contextmenu.prevent="closeContextMenu"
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
                  ? `更新到 v${menuUpdateVersion}`
                  : '检查更新'
          }}
        </button>
        <a
          v-if="menuIsIframe && menuIframeUrl"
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

.launcher-edit-hint {
  margin-right: auto;
  font-size: 13px;
  color: var(--text-secondary);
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
  padding: 26px 16px 30px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--border);
  background:
    radial-gradient(circle at 16% 0%, color-mix(in srgb, var(--accent) 10%, transparent), transparent 42%),
    var(--bg-surface);
  box-shadow: var(--shadow-sm);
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
  transition: background-color 140ms ease, transform 140ms ease, opacity 140ms ease;
}

.launcher-tile:hover {
  background: var(--bg-subtle);
}

.launcher-tile:focus-visible {
  box-shadow: 0 0 0 2px var(--accent);
}

.launcher-tile:active {
  transform: scale(0.97);
}

.launcher-tile.menu-open {
  background: var(--bg-subtle);
}

.launcher-tile.dragging {
  opacity: 0.55;
  transform: scale(0.94);
  background: var(--accent-soft);
}

.launcher-grid.is-dragging .launcher-tile {
  cursor: grabbing;
}

.launcher-tile img {
  -webkit-user-drag: none;
  pointer-events: none;
}

.launcher-grid.is-editing .launcher-tile {
  cursor: grab;
  touch-action: none;
  animation: launcher-jiggle 0.28s ease-in-out infinite alternate;
}

.launcher-grid.is-editing .launcher-tile:nth-child(even) {
  animation-direction: alternate-reverse;
}

.launcher-grid.is-editing .launcher-tile.dragging {
  animation: none;
  cursor: grabbing;
}

.launcher-grid.is-editing .tile-menu-btn {
  display: none;
}

@keyframes launcher-jiggle {
  from {
    transform: rotate(-1.2deg);
  }
  to {
    transform: rotate(1.2deg);
  }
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
  background: transparent;
}

.launcher-menu {
  position: fixed;
  z-index: 66;
  width: 200px;
  padding: 6px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-surface);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
  gap: 2px;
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

@media (hover: none) {
  .tile-menu-btn {
    display: none;
  }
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
    padding: 20px 10px 24px;
  }
}
</style>
