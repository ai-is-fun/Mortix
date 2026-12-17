import {
  guessMimeType,
  idbClearApp,
  MORTIX_APP_CACHE_PREFIX,
  normalizeManifestUrl,
  resolveRelativeUrl,
  validateAppManifest,
  type InstalledAppRecord,
  type MortixAppManifest,
} from '@mortix/sdk'
import { getAppRouteBase, withBase } from './base-url.js'
import { deleteInstalledApp, getInstalledApp, putInstalledApp } from './db.js'
import { swError } from './pwa.js'
import {
  detectRuntimeCapabilities,
  formatCacheStorageError,
  getCacheStorage,
} from './runtime.js'
import { MORTIX_APP_META_FILE } from '../sw/virtual-host.js'

export interface ManifestPreview {
  manifestUrl: string
  manifest: MortixAppManifest
  iconPreviewUrl: string
}

export interface InstallProgress {
  phase: 'manifest' | 'downloading' | 'caching' | 'saving' | 'done'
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

export async function fetchManifestPreview(rawUrl: string): Promise<ManifestPreview> {
  const manifestUrl = normalizeManifestUrl(rawUrl)
  let response: Response
  try {
    response = await fetch(manifestUrl, { mode: 'cors', cache: 'no-store' })
  } catch (err) {
    throw new Error(
      `无法请求清单地址 (${manifestUrl})：${err instanceof Error ? err.message : '网络或 CORS 错误'}`,
    )
  }

  if (!response.ok) {
    throw new Error(`获取应用清单失败 (HTTP ${response.status})：${manifestUrl}`)
  }

  let json: unknown
  try {
    json = await response.json()
  } catch {
    throw new Error(`清单文件不是有效的 JSON：${manifestUrl}`)
  }

  const manifest = validateAppManifest(json)
  const firstIcon = manifest.icons[0]
  const iconPreviewUrl = firstIcon
    ? resolveRelativeUrl(manifestUrl, firstIcon.src)
    : withBase('icons/icon-192.png')

  return { manifestUrl, manifest, iconPreviewUrl }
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

export async function installOrUpdateApp(
  rawUrl: string,
  onProgress?: (progress: InstallProgress) => void,
): Promise<InstalledAppRecord> {
  const cacheStorage = assertInstallRuntimeReady()
  onProgress?.({ phase: 'manifest', loaded: 0, total: 1 })
  const { manifestUrl, manifest } = await fetchManifestPreview(rawUrl)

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
    manifest,
    sourceUrl: manifestUrl,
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

export interface AppUpdateCheckResult {
  hasUpdate: boolean
  currentVersion: string
  latestVersion: string
  manifestUrl: string
  manifest: MortixAppManifest
}

export async function checkAppUpdate(app: InstalledAppRecord): Promise<AppUpdateCheckResult> {
  const { manifest, manifestUrl } = await fetchManifestPreview(app.sourceUrl)
  if (manifest.id !== app.id) {
    throw new Error(`远程清单 ID (${manifest.id}) 与已安装应用 (${app.id}) 不匹配`)
  }
  return {
    hasUpdate: manifest.version !== app.manifest.version,
    currentVersion: app.manifest.version,
    latestVersion: manifest.version,
    manifestUrl,
    manifest,
  }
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
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`
  const mb = kb / 1024
  return `${mb.toFixed(2)} MB`
}
