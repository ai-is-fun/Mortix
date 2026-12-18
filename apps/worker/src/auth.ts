import type { AuthUser, Env, UserRow } from './types.js'
import { getEffectiveSettings } from './settings.js'
import {
  buildSessionCookie,
  clearSessionCookie,
  hashPassword,
  HttpError,
  isSecureRequest,
  jsonResponse,
  randomId,
  randomToken,
  readJson,
  sha256Hex,
  getSessionToken,
  verifyPassword,
} from './utils.js'

const USERNAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,31}$/

export function mapUserRow(row: UserRow): AuthUser {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    status: row.status,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
  }
}

export function validateUsername(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new HttpError(400, '用户名不能为空', 'invalid_username')
  }
  const username = raw.trim()
  if (!USERNAME_RE.test(username)) {
    throw new HttpError(
      400,
      '用户名需为 3~32 位字母、数字、下划线、点或连字符，且以字母或数字开头',
      'invalid_username',
    )
  }
  return username
}

export function validatePassword(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new HttpError(400, '密码不能为空', 'invalid_password')
  }
  if (raw.length < 6 || raw.length > 128) {
    throw new HttpError(400, '密码长度需为 6~128 位', 'invalid_password')
  }
  return raw
}

export function validateDisplayName(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'string') {
    throw new HttpError(400, '显示名称格式无效', 'invalid_display_name')
  }
  const trimmed = raw.trim()
  if (trimmed.length > 64) {
    throw new HttpError(400, '显示名称不能超过 64 个字符', 'invalid_display_name')
  }
  return trimmed || null
}

export async function ensureBootstrapAdmin(env: Env): Promise<void> {
  const username = env.ADMIN_USERNAME?.trim()
  const password = env.ADMIN_PASSWORD
  if (!username || !password) return
  if (!USERNAME_RE.test(username)) return

  const existing = await env.DB.prepare('SELECT id FROM users WHERE username = ?')
    .bind(username)
    .first<{ id: string }>()
  if (existing) return

  const now = Date.now()
  const passwordHash = await hashPassword(password)
  await env.DB.prepare(
    `INSERT OR IGNORE INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'admin', 'active', ?, ?)`,
  )
    .bind(randomId('usr'), username, '管理员', passwordHash, now, now)
    .run()
}

async function getSessionTtlSeconds(env: Env): Promise<number> {
  const resolved = await getEffectiveSettings(env)
  return resolved.settings.sessionTtlDays * 24 * 60 * 60
}

export async function createSession(
  request: Request,
  env: Env,
  userId: string,
): Promise<{ token: string; expiresAt: number; cookie: string }> {
  const token = randomToken(32)
  const tokenHash = await sha256Hex(token)
  const now = Date.now()
  const ttlSeconds = await getSessionTtlSeconds(env)
  const expiresAt = now + ttlSeconds * 1000
  const userAgent = request.headers.get('User-Agent')?.slice(0, 240) ?? null

  await env.DB.prepare(
    'INSERT INTO sessions (token_hash, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)',
  )
    .bind(tokenHash, userId, now, expiresAt, userAgent)
    .run()

  // Best-effort cleanup of expired sessions
  try {
    await env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now).run()
  } catch {
    // ignore cleanup failures
  }

  return {
    token,
    expiresAt,
    cookie: buildSessionCookie(token, ttlSeconds, isSecureRequest(request)),
  }
}

export async function getOptionalUser(request: Request, env: Env): Promise<AuthUser | null> {
  const token = getSessionToken(request)
  if (!token) return null
  const tokenHash = await sha256Hex(token)
  const row = await env.DB.prepare(
    `SELECT u.* FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND u.status = 'active'`,
  )
    .bind(tokenHash, Date.now())
    .first<UserRow>()
  return row ? mapUserRow(row) : null
}

export async function requireUser(request: Request, env: Env): Promise<AuthUser> {
  const user = await getOptionalUser(request, env)
  if (!user) {
    throw new HttpError(401, '请先登录 Mortix 账号', 'unauthorized')
  }
  return user
}

export async function requireAdmin(request: Request, env: Env): Promise<AuthUser> {
  const user = await requireUser(request, env)
  if (user.role !== 'admin') {
    throw new HttpError(403, '需要管理员权限', 'forbidden')
  }
  return user
}

export async function handleRegister(request: Request, env: Env): Promise<Response> {
  const resolved = await getEffectiveSettings(env)
  if (!resolved.settings.allowRegistration) {
    throw new HttpError(403, '当前站点已关闭自助注册，请联系管理员创建账号', 'registration_disabled')
  }
  await ensureBootstrapAdmin(env)

  const body = await readJson<{ username?: unknown; password?: unknown; displayName?: unknown }>(request)
  const username = validateUsername(body.username)
  const password = validatePassword(body.password)
  const displayName = validateDisplayName(body.displayName)

  const existing = await env.DB.prepare('SELECT id FROM users WHERE username = ?')
    .bind(username)
    .first<{ id: string }>()
  if (existing) {
    throw new HttpError(409, '用户名已被占用', 'username_taken')
  }

  const countRow = await env.DB.prepare('SELECT COUNT(*) AS count FROM users').first<{ count: number }>()
  const role = (countRow?.count ?? 0) === 0 ? 'admin' : 'user'
  const now = Date.now()
  const userId = randomId('usr')
  const passwordHash = await hashPassword(password)

  try {
    await env.DB.prepare(
      `INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    )
      .bind(userId, username, displayName, passwordHash, role, now, now, now)
      .run()
  } catch {
    throw new HttpError(409, '用户名已被占用', 'username_taken')
  }

  const session = await createSession(request, env, userId)
  const row = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first<UserRow>()
  return jsonResponse(
    { ok: true, user: row ? mapUserRow(row) : null, expiresAt: session.expiresAt },
    {
      status: 201,
      headers: { 'Set-Cookie': session.cookie },
    },
  )
}

export async function handleLogin(request: Request, env: Env): Promise<Response> {
  await ensureBootstrapAdmin(env)

  const body = await readJson<{ username?: unknown; password?: unknown }>(request)
  const username = validateUsername(body.username)
  const password = validatePassword(body.password)

  const row = await env.DB.prepare('SELECT * FROM users WHERE username = ?')
    .bind(username)
    .first<UserRow>()
  if (!row) {
    throw new HttpError(401, '用户名或密码错误', 'invalid_credentials')
  }
  if (row.status !== 'active') {
    throw new HttpError(403, '该账号已被禁用，请联系管理员', 'account_disabled')
  }
  const valid = await verifyPassword(password, row.password_hash)
  if (!valid) {
    throw new HttpError(401, '用户名或密码错误', 'invalid_credentials')
  }

  const now = Date.now()
  await env.DB.prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?')
    .bind(now, now, row.id)
    .run()
  const session = await createSession(request, env, row.id)
  return jsonResponse(
    {
      ok: true,
      user: mapUserRow({ ...row, last_login_at: now, updated_at: now }),
      expiresAt: session.expiresAt,
    },
    { headers: { 'Set-Cookie': session.cookie } },
  )
}

export async function handleLogout(request: Request, env: Env): Promise<Response> {
  const token = getSessionToken(request)
  if (token) {
    const tokenHash = await sha256Hex(token)
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run()
  }
  return jsonResponse(
    { ok: true },
    { headers: { 'Set-Cookie': clearSessionCookie(isSecureRequest(request)) } },
  )
}

export async function handleMe(request: Request, env: Env): Promise<Response> {
  await ensureBootstrapAdmin(env)
  const user = await getOptionalUser(request, env)
  return jsonResponse({ ok: true, authenticated: Boolean(user), user })
}
