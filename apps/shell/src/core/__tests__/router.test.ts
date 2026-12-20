import { describe, expect, it } from 'vitest'
import { resolveRoute } from '../router.js'

describe('SPA router resolution', () => {
  it('resolves home and apps routes', () => {
    expect(resolveRoute('/', 'intro')).toBe('home')
    expect(resolveRoute('/apps/', 'intro')).toBe('apps')
    expect(resolveRoute('/apps/', 'apps')).toBe('apps')
  })

  it('removes legacy my and admin page routes', () => {
    expect(resolveRoute('/my/', 'intro')).toBe('home')
    expect(resolveRoute('/my/', 'apps')).toBe('home')
    expect(resolveRoute('/admin/', 'intro')).toBe('home')
    expect(resolveRoute('/admin/', 'apps')).toBe('home')
  })

  it('keeps subpath deployments working', () => {
    expect(resolveRoute('/proxy/4173/', 'intro')).toBe('home')
    expect(resolveRoute('/proxy/4173/', 'apps')).toBe('apps')
    expect(resolveRoute('/proxy/4173/apps/', 'intro')).toBe('apps')
  })

  it('allows build-time home mode to render the apps page at the root', () => {
    expect(resolveRoute('/', 'apps')).toBe('apps')
    expect(resolveRoute('/index.html', 'apps')).toBe('apps')
    expect(resolveRoute('/index.html', 'intro')).toBe('home')
  })
})
