import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InstalledAppRecord, MortixAppManifest } from '@mortix/sdk'
import { autoUpdateAppIfEnabled } from '../../sw/app-updater.js'
import { computeCrc32 } from '../zip.js'
import { MORTIX_APP_META_FILE } from '../../sw/virtual-host.js'

const v1Manifest: MortixAppManifest = {
  schemaVersion: 1,
  id: 'quick-notes',
  name: '轻笔记',
  version: '0.1.0',
  description: '离线本地笔记',
  entry: 'index.html',
  icons: [{ src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
  files: ['index.html', 'assets/old-a.js', 'icons/icon-192.png'],
}

const v2Manifest: MortixAppManifest = {
  ...v1Manifest,
  version: '0.2.0',
  files: ['index.html', 'assets/new-b.js', 'icons/icon-192.png'],
}

function makeRecord(overrides: Partial<InstalledAppRecord> = {}): InstalledAppRecord {
  return {
    id: 'quick-notes',
    manifest: v1Manifest,
    sourceUrl: 'https://mortix.example.com/store/apps/quick-notes/mortix-manifest.json',
    sourceType: 'manifest',
    installedAt: 1000,
    updatedAt: 1500,
    totalBytes: 500,
    ...overrides,
  }
}

function makeInMemoryCache(initial: Record<string, string>) {
  const toKey = (req: RequestInfo | URL): string => {
    const raw = typeof req === 'string' ? req : req instanceof URL ? req.toString() : req.url
    try {
      return new URL(raw, 'https://mortix.example.com').pathname
    } catch {
      return raw
    }
  }
  const store = new Map<string, Response>(
    Object.entries(initial).map(([key, body]) => [key, new Response(body, { status: 200 })]),
  )
  const cache = {
    put: vi.fn(async (req: RequestInfo | URL, res: Response) => {
      store.set(toKey(req), res)
    }),
    match: vi.fn(async (req: RequestInfo | URL) => store.get(toKey(req))),
    keys: vi.fn(async () =>
      Array.from(store.keys()).map(
        (key) => ({ url: `https://mortix.example.com${key}` }) as Request,
      ),
    ),
    delete: vi.fn(async (req: RequestInfo | URL) => store.delete(toKey(req))),
  } as unknown as Cache
  return { cache, store }
}

function createFakeIndexedDb(initial: {
  settings?: Record<string, unknown>
  apps?: Record<string, InstalledAppRecord>
}) {
  const settings = { ...(initial.settings ?? {}) }
  const apps = { ...(initial.apps ?? {}) }
  const indexedDBMock = {
    open: vi.fn(() => {
      const req: Record<string, unknown> = {}
      queueMicrotask(() => {
        const db = {
          objectStoreNames: {
            contains: (name: string) => ['apps', 'registries', 'settings'].includes(name),
          },
          close: vi.fn(),
          transaction: (storeName: string) => {
            const tx: Record<string, unknown> = {}
            tx.objectStore = () => ({
              get: (key: string) => {
                const getReq: Record<string, unknown> = {}
                queueMicrotask(() => {
                  if (storeName === 'settings') {
                    const value = settings[key]
                    getReq.result = value === undefined ? undefined : { key, value }
                  } else {
                    getReq.result = apps[key]
                  }
                  ;(getReq.onsuccess as (() => void) | undefined)?.()
                  queueMicrotask(() => (tx.oncomplete as (() => void) | undefined)?.())
                })
                return getReq
              },
              put: (value: unknown) => {
                const putReq: Record<string, unknown> = {}
                queueMicrotask(() => {
                  if (storeName === 'apps') {
                    const record = value as InstalledAppRecord
                    apps[record.id] = record
                  } else if (storeName === 'settings') {
                    const entry = value as { key: string; value: unknown }
                    settings[entry.key] = entry.value
                  }
                  ;(putReq.onsuccess as (() => void) | undefined)?.()
                  queueMicrotask(() => (tx.oncomplete as (() => void) | undefined)?.())
                })
                return putReq
              },
            })
            return tx
          },
        }
        req.result = db
        ;(req.onsuccess as (() => void) | undefined)?.()
      })
      return req
    }),
  }
  return { indexedDBMock, apps, settings }
}

function makeStoredZip(files: Record<string, string | Uint8Array>): ArrayBuffer {
  const encoder = new TextEncoder()
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0
  const entries = Object.entries(files)

  for (const [name, content] of entries) {
    const nameBytes = encoder.encode(name)
    const raw = typeof content === 'string' ? encoder.encode(content) : content
    const crc = computeCrc32(raw)

    const lh = new ArrayBuffer(30)
    const lv = new DataView(lh)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, 0x0800, true)
    lv.setUint16(8, 0, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, raw.length, true)
    lv.setUint32(22, raw.length, true)
    lv.setUint16(26, nameBytes.length, true)
    localParts.push(new Uint8Array(lh), nameBytes, raw)

    const ch = new ArrayBuffer(46)
    const cv = new DataView(ch)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, (3 << 8) | 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, 0x0800, true)
    cv.setUint16(10, 0, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, raw.length, true)
    cv.setUint32(24, raw.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    centralParts.push(new Uint8Array(ch), nameBytes)
    offset += lh.byteLength + nameBytes.length + raw.length
  }

  const cdSize = centralParts.reduce((sum, part) => sum + part.length, 0)
  const eocd = new ArrayBuffer(22)
  const ev = new DataView(eocd)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, offset, true)

  const all = [...localParts, ...centralParts, new Uint8Array(eocd)]
  const out = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0))
  let pos = 0
  for (const part of all) {
    out.set(part, pos)
    pos += part.length
  }
  return out.buffer
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('SW standalone app auto-updater', () => {
  it('updates an enabled app when its standalone page asks for an update check', async () => {
    const record = makeRecord()
    const { indexedDBMock, apps } = createFakeIndexedDb({
      settings: { autoUpdateApps: { 'quick-notes': true } },
      apps: { 'quick-notes': record },
    })
    vi.stubGlobal('indexedDB', indexedDBMock)

    const { cache, store } = makeInMemoryCache({
      '/p/quick-notes/index.html': '<html>v0.1.0</html>',
      '/p/quick-notes/assets/old-a.js': '// old',
      '/p/quick-notes/icons/icon-192.png': 'png',
    })
    vi.stubGlobal('caches', { open: vi.fn(async () => cache) })

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('mortix-manifest.json')) {
        return new Response(JSON.stringify(v2Manifest), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(`// ${url}`, {
        status: 200,
        headers: { 'Content-Type': 'application/javascript' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const outcome = await autoUpdateAppIfEnabled('quick-notes', {
      origin: 'https://mortix.example.com',
      basePath: '/',
    })

    expect(outcome).toEqual({ updated: true, appId: 'quick-notes', version: '0.2.0' })
    expect(apps['quick-notes']?.manifest.version).toBe('0.2.0')
    expect(apps['quick-notes']?.installedAt).toBe(1000)
    expect(apps['quick-notes']?.updatedAt).toBeGreaterThan(1500)
    expect(store.has('/p/quick-notes/assets/new-b.js')).toBe(true)
    expect(store.has('/p/quick-notes/assets/old-a.js')).toBe(false)
    expect(store.has('/p/quick-notes/index.html')).toBe(true)

    const metaRes = store.get(`/p/quick-notes/${MORTIX_APP_META_FILE}`)
    expect(metaRes).toBeDefined()
    const savedMeta = (await metaRes!.json()) as InstalledAppRecord
    expect(savedMeta.manifest.version).toBe('0.2.0')

    const fetchedUrls = fetchMock.mock.calls.map((call) => String(call[0]))
    expect(fetchedUrls.some((url) => url.endsWith('assets/new-b.js'))).toBe(true)
    expect(fetchedUrls.some((url) => url.endsWith('assets/old-a.js'))).toBe(false)
  })

  it('does not update when auto-update is disabled and the release is not forced', async () => {
    const record = makeRecord()
    const { indexedDBMock, apps } = createFakeIndexedDb({
      settings: { autoUpdateApps: {} },
      apps: { 'quick-notes': record },
    })
    vi.stubGlobal('indexedDB', indexedDBMock)

    const { cache } = makeInMemoryCache({})
    vi.stubGlobal('caches', { open: vi.fn(async () => cache) })
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('mortix-manifest.json')) {
        return new Response(JSON.stringify(v2Manifest), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('Not Found', { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const outcome = await autoUpdateAppIfEnabled('quick-notes', {
      origin: 'https://mortix.example.com',
      basePath: '/',
    })

    expect(outcome).toEqual({ updated: false, appId: 'quick-notes', version: null })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('mortix-manifest.json')
    expect(cache.put).not.toHaveBeenCalled()
    expect(apps['quick-notes']?.manifest.version).toBe('0.1.0')
  })

  it('forces an update even when auto-update is disabled when the manifest sets forceUpdate', async () => {
    const record = makeRecord()
    const { indexedDBMock, apps } = createFakeIndexedDb({
      settings: { autoUpdateApps: {} },
      apps: { 'quick-notes': record },
    })
    vi.stubGlobal('indexedDB', indexedDBMock)

    const { cache, store } = makeInMemoryCache({
      '/p/quick-notes/index.html': '<html>v0.1.0</html>',
      '/p/quick-notes/assets/old-a.js': '// old',
      '/p/quick-notes/icons/icon-192.png': 'png',
    })
    vi.stubGlobal('caches', { open: vi.fn(async () => cache) })
    const forcedManifest = { ...v2Manifest, forceUpdate: true }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (url.endsWith('mortix-manifest.json')) {
          return new Response(JSON.stringify(forcedManifest), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(`// ${url}`, { status: 200 })
      }),
    )

    const outcome = await autoUpdateAppIfEnabled('quick-notes', {
      origin: 'https://mortix.example.com',
      basePath: '/',
    })

    expect(outcome).toEqual({ updated: true, appId: 'quick-notes', version: '0.2.0' })
    expect(apps['quick-notes']?.manifest.version).toBe('0.2.0')
    expect(store.has('/p/quick-notes/assets/new-b.js')).toBe(true)
  })

  it('blocks updates when the new version requires a newer host', async () => {
    const record = makeRecord()
    const { indexedDBMock, apps } = createFakeIndexedDb({
      settings: { autoUpdateApps: { 'quick-notes': true } },
      apps: { 'quick-notes': record },
    })
    vi.stubGlobal('indexedDB', indexedDBMock)

    const { cache } = makeInMemoryCache({
      '/p/quick-notes/index.html': '<html>v0.1.0</html>',
    })
    vi.stubGlobal('caches', { open: vi.fn(async () => cache) })
    const incompatibleManifest = { ...v2Manifest, minHostVersion: '99.0.0' }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (url.endsWith('mortix-manifest.json')) {
          return new Response(JSON.stringify(incompatibleManifest), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response('Not Found', { status: 404 })
      }),
    )

    const outcome = await autoUpdateAppIfEnabled('quick-notes', {
      origin: 'https://mortix.example.com',
      basePath: '/',
    })

    expect(outcome).toEqual({ updated: false, appId: 'quick-notes', version: null })
    expect(cache.put).not.toHaveBeenCalled()
    expect(apps['quick-notes']?.manifest.version).toBe('0.1.0')
  })

  it('does not touch cache or metadata when remote version matches installed version', async () => {
    const record = makeRecord()
    const { indexedDBMock, apps } = createFakeIndexedDb({
      settings: { autoUpdateApps: { 'quick-notes': true } },
      apps: { 'quick-notes': record },
    })
    vi.stubGlobal('indexedDB', indexedDBMock)

    const { cache } = makeInMemoryCache({})
    vi.stubGlobal('caches', { open: vi.fn(async () => cache) })
    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify(v1Manifest), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const outcome = await autoUpdateAppIfEnabled('quick-notes', {
      origin: 'https://mortix.example.com',
      basePath: '/',
    })

    expect(outcome).toEqual({ updated: false, appId: 'quick-notes', version: null })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(cache.put).not.toHaveBeenCalled()
    expect(apps['quick-notes']?.updatedAt).toBe(1500)
  })

  it('updates remote ZIP apps when opened from the standalone page', async () => {
    const record = makeRecord({
      sourceUrl: 'https://cdn.example.com/apps/quick-notes.zip',
      sourceType: 'zip',
    })
    const { indexedDBMock, apps } = createFakeIndexedDb({
      settings: { autoUpdateApps: { 'quick-notes': true } },
      apps: { 'quick-notes': record },
    })
    vi.stubGlobal('indexedDB', indexedDBMock)

    const { cache, store } = makeInMemoryCache({
      '/p/quick-notes/index.html': '<html>v0.1.0</html>',
      '/p/quick-notes/assets/old-a.js': '// old',
      '/p/quick-notes/icons/icon-192.png': 'png',
    })
    vi.stubGlobal('caches', { open: vi.fn(async () => cache) })

    const zipV2 = makeStoredZip({
      'mortix-manifest.json': JSON.stringify(v2Manifest),
      'index.html': '<html>zip v0.2.0</html>',
      'assets/new-b.js': '// v2',
      'icons/icon-192.png': new Uint8Array([137, 80, 78, 71]),
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(zipV2, {
          status: 200,
          headers: { 'Content-Type': 'application/zip' },
        }),
      ),
    )

    const outcome = await autoUpdateAppIfEnabled('quick-notes', {
      origin: 'https://mortix.example.com',
      basePath: '/',
    })

    expect(outcome).toEqual({ updated: true, appId: 'quick-notes', version: '0.2.0' })
    expect(apps['quick-notes']?.manifest.version).toBe('0.2.0')
    expect(apps['quick-notes']?.sourceType).toBe('zip')
    expect(apps['quick-notes']?.sourceUrl).toBe('https://cdn.example.com/apps/quick-notes.zip')
    expect(store.has('/p/quick-notes/assets/new-b.js')).toBe(true)
    expect(store.has('/p/quick-notes/assets/old-a.js')).toBe(false)
  })
})
