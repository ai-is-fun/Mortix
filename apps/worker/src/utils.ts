export class HttpError extends Error {
  status: number
  code: string

  constructor(status: number, message: string, code = 'error') {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.code = code
  }
}

export const SESSION_COOKIE_NAME = 'mortix_session'
const PASSWORD_ITERATIONS = 100_000

export function jsonResponse(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers)
  headers.set('Content-Type', 'application/json; charset=utf-8')
  headers.set('Cache-Control', 'no-store')
  headers.set('X-Content-Type-Options', 'nosniff')
  return new Response(JSON.stringify(data), { ...init, headers })
}

export function errorResponse(status: number, message: string, code = 'error'): Response {
  return jsonResponse({ ok: false, error: message, code }, { status })
}

export async function readJson<T = unknown>(request: Request, maxBytes = 2 * 1024 * 1024): Promise<T> {
  const lengthHeader = request.headers.get('Content-Length')
  if (lengthHeader) {
    const length = Number(lengthHeader)
    if (Number.isFinite(length) && length > maxBytes) {
      throw new HttpError(413, `请求体过大（最大 ${Math.round(maxBytes / 1024)} KB）`, 'payload_too_large')
    }
  }
  const text = await request.text()
  if (text.length > maxBytes) {
    throw new HttpError(413, `请求体过大（最大 ${Math.round(maxBytes / 1024)} KB）`, 'payload_too_large')
  }
  if (!text.trim()) {
    throw new HttpError(400, '请求体不能为空', 'invalid_body')
  }
  try {
    return JSON.parse(text) as T
  } catch {
    throw new HttpError(400, '请求体不是有效的 JSON', 'invalid_json')
  }
}

export function parseCookies(header: string | null): Record<string, string> {
  const result: Record<string, string> = {}
  if (!header) return result
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx < 0) continue
    const key = part.slice(0, idx).trim()
    const value = part.slice(idx + 1).trim()
    if (!key) continue
    try {
      result[key] = decodeURIComponent(value)
    } catch {
      result[key] = value
    }
  }
  return result
}

export function getBearerToken(request: Request): string | null {
  const header = request.headers.get('Authorization')
  if (!header) return null
  const match = header.match(/^Bearer\s+(.+)$/i)
  return match?.[1]?.trim() || null
}

export function getSessionToken(request: Request): string | null {
  const bearer = getBearerToken(request)
  if (bearer) return bearer
  const cookies = parseCookies(request.headers.get('Cookie'))
  return cookies[SESSION_COOKIE_NAME] || null
}

export function buildSessionCookie(token: string, maxAgeSeconds: number, secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ]
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

export function clearSessionCookie(secure: boolean): string {
  return buildSessionCookie('', 0, secure)
}

export function randomId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`
}

export function randomToken(bytes = 32): string {
  const buf = new Uint8Array(bytes)
  crypto.getRandomValues(buf)
  return bytesToBase64Url(buf)
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary)
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return bytesToHex(new Uint8Array(digest))
}

export async function sha256HexFromBytes(input: Uint8Array): Promise<string> {
  const copy = new Uint8Array(input)
  const digest = await crypto.subtle.digest('SHA-256', copy)
  return bytesToHex(new Uint8Array(digest))
}

export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16)
  crypto.getRandomValues(salt)
  const derived = await derivePassword(password, salt, PASSWORD_ITERATIONS)
  return `pbkdf2$${PASSWORD_ITERATIONS}$${bytesToBase64(salt)}$${bytesToBase64(derived)}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$')
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false
  const iterations = Number(parts[1])
  if (!Number.isFinite(iterations) || iterations <= 0) return false
  let salt: Uint8Array
  let expected: Uint8Array
  try {
    salt = base64ToBytes(parts[2]!)
    expected = base64ToBytes(parts[3]!)
  } catch {
    return false
  }
  const derived = await derivePassword(password, salt, iterations)
  if (derived.length !== expected.length) return false
  let diff = 0
  for (let i = 0; i < derived.length; i++) {
    diff |= derived[i]! ^ expected[i]!
  }
  return diff === 0
}

async function derivePassword(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  )
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: new Uint8Array(salt),
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    256,
  )
  return new Uint8Array(bits)
}

export function isSecureRequest(request: Request): boolean {
  try {
    return new URL(request.url).protocol === 'https:'
  } catch {
    return false
  }
}

function firstHeaderValue(value: string | null): string | undefined {
  if (!value) return undefined
  const first = value.split(',')[0]?.trim()
  return first || undefined
}

function parseForwardedHeader(value: string | null): { host?: string; proto?: string } {
  const first = firstHeaderValue(value)
  if (!first) return {}
  const result: { host?: string; proto?: string } = {}
  for (const part of first.split(';')) {
    const idx = part.indexOf('=')
    if (idx < 0) continue
    const key = part.slice(0, idx).trim().toLowerCase()
    let val = part.slice(idx + 1).trim()
    if (val.startsWith('"') && val.endsWith('"')) {
      val = val.slice(1, -1)
    }
    if (key === 'host') result.host = val
    else if (key === 'proto') result.proto = val.toLowerCase()
  }
  return result
}

function normalizeForwardedHost(value: string | undefined): string | undefined {
  if (!value) return undefined
  const trimmed = value.trim()
  if (!trimmed || /[\s/\\@?#]/.test(trimmed)) return undefined
  try {
    const parsed = new URL(`http://${trimmed}`)
    if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
      return undefined
    }
    return parsed.host.toLowerCase()
  } catch {
    return undefined
  }
}

export function resolveRequestOrigin(request: Request): string {
  let fallback: URL
  try {
    fallback = new URL(request.url)
  } catch {
    return ''
  }

  const forwarded = parseForwardedHeader(request.headers.get('Forwarded'))
  const host = normalizeForwardedHost(
    firstHeaderValue(request.headers.get('X-Forwarded-Host')) ?? forwarded.host,
  )
  const protoRaw = (
    firstHeaderValue(request.headers.get('X-Forwarded-Proto')) ??
    forwarded.proto ??
    ''
  ).toLowerCase()
  const proto = protoRaw === 'http' || protoRaw === 'https' ? protoRaw : fallback.protocol.slice(0, -1)
  if (!host) return fallback.origin
  try {
    return new URL(`${proto}://${host}`).origin
  } catch {
    return fallback.origin
  }
}

export function safeJsonParse<T = unknown>(raw: string | null | undefined, fallback: T): T {
  if (raw === null || raw === undefined || raw === '') return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function normalizeTimestamp(value: unknown, fallback = Date.now()): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value)
  }
  return fallback
}

export function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

export function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
}
