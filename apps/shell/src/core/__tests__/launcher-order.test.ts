import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InstalledAppRecord, MortixAccount } from '@mortix/sdk'
import { applyLauncherOrder, syncLauncherOrderOnAuth } from '../launcher-order.js'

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

  it('prefers cloud order when logged in', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ ok: true, appIds: ['b', 'a'], updatedAt: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )
    const user: MortixAccount = {
      id: 'usr_1',
      username: 'alice',
      displayName: null,
      role: 'user',
    }
    const result = await syncLauncherOrderOnAuth(user)
    expect(result.orderIds).toEqual(['b', 'a'])
  })
})
