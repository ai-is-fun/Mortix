import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InstalledAppRecord, MortixAccount } from '@mortix/sdk'
import {
  applyLauncherOrder,
  persistLauncherOrder,
  readLocalLauncherOrder,
  syncLauncherOrderOnAuth,
} from '../launcher-order.js'

const mockStore = vi.hoisted(() => new Map<string, unknown>())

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
    mockStore.set('launcherOrder', ['c'])
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true, appIds: ['b', 'a'], updatedAt: 1 }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await syncLauncherOrderOnAuth(user)

    expect(result.orderIds).toEqual(['b', 'a'])
    expect(mockStore.get('launcherOrder')).toEqual(['b', 'a'])
    await expect(readLocalLauncherOrder()).resolves.toEqual(['b', 'a'])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('uploads local order when the cloud order is empty', async () => {
    mockStore.set('launcherOrder', ['c', 'a'])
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
    expect(mockStore.get('launcherOrder')).toEqual(['c', 'a'])
  })

  it('uses local order when logged out or when cloud sync fails', async () => {
    mockStore.set('launcherOrder', ['b', 'a'])
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(syncLauncherOrderOnAuth(null)).resolves.toMatchObject({
      userId: null,
      orderIds: ['b', 'a'],
    })
    expect(fetchMock).not.toHaveBeenCalled()

    const failingFetch = vi.fn(async () => {
      throw new Error('offline')
    })
    vi.stubGlobal('fetch', failingFetch)
    await expect(syncLauncherOrderOnAuth(user)).resolves.toMatchObject({
      userId: user.id,
      orderIds: ['b', 'a'],
    })
  })

  it('saves local and cloud order after reorder and reports cloud failures', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true, appIds: ['b', 'a'], updatedAt: 3 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(persistLauncherOrder(user, ['b', 'a'])).resolves.toBe(true)
    expect(mockStore.get('launcherOrder')).toEqual(['b', 'a'])
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const failingFetch = vi.fn(async () => {
      throw new Error('offline')
    })
    vi.stubGlobal('fetch', failingFetch)
    await expect(persistLauncherOrder(user, ['a', 'b'])).resolves.toBe(false)
    expect(mockStore.get('launcherOrder')).toEqual(['a', 'b'])
  })
})
