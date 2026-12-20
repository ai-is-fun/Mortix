import {
  MORTIX_APP_CACHE_PREFIX,
  MORTIX_META_DB,
  MORTIX_META_DB_VERSION,
  type InstalledAppRecord,
} from '@mortix/sdk'
import { isIframeApp } from '../core/app-mode.js'
import { isBuiltinStoreAppUrl } from '../core/builtin-apps.js'
import {
  checkAppUpdateForRecord,
  commitAppAssets,
  downloadManifestAssets,
  extractPackageAssets,
  type AppUpdateCheckResult,
  type DownloadedAsset,
} from '../core/app-package.js'
import { rebaseDeploymentUrl } from '../core/base-url.js'
import { readInstalledAppWithRetry } from './app-resolver.js'
import { getAppScopePath, resolveAppAssetUrl } from './virtual-host.js'

export interface AutoUpdateContext {
  origin: string
  basePath: string
}

export interface AutoUpdateOutcome {
  updated: boolean
  appId: string
  version: string | null
}

const AUTO_UPDATE_APPS_KEY = 'autoUpdateApps'

function openMetaDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB 不可用'))
      return
    }
    const req = indexedDB.open(MORTIX_META_DB, MORTIX_META_DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('apps')) {
        db.createObjectStore('apps', { keyPath: 'id' })
      }
      if (!db.objectStoreNames.contains('registries')) {
        db.createObjectStore('registries', { keyPath: 'url' })
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' })
      }
    }
    req.onsuccess = () => {
      const db = req.result
      db.onversionchange = () => db.close()
      resolve(db)
    }
    req.onerror = () => reject(req.error ?? new Error('打开 mortix-meta IndexedDB 失败'))
    req.onblocked = () => reject(new Error('打开 mortix-meta IndexedDB 被阻塞'))
  })
}

async function readAutoUpdateSetting(appId: string): Promise<boolean | undefined> {
  let db: IDBDatabase | null = null
  try {
    db = await openMetaDb()
    if (!db.objectStoreNames.contains('settings')) return undefined
    return await new Promise<boolean | undefined>((resolve) => {
      const tx = db!.transaction('settings', 'readonly')
      let enabled: boolean | undefined
      const req = tx.objectStore('settings').get(AUTO_UPDATE_APPS_KEY)
      req.onsuccess = () => {
        const record = req.result as { value?: unknown } | undefined
        const map = record?.value
        if (map && typeof map === 'object' && !Array.isArray(map)) {
          const value = (map as Record<string, unknown>)[appId]
          if (typeof value === 'boolean') enabled = value
        }
      }
      tx.oncomplete = () => resolve(enabled)
      tx.onerror = () => resolve(undefined)
      tx.onabort = () => resolve(undefined)
    })
  } catch {
    return undefined
  } finally {
    try {
      db?.close()
    } catch {
      // ignore close errors
    }
  }
}

async function isAutoUpdateEnabled(
  appId: string,
  record: InstalledAppRecord,
  context: AutoUpdateContext,
): Promise<boolean> {
  const explicit = await readAutoUpdateSetting(appId)
  if (typeof explicit === 'boolean') return explicit
  return isBuiltinStoreAppUrl(record.sourceUrl, context)
}

async function saveInstalledAppRecord(record: InstalledAppRecord): Promise<void> {
  const db = await openMetaDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('apps', 'readwrite')
      tx.objectStore('apps').put(record)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('保存应用记录失败'))
      tx.onabort = () => reject(tx.error ?? new Error('保存应用记录事务已中止'))
    })
  } finally {
    try {
      db.close()
    } catch {
      // ignore close errors
    }
  }
}

function getCacheStorageSafe(): CacheStorage | null {
  try {
    const storage = (globalThis as { caches?: CacheStorage }).caches
    if (storage && typeof storage.open === 'function') return storage
    return null
  } catch {
    return null
  }
}

function hasPngIcon(manifest: InstalledAppRecord['manifest'], size: string): boolean {
  return manifest.icons.some(
    (icon) =>
      (icon.type === 'image/png' || icon.src.toLowerCase().endsWith('.png')) &&
      icon.sizes.includes(size),
  )
}

async function resolvePreservedGeneratedIcons(
  record: InstalledAppRecord,
  manifest: InstalledAppRecord['manifest'],
  cacheStorage: CacheStorage,
  basePath: string,
): Promise<InstalledAppRecord['generatedIcons']> {
  const existing = record.generatedIcons
  if (!existing?.icon192 && !existing?.icon512) return undefined

  let cache: Cache
  try {
    cache = await cacheStorage.open(`${MORTIX_APP_CACHE_PREFIX}${record.id}`)
  } catch {
    return undefined
  }

  const preserved: NonNullable<InstalledAppRecord['generatedIcons']> = {}
  if (!hasPngIcon(manifest, '192') && existing.icon192) {
    const hit = await cache.match(resolveAppAssetUrl(record.id, existing.icon192, basePath))
    if (hit) preserved.icon192 = existing.icon192
  }
  if (!hasPngIcon(manifest, '512') && existing.icon512) {
    const hit = await cache.match(resolveAppAssetUrl(record.id, existing.icon512, basePath))
    if (hit) preserved.icon512 = existing.icon512
  }
  return preserved.icon192 || preserved.icon512 ? preserved : undefined
}

async function applyAppUpdate(
  record: InstalledAppRecord,
  manifestUrl: string,
  manifest: InstalledAppRecord['manifest'],
  zipPackage: AppUpdateCheckResult['zipPackage'],
  cacheStorage: CacheStorage,
  basePath: string,
): Promise<InstalledAppRecord> {
  let assets: DownloadedAsset[]
  let sourceType: InstalledAppRecord['sourceType']
  if (zipPackage) {
    assets = await extractPackageAssets(zipPackage)
    sourceType = 'zip'
  } else {
    assets = await downloadManifestAssets(manifest, manifestUrl)
    sourceType = 'manifest'
  }

  const generatedIcons = await resolvePreservedGeneratedIcons(
    record,
    manifest,
    cacheStorage,
    basePath,
  )

  return commitAppAssets({
    cacheStorage,
    manifest,
    assets,
    sourceUrl: manifestUrl,
    sourceType: sourceType ?? 'manifest',
    existingRecord: record,
    generatedIcons,
    routeBase: getAppScopePath(record.id, basePath),
    persistRecord: saveInstalledAppRecord,
  })
}

async function runAutoUpdate(appId: string, context: AutoUpdateContext): Promise<AutoUpdateOutcome> {
  const lookup = await readInstalledAppWithRetry(appId)
  if (lookup.status !== 'found') {
    return { updated: false, appId, version: null }
  }
  const record = lookup.record

  if (
    isIframeApp(record) ||
    record.sourceType === 'local-zip' ||
    record.sourceUrl.startsWith('local-zip://') ||
    !record.sourceUrl
  ) {
    return { updated: false, appId, version: null }
  }

  if (!(await isAutoUpdateEnabled(appId, record, context))) {
    return { updated: false, appId, version: null }
  }

  const sourceUrl =
    rebaseDeploymentUrl(record.sourceUrl, {
      origin: context.origin,
      basePath: context.basePath,
    }) ?? record.sourceUrl

  const check = await checkAppUpdateForRecord(record, {
    sourceUrl,
    fallbackIconUrl: `${context.basePath}icons/icon-192.png`,
  })
  if (!check.hasUpdate) {
    return { updated: false, appId, version: null }
  }

  const cacheStorage = getCacheStorageSafe()
  if (!cacheStorage) {
    return { updated: false, appId, version: null }
  }

  const updated = await applyAppUpdate(
    record,
    check.manifestUrl,
    check.manifest,
    check.zipPackage,
    cacheStorage,
    context.basePath,
  )

  return { updated: true, appId, version: updated.manifest.version }
}

const inFlightUpdates = new Map<string, Promise<AutoUpdateOutcome>>()

export function autoUpdateAppIfEnabled(
  appId: string,
  context: AutoUpdateContext,
): Promise<AutoUpdateOutcome> {
  const existing = inFlightUpdates.get(appId)
  if (existing) return existing
  const task = runAutoUpdate(appId, context)
    .catch((err) => {
      console.warn('[Mortix] 独立页面自动更新失败:', err)
      return { updated: false, appId, version: null } satisfies AutoUpdateOutcome
    })
    .finally(() => {
      inFlightUpdates.delete(appId)
    })
  inFlightUpdates.set(appId, task)
  return task
}
