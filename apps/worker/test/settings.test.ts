import { describe, expect, it } from 'vitest'
import { parseSessionTtlDays, parseUrlProxy, resolveSettings } from '../src/settings.js'
import type { Env } from '../src/types.js'

function envWith(overrides: Partial<Env>): Env {
  return { DB: {} as D1Database, ...overrides }
}

describe('worker runtime settings', () => {
  it('uses env values when no database overrides exist', () => {
    const resolved = resolveSettings(
      envWith({ ALLOW_REGISTRATION: 'false', SESSION_TTL_DAYS: '7' }),
      [],
    )
    expect(resolved.settings).toEqual({
      allowRegistration: false,
      sessionTtlDays: 7,
      urlProxy: '',
    })
    expect(resolved.sources).toEqual({
      allowRegistration: 'env',
      sessionTtlDays: 'env',
      urlProxy: 'default',
    })
    expect(resolved.overrides).toEqual({
      allowRegistration: null,
      sessionTtlDays: null,
      urlProxy: null,
    })
  })

  it('falls back to built-in defaults when env values are missing or invalid', () => {
    const resolved = resolveSettings(
      envWith({ SESSION_TTL_DAYS: 'not-a-number' }),
      [],
    )
    expect(resolved.settings).toEqual({
      allowRegistration: true,
      sessionTtlDays: 30,
      urlProxy: '',
    })
    expect(resolved.sources).toEqual({
      allowRegistration: 'default',
      sessionTtlDays: 'default',
      urlProxy: 'default',
    })
    expect(resolved.envDefaults.sessionTtlDays).toBe(30)
  })

  it('lets database overrides take precedence over env defaults', () => {
    const resolved = resolveSettings(
      envWith({
        ALLOW_REGISTRATION: 'true',
        SESSION_TTL_DAYS: '30',
        URL_PROXY: 'https://proxy.example.com/{url}',
      }),
      [
        { key: 'allow_registration', value: 'false' },
        { key: 'session_ttl_days', value: '14' },
        { key: 'url_proxy', value: 'https://relay.example.com/?url={url}' },
      ],
    )
    expect(resolved.settings).toEqual({
      allowRegistration: false,
      sessionTtlDays: 14,
      urlProxy: 'https://relay.example.com/?url={url}',
    })
    expect(resolved.sources).toEqual({
      allowRegistration: 'database',
      sessionTtlDays: 'database',
      urlProxy: 'database',
    })
    expect(resolved.envDefaults).toEqual({
      allowRegistration: true,
      sessionTtlDays: 30,
      urlProxy: 'https://proxy.example.com/{url}',
    })
    expect(resolved.overrides).toEqual({
      allowRegistration: false,
      sessionTtlDays: 14,
      urlProxy: 'https://relay.example.com/?url={url}',
    })
  })

  it('validates session TTL days boundaries', () => {
    expect(parseSessionTtlDays(1)).toBe(1)
    expect(parseSessionTtlDays('365')).toBe(365)
    expect(parseSessionTtlDays(0)).toBeNull()
    expect(parseSessionTtlDays(366)).toBeNull()
    expect(parseSessionTtlDays(1.9)).toBe(1)
    expect(parseSessionTtlDays('')).toBeNull()
    expect(parseSessionTtlDays(null)).toBeNull()
  })

  it('validates url proxy templates', () => {
    expect(parseUrlProxy('https://proxy.example.com/{url}')).toBe(
      'https://proxy.example.com/{url}',
    )
    expect(parseUrlProxy('  https://proxy.example.com/?url={url}  ')).toBe(
      'https://proxy.example.com/?url={url}',
    )
    expect(parseUrlProxy('https://proxy.example.com/no-placeholder')).toBeNull()
    expect(parseUrlProxy('ftp://proxy.example.com/{url}')).toBeNull()
    expect(parseUrlProxy('javascript:alert({url})')).toBeNull()
    expect(parseUrlProxy('')).toBeNull()
    expect(parseUrlProxy(null)).toBeNull()
    expect(parseUrlProxy('https://proxy.example.com/')).toBeNull()
  })
})
