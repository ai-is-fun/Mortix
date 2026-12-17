import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { InstalledAppRecord } from '@mortix/sdk'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const html404Path = path.resolve(__dirname, '../../../public/404.html')
const html404Source = fs.readFileSync(html404Path, 'utf8')
const scriptMatch = html404Source.match(/<script>([\s\S]*?)<\/script>/)

const sampleOldRecord: InstalledAppRecord = {
  id: 'quick-notes',
  sourceUrl: 'https://mortix.example.com/store/apps/quick-notes/mortix-manifest.json',
  installedAt: 1000,
  updatedAt: 2000,
  totalBytes: 30000,
  manifest: {
    schemaVersion: 1,
    id: 'quick-notes',
    name: '轻笔记',
    shortName: '轻笔记',
    version: '0.1.0',
    description: '离线本地笔记',
    entry: 'index.html',
    icons: [{ src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
    files: ['index.html', 'icons/icon-192.png'],
  },
}

class MockNode {
  tagName: string
  id = ''
  className = ''
  hidden = false
  disabled = false
  type = ''
  children: MockNode[] = []
  attributes: Record<string, string> = {}
  listeners: Record<string, Array<() => void>> = {}
  private ownText = ''

  constructor(tagName: string, text = '') {
    this.tagName = tagName
    this.ownText = text
  }

  get firstChild(): MockNode | null {
    return this.children[0] ?? null
  }

  get textContent(): string {
    if (this.tagName === '#text') return this.ownText
    if (this.children.length === 0) return this.ownText
    return this.children.map((c) => c.textContent).join('')
  }

  set textContent(val: string) {
    this.children = []
    this.ownText = String(val ?? '')
  }

  appendChild(child: MockNode): MockNode {
    this.children.push(child)
    return child
  }

  removeChild(child: MockNode): MockNode {
    const idx = this.children.indexOf(child)
    if (idx >= 0) this.children.splice(idx, 1)
    return child
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = String(value)
    if (name === 'id') this.id = String(value)
  }

  getAttribute(name: string): string | null {
    return name in this.attributes ? this.attributes[name] : null
  }

  addEventListener(type: string, cb: () => void): void {
    this.listeners[type] = this.listeners[type] ?? []
    this.listeners[type].push(cb)
  }

  click(): void {
    for (const cb of this.listeners.click ?? []) {
      cb()
    }
  }

  findById(targetId: string): MockNode | null {
    if (this.id === targetId) return this
    for (const child of this.children) {
      const found = child.findById(targetId)
      if (found) return found
    }
    return null
  }
}

interface HarnessOptions {
  pathname: string
  href?: string
  search?: string
  hash?: string
  isSecureContext?: boolean
  idbMode?: 'found' | 'missing' | 'error'
  idbRecord?: InstalledAppRecord
  cachesMode?: 'present' | 'missing' | 'error'
  cacheRecords?: Record<string, { meta?: InstalledAppRecord; keys?: string[] }>
  sessionStore?: Record<string, string>
  swRegisterImpl?: (scriptUrl: string, opts?: { scope?: string }) => Promise<unknown>
}

function run404Script(opts: HarnessOptions) {
  if (!scriptMatch?.[1]) {
    throw new Error('Could not extract inline script from apps/shell/public/404.html')
  }

  const root = new MockNode('body')
  const favicon = new MockNode('link')
  favicon.id = 'mortix-favicon'
  favicon.setAttribute('href', '/favicon.svg')
  root.appendChild(favicon)

  const card = new MockNode('main')
  card.id = 'mortix-card'
  const badge = new MockNode('div', 'Mortix')
  badge.id = 'mortix-badge'
  const title = new MockNode('h1', '页面未找到或应用尚未安装')
  title.id = 'mortix-title'
  const desc = new MockNode('p', 'initial')
  desc.id = 'mortix-desc'
  const note = new MockNode('div')
  note.id = 'mortix-note'
  note.hidden = true
  const actions = new MockNode('div')
  actions.id = 'mortix-actions'
  const shellLink = new MockNode('a', '前往 Mortix 应用中心')
  shellLink.id = 'mortix-shell-link'
  shellLink.setAttribute('href', '/shell/')
  actions.appendChild(shellLink)
  card.appendChild(badge)
  card.appendChild(title)
  card.appendChild(desc)
  card.appendChild(note)
  card.appendChild(actions)
  root.appendChild(card)

  const doc = {
    title: '页面未找到或应用尚未离线安装 - Mortix',
    getElementById: (id: string) => root.findById(id),
    createElement: (tag: string) => new MockNode(tag),
    createTextNode: (text: string) => new MockNode('#text', text),
  }

  const href = opts.href ?? `https://mortix.example.com${opts.pathname}${opts.search ?? ''}${opts.hash ?? ''}`
  const locationMock = {
    pathname: opts.pathname,
    href,
    search: opts.search ?? '',
    hash: opts.hash ?? '',
    reload: vi.fn(),
    replace: vi.fn(),
  }

  const sessionMap = opts.sessionStore ?? {}
  const sessionStorageMock = {
    getItem: vi.fn((k: string) => (k in sessionMap ? sessionMap[k] : null)),
    setItem: vi.fn((k: string, v: string) => {
      sessionMap[k] = String(v)
    }),
    removeItem: vi.fn((k: string) => {
      delete sessionMap[k]
    }),
  }

  const idbMock = {
    open: vi.fn(() => {
      const req: Record<string, unknown> = {}
      queueMicrotask(() => {
        if (opts.idbMode === 'error') {
          ;(req.onerror as (() => void) | undefined)?.()
          return
        }
        const tx: Record<string, unknown> = {
          objectStore: () => ({
            get: () => {
              const getReq: Record<string, unknown> = {}
              queueMicrotask(() => {
                getReq.result = opts.idbMode === 'found' ? (opts.idbRecord ?? sampleOldRecord) : undefined
                ;(getReq.onsuccess as (() => void) | undefined)?.()
              })
              return getReq
            },
          }),
        }
        req.result = {
          objectStoreNames: { contains: (name: string) => name === 'apps' },
          transaction: () => tx,
          close: vi.fn(),
        }
        ;(req.onsuccess as (() => void) | undefined)?.()
      })
      return req
    }),
  }

  const cacheRecords = opts.cacheRecords ?? {}
  const cachesMock = {
    has: vi.fn(async (name: string) => {
      if (opts.cachesMode === 'error') throw new Error('Cache locked')
      return name in cacheRecords
    }),
    keys: vi.fn(async () => Object.keys(cacheRecords)),
    open: vi.fn(async (name: string) => {
      const entry = cacheRecords[name]
      return {
        match: vi.fn(async (url: string) => {
          if (entry?.meta && url.endsWith('/_mortix_app_meta.json')) {
            return { json: async () => entry.meta }
          }
          return undefined
        }),
        keys: vi.fn(async () => (entry?.keys ?? []).map((u) => ({ url: u }))),
      }
    }),
  }

  const defaultSwRegister = vi.fn(async () => ({
    active: { state: 'activated' },
    waiting: null,
    installing: null,
    addEventListener: vi.fn(),
  }))
  const registerSpy = opts.swRegisterImpl ? vi.fn(opts.swRegisterImpl) : defaultSwRegister

  const navigatorMock = {
    serviceWorker: {
      controller: null,
      register: registerSpy,
      ready: Promise.resolve({ active: { state: 'activated' } }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
  }

  const windowMock: Record<string, unknown> = {
    location: locationMock,
    sessionStorage: sessionStorageMock,
    isSecureContext: opts.isSecureContext ?? true,
  }

  const context = vm.createContext({
    window: windowMock,
    document: doc,
    navigator: navigatorMock,
    indexedDB: idbMock,
    caches: cachesMock,
    Promise,
    Error,
    JSON,
    Date,
    Array,
    String,
    Boolean,
    encodeURIComponent,
    setTimeout,
    clearTimeout,
  })

  vm.runInContext(scriptMatch[1], context)

  return {
    root,
    doc,
    title,
    desc,
    note,
    actions,
    favicon,
    locationMock,
    sessionMap,
    sessionStorageMock,
    registerSpy,
  }
}

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('404.html self-healing offline bootstrapper', () => {
  it('renders clean page-not-found for non-app routes without registering SW', async () => {
    const h = run404Script({ pathname: '/unknown' })
    await flushAsync()

    expect(h.title.textContent).toBe('页面未找到')
    expect(h.registerSpy).not.toHaveBeenCalled()
    expect(h.locationMock.reload).not.toHaveBeenCalled()
    expect(h.locationMock.replace).not.toHaveBeenCalled()
  })

  it('renders uninstalled message when neither IDB nor Cache Storage has the app', async () => {
    const h = run404Script({
      pathname: '/p/missing-app/',
      idbMode: 'missing',
      cachesMode: 'missing',
      cacheRecords: {},
    })
    await flushAsync()

    expect(h.title.textContent).toBe('应用尚未安装或已卸载')
    expect(h.desc.textContent).toContain('missing-app')
    expect(h.registerSpy).not.toHaveBeenCalled()
    expect(h.locationMock.reload).not.toHaveBeenCalled()
    expect(h.locationMock.replace).not.toHaveBeenCalled()
  })

  it('recovers SW and reloads when old app is installed in IDB (without requiring update)', async () => {
    const h = run404Script({
      pathname: '/p/quick-notes/',
      idbMode: 'found',
      idbRecord: sampleOldRecord,
      cacheRecords: {},
    })
    // Before async storage probe settles, it must never flash "应用尚未安装"
    expect(h.title.textContent).toBe('正在启动离线应用...')

    await flushAsync()

    expect(h.registerSpy).toHaveBeenCalledWith('/sw.js', { scope: '/' })
    expect(h.locationMock.reload).toHaveBeenCalledTimes(1)
    expect(h.title.textContent).not.toContain('尚未安装')
  })

  it('canonicalizes trailing slash via location.replace after SW recovery', async () => {
    const h = run404Script({
      pathname: '/p/quick-notes',
      href: 'https://mortix.example.com/p/quick-notes',
      idbMode: 'found',
      idbRecord: sampleOldRecord,
    })
    await flushAsync()

    expect(h.registerSpy).toHaveBeenCalledWith('/sw.js', { scope: '/' })
    expect(h.locationMock.replace).toHaveBeenCalledWith('/p/quick-notes/')
    expect(h.locationMock.reload).not.toHaveBeenCalled()
  })

  it('recovers via Cache Storage even when IDB throws an error (legacy or transient IDB failure)', async () => {
    const h = run404Script({
      pathname: '/p/quick-notes/',
      idbMode: 'error',
      cacheRecords: {
        'mortix-app-quick-notes': {
          keys: ['/p/quick-notes/index.html'],
        },
      },
    })
    await flushAsync()

    expect(h.registerSpy).toHaveBeenCalledWith('/sw.js', { scope: '/' })
    expect(h.locationMock.reload).toHaveBeenCalledTimes(1)
  })

  it('stops auto-reloading after loop guard limit and offers honest recovery UI with manual retry', async () => {
    const h = run404Script({
      pathname: '/p/quick-notes/',
      idbMode: 'found',
      idbRecord: sampleOldRecord,
      sessionStore: {
        'mortix:sw-recover:quick-notes': JSON.stringify({ count: 2, ts: Date.now() }),
      },
    })
    await flushAsync()

    expect(h.locationMock.reload).not.toHaveBeenCalled()
    expect(h.title.textContent).toBe('离线运行时暂未接管应用')
    expect(h.desc.textContent).toContain('轻笔记')
    expect(h.desc.textContent).toContain('v0.1.0')
    expect(h.desc.textContent).toContain('无需更新到最新版即可继续使用旧版')
    expect(h.desc.textContent).not.toContain('应用尚未安装')

    const openInShell = h.doc.getElementById('btn-open-in-shell')
    expect(openInShell?.getAttribute('href')).toBe('/shell/?app=quick-notes')

    const retryBtn = h.doc.getElementById('btn-retry-launch')
    expect(retryBtn).not.toBeNull()
    retryBtn!.click()
    await flushAsync()

    expect(h.sessionStorageMock.removeItem).toHaveBeenCalledWith('mortix:sw-recover:quick-notes')
    expect(h.registerSpy).toHaveBeenCalledWith('/sw.js', { scope: '/' })
    expect(h.locationMock.reload).toHaveBeenCalledTimes(1)
  })

  it('respects subpath deployment prefix when registering SW and resolving shell links', async () => {
    const h = run404Script({
      pathname: '/proxy/4173/p/quick-notes/',
      idbMode: 'found',
      idbRecord: sampleOldRecord,
    })
    await flushAsync()

    expect(h.favicon.getAttribute('href')).toBe('/proxy/4173/favicon.svg')
    expect(h.registerSpy).toHaveBeenCalledWith('/proxy/4173/sw.js', { scope: '/proxy/4173/' })
    expect(h.locationMock.reload).toHaveBeenCalledTimes(1)
  })
})
