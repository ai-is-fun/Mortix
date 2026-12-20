import type { AuthUser, Env } from './types.js'
import { HttpError, jsonResponse, readJson, safeJsonParse } from './utils.js'

const MAX_ORDER_ENTRIES = 500
const MAX_APP_ID_LENGTH = 128

interface LauncherOrderRow {
  order_json: string
  updated_at: number
}

function normalizeOrder(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    throw new HttpError(400, 'appIds 必须为数组', 'invalid_order')
  }
  if (raw.length > MAX_ORDER_ENTRIES) {
    throw new HttpError(400, `排序最多包含 ${MAX_ORDER_ENTRIES} 个应用`, 'invalid_order')
  }
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new HttpError(400, 'appIds 元素必须为字符串', 'invalid_order')
    }
    const id = item.trim()
    if (!id) continue
    if (id.length > MAX_APP_ID_LENGTH) {
      throw new HttpError(400, 'appIds 元素格式无效', 'invalid_order')
    }
    if (seen.has(id)) continue
    seen.add(id)
    result.push(id)
  }
  return result
}

export async function handleGetLauncherOrder(env: Env, user: AuthUser): Promise<Response> {
  const row = await env.DB.prepare(
    'SELECT order_json, updated_at FROM user_launcher_order WHERE user_id = ?',
  )
    .bind(user.id)
    .first<LauncherOrderRow>()
  const parsed = row ? safeJsonParse<unknown>(row.order_json, []) : []
  let appIds: string[] = []
  try {
    appIds = normalizeOrder(parsed)
  } catch {
    appIds = []
  }
  return jsonResponse({
    ok: true,
    appIds,
    updatedAt: row?.updated_at ?? null,
  })
}

export async function handlePutLauncherOrder(
  request: Request,
  env: Env,
  user: AuthUser,
): Promise<Response> {
  const body = await readJson<{ appIds?: unknown }>(request)
  const appIds = normalizeOrder(body.appIds)
  const now = Date.now()
  await env.DB.prepare(
    `INSERT INTO user_launcher_order (user_id, order_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       order_json = excluded.order_json,
       updated_at = excluded.updated_at`,
  )
    .bind(user.id, JSON.stringify(appIds), now)
    .run()
  return jsonResponse({ ok: true, appIds, updatedAt: now })
}
