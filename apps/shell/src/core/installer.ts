import {
  clearMortixSyncAppData,
  idbClearApp,
  MORTIX_APP_CACHE_PREFIX,
  type InstalledAppRecord,
  type InstallSourceType,
  type MortixAppManifest,
} from '@mortix/sdk'
import { assertAppHostCompatible } from './app-compat.js'
import { getAppRouteBase, rebaseDeploymentUrl, withBase } from './base-url.js'
import { deleteInstalledApp, getInstalledApp, putInstalledApp } from './db.js'
import { swError } from './pwa.js'
import { detectRuntimeCapabilities, getCacheStorage } from './runtime.js'
import {
  checkAppUpdateForRecord,
  commitAppAssets as commitSharedAppAssets,
  downloadManifestAssets,
  extractPackageAssets,
  fetchManifestPreview as fetchSharedManifestPreview,
  type AppUpdateCheckResult,
  type DownloadedAsset,
  type FetchManifestPreviewOptions,
  type InstallProgress,
  type ManifestPreview,
} from './app-package.js'
import {
  inspectMortixZip,
  MAX_ZIP_ARCHIVE_BYTES,
  type PreparedZipPackage,
} from './zip.js'

export type { AppUpdateCheckResult, InstallProgress, ManifestPreview } from './app-package.js'
export { fetchZipBuffer } from './app-package.js'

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

export function fetchManifestPreview(
  rawUrl: string,
  options?: Omit<FetchManifestPreviewOptions, 'fallbackIconUrl'>,
): Promise<ManifestPreview> {
  return fetchSharedManifestPreview(rawUrl, {
    ...options,
    fallbackIconUrl: withBase('icons/icon-192.png'),
  })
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

async function prepareGeneratedIcons(
  manifest: MortixAppManifest,
  downloaded: DownloadedAsset[],
): Promise<InstalledAppRecord['generatedIcons']> {
  // Ensure valid PNG icons exist for Chromium/iOS PWA installability
  const has192Png = manifest.icons.some(
    (i) => (i.type === 'image/png' || i.src.toLowerCase().endsWith('.png')) && i.sizes.includes('192'),
  )
  const has512Png = manifest.icons.some(
    (i) => (i.type === 'image/png' || i.src.toLowerCase().endsWith('.png')) && i.sizes.includes('512'),
  )
  const svgAsset = downloaded.find((d) => d.relPath.toLowerCase().endsWith('.svg'))
  const generatedIcons: NonNullable<InstalledAppRecord['generatedIcons']> = {}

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

  return generatedIcons.icon192 || generatedIcons.icon512 ? generatedIcons : undefined
}

async function commitInstallerAssets(params: {
  cacheStorage: CacheStorage
  manifest: MortixAppManifest
  assets: DownloadedAsset[]
  sourceUrl: string
  sourceType: InstallSourceType
  onProgress?: (progress: InstallProgress) => void
}): Promise<InstalledAppRecord> {
  const { cacheStorage, manifest, assets, sourceUrl, sourceType, onProgress } = params
  const generatedIcons = await prepareGeneratedIcons(manifest, assets)
  const existing = await getInstalledApp(manifest.id)
  return commitSharedAppAssets({
    cacheStorage,
    manifest,
    assets,
    sourceUrl,
    sourceType,
    existingRecord: existing,
    generatedIcons,
    routeBase: getAppRouteBase(manifest.id),
    persistRecord: putInstalledApp,
    onProgress,
  })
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
  assertAppHostCompatible(zipPackage.manifest)
  const assets = await extractPackageAssets(zipPackage, options.onProgress)

  return commitInstallerAssets({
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

  const downloaded = await downloadManifestAssets(preview.manifest, preview.manifestUrl, onProgress)

  return commitInstallerAssets({
    cacheStorage,
    manifest: preview.manifest,
    assets: downloaded,
    sourceUrl: preview.manifestUrl,
    sourceType: 'manifest',
    onProgress,
  })
}

export async function checkAppUpdate(app: InstalledAppRecord): Promise<AppUpdateCheckResult> {
  const sourceUrl = app.sourceUrl
    ? (rebaseDeploymentUrl(app.sourceUrl) ?? app.sourceUrl)
    : app.sourceUrl
  return checkAppUpdateForRecord(app, {
    sourceUrl,
    fallbackIconUrl: withBase('icons/icon-192.png'),
  })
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
