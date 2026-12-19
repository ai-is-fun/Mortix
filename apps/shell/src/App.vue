<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { InstalledAppRecord, MortixAccount, MortixAppManifest, ThemeMode } from '@mortix/sdk'
import {
  authInitialized,
  currentUser,
  logoutAccount,
  refreshAuth,
  refreshAuthConfig,
} from './core/api.js'
import { route, navigateTo } from './core/router.js'
import { isIframeApp } from './core/app-mode.js'
import {
  listInstalledApps,
  listRegistries,
  pruneLegacyRegistries,
  type RegistryRecord,
} from './core/db.js'
import { createHostBridge } from './core/host-bridge.js'
import {
  checkAppUpdate,
  installOrUpdateApp,
  uninstallApp,
  type AppUpdateState,
  type InstallProgress,
} from './core/installer.js'
import { initPwa, runtimeCapabilities, waitForServiceWorkerReady } from './core/pwa.js'
import { flushAllAppOutbox } from './core/sync.js'
import { initTheme, resolvedTheme, setThemeMode, themeMode } from './core/theme.js'
import { pushToast } from './core/toasts.js'
import type { PreparedZipPackage } from './core/zip.js'
import AppLauncher from './components/AppLauncher.vue'
import AppViewport from './components/AppViewport.vue'
import AuthModal from './components/AuthModal.vue'
import InstallGuideModal from './components/InstallGuideModal.vue'
import LandingPage from './components/LandingPage.vue'
import ShellUpdateNotice from './components/ShellUpdateNotice.vue'
import StoreView from './components/StoreView.vue'
import ToastStack from './components/ToastStack.vue'
import TopBar, { type ShellTab } from './components/TopBar.vue'
import UninstallModal from './components/UninstallModal.vue'
import UpdateConfirmModal from './components/UpdateConfirmModal.vue'
import AdminView from './admin/AdminView.vue'

interface PendingAppUpdate {
  app: InstalledAppRecord
  manifestUrl: string
  latestManifest: MortixAppManifest
  zipPackage?: PreparedZipPackage
}

const myTab = ref<'launcher' | 'store'>('launcher')
const installedApps = ref<InstalledAppRecord[]>([])
const registries = ref<RegistryRecord[]>([])
const activeApp = ref<InstalledAppRecord | null>(null)

const installGuideApp = ref<InstalledAppRecord | null>(null)
const uninstallTarget = ref<InstalledAppRecord | null>(null)
const uninstalling = ref(false)
const checkingAppId = ref<string | null>(null)
const updateStates = ref<Record<string, AppUpdateState>>({})
const pendingUpdate = ref<PendingAppUpdate | null>(null)
const updatingApp = ref(false)
const updateProgress = ref<InstallProgress | null>(null)
const showAuthModal = ref(false)

const topbarActiveTab = computed<ShellTab | null>(() => {
  if (route.value === 'admin') return 'admin'
  if (route.value === 'my') return myTab.value
  return null
})

const mainClass = computed(() => ({
  'shell-main-wide': route.value === 'admin',
  'shell-main-landing': route.value === 'home',
}))

const hostBridge = createHostBridge({
  onToast: (message, variant) => pushToast(message, variant),
  getTheme: () => resolvedTheme.value,
})

async function reloadApps() {
  installedApps.value = await listInstalledApps()
  if (activeApp.value) {
    const refreshed = installedApps.value.find((a) => a.id === activeApp.value?.id) ?? null
    activeApp.value = refreshed
  }
  const installedIds = new Set(installedApps.value.map((app) => app.id))
  const pruned = Object.fromEntries(
    Object.entries(updateStates.value).filter(([appId]) => installedIds.has(appId)),
  )
  if (Object.keys(pruned).length !== Object.keys(updateStates.value).length) {
    updateStates.value = pruned
  }
}

function isAutoUpdateCheckable(app: InstalledAppRecord): boolean {
  if (isIframeApp(app)) return false
  if (app.sourceType === 'local-zip' || app.sourceUrl.startsWith('local-zip://') || !app.sourceUrl) {
    return false
  }
  return true
}

let autoUpdateRunId = 0

async function autoCheckInstalledAppUpdates() {
  const targets = installedApps.value.filter(isAutoUpdateCheckable)
  if (targets.length === 0) return
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return

  const runId = ++autoUpdateRunId
  const nextStates: Record<string, AppUpdateState> = { ...updateStates.value }
  for (const app of targets) {
    nextStates[app.id] = { ...nextStates[app.id], status: 'checking' }
  }
  updateStates.value = nextStates

  let index = 0
  const worker = async () => {
    while (index < targets.length) {
      const app = targets[index++]!
      try {
        const result = await checkAppUpdate(app)
        if (runId !== autoUpdateRunId) return
        const current = installedApps.value.find((item) => item.id === app.id)
        if (!current || current.manifest.version !== app.manifest.version) continue
        updateStates.value = {
          ...updateStates.value,
          [app.id]: result.hasUpdate
            ? {
                status: 'available',
                latestVersion: result.latestVersion,
                manifestUrl: result.manifestUrl,
                latestManifest: result.manifest,
                zipPackage: result.zipPackage,
              }
            : { status: 'latest', latestVersion: result.latestVersion },
        }
      } catch (err) {
        if (runId !== autoUpdateRunId) return
        const previous = updateStates.value[app.id]
        if (previous?.status === 'available') continue
        updateStates.value = {
          ...updateStates.value,
          [app.id]: {
            status: 'error',
            error: err instanceof Error ? err.message : '检查更新失败',
          },
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, targets.length) }, () => worker()))
}

async function reloadRegistries() {
  registries.value = await listRegistries()
}

function syncUrlWithApp(appId: string | null) {
  if (typeof window === 'undefined') return
  const url = new URL(window.location.href)
  if (appId) {
    url.searchParams.set('app', appId)
  } else {
    url.searchParams.delete('app')
  }
  window.history.replaceState({}, '', url.toString())
}

async function openApp(app: InstalledAppRecord) {
  if (!isIframeApp(app)) {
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
  activeApp.value = app
  syncUrlWithApp(app.id)
}

function closeActiveApp() {
  hostBridge.attach(null, null)
  activeApp.value = null
  syncUrlWithApp(null)
}

function handleIframeReady(iframe: HTMLIFrameElement | null) {
  if (!activeApp.value || isIframeApp(activeApp.value)) {
    hostBridge.attach(null, null)
    return
  }
  hostBridge.attach(iframe, activeApp.value)
}

async function handleAppInstalled(record: InstalledAppRecord) {
  await reloadApps()
  myTab.value = 'launcher'
  if (route.value !== 'my') {
    navigateTo('my/')
  }
  void record
}

async function handleCheckUpdate(app: InstalledAppRecord) {
  if (checkingAppId.value || updatingApp.value) return
  checkingAppId.value = app.id
  try {
    const result = await checkAppUpdate(app)
    if (!result.hasUpdate) {
      updateStates.value = {
        ...updateStates.value,
        [app.id]: { status: 'latest', latestVersion: result.latestVersion },
      }
      pushToast(`「${app.manifest.name}」已是最新版本 (v${app.manifest.version})`, 'info')
      return
    }
    updateStates.value = {
      ...updateStates.value,
      [app.id]: {
        status: 'available',
        latestVersion: result.latestVersion,
        manifestUrl: result.manifestUrl,
        latestManifest: result.manifest,
        zipPackage: result.zipPackage,
      },
    }
    pendingUpdate.value = {
      app,
      manifestUrl: result.manifestUrl,
      latestManifest: result.manifest,
      zipPackage: result.zipPackage,
    }
  } catch (err) {
    updateStates.value = {
      ...updateStates.value,
      [app.id]: {
        status: 'error',
        error: err instanceof Error ? err.message : '检查更新失败',
      },
    }
    pushToast(err instanceof Error ? err.message : '检查更新失败', 'error')
  } finally {
    checkingAppId.value = null
  }
}

function handleUpdateApp(app: InstalledAppRecord) {
  if (updatingApp.value) return
  const state = updateStates.value[app.id]
  if (
    state?.status !== 'available' ||
    !state.manifestUrl ||
    !state.latestManifest
  ) {
    void handleCheckUpdate(app)
    return
  }
  pendingUpdate.value = {
    app,
    manifestUrl: state.manifestUrl,
    latestManifest: state.latestManifest,
    zipPackage: state.zipPackage,
  }
}

function cancelPendingUpdate() {
  if (updatingApp.value) return
  pendingUpdate.value = null
  updateProgress.value = null
}

async function confirmPendingUpdate() {
  const target = pendingUpdate.value
  if (!target || updatingApp.value) return
  updatingApp.value = true
  updateProgress.value = null
  try {
    const updated = await installOrUpdateApp(
      target.manifestUrl,
      (progress) => {
        updateProgress.value = progress
      },
      {
        preloadedZip: target.zipPackage,
        forceZip: target.app.sourceType === 'zip',
      },
    )
    const nextStates = { ...updateStates.value }
    delete nextStates[target.app.id]
    updateStates.value = nextStates
    await reloadApps()
    pendingUpdate.value = null
    pushToast(
      `「${updated.manifest.name}」已更新到 v${updated.manifest.version}`,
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
    await uninstallApp(target.id, { clearData })
    const nextStates = { ...updateStates.value }
    delete nextStates[target.id]
    updateStates.value = nextStates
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
  myTab.value = 'launcher'
  if (route.value === 'admin') {
    navigateTo('my/')
  }
  pushToast('已退出登录，本地离线使用不受影响', 'info')
}

function syncMyTabQuery(tab: 'launcher' | 'store') {
  if (typeof window === 'undefined' || route.value !== 'my') return
  const url = new URL(window.location.href)
  if (tab === 'store') {
    url.searchParams.set('tab', 'store')
  } else {
    url.searchParams.delete('tab')
  }
  window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`)
}

function handleTabChange(tab: ShellTab) {
  if (tab === 'admin') {
    navigateTo('admin/')
    return
  }
  myTab.value = tab
  if (route.value !== 'my') {
    navigateTo(tab === 'store' ? 'my/?tab=store' : 'my/')
  } else {
    syncMyTabQuery(tab)
  }
}

function handleHome() {
  navigateTo('')
}

function updateDocumentTitle(current: typeof route.value) {
  if (typeof document === 'undefined') return
  if (current === 'admin') {
    document.title = '管理中心 · Mortix'
  } else if (current === 'my') {
    document.title = '应用 · Mortix'
  } else {
    document.title = 'Mortix · 轻量离线应用容器'
  }
}

watch(route, (current) => {
  updateDocumentTitle(current)
  if (current === 'my' && typeof window !== 'undefined') {
    const tab = new URLSearchParams(window.location.search).get('tab')
    if (tab === 'store' || tab === 'launcher') {
      myTab.value = tab
    } else {
      myTab.value = 'launcher'
    }
  }
})

watch(
  [route, myTab, installedApps, activeApp],
  ([currentRoute, currentTab, , currentApp]) => {
    if (currentRoute === 'my' && currentTab === 'launcher' && !currentApp) {
      void autoCheckInstalledAppUpdates()
    } else {
      autoUpdateRunId++
    }
  },
  { immediate: true },
)

function handleResumeSync() {
  if (!currentUser.value || installedApps.value.length === 0) return
  void flushAllAppOutbox(installedApps.value.map((app) => app.id))
}

onMounted(async () => {
  updateDocumentTitle(route.value)
  void initPwa()
  void initTheme((theme) => hostBridge.notifyThemeChange(theme))
  try {
    registries.value = await pruneLegacyRegistries()
    await reloadApps()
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
  }

  if (route.value === 'my') {
    const initialTab = new URLSearchParams(window.location.search).get('tab')
    if (initialTab === 'store') {
      myTab.value = 'store'
    }
  }
  const requestedAppId =
    route.value === 'my' ? new URLSearchParams(window.location.search).get('app') : null
  if (requestedAppId) {
    const found = installedApps.value.find((a) => a.id === requestedAppId)
    if (found) {
      await openApp(found)
    } else {
      syncUrlWithApp(null)
    }
  }
})

onBeforeUnmount(() => {
  hostBridge.destroy()
  if (typeof window !== 'undefined') {
    window.removeEventListener('online', handleResumeSync)
    window.removeEventListener('focus', handleResumeSync)
  }
})
</script>

<template>
  <AppViewport
    v-if="activeApp"
    :app="activeApp"
    :all-apps="installedApps"
    @back="closeActiveApp"
    @switch-app="openApp"
    @install-desktop="installGuideApp = $event"
    @uninstall="uninstallTarget = $event"
    @iframe-ready="handleIframeReady"
  />

  <div v-else class="shell-layout">
    <TopBar
      :active-tab="topbarActiveTab"
      :installed-count="installedApps.length"
      :theme-mode="themeMode"
      :user="currentUser"
      :auth-loading="!authInitialized"
      @home="handleHome"
      @update:active-tab="handleTabChange"
      @change-theme="handleChangeTheme"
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

      <template v-else-if="route === 'my'">
        <AppLauncher
          v-if="myTab === 'launcher'"
          :apps="installedApps"
          :checking-app-id="checkingAppId"
          :update-states="updateStates"
          @open="openApp"
          @install-desktop="installGuideApp = $event"
          @check-update="handleCheckUpdate"
          @update-app="handleUpdateApp"
          @uninstall="uninstallTarget = $event"
          @go-store="handleTabChange('store')"
        />

        <StoreView
          v-else
          :installed-apps="installedApps"
          :registries="registries"
          @installed="handleAppInstalled"
          @open="openApp"
          @registries-changed="reloadRegistries"
        />
      </template>

      <AdminView
        v-else
        @require-login="showAuthModal = true"
        @logout="handleLogout"
      />
    </main>
  </div>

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
.shell-main-wide {
  max-width: 1200px;
}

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
