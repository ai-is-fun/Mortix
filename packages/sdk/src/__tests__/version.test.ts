import { describe, expect, it } from 'vitest'
import { compareSemver, isHostVersionCompatible, isValidSemver, parseSemver } from '../version.js'

describe('semver helpers', () => {
  it('parses and validates semantic versions', () => {
    expect(parseSemver('0.3.2')).toEqual({
      major: 0,
      minor: 3,
      patch: 2,
      prerelease: [],
    })
    expect(parseSemver('v1.2.3-beta.1+build')).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: ['beta', '1'],
    })
    expect(isValidSemver('1.0')).toBe(false)
    expect(isValidSemver('not-a-version')).toBe(false)
  })

  it('compares semantic versions correctly', () => {
    expect(compareSemver('0.3.2', '0.3.1')).toBe(1)
    expect(compareSemver('0.3.1', '0.3.2')).toBe(-1)
    expect(compareSemver('1.0.0', '1.0.0')).toBe(0)
    expect(compareSemver('1.0.0-alpha', '1.0.0')).toBe(-1)
    expect(compareSemver('1.0.0-alpha.2', '1.0.0-alpha.10')).toBe(-1)
  })

  it('checks minimum host version compatibility', () => {
    expect(isHostVersionCompatible('0.3.2', undefined)).toBe(true)
    expect(isHostVersionCompatible('0.3.2', '0.3.2')).toBe(true)
    expect(isHostVersionCompatible('0.3.2', '0.3.1')).toBe(true)
    expect(isHostVersionCompatible('0.3.2', '0.4.0')).toBe(false)
    expect(isHostVersionCompatible('0.3.2-abc123', '0.3.2')).toBe(true)
    expect(isHostVersionCompatible('dev', '0.3.2')).toBe(false)
    expect(isHostVersionCompatible('0.3.2', 'invalid')).toBe(false)
  })
})
