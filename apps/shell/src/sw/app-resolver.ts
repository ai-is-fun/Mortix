import {
  MORTIX_APP_CACHE_PREFIX,
  MORTIX_META_DB,
  MORTIX_META_DB_VERSION,
  type InstalledAppRecord,
} from '@mortix/sdk'
import {
  buildLegacyFallbackRecord,
  MORTIX_APP_META_FILE,
  resolveAppAssetUrl,
} from './virtual-host.js'

export type InstalledAppLookupResult =
  | { status: 'found'; record: InstalledAppRecord }
  | { status: 'missing' }
  | { status: 'error' }

export type ResolvedInstalledApp =
  | { status: 'found'; record: InstalledAppRecord }
  | { status: 'missing' }

export async function toCleanResponse(res: Response): Promise<Response> {
  if (!res.redirected) {
    return res
  }
  const body = await res.arrayBuffer()
  return new Response(body, {
    status: res.status,
    statusText: res.statusText,
    headers: new Headers(res.headers),
  })
}

export function readInstalledAppOnce(
  appId: string,
  timeoutMs = 3000,
): Promise<InstalledAppLookupResult> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined' || typeof indexedDB.open !== 'function') {
      resolve({ status: 'error' })
      return
    }

    let settled = false
    let db: IDBDatabase | null = null
    const timer = setTimeout(() => {
      finish({ status: 'error' })
    }, timeoutMs)

    function finish(result: InstalledAppLookupResult): void {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (db) {
        try {
          db.close()
        } catch {
          // ignore close errors
        }
        db = null
      }
      resolve(result)
    }

    try {
      const req = indexedDB.open(MORTIX_META_DB, MORTIX_META_DB_VERSION)

      req.onupgradeneeded = () => {
        const upgradeDb = req.result
        if (!upgradeDb.objectStoreNames.contains('apps')) {
          upgradeDb.createObjectStore('apps', { keyPath: 'id' })
        }
        if (!upgradeDb.objectStoreNames.contains('registries')) {
          upgradeDb.createObjectStore('registries', { keyPath: 'url' })
        }
        if (!upgradeDb.objectStoreNames.contains('settings')) {
          upgradeDb.createObjectStore('settings', { keyPath: 'key' })
        }
      }

      req.onblocked = () => finish({ status: 'error' })
      req.onerror = () => finish({ status: 'error' })

      req.onsuccess = () => {
        db = req.result
        if (!db.objectStoreNames.contains('apps')) {
          finish({ status: 'missing' })
          return
        }

        try {
          const tx = db.transaction('apps', 'readonly')
          let hasRead = false
          let readRecord: InstalledAppRecord | undefined

          tx.onerror = () => finish({ status: 'error' })
          tx.onabort = () => finish({ status: 'error' })
          tx.oncomplete = () => {
            if (!hasRead) {
              finish({ status: 'error' })
              return
            }
            finish(
              readRecord
                ? { status: 'found', record: readRecord }
                : { status: 'missing' },
            )
          }

          const getReq = tx.objectStore('apps').get(appId)
          getReq.onerror = () => finish({ status: 'error' })
          getReq.onsuccess = () => {
            hasRead = true
            readRecord = getReq.result as InstalledAppRecord | undefined
          }
        } catch {
          finish({ status: 'error' })
        }
      }
    } catch {
      finish({ status: 'error' })
    }
  })
}

export async function readInstalledAppWithRetry(
  appId: string,
  timeoutMs = 3000,
  retryDelayMs = 120,
): Promise<InstalledAppLookupResult> {
  const first = await readInstalledAppOnce(appId, timeoutMs)
  if (first.status !== 'error') {
    return first
  }
  await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
  return readInstalledAppOnce(appId, timeoutMs)
}

function isValidCachedRecord(value: unknown, appId: string): value is InstalledAppRecord {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<InstalledAppRecord>
  return (
    candidate.id === appId &&
    Boolean(candidate.manifest) &&
    typeof candidate.manifest === 'object' &&
    typeof candidate.manifest.entry === 'string' &&
    candidate.manifest.entry.length > 0
  )
}

export async function readAppRecordFromCache(
  cache: Pick<Cache, 'match'>,
  appId: string,
  scopePath: string,
): Promise<InstalledAppRecord | undefined> {
  try {
    const metaRes = await cache.match(
      resolveAppAssetUrl(appId, MORTIX_APP_META_FILE, scopePath),
    )
    if (metaRes) {
      const parsed = (await metaRes.json()) as unknown
      if (isValidCachedRecord(parsed, appId)) {
        return parsed
      }
    }
  } catch {
    // Fall back to checking legacy entry HTML below
  }

  try {
    const entryMatch = await cache.match(resolveAppAssetUrl(appId, 'index.html', scopePath))
    if (entryMatch) {
      return buildLegacyFallbackRecord(appId)
    }
  } catch {
    // Ignore cache read error
  }

  return undefined
}

export async function resolveInstalledApp(
  appId: string,
  scopePath: string,
  lookup: (id: string) => Promise<InstalledAppLookupResult> = readInstalledAppWithRetry,
  cacheStorage?: CacheStorage,
): Promise<ResolvedInstalledApp> {
  const idbResult = await lookup(appId)
  if (idbResult.status === 'found') {
    return idbResult
  }
  if (idbResult.status === 'missing') {
    return { status: 'missing' }
  }

  const cs =
    cacheStorage ??
    (typeof caches !== 'undefined' ? caches : undefined)
  if (!cs) {
    return { status: 'missing' }
  }

  const cacheName = `${MORTIX_APP_CACHE_PREFIX}${appId}`
  try {
    let hasCache = false
    if (typeof cs.has === 'function') {
      hasCache = await cs.has(cacheName)
    } else if (typeof cs.keys === 'function') {
      const names = await cs.keys()
      hasCache = names.includes(cacheName)
    }
    if (!hasCache) {
      return { status: 'missing' }
    }
    const cache = await cs.open(cacheName)
    const record = await readAppRecordFromCache(cache, appId, scopePath)
    if (record) {
      return { status: 'found', record }
    }
  } catch {
    // Fall through to missing
  }

  return { status: 'missing' }
}
