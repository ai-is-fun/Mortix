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
