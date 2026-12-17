import { MORTIX_DATA_DB, MORTIX_DATA_DB_VERSION } from './protocol.js'

const STORE_NAME = 'kv'

interface KvRecord<T = unknown> {
  compoundKey: string
  appId: string
  key: string
  value: T
  updatedAt: number
}

let dbPromise: Promise<IDBDatabase> | null = null

function openDataDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('当前环境不支持 IndexedDB'))
  }
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(MORTIX_DATA_DB, MORTIX_DATA_DB_VERSION)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'compoundKey' })
          store.createIndex('by_app', 'appId', { unique: false })
        }
      }
      request.onsuccess = () => {
        const db = request.result
        db.onversionchange = () => {
          db.close()
          dbPromise = null
        }
        db.onclose = () => {
          dbPromise = null
        }
        resolve(db)
      }
      request.onerror = () => {
        dbPromise = null
        reject(request.error ?? new Error('打开 mortix-app-data IndexedDB 失败'))
      }
    })
  }
  return dbPromise
}

function makeCompoundKey(appId: string, key: string): string {
  return `${appId}:${key}`
}

export async function idbGet<T = unknown>(appId: string, key: string): Promise<T | undefined> {
  const db = await openDataDb()
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const store = tx.objectStore(STORE_NAME)
    const req = store.get(makeCompoundKey(appId, key))
    req.onsuccess = () => {
      const record = req.result as KvRecord<T> | undefined
      resolve(record?.value)
    }
    req.onerror = () => reject(req.error ?? new Error('读取应用数据失败'))
  })
}

export async function idbSet<T = unknown>(appId: string, key: string, value: T): Promise<void> {
  const db = await openDataDb()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    const store = tx.objectStore(STORE_NAME)
    const record: KvRecord<T> = {
      compoundKey: makeCompoundKey(appId, key),
      appId,
      key,
      value,
      updatedAt: Date.now(),
    }
    store.put(record)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('保存应用数据失败'))
    tx.onabort = () => reject(tx.error ?? new Error('保存应用数据事务已中止'))
  })
}

export async function idbRemove(appId: string, key: string): Promise<void> {
  const db = await openDataDb()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    const store = tx.objectStore(STORE_NAME)
    store.delete(makeCompoundKey(appId, key))
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('删除应用数据失败'))
    tx.onabort = () => reject(tx.error ?? new Error('删除应用数据事务已中止'))
  })
}

export async function idbKeys(appId: string): Promise<string[]> {
  const db = await openDataDb()
  return new Promise<string[]>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const store = tx.objectStore(STORE_NAME)
    const index = store.index('by_app')
    const req = index.getAll(IDBKeyRange.only(appId))
    req.onsuccess = () => {
      const records = (req.result as KvRecord[]) ?? []
      resolve(records.map((r) => r.key))
    }
    req.onerror = () => reject(req.error ?? new Error('列出应用数据键失败'))
  })
}

export async function idbClearApp(appId: string): Promise<void> {
  const db = await openDataDb()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    const store = tx.objectStore(STORE_NAME)
    const index = store.index('by_app')
    const req = index.openKeyCursor(IDBKeyRange.only(appId))
    req.onsuccess = () => {
      const cursor = req.result
      if (cursor) {
        store.delete(cursor.primaryKey)
        cursor.continue()
      }
    }
    req.onerror = () => reject(req.error ?? new Error('清理应用数据失败'))
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('清理应用数据失败'))
    tx.onabort = () => reject(tx.error ?? new Error('清理应用数据事务已中止'))
  })
}

export async function idbCountAppKeys(appId: string): Promise<number> {
  const db = await openDataDb()
  return new Promise<number>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const store = tx.objectStore(STORE_NAME)
    const index = store.index('by_app')
    const req = index.count(IDBKeyRange.only(appId))
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('统计应用数据键数量失败'))
  })
}
