import {
  guessMimeType,
  isZipUrl,
  MORTIX_APP_CACHE_PREFIX,
  normalizeManifestUrl,
  resolveRelativeUrl,
  validateAppManifest,
  type InstalledAppRecord,
  type InstallSourceType,
  type MortixAppManifest,
} from '@mortix/sdk'
import { isIframeApp } from './app-mode.js'
import { assertAppHostCompatible, checkAppHostCompatibility } from './app-compat.js'
import { formatCacheStorageError } from './cache-errors.js'
import { MORTIX_APP_META_FILE } from '../sw/virtual-host.js'
import {
  extractMortixZipAssets,
  inspectMortixZip,
  isZipBytes,
  MAX_ZIP_ARCHIVE_BYTES,
  type PreparedZipPackage,
} from './zip.js'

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

export interface DownloadedAsset {
  relPath: string
  buffer: ArrayBuffer
  contentType: string
}

export interface AppUpdateCheckResult {
  hasUpdate: boolean
  currentVersion: string
  latestVersion: string
  manifestUrl: string
  manifest: MortixAppManifest
  zipPackage?: PreparedZipPackage
  forceUpdate: boolean
  hostCompatible: boolean
  hostVersion: string
  requiredHostVersion?: string
  hostCompatibilityMessage?: string
}

export interface FetchManifestPreviewOptions {
  forceZip?: boolean
  onDownloadProgress?: (loaded: number, total: number) => void
  fallbackIconUrl?: string
}

export interface CommitAppAssetsParams {
  cacheStorage: CacheStorage
  manifest: MortixAppManifest
  assets: DownloadedAsset[]
  sourceUrl: string
  sourceType: InstallSourceType
  routeBase: string
  existingRecord?: InstalledAppRecord
  generatedIcons?: InstalledAppRecord['generatedIcons']
  persistRecord: (record: InstalledAppRecord) => Promise<void>
  onProgress?: (progress: InstallProgress) => void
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

async function buildZipPreview(
  buffer: ArrayBuffer,
  sourceUrl: string,
  fallbackIconUrl: string,
): Promise<ManifestPreview> {
  const zipPackage = await inspectMortixZip(buffer, fallbackIconUrl)
  return {
    manifestUrl: sourceUrl,
    manifest: zipPackage.manifest,
    iconPreviewUrl: zipPackage.iconPreviewUrl,
    sourceType: 'zip',
    zipPackage,
    zipBytes: zipPackage.zipBytes,
  }
}

function buildManifestPreview(
  manifestUrl: string,
  json: unknown,
  fallbackIconUrl: string,
): ManifestPreview {
  const manifest = validateAppManifest(json)
  const firstIcon = manifest.icons[0]
  const iconPreviewUrl = firstIcon
    ? resolveRelativeUrl(manifestUrl, firstIcon.src)
    : fallbackIconUrl
  return {
    manifestUrl,
    manifest,
    iconPreviewUrl,
    sourceType: 'manifest',
  }
}

export async function fetchManifestPreview(
  rawUrl: string,
  options?: FetchManifestPreviewOptions,
): Promise<ManifestPreview> {
  const fallbackIconUrl = options?.fallbackIconUrl ?? 'icons/icon-192.png'
  const parsedRaw = cleanRemoteUrl(rawUrl)
  const cleanedRawUrl = parsedRaw.toString()

  if (options?.forceZip || isZipUrl(cleanedRawUrl)) {
    const buffer = await fetchZipBuffer(cleanedRawUrl, options?.onDownloadProgress)
    return buildZipPreview(buffer, cleanedRawUrl, fallbackIconUrl)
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
            return await buildZipPreview(probeBuf, cleanedRawUrl, fallbackIconUrl)
          }
          try {
            const json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(probeBuf)) as unknown
            return buildManifestPreview(cleanedRawUrl, json, fallbackIconUrl)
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
    return buildZipPreview(buffer, manifestUrl, fallbackIconUrl)
  }

  const buf = await response.arrayBuffer()
  if (isZipBytes(buf)) {
    return buildZipPreview(buf, manifestUrl, fallbackIconUrl)
  }

  let json: unknown
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf))
  } catch {
    throw new Error(`清单文件不是有效的 JSON：${manifestUrl}`)
  }

  return buildManifestPreview(manifestUrl, json, fallbackIconUrl)
}

export async function checkAppUpdateForRecord(
  app: InstalledAppRecord,
  options?: { sourceUrl?: string; fallbackIconUrl?: string; hostVersion?: string },
): Promise<AppUpdateCheckResult> {
  if (isIframeApp(app)) {
    throw new Error('该应用为在线网址应用，直接访问目标网址，无需检查更新')
  }
  if (
    app.sourceType === 'local-zip' ||
    app.sourceUrl.startsWith('local-zip://') ||
    !app.sourceUrl
  ) {
    throw new Error('该应用由本地 ZIP 导入，请通过「添加应用 → 手动安装 → 从 URL / ZIP 安装」导入新版 ZIP')
  }

  const sourceUrl = options?.sourceUrl ?? app.sourceUrl
  const preview = await fetchManifestPreview(sourceUrl, {
    forceZip: app.sourceType === 'zip',
    fallbackIconUrl: options?.fallbackIconUrl,
  })
  if (preview.manifest.id !== app.id) {
    throw new Error(`远程清单 ID (${preview.manifest.id}) 与已安装应用 (${app.id}) 不匹配`)
  }
  const compatibility = checkAppHostCompatibility(preview.manifest, options?.hostVersion)
  const result: AppUpdateCheckResult = {
    hasUpdate: preview.manifest.version !== app.manifest.version,
    currentVersion: app.manifest.version,
    latestVersion: preview.manifest.version,
    manifestUrl: preview.manifestUrl,
    manifest: preview.manifest,
    forceUpdate: preview.manifest.forceUpdate === true,
    hostCompatible: compatibility.ok,
    hostVersion: compatibility.hostVersion,
  }
  if (compatibility.minHostVersion) {
    result.requiredHostVersion = compatibility.minHostVersion
  }
  if (compatibility.message) {
    result.hostCompatibilityMessage = compatibility.message
  }
  if (preview.zipPackage) {
    result.zipPackage = preview.zipPackage
  }
  return result
}

export async function downloadManifestAssets(
  manifest: MortixAppManifest,
  manifestUrl: string,
  onProgress?: (progress: InstallProgress) => void,
): Promise<DownloadedAsset[]> {
  const fileSet = new Set<string>(manifest.files)
  fileSet.add(manifest.entry)
  for (const icon of manifest.icons) {
    fileSet.add(icon.src)
  }
  const relPaths = Array.from(fileSet)

  let loadedCount = 0
  const totalCount = relPaths.length
  onProgress?.({ phase: 'downloading', loaded: 0, total: totalCount })

  return downloadInBatches(relPaths, 6, async (relPath): Promise<DownloadedAsset> => {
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

export async function commitAppAssets(params: CommitAppAssetsParams): Promise<InstalledAppRecord> {
  const { cacheStorage, manifest, sourceUrl, sourceType, routeBase, onProgress } = params
  assertAppHostCompatible(manifest)
  const downloaded = [...params.assets]
  const totalCount = downloaded.length
  const totalBytes = downloaded.reduce((sum, asset) => sum + asset.buffer.byteLength, 0)
  const existing = params.existingRecord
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
    generatedIcons: params.generatedIcons,
  }

  onProgress?.({ phase: 'caching', loaded: totalCount, total: totalCount })

  const cacheName = `${MORTIX_APP_CACHE_PREFIX}${manifest.id}`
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
    if (record.generatedIcons?.icon192) {
      expectedPaths.add(`${routeBase}${record.generatedIcons.icon192}`)
    }
    if (record.generatedIcons?.icon512) {
      expectedPaths.add(`${routeBase}${record.generatedIcons.icon512}`)
    }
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
  await params.persistRecord(record)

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

export async function extractPackageAssets(
  zipPackage: PreparedZipPackage,
  onProgress?: (progress: InstallProgress) => void,
): Promise<DownloadedAsset[]> {
  const totalCount = zipPackage.requiredFiles.length
  onProgress?.({ phase: 'extracting', loaded: 0, total: totalCount })
  return extractMortixZipAssets(zipPackage, (loaded, total, currentFile) => {
    onProgress?.({
      phase: 'extracting',
      loaded,
      total,
      currentFile,
    })
  })
}
