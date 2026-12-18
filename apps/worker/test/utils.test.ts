import { describe, expect, it } from 'vitest'
import { hashPassword, sha256Hex, verifyPassword } from '../src/utils.js'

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
