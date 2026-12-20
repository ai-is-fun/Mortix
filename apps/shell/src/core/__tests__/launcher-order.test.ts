import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InstalledAppRecord, MortixAccount } from '@mortix/sdk'
import {
  applyLauncherOrder,
  persistLauncherOrder,
  readCachedLauncherOrderSync,
  syncLauncherOrderOnAuth,
  writeCachedLauncherOrderSync,
} from '../launcher-order.js'

const mockStore = vi.hoisted(() => new Map<string, unknown>())
const localCache = new Map<string, string>()

vi.mock('../db.js', () => ({
  getSetting: vi.fn(async (key: string) => mockStore.get(key)),
  setSetting: vi.fn(async (key: string, value: unknown) => {
    mockStore.set(key, value)
  }),
}))

function makeApp(id: string): InstalledAppRecord {
  return {
    id,
    sourceUrl: `https://example.com/${id}/mortix-manifest.json`,
    installedAt: 1,
    updatedAt: 1,
    totalBytes: 0,
    manifest: {
      schemaVersion: 1,
      id,
      name: id,
      version: '1.0.0',
      description: '',
      entry: 'index.html',
      icons: [],
      files: [],
    },
  }
}

const user: MortixAccount = {
  id: 'usr_1',
  username: 'alice',
  displayName: null,
  role: 'user',
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

beforeEach(() => {
  mockStore.clear()
  localCache.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => localCache.get(key) ?? null,
    setItem: (key: string, value: string) => {
      localCache.set(key, String(value))
    },
    removeItem: (key: string) => {
      localCache.delete(key)
    },
    clear: () => {
      localCache.clear()
    },
    key: (index: number) => Array.from(localCache.keys())[index] ?? null,
    get length() {
      return localCache.size
    },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('launcher order helpers', () => {
  it('orders installed apps by saved ids and keeps new apps at the end', () => {
    const apps = [makeApp('a'), makeApp('b'), makeApp('c')]
    const ordered = applyLauncherOrder(apps, ['c', 'missing', 'a'])
    expect(ordered.map((app) => app.id)).toEqual(['c', 'a', 'b'])
  })

  it('prefers cloud order when logged in and caches it locally', async () => {
    mockStore.set('launcherOrder:user:usr_1', ['c'])
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true, appIds: ['b', 'a'], updatedAt: 1 }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await syncLauncherOrderOnAuth(user)

    expect(result.orderIds).toEqual(['b', 'a'])
    expect(mockStore.get('launcherOrder:user:usr_1')).toEqual(['b', 'a'])
    expect(readCachedLauncherOrderSync()).toEqual(['b', 'a'])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('uploads local order when the cloud order is empty', async () => {
    mockStore.set('launcherOrder:anon', ['c', 'a'])
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        return jsonResponse({ ok: true, appIds: ['c', 'a'], updatedAt: 2 })
      }
      return jsonResponse({ ok: true, appIds: [], updatedAt: null })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await syncLauncherOrderOnAuth(user)

    expect(result.orderIds).toEqual(['c', 'a'])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('PUT')
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      appIds: ['c', 'a'],
    })
    expect(mockStore.get('launcherOrder:user:usr_1')).toEqual(['c', 'a'])
  })

  it('uses anonymous local order when logged out', async () => {
    mockStore.set('launcherOrder:anon', ['b'])
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const result = await syncLauncherOrderOnAuth(null)

    expect(result.orderIds).toEqual(['b'])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('hydrates cached order synchronously before local storage resolves', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true, appIds: ['c', 'a'], updatedAt: 3 }))
    vi.stubGlobal('fetch', fetchMock)

    const pending = persistLauncherOrder(user, ['c', 'a'])
    expect(readCachedLauncherOrderSync()).toEqual(['c', 'a'])
    await expect(pending).resolves.toBe(true)
    expect(readCachedLauncherOrderSync()).toEqual(['c', 'a'])
  })

  it('keeps cached user order when auth state is not resolved or offline', async () => {
    writeCachedLauncherOrderSync(user.id, ['b', 'a'])
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const result = await syncLauncherOrderOnAuth(null)

    expect(result.orderIds).toEqual(['b', 'a'])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('uses cached user order to seed an empty cloud order', async () => {
    writeCachedLauncherOrderSync(user.id, ['c', 'a'])
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        return jsonResponse({ ok: true, appIds: ['c', 'a'], updatedAt: 4 })
      }
      return jsonResponse({ ok: true, appIds: [], updatedAt: null })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await syncLauncherOrderOnAuth(user)

    expect(result.orderIds).toEqual(['c', 'a'])
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('PUT')
    expect(mockStore.get('launcherOrder:user:usr_1')).toEqual(['c', 'a'])
  })

  it('saves local and cloud order after reorder and reports cloud failures', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true, appIds: ['b', 'a'], updatedAt: 3 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(persistLauncherOrder(user, ['b', 'a'])).resolves.toBe(true)
    expect(mockStore.get('launcherOrder:user:usr_1')).toEqual(['b', 'a'])
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const failingFetch = vi.fn(async () => {
      throw new Error('offline')
    })
    vi.stubGlobal('fetch', failingFetch)
    await expect(persistLauncherOrder(user, ['a', 'b'])).resolves.toBe(false)
    expect(mockStore.get('launcherOrder:user:usr_1')).toEqual(['a', 'b'])
  })
})
