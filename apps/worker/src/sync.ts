import { isValidAppId } from '@mortix/sdk'
import type { AuthUser, Env, SyncChangeRow, SyncConflict, SyncPushChangeInput, SyncRecordRow } from './types.js'
import {
  HttpError,
  jsonResponse,
  normalizeTimestamp,
  readJson,
  safeJsonParse,
} from './utils.js'

const MAX_CHANGES_PER_PUSH = 500
const MAX_PAYLOAD_BYTES = 256 * 1024

function validateIdentifier(raw: unknown, field: string, maxLength: number): string {
  if (typeof raw !== 'string') {
    throw new HttpError(400, `${field} 必须为字符串`, 'invalid_change')
  }
  const value = raw.trim()
  if (!value || value.length > maxLength) {
    throw new HttpError(400, `${field} 长度需为 1~${maxLength} 个字符`, 'invalid_change')
  }
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) < 32) {
      throw new HttpError(400, `${field} 包含非法控制字符`, 'invalid_change')
    }
  }
  return value
}

function validateAppId(raw: unknown): string {
  if (typeof raw !== 'string' || !isValidAppId(raw)) {
    throw new HttpError(400, '无效的 appId', 'invalid_app_id')
  }
  return raw
}

function mapChangeRow(row: SyncChangeRow): Record<string, unknown> {
  return {
    seq: row.seq,
    collection: row.collection,
    recordId: row.record_id,
    rev: row.rev,
    op: row.op,
    payload: row.op === 'delete' ? null : safeJsonParse<unknown>(row.payload, null),
    updatedAt: row.updated_at,
    clientId: row.client_id,
    eventId: row.event_id,
  }
}

export async function handleSyncPull(
  request: Request,
  env: Env,
  user: AuthUser,
): Promise<Response> {
  const url = new URL(request.url)
  const appIdParam = url.searchParams.get('appId')
  if (!appIdParam) throw new HttpError(400, '缺少 appId 参数', 'invalid_app_id')
  const appId = validateAppId(appIdParam)

  const sinceSeqRaw = url.searchParams.get('sinceSeq')
  const sinceSeq = sinceSeqRaw === null ? 0 : Number(sinceSeqRaw)
  if (!Number.isFinite(sinceSeq) || sinceSeq < 0) {
    throw new HttpError(400, 'sinceSeq 必须为非负整数', 'invalid_since_seq')
  }
  const sinceSeqInt = Math.floor(sinceSeq)

  const limitRaw = url.searchParams.get('limit')
  const limitNum = limitRaw === null ? 200 : Number(limitRaw)
  const limit = Number.isFinite(limitNum) ? Math.min(Math.max(Math.floor(limitNum), 1), 1000) : 200

  const collectionRaw = url.searchParams.get('collection')
  let collection: string | null = null
  if (collectionRaw !== null && collectionRaw.trim()) {
    collection = validateIdentifier(collectionRaw, 'collection', 64)
  }

  const sql = collection
    ? `SELECT seq, collection, record_id, rev, op, payload, updated_at, client_id, event_id
       FROM sync_changes
       WHERE user_id = ? AND app_id = ? AND seq > ? AND collection = ?
       ORDER BY seq ASC
       LIMIT ?`
    : `SELECT seq, collection, record_id, rev, op, payload, updated_at, client_id, event_id
       FROM sync_changes
       WHERE user_id = ? AND app_id = ? AND seq > ?
       ORDER BY seq ASC
       LIMIT ?`

  const statement = collection
    ? env.DB.prepare(sql).bind(user.id, appId, sinceSeqInt, collection, limit + 1)
    : env.DB.prepare(sql).bind(user.id, appId, sinceSeqInt, limit + 1)

  const res = await statement.all<SyncChangeRow>()
  const rows = res.results ?? []
  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  const nextSeq = page.length > 0 ? page[page.length - 1]!.seq : sinceSeqInt

  return jsonResponse({
    ok: true,
    appId,
    changes: page.map(mapChangeRow),
    nextSeq,
    hasMore,
    serverTime: Date.now(),
  })
}

const MAX_ADMIN_PAGE_LIMIT = 500

function parseAdminPagination(url: URL): { limit: number; offset: number } {
  const limitRaw = url.searchParams.get('limit')
  const limitNum = limitRaw === null ? 100 : Number(limitRaw)
  const limit = Number.isFinite(limitNum)
    ? Math.min(Math.max(Math.floor(limitNum), 1), MAX_ADMIN_PAGE_LIMIT)
    : 100
  const offsetRaw = url.searchParams.get('offset')
  const offsetNum = offsetRaw === null ? 0 : Number(offsetRaw)
  const offset = Number.isFinite(offsetNum) ? Math.max(Math.floor(offsetNum), 0) : 0
  return { limit, offset }
}

function parseOptionalFilter(raw: string | null, field: string, maxLength: number): string | null {
  if (raw === null) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  return validateIdentifier(trimmed, field, maxLength)
}

interface AdminSyncSummaryAggRow {
  user_id: string
  app_id: string
  records?: number
  deleted_records?: number | null
  changes?: number
  last_updated_at: number | null
}

interface AdminSyncRecordRow {
  user_id: string
  app_id: string
  collection: string
  record_id: string
  rev: number
  deleted: number
  payload: string | null
  updated_seq: number
  updated_at: number
  client_id: string | null
}

interface AdminSyncChangeRow extends SyncChangeRow {
  user_id: string
  app_id: string
}

function mapAdminRecordRow(row: AdminSyncRecordRow): Record<string, unknown> {
  const deleted = Boolean(row.deleted)
  return {
    userId: row.user_id,
    appId: row.app_id,
    collection: row.collection,
    recordId: row.record_id,
    rev: row.rev,
    deleted,
    payload: deleted ? null : safeJsonParse<unknown>(row.payload, null),
    updatedSeq: row.updated_seq,
    updatedAt: row.updated_at,
    clientId: row.client_id,
  }
}

function mapAdminChangeRow(row: AdminSyncChangeRow): Record<string, unknown> {
  return {
    seq: row.seq,
    userId: row.user_id,
    appId: row.app_id,
    collection: row.collection,
    recordId: row.record_id,
    rev: row.rev,
    op: row.op,
    payload: row.op === 'delete' ? null : safeJsonParse<unknown>(row.payload, null),
    updatedAt: row.updated_at,
    clientId: row.client_id,
    eventId: row.event_id,
  }
}

export async function handleAdminSyncSummary(env: Env): Promise<Response> {
  const [recordRowsRes, changeRowsRes, usersRes, appsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT user_id, app_id, COUNT(*) AS records,
              SUM(CASE WHEN deleted = 1 THEN 1 ELSE 0 END) AS deleted_records,
              MAX(updated_at) AS last_updated_at
       FROM sync_records
       GROUP BY user_id, app_id`,
    ).all<AdminSyncSummaryAggRow>(),
    env.DB.prepare(
      `SELECT user_id, app_id, COUNT(*) AS changes, MAX(updated_at) AS last_updated_at
       FROM sync_changes
       GROUP BY user_id, app_id`,
    ).all<AdminSyncSummaryAggRow>(),
    env.DB.prepare('SELECT id, username, display_name FROM users').all<{
      id: string
      username: string
      display_name: string | null
    }>(),
    env.DB.prepare(
      `SELECT a.id, v.version, v.manifest_json
       FROM apps a
       LEFT JOIN app_versions v ON v.app_id = a.id AND v.is_current = 1`,
    ).all<{ id: string; version: string | null; manifest_json: string | null }>(),
  ])

  const users = new Map<string, { username: string; displayName: string | null }>()
  for (const row of usersRes.results ?? []) {
    users.set(row.id, { username: row.username, displayName: row.display_name })
  }
  const apps = new Map<string, { name: string; version: string | null }>()
  for (const row of appsRes.results ?? []) {
    const manifest = safeJsonParse<{ name?: string }>(row.manifest_json, {})
    apps.set(row.id, { name: manifest.name ?? row.id, version: row.version ?? null })
  }

  const items = new Map<
    string,
    {
      userId: string
      username: string
      displayName: string | null
      appId: string
      appName: string
      appVersion: string | null
      records: number
      deletedRecords: number
      changes: number
      lastUpdatedAt: number | null
    }
  >()

  const ensureItem = (userId: string, appId: string) => {
    const key = `${userId}::${appId}`
    let item = items.get(key)
    if (!item) {
      const userInfo = users.get(userId)
      const appInfo = apps.get(appId)
      item = {
        userId,
        username: userInfo?.username ?? userId,
        displayName: userInfo?.displayName ?? null,
        appId,
        appName: appInfo?.name ?? appId,
        appVersion: appInfo?.version ?? null,
        records: 0,
        deletedRecords: 0,
        changes: 0,
        lastUpdatedAt: null,
      }
      items.set(key, item)
    }
    return item
  }

  for (const row of recordRowsRes.results ?? []) {
    const item = ensureItem(row.user_id, row.app_id)
    item.records = Number(row.records ?? 0)
    item.deletedRecords = Number(row.deleted_records ?? 0)
    if (row.last_updated_at !== null && row.last_updated_at !== undefined) {
      item.lastUpdatedAt = Math.max(item.lastUpdatedAt ?? 0, Number(row.last_updated_at))
    }
  }
  for (const row of changeRowsRes.results ?? []) {
    const item = ensureItem(row.user_id, row.app_id)
    item.changes = Number(row.changes ?? 0)
    if (row.last_updated_at !== null && row.last_updated_at !== undefined) {
      item.lastUpdatedAt = Math.max(item.lastUpdatedAt ?? 0, Number(row.last_updated_at))
    }
  }

  const summary = Array.from(items.values()).sort(
    (a, b) =>
      (b.lastUpdatedAt ?? 0) - (a.lastUpdatedAt ?? 0) ||
      a.username.localeCompare(b.username) ||
      a.appId.localeCompare(b.appId),
  )
  const totals = summary.reduce(
    (acc, item) => {
      acc.records += item.records
      acc.deletedRecords += item.deletedRecords
      acc.changes += item.changes
      return acc
    },
    { records: 0, deletedRecords: 0, changes: 0 },
  )

  return jsonResponse({ ok: true, summary, totals })
}

export async function handleAdminListSyncRecords(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  const userId = parseOptionalFilter(url.searchParams.get('userId'), 'userId', 128)
  const appIdRaw = parseOptionalFilter(url.searchParams.get('appId'), 'appId', 64)
  const appId = appIdRaw ? validateAppId(appIdRaw) : null
  const collection = parseOptionalFilter(url.searchParams.get('collection'), 'collection', 64)
  const { limit, offset } = parseAdminPagination(url)

  const where: string[] = []
  const bindings: unknown[] = []
  if (userId) {
    where.push('user_id = ?')
    bindings.push(userId)
  }
  if (appId) {
    where.push('app_id = ?')
    bindings.push(appId)
  }
  if (collection) {
    where.push('collection = ?')
    bindings.push(collection)
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''

  const totalRow = await env.DB.prepare(`SELECT COUNT(*) AS count FROM sync_records ${whereSql}`)
    .bind(...bindings)
    .first<{ count: number }>()
  const rowsRes = await env.DB.prepare(
    `SELECT user_id, app_id, collection, record_id, rev, deleted, payload, updated_seq,
            updated_at, client_id
     FROM sync_records
     ${whereSql}
     ORDER BY updated_at DESC, user_id ASC, app_id ASC, collection ASC, record_id ASC
     LIMIT ? OFFSET ?`,
  )
    .bind(...bindings, limit, offset)
    .all<AdminSyncRecordRow>()

  const total = Number(totalRow?.count ?? 0)
  const records = (rowsRes.results ?? []).map(mapAdminRecordRow)
  return jsonResponse({
    ok: true,
    records,
    total,
    limit,
    offset,
    hasMore: offset + records.length < total,
  })
}

export async function handleAdminListSyncChanges(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  const userId = parseOptionalFilter(url.searchParams.get('userId'), 'userId', 128)
  const appIdRaw = parseOptionalFilter(url.searchParams.get('appId'), 'appId', 64)
  const appId = appIdRaw ? validateAppId(appIdRaw) : null
  const collection = parseOptionalFilter(url.searchParams.get('collection'), 'collection', 64)
  const { limit, offset } = parseAdminPagination(url)

  const where: string[] = []
  const bindings: unknown[] = []
  if (userId) {
    where.push('user_id = ?')
    bindings.push(userId)
  }
  if (appId) {
    where.push('app_id = ?')
    bindings.push(appId)
  }
  if (collection) {
    where.push('collection = ?')
    bindings.push(collection)
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''

  const totalRow = await env.DB.prepare(`SELECT COUNT(*) AS count FROM sync_changes ${whereSql}`)
    .bind(...bindings)
    .first<{ count: number }>()
  const rowsRes = await env.DB.prepare(
    `SELECT seq, user_id, app_id, collection, record_id, rev, op, payload, updated_at,
            client_id, event_id
     FROM sync_changes
     ${whereSql}
     ORDER BY seq DESC
     LIMIT ? OFFSET ?`,
  )
    .bind(...bindings, limit, offset)
    .all<AdminSyncChangeRow>()

  const total = Number(totalRow?.count ?? 0)
  const changes = (rowsRes.results ?? []).map(mapAdminChangeRow)
  return jsonResponse({
    ok: true,
    changes,
    total,
    limit,
    offset,
    hasMore: offset + changes.length < total,
  })
}

interface PreparedPushChange {
  eventId: string
  collection: string
  recordId: string
  op: 'upsert' | 'delete'
  baseRev: number
  requestedRev: number
  updatedAt: number
  payloadJson: string | null
}

interface PendingPushWrite {
  change: PreparedPushChange
  newRev: number
}

interface LocalRecordState {
  collection: string
  recordId: string
  rev: number
  deleted: boolean
  payload: unknown
  updatedSeq: number | null
  updatedAt: number
  clientId: string | null
  /** 本次请求中最后一条写入该记录的 eventId（其 seq 需在写入后回填） */
  pendingEventId: string | null
}

// D1 单次 batch 算一次查询，按批组织写入可避免细粒度同步产生的大量往返
const PUSH_WRITE_BATCH_CHANGES = 100

function recordStateKey(collection: string, recordId: string): string {
  return `${collection}\u0000${recordId}`
}

async function fetchExistingEventSeqs(
  env: Env,
  userId: string,
  eventIds: string[],
): Promise<Map<string, number>> {
  const map = new Map<string, number>()
  if (eventIds.length === 0) return map
  const res = await env.DB.prepare(
    `SELECT event_id, seq FROM sync_changes
     WHERE user_id = ? AND event_id IN (SELECT value FROM json_each(?))`,
  )
    .bind(userId, JSON.stringify(Array.from(new Set(eventIds))))
    .all<{ event_id: string; seq: number }>()
  for (const row of res.results ?? []) {
    map.set(row.event_id, row.seq)
  }
  return map
}

function buildPushWriteStatements(
  env: Env,
  userId: string,
  appId: string,
  clientId: string,
  writes: PendingPushWrite[],
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = []
  for (const { change, newRev } of writes) {
    const deletedFlag = change.op === 'delete' ? 1 : 0
    statements.push(
      env.DB.prepare(
        `INSERT INTO sync_changes
           (user_id, app_id, collection, record_id, rev, op, payload, updated_at, client_id, event_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        userId,
        appId,
        change.collection,
        change.recordId,
        newRev,
        change.op,
        change.payloadJson,
        change.updatedAt,
        clientId,
        change.eventId,
      ),
      env.DB.prepare(
        `INSERT INTO sync_records
           (user_id, app_id, collection, record_id, rev, deleted, payload, updated_seq, updated_at, client_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT seq FROM sync_changes WHERE user_id = ? AND event_id = ?), ?, ?)
         ON CONFLICT(user_id, app_id, collection, record_id) DO UPDATE SET
           rev = excluded.rev,
           deleted = excluded.deleted,
           payload = excluded.payload,
           updated_seq = excluded.updated_seq,
           updated_at = excluded.updated_at,
           client_id = excluded.client_id`,
      ).bind(
        userId,
        appId,
        change.collection,
        change.recordId,
        newRev,
        deletedFlag,
        change.payloadJson,
        userId,
        change.eventId,
        change.updatedAt,
        clientId,
      ),
    )
  }
  return statements
}

export async function handleSyncPush(
  request: Request,
  env: Env,
  user: AuthUser,
): Promise<Response> {
  const body = await readJson<{
    appId?: unknown
    clientId?: unknown
    changes?: unknown
  }>(request, 4 * 1024 * 1024)

  const appId = validateAppId(body.appId)
  const clientId =
    typeof body.clientId === 'string' && body.clientId.trim()
      ? validateIdentifier(body.clientId, 'clientId', 64)
      : 'unknown-client'

  if (!Array.isArray(body.changes)) {
    throw new HttpError(400, 'changes 必须为数组', 'invalid_changes')
  }
  if (body.changes.length > MAX_CHANGES_PER_PUSH) {
    throw new HttpError(400, `单次 push 最多包含 ${MAX_CHANGES_PER_PUSH} 条变更`, 'too_many_changes')
  }

  const prepared: PreparedPushChange[] = []
  for (const rawItem of body.changes) {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      throw new HttpError(400, '变更项格式无效', 'invalid_change')
    }
    const item = rawItem as Record<string, unknown>
    const change = item as unknown as SyncPushChangeInput

    const eventId = validateIdentifier(change.eventId, 'eventId', 128)
    const collection = validateIdentifier(change.collection, 'collection', 64)
    const recordId = validateIdentifier(change.recordId, 'recordId', 128)
    if (change.op !== 'upsert' && change.op !== 'delete') {
      throw new HttpError(400, 'op 只能为 upsert 或 delete', 'invalid_change')
    }
    const op = change.op
    const baseRev =
      typeof change.baseRev === 'number' && Number.isFinite(change.baseRev) && change.baseRev >= 0
        ? Math.floor(change.baseRev)
        : 0
    const requestedRev =
      typeof change.rev === 'number' && Number.isFinite(change.rev) && change.rev >= 0
        ? Math.floor(change.rev)
        : baseRev + 1
    const updatedAt = normalizeTimestamp(change.updatedAt)

    let payloadJson: string | null = null
    if (op === 'upsert') {
      const serialized = JSON.stringify(change.payload === undefined ? null : change.payload)
      if (typeof serialized !== 'string') {
        throw new HttpError(400, 'payload 必须为可序列化的 JSON 数据', 'invalid_payload')
      }
      if (new TextEncoder().encode(serialized).byteLength > MAX_PAYLOAD_BYTES) {
        throw new HttpError(
          400,
          `单条变更 payload 过大（最大 ${Math.round(MAX_PAYLOAD_BYTES / 1024)} KB），大文件请走对象存储`,
          'payload_too_large',
        )
      }
      payloadJson = serialized
    }

    prepared.push({
      eventId,
      collection,
      recordId,
      op,
      baseRev,
      requestedRev,
      updatedAt,
      payloadJson,
    })
  }

  const acceptedEventIds: string[] = []
  const accepted: Record<string, unknown>[] = []
  const conflicts: SyncConflict[] = []

  if (prepared.length === 0) {
    return jsonResponse({
      ok: true,
      appId,
      acceptedEventIds,
      accepted,
      conflicts,
      serverSeq: 0,
      serverTime: Date.now(),
    })
  }

  // 先用一次 D1 batch 批量读取已存在的 eventId 与相关记录当前状态
  const uniqueEventIds = Array.from(new Set(prepared.map((change) => change.eventId)))
  const uniqueRecordPairs = new Map<string, [string, string]>()
  for (const change of prepared) {
    const key = recordStateKey(change.collection, change.recordId)
    if (!uniqueRecordPairs.has(key)) {
      uniqueRecordPairs.set(key, [change.collection, change.recordId])
    }
  }

  const readResults = await env.DB.batch([
    env.DB.prepare(
      `SELECT event_id, seq FROM sync_changes
       WHERE user_id = ? AND event_id IN (SELECT value FROM json_each(?))`,
    ).bind(user.id, JSON.stringify(uniqueEventIds)),
    env.DB.prepare(
      `SELECT r.collection, r.record_id, r.rev, r.deleted, r.payload, r.updated_seq,
              r.updated_at, r.client_id
       FROM sync_records r
       JOIN json_each(?) AS j
         ON r.collection = json_extract(j.value, '$[0]')
        AND r.record_id = json_extract(j.value, '$[1]')
       WHERE r.user_id = ? AND r.app_id = ?`,
    ).bind(JSON.stringify(Array.from(uniqueRecordPairs.values())), user.id, appId),
  ])

  const existingEventRows =
    (readResults[0] as unknown as
      | { results?: Array<{ event_id: string; seq: number }> }
      | undefined)?.results ?? []
  const recordRows =
    (readResults[1] as unknown as { results?: SyncRecordRow[] } | undefined)?.results ?? []

  const existingEventSeq = new Map<string, number>()
  for (const row of existingEventRows) {
    existingEventSeq.set(row.event_id, row.seq)
  }

  const recordStates = new Map<string, LocalRecordState>()
  for (const row of recordRows) {
    recordStates.set(recordStateKey(row.collection, row.record_id), {
      collection: row.collection,
      recordId: row.record_id,
      rev: row.rev,
      deleted: Boolean(row.deleted),
      payload: Boolean(row.deleted) ? null : safeJsonParse<unknown>(row.payload, null),
      updatedSeq: row.updated_seq,
      updatedAt: row.updated_at,
      clientId: row.client_id,
      pendingEventId: null,
    })
  }

  const pendingWrites: PendingPushWrite[] = []
  const entriesByPendingEventId = new Map<string, Record<string, unknown>[]>()
  const conflictSeqWaiters: Array<{ conflict: SyncConflict; eventId: string }> = []

  const markEntriesAsDuplicate = (
    eventId: string,
    requestedRev: number,
    seq: number,
  ): void => {
    const entries = entriesByPendingEventId.get(eventId)
    if (!entries) return
    for (const entry of entries) {
      entry.seq = seq
      entry.rev = requestedRev
      entry.duplicate = true
    }
  }

  // 按请求顺序在内存中模拟写入/冲突，再统一落库，保持与逐条处理一致的语义
  for (const change of prepared) {
    const { eventId, collection, recordId, op, baseRev, requestedRev } = change

    // 1. 幂等：同一用户下 eventId 已存在则直接视为已接受
    const existingSeq = existingEventSeq.get(eventId)
    if (existingSeq !== undefined) {
      acceptedEventIds.push(eventId)
      accepted.push({
        eventId,
        collection,
        recordId,
        op,
        rev: requestedRev,
        seq: existingSeq,
        duplicate: true,
      })
      continue
    }

    // 同一请求内重复 eventId 跟随首次接受的写入结果
    if (entriesByPendingEventId.has(eventId)) {
      const duplicateEntry: Record<string, unknown> = {
        eventId,
        collection,
        recordId,
        op,
        rev: requestedRev,
        seq: 0,
        duplicate: true,
      }
      acceptedEventIds.push(eventId)
      accepted.push(duplicateEntry)
      entriesByPendingEventId.get(eventId)!.push(duplicateEntry)
      continue
    }

    // 2. 检查乐观并发冲突
    const key = recordStateKey(collection, recordId)
    const current = recordStates.get(key)
    const currentRev = current?.rev ?? 0
    if (current && currentRev > baseRev) {
      const conflict: SyncConflict = {
        eventId,
        collection,
        recordId,
        baseRev,
        rev: requestedRev,
        serverSeq: current.pendingEventId ? 0 : (current.updatedSeq ?? 0),
        serverRecord: {
          collection: current.collection,
          recordId: current.recordId,
          rev: current.rev,
          deleted: current.deleted,
          payload: current.deleted ? null : current.payload,
          updatedAt: current.updatedAt,
          clientId: current.clientId,
        },
      }
      if (current.pendingEventId) {
        conflictSeqWaiters.push({ conflict, eventId: current.pendingEventId })
      }
      conflicts.push(conflict)
      continue
    }

    const newRev = Math.max(requestedRev, currentRev + 1, baseRev + 1)
    const deleted = op === 'delete'
    const acceptedEntry: Record<string, unknown> = {
      eventId,
      collection,
      recordId,
      op,
      rev: newRev,
      seq: 0,
    }
    acceptedEventIds.push(eventId)
    accepted.push(acceptedEntry)
    entriesByPendingEventId.set(eventId, [acceptedEntry])
    pendingWrites.push({ change, newRev })
    recordStates.set(key, {
      collection,
      recordId,
      rev: newRev,
      deleted,
      payload: deleted || change.payloadJson === null
        ? null
        : safeJsonParse<unknown>(change.payloadJson, null),
      updatedSeq: null,
      updatedAt: change.updatedAt,
      clientId,
      pendingEventId: eventId,
    })
  }

  const seqByEventId = new Map<string, number>()
  for (let offset = 0; offset < pendingWrites.length; offset += PUSH_WRITE_BATCH_CHANGES) {
    let chunk = pendingWrites.slice(offset, offset + PUSH_WRITE_BATCH_CHANGES)
    for (let attempt = 0; chunk.length > 0; ) {
      const statements = buildPushWriteStatements(env, user.id, appId, clientId, chunk)
      try {
        const results = await env.DB.batch(statements)
        for (let i = 0; i < chunk.length; i += 1) {
          const seq = Number(results[i * 2]?.meta?.last_row_id ?? 0)
          seqByEventId.set(chunk[i]!.change.eventId, seq)
        }
        break
      } catch (err) {
        // 并发情况下部分 eventId 可能被另一请求先写入，按幂等语义跳过并重试剩余变更
        const duplicated = await fetchExistingEventSeqs(
          env,
          user.id,
          chunk.map((write) => write.change.eventId),
        )
        let skipped = 0
        const remaining: PendingPushWrite[] = []
        for (const write of chunk) {
          const dupSeq = duplicated.get(write.change.eventId)
          if (dupSeq !== undefined) {
            seqByEventId.set(write.change.eventId, dupSeq)
            markEntriesAsDuplicate(write.change.eventId, write.change.requestedRev, dupSeq)
            skipped += 1
          } else {
            remaining.push(write)
          }
        }
        if (skipped > 0 && remaining.length > 0 && attempt < 1) {
          attempt += 1
          chunk = remaining
          continue
        }
        if (skipped > 0 && remaining.length === 0) {
          chunk = []
          break
        }
        throw new HttpError(
          500,
          `写入同步变更失败：${err instanceof Error ? err.message : '未知错误'}`,
          'sync_write_failed',
        )
      }
    }
  }

  for (const [eventId, entries] of entriesByPendingEventId) {
    const seq = seqByEventId.get(eventId)
    if (seq === undefined) continue
    for (const entry of entries) {
      entry.seq = seq
    }
  }
  for (const waiter of conflictSeqWaiters) {
    const seq = seqByEventId.get(waiter.eventId)
    if (seq !== undefined) waiter.conflict.serverSeq = seq
  }

  let lastSeq = 0
  for (const entry of accepted) {
    const seq = Number(entry.seq)
    if (Number.isFinite(seq)) lastSeq = Math.max(lastSeq, seq)
  }

  return jsonResponse({
    ok: true,
    appId,
    acceptedEventIds,
    accepted,
    conflicts,
    serverSeq: lastSeq,
    serverTime: Date.now(),
  })
}
