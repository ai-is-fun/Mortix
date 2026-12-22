import {
  MORTIX_CLIENT_ID_STORAGE_KEY,
  MORTIX_SYNC_DB,
  MORTIX_SYNC_DB_VERSION,
} from './protocol.js'
import type {
  MortixAccount,
  MortixAppSync,
  MortixAuthMeResponse,
  MortixSyncAcceptedChange,
  MortixSyncChangeEnvelope,
  MortixSyncConflict,
  MortixSyncConflictRecord,
  MortixSyncFlushResult,
  MortixSyncOp,
  MortixSyncPullOptions,
  MortixSyncPullResponse,
  MortixSyncPullResult,
  MortixSyncPushChange,
  MortixSyncPushResponse,
  MortixSyncStatus,
  MortixSyncStrategy,
  MortixSyncWriteOptions,
  MortixSyncWriteResult,
} from './types.js'

const STORE_OUTBOX = 'outbox'
const STORE_CURSORS = 'cursors'
const STORE_REVS = 'revs'
const STORE_CONFLICTS = 'conflicts'
const ME_CACHE_TTL_MS = 5000
const MAX_PUSH_BATCH = 200

interface OutboxEntry {
  id: string
  appId: string
  collection: string
  recordId: string
  op: MortixSyncOp
  payload: unknown
  baseRev: number
  rev: number
  updatedAt: number
  createdAt: number
  eventId: string
  strategy: MortixSyncStrategy
  ownerUserId: string | null
}

interface CursorRecord {
  id: string
  appId: string
  userId: string
  lastPulledSeq: number
  updatedAt: number
}

interface RevRecord {
  id: string
  appId: string
  userId: string
  collection: string
  recordId: string
  rev: number
  deleted: boolean
  updatedAt: number
}

interface StoredConflict extends MortixSyncConflictRecord {}

let syncDbPromise: Promise<IDBDatabase> | null = null
let fallbackClientId: string | null = null

function openSyncDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('当前环境不支持 IndexedDB'))
  }
  if (!syncDbPromise) {
    syncDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(MORTIX_SYNC_DB, MORTIX_SYNC_DB_VERSION)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
          const store = db.createObjectStore(STORE_OUTBOX, { keyPath: 'id' })
          store.createIndex('by_app', 'appId', { unique: false })
        }
        if (!db.objectStoreNames.contains(STORE_CURSORS)) {
          db.createObjectStore(STORE_CURSORS, { keyPath: 'id' })
        }
        if (!db.objectStoreNames.contains(STORE_REVS)) {
          const store = db.createObjectStore(STORE_REVS, { keyPath: 'id' })
          store.createIndex('by_app', 'appId', { unique: false })
        }
        if (!db.objectStoreNames.contains(STORE_CONFLICTS)) {
          const store = db.createObjectStore(STORE_CONFLICTS, { keyPath: 'id' })
          store.createIndex('by_app', 'appId', { unique: false })
        }
      }
      request.onsuccess = () => {
        const db = request.result
        db.onversionchange = () => {
          db.close()
          syncDbPromise = null
        }
        db.onclose = () => {
          syncDbPromise = null
        }
        resolve(db)
      }
      request.onerror = () => {
        syncDbPromise = null
        reject(request.error ?? new Error('打开 mortix-sync IndexedDB 失败'))
      }
    })
  }
  return syncDbPromise
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 请求失败'))
  })
}

async function idbGet<T>(storeName: string, key: string): Promise<T | undefined> {
  const db = await openSyncDb()
  const tx = db.transaction(storeName, 'readonly')
  return requestToPromise<T | undefined>(tx.objectStore(storeName).get(key) as IDBRequest<T | undefined>)
}

async function idbPut(storeName: string, value: unknown): Promise<void> {
  const db = await openSyncDb()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite')
    tx.objectStore(storeName).put(value)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('写入本地同步数据失败'))
    tx.onabort = () => reject(tx.error ?? new Error('写入本地同步事务已中止'))
  })
}

async function idbDelete(storeName: string, key: string): Promise<void> {
  const db = await openSyncDb()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite')
    tx.objectStore(storeName).delete(key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('删除本地同步数据失败'))
    tx.onabort = () => reject(tx.error ?? new Error('删除本地同步事务已中止'))
  })
}

async function idbGetAllByApp<T>(storeName: string, appId: string): Promise<T[]> {
  const db = await openSyncDb()
  return new Promise<T[]>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly')
    const index = tx.objectStore(storeName).index('by_app')
    const req = index.getAll(IDBKeyRange.only(appId))
    req.onsuccess = () => resolve((req.result as T[]) ?? [])
    req.onerror = () => reject(req.error ?? new Error('读取本地同步数据失败'))
  })
}

async function idbGetAll<T>(storeName: string): Promise<T[]> {
  const db = await openSyncDb()
  return new Promise<T[]>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly')
    const req = tx.objectStore(storeName).getAll()
    req.onsuccess = () => resolve((req.result as T[]) ?? [])
    req.onerror = () => reject(req.error ?? new Error('读取本地同步数据失败'))
  })
}

async function idbGetMany<T>(storeName: string, keys: string[]): Promise<Map<string, T>> {
  const result = new Map<string, T>()
  if (keys.length === 0) return result
  const db = await openSyncDb()
  return new Promise<Map<string, T>>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly')
    const store = tx.objectStore(storeName)
    for (const key of keys) {
      const req = store.get(key)
      req.onsuccess = () => {
        if (req.result !== undefined) result.set(key, req.result as T)
      }
      req.onerror = () => reject(req.error ?? new Error('读取本地同步数据失败'))
    }
    tx.oncomplete = () => resolve(result)
    tx.onerror = () => reject(tx.error ?? new Error('读取本地同步数据失败'))
    tx.onabort = () => reject(tx.error ?? new Error('读取本地同步事务已中止'))
  })
}

async function idbPutMany(storeName: string, values: unknown[]): Promise<void> {
  if (values.length === 0) return
  const db = await openSyncDb()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite')
    const store = tx.objectStore(storeName)
    for (const value of values) store.put(value)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('写入本地同步数据失败'))
    tx.onabort = () => reject(tx.error ?? new Error('写入本地同步事务已中止'))
  })
}

async function idbDeleteMany(storeName: string, keys: string[]): Promise<void> {
  if (keys.length === 0) return
  const db = await openSyncDb()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite')
    const store = tx.objectStore(storeName)
    for (const key of keys) store.delete(key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('删除本地同步数据失败'))
    tx.onabort = () => reject(tx.error ?? new Error('删除本地同步事务已中止'))
  })
}

async function idbCountByApp(storeName: string, appId: string): Promise<number> {
  const db = await openSyncDb()
  return new Promise<number>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly')
    const index = tx.objectStore(storeName).index('by_app')
    const req = index.count(IDBKeyRange.only(appId))
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('统计本地同步数据失败'))
  })
}

async function idbMutateOutbox(
  deletes: Array<{ id: string; eventId: string }>,
  puts: Array<{ record: OutboxEntry; expectedEventId: string }>,
): Promise<void> {
  if (deletes.length === 0 && puts.length === 0) return
  const db = await openSyncDb()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_OUTBOX, 'readwrite')
    const store = tx.objectStore(STORE_OUTBOX)
    for (const item of deletes) {
      const req = store.get(item.id)
      req.onsuccess = () => {
        const current = req.result as OutboxEntry | undefined
        if (current && current.eventId === item.eventId) {
          store.delete(item.id)
        }
      }
    }
    for (const item of puts) {
      const req = store.get(item.record.id)
      req.onsuccess = () => {
        const current = req.result as OutboxEntry | undefined
        if (current && current.eventId === item.expectedEventId) {
          store.put(item.record)
        }
      }
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('写入本地同步数据失败'))
    tx.onabort = () => reject(tx.error ?? new Error('写入本地同步事务已中止'))
  })
}

export function resolveMortixApiBase(locationLike?: { pathname: string }): string {
  const loc = locationLike ?? (typeof window !== 'undefined' ? window.location : undefined)
  if (!loc) return ''
  const pathname = loc.pathname || '/'
  const match = pathname.match(
    /^(.*?)\/(?:shell(?:\/|$)|apps(?:\/|$)|admin(?:\/|$)|my(?:\/|$)|p\/[^/]+(?:\/|$))/,
  )
  if (match) {
    const prefix = match[1] ?? ''
    return prefix.replace(/\/+$/, '')
  }
  if (pathname.endsWith('/')) return pathname.replace(/\/+$/, '')
  const lastSlash = pathname.lastIndexOf('/')
  return lastSlash > 0 ? pathname.slice(0, lastSlash) : ''
}

function normalizePayload(value: unknown): unknown {
  if (value === undefined) return null
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    throw new Error('同步 payload 必须是可序列化为 JSON 的纯数据对象')
  }
}

function validateCollection(collection: unknown): string {
  if (typeof collection !== 'string' || !collection.trim() || collection.length > 64) {
    throw new Error('collection 必须为 1~64 个字符的字符串')
  }
  return collection.trim()
}

function validateRecordId(recordId: unknown): string {
  if (typeof recordId !== 'string' || !recordId.trim() || recordId.length > 128) {
    throw new Error('recordId 必须为 1~128 个字符的字符串')
  }
  return recordId.trim()
}

function randomEventId(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
  return `evt_${Date.now().toString(36)}_${rand}`
}

export function getMortixClientId(): string {
  if (typeof localStorage !== 'undefined') {
    try {
      const existing = localStorage.getItem(MORTIX_CLIENT_ID_STORAGE_KEY)
      if (existing && existing.trim()) return existing.trim()
      const generated =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `cli_${crypto.randomUUID().replace(/-/g, '')}`
          : `cli_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`
      localStorage.setItem(MORTIX_CLIENT_ID_STORAGE_KEY, generated)
      return generated
    } catch {
      // ignore restricted localStorage
    }
  }
  if (!fallbackClientId) {
    fallbackClientId = `cli_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`
  }
  return fallbackClientId
}

function outboxId(appId: string, collection: string, recordId: string): string {
  return `${appId}::${collection}::${recordId}`
}

function cursorId(userId: string, appId: string): string {
  return `${userId}::${appId}`
}

function revId(userId: string, appId: string, collection: string, recordId: string): string {
  return `${userId}::${appId}::${collection}::${recordId}`
}

function conflictId(appId: string, collection: string, recordId: string): string {
  return `${appId}::${collection}::${recordId}`
}

export interface MortixSyncEngineOptions {
  appId: string
  apiBase?: string
  autoFlush?: boolean
  autoFlushDelayMs?: number
}

export function createMortixSyncEngine(options: MortixSyncEngineOptions): MortixAppSync {
  const appId = options.appId
  const explicitApiBase = options.apiBase
  const autoFlush = options.autoFlush !== false
  const autoFlushDelayMs = options.autoFlushDelayMs ?? 500

  let cachedMe: { user: MortixAccount | null; fetchedAt: number } | null = null
  let meInFlight: Promise<MortixAccount | null> | null = null
  let flushInFlight: Promise<MortixSyncFlushResult> | null = null
  let autoFlushTimer: ReturnType<typeof setTimeout> | null = null

  function getApiBase(): string {
    return explicitApiBase !== undefined ? explicitApiBase.replace(/\/+$/, '') : resolveMortixApiBase()
  }

  function apiUrl(path: string): string {
    return `${getApiBase()}${path}`
  }

  async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
    const headers = new Headers(init?.headers)
    if (init?.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json')
    }
    return fetch(apiUrl(path), {
      credentials: 'include',
      ...init,
      headers,
    })
  }

  async function doFetchMe(): Promise<MortixAccount | null> {
    try {
      const res = await apiFetch('/api/auth/me', { cache: 'no-store' })
      if (!res.ok) {
        cachedMe = { user: null, fetchedAt: Date.now() }
        return null
      }
      const data = (await res.json()) as MortixAuthMeResponse
      const user = data?.authenticated && data.user ? data.user : null
      cachedMe = { user, fetchedAt: Date.now() }
      return user
    } catch {
      // 离线时保留已有缓存，避免误判为未登录
      return cachedMe?.user ?? null
    }
  }

  function fetchMe(force = false): Promise<MortixAccount | null> {
    if (!force && cachedMe && Date.now() - cachedMe.fetchedAt < ME_CACHE_TTL_MS) {
      return Promise.resolve(cachedMe.user)
    }
    if (meInFlight) return meInFlight
    const task = doFetchMe().finally(() => {
      meInFlight = null
    })
    meInFlight = task
    return task
  }

  function markLoggedOut(): void {
    cachedMe = { user: null, fetchedAt: Date.now() }
  }

  async function getKnownRev(
    user: MortixAccount | null,
    collection: string,
    recordId: string,
  ): Promise<number> {
    const scope = user?.id ?? 'anon'
    const rec = await idbGet<RevRecord>(STORE_REVS, revId(scope, appId, collection, recordId))
    return rec?.rev ?? 0
  }

  function buildRevRecord(
    user: MortixAccount | null,
    collection: string,
    recordId: string,
    rev: number,
    deleted: boolean,
  ): RevRecord {
    const scope = user?.id ?? 'anon'
    return {
      id: revId(scope, appId, collection, recordId),
      appId,
      userId: scope,
      collection,
      recordId,
      rev,
      deleted,
      updatedAt: Date.now(),
    }
  }

  function scheduleAutoFlush(): void {
    if (!autoFlush) return
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return
    if (autoFlushTimer) return
    autoFlushTimer = setTimeout(() => {
      autoFlushTimer = null
      void flush().catch(() => undefined)
    }, autoFlushDelayMs)
  }

  async function readCursor(user: MortixAccount): Promise<number> {
    const rec = await idbGet<CursorRecord>(STORE_CURSORS, cursorId(user.id, appId))
    return rec?.lastPulledSeq ?? 0
  }

  async function writeCursor(user: MortixAccount, seq: number): Promise<number> {
    const existing = await idbGet<CursorRecord>(STORE_CURSORS, cursorId(user.id, appId))
    const next = Math.max(existing?.lastPulledSeq ?? 0, Math.floor(seq))
    const record: CursorRecord = {
      id: cursorId(user.id, appId),
      appId,
      userId: user.id,
      lastPulledSeq: next,
      updatedAt: Date.now(),
    }
    await idbPut(STORE_CURSORS, record)
    return next
  }

  async function pendingCount(): Promise<number> {
    return idbCountByApp(STORE_OUTBOX, appId)
  }

  async function enqueue(
    op: MortixSyncOp,
    collectionRaw: string,
    recordIdRaw: string,
    payload: unknown,
    writeOptions?: MortixSyncWriteOptions,
  ): Promise<MortixSyncWriteResult> {
    const collection = validateCollection(collectionRaw)
    const recordId = validateRecordId(recordIdRaw)
    const normalizedPayload = op === 'upsert' ? normalizePayload(payload) : null
    const strategy: MortixSyncStrategy = writeOptions?.strategy ?? 'conflict-copy'

    const user = cachedMe ? cachedMe.user : await fetchMe()
    const id = outboxId(appId, collection, recordId)
    const [existing, knownRev] = await Promise.all([
      idbGet<OutboxEntry>(STORE_OUTBOX, id),
      getKnownRev(user, collection, recordId),
    ])
    const baseRev =
      typeof writeOptions?.baseRev === 'number' && writeOptions.baseRev >= 0
        ? Math.floor(writeOptions.baseRev)
        : (existing?.baseRev ?? knownRev)
    const rev =
      typeof writeOptions?.rev === 'number' && writeOptions.rev >= 0
        ? Math.floor(writeOptions.rev)
        : Math.max((existing?.rev ?? baseRev) + 1, baseRev + 1)
    const now = Date.now()

    const entry: OutboxEntry = {
      id,
      appId,
      collection,
      recordId,
      op,
      payload: normalizedPayload,
      baseRev,
      rev,
      updatedAt: now,
      createdAt: existing?.createdAt ?? now,
      eventId: randomEventId(),
      strategy,
      ownerUserId: user?.id ?? existing?.ownerUserId ?? null,
    }
    await idbPut(STORE_OUTBOX, entry)

    if (user) {
      scheduleAutoFlush()
    }
    return {
      queued: true,
      pendingCount: await pendingCount(),
      collection,
      recordId,
      op,
      baseRev,
      rev,
      eventId: entry.eventId,
    }
  }

  async function pull(pullOptions?: MortixSyncPullOptions): Promise<MortixSyncPullResult> {
    const user = await fetchMe(true)
    if (!user) {
      return {
        appId,
        loggedIn: false,
        skipped: true,
        changes: [],
        nextSeq: pullOptions?.sinceSeq ?? 0,
        hasMore: false,
        cursor: 0,
      }
    }

    const sinceSeq = pullOptions?.sinceSeq ?? (await readCursor(user))
    const limit = Math.min(Math.max(Math.floor(pullOptions?.limit ?? 200), 1), 1000)
    const params = new URLSearchParams({
      appId,
      sinceSeq: String(Math.max(0, Math.floor(sinceSeq))),
      limit: String(limit),
    })
    if (pullOptions?.collection) {
      params.set('collection', pullOptions.collection)
    }

    let res: Response
    try {
      res = await apiFetch(`/api/sync/pull?${params.toString()}`, { cache: 'no-store' })
    } catch (err) {
      throw new Error(`拉取同步数据失败：${err instanceof Error ? err.message : '网络错误'}`)
    }
    if (res.status === 401) {
      markLoggedOut()
      return {
        appId,
        loggedIn: false,
        skipped: true,
        changes: [],
        nextSeq: sinceSeq,
        hasMore: false,
        cursor: 0,
      }
    }
    if (!res.ok) {
      const message = await res.text().catch(() => '')
      throw new Error(`拉取同步数据失败（HTTP ${res.status}）${message ? `：${message}` : ''}`)
    }
    const data = (await res.json()) as MortixSyncPullResponse
    const changes: MortixSyncChangeEnvelope[] = Array.isArray(data.changes) ? data.changes : []
    if (changes.length > 0) {
      await idbPutMany(
        STORE_REVS,
        changes.map((change) =>
          buildRevRecord(user, change.collection, change.recordId, change.rev, change.op === 'delete'),
        ),
      )
    }
    let cursor = await readCursor(user)
    if (pullOptions?.advanceCursor !== false) {
      cursor = await writeCursor(user, data.nextSeq ?? sinceSeq)
    }
    return {
      appId,
      loggedIn: true,
      changes,
      nextSeq: data.nextSeq ?? sinceSeq,
      hasMore: Boolean(data.hasMore),
      cursor,
    }
  }

  async function doFlush(): Promise<MortixSyncFlushResult> {
    const user = await fetchMe(true)
    if (!user) {
      return {
        appId,
        ok: true,
        loggedIn: false,
        skipped: true,
        acceptedEventIds: [],
        accepted: [],
        conflicts: [],
        serverSeq: 0,
        remaining: await pendingCount(),
      }
    }

    const allEntries = await idbGetAllByApp<OutboxEntry>(STORE_OUTBOX, appId)
    let roundEntries = allEntries.filter(
      (entry) => entry.ownerUserId === null || entry.ownerUserId === user.id,
    )

    const acceptedEventIds: string[] = []
    const accepted: MortixSyncAcceptedChange[] = []
    const conflicts: MortixSyncConflict[] = []
    let serverSeq = 0

    try {
      for (let round = 0; round < 2 && roundEntries.length > 0; round++) {
        const nextRound: OutboxEntry[] = []
        for (let i = 0; i < roundEntries.length; i += MAX_PUSH_BATCH) {
          const batch = roundEntries.slice(i, i + MAX_PUSH_BATCH)
          const changes: MortixSyncPushChange[] = batch.map((entry) => ({
            eventId: entry.eventId,
            collection: entry.collection,
            recordId: entry.recordId,
            baseRev: entry.baseRev,
            rev: entry.rev,
            op: entry.op,
            payload: entry.op === 'upsert' ? entry.payload : undefined,
            updatedAt: entry.updatedAt,
          }))

          let res: Response
          try {
            res = await apiFetch('/api/sync/push', {
              method: 'POST',
              body: JSON.stringify({
                appId,
                clientId: getMortixClientId(),
                changes,
              }),
            })
          } catch (err) {
            return {
              appId,
              ok: false,
              loggedIn: true,
              skipped: true,
              error: `推送同步数据失败：${err instanceof Error ? err.message : '网络错误'}`,
              acceptedEventIds,
              accepted,
              conflicts,
              serverSeq,
              remaining: await pendingCount(),
            }
          }

          if (res.status === 401) {
            markLoggedOut()
            return {
              appId,
              ok: false,
              loggedIn: false,
              skipped: true,
              error: '登录状态已失效，请重新登录',
              acceptedEventIds,
              accepted,
              conflicts,
              serverSeq,
              remaining: await pendingCount(),
            }
          }
          if (!res.ok) {
            const text = await res.text().catch(() => '')
            return {
              appId,
              ok: false,
              loggedIn: true,
              skipped: true,
              error: `推送同步数据失败（HTTP ${res.status}）${text ? `：${text}` : ''}`,
              acceptedEventIds,
              accepted,
              conflicts,
              serverSeq,
              remaining: await pendingCount(),
            }
          }

          const data = (await res.json()) as MortixSyncPushResponse
          const batchAccepted = Array.isArray(data.accepted) ? data.accepted : []
          const batchConflicts = Array.isArray(data.conflicts) ? data.conflicts : []
          acceptedEventIds.push(...(data.acceptedEventIds ?? []))
          accepted.push(...batchAccepted)
          conflicts.push(...batchConflicts)
          serverSeq = Math.max(serverSeq, Number(data.serverSeq) || 0)

          const entryByEventId = new Map(batch.map((entry) => [entry.eventId, entry]))
          const currentEntries = await idbGetMany<OutboxEntry>(
            STORE_OUTBOX,
            batch.map((entry) => entry.id),
          )
          const outboxDeletes: Array<{ id: string; eventId: string }> = []
          const outboxPuts: Array<{ record: OutboxEntry; expectedEventId: string }> = []
          const revRecords: RevRecord[] = []
          const conflictPuts: StoredConflict[] = []

          for (const item of batchAccepted) {
            const entry = entryByEventId.get(item.eventId)
            const current = entry ? currentEntries.get(entry.id) : undefined
            if (current && current.eventId === item.eventId) {
              outboxDeletes.push({ id: current.id, eventId: item.eventId })
            }
            if (!item.duplicate) {
              revRecords.push(
                buildRevRecord(user, item.collection, item.recordId, item.rev, item.op === 'delete'),
              )
            }
          }

          for (const conflict of batchConflicts) {
            const entry = entryByEventId.get(conflict.eventId)
            if (!entry) continue
            const current = currentEntries.get(entry.id)
            if (!current || current.eventId !== entry.eventId) continue

            revRecords.push(
              buildRevRecord(
                user,
                conflict.serverRecord.collection,
                conflict.serverRecord.recordId,
                conflict.serverRecord.rev,
                conflict.serverRecord.deleted,
              ),
            )

            if (entry.strategy === 'lww') {
              const rebased: OutboxEntry = {
                ...current,
                baseRev: conflict.serverRecord.rev,
                rev: conflict.serverRecord.rev + 1,
                eventId: randomEventId(),
                updatedAt: Date.now(),
                ownerUserId: user.id,
              }
              outboxPuts.push({ record: rebased, expectedEventId: entry.eventId })
              nextRound.push(rebased)
            } else {
              outboxDeletes.push({ id: current.id, eventId: entry.eventId })
              const stored: StoredConflict = {
                id: conflictId(appId, entry.collection, entry.recordId),
                appId,
                collection: entry.collection,
                recordId: entry.recordId,
                ownerUserId: user.id,
                strategy: entry.strategy,
                local: {
                  op: entry.op,
                  payload: entry.payload,
                  updatedAt: entry.updatedAt,
                  baseRev: entry.baseRev,
                  rev: entry.rev,
                  eventId: entry.eventId,
                },
                server: conflict.serverRecord,
                serverSeq: conflict.serverSeq,
                createdAt: Date.now(),
              }
              conflictPuts.push(stored)
            }
          }

          await Promise.all([
            idbMutateOutbox(outboxDeletes, outboxPuts),
            idbPutMany(STORE_REVS, revRecords),
            idbPutMany(STORE_CONFLICTS, conflictPuts),
          ])
        }
        roundEntries = nextRound
      }
    } catch (err) {
      return {
        appId,
        ok: false,
        loggedIn: true,
        skipped: true,
        error: err instanceof Error ? err.message : '同步推送失败',
        acceptedEventIds,
        accepted,
        conflicts,
        serverSeq,
        remaining: await pendingCount(),
      }
    }

    return {
      appId,
      ok: true,
      loggedIn: true,
      acceptedEventIds,
      accepted,
      conflicts,
      serverSeq,
      remaining: await pendingCount(),
    }
  }

  function flush(): Promise<MortixSyncFlushResult> {
    if (flushInFlight) return flushInFlight
    const task = doFlush().finally(() => {
      flushInFlight = null
    })
    flushInFlight = task
    return task
  }

  async function getCursor(): Promise<number> {
    const user = await fetchMe()
    if (!user) return 0
    return readCursor(user)
  }

  async function setCursor(seq: number): Promise<void> {
    const user = await fetchMe()
    if (!user) return
    await writeCursor(user, seq)
  }

  async function getConflicts(): Promise<MortixSyncConflictRecord[]> {
    const items = await idbGetAllByApp<StoredConflict>(STORE_CONFLICTS, appId)
    const user = cachedMe ? cachedMe.user : await fetchMe()
    const visible = user
      ? items.filter((item) => item.ownerUserId === null || item.ownerUserId === user.id)
      : items.filter((item) => item.ownerUserId === null)
    return visible.sort((a, b) => b.createdAt - a.createdAt)
  }

  async function resolveConflict(id: string, resolution: 'keep-local' | 'keep-server'): Promise<void> {
    const conflict = await idbGet<StoredConflict>(STORE_CONFLICTS, id)
    if (!conflict) return
    if (resolution === 'keep-local') {
      const user = await fetchMe()
      const now = Date.now()
      const entry: OutboxEntry = {
        id: outboxId(appId, conflict.collection, conflict.recordId),
        appId,
        collection: conflict.collection,
        recordId: conflict.recordId,
        op: conflict.local.op,
        payload: conflict.local.op === 'upsert' ? conflict.local.payload : null,
        baseRev: conflict.server.rev,
        rev: conflict.server.rev + 1,
        updatedAt: now,
        createdAt: now,
        eventId: randomEventId(),
        strategy: 'conflict-copy',
        ownerUserId: user?.id ?? null,
      }
      await idbPut(STORE_OUTBOX, entry)
      await idbDelete(STORE_CONFLICTS, id)
      if (user) scheduleAutoFlush()
      return
    }
    await idbDelete(STORE_CONFLICTS, id)
  }

  async function clear(): Promise<void> {
    const [outbox, revs, conflicts, cursors] = await Promise.all([
      idbGetAllByApp<OutboxEntry>(STORE_OUTBOX, appId),
      idbGetAllByApp<RevRecord>(STORE_REVS, appId),
      idbGetAllByApp<StoredConflict>(STORE_CONFLICTS, appId),
      idbGetAll<CursorRecord>(STORE_CURSORS),
    ])
    await Promise.all([
      idbDeleteMany(STORE_OUTBOX, outbox.map((item) => item.id)),
      idbDeleteMany(STORE_REVS, revs.map((item) => item.id)),
      idbDeleteMany(STORE_CONFLICTS, conflicts.map((item) => item.id)),
      idbDeleteMany(
        STORE_CURSORS,
        cursors.filter((item) => item.appId === appId).map((item) => item.id),
      ),
    ])
  }

  async function status(): Promise<MortixSyncStatus> {
    const user = await fetchMe(true)
    return { appId, loggedIn: Boolean(user), user }
  }

  return {
    status,
    upsert: (collection, recordId, payload, writeOptions) =>
      enqueue('upsert', collection, recordId, payload, writeOptions),
    delete: (collection, recordId, writeOptions) =>
      enqueue('delete', collection, recordId, null, writeOptions),
    flush,
    pull,
    getCursor,
    setCursor,
    getPendingCount: pendingCount,
    getConflicts,
    resolveConflict,
    clear,
  }
}

export async function clearMortixSyncAppData(appId: string): Promise<void> {
  const engine = createMortixSyncEngine({ appId, autoFlush: false })
  await engine.clear()
}
