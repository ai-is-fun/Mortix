import { describe, expect, it } from 'vitest'
import {
  isLandingShellPagePath,
  isShellPageCacheable,
  shouldBypassShellResourceCache,
} from '../../sw/cache-policy.js'

describe('shell resource cache policy', () => {
  it('bypasses cache for explicit no-store / reload freshness requests', () => {
    expect(shouldBypassShellResourceCache({ cache: 'no-store' })).toBe(true)
    expect(shouldBypassShellResourceCache({ cache: 'reload' })).toBe(true)
    expect(shouldBypassShellResourceCache({ cache: 'default' })).toBe(false)
    expect(shouldBypassShellResourceCache({ cache: 'force-cache' })).toBe(false)
  })

  it('identifies root landing page paths', () => {
    expect(isLandingShellPagePath('')).toBe(true)
    expect(isLandingShellPagePath('index.html')).toBe(true)
    expect(isLandingShellPagePath('apps/')).toBe(false)
    expect(isLandingShellPagePath('assets/index.js')).toBe(false)
  })

  it('skips caching the root landing page in intro mode only', () => {
    expect(isShellPageCacheable('', 'intro')).toBe(false)
    expect(isShellPageCacheable('index.html', 'intro')).toBe(false)
    expect(isShellPageCacheable('apps/', 'intro')).toBe(true)
    expect(isShellPageCacheable('', 'apps')).toBe(true)
    expect(isShellPageCacheable('index.html', 'apps')).toBe(true)
  })
})
