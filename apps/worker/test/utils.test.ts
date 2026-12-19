import { describe, expect, it } from 'vitest'
import { hashPassword, resolveRequestOrigin, sha256Hex, verifyPassword } from '../src/utils.js'

describe('worker auth crypto utils', () => {
  it('hashes and verifies passwords with PBKDF2', async () => {
    const hash = await hashPassword('mortix-secret')
    expect(hash.startsWith('pbkdf2$100000$')).toBe(true)
    expect(hash).not.toContain('mortix-secret')
    expect(await verifyPassword('mortix-secret', hash)).toBe(true)
    expect(await verifyPassword('wrong-password', hash)).toBe(false)
    expect(await verifyPassword('mortix-secret', 'invalid-hash')).toBe(false)
  })

  it('produces stable sha256 hex digests', async () => {
    const digest = await sha256Hex('mortix')
    expect(digest).toBe('59d7888892481eb73c58dc6c9f45a750ca778a6075e99d88c20e559cbb7fdf7e')
    expect(await sha256Hex('mortix')).toBe(digest)
  })
})

describe('request origin resolution behind reverse proxies', () => {
  it('prefers X-Forwarded-Host and X-Forwarded-Proto over the internal request URL', () => {
    const request = new Request('https://cf.example.com/api/apps', {
      headers: {
        'X-Forwarded-Host': 'eo.example.com, internal.example.com',
        'X-Forwarded-Proto': 'https, http',
      },
    })
    expect(resolveRequestOrigin(request)).toBe('https://eo.example.com')
  })

  it('supports RFC 7239 Forwarded headers', () => {
    const request = new Request('https://cf.example.com/api/apps', {
      headers: {
        Forwarded: 'for=1.2.3.4;proto=https;host="eo.example.com"',
      },
    })
    expect(resolveRequestOrigin(request)).toBe('https://eo.example.com')
  })

  it('falls back to the request origin for malformed forwarded hosts', () => {
    const request = new Request('https://cf.example.com/api/apps', {
      headers: { 'X-Forwarded-Host': 'evil.example.com/path' },
    })
    expect(resolveRequestOrigin(request)).toBe('https://cf.example.com')
  })
})
