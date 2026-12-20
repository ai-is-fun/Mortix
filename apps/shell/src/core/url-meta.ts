export interface UrlMetaResult {
  url: string
  title: string | null
  description: string | null
  iconUrl: string | null
  siteName?: string | null
}

const MAX_HTML_BYTES = 512 * 1024
const PROXY_FETCH_TIMEOUT_MS = 15000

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

export function extractUrlMetaFromHtml(
  html: string,
  baseUrl: URL,
): Omit<UrlMetaResult, 'url'> {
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
    const href = resolveHttpUrl(attrs.href, baseUrl)
    if (!href) continue
    if (!bestIcon || score > bestIcon.score) {
      bestIcon = { href, score }
    }
  }
  const iconUrl = bestIcon?.href ?? resolveHttpUrl('/favicon.ico', baseUrl)

  return {
    title,
    description,
    iconUrl,
    siteName,
  }
}

export function buildUrlMetaProxyUrl(template: string, targetUrl: string): string {
  const target = new URL(targetUrl)
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error('仅支持 http 或 https 网址')
  }
  const trimmed = template.trim()
  if (!trimmed.includes('{url}')) {
    throw new Error('公共代理地址缺少 {url} 占位符')
  }
  const proxyUrl = trimmed.replaceAll('{url}', target.toString())
  let parsed: URL
  try {
    parsed = new URL(proxyUrl)
  } catch {
    throw new Error('公共代理地址无效')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('公共代理地址仅支持 http 或 https 协议')
  }
  return proxyUrl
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

export async function fetchUrlMetaViaProxy(
  template: string,
  targetUrl: string,
): Promise<UrlMetaResult> {
  const target = new URL(targetUrl)
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error('仅支持 http 或 https 网址')
  }
  const proxyUrl = buildUrlMetaProxyUrl(template, target.toString())
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PROXY_FETCH_TIMEOUT_MS)
  try {
    const response = await fetch(proxyUrl, {
      method: 'GET',
      credentials: 'omit',
      signal: controller.signal,
    })
    if (!response.ok) {
      throw new Error(`公共代理返回 HTTP ${response.status}`)
    }
    const html = await readTextWithLimit(response, MAX_HTML_BYTES)
    const meta = extractUrlMetaFromHtml(html, target)
    if (!meta.title && !meta.description && !meta.siteName) {
      throw new Error('未能从公共代理返回的内容中提取到有效信息')
    }
    return {
      url: target.toString(),
      ...meta,
    }
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error('公共代理响应超时')
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}
