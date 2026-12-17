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

import { checkAppUpdate, installOrUpdateApp } from '../installer.js'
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
      pathname: '/shell/',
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

    expect(result).toEqual({
      hasUpdate: true,
      currentVersion: '0.1.0',
      latestVersion: '0.2.0',
      manifestUrl: 'https://mortix.example.com/store/apps/quick-notes/mortix-manifest.json',
      manifest: v2Manifest,
    })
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

