import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
    expect(getMortixBasePath('/apps')).toBe('/')
    expect(getMortixBasePath('/apps/')).toBe('/')
    expect(getMortixBasePath('/apps/index.html')).toBe('/')
    expect(getMortixBasePath('/my')).toBe('/')
    expect(getMortixBasePath('/my/')).toBe('/')
    expect(getMortixBasePath('/my/index.html')).toBe('/')
    expect(getMortixBasePath('/admin')).toBe('/')
    expect(getMortixBasePath('/admin/')).toBe('/')
    expect(getMortixBasePath('/admin/index.html')).toBe('/')
    expect(getMortixBasePath('/proxy/4173/')).toBe('/proxy/4173/')
    expect(getMortixBasePath('/proxy/4173/apps/')).toBe('/proxy/4173/')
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
    expect(html).toContain('href="/proxy/4173/apps/"')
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
    const requestCallIdx = script.indexOf('startUpdateFlow();')
    const requestDefIdx = script.indexOf("type: 'CHECK_APP_UPDATE'")
    const resultDefIdx = script.indexOf('MORTIX_APP_UPDATE_RESULT')

    expect(requestCallIdx).toBeGreaterThan(-1)
    expect(requestCallIdx).toBeLessThan(standaloneReturnIdx)
    expect(requestDefIdx).toBeGreaterThan(-1)
    expect(resultDefIdx).toBeGreaterThan(-1)
  })

  it('injects shell update handling for standalone sub-app pages', () => {
    const script = buildPwaHelperScript(sampleRecord, '/proxy/4173/', {
      buildId: '0.3.0-abc',
      version: '0.3.0',
    })
    expect(script).toContain('var shellBuildId = "0.3.0-abc";')
    expect(script).toContain('var shellVersion = "0.3.0";')
    expect(script).toContain("updateViaCache: 'none'")
    expect(script).toContain("addEventListener('controllerchange', handleShellControllerChange)")
    expect(script).toContain("type: 'PING'")
    expect(script).toContain('mortix:shell-auto-reload-ts')
    expect(script).toContain("addEventListener('visibilitychange'")
    expect(script).toContain("addEventListener('online'")
    expect(script).toContain("addEventListener('focus'")
    expect(script).toContain('Mortix 已更新至 v')
    expect(script).toContain('Mortix 已更新到最新版本，请刷新页面以应用')
    expect(() => new Function(script)).not.toThrow()

    const standaloneReturnIdx = script.indexOf('if (isStandalone) return;')
    expect(script.indexOf('handleShellControllerChange')).toBeLessThan(standaloneReturnIdx)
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
    expect(html).toContain('href="/proxy/4173/apps/"')
  })

  it('builds a valid minimal fallback record for legacy cached apps', () => {
    const legacy = buildLegacyFallbackRecord('quick-notes')
    expect(legacy.id).toBe('quick-notes')
    expect(legacy.manifest.id).toBe('quick-notes')
    expect(legacy.manifest.entry).toBe('index.html')
    expect(legacy.manifest.files).toContain('index.html')
  })
})

function createPwaHelperHarness(options?: {
  initialController?: boolean
  buildId?: string
  version?: string
  shellUpdateAvailable?: boolean
  appUpdate?: { updated: boolean; version?: string }
}) {
  const buildId = options?.buildId ?? '0.3.0-abc'
  const version = options?.version ?? '0.3.0'
  const storage = new Map<string, string>()
  const sessionStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, value)
    },
    removeItem: (key: string) => {
      storage.delete(key)
    },
  }
  const reload = vi.fn()
  const windowListeners: Record<string, Array<(ev?: unknown) => void>> = {}
  const documentListeners: Record<string, Array<(ev?: unknown) => void>> = {}
  const swListeners: Record<string, Array<() => void>> = {}
  const regListeners: Record<string, Array<() => void>> = {}

  const makeEl = (): Record<string, any> => ({
    id: '',
    _textContent: '',
    get textContent() {
      return this._textContent
    },
    set textContent(value: string) {
      this._textContent = value
      this.children.length = 0
    },
    style: { cssText: '' },
    children: [] as Array<Record<string, any>>,
    parentNode: null as Record<string, any> | null,
    attributes: {} as Record<string, string>,
    listeners: {} as Record<string, Array<() => void>>,
    setAttribute(name: string, value: string) {
      this.attributes[name] = value
    },
    appendChild(child: Record<string, any>) {
      child.parentNode = this
      this.children.push(child)
      return child
    },
    removeChild(child: Record<string, any>) {
      const idx = this.children.indexOf(child)
      if (idx >= 0) this.children.splice(idx, 1)
      child.parentNode = null
      return child
    },
    addEventListener(type: string, fn: () => void) {
      ;(this.listeners[type] ||= []).push(fn)
    },
  })

  const body = makeEl()
  const document = {
    readyState: 'loading',
    visibilityState: 'visible',
    body,
    documentElement: body,
    addEventListener(type: string, fn: (ev?: unknown) => void) {
      ;(documentListeners[type] ||= []).push(fn)
    },
    getElementById(id: string) {
      return body.children.find((c: Record<string, any>) => c.id === id) ?? null
    },
    createElement() {
      return makeEl()
    },
  }

  const win: Record<string, any> = {
    isSecureContext: true,
    sessionStorage,
    location: { reload },
    navigator: { standalone: false },
    addEventListener(type: string, fn: (ev?: unknown) => void) {
      ;(windowListeners[type] ||= []).push(fn)
    },
  }
  win.self = win
  win.top = win

  let controllerInfo = { appVersion: version, buildId }

  class FakePort {
    onmessage: ((ev: { data: any }) => void) | null = null
    other: FakePort | null = null
    postMessage(data: unknown) {
      this.other?.onmessage?.({ data })
    }
    close() {}
  }
  class FakeMessageChannel {
    port1 = new FakePort()
    port2 = new FakePort()
    constructor() {
      this.port1.other = this.port2
      this.port2.other = this.port1
    }
  }

  const messages: Array<{ type?: string; appId?: string }> = []
  const controller = {
    postMessage(message: { type?: string; appId?: string } | null, transfer?: FakePort[]) {
      if (message) messages.push(message)
      if (message?.type === 'PING' && transfer?.[0]) {
        transfer[0].postMessage({ type: 'PONG', ...controllerInfo })
      } else if (message?.type === 'CHECK_APP_UPDATE' && transfer?.[0]) {
        const appUpdate = options?.appUpdate ?? { updated: false }
        transfer[0].postMessage({
          type: 'MORTIX_APP_UPDATE_RESULT',
          appId: message.appId,
          updated: appUpdate.updated,
          version: appUpdate.version ?? '',
        })
      }
    },
  }

  let updateWorker: Record<string, any> | null = null
  const registration: Record<string, any> = {
    active: controller,
    installing: null,
    waiting: null,
    addEventListener(type: string, fn: () => void) {
      ;(regListeners[type] ||= []).push(fn)
    },
    update: vi.fn(async () => {
      if (options?.shellUpdateAvailable && !updateWorker) {
        updateWorker = {
          state: 'installing',
          postMessage: vi.fn(),
          addEventListener() {},
        }
        registration.installing = updateWorker
        for (const fn of regListeners.updatefound ?? []) fn()
      }
    }),
  }

  const serviceWorker: Record<string, any> = {
    controller: options?.initialController === false ? null : controller,
    addEventListener(type: string, fn: () => void) {
      ;(swListeners[type] ||= []).push(fn)
    },
    register: vi.fn(async () => registration),
    ready: Promise.resolve(registration),
  }
  const navigator = { onLine: true, serviceWorker }

  const script = buildPwaHelperScript(sampleRecord, '/proxy/4173/', { buildId, version })
  const run = new Function(
    'window',
    'document',
    'navigator',
    'MessageChannel',
    'setTimeout',
    'clearTimeout',
    'sessionStorage',
    script,
  )
  run(win, document, navigator, FakeMessageChannel, setTimeout, clearTimeout, sessionStorage)

  return {
    registration,
    reload,
    storage,
    body,
    messages,
    windowListeners,
    documentListeners,
    swListeners,
    setControllerInfo(next: { appVersion: string; buildId: string }) {
      controllerInfo = next
    },
    async flush() {
      for (let i = 0; i < 50; i++) {
        await Promise.resolve()
      }
    },
  }
}

describe('PWA helper shell updates in standalone sub-app pages', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('checks the shell Service Worker for updates when the page resumes', async () => {
    const h = createPwaHelperHarness()
    await h.flush()
    expect(h.registration.update).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(5001)
    for (const fn of h.documentListeners.visibilitychange ?? []) fn()
    await h.flush()
    expect(h.registration.update).toHaveBeenCalledTimes(2)
  })

  it('updates the shell first, then the app, and reloads only once when both have updates', async () => {
    const h = createPwaHelperHarness({
      shellUpdateAvailable: true,
      appUpdate: { updated: true, version: '0.2.0' },
    })
    await h.flush()

    expect(h.messages.some((m) => m.type === 'CHECK_APP_UPDATE')).toBe(false)
    const progressNotice = h.body.children.find(
      (c: Record<string, any>) => c.id === 'mortix-shell-update-notice',
    )
    expect(progressNotice?.children[0]?.textContent).toBe('发现 Mortix 新版本，正在下载更新...')

    h.setControllerInfo({ appVersion: '0.4.0', buildId: '0.4.0-xyz' })
    for (const fn of h.swListeners.controllerchange ?? []) fn()
    await h.flush()

    expect(h.messages.some((m) => m.type === 'CHECK_APP_UPDATE')).toBe(true)
    expect(h.body.children.find((c: Record<string, any>) => c.id === 'mortix-update-notice')).toBeUndefined()
    const notice = h.body.children.find(
      (c: Record<string, any>) => c.id === 'mortix-shell-update-notice',
    )
    expect(notice?.children[0]?.textContent).toBe(
      'Mortix 已更新至 v0.4.0，应用也已更新，即将自动刷新页面...',
    )

    await vi.advanceTimersByTimeAsync(1599)
    expect(h.reload).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(h.reload).toHaveBeenCalledTimes(1)
  })

  it('updates the app directly when the shell has no update', async () => {
    const h = createPwaHelperHarness({
      appUpdate: { updated: true, version: '0.2.0' },
    })
    await h.flush()

    expect(h.messages.some((m) => m.type === 'CHECK_APP_UPDATE')).toBe(true)
    const appNotice = h.body.children.find(
      (c: Record<string, any>) => c.id === 'mortix-update-notice',
    )
    expect(appNotice?.textContent).toBe('应用已更新到 v0.2.0，正在刷新…')

    await vi.advanceTimersByTimeAsync(599)
    expect(h.reload).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(h.reload).toHaveBeenCalledTimes(1)
  })

  it('notifies and auto-reloads when a new shell Service Worker takes control', async () => {
    const h = createPwaHelperHarness()
    await h.flush()

    h.setControllerInfo({ appVersion: '0.4.0', buildId: '0.4.0-xyz' })
    for (const fn of h.swListeners.controllerchange ?? []) fn()
    await h.flush()

    const notice = h.body.children.find(
      (c: Record<string, any>) => c.id === 'mortix-shell-update-notice',
    )
    expect(notice).toBeTruthy()
    expect(notice?.children[0]?.textContent).toBe('Mortix 已更新至 v0.4.0，即将自动刷新页面...')

    expect(h.reload).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1600)
    expect(h.reload).toHaveBeenCalledTimes(1)
    expect(h.storage.get('mortix:shell-auto-reload-ts')).toBeTruthy()
  })

  it('stays silent when the controller buildId already matches the page', async () => {
    const h = createPwaHelperHarness()
    await h.flush()

    for (const fn of h.swListeners.controllerchange ?? []) fn()
    await h.flush()
    await vi.advanceTimersByTimeAsync(2000)

    expect(h.reload).not.toHaveBeenCalled()
    expect(
      h.body.children.find(
        (c: Record<string, any>) => c.id === 'mortix-shell-update-notice',
      ),
    ).toBeUndefined()
  })

  it('ignores first-ever SW claim and suppresses auto-reload inside the guard window', async () => {
    const first = createPwaHelperHarness({ initialController: false })
    await first.flush()
    for (const fn of first.swListeners.controllerchange ?? []) fn()
    await first.flush()
    await vi.advanceTimersByTimeAsync(2000)
    expect(first.reload).not.toHaveBeenCalled()

    const h = createPwaHelperHarness()
    await h.flush()
    h.storage.set('mortix:shell-auto-reload-ts', String(Date.now() - 500))
    h.setControllerInfo({ appVersion: '0.4.0', buildId: '0.4.0-xyz' })
    for (const fn of h.swListeners.controllerchange ?? []) fn()
    await h.flush()
    await vi.advanceTimersByTimeAsync(2000)

    expect(h.reload).not.toHaveBeenCalled()
    const notice = h.body.children.find(
      (c: Record<string, any>) => c.id === 'mortix-shell-update-notice',
    )
    expect(notice?.children[0]?.textContent).toBe('Mortix 已更新到最新版本，请刷新页面以应用')
    const button = notice?.children[1]
    expect(button?.textContent).toBe('立即刷新')
    button?.listeners.click?.[0]?.()
    expect(h.reload).toHaveBeenCalledTimes(1)
  })
})

