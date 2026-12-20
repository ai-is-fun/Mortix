import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildUrlMetaProxyUrl,
  extractUrlMetaFromHtml,
  fetchUrlMetaViaProxy,
} from '../url-meta.js'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('shell url-meta proxy', () => {
  it('replaces {url} at the configured position', () => {
    expect(
      buildUrlMetaProxyUrl(
        'https://any.paddings.cn/gh-proxy/{url}',
        'https://example.com/app?x=1',
      ),
    ).toBe('https://any.paddings.cn/gh-proxy/https://example.com/app?x=1')
  })

  it('rejects templates without {url} or non-http targets', () => {
    expect(() =>
      buildUrlMetaProxyUrl('https://proxy.example.com/', 'https://example.com/'),
    ).toThrow()
    expect(() =>
      buildUrlMetaProxyUrl('https://proxy.example.com/{url}', 'javascript:alert(1)'),
    ).toThrow()
  })

  it('extracts title, description, site name, and icon from HTML', () => {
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

  it('fetches metadata through the proxy from the browser', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        `<html><head>
          <title>Proxy App</title>
          <meta name="description" content="Via proxy">
          <link rel="icon" href="/icon.png">
        </head></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const meta = await fetchUrlMetaViaProxy(
      'https://any.paddings.cn/gh-proxy/{url}',
      'https://example.com/app',
    )
    expect(meta).toEqual({
      url: 'https://example.com/app',
      title: 'Proxy App',
      description: 'Via proxy',
      siteName: null,
      iconUrl: 'https://example.com/icon.png',
    })
    const [target, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(target).toBe('https://any.paddings.cn/gh-proxy/https://example.com/app')
    expect(init.credentials).toBe('omit')
  })

  it('throws when the proxy returns no usable metadata', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('not html', { status: 200 })),
    )
    await expect(
      fetchUrlMetaViaProxy('https://proxy.example.com/{url}', 'https://example.com/'),
    ).rejects.toThrow('未能从公共代理返回的内容中提取到有效信息')
  })

  it('throws on proxy HTTP errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('error', { status: 502 })),
    )
    await expect(
      fetchUrlMetaViaProxy('https://proxy.example.com/{url}', 'https://example.com/'),
    ).rejects.toThrow('公共代理返回 HTTP 502')
  })
})
