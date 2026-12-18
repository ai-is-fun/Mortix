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

  const acceptedEventIds: string[] = []
  const accepted: Record<string, unknown>[] = []
  const conflicts: SyncConflict[] = []
  let lastSeq = 0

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

    // 1. 幂等：同一用户下 eventId 已存在则直接视为已接受
    const duplicate = await env.DB.prepare(
      'SELECT seq FROM sync_changes WHERE user_id = ? AND event_id = ?',
    )
      .bind(user.id, eventId)
      .first<{ seq: number }>()
    if (duplicate) {
      acceptedEventIds.push(eventId)
      accepted.push({ eventId, collection, recordId, op, rev: requestedRev, seq: duplicate.seq, duplicate: true })
      lastSeq = Math.max(lastSeq, duplicate.seq)
      continue
    }

    // 2. 读取服务端当前状态，检查乐观并发冲突
    const current = await env.DB.prepare(
      `SELECT collection, record_id, rev, deleted, payload, updated_seq, updated_at, client_id
       FROM sync_records
       WHERE user_id = ? AND app_id = ? AND collection = ? AND record_id = ?`,
    )
      .bind(user.id, appId, collection, recordId)
      .first<SyncRecordRow>()

    const currentRev = current?.rev ?? 0
    if (current && currentRev > baseRev) {
      conflicts.push({
        eventId,
        collection,
        recordId,
        baseRev,
        rev: requestedRev,
        serverSeq: current.updated_seq,
        serverRecord: {
          collection: current.collection,
          recordId: current.record_id,
          rev: current.rev,
          deleted: Boolean(current.deleted),
          payload: Boolean(current.deleted) ? null : safeJsonParse<unknown>(current.payload, null),
          updatedAt: current.updated_at,
          clientId: current.client_id,
        },
      })
      continue
    }

    const newRev = Math.max(requestedRev, currentRev + 1, baseRev + 1)
    const deletedFlag = op === 'delete' ? 1 : 0

    // 3. 原子写入变更日志与当前态快照
    try {
      const results = await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO sync_changes
             (user_id, app_id, collection, record_id, rev, op, payload, updated_at, client_id, event_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(user.id, appId, collection, recordId, newRev, op, payloadJson, updatedAt, clientId, eventId),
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
          user.id,
          appId,
          collection,
          recordId,
          newRev,
          deletedFlag,
          payloadJson,
          user.id,
          eventId,
          updatedAt,
          clientId,
        ),
      ])
      const seq = Number(results[0]?.meta?.last_row_id ?? 0)
      acceptedEventIds.push(eventId)
      accepted.push({ eventId, collection, recordId, op, rev: newRev, seq })
      lastSeq = Math.max(lastSeq, seq)
    } catch (err) {
      // 并发情况下 eventId 可能被另一请求先写入，按幂等语义处理
      const retryDuplicate = await env.DB.prepare(
        'SELECT seq FROM sync_changes WHERE user_id = ? AND event_id = ?',
      )
        .bind(user.id, eventId)
        .first<{ seq: number }>()
      if (retryDuplicate) {
        acceptedEventIds.push(eventId)
        accepted.push({ eventId, collection, recordId, op, rev: requestedRev, seq: retryDuplicate.seq, duplicate: true })
        lastSeq = Math.max(lastSeq, retryDuplicate.seq)
        continue
      }
      throw new HttpError(
        500,
        `写入同步变更失败：${err instanceof Error ? err.message : '未知错误'}`,
        'sync_write_failed',
      )
    }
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
