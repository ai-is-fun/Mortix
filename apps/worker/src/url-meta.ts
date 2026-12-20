import { HttpError, jsonResponse } from './utils.js'

export interface UrlMeta {
  url: string
  title: string | null
  description: string | null
  iconUrl: string | null
  siteName: string | null
}

const MAX_HTML_BYTES = 512 * 1024
const FETCH_TIMEOUT_MS = 8000
const MAX_REDIRECTS = 5
const MAX_URL_LENGTH = 2048
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

const DEFAULT_FALLBACK_ENDPOINT = 'https://api.microlink.io/?url={url}'
const FALLBACK_TIMEOUT_MS = 12000
const FALLBACK_DISABLED_VALUES = new Set(['off', 'none', 'disabled', 'false'])
const FALLBACK_TRIGGER_CODES = new Set(['url_fetch_failed', 'url_fetch_timeout'])

export interface UrlMetaEnv {
  URL_META_FALLBACK_ENDPOINT?: string
}

function parseIpv4Octets(host: string): number[] | null {
  const parts = host.split('.')
  if (parts.length !== 4) return null
  const octets: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const value = Number(part)
    if (!Number.isInteger(value) || value < 0 || value > 255) return null
    octets.push(value)
  }
  return octets
}

function isPrivateIpv4(octets: number[]): boolean {
  const [a, b] = octets
  if (a === 0) return true
  if (a === 10) return true
  if (a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0) return true
  if (a === 100 && b !== undefined && b >= 64 && b <= 127) return true
  if (a === 198 && b !== undefined && (b === 18 || b === 19)) return true
  if (a !== undefined && a >= 224) return true
  return false
}

function isPrivateIpv6(host: string): boolean {
  const lower = host.toLowerCase()
  if (lower === '::1' || lower === '::' || lower === '0:0:0:0:0:0:0:0' || lower === '0:0:0:0:0:0:0:1') {
    return true
  }
  if (/^f[cd][0-9a-f]{0,2}:/.test(lower)) return true
  if (/^fe[89ab][0-9a-f]?:/.test(lower)) return true
  const mapped = lower.match(/^::ffff:(.+)$/)
  if (mapped?.[1]) {
    const tail = mapped[1]
    const octets = parseIpv4Octets(tail)
    if (octets) return isPrivateIpv4(octets)
    const hexMapped = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
    if (hexMapped?.[1] && hexMapped[2]) {
      const hi = Number.parseInt(hexMapped[1], 16)
      const lo = Number.parseInt(hexMapped[2], 16)
      return isPrivateIpv4([(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255])
    }
  }
  return false
}

export function assertPublicHttpUrl(rawInput: string): URL {
  const raw = rawInput.trim()
  if (!raw) {
    throw new HttpError(400, '请输入有效的网址', 'invalid_url')
  }
  if (raw.length > MAX_URL_LENGTH) {
    throw new HttpError(400, '网址长度超出限制', 'invalid_url')
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new HttpError(400, `无效的网址格式：${raw}`, 'invalid_url')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new HttpError(400, `仅支持 http 或 https 网址：${url.protocol}`, 'invalid_url')
  }
  if (url.username || url.password) {
    throw new HttpError(400, '网址中不支持携带用户名或密码', 'invalid_url')
  }

  const hostname = url.hostname.toLowerCase().replace(/\.$/, '')
  if (!hostname) {
    throw new HttpError(400, '网址缺少有效的主机名', 'invalid_url')
  }
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal'
  ) {
    throw new HttpError(400, '不支持访问本机或内网地址', 'blocked_url')
  }

  const bareHost = hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname

  if (bareHost.includes(':')) {
    if (isPrivateIpv6(bareHost)) {
      throw new HttpError(400, '不支持访问本机或内网地址', 'blocked_url')
    }
    return url
  }

  const ipv4 = parseIpv4Octets(bareHost)
  if (ipv4) {
    if (isPrivateIpv4(ipv4)) {
      throw new HttpError(400, '不支持访问本机或内网地址', 'blocked_url')
    }
    return url
  }

  if (!bareHost.includes('.')) {
    throw new HttpError(400, '目标网址不是可访问的公网地址', 'blocked_url')
  }

  return url
}

async function readTextWithLimit(response: Response, maxBytes: number): Promise<string> {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text()
    return text.slice(0, maxBytes)
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      if (total + value.byteLength > maxBytes) {
        const remain = maxBytes - total
        if (remain > 0) {
          chunks.push(value.subarray(0, remain))
          total += remain
        }
        await reader.cancel().catch(() => undefined)
        break
      }
      chunks.push(value)
      total += value.byteLength
    }
  } finally {
    reader.releaseLock?.()
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder('utf-8').decode(merged)
}

async function fetchHtmlWithSafeRedirects(initial: URL): Promise<{ finalUrl: URL; html: string }> {
  let current = initial

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    assertPublicHttpUrl(current.toString())
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
    try {
      let response: Response
      try {
        response = await fetch(current.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
            'User-Agent': 'MortixBot/1.0 (+https://github.com/ai-is-fun/Mortix)',
          },
        })
      } catch (err) {
        if (controller.signal.aborted) {
          throw new HttpError(504, '目标网址响应超时，请稍后重试或手动填写', 'url_fetch_timeout')
        }
        throw new HttpError(
          502,
          `无法访问目标网址：${err instanceof Error ? err.message : '网络错误'}`,
          'url_fetch_failed',
        )
      }

      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get('location')
        if (!location) {
          throw new HttpError(502, '目标网址返回了无效的重定向响应', 'url_redirect_invalid')
        }
        let next: URL
        try {
          next = new URL(location, current)
        } catch {
          throw new HttpError(502, '目标网址返回了无效的重定向地址', 'url_redirect_invalid')
        }
        void response.body?.cancel().catch(() => undefined)
        current = next
        continue
      }

      if (!response.ok) {
        throw new HttpError(502, `目标网址返回 HTTP ${response.status}`, 'url_fetch_failed')
      }

      const contentType = (response.headers.get('content-type') || '').toLowerCase()
      if (
        contentType &&
        !contentType.includes('text/html') &&
        !contentType.includes('application/xhtml+xml')
      ) {
        throw new HttpError(422, '目标网址不是 HTML 页面，无法自动提取标题与描述', 'unsupported_content_type')
      }

      const html = await readTextWithLimit(response, MAX_HTML_BYTES)
      return { finalUrl: current, html }
    } finally {
      clearTimeout(timer)
    }
  }

  throw new HttpError(502, '目标网址重定向次数过多', 'too_many_redirects')
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  copy: '©',
  reg: '®',
  trade: '™',
  middot: '·',
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);/gi, (match, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match
    })
    .replace(/&#(\d+);/g, (match, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match
    })
    .replace(/&([a-z][a-z0-9]+);/gi, (match, name: string) => {
      const value = NAMED_ENTITIES[name.toLowerCase()]
      return value ?? match
    })
}

function cleanText(value: string | null | undefined, maxLength = 300): string | null {
  if (!value) return null
  const cleaned = decodeHtmlEntities(value).replace(/\s+/g, ' ').trim()
  if (!cleaned) return null
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength)}…` : cleaned
}

function parseTagAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const body = tag
    .replace(/^<\s*[a-z0-9-]+/i, '')
    .replace(/\/?>$/, '')
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  let match: RegExpExecArray | null
  while ((match = re.exec(body))) {
    const name = match[1]?.toLowerCase()
    if (!name) continue
    attrs[name] = match[2] ?? match[3] ?? match[4] ?? ''
  }
  return attrs
}

function resolveHttpUrl(raw: string | undefined, baseUrl: URL): string | null {
  if (!raw) return null
  try {
    const resolved = new URL(raw.trim(), baseUrl)
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null
    return resolved.toString()
  } catch {
    return null
  }
}

function scoreIconLink(attrs: Record<string, string>): number | null {
  const relTokens = (attrs.rel ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  if (!relTokens.includes('icon') && !relTokens.includes('apple-touch-icon')) {
    return null
  }
  let score = 1
  if (relTokens.includes('apple-touch-icon')) score += 4
  if (relTokens.includes('shortcut')) score += 1
  const sizes = attrs.sizes?.toLowerCase() ?? ''
  const sizeMatches = sizes.match(/(\d+)x(\d+)/g) ?? []
  let maxDimension = 0
  for (const token of sizeMatches) {
    const dim = Number(token.split('x')[0])
    if (Number.isFinite(dim) && dim > maxDimension) maxDimension = dim
  }
  if (maxDimension > 0) {
    score += Math.min(maxDimension, 512) / 64
  }
  if ((attrs.type ?? '').toLowerCase().includes('svg')) score += 0.5
  return score
}

export function extractUrlMetaFromHtml(html: string, finalUrl: URL): Omit<UrlMeta, 'url'> {
  const metaTags = html.match(/<meta\b[^>]*>/gi) ?? []
  const metaByKey = new Map<string, string>()
  for (const tag of metaTags) {
    const attrs = parseTagAttributes(tag)
    const key = (attrs.name || attrs.property || attrs.itemprop || attrs['http-equiv'] || '')
      .toLowerCase()
      .trim()
    const content = attrs.content
    if (key && content && !metaByKey.has(key)) {
      metaByKey.set(key, content)
    }
  }

  const titleTagMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)
  const rawDocumentTitle = titleTagMatch?.[1] ?? null

  const siteName =
    cleanText(metaByKey.get('og:site_name') || metaByKey.get('application-name') || null, 120)

  const title =
    cleanText(
      metaByKey.get('og:title') ||
        metaByKey.get('twitter:title') ||
        rawDocumentTitle ||
        siteName ||
        null,
      160,
    ) || null

  const description =
    cleanText(
      metaByKey.get('description') ||
        metaByKey.get('og:description') ||
        metaByKey.get('twitter:description') ||
        null,
      320,
    ) || null

  const linkTags = html.match(/<link\b[^>]*>/gi) ?? []
  let bestIcon: { href: string; score: number } | null = null
  for (const tag of linkTags) {
    const attrs = parseTagAttributes(tag)
    const score = scoreIconLink(attrs)
    if (score === null) continue
    const href = resolveHttpUrl(attrs.href, finalUrl)
    if (!href) continue
    if (!bestIcon || score > bestIcon.score) {
      bestIcon = { href, score }
    }
  }
  const iconUrl = bestIcon?.href ?? resolveHttpUrl('/favicon.ico', finalUrl)

  return {
    title,
    description,
    iconUrl,
    siteName,
  }
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function buildFallbackEndpoint(template: string, target: URL): string {
  const encoded = encodeURIComponent(target.toString())
  if (template.includes('{url}')) {
    return template.replaceAll('{url}', encoded)
  }
  return `${template}${template.includes('?') ? '&' : '?'}url=${encoded}`
}

async function fetchMetaViaFallback(
  target: URL,
  env?: UrlMetaEnv,
): Promise<Omit<UrlMeta, 'url'> | null> {
  const template = env?.URL_META_FALLBACK_ENDPOINT?.trim() || DEFAULT_FALLBACK_ENDPOINT
  if (FALLBACK_DISABLED_VALUES.has(template.toLowerCase())) return null

  let endpoint: string
  try {
    endpoint = buildFallbackEndpoint(template, target)
  } catch {
    return null
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FALLBACK_TIMEOUT_MS)
  try {
    const response = await fetch(endpoint, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'MortixBot/1.0 (+https://github.com/ai-is-fun/Mortix)',
      },
    })
    if (!response.ok) return null

    let payload: unknown
    try {
      payload = await response.json()
    } catch {
      return null
    }
    if (!payload || typeof payload !== 'object') return null
    const record = payload as {
      status?: unknown
      data?: Record<string, unknown>
    }
    if (record.status !== 'success' || !record.data || typeof record.data !== 'object') {
      return null
    }
    const data = record.data

    const title = cleanText(
      asNonEmptyString(data.title) ?? asNonEmptyString(data.publisher) ?? null,
      160,
    )
    const description = cleanText(asNonEmptyString(data.description) ?? null, 320)
    const siteName = cleanText(asNonEmptyString(data.publisher) ?? null, 120)

    const rawLogo = data.logo
    const logoUrl =
      typeof rawLogo === 'string'
        ? rawLogo
        : rawLogo && typeof rawLogo === 'object'
          ? asNonEmptyString((rawLogo as { url?: unknown }).url)
          : null
    const iconUrl =
      resolveHttpUrl(logoUrl ?? undefined, target) ?? resolveHttpUrl('/favicon.ico', target)

    if (!title && !description && !siteName) return null

    return {
      title: title || null,
      description: description || null,
      iconUrl,
      siteName,
    }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export async function handleUrlMeta(request: Request, env?: UrlMetaEnv): Promise<Response> {
  const requestUrl = new URL(request.url)
  const rawUrl = requestUrl.searchParams.get('url') ?? ''
  const target = assertPublicHttpUrl(rawUrl)

  try {
    const { finalUrl, html } = await fetchHtmlWithSafeRedirects(target)
    const meta = extractUrlMetaFromHtml(html, finalUrl)
    return jsonResponse({
      ok: true,
      url: finalUrl.toString(),
      ...meta,
    })
  } catch (err) {
    if (!(err instanceof HttpError) || !FALLBACK_TRIGGER_CODES.has(err.code)) throw err
    // 直接抓取被 Cloudflare 边缘拦截（如 Worker 访问同属 CF 的目标域名返回 522）时，
    // 改走非 CF 中转服务获取元数据。
    const fallbackMeta = await fetchMetaViaFallback(target, env)
    if (!fallbackMeta) throw err
    return jsonResponse({
      ok: true,
      url: target.toString(),
      ...fallbackMeta,
    })
  }
}
