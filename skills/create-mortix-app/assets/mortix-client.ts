/**
 * Zero-dependency Mortix Sub-App Client SDK (drop-in standalone copy).
 * Wire-compatible with @mortix/sdk protocol v1:
 *   - Embedded mode (inside Mortix Shell iframe): postMessage RPC on channel "mortix:rpc:v1"
 *   - Standalone mode (/p/<appId>/ PWA window or local Vite dev): direct IndexedDB ("mortix-app-data")
 */

const MORTIX_META_DB = 'mortix-meta'
const MORTIX_META_DB_VERSION = 1

const MORTIX_DATA_DB = 'mortix-app-data'
const MORTIX_DATA_DB_VERSION = 1
const DATA_STORE_NAME = 'kv'

const MORTIX_RPC_CHANNEL = 'mortix:rpc:v1'
const MORTIX_THEME_STORAGE_KEY = 'mortix:theme'
const RPC_TIMEOUT_MS = 8000

export type ThemeMode = 'system' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'
export type ToastVariant = 'info' | 'success' | 'warning' | 'error'

export interface MortixAppInfo {
  id: string
  name: string
  version: string
  mode: 'embedded' | 'standalone'
}

export interface MortixAppStorage {
  get<T = unknown>(key: string): Promise<T | undefined>
  set<T = unknown>(key: string, value: T): Promise<void>
  remove(key: string): Promise<void>
  keys(): Promise<string[]>
  clear(): Promise<void>
}

export interface MortixHostMenuAnchor {
  top: number
  right: number
  bottom: number
  left: number
  width?: number
  height?: number
}

export interface MortixHostMenuRegistration {
  supported: boolean
  shellHeaderHidden: boolean
}

export type MortixHostMenuView = 'menu' | 'switcher'

export interface MortixHostMenuOpenOptions {
  view?: MortixHostMenuView
}

export interface MortixHostMenu {
  register(): Promise<MortixHostMenuRegistration>
  open(anchor?: MortixHostMenuAnchor, options?: MortixHostMenuOpenOptions): void
  openAppSwitcher(anchor?: MortixHostMenuAnchor): void
}

export interface MortixAppClient {
  readonly appId: string
  readonly mode: 'embedded' | 'standalone'
  readonly storage: MortixAppStorage
  readonly hostMenu: MortixHostMenu
  notify(message: string, variant?: ToastVariant): Promise<void>
  getInfo(): Promise<MortixAppInfo>
  theme: {
    get(): Promise<ResolvedTheme>
    onChange(callback: (theme: ResolvedTheme) => void): () => void
  }
}

type RpcMethod =
  | 'storage.get'
  | 'storage.set'
  | 'storage.remove'
  | 'storage.keys'
  | 'storage.clear'
  | 'notify'
  | 'theme.get'
  | 'app.getInfo'
  | 'host.menu.register'

interface RpcRequest {
  channel: string
  type: 'request'
  requestId: string
  method: RpcMethod
  params?: unknown
}

interface RpcResponse {
  channel: string
  type: 'response'
  requestId: string
  ok: boolean
  result?: unknown
  error?: string
}

type RpcEvent =
  | {
      channel: string
      type: 'event'
      event: 'theme-change'
      payload: {
        theme: ResolvedTheme
      }
    }
  | {
      channel: string
      type: 'event'
      event: 'host-menu-open'
      payload: {
        anchor?: MortixHostMenuAnchor
        view?: MortixHostMenuView
      }
    }

function sanitizeHostMenuAnchor(input: unknown): MortixHostMenuAnchor | undefined {
  if (!input || typeof input !== 'object') return undefined
  const raw = input as Record<string, unknown>
  const { top, right, bottom, left } = raw
  if (
    typeof top !== 'number' ||
    !Number.isFinite(top) ||
    typeof right !== 'number' ||
    !Number.isFinite(right) ||
    typeof bottom !== 'number' ||
    !Number.isFinite(bottom) ||
    typeof left !== 'number' ||
    !Number.isFinite(left)
  ) {
    return undefined
  }
  const anchor: MortixHostMenuAnchor = { top, right, bottom, left }
  if (typeof raw.width === 'number' && Number.isFinite(raw.width)) {
    anchor.width = raw.width
  }
  if (typeof raw.height === 'number' && Number.isFinite(raw.height)) {
    anchor.height = raw.height
  }
  return anchor
}

interface InstalledAppRecordMeta {
  id: string
  manifest?: {
    name?: string
    version?: string
  }
}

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
        if (!db.objectStoreNames.contains(DATA_STORE_NAME)) {
          const store = db.createObjectStore(DATA_STORE_NAME, { keyPath: 'compoundKey' })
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

async function idbGet<T = unknown>(appId: string, key: string): Promise<T | undefined> {
  const db = await openDataDb()
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(DATA_STORE_NAME, 'readonly')
    const store = tx.objectStore(DATA_STORE_NAME)
    const req = store.get(makeCompoundKey(appId, key))
    req.onsuccess = () => {
      const record = req.result as KvRecord<T> | undefined
      resolve(record?.value)
    }
    req.onerror = () => reject(req.error ?? new Error('读取应用数据失败'))
  })
}

async function idbSet<T = unknown>(appId: string, key: string, value: T): Promise<void> {
  const db = await openDataDb()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(DATA_STORE_NAME, 'readwrite')
    const store = tx.objectStore(DATA_STORE_NAME)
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

async function idbRemove(appId: string, key: string): Promise<void> {
  const db = await openDataDb()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(DATA_STORE_NAME, 'readwrite')
    const store = tx.objectStore(DATA_STORE_NAME)
    store.delete(makeCompoundKey(appId, key))
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('删除应用数据失败'))
    tx.onabort = () => reject(tx.error ?? new Error('删除应用数据事务已中止'))
  })
}

async function idbKeys(appId: string): Promise<string[]> {
  const db = await openDataDb()
  return new Promise<string[]>((resolve, reject) => {
    const tx = db.transaction(DATA_STORE_NAME, 'readonly')
    const store = tx.objectStore(DATA_STORE_NAME)
    const index = store.index('by_app')
    const req = index.getAll(IDBKeyRange.only(appId))
    req.onsuccess = () => {
      const records = (req.result as KvRecord[]) ?? []
      resolve(records.map((r) => r.key))
    }
    req.onerror = () => reject(req.error ?? new Error('列出应用数据键失败'))
  })
}

async function idbClearApp(appId: string): Promise<void> {
  const db = await openDataDb()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(DATA_STORE_NAME, 'readwrite')
    const store = tx.objectStore(DATA_STORE_NAME)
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

function detectMode(): 'embedded' | 'standalone' {
  if (typeof window === 'undefined') return 'standalone'
  try {
    return window.self !== window.top ? 'embedded' : 'standalone'
  } catch {
    return 'embedded'
  }
}

function detectAppId(explicitAppId?: string): string {
  if (explicitAppId && explicitAppId.trim()) {
    return explicitAppId.trim()
  }
  if (typeof window !== 'undefined') {
    const match = window.location.pathname.match(/(?:^|\/)p\/([a-z0-9][a-z0-9-]{1,48})(?:\/|$)/)
    if (match?.[1]) {
      return match[1]
    }
  }
  return 'dev-local'
}

function resolveSystemTheme(): ResolvedTheme {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return 'light'
}

async function readMetaRecord<T>(storeName: string, key: string): Promise<T | undefined> {
  if (typeof indexedDB === 'undefined') return undefined
  return new Promise<T | undefined>((resolve) => {
    try {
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
        if (!db.objectStoreNames.contains(storeName)) {
          db.close()
          resolve(undefined)
          return
        }
        const tx = db.transaction(storeName, 'readonly')
        const getReq = tx.objectStore(storeName).get(key)
        getReq.onsuccess = () => {
          db.close()
          resolve(getReq.result as T | undefined)
        }
        getReq.onerror = () => {
          db.close()
          resolve(undefined)
        }
      }
      req.onerror = () => resolve(undefined)
    } catch {
      resolve(undefined)
    }
  })
}

async function resolveStandaloneTheme(): Promise<ResolvedTheme> {
  const setting = await readMetaRecord<{ key: string; value: ThemeMode }>('settings', 'theme')
  let mode: ThemeMode | null = setting?.value ?? null
  if (!mode && typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(MORTIX_THEME_STORAGE_KEY)
      if (raw === 'light' || raw === 'dark' || raw === 'system') {
        mode = raw
      }
    } catch {
      // ignore restricted storage access
    }
  }
  if (mode === 'light' || mode === 'dark') {
    return mode
  }
  return resolveSystemTheme()
}

function showStandaloneToast(message: string, variant: ToastVariant = 'info'): void {
  if (typeof document === 'undefined' || !document.body) return

  let container = document.getElementById('mortix-standalone-toasts')
  if (!container) {
    container = document.createElement('div')
    container.id = 'mortix-standalone-toasts'
    Object.assign(container.style, {
      position: 'fixed',
      right: 'max(16px, env(safe-area-inset-right, 0px))',
      bottom: 'calc(16px + env(safe-area-inset-bottom, 0px))',
      zIndex: '2147483646',
      display: 'flex',
      flexDirection: 'column',
      gap: '8px',
      maxWidth: 'min(320px, calc(100vw - 32px))',
      boxSizing: 'border-box',
      pointerEvents: 'none',
    })
    document.body.appendChild(container)
  }

  const colors: Record<ToastVariant, { bg: string; border: string; fg: string }> = {
    info: { bg: '#18181b', border: '#27272a', fg: '#fafafa' },
    success: { bg: '#14532d', border: '#166534', fg: '#f0fdf4' },
    warning: { bg: '#78350f', border: '#92400e', fg: '#fffbeb' },
    error: { bg: '#7f1d1d', border: '#991b1b', fg: '#fef2f2' },
  }
  const palette = colors[variant] ?? colors.info

  const toast = document.createElement('div')
  toast.textContent = message
  Object.assign(toast.style, {
    background: palette.bg,
    color: palette.fg,
    border: `1px solid ${palette.border}`,
    borderRadius: '10px',
    padding: '10px 14px',
    fontSize: '13px',
    lineHeight: '1.4',
    fontFamily: 'system-ui, -apple-system, sans-serif',
    boxSizing: 'border-box',
    overflowWrap: 'anywhere',
    wordBreak: 'break-word',
    boxShadow: '0 8px 24px rgba(0,0,0,0.18)',
    opacity: '0',
    transform: 'translateY(6px)',
    transition: 'opacity 160ms ease, transform 160ms ease',
    pointerEvents: 'auto',
  })

  container.appendChild(toast)
  requestAnimationFrame(() => {
    toast.style.opacity = '1'
    toast.style.transform = 'translateY(0)'
  })

  setTimeout(() => {
    toast.style.opacity = '0'
    toast.style.transform = 'translateY(6px)'
    setTimeout(() => {
      toast.remove()
      if (container && container.childElementCount === 0) {
        container.remove()
      }
    }, 180)
  }, 3000)
}

export function createMortixApp(options?: { appId?: string }): MortixAppClient {
  const mode = detectMode()
  const appId = detectAppId(options?.appId)

  if (mode === 'embedded' && typeof window !== 'undefined') {
    const targetOrigin =
      window.location.origin && window.location.origin !== 'null' ? window.location.origin : '*'

    let reqSeq = 0
    const pending = new Map<
      string,
      {
        resolve: (val: unknown) => void
        reject: (err: Error) => void
        timer: ReturnType<typeof setTimeout>
      }
    >()
    const themeListeners = new Set<(theme: ResolvedTheme) => void>()

    const onMessage = (event: MessageEvent) => {
      if (targetOrigin !== '*' && event.origin !== targetOrigin) return
      const data = event.data as RpcResponse | RpcEvent | undefined
      if (!data || typeof data !== 'object' || data.channel !== MORTIX_RPC_CHANNEL) return

      if (data.type === 'response') {
        const entry = pending.get(data.requestId)
        if (!entry) return
        clearTimeout(entry.timer)
        pending.delete(data.requestId)
        if (data.ok) {
          entry.resolve(data.result)
        } else {
          entry.reject(new Error(data.error || 'Mortix Host RPC 调用失败'))
        }
      } else if (data.type === 'event' && data.event === 'theme-change') {
        const nextTheme = data.payload.theme
        if (nextTheme === 'light' || nextTheme === 'dark') {
          for (const cb of themeListeners) {
            try {
              cb(nextTheme)
            } catch {
              // ignore subscriber errors
            }
          }
        }
      }
    }

    window.addEventListener('message', onMessage)

    const postHostMenuEvent = (
      anchor?: MortixHostMenuAnchor,
      view?: MortixHostMenuView,
    ) => {
      const safeAnchor = sanitizeHostMenuAnchor(anchor)
      const payload: { anchor?: MortixHostMenuAnchor; view?: MortixHostMenuView } = {}
      if (safeAnchor) payload.anchor = safeAnchor
      if (view) payload.view = view
      const ev: RpcEvent = {
        channel: MORTIX_RPC_CHANNEL,
        type: 'event',
        event: 'host-menu-open',
        payload,
      }
      window.parent.postMessage(ev, targetOrigin)
    }

    const callHost = <T>(method: RpcMethod, params?: unknown): Promise<T> => {
      const requestId = `req_${++reqSeq}_${Date.now()}`
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(requestId)
          reject(new Error(`Host RPC "${method}" 超时 (${RPC_TIMEOUT_MS}ms)`))
        }, RPC_TIMEOUT_MS)

        pending.set(requestId, {
          resolve: resolve as (val: unknown) => void,
          reject,
          timer,
        })

        const req: RpcRequest = {
          channel: MORTIX_RPC_CHANNEL,
          type: 'request',
          requestId,
          method,
          params,
        }
        window.parent.postMessage(req, targetOrigin)
      })
    }

    return {
      appId,
      mode,
      storage: {
        get: <T = unknown>(key: string) => callHost<T | undefined>('storage.get', { key }),
        set: <T = unknown>(key: string, value: T) => callHost<void>('storage.set', { key, value }),
        remove: (key: string) => callHost<void>('storage.remove', { key }),
        keys: () => callHost<string[]>('storage.keys'),
        clear: () => callHost<void>('storage.clear'),
      },
      hostMenu: {
        register: async (): Promise<MortixHostMenuRegistration> => {
          try {
            const result = await callHost<MortixHostMenuRegistration>('host.menu.register')
            return {
              supported: Boolean(result?.supported),
              shellHeaderHidden: Boolean(result?.shellHeaderHidden),
            }
          } catch {
            return { supported: false, shellHeaderHidden: false }
          }
        },
        open: (anchor?: MortixHostMenuAnchor, options?: MortixHostMenuOpenOptions) => {
          const view =
            options?.view === 'menu' || options?.view === 'switcher' ? options.view : undefined
          postHostMenuEvent(anchor, view)
        },
        openAppSwitcher: (anchor?: MortixHostMenuAnchor) => {
          postHostMenuEvent(anchor, 'switcher')
        },
      },
      notify: (message: string, variant: ToastVariant = 'info') =>
        callHost<void>('notify', { message, variant }),
      getInfo: () => callHost<MortixAppInfo>('app.getInfo'),
      theme: {
        get: () => callHost<ResolvedTheme>('theme.get'),
        onChange: (callback: (theme: ResolvedTheme) => void) => {
          themeListeners.add(callback)
          return () => {
            themeListeners.delete(callback)
          }
        },
      },
    }
  }

  const standaloneListeners = new Set<(theme: ResolvedTheme) => void>()
  let mediaAttached = false

  const emitStandaloneTheme = async () => {
    const resolved = await resolveStandaloneTheme()
    for (const cb of standaloneListeners) {
      try {
        cb(resolved)
      } catch {
        // ignore subscriber errors
      }
    }
  }

  return {
    appId,
    mode: 'standalone',
    storage: {
      get: <T = unknown>(key: string) => idbGet<T>(appId, key),
      set: <T = unknown>(key: string, value: T) => idbSet<T>(appId, key, value),
      remove: (key: string) => idbRemove(appId, key),
      keys: () => idbKeys(appId),
      clear: () => idbClearApp(appId),
    },
    hostMenu: {
      register: async () => ({ supported: false, shellHeaderHidden: false }),
      open: () => {},
      openAppSwitcher: () => {},
    },
    notify: async (message: string, variant: ToastVariant = 'info') => {
      showStandaloneToast(message, variant)
    },
    getInfo: async () => {
      const record = await readMetaRecord<InstalledAppRecordMeta>('apps', appId)
      return {
        id: appId,
        name: record?.manifest?.name ?? (typeof document !== 'undefined' ? document.title || appId : appId),
        version: record?.manifest?.version ?? '0.1.0',
        mode: 'standalone',
      }
    },
    theme: {
      get: () => resolveStandaloneTheme(),
      onChange: (callback: (theme: ResolvedTheme) => void) => {
        standaloneListeners.add(callback)
        if (!mediaAttached && typeof window !== 'undefined') {
          mediaAttached = true
          if (typeof window.matchMedia === 'function') {
            window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
              void emitStandaloneTheme()
            })
          }
          window.addEventListener('storage', (ev) => {
            if (ev.key === MORTIX_THEME_STORAGE_KEY) {
              void emitStandaloneTheme()
            }
          })
        }
        return () => {
          standaloneListeners.delete(callback)
        }
      },
    },
  }
}
