<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  validateRegistryIndex,
  type InstalledAppRecord,
  type MortixRegistryIndex,
  type RegistryAppEntry,
} from '@mortix/sdk'
import {
  authServiceAvailable,
  currentUser,
  fetchCloudApps,
  fetchUrlMeta,
  fetchUrlMetaProxyConfig,
  normalizeCloudAppUrls,
  type CloudApp,
  type CloudAppVisibility,
  type UrlMetaResult,
} from '../core/api.js'
import { withBase } from '../core/base-url.js'
import { deleteRegistry, saveRegistry, type RegistryRecord } from '../core/db.js'
import { installIframeApp } from '../core/iframe-apps.js'
import { fetchUrlMetaViaProxy } from '../core/url-meta.js'
import {
  fetchManifestPreview,
  formatBytes,
  installFromZipPackage,
  installOrUpdateApp,
  previewZipFile,
  type InstallProgress,
  type ManifestPreview,
} from '../core/installer.js'
import { fetchRegistryIndex, normalizeRegistryUrl } from '../core/registry.js'
import { pushToast } from '../core/toasts.js'
import AppIcon from './AppIcon.vue'

const props = defineProps<{
  installedApps: InstalledAppRecord[]
  registries: RegistryRecord[]
}>()

const emit = defineEmits<{
  (e: 'installed', app: InstalledAppRecord): void
  (e: 'open', app: InstalledAppRecord): void
  (e: 'registriesChanged'): void
  (e: 'close'): void
}>()

type DiscoverTab = 'cloud' | 'registry' | 'manual'
const activeStoreTab = ref<DiscoverTab>('cloud')

function handleModalKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  if (showManualInstall.value) {
    closeManualInstall()
    return
  }
  if (showWebAppModal.value) {
    closeWebAppModal()
    return
  }
  emit('close')
}

// Remote URL & local ZIP install state
const remoteUrl = ref('')
const previewLoading = ref(false)
const previewError = ref<string | null>(null)
const preview = ref<ManifestPreview | null>(null)
const zipFileInput = ref<HTMLInputElement | null>(null)
const dragOverZip = ref(false)

const installingKey = ref<string | null>(null)
const progress = ref<InstallProgress | null>(null)
const showManualInstall = ref(false)

function openManualInstall() {
  previewError.value = null
  showManualInstall.value = true
}

function closeManualInstall() {
  if (previewLoading.value || installingKey.value) return
  showManualInstall.value = false
}

// Online iframe app state
const showWebAppModal = ref(false)
const webAppUrl = ref('')
const webAppName = ref('')
const webAppDescription = ref('')
const webAppIconUrl = ref('')
const webAppOpenInNewWindow = ref(false)
const webAppError = ref<string | null>(null)
const addingWebApp = ref(false)

const fetchingMeta = ref(false)
const metaError = ref<string | null>(null)
const metaHint = ref<string | null>(null)
let lastFetchedMetaUrl = ''
let metaRequestSeq = 0
const lastAutoMeta = ref({ name: '', description: '', iconUrl: '' })
let cachedUrlMetaProxy: string | null | undefined

async function resolveUrlMetaProxy(): Promise<string | null> {
  if (cachedUrlMetaProxy !== undefined) return cachedUrlMetaProxy
  try {
    cachedUrlMetaProxy = await fetchUrlMetaProxyConfig()
  } catch {
    cachedUrlMetaProxy = null
  }
  return cachedUrlMetaProxy
}

function openWebAppModal() {
  webAppError.value = null
  metaError.value = null
  metaHint.value = null
  lastFetchedMetaUrl = ''
  cachedUrlMetaProxy = undefined
  showWebAppModal.value = true
}

function closeWebAppModal() {
  if (addingWebApp.value) return
  showWebAppModal.value = false
}

function handleWebAppUrlInput() {
  metaError.value = null
  metaHint.value = null
}

function handleWebAppUrlBlur(event: FocusEvent) {
  const nextTarget = event.relatedTarget as HTMLElement | null
  if (nextTarget?.id === 'btn-fetch-web-app-meta') return
  void handleFetchUrlMeta(false)
}

async function handleFetchUrlMeta(force: boolean) {
  const raw = webAppUrl.value.trim()
  if (!raw) {
    if (force) metaError.value = '请先输入应用网址'
    return
  }
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    if (force) metaError.value = '请输入有效的 http/https 网址'
    return
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    if (force) metaError.value = '仅支持 http 或 https 网址'
    return
  }
  const targetKey = parsed.toString()
  if (!force && lastFetchedMetaUrl === targetKey) return

  const seq = ++metaRequestSeq
  fetchingMeta.value = true
  metaError.value = null
  metaHint.value = null
  try {
    let meta: UrlMetaResult | null = null
    const proxyTemplate = await resolveUrlMetaProxy()
    if (proxyTemplate && seq === metaRequestSeq) {
      try {
        meta = await fetchUrlMetaViaProxy(proxyTemplate, targetKey)
      } catch {
        meta = null
      }
    }
    if (!meta) {
      meta = await fetchUrlMeta(targetKey)
    }
    if (seq !== metaRequestSeq) return
    lastFetchedMetaUrl = targetKey

    const previousAuto = lastAutoMeta.value
    const nextName = (meta.title || meta.siteName || '').trim()
    const nextDescription = (meta.description || '').trim()
    const nextIconUrl = (meta.iconUrl || '').trim()

    if (nextName && (!webAppName.value.trim() || webAppName.value === previousAuto.name)) {
      webAppName.value = nextName
    }
    if (
      nextDescription &&
      (!webAppDescription.value.trim() || webAppDescription.value === previousAuto.description)
    ) {
      webAppDescription.value = nextDescription
    }
    if (nextIconUrl && (!webAppIconUrl.value.trim() || webAppIconUrl.value === previousAuto.iconUrl)) {
      webAppIconUrl.value = nextIconUrl
    }
    lastAutoMeta.value = {
      name: nextName,
      description: nextDescription,
      iconUrl: nextIconUrl,
    }

    const fetchedParts = [
      nextName ? '标题' : null,
      nextDescription ? '描述' : null,
      nextIconUrl ? '图标' : null,
    ].filter(Boolean)
    metaHint.value =
      fetchedParts.length > 0
        ? `已自动获取${fetchedParts.join('、')}，可继续修改`
        : '页面未提供可用的标题/描述/图标，请手动填写'
  } catch (err) {
    if (seq !== metaRequestSeq) return
    metaError.value = err instanceof Error ? err.message : '自动获取失败，请手动填写'
  } finally {
    if (seq === metaRequestSeq) {
      fetchingMeta.value = false
    }
  }
}

async function handleAddWebApp() {
  if (addingWebApp.value) return
  webAppError.value = null
  addingWebApp.value = true
  try {
    const { record, created } = await installIframeApp({
      url: webAppUrl.value,
      name: webAppName.value,
      description: webAppDescription.value,
      iconUrl: webAppIconUrl.value,
      openInNewWindow: webAppOpenInNewWindow.value,
    })
    pushToast(
      created
        ? webAppOpenInNewWindow.value
          ? `「${record.manifest.name}」已添加为在线网址应用（默认在新窗口打开）`
          : `「${record.manifest.name}」已添加为在线网址应用（iframe 嵌入，不支持离线）`
        : '该网址应用已存在，已定位到启动台',
      created ? 'success' : 'info',
      5000,
    )
    showWebAppModal.value = false
    webAppUrl.value = ''
    webAppName.value = ''
    webAppDescription.value = ''
    webAppIconUrl.value = ''
    webAppOpenInNewWindow.value = false
    metaError.value = null
    metaHint.value = null
    lastFetchedMetaUrl = ''
    lastAutoMeta.value = { name: '', description: '', iconUrl: '' }
    emit('installed', record)
  } catch (err) {
    webAppError.value = err instanceof Error ? err.message : '添加网址应用失败'
  } finally {
    addingWebApp.value = false
  }
}

// Cloud management-center app catalog state
const cloudApps = ref<CloudApp[]>([])
const builtinApps = ref<CloudApp[]>([])
const cloudLoading = ref(false)
const cloudError = ref<string | null>(null)
const cloudLoaded = ref(false)
const CLOUD_APPS_CACHE_KEY = 'mortix-cloud-apps-cache-v1'

interface CloudAppsCache {
  userId: string | null
  apps: CloudApp[]
  cachedAt: number
}

function readCloudAppsCache(): CloudAppsCache | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(CLOUD_APPS_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CloudAppsCache>
    if (!Array.isArray(parsed.apps)) return null
    return {
      userId: typeof parsed.userId === 'string' ? parsed.userId : null,
      apps: (parsed.apps as CloudApp[]).map(normalizeCloudAppUrls),
      cachedAt: typeof parsed.cachedAt === 'number' ? parsed.cachedAt : 0,
    }
  } catch {
    return null
  }
}

function writeCloudAppsCache(apps: CloudApp[]): void {
  if (typeof localStorage === 'undefined') return
  try {
    const payload: CloudAppsCache = {
      userId: currentUser.value?.id ?? null,
      apps,
      cachedAt: Date.now(),
    }
    localStorage.setItem(CLOUD_APPS_CACHE_KEY, JSON.stringify(payload))
  } catch {
    // ignore restricted storage access / quota errors
  }
}

function hydrateCloudAppsCache(): boolean {
  const cached = readCloudAppsCache()
  if (!cached) return false
  if (cached.userId !== (currentUser.value?.id ?? null)) return false
  cloudApps.value = cached.apps
  cloudLoaded.value = true
  return true
}

let cloudRequestSeq = 0

async function reloadCloudApps() {
  const seq = ++cloudRequestSeq
  cloudLoading.value = true
  cloudError.value = null
  try {
    const apps = await fetchCloudApps()
    if (seq !== cloudRequestSeq) return
    cloudApps.value = apps
    cloudLoaded.value = true
    writeCloudAppsCache(apps)
  } catch (err) {
    if (seq !== cloudRequestSeq) return
    cloudError.value = err instanceof Error ? err.message : '加载应用中心失败'
  } finally {
    if (seq === cloudRequestSeq) {
      cloudLoading.value = false
      cloudLoaded.value = true
    }
  }
}

function builtinEntryToCloudApp(entry: RegistryAppEntry): CloudApp {
  return {
    id: entry.id,
    name: entry.name,
    shortName: entry.shortName,
    version: entry.version,
    description: entry.description,
    author: entry.author,
    themeColor: entry.themeColor,
    visibility: 'public',
    tags: entry.tags ?? [],
    iconUrl: entry.iconUrl ?? null,
    manifestUrl: entry.manifestUrl,
    packageUrl: entry.packageUrl ?? entry.manifestUrl,
    packageSize: entry.packageSize ?? 0,
    createdAt: 0,
    updatedAt: 0,
    publishedAt: 0,
    access: { canSee: true, canInstall: true, granted: true, grantRequired: false },
    builtin: true,
  }
}

async function reloadBuiltinApps() {
  try {
    const url = new URL(withBase('store/registry.json'), window.location.origin).toString()
    const res = await fetch(url, { cache: 'no-store' })
    if (!res.ok) return
    const raw = (await res.json()) as unknown
    const index = validateRegistryIndex(raw, url)
    builtinApps.value = index.apps.map(builtinEntryToCloudApp)
  } catch {
    // 内置应用目录不可用时静默保留已有状态，不影响管理中心应用展示
  }
}

const catalogApps = computed<CloudApp[]>(() => {
  const cloudIds = new Set(cloudApps.value.map((app) => app.id))
  return [...cloudApps.value, ...builtinApps.value.filter((app) => !cloudIds.has(app.id))]
})

function handleRefreshCatalog() {
  void reloadCloudApps()
  void reloadBuiltinApps()
}

function getCloudAppState(app: CloudApp): 'install' | 'update' | 'installed' {
  const existing = installedMap.value.get(app.id)
  if (!existing) return 'install'
  if (existing.manifest.version !== app.version) return 'update'
  return 'installed'
}

function visibilityLabel(visibility: CloudAppVisibility): string {
  if (visibility === 'public') return '公开'
  if (visibility === 'protected') return '授权可装'
  return '私有授权'
}

function handleCloudInstall(app: CloudApp) {
  if (!app.access.canInstall) {
    pushToast(app.access.reason || '该应用需要管理员授权后才能安装', 'warning')
    return
  }
  void handleInstallFromUrl(app.packageUrl, `cloud:${app.id}`)
}

function openCloudInstalledApp(app: CloudApp) {
  const existing = installedMap.value.get(app.id)
  if (existing) emit('open', existing)
}

// Registry store state
interface LoadedRegistry {
  url: string
  index?: MortixRegistryIndex
  loading: boolean
  fromCache: boolean
  error?: string
}

const loadedRegistries = ref<Record<string, LoadedRegistry>>({})
const newRegistryUrl = ref('')
const addingRegistry = ref(false)

const installedMap = computed(() => {
  const map = new Map<string, InstalledAppRecord>()
  for (const app of props.installedApps) {
    map.set(app.id, app)
  }
  return map
})

const progressPercent = computed(() => {
  if (!progress.value || progress.value.total <= 0) return 0
  return Math.min(100, Math.round((progress.value.loaded / progress.value.total) * 100))
})

const progressStatusText = computed(() => {
  const p = progress.value
  if (!p) return ''
  switch (p.phase) {
    case 'manifest':
      return '正在读取应用清单...'
    case 'downloading':
      if (p.currentFile === '__zip__') {
        return p.total > 0
          ? `正在下载 ZIP 安装包 (${formatBytes(p.loaded)} / ${formatBytes(p.total)})`
          : `正在下载 ZIP 安装包 (${formatBytes(p.loaded)})`
      }
      return `正在离线缓存资源 (${p.loaded}/${p.total})`
    case 'extracting':
      return `正在解压应用资源 (${p.loaded}/${p.total})`
    case 'caching':
    case 'saving':
    case 'done':
      return '正在写入本地存储...'
  }
})

const progressRightLabel = computed(() => {
  const p = progress.value
  if (!p) return ''
  if (p.phase === 'downloading' && p.currentFile === '__zip__' && p.total <= 0) {
    return formatBytes(p.loaded)
  }
  return `${progressPercent.value}%`
})

async function handlePreview() {
  previewError.value = null
  preview.value = null
  previewLoading.value = true
  try {
    preview.value = await fetchManifestPreview(remoteUrl.value)
  } catch (err) {
    previewError.value = err instanceof Error ? err.message : '解析失败'
  } finally {
    previewLoading.value = false
  }
}

async function handleLocalZipFile(file: File) {
  if (previewLoading.value || installingKey.value) return
  previewError.value = null
  preview.value = null
  previewLoading.value = true
  try {
    preview.value = await previewZipFile(file)
  } catch (err) {
    previewError.value = err instanceof Error ? err.message : '解析本地 ZIP 文件失败'
  } finally {
    previewLoading.value = false
  }
}

function triggerZipPicker() {
  if (previewLoading.value || installingKey.value) return
  zipFileInput.value?.click()
}

function handleZipFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) {
    void handleLocalZipFile(file)
  }
}

function handleZipDrop(event: DragEvent) {
  dragOverZip.value = false
  if (previewLoading.value || installingKey.value) return
  const file = event.dataTransfer?.files?.[0]
  if (file) {
    void handleLocalZipFile(file)
  }
}

async function handleConfirmPreviewInstall() {
  const current = preview.value
  if (!current || installingKey.value) return

  if ((current.sourceType === 'zip' || current.sourceType === 'local-zip') && current.zipPackage) {
    installingKey.value = 'manual'
    progress.value = {
      phase: 'extracting',
      loaded: 0,
      total: current.zipPackage.requiredFiles.length,
    }
    try {
      const record = await installFromZipPackage(current.zipPackage, {
        sourceUrl: current.manifestUrl,
        sourceType: current.sourceType,
        onProgress: (p) => {
          progress.value = p
        },
      })
      pushToast(`「${record.manifest.name}」已缓存到本地，支持离线运行`, 'success')
      emit('installed', record)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '安装失败'
      pushToast(msg, 'error', 5500)
      previewError.value = msg
    } finally {
      installingKey.value = null
      progress.value = null
    }
    return
  }

  await handleInstallFromUrl(current.manifestUrl, 'manual')
}

async function handleInstallFromUrl(targetUrl: string, key: string) {
  if (installingKey.value) return
  installingKey.value = key
  progress.value = { phase: 'manifest', loaded: 0, total: 1 }
  try {
    const record = await installOrUpdateApp(targetUrl, (p) => {
      progress.value = p
    })
    pushToast(`「${record.manifest.name}」已缓存到本地，支持离线运行`, 'success')
    emit('installed', record)
  } catch (err) {
    const msg = err instanceof Error ? err.message : '安装失败'
    pushToast(msg, 'error', 5500)
    if (key === 'manual') {
      previewError.value = msg
    }
  } finally {
    installingKey.value = null
    progress.value = null
  }
}

async function refreshRegistry(record: RegistryRecord) {
  loadedRegistries.value[record.url] = {
    url: record.url,
    index: record.cachedIndex,
    loading: true,
    fromCache: false,
  }
  try {
    const result = await fetchRegistryIndex(record)
    loadedRegistries.value[record.url] = {
      url: record.url,
      index: result.index,
      loading: false,
      fromCache: result.fromCache,
      error: result.error,
    }
  } catch (err) {
    loadedRegistries.value[record.url] = {
      url: record.url,
      index: record.cachedIndex,
      loading: false,
      fromCache: Boolean(record.cachedIndex),
      error: err instanceof Error ? err.message : '加载商店源失败',
    }
  }
}

async function refreshAllRegistries() {
  await Promise.all(props.registries.map((r) => refreshRegistry(r)))
}

async function handleAddRegistry() {
  if (!newRegistryUrl.value.trim() || addingRegistry.value) return
  addingRegistry.value = true
  try {
    const normalized = normalizeRegistryUrl(newRegistryUrl.value)
    const record: RegistryRecord = { url: normalized, addedAt: Date.now() }
    const result = await fetchRegistryIndex(record)
    await saveRegistry(result.record)
    newRegistryUrl.value = ''
    emit('registriesChanged')
    loadedRegistries.value[normalized] = {
      url: normalized,
      index: result.index,
      loading: false,
      fromCache: result.fromCache,
    }
    pushToast(`已添加商店源：${result.index.name}`, 'success')
  } catch (err) {
    pushToast(err instanceof Error ? err.message : '添加商店源失败', 'error')
  } finally {
    addingRegistry.value = false
  }
}

async function handleRemoveRegistry(url: string) {
  await deleteRegistry(url)
  delete loadedRegistries.value[url]
  emit('registriesChanged')
  pushToast('已移除商店源', 'info')
}

function getEntryState(entry: RegistryAppEntry): 'install' | 'update' | 'installed' {
  const existing = installedMap.value.get(entry.id)
  if (!existing) return 'install'
  if (existing.manifest.version !== entry.version) return 'update'
  return 'installed'
}

function openInstalledEntry(entry: RegistryAppEntry) {
  const existing = installedMap.value.get(entry.id)
  if (existing) emit('open', existing)
}

watch(currentUser, () => {
  if (!hydrateCloudAppsCache()) {
    cloudApps.value = []
    cloudLoaded.value = false
  }
  void reloadCloudApps()
})

onMounted(() => {
  document.addEventListener('keydown', handleModalKeydown)
  hydrateCloudAppsCache()
  void refreshAllRegistries()
  void reloadCloudApps()
  void reloadBuiltinApps()
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', handleModalKeydown)
})
</script>

<template>
  <Teleport to="body">
    <div class="mortix-modal-overlay" @click.self="emit('close')">
      <div
        class="mortix-modal-panel discover-modal"
        role="dialog"
        aria-modal="true"
        aria-label="发现应用"
      >
        <div class="mortix-modal-topbar">
          <div class="mortix-modal-heading">
            <h2 class="mortix-modal-title">发现应用</h2>
            <p class="mortix-modal-sub">
              浏览 Mortix 应用中心与第三方应用商店，或手动从 URL / ZIP / 网址添加应用；安装后的资源会完整缓存到本地。
            </p>
          </div>
          <button
            id="btn-close-discover"
            type="button"
            class="mortix-modal-close"
            aria-label="关闭"
            @click="emit('close')"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
            >
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
            关闭
          </button>
        </div>

        <nav class="discover-tabs" role="tablist" aria-label="发现应用分类">
          <button
            id="discover-tab-cloud"
            type="button"
            role="tab"
            class="discover-tab"
            :class="{ active: activeStoreTab === 'cloud' }"
            :aria-selected="activeStoreTab === 'cloud'"
            @click="activeStoreTab = 'cloud'"
          >
            应用中心
          </button>
          <button
            id="discover-tab-registry"
            type="button"
            role="tab"
            class="discover-tab"
            :class="{ active: activeStoreTab === 'registry' }"
            :aria-selected="activeStoreTab === 'registry'"
            @click="activeStoreTab = 'registry'"
          >
            第三方商店
          </button>
          <button
            id="discover-tab-manual"
            type="button"
            role="tab"
            class="discover-tab"
            :class="{ active: activeStoreTab === 'manual' }"
            :aria-selected="activeStoreTab === 'manual'"
            @click="activeStoreTab = 'manual'"
          >
            手动安装
          </button>
        </nav>

        <div class="mortix-modal-body discover-body">
          <!-- Cloud Management Center App Catalog -->
          <div v-show="activeStoreTab === 'cloud'" class="panel-card" id="cloud-app-catalog">
      <div class="panel-head">
        <div>
          <h2 class="panel-title">Mortix 应用中心</h2>
          <p class="panel-sub">
            由管理员上传并维护的应用目录。公开应用可直接安装；受保护应用登录并获管理员授权后可安装；私有应用仅授权用户可见。
            <template v-if="!currentUser">
              未登录可浏览公开和受保护应用，登录后可开启跨设备数据同步并获取应用授权。
            </template>
          </p>
        </div>
        <div class="cloud-head-actions">
          <span v-if="currentUser" class="cloud-user-tag">
            已登录：{{ currentUser.displayName || currentUser.username }}
          </span>
          <button
            id="btn-refresh-cloud-apps"
            type="button"
            class="btn btn-sm"
            :disabled="cloudLoading"
            @click="handleRefreshCatalog"
          >
            {{ cloudLoading ? '加载中...' : '刷新应用中心' }}
          </button>
        </div>
      </div>

      <p v-if="cloudError" class="registry-warn">
        {{ cloudError }}
        <template v-if="!authServiceAvailable">
          （当前可能以纯静态方式预览，未连接管理中心 API）
        </template>
      </p>

      <div v-if="cloudLoading && !cloudLoaded" class="loading-text">正在加载应用中心...</div>

      <div v-else-if="catalogApps.length === 0 && cloudLoaded" class="cloud-empty">
        应用中心暂无可见应用。管理员可在管理中心上传应用。
      </div>

      <div v-else-if="catalogApps.length > 0" class="store-grid">
        <article
          v-for="app in catalogApps"
          :key="app.id"
          class="store-app-card cloud-app-card"
          :data-cloud-app-id="app.id"
        >
          <div class="store-app-top">
            <AppIcon
              :src="app.iconUrl ?? undefined"
              :name="app.name"
              :theme-color="app.themeColor"
              :size="46"
            />
            <div class="store-app-info">
              <div class="store-title-row">
                <h3 class="store-app-title">{{ app.name }}</h3>
                <span class="version-pill">v{{ app.version }}</span>
                <span
                  class="visibility-badge"
                  :class="app.builtin ? 'visibility-builtin' : `visibility-${app.visibility}`"
                >
                  {{ app.builtin ? '内置' : visibilityLabel(app.visibility) }}
                </span>
              </div>
              <p class="store-app-desc">{{ app.description || '暂无描述' }}</p>
            </div>
          </div>

          <div class="store-app-footer">
            <div class="tag-list">
              <span v-for="tag in app.tags" :key="tag" class="tag">{{ tag }}</span>
              <span v-if="app.packageSize" class="tag">{{ formatBytes(app.packageSize) }}</span>
            </div>

            <div class="store-app-cta">
              <button
                v-if="getCloudAppState(app) !== 'install'"
                :id="`btn-cloud-open-${app.id}`"
                type="button"
                class="btn btn-sm"
                @click="openCloudInstalledApp(app)"
              >
                打开
              </button>
              <button
                v-if="getCloudAppState(app) !== 'installed'"
                :id="`btn-cloud-install-${app.id}`"
                type="button"
                class="btn btn-sm btn-primary"
                :disabled="Boolean(installingKey) || !app.access.canInstall"
                :title="app.access.reason || ''"
                @click="handleCloudInstall(app)"
              >
                {{
                  !app.access.canInstall
                    ? currentUser
                      ? '需管理员授权'
                      : '需登录授权'
                    : installingKey === `cloud:${app.id}`
                      ? '缓存中...'
                      : getCloudAppState(app) === 'update'
                        ? '更新'
                        : '安装'
                }}
              </button>
              <span
                v-else
                class="installed-tag"
              >
                已安装
              </span>
            </div>
          </div>

          <p v-if="!app.access.canInstall && app.access.reason" class="cloud-lock-hint">
            {{ app.access.reason }}
          </p>
        </article>
      </div>
    </div>

    <!-- Third-party Store Registries -->
    <div v-show="activeStoreTab === 'registry'" class="panel-card">
      <div class="panel-head">
        <div>
          <h2 class="panel-title">第三方应用商店</h2>
          <p class="panel-sub">添加第三方静态 JSON 商店索引源；当前实例的应用目录已在上方 Mortix 应用中心提供。</p>
        </div>
        <button
          id="btn-refresh-registries"
          type="button"
          class="btn btn-sm"
          @click="refreshAllRegistries"
        >
          刷新商店
        </button>
      </div>

      <form class="registry-add-form" @submit.prevent="handleAddRegistry">
        <input
          id="input-registry-url"
          v-model="newRegistryUrl"
          type="url"
          class="input"
          placeholder="添加自定义商店索引 URL（例如 https://example.com/registry.json）"
        />
        <button
          id="btn-add-registry"
          type="submit"
          class="btn"
          :disabled="!newRegistryUrl.trim() || addingRegistry"
        >
          {{ addingRegistry ? '添加中...' : '添加源' }}
        </button>
      </form>

      <p v-if="registries.length === 0" class="loading-text">尚未添加第三方商店源。</p>

      <div v-for="reg in registries" :key="reg.url" class="registry-block">
        <div class="registry-meta-bar">
          <div class="registry-name-wrap">
            <strong>{{ loadedRegistries[reg.url]?.index?.name || '商店源' }}</strong>
            <code class="registry-url">{{ reg.url }}</code>
            <span v-if="loadedRegistries[reg.url]?.fromCache" class="badge badge-warning">
              离线缓存索引
            </span>
          </div>
          <button
            type="button"
            class="btn btn-sm btn-ghost"
            @click="handleRemoveRegistry(reg.url)"
          >
            移除源
          </button>
        </div>

        <p v-if="loadedRegistries[reg.url]?.error" class="registry-warn">
          {{ loadedRegistries[reg.url]?.error }}
        </p>

        <div
          v-if="loadedRegistries[reg.url]?.loading && !loadedRegistries[reg.url]?.index"
          class="loading-text"
        >
          正在加载商店应用列表...
        </div>

        <div v-else-if="loadedRegistries[reg.url]?.index?.apps.length" class="store-grid">
          <article
            v-for="entry in loadedRegistries[reg.url]?.index?.apps"
            :key="entry.id"
            class="store-app-card"
            :data-store-app-id="entry.id"
          >
            <div class="store-app-top">
              <AppIcon
                :src="entry.iconUrl"
                :name="entry.name"
                :theme-color="entry.themeColor"
                :size="46"
              />
              <div class="store-app-info">
                <div class="store-title-row">
                  <h3 class="store-app-title">{{ entry.name }}</h3>
                  <span class="version-pill">v{{ entry.version }}</span>
                </div>
                <p class="store-app-desc">{{ entry.description }}</p>
              </div>
            </div>

            <div class="store-app-footer">
              <div class="tag-list">
                <span v-for="tag in entry.tags ?? []" :key="tag" class="tag">{{ tag }}</span>
              </div>

              <div class="store-app-cta">
                <button
                  v-if="getEntryState(entry) !== 'install'"
                  :id="`btn-store-open-${entry.id}`"
                  type="button"
                  class="btn btn-sm"
                  @click="openInstalledEntry(entry)"
                >
                  打开
                </button>
                <button
                  v-if="getEntryState(entry) !== 'installed'"
                  :id="`btn-store-install-${entry.id}`"
                  type="button"
                  class="btn btn-sm btn-primary"
                  :disabled="Boolean(installingKey)"
                  @click="handleInstallFromUrl(entry.packageUrl ?? entry.manifestUrl, `store:${entry.id}`)"
                >
                  {{
                    installingKey === `store:${entry.id}`
                      ? '缓存中...'
                      : getEntryState(entry) === 'update'
                        ? '更新'
                        : '安装'
                  }}
                </button>
              </div>
            </div>
          </article>
        </div>
      </div>
    </div>

    <div v-show="activeStoreTab === 'manual'" class="manual-options">
            <article class="manual-option-card">
              <span class="manual-option-icon" aria-hidden="true">
                <svg
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <path d="M12 3v12M7 10l5 5 5-5M5 21h14" />
                </svg>
              </span>
              <div class="manual-option-copy">
                <h3>从 URL / ZIP 安装应用</h3>
                <p>
                  输入应用地址、mortix-manifest.json 或 .zip 压缩包地址，或导入本地 .zip 压缩包离线安装，无需经过应用中心。
                </p>
              </div>
              <button
                id="btn-open-manual-install"
                type="button"
                class="btn btn-primary"
                @click="openManualInstall"
              >
                从 URL / ZIP 安装
              </button>
            </article>

            <article class="manual-option-card">
              <span class="manual-option-icon" aria-hidden="true">
                <svg
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <circle cx="12" cy="12" r="9" />
                  <path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" />
                </svg>
              </span>
              <div class="manual-option-copy">
                <h3>添加在线网址应用</h3>
                <p>
                  把一个现成网站作为 iframe 子应用嵌入 Mortix，不缓存离线资源，需要联网使用，也无法安装到桌面。
                </p>
              </div>
              <button
                id="btn-open-web-app"
                type="button"
                class="btn"
                @click="openWebAppModal"
              >
                添加网址应用
              </button>
            </article>
          </div>
        </div>
      </div>
    </div>

    <Teleport to="body">
      <div
        v-if="showManualInstall"
        class="manual-modal-overlay"
        @click.self="closeManualInstall"
      >
        <div
          class="manual-modal surface-card"
          role="dialog"
          aria-modal="true"
          aria-label="从远程 URL 或 ZIP 安装应用"
        >
          <div class="panel-head">
            <div>
              <h2 class="panel-title">从远程 URL 或 ZIP 安装应用</h2>
              <p class="panel-sub">输入应用地址、mortix-manifest.json 或 .zip 压缩包地址，或导入本地 .zip。</p>
            </div>
            <button
              id="btn-close-manual-install"
              type="button"
              class="mortix-modal-close"
              :disabled="previewLoading || Boolean(installingKey)"
              aria-label="关闭"
              @click="closeManualInstall"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
              >
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
              关闭
            </button>
          </div>

          <form class="url-form" @submit.prevent="handlePreview">
            <input
              id="input-remote-url"
              v-model="remoteUrl"
              type="url"
              class="input url-input"
              placeholder="输入应用地址、mortix-manifest.json 或 .zip 压缩包 URL"
              required
            />
            <button
              id="btn-preview-url"
              type="submit"
              class="btn"
              :disabled="previewLoading || Boolean(installingKey)"
            >
              {{ previewLoading ? '解析中...' : '解析清单' }}
            </button>
            <button
              id="btn-direct-install"
              type="button"
              class="btn btn-primary"
              :disabled="!remoteUrl.trim() || previewLoading || Boolean(installingKey)"
              @click="handleInstallFromUrl(remoteUrl, 'manual')"
            >
              {{ installingKey === 'manual' ? '安装中...' : '直接安装' }}
            </button>
          </form>

          <div
            class="zip-dropzone"
            :class="{ active: dragOverZip, disabled: previewLoading || Boolean(installingKey) }"
            @dragover.prevent="dragOverZip = true"
            @dragleave.prevent="dragOverZip = false"
            @drop.prevent="handleZipDrop"
          >
            <input
              id="input-local-zip"
              ref="zipFileInput"
              type="file"
              accept=".zip,application/zip,application/x-zip-compressed"
              hidden
              @change="handleZipFileChange"
            />
            <span class="zip-drop-text">
              或直接拖入 / 选择本地 <code>.zip</code> 应用压缩包离线导入（无需 CORS）
            </span>
            <button
              id="btn-import-local-zip"
              type="button"
              class="btn btn-sm"
              :disabled="previewLoading || Boolean(installingKey)"
              @click="triggerZipPicker"
            >
              导入本地 .zip
            </button>
          </div>

          <p v-if="previewError" class="error-banner">{{ previewError }}</p>

          <div v-if="installingKey === 'manual' && progress" class="progress-box">
            <div class="progress-meta">
              <span>{{ progressStatusText }}</span>
              <span>{{ progressRightLabel }}</span>
            </div>
            <div class="progress-track">
              <div
                class="progress-fill"
                :class="{
                  indeterminate:
                    progress.phase === 'downloading' &&
                    progress.currentFile === '__zip__' &&
                    progress.total <= 0,
                }"
                :style="
                  progress.phase === 'downloading' &&
                  progress.currentFile === '__zip__' &&
                  progress.total <= 0
                    ? undefined
                    : { width: `${progressPercent}%` }
                "
              />
            </div>
          </div>

          <div v-if="preview" class="preview-card">
            <AppIcon
              :src="preview.iconPreviewUrl"
              :name="preview.manifest.name"
              :theme-color="preview.manifest.themeColor"
              :size="52"
            />
            <div class="preview-info">
              <div class="preview-title-row">
                <strong>{{ preview.manifest.name }}</strong>
                <span class="version-pill">v{{ preview.manifest.version }}</span>
                <span class="id-pill">{{ preview.manifest.id }}</span>
              </div>
              <p class="preview-desc">{{ preview.manifest.description }}</p>
              <div class="preview-meta">
                <span v-if="preview.sourceType === 'zip' && preview.zipBytes">
                  远程 ZIP · {{ formatBytes(preview.zipBytes) }} ·
                </span>
                <span v-else-if="preview.sourceType === 'local-zip' && preview.zipBytes">
                  本地 ZIP · {{ formatBytes(preview.zipBytes) }} ·
                </span>
                <span>共 {{ preview.manifest.files.length }} 个静态资源文件</span>
                <span v-if="preview.manifest.permissions?.length">
                  · 权限：{{ preview.manifest.permissions.join(', ') }}
                </span>
              </div>
            </div>
            <button
              id="btn-confirm-preview-install"
              type="button"
              class="btn btn-primary"
              :disabled="Boolean(installingKey)"
              @click="handleConfirmPreviewInstall"
            >
              {{
                installedMap.has(preview.manifest.id)
                  ? installedMap.get(preview.manifest.id)?.manifest.version === preview.manifest.version
                    ? '重新缓存'
                    : '更新应用'
                  : '立即安装'
              }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <Teleport to="body">
      <div
        v-if="showWebAppModal"
        class="manual-modal-overlay"
        @click.self="closeWebAppModal"
      >
        <div
          class="manual-modal surface-card"
          role="dialog"
          aria-modal="true"
          aria-label="添加在线网址应用"
        >
          <div class="panel-head">
            <div>
              <h2 class="panel-title">添加在线网址应用</h2>
              <p class="panel-sub">
                将一个现成网站作为子应用嵌入 Mortix（iframe），不缓存离线资源，也无法安装到桌面。
              </p>
            </div>
            <button
              id="btn-close-web-app"
              type="button"
              class="mortix-modal-close"
              :disabled="addingWebApp"
              aria-label="关闭"
              @click="closeWebAppModal"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
              >
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
              关闭
            </button>
          </div>

          <form class="web-app-form" @submit.prevent="handleAddWebApp">
            <div class="field">
              <label class="field-label" for="input-web-app-url">
                应用网址 <span class="required">*</span>
              </label>
              <div class="url-field-row">
                <input
                  id="input-web-app-url"
                  v-model="webAppUrl"
                  type="url"
                  class="input"
                  placeholder="https://example.com/app/"
                  required
                  @input="handleWebAppUrlInput"
                  @blur="handleWebAppUrlBlur"
                />
                <button
                  id="btn-fetch-web-app-meta"
                  type="button"
                  class="btn"
                  :disabled="fetchingMeta || !webAppUrl.trim()"
                  @click="handleFetchUrlMeta(true)"
                >
                  {{ fetchingMeta ? '获取中...' : '自动获取信息' }}
                </button>
              </div>
              <p v-if="metaHint" class="meta-hint">{{ metaHint }}</p>
              <p v-if="metaError" class="meta-warn">
                自动获取失败：{{ metaError }}（可手动填写下方信息）
              </p>
            </div>

            <div class="field-row">
              <label class="field">
                <span class="field-label">应用名称（可选）</span>
                <input
                  id="input-web-app-name"
                  v-model="webAppName"
                  type="text"
                  class="input"
                  placeholder="留空默认使用域名"
                  maxlength="60"
                />
              </label>
              <label class="field">
                <span class="field-label">图标 URL（可选）</span>
                <input
                  id="input-web-app-icon"
                  v-model="webAppIconUrl"
                  type="url"
                  class="input"
                  placeholder="默认使用网站 favicon.ico"
                />
              </label>
            </div>

            <label class="field">
              <span class="field-label">描述（可选）</span>
              <input
                id="input-web-app-desc"
                v-model="webAppDescription"
                type="text"
                class="input"
                placeholder="一句话介绍这个应用"
                maxlength="140"
              />
            </label>

            <label class="web-app-toggle">
              <input
                id="chk-web-app-open-new-window"
                v-model="webAppOpenInNewWindow"
                type="checkbox"
              />
              <span class="web-app-toggle-copy">
                <strong>默认以新窗口打开</strong>
                <span>
                  开启后，从启动台点击该应用会直接在浏览器新窗口打开目标网址，不再嵌入容器；之后也可在应用菜单中随时切换。
                </span>
              </span>
            </label>

            <p class="web-app-note">
              该应用以 iframe 方式直接加载目标网址，需要联网使用，不提供离线缓存和“安装到桌面”独立 PWA 入口。若目标网站通过 X-Frame-Options 或 CSP frame-ancestors 禁止嵌入，容器内可能显示空白，可使用“新窗口打开”或勾选上方默认新窗口打开。
            </p>

            <p v-if="webAppError" class="error-banner">{{ webAppError }}</p>

            <div class="web-app-actions">
              <button
                type="button"
                class="btn"
                :disabled="addingWebApp"
                @click="closeWebAppModal"
              >
                取消
              </button>
              <button
                id="btn-confirm-add-web-app"
                type="submit"
                class="btn btn-primary"
                :disabled="!webAppUrl.trim() || addingWebApp"
              >
                {{ addingWebApp ? '添加中...' : '添加应用' }}
              </button>
            </div>
          </form>
        </div>
      </div>
    </Teleport>
  </Teleport>
</template>

<style scoped>
.discover-modal {
  width: min(980px, 100%);
}

.discover-tabs {
  display: flex;
  gap: 4px;
  padding: 0 20px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-surface);
  flex-shrink: 0;
  overflow-x: auto;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.discover-tabs::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}

.discover-tab {
  position: relative;
  border: none;
  background: transparent;
  padding: 9px 12px 10px;
  font-size: 13px;
  font-weight: 550;
  color: var(--text-secondary);
  border-radius: 8px 8px 0 0;
  white-space: nowrap;
  transition: background-color 140ms ease, color 140ms ease;
}

.discover-tab:hover {
  color: var(--text-primary);
  background: var(--bg-subtle);
}

.discover-tab.active {
  color: var(--accent);
}

.discover-tab.active::after {
  content: '';
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: -1px;
  height: 2px;
  border-radius: 2px;
  background: var(--accent);
}

.discover-body {
  padding: 18px 20px 22px;
}

.manual-options {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.manual-option-card {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-canvas);
}

.manual-option-icon {
  width: 40px;
  height: 40px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  background: var(--accent-soft);
  color: var(--accent);
  flex-shrink: 0;
}

.manual-option-copy {
  flex: 1 1 240px;
  min-width: 0;
}

.manual-option-copy h3 {
  margin: 0 0 4px;
  font-size: 15px;
  font-weight: 650;
}

.manual-option-copy p {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--text-secondary);
}

.manual-modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 85;
  padding: calc(14px + env(safe-area-inset-top, 0px))
    max(14px, env(safe-area-inset-right, 0px))
    calc(14px + env(safe-area-inset-bottom, 0px))
    max(14px, env(safe-area-inset-left, 0px));
  background: rgba(15, 23, 42, 0.48);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
}

.manual-modal {
  position: relative;
  width: min(640px, 100%);
  max-height: 100%;
  overflow: auto;
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--bg-surface);
  box-shadow: var(--shadow-lg);
}

.manual-modal .panel-head {
  flex-wrap: nowrap;
  align-items: flex-start;
  gap: 12px;
}

.manual-modal .panel-head > div {
  flex: 1 1 auto;
  min-width: 0;
}

.manual-modal .panel-head > button {
  flex-shrink: 0;
}

.web-app-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.field-row .field {
  flex: 1 1 220px;
}

.field-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.url-field-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.url-field-row .input {
  flex: 1;
  min-width: min(100%, 240px);
}

.url-field-row .btn {
  flex-shrink: 0;
}

.meta-hint {
  margin: 0;
  font-size: 12px;
  color: var(--success);
}

.meta-warn {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--warning);
}

.required {
  color: var(--danger);
}

.field-row {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

.web-app-toggle {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-canvas);
  cursor: pointer;
}

.web-app-toggle input {
  margin: 2px 0 0;
  flex-shrink: 0;
}

.web-app-toggle-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  font-size: 13px;
  color: var(--text-primary);
}

.web-app-toggle-copy strong {
  font-weight: 600;
}

.web-app-toggle-copy span {
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
}

.web-app-note {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.55;
}

.web-app-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}

.panel-card {
  min-width: 0;
  max-width: 100%;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.panel-title {
  margin: 0;
  font-size: 17px;
  font-weight: 650;
}

.panel-sub {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.url-form,
.registry-add-form {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.url-input,
.registry-add-form .input {
  flex: 1;
  min-width: min(100%, 240px);
}

.zip-dropzone {
  min-width: 0;
  max-width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px dashed var(--border-strong);
  background: var(--bg-subtle);
  transition: border-color 140ms ease, background-color 140ms ease;
}

.zip-dropzone.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.zip-dropzone.disabled {
  opacity: 0.6;
}

.zip-drop-text {
  min-width: 0;
  flex: 1 1 220px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.zip-drop-text code {
  font-family: var(--font-mono);
  font-size: 11px;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  color: var(--text-primary);
}

.error-banner {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 13px;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.progress-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.progress-meta {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--text-secondary);
}

.progress-track {
  height: 6px;
  border-radius: 999px;
  background: var(--bg-subtle);
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  background: var(--accent);
  transition: width 150ms ease;
}

.progress-fill.indeterminate {
  width: 45%;
  animation: progress-indeterminate 1.1s ease-in-out infinite;
}

@keyframes progress-indeterminate {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(240%);
  }
}

.preview-card {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  flex-wrap: wrap;
}

.preview-info {
  flex: 1;
  min-width: min(100%, 200px);
  overflow-wrap: anywhere;
  word-break: break-word;
}

.preview-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 4px;
}

.version-pill,
.id-pill {
  font-family: var(--font-mono);
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 6px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  color: var(--text-secondary);
}

.preview-desc {
  margin: 0 0 4px;
  font-size: 13px;
  color: var(--text-secondary);
}

.preview-meta {
  font-size: 12px;
  color: var(--text-muted);
}

.registry-block {
  min-width: 0;
  max-width: 100%;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}

.registry-meta-bar {
  min-width: 0;
  max-width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.registry-name-wrap {
  min-width: 0;
  max-width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 14px;
}

.registry-url {
  max-width: 100%;
  overflow-wrap: anywhere;
  word-break: break-all;
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-muted);
}

.registry-warn {
  margin: 0;
  font-size: 12px;
  color: var(--warning);
}

.loading-text {
  font-size: 13px;
  color: var(--text-muted);
  padding: 8px 0;
}

.store-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 290px), 1fr));
  gap: 12px;
}

.store-app-card {
  min-width: 0;
  max-width: 100%;
  padding: 15px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg-canvas);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 12px;
}

.store-app-top {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}

.store-app-info {
  min-width: 0;
  flex: 1;
}

.store-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 4px;
}

.store-app-title {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
}

.store-app-desc {
  margin: 0;
  font-size: 13px;
  line-height: 1.45;
  color: var(--text-secondary);
}

.store-app-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.tag-list {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}

.store-app-cta {
  display: flex;
  align-items: center;
  gap: 6px;
}

.tag {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  color: var(--text-muted);
}

.cloud-head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.cloud-user-tag {
  font-size: 12px;
  font-weight: 600;
  color: var(--success);
  background: var(--success-soft);
  padding: 4px 9px;
  border-radius: 999px;
}

.cloud-empty {
  padding: 18px;
  border-radius: var(--radius-sm);
  border: 1px dashed var(--border);
  background: var(--bg-subtle);
  font-size: 13px;
  color: var(--text-secondary);
  text-align: center;
}

.visibility-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid var(--border);
}

.visibility-public {
  color: var(--success);
  background: var(--success-soft);
  border-color: color-mix(in srgb, var(--success) 30%, var(--border));
}

.visibility-builtin {
  color: var(--accent);
  background: var(--accent-soft);
  border-color: color-mix(in srgb, var(--accent) 30%, var(--border));
}

.visibility-protected {
  color: var(--warning);
  background: var(--warning-soft);
  border-color: color-mix(in srgb, var(--warning) 30%, var(--border));
}

.visibility-private {
  color: var(--danger);
  background: var(--danger-soft);
  border-color: color-mix(in srgb, var(--danger) 30%, var(--border));
}

.installed-tag {
  font-size: 12px;
  font-weight: 600;
  color: var(--success);
}

.cloud-lock-hint {
  margin: 0;
  font-size: 12px;
  color: var(--warning);
  line-height: 1.45;
}

@media (max-width: 640px) {
  .discover-head {
    padding: 15px 15px 12px;
  }

  .discover-tabs {
    padding: 0 12px;
  }

  .discover-body {
    padding: 14px 15px 18px;
  }

  .manual-option-card .btn {
    width: 100%;
    height: 38px;
  }

  .field-row {
    flex-direction: column;
  }

  .field-row .field {
    flex: 0 0 auto;
  }

  .url-field-row .btn {
    flex: 1;
    height: 38px;
  }

  .web-app-actions .btn {
    flex: 1;
    height: 38px;
  }

  .url-form .input,
  .registry-add-form .input {
    flex: 1 1 100%;
  }

  .url-form .btn,
  .registry-add-form .btn {
    flex: 1;
    height: 38px;
  }

  .zip-dropzone .btn {
    width: 100%;
    height: 36px;
  }

  .preview-card .btn {
    width: 100%;
    height: 38px;
  }
}
</style>
