import {
  clearMortixSyncAppData,
  guessMimeType,
  idbClearApp,
  isZipUrl,
  MORTIX_APP_CACHE_PREFIX,
  normalizeManifestUrl,
  resolveRelativeUrl,
  validateAppManifest,
  type InstalledAppRecord,
  type InstallSourceType,
  type MortixAppManifest,
} from '@mortix/sdk'
import { getAppRouteBase, rebaseDeploymentUrl, withBase } from './base-url.js'
import { isIframeApp } from './app-mode.js'
import { deleteInstalledApp, getInstalledApp, putInstalledApp } from './db.js'
import { swError } from './pwa.js'
import {
  detectRuntimeCapabilities,
  formatCacheStorageError,
  getCacheStorage,
} from './runtime.js'
import {
  extractMortixZipAssets,
  inspectMortixZip,
  isZipBytes,
  MAX_ZIP_ARCHIVE_BYTES,
  type PreparedZipPackage,
} from './zip.js'
import { MORTIX_APP_META_FILE } from '../sw/virtual-host.js'

export interface ManifestPreview {
  manifestUrl: string
  manifest: MortixAppManifest
  iconPreviewUrl: string
  sourceType: InstallSourceType
  zipPackage?: PreparedZipPackage
  zipBytes?: number
}

export interface InstallProgress {
  phase: 'manifest' | 'downloading' | 'extracting' | 'caching' | 'saving' | 'done'
  loaded: number
  total: number
  currentFile?: string
}

interface DownloadedAsset {
  relPath: string
  buffer: ArrayBuffer
  contentType: string
}

export function assertInstallRuntimeReady(): CacheStorage {
  const cap = detectRuntimeCapabilities({ swError: swError.value })
  if (!cap.ok) {
    throw new Error(cap.message)
  }
  const cacheStorage = getCacheStorage()
  if (!cacheStorage) {
    throw new Error(
      '当前浏览器环境不可用 Cache Storage API，无法缓存安装应用。请确保通过 HTTPS 访问，并使用标准浏览器（非无痕模式）。',
    )
  }
  return cacheStorage
}

function cleanRemoteUrl(rawInput: string): URL {
  const raw = rawInput.trim()
  if (!raw) {
    throw new Error('请输入有效的远程应用 URL')
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`无效的 URL 格式：${raw}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`仅支持 http 或 https 协议：${url.protocol}`)
  }
  url.hash = ''
  return url
}

function isZipContentType(contentType: string | null): boolean {
  const ct = (contentType ?? '').toLowerCase()
  return ct.includes('application/zip') || ct.includes('application/x-zip')
}

async function readResponseBufferWithProgress(
  response: Response,
  onDownloadProgress?: (loaded: number, total: number) => void,
): Promise<ArrayBuffer> {
  const headerLength = Number(response.headers.get('Content-Length') || 0)
  const totalBytes = Number.isFinite(headerLength) && headerLength > 0 ? headerLength : 0
  if (totalBytes > MAX_ZIP_ARCHIVE_BYTES) {
    throw new Error(
      `ZIP 压缩包体积超过限制（最大支持 ${Math.round(MAX_ZIP_ARCHIVE_BYTES / (1024 * 1024))} MB）`,
    )
  }

  if (onDownloadProgress && response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let loaded = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value && value.byteLength > 0) {
        loaded += value.byteLength
        if (loaded > MAX_ZIP_ARCHIVE_BYTES) {
          await reader.cancel().catch(() => undefined)
          throw new Error(
            `ZIP 压缩包体积超过限制（最大支持 ${Math.round(MAX_ZIP_ARCHIVE_BYTES / (1024 * 1024))} MB）`,
          )
        }
        chunks.push(value)
        onDownloadProgress(loaded, totalBytes)
      }
    }
    const merged = new Uint8Array(loaded)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    return merged.buffer
  }

  const buffer = await response.arrayBuffer()
  if (buffer.byteLength > MAX_ZIP_ARCHIVE_BYTES) {
    throw new Error(
      `ZIP 压缩包体积超过限制（最大支持 ${Math.round(MAX_ZIP_ARCHIVE_BYTES / (1024 * 1024))} MB）`,
    )
  }
  onDownloadProgress?.(buffer.byteLength, totalBytes || buffer.byteLength)
  return buffer
}

export async function fetchZipBuffer(
  zipUrl: string,
  onDownloadProgress?: (loaded: number, total: number) => void,
): Promise<ArrayBuffer> {
  let response: Response
  try {
    response = await fetch(zipUrl, { mode: 'cors', cache: 'no-store' })
  } catch (err) {
    throw new Error(
      `无法拉取 ZIP 安装包 (${zipUrl})：${err instanceof Error ? err.message : '网络或 CORS 错误'}。如果目标服务器未开启 CORS（如部分 GitHub Release 直链），可先下载到本地后通过「导入本地 .zip」安装。`,
    )
  }

  if (!response.ok) {
    throw new Error(`下载 ZIP 安装包失败 (HTTP ${response.status})：${zipUrl}`)
  }

  return readResponseBufferWithProgress(response, onDownloadProgress)
}

async function buildZipPreview(buffer: ArrayBuffer, sourceUrl: string): Promise<ManifestPreview> {
  const zipPackage = await inspectMortixZip(buffer, withBase('icons/icon-192.png'))
  return {
    manifestUrl: sourceUrl,
    manifest: zipPackage.manifest,
    iconPreviewUrl: zipPackage.iconPreviewUrl,
    sourceType: 'zip',
    zipPackage,
    zipBytes: zipPackage.zipBytes,
  }
}

function buildManifestPreview(manifestUrl: string, json: unknown): ManifestPreview {
  const manifest = validateAppManifest(json)
  const firstIcon = manifest.icons[0]
  const iconPreviewUrl = firstIcon
    ? resolveRelativeUrl(manifestUrl, firstIcon.src)
    : withBase('icons/icon-192.png')
  return {
    manifestUrl,
    manifest,
    iconPreviewUrl,
    sourceType: 'manifest',
  }
}

export async function fetchManifestPreview(
  rawUrl: string,
  options?: {
    forceZip?: boolean
    onDownloadProgress?: (loaded: number, total: number) => void
  },
): Promise<ManifestPreview> {
  const parsedRaw = cleanRemoteUrl(rawUrl)
  const cleanedRawUrl = parsedRaw.toString()

  if (options?.forceZip || isZipUrl(cleanedRawUrl)) {
    const buffer = await fetchZipBuffer(cleanedRawUrl, options?.onDownloadProgress)
    return buildZipPreview(buffer, cleanedRawUrl)
  }

  const manifestUrl = normalizeManifestUrl(cleanedRawUrl)
  let response: Response
  try {
    response = await fetch(manifestUrl, { mode: 'cors', cache: 'no-store' })
  } catch (err) {
    throw new Error(
      `无法请求清单地址 (${manifestUrl})：${err instanceof Error ? err.message : '网络或 CORS 错误'}`,
    )
  }

  if (!response.ok) {
    // Probe raw URL as a dynamic/signed .zip download endpoint when path didn't end with '/'
    if (cleanedRawUrl !== manifestUrl && !parsedRaw.pathname.endsWith('/')) {
      try {
        const probeRes = await fetch(cleanedRawUrl, { mode: 'cors', cache: 'no-store' })
        if (probeRes.ok) {
          const probeContentType = probeRes.headers.get('Content-Type')
          const probeBuf = await readResponseBufferWithProgress(probeRes, options?.onDownloadProgress)
          if (isZipBytes(probeBuf) || isZipContentType(probeContentType)) {
            return await buildZipPreview(probeBuf, cleanedRawUrl)
          }
          try {
            const json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(probeBuf)) as unknown
            return buildManifestPreview(cleanedRawUrl, json)
          } catch {
            // Ignore non-manifest fallback response and surface original HTTP error
          }
        }
      } catch (probeErr) {
        if (
          probeErr instanceof Error &&
          (probeErr.message.includes('ZIP') || probeErr.message.includes('mortix-manifest.json'))
        ) {
          throw probeErr
        }
      }
    }

    throw new Error(`获取应用清单失败 (HTTP ${response.status})：${manifestUrl}`)
  }

  const contentType = response.headers.get('Content-Type')
  if (isZipContentType(contentType)) {
    const buffer = await readResponseBufferWithProgress(response, options?.onDownloadProgress)
    return buildZipPreview(buffer, manifestUrl)
  }

  const buf = await response.arrayBuffer()
  if (isZipBytes(buf)) {
    return buildZipPreview(buf, manifestUrl)
  }

  let json: unknown
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf))
  } catch {
    throw new Error(`清单文件不是有效的 JSON：${manifestUrl}`)
  }

  return buildManifestPreview(manifestUrl, json)
}

export async function previewZipFile(file: File): Promise<ManifestPreview> {
  if (file.size > MAX_ZIP_ARCHIVE_BYTES) {
    throw new Error(
      `ZIP 压缩包体积超过限制（最大支持 ${Math.round(MAX_ZIP_ARCHIVE_BYTES / (1024 * 1024))} MB）`,
    )
  }
  const buffer = await file.arrayBuffer()
  const zipPackage = await inspectMortixZip(buffer, withBase('icons/icon-192.png'))
  return {
    manifestUrl: `local-zip://${encodeURIComponent(file.name)}`,
    manifest: zipPackage.manifest,
    iconPreviewUrl: zipPackage.iconPreviewUrl,
    sourceType: 'local-zip',
    zipPackage,
    zipBytes: zipPackage.zipBytes,
  }
}

async function renderFallbackPngIcon(
  size: number,
  manifest: MortixAppManifest,
  svgAsset?: DownloadedAsset,
): Promise<ArrayBuffer | null> {
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  if (svgAsset) {
    try {
      const blob = new Blob([svgAsset.buffer], { type: 'image/svg+xml' })
      const url = URL.createObjectURL(blob)
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image()
          el.onload = () => resolve(el)
          el.onerror = () => reject(new Error('SVG 渲染失败'))
          el.src = url
        })
        ctx.drawImage(img, 0, 0, size, size)
        const outBlob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, 'image/png'),
        )
        if (outBlob) {
          return await outBlob.arrayBuffer()
        }
      } finally {
        URL.revokeObjectURL(url)
      }
    } catch {
      // Fall through to monogram tile
    }
  }

  const bg = manifest.themeColor || '#18181b'
  const r = Math.round(size * 0.22)
  ctx.fillStyle = bg
  ctx.beginPath()
  ctx.roundRect(0, 0, size, size, r)
  ctx.fill()

  const label = (manifest.shortName || manifest.name).trim().slice(0, 1).toUpperCase() || 'M'
  ctx.fillStyle = '#ffffff'
  ctx.font = `600 ${Math.round(size * 0.44)}px system-ui, -apple-system, sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, size / 2, size / 2 + size * 0.02)

  const outBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  return outBlob ? await outBlob.arrayBuffer() : null
}

async function downloadInBatches<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let index = 0

  async function next(): Promise<void> {
    while (index < items.length) {
      const current = index++
      const item = items[current]
      if (item !== undefined) {
        results[current] = await worker(item)
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => next())
  await Promise.all(workers)
  return results
}

async function commitAppAssets(params: {
  cacheStorage: CacheStorage
  manifest: MortixAppManifest
  assets: DownloadedAsset[]
  sourceUrl: string
  sourceType: InstallSourceType
  onProgress?: (progress: InstallProgress) => void
}): Promise<InstalledAppRecord> {
  const { cacheStorage, manifest, sourceUrl, sourceType, onProgress } = params
  const downloaded = [...params.assets]
  const totalCount = downloaded.length

  // Ensure valid PNG icons exist for Chromium/iOS PWA installability
  const has192Png = manifest.icons.some(
    (i) => (i.type === 'image/png' || i.src.toLowerCase().endsWith('.png')) && i.sizes.includes('192'),
  )
  const has512Png = manifest.icons.some(
    (i) => (i.type === 'image/png' || i.src.toLowerCase().endsWith('.png')) && i.sizes.includes('512'),
  )
  const svgAsset = downloaded.find((d) => d.relPath.toLowerCase().endsWith('.svg'))
  const generatedIcons: InstalledAppRecord['generatedIcons'] = {}

  if (!has192Png) {
    const png192 = await renderFallbackPngIcon(192, manifest, svgAsset)
    if (png192) {
      const rel = '_mortix_icon_192.png'
      downloaded.push({ relPath: rel, buffer: png192, contentType: 'image/png' })
      generatedIcons.icon192 = rel
    }
  }
  if (!has512Png) {
    const png512 = await renderFallbackPngIcon(512, manifest, svgAsset)
    if (png512) {
      const rel = '_mortix_icon_512.png'
      downloaded.push({ relPath: rel, buffer: png512, contentType: 'image/png' })
      generatedIcons.icon512 = rel
    }
  }

  const totalBytes = downloaded.reduce((sum, asset) => sum + asset.buffer.byteLength, 0)
  const existing = await getInstalledApp(manifest.id)
  const now = Date.now()
  const record: InstalledAppRecord = {
    id: manifest.id,
    // 预览数据可能来自 Vue 响应式状态（Proxy），无法被 IndexedDB 结构化克隆
    manifest: JSON.parse(JSON.stringify(manifest)) as MortixAppManifest,
    sourceUrl,
    sourceType,
    installedAt: existing?.installedAt ?? now,
    updatedAt: now,
    totalBytes,
    generatedIcons:
      generatedIcons.icon192 || generatedIcons.icon512 ? generatedIcons : undefined,
  }

  onProgress?.({ phase: 'caching', loaded: totalCount, total: totalCount })

  const cacheName = `${MORTIX_APP_CACHE_PREFIX}${manifest.id}`
  const routeBase = getAppRouteBase(manifest.id)
  const expectedPaths = new Set<string>()
  let cache: Cache

  try {
    cache = await cacheStorage.open(cacheName)

    const putAsset = async (asset: DownloadedAsset) => {
      const cacheKey = `${routeBase}${asset.relPath}`
      expectedPaths.add(cacheKey)
      const res = new Response(asset.buffer, {
        status: 200,
        headers: {
          'Content-Type': asset.contentType,
          'Content-Length': String(asset.buffer.byteLength),
        },
      })
      await cache.put(cacheKey, res)
    }

    const nonEntryAssets = downloaded.filter((a) => a.relPath !== manifest.entry)
    const entryAssets = downloaded.filter((a) => a.relPath === manifest.entry)

    await Promise.all(nonEntryAssets.map(putAsset))

    const metaKey = `${routeBase}${MORTIX_APP_META_FILE}`
    expectedPaths.add(metaKey)
    const metaJson = JSON.stringify(record)
    const metaRes = new Response(metaJson, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': String(new TextEncoder().encode(metaJson).byteLength),
      },
    })

    await Promise.all([
      ...entryAssets.map(putAsset),
      cache.put(metaKey, metaRes),
    ])
  } catch (err) {
    throw formatCacheStorageError(err)
  }

  onProgress?.({ phase: 'saving', loaded: totalCount, total: totalCount })
  await putInstalledApp(record)

  // Prune obsolete assets only after new assets and metadata are safely committed
  try {
    const cachedRequests = await cache.keys()
    await Promise.all(
      cachedRequests.map((req) => {
        let pathname = req.url
        try {
          pathname = new URL(req.url, 'http://localhost').pathname
        } catch {
          pathname = req.url.split('?')[0]?.split('#')[0] ?? req.url
        }
        if (!expectedPaths.has(pathname)) {
          return cache.delete(req)
        }
        return Promise.resolve(false)
      }),
    )
  } catch {
    // Best-effort cleanup; ignore pruning errors once update succeeded
  }

  onProgress?.({ phase: 'done', loaded: totalCount, total: totalCount })
  return record
}

export async function installFromZipPackage(
  zipPackage: PreparedZipPackage,
  options: {
    sourceUrl: string
    sourceType: 'zip' | 'local-zip'
    onProgress?: (progress: InstallProgress) => void
  },
): Promise<InstalledAppRecord> {
  const cacheStorage = assertInstallRuntimeReady()
  const totalCount = zipPackage.requiredFiles.length
  options.onProgress?.({ phase: 'extracting', loaded: 0, total: totalCount })

  const assets = await extractMortixZipAssets(zipPackage, (loaded, total, currentFile) => {
    options.onProgress?.({
      phase: 'extracting',
      loaded,
      total,
      currentFile,
    })
  })

  return commitAppAssets({
    cacheStorage,
    manifest: zipPackage.manifest,
    assets,
    sourceUrl: options.sourceUrl,
    sourceType: options.sourceType,
    onProgress: options.onProgress,
  })
}

export async function installFromZipFile(
  file: File,
  onProgress?: (progress: InstallProgress) => void,
): Promise<InstalledAppRecord> {
  assertInstallRuntimeReady()
  onProgress?.({ phase: 'manifest', loaded: 0, total: 1 })
  const preview = await previewZipFile(file)
  if (!preview.zipPackage) {
    throw new Error('无法解析本地 ZIP 应用包')
  }
  return installFromZipPackage(preview.zipPackage, {
    sourceUrl: preview.manifestUrl,
    sourceType: 'local-zip',
    onProgress,
  })
}

export async function installOrUpdateApp(
  rawUrl: string,
  onProgress?: (progress: InstallProgress) => void,
  options?: {
    preloadedZip?: PreparedZipPackage
    forceZip?: boolean
  },
): Promise<InstalledAppRecord> {
  const cacheStorage = assertInstallRuntimeReady()

  if (options?.preloadedZip) {
    return installFromZipPackage(options.preloadedZip, {
      sourceUrl: rawUrl,
      sourceType: 'zip',
      onProgress,
    })
  }

  onProgress?.({ phase: 'manifest', loaded: 0, total: 1 })
  const preview = await fetchManifestPreview(rawUrl, {
    forceZip: options?.forceZip,
    onDownloadProgress: (loaded, total) => {
      onProgress?.({
        phase: 'downloading',
        loaded,
        total,
        currentFile: '__zip__',
      })
    },
  })

  if (preview.sourceType === 'zip' && preview.zipPackage) {
    return installFromZipPackage(preview.zipPackage, {
      sourceUrl: preview.manifestUrl,
      sourceType: 'zip',
      onProgress,
    })
  }

  const { manifestUrl, manifest } = preview
  const fileSet = new Set<string>(manifest.files)
  fileSet.add(manifest.entry)
  for (const icon of manifest.icons) {
    fileSet.add(icon.src)
  }
  const relPaths = Array.from(fileSet)

  let loadedCount = 0
  const totalCount = relPaths.length
  onProgress?.({ phase: 'downloading', loaded: 0, total: totalCount })

  const downloaded = await downloadInBatches(relPaths, 6, async (relPath): Promise<DownloadedAsset> => {
    const assetUrl = resolveRelativeUrl(manifestUrl, relPath)
    let res: Response
    try {
      res = await fetch(assetUrl, { mode: 'cors', cache: 'no-store' })
    } catch (err) {
      throw new Error(
        `下载资源 ${relPath} 失败：${err instanceof Error ? err.message : '网络错误'}`,
      )
    }
    if (!res.ok) {
      throw new Error(`下载资源 ${relPath} 失败 (HTTP ${res.status})`)
    }
    const buffer = await res.arrayBuffer()
    const contentType = guessMimeType(relPath, res.headers.get('Content-Type'))
    loadedCount++
    onProgress?.({
      phase: 'downloading',
      loaded: loadedCount,
      total: totalCount,
      currentFile: relPath,
    })
    return { relPath, buffer, contentType }
  })

  return commitAppAssets({
    cacheStorage,
    manifest,
    assets: downloaded,
    sourceUrl: manifestUrl,
    sourceType: 'manifest',
    onProgress,
  })
}

export interface AppUpdateCheckResult {
  hasUpdate: boolean
  currentVersion: string
  latestVersion: string
  manifestUrl: string
  manifest: MortixAppManifest
  zipPackage?: PreparedZipPackage
}

export interface AppUpdateState {
  status: 'checking' | 'available' | 'latest' | 'error'
  latestVersion?: string
  manifestUrl?: string
  latestManifest?: MortixAppManifest
  zipPackage?: PreparedZipPackage
  error?: string
}

export async function checkAppUpdate(app: InstalledAppRecord): Promise<AppUpdateCheckResult> {
  if (isIframeApp(app)) {
    throw new Error('该应用为在线网址应用，直接访问目标网址，无需检查更新')
  }
  if (
    app.sourceType === 'local-zip' ||
    app.sourceUrl.startsWith('local-zip://') ||
    !app.sourceUrl
  ) {
    throw new Error('该应用由本地 ZIP 导入，请通过「发现与安装 → 导入本地 .zip」安装新版本')
  }

  const sourceUrl = rebaseDeploymentUrl(app.sourceUrl) ?? app.sourceUrl
  const preview = await fetchManifestPreview(sourceUrl, {
    forceZip: app.sourceType === 'zip',
  })
  if (preview.manifest.id !== app.id) {
    throw new Error(`远程清单 ID (${preview.manifest.id}) 与已安装应用 (${app.id}) 不匹配`)
  }
  const result: AppUpdateCheckResult = {
    hasUpdate: preview.manifest.version !== app.manifest.version,
    currentVersion: app.manifest.version,
    latestVersion: preview.manifest.version,
    manifestUrl: preview.manifestUrl,
    manifest: preview.manifest,
  }
  if (preview.zipPackage) {
    result.zipPackage = preview.zipPackage
  }
  return result
}

export async function deleteAppCacheBestEffort(
  appId: string,
  timeoutMs = 5000,
): Promise<void> {
  const cacheStorage = getCacheStorage()
  if (!cacheStorage) return

  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const deletion = cacheStorage
      .delete(`${MORTIX_APP_CACHE_PREFIX}${appId}`)
      .then(() => undefined)
      .catch(() => undefined)
    await Promise.race([
      deletion,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs)
      }),
    ])
  } catch {
    // Ignore cache deletion error if Cache Storage is restricted; still clean up metadata
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export async function uninstallApp(
  appId: string,
  options: { clearData: boolean },
): Promise<void> {
  await deleteAppCacheBestEffort(appId)
  await deleteInstalledApp(appId)
  if (options.clearData) {
    await idbClearApp(appId)
    await clearMortixSyncAppData(appId).catch(() => undefined)
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`
  const mb = kb / 1024
  return `${mb.toFixed(2)} MB`
}
