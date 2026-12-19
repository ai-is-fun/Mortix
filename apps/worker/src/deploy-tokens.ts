import type { AuthUser, DeployTokenRow, Env, UserRow } from './types.js'
import { mapUserRow } from './auth.js'
import {
  getBearerToken,
  HttpError,
  jsonResponse,
  randomId,
  randomToken,
  readJson,
  sha256Hex,
} from './utils.js'

export const DEPLOY_TOKEN_PREFIX = 'mxd_'
const DEPLOY_TOKEN_DISPLAY_PREFIX_LENGTH = 12

export function generateDeployTokenSecret(): string {
  return `${DEPLOY_TOKEN_PREFIX}${randomToken(32)}`
}

export function validateDeployTokenName(raw: unknown): string {
  if (raw === undefined || raw === null) return '默认 Token'
  if (typeof raw !== 'string') {
    throw new HttpError(400, 'Token 名称格式无效', 'invalid_token_name')
  }
  const name = raw.trim()
  if (!name) return '默认 Token'
  if (name.length > 64) {
    throw new HttpError(400, 'Token 名称不能超过 64 个字符', 'invalid_token_name')
  }
  return name
}

function mapDeployToken(row: DeployTokenRow) {
  return {
    id: row.id,
    name: row.name,
    tokenPrefix: row.token_prefix,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  }
}

async function ensureUserExists(env: Env, userId: string): Promise<void> {
  const row = await env.DB.prepare('SELECT id FROM users WHERE id = ?')
    .bind(userId)
    .first<{ id: string }>()
  if (!row) throw new HttpError(404, '用户不存在', 'user_not_found')
}

export async function handleAdminListDeployTokens(
  env: Env,
  userId: string,
): Promise<Response> {
  await ensureUserExists(env, userId)
  const res = await env.DB.prepare(
    `SELECT id, user_id, name, token_hash, token_prefix, created_at, last_used_at
     FROM deploy_tokens WHERE user_id = ? ORDER BY created_at DESC`,
  )
    .bind(userId)
    .all<DeployTokenRow>()
  return jsonResponse({
    ok: true,
    tokens: (res.results ?? []).map(mapDeployToken),
  })
}

export async function handleAdminCreateDeployToken(
  request: Request,
  env: Env,
  userId: string,
): Promise<Response> {
  await ensureUserExists(env, userId)
  const body = await readJson<{ name?: unknown }>(request)
  const name = validateDeployTokenName(body.name)

  const secret = generateDeployTokenSecret()
  const tokenHash = await sha256Hex(secret)
  const tokenPrefix = secret.slice(0, DEPLOY_TOKEN_DISPLAY_PREFIX_LENGTH)
  const now = Date.now()
  const id = randomId('dtk')

  await env.DB.prepare(
    `INSERT INTO deploy_tokens (id, user_id, name, token_hash, token_prefix, created_at, last_used_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL)`,
  )
    .bind(id, userId, name, tokenHash, tokenPrefix, now)
    .run()

  return jsonResponse(
    {
      ok: true,
      token: {
        id,
        name,
        tokenPrefix,
        createdAt: now,
        lastUsedAt: null,
      },
      secret,
    },
    { status: 201 },
  )
}

export async function handleAdminDeleteDeployToken(
  env: Env,
  userId: string,
  tokenId: string,
): Promise<Response> {
  const row = await env.DB.prepare(
    'SELECT id FROM deploy_tokens WHERE id = ? AND user_id = ?',
  )
    .bind(tokenId, userId)
    .first<{ id: string }>()
  if (!row) throw new HttpError(404, 'Deploy Token 不存在', 'deploy_token_not_found')
  await env.DB.prepare('DELETE FROM deploy_tokens WHERE id = ? AND user_id = ?')
    .bind(tokenId, userId)
    .run()
  return jsonResponse({ ok: true })
}

export async function requireDeployToken(request: Request, env: Env): Promise<AuthUser> {
  const secret = getBearerToken(request)
  if (!secret) {
    throw new HttpError(401, '缺少 Deploy Token，请在 Authorization 头中使用 Bearer <token>', 'deploy_token_missing')
  }
  const tokenHash = await sha256Hex(secret)
  const userRow = await env.DB.prepare(
    `SELECT u.* FROM deploy_tokens t
     JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = ?`,
  )
    .bind(tokenHash)
    .first<UserRow>()
  if (!userRow) {
    throw new HttpError(401, '无效的 Deploy Token', 'invalid_deploy_token')
  }
  if (userRow.status !== 'active') {
    throw new HttpError(403, '该账号已被禁用，Deploy Token 不可用', 'account_disabled')
  }
  await env.DB.prepare('UPDATE deploy_tokens SET last_used_at = ? WHERE token_hash = ?')
    .bind(Date.now(), tokenHash)
    .run()
  return mapUserRow(userRow)
}
