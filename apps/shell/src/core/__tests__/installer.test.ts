import { deflateRawSync } from 'node:zlib'
import { reactive } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InstalledAppRecord, MortixAppManifest } from '@mortix/sdk'

const { mockGetInstalledApp, mockPutInstalledApp, mockDeleteInstalledApp } = vi.hoisted(() => ({
  mockGetInstalledApp: vi.fn(),
  mockPutInstalledApp: vi.fn(),
  mockDeleteInstalledApp: vi.fn(),
}))

vi.mock('../db.js', () => ({
  getInstalledApp: mockGetInstalledApp,
  putInstalledApp: mockPutInstalledApp,
  deleteInstalledApp: mockDeleteInstalledApp,
}))

import {
  checkAppUpdate,
  fetchManifestPreview,
  installFromZipFile,
  installFromZipPackage,
  installOrUpdateApp,
  previewZipFile,
} from '../installer.js'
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

function makeSimpleZip(files: Record<string, string | Uint8Array>): ArrayBuffer {
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0
  const entries = Object.entries(files)

  for (const [name, content] of entries) {
    const nameBytes = new TextEncoder().encode(name)
    const raw = typeof content === 'string' ? new TextEncoder().encode(content) : content
    const comp = new Uint8Array(deflateRawSync(raw))
    const crc = computeCrc32(raw)

    const lh = new ArrayBuffer(30)
    const lv = new DataView(lh)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, 0x0800, true)
    lv.setUint16(8, 8, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, comp.length, true)
    lv.setUint32(22, raw.length, true)
    lv.setUint16(26, nameBytes.length, true)

    localParts.push(new Uint8Array(lh), nameBytes, comp)

    const ch = new ArrayBuffer(46)
    const cv = new DataView(ch)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, (3 << 8) | 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, 0x0800, true)
    cv.setUint16(10, 8, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, comp.length, true)
    cv.setUint32(24, raw.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)

    centralParts.push(new Uint8Array(ch), nameBytes)
    offset += lh.byteLength + nameBytes.length + comp.length
  }

  const cdSize = centralParts.reduce((s, p) => s + p.length, 0)
  const eocd = new ArrayBuffer(22)
  const ev = new DataView(eocd)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, offset, true)

  const all = [...localParts, ...centralParts, new Uint8Array(eocd)]
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0))
  let pos = 0
  for (const part of all) {
    out.set(part, pos)
    pos += part.length
  }
  return out.buffer
}

function makeInMemoryCache(initial: Record<string, string>, events: string[], failKey?: string) {
  const store = new Map<string, Response>(
    Object.entries(initial).map(([k, body]) => [k, new Response(body, { status: 200 })]),
  )

  const cache: Cache = {
    put: vi.fn(async (req: RequestInfo | URL, res: Response) => {
      const key = typeof req === 'string' ? req : req instanceof URL ? req.pathname : req.url
      if (failKey && key.endsWith(failKey)) {
        throw new Error('Disk I/O write error')
      }
      events.push(`put:${key}`)
      store.set(key, res)
    }),
    match: vi.fn(async (req: RequestInfo | URL) => {
      const key = typeof req === 'string' ? req : req instanceof URL ? req.pathname : req.url
      return store.get(key)
    }),
    keys: vi.fn(async () =>
      Array.from(store.keys()).map((k) => ({ url: `https://mortix.example.com${k}` }) as Request),
    ),
    delete: vi.fn(async (req: RequestInfo | URL) => {
      const url = typeof req === 'string' ? req : req instanceof URL ? req.pathname : req.url
      const pathname = new URL(url, 'https://mortix.example.com').pathname
      events.push(`prune:${pathname}`)
      return store.delete(pathname)
    }),
    add: vi.fn(),
    addAll: vi.fn(),
    matchAll: vi.fn(),
  } as unknown as Cache

  return { cache, store }
}

function stubEnvironment(cache: Cache, events: string[], manifest: MortixAppManifest) {
  vi.stubGlobal('window', {
    isSecureContext: true,
    location: {
      protocol: 'https:',
      hostname: 'mortix.example.com',
      port: '',
      origin: 'https://mortix.example.com',
      pathname: '/apps/',
      search: '',
      hash: '',
    },
  })
  vi.stubGlobal('navigator', {
    serviceWorker: {},
  })

  const cacheStorage = {
    open: vi.fn(async () => cache),
    delete: vi.fn(async (name: string) => {
      events.push(`cacheStorage.delete:${name}`)
      return true
    }),
    has: vi.fn(async () => true),
    keys: vi.fn(async () => ['mortix-app-quick-notes']),
    match: vi.fn(async () => undefined),
  }
  vi.stubGlobal('caches', cacheStorage)

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('mortix-manifest.json')) {
        return new Response(JSON.stringify(manifest), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.endsWith('index.html')) {
        return new Response(`<html>v${manifest.version}</html>`, {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        })
      }
      return new Response(`// ${url}`, {
        status: 200,
        headers: { 'Content-Type': 'application/javascript' },
      })
    }),
  )

  return { cacheStorage }
}

beforeEach(() => {
  mockGetInstalledApp.mockReset()
  mockPutInstalledApp.mockReset()
  mockDeleteInstalledApp.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('installOrUpdateApp atomic update behavior', () => {
  it('updates without deleting cache upfront, writes non-entry assets before entry, saves _mortix_app_meta.json, and prunes stale keys after IDB write', async () => {
    const events: string[] = []
    const existingRecord: InstalledAppRecord = {
      id: 'quick-notes',
      manifest: v1Manifest,
      sourceUrl: 'https://mortix.example.com/store/apps/quick-notes/mortix-manifest.json',
      installedAt: 1000,
      updatedAt: 1500,
      totalBytes: 500,
    }
    mockGetInstalledApp.mockResolvedValue(existingRecord)
    mockPutInstalledApp.mockImplementation(async () => {
      events.push('idb.put')
    })

    const { cache, store } = makeInMemoryCache(
      {
        '/p/quick-notes/index.html': '<html>v0.1.0</html>',
        '/p/quick-notes/assets/old-a.js': '// old',
        '/p/quick-notes/icons/icon-192.png': 'png',
      },
      events,
    )
    const { cacheStorage } = stubEnvironment(cache, events, v2Manifest)

    const updated = await installOrUpdateApp(
      'https://mortix.example.com/store/apps/quick-notes/mortix-manifest.json',
    )

    expect(updated.manifest.version).toBe('0.2.0')
    expect(updated.installedAt).toBe(1000)
    expect(cacheStorage.delete).not.toHaveBeenCalled()

    const putNewAssetIdx = events.indexOf('put:/p/quick-notes/assets/new-b.js')
    const putEntryIdx = events.indexOf('put:/p/quick-notes/index.html')
    const putMetaIdx = events.indexOf(`put:/p/quick-notes/${MORTIX_APP_META_FILE}`)
    const idbPutIdx = events.indexOf('idb.put')
    const pruneOldIdx = events.indexOf('prune:/p/quick-notes/assets/old-a.js')

    expect(putNewAssetIdx).toBeGreaterThan(-1)
    expect(putEntryIdx).toBeGreaterThan(putNewAssetIdx)
    expect(putMetaIdx).toBeGreaterThan(putNewAssetIdx)
    expect(idbPutIdx).toBeGreaterThan(putEntryIdx)
    expect(pruneOldIdx).toBeGreaterThan(idbPutIdx)

    expect(store.has('/p/quick-notes/assets/old-a.js')).toBe(false)
    expect(store.has('/p/quick-notes/assets/new-b.js')).toBe(true)
    expect(store.has('/p/quick-notes/index.html')).toBe(true)

    const metaRes = store.get(`/p/quick-notes/${MORTIX_APP_META_FILE}`)
    expect(metaRes).toBeDefined()
    const savedMeta = (await metaRes!.json()) as InstalledAppRecord
    expect(savedMeta.id).toBe('quick-notes')
    expect(savedMeta.manifest.version).toBe('0.2.0')
  })

  it('preserves existing v0.1.0 cache entries and IDB record when a new asset write fails mid-update', async () => {
    const events: string[] = []
    const existingRecord: InstalledAppRecord = {
      id: 'quick-notes',
      manifest: v1Manifest,
      sourceUrl: 'https://mortix.example.com/store/apps/quick-notes/mortix-manifest.json',
      installedAt: 1000,
      updatedAt: 1500,
      totalBytes: 500,
    }
    mockGetInstalledApp.mockResolvedValue(existingRecord)
    mockPutInstalledApp.mockImplementation(async () => {
      events.push('idb.put')
    })

    const { cache, store } = makeInMemoryCache(
      {
        '/p/quick-notes/index.html': '<html>v0.1.0</html>',
        '/p/quick-notes/assets/old-a.js': '// old',
        '/p/quick-notes/icons/icon-192.png': 'png',
      },
      events,
      'assets/new-b.js',
    )
    stubEnvironment(cache, events, v2Manifest)

    await expect(
      installOrUpdateApp('https://mortix.example.com/store/apps/quick-notes/mortix-manifest.json'),
    ).rejects.toThrow('Disk I/O write error')

    expect(mockPutInstalledApp).not.toHaveBeenCalled()
    expect(store.has('/p/quick-notes/assets/old-a.js')).toBe(true)
    expect(await store.get('/p/quick-notes/index.html')!.text()).toBe('<html>v0.1.0</html>')
  })
})

describe('checkAppUpdate', () => {
  it('returns manifest details and does not touch Cache Storage or IDB when update is available', async () => {
    const events: string[] = []
    const existingRecord: InstalledAppRecord = {
      id: 'quick-notes',
      manifest: v1Manifest,
      sourceUrl: 'https://mortix.example.com/store/apps/quick-notes/mortix-manifest.json',
      installedAt: 1000,
      updatedAt: 1500,
      totalBytes: 500,
    }
    const { cache } = makeInMemoryCache({}, events)
    const { cacheStorage } = stubEnvironment(cache, events, v2Manifest)

    const result = await checkAppUpdate(existingRecord)

    expect(result).toMatchObject({
      hasUpdate: true,
      currentVersion: '0.1.0',
      latestVersion: '0.2.0',
      manifestUrl: 'https://mortix.example.com/store/apps/quick-notes/mortix-manifest.json',
      manifest: v2Manifest,
      forceUpdate: false,
      hostCompatible: true,
    })
    expect(result.hostVersion).toBeTruthy()
    expect(cacheStorage.open).not.toHaveBeenCalled()
    expect(cacheStorage.delete).not.toHaveBeenCalled()
    expect(mockPutInstalledApp).not.toHaveBeenCalled()
  })

  it('returns hasUpdate: false when remote version matches installed version', async () => {
    const events: string[] = []
    const existingRecord: InstalledAppRecord = {
      id: 'quick-notes',
      manifest: v1Manifest,
      sourceUrl: 'https://mortix.example.com/store/apps/quick-notes/mortix-manifest.json',
      installedAt: 1000,
      updatedAt: 1500,
      totalBytes: 500,
    }
    const { cache } = makeInMemoryCache({}, events)
    stubEnvironment(cache, events, v1Manifest)

    const result = await checkAppUpdate(existingRecord)

    expect(result.hasUpdate).toBe(false)
    expect(result.currentVersion).toBe('0.1.0')
    expect(result.latestVersion).toBe('0.1.0')
  })
})

describe('ZIP package install and update behavior', () => {
  it('installs from remote .zip URL atomically, sets sourceType to zip, and preserves .zip sourceUrl', async () => {
    const events: string[] = []
    mockGetInstalledApp.mockResolvedValue(undefined)
    mockPutInstalledApp.mockImplementation(async () => {
      events.push('idb.put')
    })

    const zipBuf = makeSimpleZip({
      'mortix-manifest.json': JSON.stringify(v2Manifest),
      'index.html': '<html>zip v0.2.0</html>',
      'assets/new-b.js': 'console.log("from-zip")',
      'icons/icon-192.png': new Uint8Array([137, 80, 78, 71]),
    })

    const { cache, store } = makeInMemoryCache({}, events)
    stubEnvironment(cache, events, v2Manifest)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (url === 'https://cdn.example.com/apps/quick-notes.zip') {
          return new Response(zipBuf, {
            status: 200,
            headers: {
              'Content-Type': 'application/zip',
              'Content-Length': String(zipBuf.byteLength),
            },
          })
        }
        return new Response('Not Found', { status: 404 })
      }),
    )

    const phases: string[] = []
    const record = await installOrUpdateApp(
      'https://cdn.example.com/apps/quick-notes.zip',
      (p) => phases.push(p.phase),
    )

    expect(record.id).toBe('quick-notes')
    expect(record.sourceUrl).toBe('https://cdn.example.com/apps/quick-notes.zip')
    expect(record.sourceType).toBe('zip')
    expect(phases).toContain('extracting')
    expect(store.has('/p/quick-notes/assets/new-b.js')).toBe(true)
    expect(await store.get('/p/quick-notes/index.html')!.text()).toBe('<html>zip v0.2.0</html>')

    const putEntryIdx = events.indexOf('put:/p/quick-notes/index.html')
    const putAssetIdx = events.indexOf('put:/p/quick-notes/assets/new-b.js')
    const idbPutIdx = events.indexOf('idb.put')
    expect(putAssetIdx).toBeGreaterThan(-1)
    expect(putEntryIdx).toBeGreaterThan(putAssetIdx)
    expect(idbPutIdx).toBeGreaterThan(putEntryIdx)
  })

  it('rejects installing a package whose minHostVersion is newer than the current host', async () => {
    const events: string[] = []
    mockGetInstalledApp.mockResolvedValue(undefined)
    mockPutInstalledApp.mockResolvedValue(undefined)

    const incompatibleManifest = { ...v2Manifest, minHostVersion: '99.0.0' }
    const zipBuf = makeSimpleZip({
      'mortix-manifest.json': JSON.stringify(incompatibleManifest),
      'index.html': '<html>future</html>',
      'assets/new-b.js': '// future',
      'icons/icon-192.png': new Uint8Array([137, 80, 78, 71]),
    })

    const { cache } = makeInMemoryCache({}, events)
    stubEnvironment(cache, events, incompatibleManifest)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (url === 'https://cdn.example.com/apps/quick-notes.zip') {
          return new Response(zipBuf, {
            status: 200,
            headers: { 'Content-Type': 'application/zip' },
          })
        }
        return new Response('Not Found', { status: 404 })
      }),
    )

    await expect(
      installOrUpdateApp('https://cdn.example.com/apps/quick-notes.zip'),
    ).rejects.toThrow(/minHostVersion|宿主版本|v99\.0\.0/)
    expect(mockPutInstalledApp).not.toHaveBeenCalled()
  })

  it('reuses preloadedZip from fetchManifestPreview without triggering a second fetch', async () => {
    const events: string[] = []
    mockGetInstalledApp.mockResolvedValue(undefined)
    mockPutInstalledApp.mockResolvedValue(undefined)

    const zipBuf = makeSimpleZip({
      'mortix-manifest.json': JSON.stringify(v1Manifest),
      'index.html': '<html>previewed</html>',
      'assets/old-a.js': '// v1',
      'icons/icon-192.png': new Uint8Array([137, 80, 78, 71]),
    })

    const { cache } = makeInMemoryCache({}, events)
    stubEnvironment(cache, events, v1Manifest)
    const fetchMock = vi.fn(async () => {
      return new Response(zipBuf, {
        status: 200,
        headers: { 'Content-Type': 'application/zip' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const preview = await fetchManifestPreview('https://cdn.example.com/apps/quick-notes.zip')
    expect(preview.sourceType).toBe('zip')
    expect(preview.zipPackage).toBeDefined()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const installed = await installOrUpdateApp(preview.manifestUrl, undefined, {
      preloadedZip: preview.zipPackage,
    })
    expect(installed.sourceType).toBe('zip')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('saves a structured-cloneable manifest when preview data is wrapped in a reactive proxy', async () => {
    const events: string[] = []
    mockGetInstalledApp.mockResolvedValue(undefined)
    mockPutInstalledApp.mockImplementation(async (record: InstalledAppRecord) => {
      // 模拟 IndexedDB 的结构化克隆校验，Proxy 会在这里抛 DataCloneError
      expect(() => structuredClone(record)).not.toThrow()
    })

    const zipBuf = makeSimpleZip({
      'mortix-manifest.json': JSON.stringify(v1Manifest),
      'index.html': '<html>reactive</html>',
      'assets/old-a.js': '// v1',
      'icons/icon-192.png': new Uint8Array([137, 80, 78, 71]),
    })

    const { cache, store } = makeInMemoryCache({}, events)
    stubEnvironment(cache, events, v1Manifest)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(zipBuf, {
          status: 200,
          headers: { 'Content-Type': 'application/zip' },
        }),
      ),
    )

    const preview = reactive(
      await fetchManifestPreview('https://cdn.example.com/apps/quick-notes.zip'),
    )
    const installed = await installFromZipPackage(preview.zipPackage!, {
      sourceUrl: preview.manifestUrl,
      sourceType: 'zip',
    })

    expect(installed.id).toBe('quick-notes')
    expect(store.has('/p/quick-notes/index.html')).toBe(true)
    expect(mockPutInstalledApp).toHaveBeenCalledTimes(1)
  })

  it('detects ZIP magic bytes on dynamic URLs without a .zip path suffix', async () => {
    const events: string[] = []
    mockGetInstalledApp.mockResolvedValue(undefined)
    mockPutInstalledApp.mockResolvedValue(undefined)

    const zipBuf = makeSimpleZip({
      'mortix-manifest.json': JSON.stringify(v1Manifest),
      'index.html': '<html>signed-url</html>',
      'assets/old-a.js': '// signed',
      'icons/icon-192.png': new Uint8Array([137, 80, 78, 71]),
    })

    const { cache, store } = makeInMemoryCache({}, events)
    stubEnvironment(cache, events, v1Manifest)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (url === 'https://api.example.com/download?app=quick-notes') {
          return new Response(zipBuf, {
            status: 200,
            headers: { 'Content-Type': 'application/octet-stream' },
          })
        }
        return new Response('Not Found', { status: 404 })
      }),
    )

    const record = await installOrUpdateApp('https://api.example.com/download?app=quick-notes')
    expect(record.sourceType).toBe('zip')
    expect(record.sourceUrl).toBe('https://api.example.com/download?app=quick-notes')
    expect(await store.get('/p/quick-notes/index.html')!.text()).toBe('<html>signed-url</html>')
  })

  it('checks updates for remote .zip apps and applies update reusing zipPackage without re-fetching', async () => {
    const events: string[] = []
    const existingRecord: InstalledAppRecord = {
      id: 'quick-notes',
      manifest: v1Manifest,
      sourceUrl: 'https://cdn.example.com/apps/quick-notes.zip',
      sourceType: 'zip',
      installedAt: 1000,
      updatedAt: 1500,
      totalBytes: 400,
    }
    mockGetInstalledApp.mockResolvedValue(existingRecord)
    mockPutInstalledApp.mockResolvedValue(undefined)

    const zipV2 = makeSimpleZip({
      'mortix-manifest.json': JSON.stringify(v2Manifest),
      'index.html': '<html>zip v0.2.0</html>',
      'assets/new-b.js': '// v2',
      'icons/icon-192.png': new Uint8Array([137, 80, 78, 71]),
    })

    const { cache } = makeInMemoryCache({}, events)
    stubEnvironment(cache, events, v2Manifest)
    const fetchMock = vi.fn(
      async () =>
        new Response(zipV2, {
          status: 200,
          headers: { 'Content-Type': 'application/zip' },
        }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const checkResult = await checkAppUpdate(existingRecord)
    expect(checkResult.hasUpdate).toBe(true)
    expect(checkResult.latestVersion).toBe('0.2.0')
    expect(checkResult.zipPackage).toBeDefined()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const updated = await installOrUpdateApp(checkResult.manifestUrl, undefined, {
      preloadedZip: checkResult.zipPackage,
    })
    expect(updated.manifest.version).toBe('0.2.0')
    expect(updated.sourceType).toBe('zip')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('previews and installs local .zip File and rejects remote update check on local-zip apps', async () => {
    const events: string[] = []
    mockGetInstalledApp.mockResolvedValue(undefined)
    mockPutInstalledApp.mockResolvedValue(undefined)

    const zipBuf = makeSimpleZip({
      'dist/mortix-manifest.json': JSON.stringify(v1Manifest),
      'dist/index.html': '<html>local zip</html>',
      'dist/assets/old-a.js': '// local',
      'dist/icons/icon-192.png': new Uint8Array([137, 80, 78, 71]),
    })

    const { cache, store } = makeInMemoryCache({}, events)
    stubEnvironment(cache, events, v1Manifest)

    const fakeFile = new File([zipBuf], 'quick-notes.zip', { type: 'application/zip' })
    const preview = await previewZipFile(fakeFile)
    expect(preview.sourceType).toBe('local-zip')
    expect(preview.manifestUrl).toBe('local-zip://quick-notes.zip')
    expect(preview.zipPackage).toBeDefined()

    const fromPreview = await installFromZipPackage(preview.zipPackage!, {
      sourceUrl: preview.manifestUrl,
      sourceType: 'local-zip',
    })
    expect(fromPreview.sourceType).toBe('local-zip')
    expect(await store.get('/p/quick-notes/index.html')!.text()).toBe('<html>local zip</html>')

    const direct = await installFromZipFile(fakeFile)
    expect(direct.sourceType).toBe('local-zip')

    await expect(checkAppUpdate(direct)).rejects.toThrow('本地 ZIP')
  })
})

