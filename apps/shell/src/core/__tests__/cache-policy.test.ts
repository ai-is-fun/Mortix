import { describe, expect, it } from 'vitest'
import { shouldBypassShellResourceCache } from '../../sw/cache-policy.js'

describe('shell resource cache policy', () => {
  it('bypasses cache for explicit no-store / reload freshness requests', () => {
    expect(shouldBypassShellResourceCache({ cache: 'no-store' })).toBe(true)
    expect(shouldBypassShellResourceCache({ cache: 'reload' })).toBe(true)
    expect(shouldBypassShellResourceCache({ cache: 'default' })).toBe(false)
    expect(shouldBypassShellResourceCache({ cache: 'force-cache' })).toBe(false)
  })
})
