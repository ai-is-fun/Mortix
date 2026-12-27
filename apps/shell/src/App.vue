<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type {
  InstalledAppRecord,
  MortixAccount,
  MortixAppManifest,
  MortixHostMenuAnchor,
  MortixHostMenuView,
  ThemeMode,
} from '@mortix/sdk'
import {
  authInitialized,
  currentUser,
  logoutAccount,
  refreshAuth,
  refreshAuthConfig,
} from './core/api.js'
import { route, navigateTo } from './core/router.js'
import {
  getIframeAppUrl,
  isIframeApp,
  shouldOpenIframeAppInNewWindow,
} from './core/app-mode.js'
import { setIframeAppOpenInNewWindow } from './core/iframe-apps.js'
import { checkAppHostCompatibility } from './core/app-compat.js'
import {
  getAppHomeUrl,
  isAppHomeLocation,
  navigateSameOriginFrameToHome,
  readSameOriginFrameLocation,
} from './core/app-back.js'
import {
  getAutoUpdateApps,
  listInstalledApps,
  listRegistries,
  pruneLegacyRegistries,
  setAutoUpdateApp,
  type RegistryRecord,
} from './core/db.js'
import { createHostBridge } from './core/host-bridge.js'
import {
  checkAppUpdate,
  installOrUpdateApp,
  uninstallApp,
  type AppUpdateCheckResult,
  type InstallProgress,
} from './core/installer.js'
import {
  initPwa,
  isShellUpdatePending,
  runtimeCapabilities,
  waitForServiceWorkerReady,
  waitForShellUpdateCheck,
} from './core/pwa.js'
import { flushAllAppOutbox } from './core/sync.js'
import { initTheme, resolvedTheme, setThemeMode, themeMode } from './core/theme.js'
import { pushToast } from './core/toasts.js'
import type { PreparedZipPackage } from './core/zip.js'
import {
  applyLauncherOrder,
  persistLauncherOrder,
  readLocalLauncherOrder,
  syncLauncherOrderOnAuth,
} from './core/launcher-order.js'
import AdminModal from './components/AdminModal.vue'
import AppLauncher from './components/AppLauncher.vue'
import AppViewport from './components/AppViewport.vue'
import AuthModal from './components/AuthModal.vue'
import EditWebAppModal from './components/EditWebAppModal.vue'
import InstallGuideModal from './components/InstallGuideModal.vue'
import LandingPage from './components/LandingPage.vue'
import ShellUpdateNotice from './components/ShellUpdateNotice.vue'
import StoreView from './components/StoreView.vue'
import ToastStack from './components/ToastStack.vue'
import TopBar from './components/TopBar.vue'
import UninstallModal from './components/UninstallModal.vue'
import UpdateConfirmModal from './components/UpdateConfirmModal.vue'

interface PendingAppUpdate {
  app: InstalledAppRecord
  manifestUrl: string
  latestManifest: MortixAppManifest
  zipPackage?: PreparedZipPackage
  forceUpdate: boolean
  hostCompatible: boolean
  hostCompatibilityMessage?: string
  requiredHostVersion?: string
}

type HostMenuStatus = 'pending' | 'supported' | 'unsupported'
const HOST_MENU_DETECTION_TIMEOUT_MS = 1200

const installedApps = ref<InstalledAppRecord[]>([])
const registries = ref<RegistryRecord[]>([])
const activeApp = ref<InstalledAppRecord | null>(null)
const openApps = ref<InstalledAppRecord[]>([])
const appIframes = new Map<string, HTMLIFrameElement>()
const iframeLoadCleanups = new Map<HTMLIFrameElement, () => void>()
const iframeNavigationStates = new Map<string, { loaded: boolean; atHome: boolean }>()
const viewportRefs = new Map<string, { reloadFrame: () => void }>()
const launcherOrder = ref<string[]>([])
let launcherOrderSeq = 0
const showDiscoverModal = ref(false)
const showAdminModal = ref(false)

const installGuideApp = ref<InstalledAppRecord | null>(null)
const editWebAppTarget = ref<InstalledAppRecord | null>(null)
const uninstallTarget = ref<InstalledAppRecord | null>(null)
const uninstalling = ref(false)
const checkingAppId = ref<string | null>(null)
const pendingUpdate = ref<PendingAppUpdate | null>(null)
const updatingApp = ref(false)
const updateProgress = ref<InstallProgress | null>(null)
const showAuthModal = ref(false)
const hostMenuStatus = ref<HostMenuStatus>('pending')
const hostMenuRequest = ref<{
  id: number
  anchor?: MortixHostMenuAnchor
  view?: MortixHostMenuView
} | null>(null)
let hostMenuRequestSeq = 0
let hostMenuDetectionTimer: ReturnType<typeof setTimeout> | null = null
const hostMenuUnsupportedKeys = new Set<string>()
const hostMenuSupportedKeys = new Set<string>()
const availableUpdates = ref<Record<string, AppUpdateCheckResult>>({})
const autoCheckingUpdates = ref(false)
const autoUpdateApps = ref<Record<string, boolean>>({})
const autoUpdatingIds = ref<string[]>([])
const autoUpdateCheckInFlight = new Set<string>()
let autoUpdateCheckSeq = 0
let lastAutoUpdateCheckAt = 0
let periodicUpdateTimer: ReturnType<typeof setInterval> | null = null
const UPDATE_POLL_INTERVAL_MS = 5 * 60_000

const shellHeaderVisible = computed(() => hostMenuStatus.value === 'unsupported')

const updateVersions = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {}
  for (const [id, result] of Object.entries(availableUpdates.value)) {
    map[id] = result.latestVersion
  }
  return map
})

const forcedUpdateIds = computed<string[]>(() =>
  Object.entries(availableUpdates.value)
    .filter(([, result]) => result.hasUpdate && result.forceUpdate)
    .map(([id]) => id),
)

const updateCount = computed(() => Object.keys(availableUpdates.value).length)

const orderedApps = computed(() => applyLauncherOrder(installedApps.value, launcherOrder.value))

const mainClass = computed(() => ({
  'shell-main-landing': route.value === 'home',
}))

function hostMenuCacheKey(app: InstalledAppRecord): string {
  return `${app.id}@${app.manifest.version}`
}

function appFrameKey(app: InstalledAppRecord): string {
  return `${app.id}:${app.manifest.version}`
}

function setViewportRef(app: InstalledAppRecord, el: unknown) {
  const key = appFrameKey(app)
  if (el && typeof (el as { reloadFrame?: unknown }).reloadFrame === 'function') {
    viewportRefs.set(key, el as { reloadFrame: () => void })
  } else {
    viewportRefs.delete(key)
  }
}

function cleanupIframeLoadListener(iframe: HTMLIFrameElement) {
  const cleanup = iframeLoadCleanups.get(iframe)
  if (!cleanup) return
  cleanup()
  iframeLoadCleanups.delete(iframe)
}

function clearHostMenuDetectionTimer() {
  if (hostMenuDetectionTimer === null) return
  clearTimeout(hostMenuDetectionTimer)
  hostMenuDetectionTimer = null
}

function resetHostMenuState() {
  clearHostMenuDetectionTimer()
  hostMenuStatus.value = 'pending'
  hostMenuRequest.value = null
}

function markHostMenuUnsupported(app: InstalledAppRecord) {
  clearHostMenuDetectionTimer()
  hostMenuStatus.value = 'unsupported'
  hostMenuUnsupportedKeys.add(hostMenuCacheKey(app))
}

function primeHostMenuStateForApp(app: InstalledAppRecord) {
  const key = hostMenuCacheKey(app)
  hostMenuStatus.value =
    isIframeApp(app) || hostMenuUnsupportedKeys.has(key)
      ? 'unsupported'
      : hostMenuSupportedKeys.has(key)
        ? 'supported'
        : 'pending'
}

function startHostMenuDetection(app: InstalledAppRecord) {
  clearHostMenuDetectionTimer()
  if (hostMenuUnsupportedKeys.has(hostMenuCacheKey(app))) {
    hostMenuStatus.value = 'unsupported'
    return
  }
  hostMenuStatus.value = 'pending'
  hostMenuDetectionTimer = setTimeout(() => {
    hostMenuDetectionTimer = null
    if (hostMenuStatus.value !== 'pending') return
    if (!activeApp.value || activeApp.value.id !== app.id) return
    markHostMenuUnsupported(app)
  }, HOST_MENU_DETECTION_TIMEOUT_MS)
}

const hostBridge = createHostBridge({
  onToast: (message, variant) => pushToast(message, variant),
  getTheme: () => resolvedTheme.value,
  onHostMenuRegister: (app) => {
    const key = hostMenuCacheKey(app)
    hostMenuUnsupportedKeys.delete(key)
    hostMenuSupportedKeys.add(key)
    if (!activeApp.value || hostMenuCacheKey(activeApp.value) !== key) return
    clearHostMenuDetectionTimer()
    hostMenuStatus.value = 'supported'
  },
  onHostMenuOpen: (anchor, view = 'menu') => {
    if (hostMenuStatus.value !== 'supported') return
    hostMenuRequestSeq += 1
    hostMenuRequest.value = { id: hostMenuRequestSeq, anchor, view }
  },
})

function ensureOpenApp(app: InstalledAppRecord) {
  const index = openApps.value.findIndex((item) => item.id === app.id)
  if (index === -1) {
    openApps.value = [...openApps.value, app]
    return
  }
  if (openApps.value[index] !== app) {
    const next = [...openApps.value]
    next[index] = app
    openApps.value = next
  }
}

function removeOpenApp(appId: string) {
  const next = openApps.value.filter((app) => app.id !== appId)
  if (next.length !== openApps.value.length) {
    openApps.value = next
  }
  for (const keys of [hostMenuUnsupportedKeys, hostMenuSupportedKeys]) {
    for (const key of [...keys]) {
      if (key.startsWith(`${appId}@`)) keys.delete(key)
    }
  }
}

function syncOpenApps(apps: InstalledAppRecord[]) {
  const byId = new Map(apps.map((app) => [app.id, app]))
  let changed = false
  const next: InstalledAppRecord[] = []
  for (const open of openApps.value) {
    const latest = byId.get(open.id)
    if (!latest) {
      changed = true
      continue
    }
    if (latest !== open) changed = true
    next.push(latest)
  }
  if (changed) openApps.value = next
}

async function reloadApps() {
  const apps = await listInstalledApps()
  installedApps.value = apps
  syncOpenApps(apps)
  if (activeApp.value) {
    const refreshed = apps.find((a) => a.id === activeApp.value?.id) ?? null
    if (!refreshed) {
      closeActiveApp()
    } else {
      activeApp.value = refreshed
      attachActiveHostBridge()
    }
  }
}

async function reloadRegistries() {
  registries.value = await listRegistries()
}

function syncUrlWithApp(appId: string | null, mode: 'push' | 'replace' | 'none' = 'replace') {
  if (typeof window === 'undefined' || mode === 'none') return
  const url = new URL(window.location.href)
  if (appId) {
    url.searchParams.set('app', appId)
  } else {
    url.searchParams.delete('app')
  }
  if (mode === 'push') {
    window.history.pushState({}, '', url.toString())
  } else {
    window.history.replaceState({}, '', url.toString())
  }
}

function attachActiveHostBridge() {
  const app = activeApp.value
  if (!app) {
    hostBridge.attach(null, null)
    return
  }
  if (isIframeApp(app)) {
    hostBridge.attach(null, null)
    return
  }
  const iframe = appIframes.get(appFrameKey(app))
  if (!iframe) {
    hostBridge.attach(null, null)
    return
  }
  hostBridge.attach(iframe, app)
  if (hostMenuStatus.value === 'pending') {
    startHostMenuDetection(app)
  }
}

function activateApp(app: InstalledAppRecord, historyMode: 'push' | 'replace' | 'none') {
  resetHostMenuState()
  ensureOpenApp(app)
  activeApp.value = app
  primeHostMenuStateForApp(app)
  syncUrlWithApp(app.id, historyMode)
  attachActiveHostBridge()
}

async function openApp(
  app: InstalledAppRecord,
  options?: { history?: 'push' | 'replace' | 'none'; forceEmbed?: boolean },
) {
  let targetApp = app
  const installedCompatibility = checkAppHostCompatibility(app.manifest)
  if (!installedCompatibility.ok) {
    pushToast(
      installedCompatibility.message || '当前 Mortix 宿主版本过低，请先升级宿主',
      'error',
      6500,
    )
    return
  }

  const forcedUpdate = availableUpdates.value[app.id]
  if (forcedUpdate?.hasUpdate && forcedUpdate.forceUpdate) {
    if (!forcedUpdate.hostCompatible) {
      pushToast(
        forcedUpdate.hostCompatibilityMessage ||
          '该应用新版本需要更新 Mortix 宿主后才能使用',
        'error',
        6500,
      )
      return
    }
    pushToast(`「${app.manifest.name}」需要更新到 v${forcedUpdate.latestVersion} 后才能打开`, 'info')
    const updated = await applyAppUpdate(app, forcedUpdate)
    if (!updated) {
      openPendingUpdate(app, forcedUpdate)
      return
    }
    targetApp = updated
  }

  if (
    isIframeApp(targetApp) &&
    !options?.forceEmbed &&
    shouldOpenIframeAppInNewWindow(targetApp) &&
    typeof window !== 'undefined'
  ) {
    const url = getIframeAppUrl(targetApp)
    if (url) {
      const opened = window.open(url, '_blank')
      if (opened) {
        opened.opener = null
        return
      }
      pushToast('新窗口打开被浏览器拦截，已改为在容器内打开', 'warning')
    }
  }
  if (!isIframeApp(targetApp)) {
    if (!runtimeCapabilities.value.ok) {
      pushToast(runtimeCapabilities.value.message, 'error', 5500)
      return
    }
    await waitForServiceWorkerReady()
    if (!runtimeCapabilities.value.ok) {
      pushToast(runtimeCapabilities.value.message, 'error', 5500)
      return
    }
  }
  const historyMode = options?.history ?? (activeApp.value ? 'replace' : 'push')
  activateApp(targetApp, historyMode)
  void maybeAutoUpdateOpenedApp(targetApp)
}

function closeActiveApp() {
  hostBridge.attach(null, null)
  resetHostMenuState()
  activeApp.value = null
  syncUrlWithApp(null)
}

function handleActiveAppSystemBack(app: InstalledAppRecord): boolean {
  if (typeof window === 'undefined') return false
  const key = appFrameKey(app)
  const iframe = appIframes.get(key)
  if (!iframe) return false
  const homeUrl = getAppHomeUrl(app, window.location.href)
  const location = readSameOriginFrameLocation(iframe, window.location.origin)
  if (location) {
    if (isAppHomeLocation(location, homeUrl)) return false
    return navigateSameOriginFrameToHome(iframe, homeUrl)
  }
  if (!isIframeApp(app)) return false
  const navState = iframeNavigationStates.get(key)
  if (!navState || navState.atHome) return false
  navState.atHome = true
  const viewport = viewportRefs.get(key)
  if (viewport) {
    viewport.reloadFrame()
  } else {
    try {
      iframe.src = homeUrl
    } catch {
      return false
    }
  }
  return true
}

function handlePopState() {
  if (typeof window === 'undefined') return
  const requestedAppId =
    route.value === 'apps' ? new URLSearchParams(window.location.search).get('app') : null
  if (!requestedAppId) {
    if (activeApp.value) {
      if (handleActiveAppSystemBack(activeApp.value)) {
        syncUrlWithApp(activeApp.value.id, 'push')
        return
      }
      hostBridge.attach(null, null)
      resetHostMenuState()
      activeApp.value = null
    }
    return
  }
  if (activeApp.value?.id === requestedAppId) return
  const found = installedApps.value.find((a) => a.id === requestedAppId)
  if (found) {
    void openApp(found, { history: 'none' })
  } else {
    syncUrlWithApp(null, 'replace')
    if (activeApp.value) {
      hostBridge.attach(null, null)
      resetHostMenuState()
      activeApp.value = null
    }
  }
}

function registerIframeNavigationTracking(key: string, iframe: HTMLIFrameElement) {
  cleanupIframeLoadListener(iframe)
  const state = { loaded: false, atHome: true }
  iframeNavigationStates.set(key, state)
  const onLoad = () => {
    if (iframeNavigationStates.get(key) !== state) return
    if (!state.loaded) {
      state.loaded = true
      state.atHome = true
      return
    }
    state.atHome = false
  }
  iframe.addEventListener('load', onLoad)
  iframeLoadCleanups.set(iframe, () => iframe.removeEventListener('load', onLoad))
}

function handleIframeReady(app: InstalledAppRecord, iframe: HTMLIFrameElement | null) {
  const key = appFrameKey(app)
  const prev = appIframes.get(key) ?? null
  if (iframe) {
    if (prev !== iframe) {
      if (prev) {
        cleanupIframeLoadListener(prev)
        hostBridge.detach(prev)
      }
      appIframes.set(key, iframe)
      registerIframeNavigationTracking(key, iframe)
    }
  } else if (prev) {
    cleanupIframeLoadListener(prev)
    hostBridge.detach(prev)
    appIframes.delete(key)
    iframeNavigationStates.delete(key)
  }
  if (!activeApp.value) return
  if (hostMenuCacheKey(activeApp.value) !== hostMenuCacheKey(app)) return
  if (!iframe) {
    hostBridge.attach(null, null)
    return
  }
  if (prev !== iframe) {
    hostMenuSupportedKeys.delete(hostMenuCacheKey(app))
    if (!isIframeApp(app) && !hostMenuUnsupportedKeys.has(hostMenuCacheKey(app))) {
      clearHostMenuDetectionTimer()
      hostMenuStatus.value = 'pending'
    }
  }
  if (isIframeApp(app)) {
    hostMenuStatus.value = 'unsupported'
    hostBridge.attach(null, null)
    return
  }
  hostBridge.attach(iframe, app)
  if (hostMenuStatus.value === 'pending') {
    startHostMenuDetection(app)
  }
}

async function handleAppInstalled(record: InstalledAppRecord) {
  await reloadApps()
  showDiscoverModal.value = false
  if (route.value !== 'apps') {
    navigateTo('apps/')
  }
  void record
}

async function reloadLauncherOrder() {
  const seq = ++launcherOrderSeq
  try {
    const result = await syncLauncherOrderOnAuth(currentUser.value)
    if (seq !== launcherOrderSeq) return
    launcherOrder.value = result.orderIds
  } catch {
    // 离线或本地存储不可用时保留当前排序
  }
}

async function handleLauncherReorder(orderIds: string[]) {
  const installedIds = new Set(installedApps.value.map((app) => app.id))
  const next = orderIds.filter((id) => installedIds.has(id))
  const missing = installedApps.value
    .map((app) => app.id)
    .filter((id) => !next.includes(id))
  const fullOrder = [...next, ...missing]
  launcherOrder.value = fullOrder
  const synced = await persistLauncherOrder(currentUser.value, fullOrder)
  if (!synced) {
    pushToast('排序已保存在本地，但同步到账号失败', 'warning')
  }
}

function openDiscoverModal() {
  showDiscoverModal.value = true
}

function handleOpenFromDiscover(app: InstalledAppRecord) {
  showDiscoverModal.value = false
  if (route.value !== 'apps') {
    navigateTo('apps/')
  }
  void openApp(app)
}

function canCheckAppUpdate(app: InstalledAppRecord): boolean {
  if (isIframeApp(app)) return false
  if (app.sourceType === 'local-zip' || app.sourceUrl.startsWith('local-zip://') || !app.sourceUrl) {
    return false
  }
  return true
}

async function checkAllInstalledUpdates(options?: { manual?: boolean }): Promise<number | null> {
  const manual = options?.manual === true
  if (!manual) {
    if (route.value !== 'apps') return null
    await waitForShellUpdateCheck()
    if (route.value !== 'apps' || isShellUpdatePending()) return null
  } else if (isShellUpdatePending()) {
    pushToast('Mortix 正在更新，请稍后再检查应用更新', 'info')
    return null
  }
  if (autoCheckingUpdates.value) return null
  const candidates = installedApps.value.filter(canCheckAppUpdate)
  lastAutoUpdateCheckAt = Date.now()
  const seq = ++autoUpdateCheckSeq
  if (candidates.length === 0) {
    availableUpdates.value = {}
    autoCheckingUpdates.value = false
    if (manual) {
      if (installedApps.value.length === 0) {
        pushToast('还没有安装任何应用', 'info')
      } else {
        pushToast('没有可检查更新的应用', 'info')
      }
    }
    return 0
  }
  autoCheckingUpdates.value = true
  try {
    const entries = await Promise.all(
      candidates.map(async (app) => {
        try {
          const result = await checkAppUpdate(app)
          return [app.id, result] as const
        } catch {
          return null
        }
      }),
    )
    if (seq !== autoUpdateCheckSeq) return null
    const next: Record<string, AppUpdateCheckResult> = {}
    const appById = new Map(candidates.map((app) => [app.id, app]))
    for (const entry of entries) {
      if (!entry) continue
      const [id, result] = entry
      if (result.hasUpdate) next[id] = result
    }
    availableUpdates.value = next
    for (const [id, result] of Object.entries(next)) {
      const app = appById.get(id)
      if (!app) continue
      if (!result.hostCompatible && result.forceUpdate) {
        openPendingUpdate(app, result)
        continue
      }
      if (!result.hostCompatible) continue
      if (result.forceUpdate || autoUpdateApps.value[id]) {
        void autoUpdateApp(app, result)
      }
    }
    const foundCount = Object.keys(next).length
    if (manual) {
      pushToast(
        foundCount > 0
          ? `发现 ${foundCount} 个应用有新版本`
          : '所有应用都是最新版本',
        foundCount > 0 ? 'info' : 'success',
      )
    }
    return foundCount
  } finally {
    if (seq === autoUpdateCheckSeq) {
      autoCheckingUpdates.value = false
    }
  }
}

async function handleManualCheckUpdates() {
  if (autoCheckingUpdates.value) return
  await checkAllInstalledUpdates({ manual: true })
}

async function performAppUpdate(
  app: InstalledAppRecord,
  manifestUrl: string,
  zipPackage?: PreparedZipPackage,
  onProgress?: (progress: InstallProgress) => void,
): Promise<InstalledAppRecord> {
  const updated = await installOrUpdateApp(manifestUrl, onProgress, {
    preloadedZip: zipPackage,
    forceZip: app.sourceType === 'zip',
  })
  if (availableUpdates.value[app.id]) {
    const next = { ...availableUpdates.value }
    delete next[app.id]
    availableUpdates.value = next
  }
  await reloadApps()
  return updated
}

async function applyAppUpdate(
  app: InstalledAppRecord,
  result: AppUpdateCheckResult,
): Promise<InstalledAppRecord | null> {
  if (!result.hostCompatible) {
    pushToast(
      result.hostCompatibilityMessage || '该应用新版本需要更新 Mortix 宿主后才能使用',
      'error',
      6500,
    )
    return null
  }
  if (autoUpdatingIds.value.includes(app.id)) return null
  autoUpdatingIds.value = [...autoUpdatingIds.value, app.id]
  try {
    const updated = await performAppUpdate(app, result.manifestUrl, result.zipPackage)
    pushToast(
      result.forceUpdate
        ? `「${updated.manifest.name}」已强制更新到 v${updated.manifest.version}`
        : `「${updated.manifest.name}」已自动更新到 v${updated.manifest.version}`,
      'success',
    )
    return updated
  } catch (err) {
    pushToast(
      `「${app.manifest.name}」${result.forceUpdate ? '强制更新' : '自动更新'}失败：${err instanceof Error ? err.message : '未知错误'}`,
      result.forceUpdate ? 'error' : 'warning',
      5500,
    )
    return null
  } finally {
    autoUpdatingIds.value = autoUpdatingIds.value.filter((id) => id !== app.id)
  }
}

async function autoUpdateApp(app: InstalledAppRecord, result: AppUpdateCheckResult): Promise<void> {
  const updated = await applyAppUpdate(app, result)
  if (!updated && result.forceUpdate) {
    openPendingUpdate(app, result)
  }
}

async function maybeAutoUpdateOpenedApp(app: InstalledAppRecord): Promise<void> {
  if (!canCheckAppUpdate(app)) return
  if (autoUpdatingIds.value.includes(app.id)) return
  await waitForShellUpdateCheck()
  if (isShellUpdatePending()) return
  const cached = availableUpdates.value[app.id]
  if (cached && cached.hasUpdate && cached.currentVersion === app.manifest.version) {
    if (autoUpdateApps.value[app.id] || cached.forceUpdate) {
      await autoUpdateApp(app, cached)
    }
    return
  }
  if (autoUpdateCheckInFlight.has(app.id)) return
  autoUpdateCheckInFlight.add(app.id)
  try {
    const result = await checkAppUpdate(app)
    if (!result.hasUpdate) {
      if (availableUpdates.value[app.id]) {
        const next = { ...availableUpdates.value }
        delete next[app.id]
        availableUpdates.value = next
      }
      return
    }
    availableUpdates.value = { ...availableUpdates.value, [app.id]: result }
    if (!result.hostCompatible) {
      pushToast(
        result.hostCompatibilityMessage || '该应用新版本需要更新 Mortix 宿主后才能使用',
        'error',
        6500,
      )
      if (result.forceUpdate) openPendingUpdate(app, result)
      return
    }
    if (autoUpdateApps.value[app.id] || result.forceUpdate) {
      if (result.forceUpdate && activeApp.value?.id === app.id) {
        closeActiveApp()
        pushToast(`「${app.manifest.name}」需要更新到 v${result.latestVersion} 后才能继续使用`, 'info')
      }
      await autoUpdateApp(app, result)
    }
  } catch {
    // 打开应用时的后台自动检查失败不打扰用户，保留手动检查入口
  } finally {
    autoUpdateCheckInFlight.delete(app.id)
  }
}

async function handleToggleOpenInNewWindow(
  app: InstalledAppRecord,
  enabled: boolean,
): Promise<void> {
  try {
    await setIframeAppOpenInNewWindow(app.id, enabled)
    await reloadApps()
    pushToast(
      enabled
        ? `已设置「${app.manifest.name}」默认以新窗口打开`
        : `已设置「${app.manifest.name}」默认在容器内打开`,
      'success',
    )
  } catch (err) {
    pushToast(err instanceof Error ? err.message : '保存打开方式失败', 'error')
  }
}

function handleOpenIframeAppInFrame(app: InstalledAppRecord) {
  void openApp(app, { forceEmbed: true })
}

async function handleWebAppUpdated(record: InstalledAppRecord) {
  editWebAppTarget.value = null
  await reloadApps()
  void record
}

async function handleToggleAutoUpdate(app: InstalledAppRecord, enabled: boolean): Promise<void> {
  if (!canCheckAppUpdate(app)) {
    pushToast('该应用不支持自动更新', 'info')
    return
  }
  try {
    autoUpdateApps.value = await setAutoUpdateApp(app.id, enabled)
    pushToast(
      enabled ? `已开启「${app.manifest.name}」自动更新` : `已关闭「${app.manifest.name}」自动更新`,
      'success',
    )
    if (enabled) {
      void maybeAutoUpdateOpenedApp(app)
    }
  } catch (err) {
    pushToast(err instanceof Error ? err.message : '保存自动更新设置失败', 'error')
  }
}

function openPendingUpdate(app: InstalledAppRecord, result: AppUpdateCheckResult) {
  pendingUpdate.value = {
    app,
    manifestUrl: result.manifestUrl,
    latestManifest: result.manifest,
    zipPackage: result.zipPackage,
    forceUpdate: result.forceUpdate,
    hostCompatible: result.hostCompatible,
    hostCompatibilityMessage: result.hostCompatibilityMessage,
    requiredHostVersion: result.requiredHostVersion,
  }
}

async function handleCheckUpdate(app: InstalledAppRecord) {
  if (checkingAppId.value || updatingApp.value) return
  const cached = availableUpdates.value[app.id]
  if (cached && cached.hasUpdate && cached.currentVersion === app.manifest.version) {
    openPendingUpdate(app, cached)
    return
  }
  checkingAppId.value = app.id
  try {
    const result = await checkAppUpdate(app)
    if (!result.hasUpdate) {
      if (availableUpdates.value[app.id]) {
        const next = { ...availableUpdates.value }
        delete next[app.id]
        availableUpdates.value = next
      }
      pushToast(`「${app.manifest.name}」已是最新版本 (v${app.manifest.version})`, 'info')
      return
    }
    availableUpdates.value = { ...availableUpdates.value, [app.id]: result }
    openPendingUpdate(app, result)
  } catch (err) {
    pushToast(err instanceof Error ? err.message : '检查更新失败', 'error')
  } finally {
    checkingAppId.value = null
  }
}

function cancelPendingUpdate() {
  if (updatingApp.value || pendingUpdate.value?.forceUpdate) return
  pendingUpdate.value = null
  updateProgress.value = null
}

async function confirmPendingUpdate() {
  const target = pendingUpdate.value
  if (!target || updatingApp.value) return
  updatingApp.value = true
  updateProgress.value = null
  try {
    const updated = await performAppUpdate(
      target.app,
      target.manifestUrl,
      target.zipPackage,
      (progress) => {
        updateProgress.value = progress
      },
    )
    const wasForced = target.forceUpdate
    pendingUpdate.value = null
    pushToast(
      `「${updated.manifest.name}」已${wasForced ? '强制' : ''}更新到 v${updated.manifest.version}`,
      'success',
    )
  } catch (err) {
    pushToast(err instanceof Error ? err.message : '更新应用失败', 'error', 5500)
  } finally {
    updatingApp.value = false
    updateProgress.value = null
  }
}

async function confirmUninstall(clearData: boolean) {
  const target = uninstallTarget.value
  if (!target || uninstalling.value) return
  uninstalling.value = true
  try {
    if (activeApp.value?.id === target.id) {
      closeActiveApp()
    }
    removeOpenApp(target.id)
    await uninstallApp(target.id, { clearData })
    if (availableUpdates.value[target.id]) {
      const next = { ...availableUpdates.value }
      delete next[target.id]
      availableUpdates.value = next
    }
    await reloadApps()
    pushToast(
      `已卸载「${target.manifest.name}」${clearData ? '并清除本地数据' : ''}`,
      'success',
    )
    uninstallTarget.value = null
  } catch (err) {
    console.error('[Mortix] 卸载应用失败:', err)
    pushToast(err instanceof Error ? err.message : '卸载失败', 'error', 5500)
  } finally {
    uninstalling.value = false
  }
}

function handleChangeTheme(mode: ThemeMode) {
  void setThemeMode(mode)
}

async function handleAuthenticated(user: MortixAccount) {
  showAuthModal.value = false
  pushToast(`已登录：${user.displayName || user.username}`, 'success')
  await flushAllAppOutbox(installedApps.value.map((app) => app.id))
}

async function handleLogout() {
  await logoutAccount()
  showAdminModal.value = false
  pushToast('已退出登录，本地离线使用不受影响', 'info')
}

function handleHome() {
  navigateTo('')
}

function consumeDiscoverQuery() {
  if (typeof window === 'undefined' || route.value !== 'apps') return
  const url = new URL(window.location.href)
  if (url.searchParams.get('discover') !== '1') return
  url.searchParams.delete('discover')
  window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`)
  showDiscoverModal.value = true
}

function updateDocumentTitle() {
  if (typeof document === 'undefined') return
  if (showAdminModal.value) {
    document.title = '管理中心 · Mortix'
  } else if (route.value === 'apps') {
    document.title = '启动台 · Mortix'
  } else {
    document.title = 'Mortix · 轻量离线应用容器'
  }
}

watch(route, (current) => {
  updateDocumentTitle()
  if (current === 'apps') {
    consumeDiscoverQuery()
  } else {
    showDiscoverModal.value = false
  }
})

watch(showAdminModal, () => {
  updateDocumentTitle()
})

watch(currentUser, () => {
  void reloadLauncherOrder()
})

watch([route, installedApps, () => activeApp.value?.id], ([currentRoute]) => {
  if (currentRoute === 'apps' && !activeApp.value) {
    void checkAllInstalledUpdates()
  } else {
    autoUpdateCheckSeq++
    autoCheckingUpdates.value = false
  }
})

function runAutoUpdateChecks() {
  if (route.value === 'apps' && !activeApp.value) {
    if (autoCheckingUpdates.value || Date.now() - lastAutoUpdateCheckAt < 30_000) return
    void checkAllInstalledUpdates()
    return
  }
  if (activeApp.value) {
    void maybeAutoUpdateOpenedApp(activeApp.value)
  }
}

function handleResumeSync() {
  if (currentUser.value && installedApps.value.length > 0) {
    void flushAllAppOutbox(installedApps.value.map((app) => app.id))
  }
  runAutoUpdateChecks()
}

onMounted(async () => {
  updateDocumentTitle()
  void initPwa()
  void initTheme((theme) => hostBridge.notifyThemeChange(theme))
  try {
    registries.value = await pruneLegacyRegistries()
    autoUpdateApps.value = await getAutoUpdateApps()
    const [apps, order] = await Promise.all([listInstalledApps(), readLocalLauncherOrder()])
    installedApps.value = apps
    launcherOrder.value = order
  } catch (err) {
    pushToast(
      err instanceof Error ? err.message : '初始化本地存储失败',
      'warning',
    )
  }
  void refreshAuth().then((user) => {
    if (user) {
      void flushAllAppOutbox(installedApps.value.map((app) => app.id))
    }
  })
  void refreshAuthConfig()
  if (typeof window !== 'undefined') {
    window.addEventListener('online', handleResumeSync)
    window.addEventListener('focus', handleResumeSync)
    window.addEventListener('popstate', handlePopState)
    periodicUpdateTimer = setInterval(runAutoUpdateChecks, UPDATE_POLL_INTERVAL_MS)
  }

  consumeDiscoverQuery()
  const requestedAppId =
    route.value === 'apps' ? new URLSearchParams(window.location.search).get('app') : null
  if (requestedAppId) {
    const found = installedApps.value.find((a) => a.id === requestedAppId)
    if (found) {
      await openApp(found, { history: 'none' })
    } else {
      syncUrlWithApp(null)
    }
  }
})

onBeforeUnmount(() => {
  clearHostMenuDetectionTimer()
  if (periodicUpdateTimer !== null) {
    clearInterval(periodicUpdateTimer)
    periodicUpdateTimer = null
  }
  hostBridge.destroy()
  if (typeof window !== 'undefined') {
    window.removeEventListener('online', handleResumeSync)
    window.removeEventListener('focus', handleResumeSync)
    window.removeEventListener('popstate', handlePopState)
  }
})
</script>

<template>
  <AppViewport
    v-for="openedApp in openApps"
    v-show="activeApp?.id === openedApp.id"
    :key="`${openedApp.id}:${openedApp.manifest.version}`"
    :ref="(el) => setViewportRef(openedApp, el)"
    :app="openedApp"
    :all-apps="orderedApps"
    :active="activeApp?.id === openedApp.id"
    :shell-header-visible="shellHeaderVisible"
    :host-menu-request="activeApp?.id === openedApp.id ? hostMenuRequest : null"
    @back="closeActiveApp"
    @switch-app="openApp"
    @install-desktop="installGuideApp = $event"
    @uninstall="uninstallTarget = $event"
    @iframe-ready="handleIframeReady(openedApp, $event)"
  />

  <div v-show="!activeApp" class="shell-layout">
    <TopBar
      :theme-mode="themeMode"
      :landing="route === 'home'"
      :user="currentUser"
      :auth-loading="!authInitialized"
      :checking-updates="autoCheckingUpdates"
      :update-count="updateCount"
      @home="handleHome"
      @open-admin="showAdminModal = true"
      @change-theme="handleChangeTheme"
      @check-updates="handleManualCheckUpdates"
      @login="showAuthModal = true"
      @logout="handleLogout"
    />

    <main class="shell-main" :class="mainClass">
      <div
        v-if="!runtimeCapabilities.ok"
        id="runtime-warning-banner"
        class="runtime-banner"
        role="alert"
      >
        <div class="runtime-banner-body">
          <strong class="runtime-banner-title">{{ runtimeCapabilities.title }}</strong>
          <p class="runtime-banner-desc">{{ runtimeCapabilities.message }}</p>
        </div>
        <a
          v-if="runtimeCapabilities.httpsUpgradeUrl"
          id="btn-upgrade-https"
          class="btn btn-sm btn-primary"
          :href="runtimeCapabilities.httpsUpgradeUrl"
        >
          改用 HTTPS 打开
        </a>
      </div>

      <LandingPage v-if="route === 'home'" />

      <AppLauncher
        v-else
        :apps="orderedApps"
        :checking-app-id="checkingAppId"
        :update-versions="updateVersions"
        :forced-update-ids="forcedUpdateIds"
        :auto-update-apps="autoUpdateApps"
        :auto-updating-ids="autoUpdatingIds"
        @open="openApp"
        @open-in-frame="handleOpenIframeAppInFrame"
        @install-desktop="installGuideApp = $event"
        @check-update="handleCheckUpdate"
        @toggle-auto-update="handleToggleAutoUpdate"
        @toggle-open-in-new-window="handleToggleOpenInNewWindow"
        @edit="editWebAppTarget = $event"
        @uninstall="uninstallTarget = $event"
        @reorder="handleLauncherReorder"
        @open-discover="openDiscoverModal"
      />
    </main>
  </div>

  <StoreView
    v-if="showDiscoverModal"
    :installed-apps="installedApps"
    :registries="registries"
    @installed="handleAppInstalled"
    @open="handleOpenFromDiscover"
    @registries-changed="reloadRegistries"
    @close="showDiscoverModal = false"
  />

  <AdminModal
    v-if="showAdminModal"
    @close="showAdminModal = false"
    @require-login="showAuthModal = true"
    @logout="handleLogout"
  />

  <Teleport to="body">
    <AuthModal
      v-if="showAuthModal"
      @close="showAuthModal = false"
      @authenticated="handleAuthenticated"
    />

    <InstallGuideModal
      v-if="installGuideApp"
      :app="installGuideApp"
      @close="installGuideApp = null"
    />

    <EditWebAppModal
      v-if="editWebAppTarget"
      :app="editWebAppTarget"
      @close="editWebAppTarget = null"
      @updated="handleWebAppUpdated"
    />

    <UninstallModal
      v-if="uninstallTarget"
      :app="uninstallTarget"
      :busy="uninstalling"
      @cancel="uninstallTarget = null"
      @confirm="confirmUninstall"
    />

    <UpdateConfirmModal
      v-if="pendingUpdate"
      :app="pendingUpdate.app"
      :latest-manifest="pendingUpdate.latestManifest"
      :force-update="pendingUpdate.forceUpdate"
      :host-compatibility-message="pendingUpdate.hostCompatibilityMessage"
      :busy="updatingApp"
      :progress="updateProgress"
      @cancel="cancelPendingUpdate"
      @confirm="confirmPendingUpdate"
    />
  </Teleport>

  <ShellUpdateNotice />
  <ToastStack />
</template>

<style scoped>
.shell-main-landing {
  max-width: 1120px;
  padding-top: 20px;
}

.runtime-banner {
  margin-bottom: 18px;
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--warning-soft);
  border: 1px solid color-mix(in srgb, var(--warning) 35%, var(--border));
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.runtime-banner-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1 1 260px;
}

.runtime-banner-title {
  font-size: 14px;
  font-weight: 650;
  color: var(--warning);
}

.runtime-banner-desc {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-primary);
}
</style>
