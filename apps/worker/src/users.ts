import type { AuthUser, Env, UserRole, UserRow } from './types.js'
import {
  hashPassword,
  HttpError,
  jsonResponse,
  randomId,
  readJson,
} from './utils.js'
import { mapUserRow, validateDisplayName, validatePassword, validateUsername } from './auth.js'

interface AdminUserView extends AuthUser {
  grantedAppIds: string[]
}

export function parseRole(raw: unknown): UserRole {
  if (raw === 'admin' || raw === 'installer' || raw === 'user') return raw
  throw new HttpError(400, 'role 只能为 admin、installer 或 user', 'invalid_role')
}

function parseStatus(raw: unknown): 'active' | 'disabled' {
  if (raw === 'active' || raw === 'disabled') return raw
  throw new HttpError(400, 'status 只能为 active 或 disabled', 'invalid_status')
}

async function loadUser(env: Env, userId: string): Promise<UserRow> {
  const row = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first<UserRow>()
  if (!row) throw new HttpError(404, '用户不存在', 'user_not_found')
  return row
}

export async function handleAdminListUsers(env: Env): Promise<Response> {
  const usersRes = await env.DB.prepare('SELECT * FROM users ORDER BY created_at ASC').all<UserRow>()
  const grantsRes = await env.DB.prepare('SELECT user_id, app_id FROM app_grants').all<{
    user_id: string
    app_id: string
  }>()
  const grantsByUser = new Map<string, string[]>()
  for (const grant of grantsRes.results ?? []) {
    const list = grantsByUser.get(grant.user_id) ?? []
    list.push(grant.app_id)
    grantsByUser.set(grant.user_id, list)
  }
  const users: AdminUserView[] = (usersRes.results ?? []).map((row) => ({
    ...mapUserRow(row),
    grantedAppIds: (grantsByUser.get(row.id) ?? []).sort(),
  }))
  return jsonResponse({ ok: true, users })
}

export async function handleAdminCreateUser(request: Request, env: Env): Promise<Response> {
  const body = await readJson<{
    username?: unknown
    password?: unknown
    displayName?: unknown
    role?: unknown
  }>(request)
  const username = validateUsername(body.username)
  const password = validatePassword(body.password)
  const displayName = validateDisplayName(body.displayName)
  const role = body.role === undefined ? 'user' : parseRole(body.role)

  const existing = await env.DB.prepare('SELECT id FROM users WHERE username = ?')
    .bind(username)
    .first<{ id: string }>()
  if (existing) throw new HttpError(409, '用户名已被占用', 'username_taken')

  const now = Date.now()
  const userId = randomId('usr')
  const passwordHash = await hashPassword(password)
  await env.DB.prepare(
    `INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
  )
    .bind(userId, username, displayName, passwordHash, role, now, now)
    .run()

  const row = await loadUser(env, userId)
  return jsonResponse({ ok: true, user: { ...mapUserRow(row), grantedAppIds: [] } }, { status: 201 })
}

export async function handleAdminUpdateUser(
  request: Request,
  env: Env,
  actor: AuthUser,
  userId: string,
): Promise<Response> {
  const target = await loadUser(env, userId)
  const body = await readJson<{
    displayName?: unknown
    role?: unknown
    status?: unknown
    password?: unknown
  }>(request)

  let nextDisplayName = target.display_name
  let nextRole = target.role
  let nextStatus = target.status
  let nextPasswordHash = target.password_hash

  if (body.displayName !== undefined) {
    nextDisplayName = validateDisplayName(body.displayName)
  }
  if (body.role !== undefined) {
    nextRole = parseRole(body.role)
  }
  if (body.status !== undefined) {
    nextStatus = parseStatus(body.status)
  }
  if (body.password !== undefined) {
    const password = validatePassword(body.password)
    nextPasswordHash = await hashPassword(password)
  }

  if (target.id === actor.id && nextRole !== 'admin') {
    throw new HttpError(400, '不能取消自己的管理员角色', 'self_demote_forbidden')
  }
  if (target.id === actor.id && nextStatus !== 'active') {
    throw new HttpError(400, '不能禁用当前登录的管理员账号', 'self_disable_forbidden')
  }

  const now = Date.now()
  await env.DB.prepare(
    `UPDATE users
     SET display_name = ?, role = ?, status = ?, password_hash = ?, updated_at = ?
     WHERE id = ?`,
  )
    .bind(nextDisplayName, nextRole, nextStatus, nextPasswordHash, now, target.id)
    .run()

  if (target.id !== actor.id && (nextStatus !== 'active' || nextPasswordHash !== target.password_hash)) {
    await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(target.id).run()
  }

  const updated = await loadUser(env, target.id)
  const grantsRes = await env.DB.prepare('SELECT app_id FROM app_grants WHERE user_id = ?')
    .bind(target.id)
    .all<{ app_id: string }>()
  return jsonResponse({
    ok: true,
    user: {
      ...mapUserRow(updated),
      grantedAppIds: (grantsRes.results ?? []).map((r) => r.app_id).sort(),
    },
  })
}

export async function handleAdminDeleteUser(
  env: Env,
  actor: AuthUser,
  userId: string,
): Promise<Response> {
  if (actor.id === userId) {
    throw new HttpError(400, '不能删除当前登录的账号', 'self_delete_forbidden')
  }
  await loadUser(env, userId)

  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM deploy_tokens WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM app_grants WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM sync_changes WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM sync_records WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM users WHERE id = ?').bind(userId),
  ])

  return jsonResponse({ ok: true })
}

async function loadGrantedAppIds(env: Env, userId: string): Promise<string[]> {
  const res = await env.DB.prepare('SELECT app_id FROM app_grants WHERE user_id = ?')
    .bind(userId)
    .all<{ app_id: string }>()
  return (res.results ?? []).map((r) => r.app_id).sort()
}

export async function handleAdminReplaceGrants(
  request: Request,
  env: Env,
  actor: AuthUser,
  userId: string,
): Promise<Response> {
  await loadUser(env, userId)
  const body = await readJson<{ appIds?: unknown }>(request)
  if (!Array.isArray(body.appIds)) {
    throw new HttpError(400, 'appIds 必须为字符串数组', 'invalid_app_ids')
  }
  const appIds = Array.from(
    new Set(
      body.appIds.filter((value): value is string => typeof value === 'string' && value.trim().length > 0).map((v) => v.trim()),
    ),
  )

  for (const appId of appIds) {
    const app = await env.DB.prepare('SELECT id FROM apps WHERE id = ?').bind(appId).first<{ id: string }>()
    if (!app) {
      throw new HttpError(400, `应用不存在：${appId}`, 'app_not_found')
    }
  }

  const now = Date.now()
  const statements: D1PreparedStatement[] = [
    env.DB.prepare('DELETE FROM app_grants WHERE user_id = ?').bind(userId),
    ...appIds.map((appId) =>
      env.DB.prepare(
        'INSERT OR IGNORE INTO app_grants (user_id, app_id, granted_by, created_at) VALUES (?, ?, ?, ?)',
      ).bind(userId, appId, actor.id, now),
    ),
  ]
  await env.DB.batch(statements)
  return jsonResponse({ ok: true, grantedAppIds: await loadGrantedAppIds(env, userId) })
}

export async function handleAdminReplaceAppGrants(
  request: Request,
  env: Env,
  actor: AuthUser,
  appId: string,
): Promise<Response> {
  const app = await env.DB.prepare('SELECT id FROM apps WHERE id = ?').bind(appId).first<{ id: string }>()
  if (!app) throw new HttpError(404, '应用不存在', 'app_not_found')

  const body = await readJson<{ userIds?: unknown }>(request)
  if (!Array.isArray(body.userIds)) {
    throw new HttpError(400, 'userIds 必须为字符串数组', 'invalid_user_ids')
  }
  const userIds = Array.from(
    new Set(
      body.userIds
        .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
        .map((v) => v.trim()),
    ),
  )
  for (const userId of userIds) {
    const user = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(userId).first<{ id: string }>()
    if (!user) throw new HttpError(400, `用户不存在：${userId}`, 'user_not_found')
  }

  const now = Date.now()
  await env.DB.batch([
    env.DB.prepare('DELETE FROM app_grants WHERE app_id = ?').bind(appId),
    ...userIds.map((userId) =>
      env.DB.prepare(
        'INSERT OR IGNORE INTO app_grants (user_id, app_id, granted_by, created_at) VALUES (?, ?, ?, ?)',
      ).bind(userId, appId, actor.id, now),
    ),
  ])
  const res = await env.DB.prepare('SELECT user_id FROM app_grants WHERE app_id = ?')
    .bind(appId)
    .all<{ user_id: string }>()
  return jsonResponse({
    ok: true,
    grantedUserIds: (res.results ?? []).map((r) => r.user_id).sort(),
  })
}

export async function handleAdminAddGrant(
  request: Request,
  env: Env,
  actor: AuthUser,
  userId: string,
): Promise<Response> {
  await loadUser(env, userId)
  const body = await readJson<{ appId?: unknown }>(request)
  if (typeof body.appId !== 'string' || !body.appId.trim()) {
    throw new HttpError(400, 'appId 不能为空', 'invalid_app_id')
  }
  const appId = body.appId.trim()
  const app = await env.DB.prepare('SELECT id FROM apps WHERE id = ?').bind(appId).first<{ id: string }>()
  if (!app) throw new HttpError(404, '应用不存在', 'app_not_found')

  await env.DB.prepare(
    'INSERT OR IGNORE INTO app_grants (user_id, app_id, granted_by, created_at) VALUES (?, ?, ?, ?)',
  )
    .bind(userId, appId, actor.id, Date.now())
    .run()
  return jsonResponse({ ok: true, grantedAppIds: await loadGrantedAppIds(env, userId) }, { status: 201 })
}

export async function handleAdminRemoveGrant(
  env: Env,
  userId: string,
  appId: string,
): Promise<Response> {
  await env.DB.prepare('DELETE FROM app_grants WHERE user_id = ? AND app_id = ?')
    .bind(userId, appId)
    .run()
  return jsonResponse({ ok: true, grantedAppIds: await loadGrantedAppIds(env, userId) })
}
