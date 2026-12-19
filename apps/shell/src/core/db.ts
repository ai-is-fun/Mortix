import {
  MORTIX_META_DB,
  MORTIX_META_DB_VERSION,
  type InstalledAppRecord,
  type MortixRegistryIndex,
} from '@mortix/sdk'
import { rebaseDeploymentUrl } from './base-url.js'
const LEGACY_LOCALHOST_REGISTRY_URL = 'http://localhost:4174/registry.json'

export interface RegistryRecord {
  url: string
  addedAt: number
  lastFetchedAt?: number
  cachedIndex?: MortixRegistryIndex
}

interface SettingRecord<T = unknown> {
  key: string
  value: T
}

let dbPromise: Promise<IDBDatabase> | null = null

export function openMetaDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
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
        db.onversionchange = () => {
          db.close()
          dbPromise = null
        }
        db.onclose = () => {
          dbPromise = null
        }
        resolve(db)
      }
      req.onerror = () => {
        dbPromise = null
        reject(req.error ?? new Error('打开 mortix-meta IndexedDB 失败'))
      }
    })
  }
  return dbPromise
}

function normalizeInstalledAppRecord(record: InstalledAppRecord): InstalledAppRecord {
  const sourceUrl = rebaseDeploymentUrl(record.sourceUrl)
  if (!sourceUrl || sourceUrl === record.sourceUrl) return record
  return { ...record, sourceUrl }
}

export async function listInstalledApps(): Promise<InstalledAppRecord[]> {
  const db = await openMetaDb()
  return new Promise<InstalledAppRecord[]>((resolve, reject) => {
    const tx = db.transaction('apps', 'readonly')
    const req = tx.objectStore('apps').getAll()
    req.onsuccess = () => {
      const items = ((req.result as InstalledAppRecord[]) ?? []).map(normalizeInstalledAppRecord)
      items.sort((a, b) => b.updatedAt - a.updatedAt)
      resolve(items)
    }
    req.onerror = () => reject(req.error ?? new Error('读取已安装应用列表失败'))
  })
}

export async function getInstalledApp(id: string): Promise<InstalledAppRecord | undefined> {
  const db = await openMetaDb()
  return new Promise<InstalledAppRecord | undefined>((resolve, reject) => {
    const tx = db.transaction('apps', 'readonly')
    const req = tx.objectStore('apps').get(id)
    req.onsuccess = () => {
      const record = req.result as InstalledAppRecord | undefined
      resolve(record ? normalizeInstalledAppRecord(record) : undefined)
    }
    req.onerror = () => reject(req.error ?? new Error('读取应用记录失败'))
  })
}

export async function putInstalledApp(record: InstalledAppRecord): Promise<void> {
  const db = await openMetaDb()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('apps', 'readwrite')
    tx.objectStore('apps').put(record)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('保存应用记录失败'))
    tx.onabort = () => reject(tx.error ?? new Error('保存应用记录事务已中止'))
  })
}

export async function deleteInstalledApp(id: string): Promise<void> {
  const db = await openMetaDb()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('apps', 'readwrite')
    tx.objectStore('apps').delete(id)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('删除应用记录失败'))
    tx.onabort = () => reject(tx.error ?? new Error('删除应用记录事务已中止'))
  })
}

export async function listRegistries(): Promise<RegistryRecord[]> {
  const db = await openMetaDb()
  return new Promise<RegistryRecord[]>((resolve, reject) => {
    const tx = db.transaction('registries', 'readonly')
    const req = tx.objectStore('registries').getAll()
    req.onsuccess = () => {
      const items = (req.result as RegistryRecord[]) ?? []
      items.sort((a, b) => a.addedAt - b.addedAt)
      resolve(items)
    }
    req.onerror = () => reject(req.error ?? new Error('读取商店源列表失败'))
  })
}

export async function saveRegistry(record: RegistryRecord): Promise<void> {
  const db = await openMetaDb()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('registries', 'readwrite')
    tx.objectStore('registries').put(record)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('保存商店源失败'))
    tx.onabort = () => reject(tx.error ?? new Error('保存商店源事务已中止'))
  })
}

export async function deleteRegistry(url: string): Promise<void> {
  const db = await openMetaDb()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('registries', 'readwrite')
    tx.objectStore('registries').delete(url)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('删除商店源失败'))
    tx.onabort = () => reject(tx.error ?? new Error('删除商店源事务已中止'))
  })
}

export async function pruneLegacyRegistries(): Promise<RegistryRecord[]> {
  const existing = await listRegistries()
  const kept: RegistryRecord[] = []
  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : ''
  for (const entry of existing) {
    let isBuiltIn = entry.url === LEGACY_LOCALHOST_REGISTRY_URL
    try {
      const url = new URL(entry.url)
      if (url.origin === currentOrigin && url.pathname.endsWith('/store/registry.json')) {
        isBuiltIn = true
      }
      if (url.pathname.endsWith('/demo-store/registry.json')) {
        isBuiltIn = true
      }
    } catch {
      // keep malformed entries so users can remove them manually
    }
    if (isBuiltIn) {
      await deleteRegistry(entry.url)
    } else {
      kept.push(entry)
    }
  }
  return kept
}

export async function getSetting<T = unknown>(key: string): Promise<T | undefined> {
  const db = await openMetaDb()
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction('settings', 'readonly')
    const req = tx.objectStore('settings').get(key)
    req.onsuccess = () => {
      const record = req.result as SettingRecord<T> | undefined
      resolve(record?.value)
    }
    req.onerror = () => reject(req.error ?? new Error('读取设置失败'))
  })
}

export async function setSetting<T = unknown>(key: string, value: T): Promise<void> {
  const db = await openMetaDb()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('settings', 'readwrite')
    tx.objectStore('settings').put({ key, value })
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('保存设置失败'))
    tx.onabort = () => reject(tx.error ?? new Error('保存设置事务已中止'))
  })
}

const AUTO_UPDATE_APPS_KEY = 'autoUpdateApps'

export async function getAutoUpdateApps(): Promise<Record<string, boolean>> {
  const raw = await getSetting<unknown>(AUTO_UPDATE_APPS_KEY)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const result: Record<string, boolean> = {}
  for (const [appId, enabled] of Object.entries(raw as Record<string, unknown>)) {
    if (enabled === true) result[appId] = true
  }
  return result
}

export async function setAutoUpdateApp(
  appId: string,
  enabled: boolean,
): Promise<Record<string, boolean>> {
  const current = await getAutoUpdateApps()
  const next = { ...current }
  if (enabled) {
    next[appId] = true
  } else {
    delete next[appId]
  }
  await setSetting(AUTO_UPDATE_APPS_KEY, next)
  return next
}
