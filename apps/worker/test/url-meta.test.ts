import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  assertPublicHttpUrl,
  extractUrlMetaFromHtml,
  handleUrlMeta,
} from '../src/url-meta.js'
import { HttpError } from '../src/utils.js'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('worker url-meta SSRF guards', () => {
  it('accepts public http/https urls', () => {
    expect(assertPublicHttpUrl('https://example.com/app?x=1').toString()).toBe(
      'https://example.com/app?x=1',
    )
    expect(assertPublicHttpUrl('http://sub.example.com:8080/').hostname).toBe(
      'sub.example.com',
    )
    expect(assertPublicHttpUrl('https://93.184.216.34/').hostname).toBe('93.184.216.34')
  })

  it('blocks local, private, metadata, and non-http targets', () => {
    const blocked = [
      'http://localhost:8787/api',
      'http://foo.localhost/',
      'http://service.local/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://127.0.0.1/',
      'http://10.0.0.8/',
      'http://172.16.0.1/',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://100.64.0.1/',
      'http://[::1]/',
      'http://[fd00::1]/',
      'http://[::ffff:127.0.0.1]/',
      'ftp://example.com/',
      'javascript:alert(1)',
      'https://user:pass@example.com/',
      'https://intranet/',
    ]
    for (const input of blocked) {
      expect(() => assertPublicHttpUrl(input), input).toThrow(HttpError)
    }
  })
})

describe('worker url-meta HTML extraction', () => {
  it('extracts title, description, site name, and best icon with entity decoding', () => {
    const html = `<!doctype html>
<html>
  <head>
    <title>Document &amp; Title</title>
    <meta name="description" content="A &quot;great&quot; &#x4E2D;&#25991; app" />
    <meta property="og:title" content="OG Title" />
    <meta property="og:site_name" content="Example Site" />
    <link rel="icon" href="/favicon-32.png" sizes="32x32" />
    <link rel="apple-touch-icon" href="icons/touch-180.png" sizes="180x180" />
  </head>
</html>`

    const meta = extractUrlMetaFromHtml(html, new URL('https://example.com/app/'))
    expect(meta).toEqual({
      title: 'OG Title',
      description: 'A "great" 中文 app',
      siteName: 'Example Site',
      iconUrl: 'https://example.com/app/icons/touch-180.png',
    })
  })

  it('falls back to document title and origin favicon.ico', () => {
    const html = '<html><head><title>  Plain   Title  </title></head><body></body></html>'
    const meta = extractUrlMetaFromHtml(html, new URL('https://example.com/some/page'))
    expect(meta.title).toBe('Plain Title')
    expect(meta.description).toBeNull()
    expect(meta.iconUrl).toBe('https://example.com/favicon.ico')
  })

  it('truncates overly long text and ignores unsafe icon urls', () => {
    const longTitle = 'x'.repeat(200)
    const html = `<head>
      <title>${longTitle}</title>
      <link rel="icon" href="javascript:alert(1)" />
      <link rel="icon" href="data:image/png;base64,abc" />
    </head>`
    const meta = extractUrlMetaFromHtml(html, new URL('https://example.com/'))
    expect(meta.title?.length).toBe(161)
    expect(meta.iconUrl).toBe('https://example.com/favicon.ico')
  })
})

describe('worker url-meta handler', () => {
  it('fetches remote HTML safely and returns metadata JSON', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        `<html><head>
          <title>Example App</title>
          <meta name="description" content="Demo description">
          <link rel="icon" href="/icon.png">
        </head></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const request = new Request(
      `https://mortix.example.com/api/url-meta?url=${encodeURIComponent('https://example.com/app')}`,
    )
    const res = await handleUrlMeta(request)
    expect(res.status).toBe(200)
    const data = (await res.json()) as Record<string, unknown>
    expect(data).toEqual({
      ok: true,
      url: 'https://example.com/app',
      title: 'Example App',
      description: 'Demo description',
      siteName: null,
      iconUrl: 'https://example.com/icon.png',
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [target, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(target).toBe('https://example.com/app')
    expect(init.redirect).toBe('manual')
  })

  it('follows public redirects and resolves relative meta against the final URL', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { Location: '/new-home/' } }),
      )
      .mockResolvedValueOnce(
        new Response('<title>Final Page</title><link rel="icon" href="icon.png">', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    const request = new Request(
      `https://mortix.example.com/api/url-meta?url=${encodeURIComponent('https://example.com/start')}`,
    )
    const res = await handleUrlMeta(request)
    const data = (await res.json()) as Record<string, unknown>
    expect(data.url).toBe('https://example.com/new-home/')
    expect(data.title).toBe('Final Page')
    expect(data.iconUrl).toBe('https://example.com/new-home/icon.png')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('blocks redirects to private addresses before fetching them', async () => {
    const fetchMock = vi.fn(
      async () => new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1/secret' } }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const request = new Request(
      `https://mortix.example.com/api/url-meta?url=${encodeURIComponent('https://example.com/')}`,
    )
    await expect(handleUrlMeta(request)).rejects.toMatchObject({
      status: 400,
      code: 'blocked_url',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('rejects non-HTML responses and upstream HTTP errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response('{"hello":1}', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )
    const nonHtmlRequest = new Request(
      `https://mortix.example.com/api/url-meta?url=${encodeURIComponent('https://example.com/api.json')}`,
    )
    await expect(handleUrlMeta(nonHtmlRequest)).rejects.toMatchObject({
      status: 422,
      code: 'unsupported_content_type',
    })

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('nope', { status: 403, headers: { 'Content-Type': 'text/html' } })),
    )
    const forbiddenRequest = new Request(
      `https://mortix.example.com/api/url-meta?url=${encodeURIComponent('https://example.com/')}`,
    )
    await expect(handleUrlMeta(forbiddenRequest)).rejects.toMatchObject({
      status: 502,
      code: 'url_fetch_failed',
    })
  })

  it('requires a valid url query parameter', async () => {
    await expect(handleUrlMeta(new Request('https://mortix.example.com/api/url-meta'))).rejects.toMatchObject({
      status: 400,
      code: 'invalid_url',
    })
  })

  it('falls back to the non-Cloudflare relay when direct fetch returns 522', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('error code: 522', { status: 522, headers: { 'Content-Type': 'text/html' } }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: 'success',
            data: {
              title: 'Relay Title',
              description: 'Relay Desc',
              publisher: 'Relay Site',
              logo: { url: 'https://example.com/logo.png' },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
    vi.stubGlobal('fetch', fetchMock)

    const request = new Request(
      `https://mortix.example.com/api/url-meta?url=${encodeURIComponent('https://example.com/app')}`,
    )
    const res = await handleUrlMeta(request, {})
    expect(res.status).toBe(200)
    const data = (await res.json()) as Record<string, unknown>
    expect(data).toEqual({
      ok: true,
      url: 'https://example.com/app',
      title: 'Relay Title',
      description: 'Relay Desc',
      siteName: 'Relay Site',
      iconUrl: 'https://example.com/logo.png',
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const [relayTarget] = fetchMock.mock.calls[1] as unknown as [string, RequestInit]
    expect(relayTarget).toBe(
      `https://api.microlink.io/?url=${encodeURIComponent('https://example.com/app')}`,
    )
  })

  it('allows disabling the relay fallback via env', async () => {
    const fetchMock = vi.fn(async () =>
      new Response('error code: 522', { status: 522, headers: { 'Content-Type': 'text/html' } }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const request = new Request(
      `https://mortix.example.com/api/url-meta?url=${encodeURIComponent('https://example.com/app')}`,
    )
    await expect(
      handleUrlMeta(request, { URL_META_FALLBACK_ENDPOINT: 'off' }),
    ).rejects.toMatchObject({
      status: 502,
      code: 'url_fetch_failed',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('keeps the original error when the relay fallback also fails', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('error code: 522', { status: 522 }))
      .mockResolvedValueOnce(new Response('relay down', { status: 503 }))
    vi.stubGlobal('fetch', fetchMock)

    const request = new Request(
      `https://mortix.example.com/api/url-meta?url=${encodeURIComponent('https://example.com/app')}`,
    )
    await expect(handleUrlMeta(request, {})).rejects.toMatchObject({
      status: 502,
      code: 'url_fetch_failed',
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not invoke the relay fallback for non-HTML direct responses', async () => {
    const fetchMock = vi.fn(async () =>
      new Response('{"hello":1}', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const request = new Request(
      `https://mortix.example.com/api/url-meta?url=${encodeURIComponent('https://example.com/app.json')}`,
    )
    await expect(handleUrlMeta(request, {})).rejects.toMatchObject({
      status: 422,
      code: 'unsupported_content_type',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
