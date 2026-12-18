import { describe, expect, it } from 'vitest'
import { resolveRoute } from '../router.js'

describe('SPA router resolution', () => {
  it('resolves home, my and admin routes', () => {
    expect(resolveRoute('/', 'intro')).toBe('home')
    expect(resolveRoute('/my/', 'intro')).toBe('my')
    expect(resolveRoute('/my/', 'my')).toBe('my')
    expect(resolveRoute('/admin/', 'intro')).toBe('admin')
  })

  it('maps legacy /shell/ to my and keeps subpath deployments working', () => {
    expect(resolveRoute('/shell/', 'intro')).toBe('my')
    expect(resolveRoute('/proxy/4173/', 'intro')).toBe('home')
    expect(resolveRoute('/proxy/4173/', 'my')).toBe('my')
    expect(resolveRoute('/proxy/4173/my/', 'intro')).toBe('my')
    expect(resolveRoute('/proxy/4173/admin/', 'intro')).toBe('admin')
  })

  it('allows build-time home mode to render the my page at the root', () => {
    expect(resolveRoute('/', 'my')).toBe('my')
    expect(resolveRoute('/index.html', 'my')).toBe('my')
    expect(resolveRoute('/index.html', 'intro')).toBe('home')
  })
})
