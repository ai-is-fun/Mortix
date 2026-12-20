import { describe, expect, it } from 'vitest'
import type { InstalledAppRecord } from '@mortix/sdk'
import { getMortixBasePath, rebaseDeploymentUrl } from '../base-url.js'
import {
  buildAppWebManifest,
  buildLegacyFallbackRecord,
  buildPwaHelperScript,
  injectHostHeadTags,
  parseAppRoute,
  renderCacheMissingPage,
  renderUninstalledPage,
} from '../../sw/virtual-host.js'

const sampleRecord: InstalledAppRecord = {
  id: 'quick-notes',
  sourceUrl: 'http://localhost:4173/store/apps/quick-notes/mortix-manifest.json',
  installedAt: 1000,
  updatedAt: 2000,
  totalBytes: 42000,
  manifest: {
    schemaVersion: 1,
    id: 'quick-notes',
    name: '轻笔记',
    shortName: '轻笔记',
    version: '0.1.0',
    description: '离线本地笔记',
    themeColor: '#d97706',
    backgroundColor: '#fffdf8',
    entry: 'index.html',
    icons: [{ src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
    files: ['index.html', 'icons/icon-192.png'],
  },
  generatedIcons: {
    icon512: '_mortix_icon_512.png',
  },
}

describe('SW virtual-host helpers', () => {
  it('computes dynamic Mortix base path for root and subpath deployments', () => {
    expect(getMortixBasePath('/')).toBe('/')
    expect(getMortixBasePath('/index.html')).toBe('/')
    expect(getMortixBasePath('/my')).toBe('/')
    expect(getMortixBasePath('/my/')).toBe('/')
    expect(getMortixBasePath('/my/index.html')).toBe('/')
    expect(getMortixBasePath('/admin')).toBe('/')
    expect(getMortixBasePath('/admin/')).toBe('/')
    expect(getMortixBasePath('/admin/index.html')).toBe('/')
    expect(getMortixBasePath('/proxy/4173/')).toBe('/proxy/4173/')
    expect(getMortixBasePath('/proxy/4173/my/')).toBe('/proxy/4173/')
    expect(getMortixBasePath('/proxy/4173/admin/')).toBe('/proxy/4173/')
  })

  it('rebases deployment API URLs onto the current page origin behind reverse proxies', () => {
    expect(
      rebaseDeploymentUrl(
        'https://cf.example.com/api/apps/quick-notes/package.zip?x=1#hash',
        { origin: 'https://eo.example.com', basePath: '/' },
      ),
    ).toBe('https://eo.example.com/api/apps/quick-notes/package.zip?x=1#hash')
    expect(
      rebaseDeploymentUrl('/api/apps/quick-notes/mortix-manifest.json', {
        origin: 'https://eo.example.com',
        basePath: '/',
      }),
    ).toBe('https://eo.example.com/api/apps/quick-notes/mortix-manifest.json')
    expect(
      rebaseDeploymentUrl('https://cf.example.com/api/apps/quick-notes/package.zip', {
        origin: 'https://eo.example.com',
        basePath: '/proxy/4173/',
      }),
    ).toBe('https://eo.example.com/api/apps/quick-notes/package.zip')
  })

  it('keeps external and unrelated URLs unchanged', () => {
    expect(
      rebaseDeploymentUrl('https://cdn.example.com/apps/quick-notes.zip', {
        origin: 'https://eo.example.com',
        basePath: '/',
      }),
    ).toBe('https://cdn.example.com/apps/quick-notes.zip')
    expect(
      rebaseDeploymentUrl('https://cf.example.com/store/apps/quick-notes/mortix-manifest.json', {
        origin: 'https://eo.example.com',
        basePath: '/',
      }),
    ).toBe('https://cf.example.com/store/apps/quick-notes/mortix-manifest.json')
    expect(rebaseDeploymentUrl(null, { origin: 'https://eo.example.com' })).toBeNull()
  })

  it('parses /p/<appId> routes under root and subpath base paths', () => {
    expect(parseAppRoute('/p/quick-notes')).toEqual({
      appId: 'quick-notes',
      hasTrailingSlash: false,
      relPath: '',
    })
    expect(parseAppRoute('/p/quick-notes/')).toEqual({
      appId: 'quick-notes',
      hasTrailingSlash: true,
      relPath: '',
    })
    expect(parseAppRoute('/p/quick-notes/assets/main.js')).toEqual({
      appId: 'quick-notes',
      hasTrailingSlash: true,
      relPath: 'assets/main.js',
    })
    expect(parseAppRoute('/proxy/4173/p/quick-notes/assets/main.js', '/proxy/4173/')).toEqual({
      appId: 'quick-notes',
      hasTrailingSlash: true,
      relPath: 'assets/main.js',
    })
    expect(parseAppRoute('/my/')).toBeNull()
  })

  it('builds isolated web app manifest with disjoint /p/<id>/ scope and fallback 512 PNG', () => {
    const webManifest = buildAppWebManifest(sampleRecord)
    expect(webManifest.id).toBe('/p/quick-notes/')
    expect(webManifest.start_url).toBe('/p/quick-notes/')
    expect(webManifest.scope).toBe('/p/quick-notes/')
    expect(webManifest.display).toBe('standalone')
    expect(webManifest.icons).toEqual([
      {
        src: '/p/quick-notes/icons/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: undefined,
      },
      {
        src: '/p/quick-notes/_mortix_icon_512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
    ])

    const subpathManifest = buildAppWebManifest(sampleRecord, '/proxy/4173/')
    expect(subpathManifest.scope).toBe('/proxy/4173/p/quick-notes/')
    expect(subpathManifest.start_url).toBe('/proxy/4173/p/quick-notes/')
  })

  it('injects manifest, apple-touch-icon, base href, and PWA helper cleanly without duplicates', () => {
    const rawHtml = `<!doctype html>
<html>
  <head>
    <meta charset="UTF-8" />
    <link rel="manifest" href="/old-manifest.json" />
    <title>Notes</title>
  </head>
  <body><div id="app"></div></body>
</html>`

    const patched = injectHostHeadTags(rawHtml, sampleRecord)
    expect(patched).not.toContain('/old-manifest.json')
    expect(patched).toContain('<base href="/p/quick-notes/">')
    expect(patched).toContain(
      '<script id="mortix-runtime" data-mortix-runtime="1" src="/p/quick-notes/_mortix_runtime.js" data-app-id="quick-notes"></script>',
    )
    expect(patched).toContain('<link rel="manifest" href="/p/quick-notes/manifest.webmanifest">')
    expect(patched).toContain('<link rel="apple-touch-icon" href="/p/quick-notes/icons/icon-192.png">')
    expect(patched).toContain('<script src="/p/quick-notes/_mortix_pwa_helper.js" defer></script>')
    expect(patched.indexOf('_mortix_runtime.js')).toBeLessThan(patched.indexOf('<title>Notes</title>'))
  })

  it('injects the Mortix runtime once and ignores head tags inside HTML comments', () => {
    const rawHtml = `<!doctype html>
<html>
  <!-- <head> -->
  <head>
    <script id="mortix-runtime" data-mortix-runtime="1" src="/p/quick-notes/_mortix_runtime.js" data-app-id="quick-notes"></script>
    <title>Notes</title>
  </head>
  <body></body>
</html>`

    const patched = injectHostHeadTags(rawHtml, sampleRecord)
    expect(patched.match(/id="mortix-runtime"/g)).toHaveLength(1)
    expect(patched.match(/_mortix_runtime\.js/g)).toHaveLength(1)
    expect(patched.indexOf('<!-- <head> -->')).toBeGreaterThan(-1)
    expect(patched.indexOf('id="mortix-runtime"')).toBeLessThan(patched.indexOf('<title>Notes</title>'))
  })

  it('escapes appId safely and respects basePath and mobile viewport in uninstalled page', () => {
    const html = renderUninstalledPage('bad<script>alert(1)</script>', '/proxy/4173/')
    expect(html).toContain('应用未安装或已卸载')
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('href="/proxy/4173/favicon.svg"')
    expect(html).toContain('href="/proxy/4173/my/"')
    expect(html).toContain('viewport-fit=cover')
  })

  it('generates mobile-friendly PWA helper bar with box-sizing, safe-area insets, and narrow viewport rules', () => {
    const script = buildPwaHelperScript(sampleRecord, '/proxy/4173/')
    expect(script).toContain('box-sizing: border-box')
    expect(script).toContain('@media (max-width: 540px)')
    expect(script).toContain('env(safe-area-inset-bottom')
  })

  it('registers SW keep-alive and resets recovery counter before standalone early return', () => {
    const script = buildPwaHelperScript(sampleRecord, '/proxy/4173/')
    const standaloneReturnIdx = script.indexOf('if (isStandalone) return;')
    const resetIdx = script.indexOf('mortix:sw-recover:')
    const registerIdx = script.indexOf('.serviceWorker.register(')

    expect(standaloneReturnIdx).toBeGreaterThan(-1)
    expect(resetIdx).toBeGreaterThan(-1)
    expect(registerIdx).toBeGreaterThan(-1)
    expect(resetIdx).toBeLessThan(standaloneReturnIdx)
    expect(registerIdx).toBeLessThan(standaloneReturnIdx)
    expect(script).toContain('"/proxy/4173/"')
    expect(script).toContain('swBase + \'sw.js\'')
  })

  it('requests auto-update from the service worker before the standalone early return', () => {
    const script = buildPwaHelperScript(sampleRecord, '/proxy/4173/')
    const standaloneReturnIdx = script.indexOf('if (isStandalone) return;')
    const requestCallIdx = script.indexOf('requestAutoUpdateCheck();')
    const requestDefIdx = script.indexOf("type: 'CHECK_APP_UPDATE'")
    const resultDefIdx = script.indexOf('MORTIX_APP_UPDATE_RESULT')

    expect(requestCallIdx).toBeGreaterThan(-1)
    expect(requestCallIdx).toBeLessThan(standaloneReturnIdx)
    expect(requestDefIdx).toBeGreaterThan(-1)
    expect(resultDefIdx).toBeGreaterThan(-1)
  })

  it('renders cache-missing fallback page safely with app info and shell link', () => {
    const badRecord: InstalledAppRecord = {
      ...sampleRecord,
      manifest: {
        ...sampleRecord.manifest,
        name: 'Test<script>alert(1)</script>',
        version: '0.1.0<img src=x>',
      },
    }
    const html = renderCacheMissingPage(badRecord, '/proxy/4173/')
    expect(html).toContain('离线资源缓存已缺失')
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).toContain('Test&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('v0.1.0&lt;img src=x&gt;')
    expect(html).toContain('href="/proxy/4173/my/"')
  })

  it('builds a valid minimal fallback record for legacy cached apps', () => {
    const legacy = buildLegacyFallbackRecord('quick-notes')
    expect(legacy.id).toBe('quick-notes')
    expect(legacy.manifest.id).toBe('quick-notes')
    expect(legacy.manifest.entry).toBe('index.html')
    expect(legacy.manifest.files).toContain('index.html')
  })
})

