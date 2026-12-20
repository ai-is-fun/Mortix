import { describe, expect, it } from 'vitest'
import { isBuiltinStoreAppUrl, resolveAutoUpdateEnabled } from '../builtin-apps.js'
import { shouldBypassShellResourceCache } from '../../sw/cache-policy.js'

const origin = 'https://mortix.example.com'

describe('built-in app detection', () => {
  it('recognizes same-origin store apps under the shell base path', () => {
    expect(
      isBuiltinStoreAppUrl(`${origin}/store/apps/quick-notes.zip`, { origin, basePath: '/' }),
    ).toBe(true)
    expect(
      isBuiltinStoreAppUrl(`${origin}/sub/store/apps/focus-timer/mortix-manifest.json`, {
        origin,
        basePath: '/sub/',
      }),
    ).toBe(true)
    expect(
      isBuiltinStoreAppUrl(`${origin}/store/registry.json`, { origin, basePath: '/' }),
    ).toBe(false)
    expect(
      isBuiltinStoreAppUrl('https://cdn.example.com/store/apps/quick-notes.zip', {
        origin,
        basePath: '/',
      }),
    ).toBe(false)
  })

  it('defaults built-in apps to auto-update while allowing explicit opt-out', () => {
    const app = {
      id: 'quick-notes',
      sourceUrl: `${origin}/store/apps/quick-notes.zip`,
      sourceType: 'zip' as const,
    }
    expect(resolveAutoUpdateEnabled(app, {}, { origin, basePath: '/' })).toBe(true)
    expect(
      resolveAutoUpdateEnabled(app, { 'quick-notes': false }, { origin, basePath: '/' }),
    ).toBe(false)
    expect(
      resolveAutoUpdateEnabled(
        { id: 'custom', sourceUrl: 'https://cdn.example.com/custom.zip', sourceType: 'zip' },
        {},
        { origin, basePath: '/' },
      ),
    ).toBe(false)
  })
})

describe('shell resource cache policy', () => {
  it('bypasses cache for explicit no-store / reload freshness requests', () => {
    expect(shouldBypassShellResourceCache({ cache: 'no-store' })).toBe(true)
    expect(shouldBypassShellResourceCache({ cache: 'reload' })).toBe(true)
    expect(shouldBypassShellResourceCache({ cache: 'default' })).toBe(false)
    expect(shouldBypassShellResourceCache({ cache: 'force-cache' })).toBe(false)
  })
})
