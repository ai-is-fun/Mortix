import { describe, expect, it } from 'vitest'
import { computeAccess } from '../src/apps.js'

describe('app visibility access rules', () => {
  it('lets anonymous users see protected apps but not install them', () => {
    const access = computeAccess({ id: 'demo', visibility: 'protected' }, null, new Set())
    expect(access.canSee).toBe(true)
    expect(access.canInstall).toBe(false)
    expect(access.grantRequired).toBe(true)
    expect(access.reason).toContain('登录')
  })

  it('hides private apps from anonymous and ungranted users', () => {
    const anonymous = computeAccess({ id: 'demo', visibility: 'private' }, null, new Set())
    expect(anonymous.canSee).toBe(false)
    expect(anonymous.canInstall).toBe(false)

    const user = {
      id: 'usr_1',
      username: 'alice',
      displayName: null,
      role: 'user' as const,
      status: 'active' as const,
      createdAt: 0,
      lastLoginAt: null,
    }
    const ungranted = computeAccess({ id: 'demo', visibility: 'private' }, user, new Set())
    expect(ungranted.canSee).toBe(false)

    const granted = computeAccess({ id: 'demo', visibility: 'private' }, user, new Set(['demo']))
    expect(granted.canSee).toBe(true)
    expect(granted.canInstall).toBe(true)
  })

  it('lets installer role view and install every app without grants', () => {
    const installer = {
      id: 'usr_installer',
      username: 'installer',
      displayName: null,
      role: 'installer' as const,
      status: 'active' as const,
      createdAt: 0,
      lastLoginAt: null,
    }
    for (const visibility of ['public', 'protected', 'private'] as const) {
      const access = computeAccess({ id: 'demo', visibility }, installer, new Set())
      expect(access.canSee).toBe(true)
      expect(access.canInstall).toBe(true)
      expect(access.grantRequired).toBe(false)
    }
  })

  it('lets granted logged-in users install protected apps', () => {
    const user = {
      id: 'usr_1',
      username: 'alice',
      displayName: null,
      role: 'user' as const,
      status: 'active' as const,
      createdAt: 0,
      lastLoginAt: null,
    }
    const ungranted = computeAccess({ id: 'demo', visibility: 'protected' }, user, new Set())
    expect(ungranted.canSee).toBe(true)
    expect(ungranted.canInstall).toBe(false)

    const granted = computeAccess({ id: 'demo', visibility: 'protected' }, user, new Set(['demo']))
    expect(granted.canSee).toBe(true)
    expect(granted.canInstall).toBe(true)
    expect(granted.reason).toBeUndefined()
  })
})
