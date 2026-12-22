import { describe, expect, it } from 'vitest'
import { assertAppHostCompatible, checkAppHostCompatibility } from '../app-compat.js'

describe('app host compatibility gate', () => {
  it('accepts apps without minHostVersion or with a satisfied requirement', () => {
    expect(checkAppHostCompatibility({}, '0.3.2')).toMatchObject({
      ok: true,
      hostVersion: '0.3.2',
      minHostVersion: null,
      message: null,
    })
    expect(checkAppHostCompatibility({ minHostVersion: '0.3.1' }, '0.3.2').ok).toBe(true)
    expect(checkAppHostCompatibility({ minHostVersion: '0.3.2' }, '0.3.2').ok).toBe(true)
  })

  it('rejects apps that require a newer host and explains the requirement', () => {
    const result = checkAppHostCompatibility({ minHostVersion: '0.4.0' }, '0.3.2')
    expect(result.ok).toBe(false)
    expect(result.minHostVersion).toBe('0.4.0')
    expect(result.message).toContain('v0.4.0')
    expect(result.message).toContain('v0.3.2')
    expect(() => assertAppHostCompatible({ minHostVersion: '0.4.0' }, '0.3.2')).toThrow(
      /v0\.4\.0/,
    )
  })

  it('allows asserting compatible apps without throwing', () => {
    expect(() =>
      assertAppHostCompatible({ minHostVersion: '0.3.2' }, '0.3.2'),
    ).not.toThrow()
  })
})
