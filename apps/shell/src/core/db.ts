import {
  MORTIX_META_DB,
  MORTIX_META_DB_VERSION,
  type InstalledAppRecord,
  type MortixRegistryIndex,
} from '@mortix/sdk'
import { getDefaultRegistryUrl } from './base-url.js'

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

export async function listInstalledApps(): Promise<InstalledAppRecord[]> {
  const db = await openMetaDb()
  return new Promise<InstalledAppRecord[]>((resolve, reject) => {
    const tx = db.transaction('apps', 'readonly')
    const req = tx.objectStore('apps').getAll()
    req.onsuccess = () => {
      const items = (req.result as InstalledAppRecord[]) ?? []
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
    req.onsuccess = () => resolve(req.result as InstalledAppRecord | undefined)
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

export async function ensureDefaultRegistry(): Promise<RegistryRecord[]> {
  const defaultUrl = getDefaultRegistryUrl()
  const existing = await listRegistries()
  if (existing.length > 0) {
    let migrated = false
    const updated: RegistryRecord[] = []
    for (const entry of existing) {
      const isLegacyLocal = entry.url === LEGACY_LOCALHOST_REGISTRY_URL
      let isLegacyDemoStore = false
      try {
        isLegacyDemoStore = new URL(entry.url).pathname.endsWith('/demo-store/registry.json')
      } catch {
        // ignore invalid URL
      }

      if ((isLegacyLocal || isLegacyDemoStore) && entry.url !== defaultUrl) {
        await deleteRegistry(entry.url)
        migrated = true
      } else {
        updated.push(entry)
      }
    }

    if (migrated) {
      if (!updated.some((r) => r.url === defaultUrl)) {
        const replacement: RegistryRecord = {
          url: defaultUrl,
          addedAt: Date.now(),
        }
        await saveRegistry(replacement)
        updated.unshift(replacement)
      }
      return updated
    }
    return existing
  }
  const seeded: RegistryRecord = {
    url: defaultUrl,
    addedAt: Date.now(),
  }
  await saveRegistry(seeded)
  return [seeded]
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
