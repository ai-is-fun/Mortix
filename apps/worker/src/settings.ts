import type { Env } from './types.js'
import { HttpError, jsonResponse, readJson } from './utils.js'

export type SettingSource = 'database' | 'env' | 'default'

export interface RuntimeSettings {
  allowRegistration: boolean
  sessionTtlDays: number
  urlMetaProxy: string
}

export interface SettingsOverrides {
  allowRegistration: boolean | null
  sessionTtlDays: number | null
  urlMetaProxy: string | null
}

export interface ResolvedSettings {
  settings: RuntimeSettings
  sources: {
    allowRegistration: SettingSource
    sessionTtlDays: SettingSource
    urlMetaProxy: SettingSource
  }
  envDefaults: RuntimeSettings
  overrides: SettingsOverrides
}

interface SettingRow {
  key: string
  value: string
}

export function parseSessionTtlDays(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : NaN
  if (!Number.isFinite(value)) return null
  const days = Math.floor(value)
  if (days < 1 || days > 365) return null
  return days
}

export function parseUrlMetaProxy(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw !== 'string') return null
  const template = raw.trim()
  if (!template || template.length > 512) return null
  if (!template.includes('{url}')) return null
  try {
    const probe = new URL(template.replaceAll('{url}', 'https://example.com/'))
    if (probe.protocol !== 'http:' && probe.protocol !== 'https:') return null
  } catch {
    return null
  }
  return template
}

export function resolveSettings(env: Env, rows: SettingRow[]): ResolvedSettings {
  const envAllowRaw = env.ALLOW_REGISTRATION?.trim()
  const envAllow = envAllowRaw !== 'false'
  const allowEnvSource: SettingSource =
    envAllowRaw !== undefined && envAllowRaw !== '' ? 'env' : 'default'

  const parsedEnvTtl = parseSessionTtlDays(env.SESSION_TTL_DAYS)
  const envTtl = parsedEnvTtl ?? 30
  const ttlEnvSource: SettingSource = parsedEnvTtl !== null ? 'env' : 'default'

  const envProxy = parseUrlMetaProxy(env.URL_META_PROXY) ?? ''
  const proxyEnvSource: SettingSource = envProxy ? 'env' : 'default'

  const map = new Map(rows.map((row) => [row.key, row.value]))

  const rawAllow = map.get('allow_registration')
  const allowOverride = rawAllow === 'true' ? true : rawAllow === 'false' ? false : null

  const ttlOverride = map.has('session_ttl_days')
    ? parseSessionTtlDays(map.get('session_ttl_days'))
    : null

  const proxyOverride = map.has('url_meta_proxy')
    ? parseUrlMetaProxy(map.get('url_meta_proxy'))
    : null

  return {
    settings: {
      allowRegistration: allowOverride ?? envAllow,
      sessionTtlDays: ttlOverride ?? envTtl,
      urlMetaProxy: proxyOverride ?? envProxy,
    },
    sources: {
      allowRegistration: allowOverride !== null ? 'database' : allowEnvSource,
      sessionTtlDays: ttlOverride !== null ? 'database' : ttlEnvSource,
      urlMetaProxy: proxyOverride !== null ? 'database' : proxyEnvSource,
    },
    envDefaults: {
      allowRegistration: envAllow,
      sessionTtlDays: envTtl,
      urlMetaProxy: envProxy,
    },
    overrides: {
      allowRegistration: allowOverride,
      sessionTtlDays: ttlOverride,
      urlMetaProxy: proxyOverride,
    },
  }
}

export async function getEffectiveSettings(env: Env): Promise<ResolvedSettings> {
  const res = await env.DB.prepare(
    "SELECT key, value FROM settings WHERE key IN ('allow_registration', 'session_ttl_days', 'url_meta_proxy')",
  ).all<SettingRow>()
  return resolveSettings(env, res.results ?? [])
}

export async function handlePublicAuthConfig(env: Env): Promise<Response> {
  const resolved = await getEffectiveSettings(env)
  return jsonResponse({ ok: true, allowRegistration: resolved.settings.allowRegistration })
}

export async function handlePublicUrlMetaConfig(env: Env): Promise<Response> {
  const resolved = await getEffectiveSettings(env)
  return jsonResponse({ ok: true, urlMetaProxy: resolved.settings.urlMetaProxy || null })
}

export async function handleAdminGetSettings(env: Env): Promise<Response> {
  const resolved = await getEffectiveSettings(env)
  return jsonResponse({ ok: true, ...resolved })
}

export async function handleAdminUpdateSettings(request: Request, env: Env): Promise<Response> {
  const body = await readJson<{
    allowRegistration?: unknown
    sessionTtlDays?: unknown
    urlMetaProxy?: unknown
  }>(request)
  const now = Date.now()
  const statements: D1PreparedStatement[] = []
  const upsertSql = `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`

  if (Object.prototype.hasOwnProperty.call(body, 'allowRegistration')) {
    if (body.allowRegistration === null) {
      statements.push(env.DB.prepare('DELETE FROM settings WHERE key = ?').bind('allow_registration'))
    } else if (typeof body.allowRegistration === 'boolean') {
      statements.push(
        env.DB.prepare(upsertSql).bind(
          'allow_registration',
          body.allowRegistration ? 'true' : 'false',
          now,
        ),
      )
    } else {
      throw new HttpError(400, 'allowRegistration 必须为布尔值或 null', 'invalid_setting')
    }
  }

  if (Object.prototype.hasOwnProperty.call(body, 'sessionTtlDays')) {
    if (body.sessionTtlDays === null) {
      statements.push(env.DB.prepare('DELETE FROM settings WHERE key = ?').bind('session_ttl_days'))
    } else {
      const days = parseSessionTtlDays(body.sessionTtlDays)
      if (days === null) {
        throw new HttpError(400, 'sessionTtlDays 必须为 1~365 的整数', 'invalid_setting')
      }
      statements.push(env.DB.prepare(upsertSql).bind('session_ttl_days', String(days), now))
    }
  }

  if (Object.prototype.hasOwnProperty.call(body, 'urlMetaProxy')) {
    if (body.urlMetaProxy === null) {
      statements.push(env.DB.prepare('DELETE FROM settings WHERE key = ?').bind('url_meta_proxy'))
    } else {
      const template = parseUrlMetaProxy(body.urlMetaProxy)
      if (template === null) {
        throw new HttpError(
          400,
          'urlMetaProxy 必须为包含 {url} 占位符的 http/https 地址或 null',
          'invalid_setting',
        )
      }
      statements.push(env.DB.prepare(upsertSql).bind('url_meta_proxy', template, now))
    }
  }

  if (statements.length > 0) {
    await env.DB.batch(statements)
  }
  return handleAdminGetSettings(env)
}
