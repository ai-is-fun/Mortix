import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InstalledAppRecord } from '@mortix/sdk'
import {
  readInstalledAppWithRetry,
  resolveInstalledApp,
  toCleanResponse,
} from '../../sw/app-resolver.js'
import { MORTIX_APP_META_FILE } from '../../sw/virtual-host.js'

const sampleRecord: InstalledAppRecord = {
  id: 'quick-notes',
  sourceUrl: 'https://example.com/store/apps/quick-notes/mortix-manifest.json',
  installedAt: 1000,
  updatedAt: 2000,
  totalBytes: 12345,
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

function makeMockCacheStorage(entriesByCache: Record<string, Record<string, Response>>): CacheStorage {
  return {
    has: vi.fn(async (name: string) => name in entriesByCache),
    keys: vi.fn(async () => Object.keys(entriesByCache)),
    open: vi.fn(async (name: string) => {
      const store = entriesByCache[name] ?? {}
      return {
        match: vi.fn(async (req: RequestInfo | URL) => {
          const key = typeof req === 'string' ? req : req instanceof URL ? req.pathname : req.url
          return store[key]
        }),
      } as unknown as Cache
    }),
    delete: vi.fn(async () => true),
    match: vi.fn(async () => undefined),
  } as unknown as CacheStorage
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('SW app-resolver', () => {
  it('clears redirected flag while preserving status, headers, and body in toCleanResponse', async () => {
    const clean = new Response('ok', { status: 200 })
    await expect(toCleanResponse(clean)).resolves.toBe(clean)

    const bodyBuf = new TextEncoder().encode('<!doctype html><html></html>').buffer
    const redirectedMock = {
      redirected: true,
      status: 200,
      statusText: 'OK',
      headers: new Headers({ 'Content-Type': 'text/html; charset=utf-8' }),
      arrayBuffer: async () => bodyBuf,
    } as unknown as Response

    const normalized = await toCleanResponse(redirectedMock)
    expect(normalized).not.toBe(redirectedMock)
    expect(normalized.redirected).toBe(false)
    expect(normalized.status).toBe(200)
    expect(normalized.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
    await expect(normalized.text()).resolves.toBe('<!doctype html><html></html>')
  })

  it('returns IDB record directly when present and respects missing when cleanly uninstalled', async () => {
    const cacheStorage = makeMockCacheStorage({
      'mortix-app-quick-notes': {
        [`/p/quick-notes/${MORTIX_APP_META_FILE}`]: new Response(JSON.stringify(sampleRecord)),
      },
    })

    const found = await resolveInstalledApp(
      'quick-notes',
      '/',
      async () => ({ status: 'found', record: sampleRecord }),
      cacheStorage,
    )
    expect(found).toEqual({ status: 'found', record: sampleRecord })

    const missing = await resolveInstalledApp(
      'quick-notes',
      '/',
      async () => ({ status: 'missing' }),
      cacheStorage,
    )
    expect(missing).toEqual({ status: 'missing' })
  })

  it('falls back to _mortix_app_meta.json in Cache Storage when IDB lookup errors', async () => {
    const cacheStorage = makeMockCacheStorage({
      'mortix-app-quick-notes': {
        [`/proxy/4173/p/quick-notes/${MORTIX_APP_META_FILE}`]: new Response(
          JSON.stringify(sampleRecord),
          { headers: { 'Content-Type': 'application/json' } },
        ),
      },
    })

    const resolved = await resolveInstalledApp(
      'quick-notes',
      '/proxy/4173/',
      async () => ({ status: 'error' }),
      cacheStorage,
    )
    expect(resolved).toEqual({ status: 'found', record: sampleRecord })
  })

  it('falls back to legacy index.html record when IDB errors and _mortix_app_meta.json is absent', async () => {
    const cacheStorage = makeMockCacheStorage({
      'mortix-app-quick-notes': {
        '/p/quick-notes/index.html': new Response('<html>legacy</html>', {
          headers: { 'Content-Type': 'text/html' },
        }),
      },
    })

    const resolved = await resolveInstalledApp(
      'quick-notes',
      '/',
      async () => ({ status: 'error' }),
      cacheStorage,
    )
    expect(resolved.status).toBe('found')
    if (resolved.status === 'found') {
      expect(resolved.record.id).toBe('quick-notes')
      expect(resolved.record.manifest.entry).toBe('index.html')
      expect(resolved.record.manifest.version).toBe('local')
    }
  })

  it('returns missing when IDB errors and Cache Storage has no matching app cache', async () => {
    const cacheStorage = makeMockCacheStorage({})
    const resolved = await resolveInstalledApp(
      'quick-notes',
      '/',
      async () => ({ status: 'error' }),
      cacheStorage,
    )
    expect(resolved).toEqual({ status: 'missing' })
  })

  it('retries IDB lookup once on transient error and recovers on second attempt', async () => {
    let attempts = 0
    vi.stubGlobal('indexedDB', {
      open: vi.fn(() => {
        attempts++
        const req: Record<string, unknown> = {}
        queueMicrotask(() => {
          if (attempts === 1) {
            ;(req.onerror as (() => void) | undefined)?.()
            return
          }
          const tx: Record<string, unknown> = {
            objectStore: () => ({
              get: () => {
                const getReq: Record<string, unknown> = {}
                queueMicrotask(() => {
                  getReq.result = sampleRecord
                  ;(getReq.onsuccess as (() => void) | undefined)?.()
                  queueMicrotask(() => {
                    ;(tx.oncomplete as (() => void) | undefined)?.()
                  })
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
    })

    const result = await readInstalledAppWithRetry('quick-notes', 500, 10)
    expect(attempts).toBe(2)
    expect(result).toEqual({ status: 'found', record: sampleRecord })
  })
})
