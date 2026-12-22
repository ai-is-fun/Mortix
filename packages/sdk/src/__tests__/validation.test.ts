import { describe, expect, it } from 'vitest'
import {
  escapeHtml,
  guessMimeType,
  isSafeRelativePath,
  isValidAppId,
  isZipUrl,
  normalizeManifestUrl,
  resolveRelativeUrl,
  validateAppManifest,
  validateRegistryIndex,
} from '../validation.js'

describe('validation utilities', () => {
  it('validates app IDs strictly', () => {
    expect(isValidAppId('quick-notes')).toBe(true)
    expect(isValidAppId('focus123')).toBe(true)
    expect(isValidAppId('a')).toBe(false)
    expect(isValidAppId('-bad')).toBe(false)
    expect(isValidAppId('BadUpper')).toBe(false)
    expect(isValidAppId('bad/slash')).toBe(false)
    expect(isValidAppId('a'.repeat(50))).toBe(false)
  })

  it('rejects unsafe relative paths', () => {
    expect(isSafeRelativePath('index.html')).toBe(true)
    expect(isSafeRelativePath('assets/main-123.js')).toBe(true)
    expect(isSafeRelativePath('')).toBe(false)
    expect(isSafeRelativePath('/abs/path.js')).toBe(false)
    expect(isSafeRelativePath('../escape.js')).toBe(false)
    expect(isSafeRelativePath('a/../b.js')).toBe(false)
    expect(isSafeRelativePath('a\\b.js')).toBe(false)
    expect(isSafeRelativePath('https://evil.com/a.js')).toBe(false)
    expect(isSafeRelativePath('index.html?x=1')).toBe(false)
    expect(isSafeRelativePath('index.html#hash')).toBe(false)
  })

  it('detects and normalizes manifest and zip URLs', () => {
    expect(isZipUrl('https://example.com/apps/notes.zip')).toBe(true)
    expect(isZipUrl('https://example.com/apps/NOTES.ZIP?v=1#hash')).toBe(true)
    expect(isZipUrl('https://example.com/apps/notes/')).toBe(false)
    expect(isZipUrl('ftp://example.com/apps/notes.zip')).toBe(false)
    expect(isZipUrl('not-a-url')).toBe(false)

    expect(normalizeManifestUrl('https://example.com/apps/notes')).toBe(
      'https://example.com/apps/notes/mortix-manifest.json',
    )
    expect(normalizeManifestUrl('https://example.com/apps/notes/')).toBe(
      'https://example.com/apps/notes/mortix-manifest.json',
    )
    expect(normalizeManifestUrl('http://localhost:4174/apps/notes/custom.json#abc')).toBe(
      'http://localhost:4174/apps/notes/custom.json',
    )
    expect(normalizeManifestUrl('https://example.com/apps/notes.zip')).toBe(
      'https://example.com/apps/notes.zip',
    )
    expect(normalizeManifestUrl('https://example.com/apps/NOTES.ZIP?v=1#abc')).toBe(
      'https://example.com/apps/NOTES.ZIP?v=1',
    )
    expect(() => normalizeManifestUrl('ftp://example.com/app')).toThrow()
    expect(() => normalizeManifestUrl('not-a-url')).toThrow()
  })

  it('resolves safe relative URLs against manifest URL', () => {
    expect(
      resolveRelativeUrl('https://cdn.example.com/notes/mortix-manifest.json', 'assets/app.js'),
    ).toBe('https://cdn.example.com/notes/assets/app.js')
    expect(() =>
      resolveRelativeUrl('https://cdn.example.com/notes/mortix-manifest.json', '../secret.js'),
    ).toThrow()
  })

  it('validates host compatibility and force update manifest fields', () => {
    const manifest = validateAppManifest({
      schemaVersion: 1,
      id: 'quick-notes',
      name: '轻笔记',
      version: '2.0.0',
      description: 'Offline notes',
      icons: [{ src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
      files: ['index.html'],
      minHostVersion: '0.3.2',
      forceUpdate: true,
    })
    expect(manifest.minHostVersion).toBe('0.3.2')
    expect(manifest.forceUpdate).toBe(true)

    expect(() =>
      validateAppManifest({
        schemaVersion: 1,
        id: 'quick-notes',
        name: '轻笔记',
        version: '2.0.0',
        description: 'Offline notes',
        icons: [{ src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
        files: ['index.html'],
        minHostVersion: '0.3',
      }),
    ).toThrow(/minHostVersion/)
    expect(() =>
      validateAppManifest({
        schemaVersion: 1,
        id: 'quick-notes',
        name: '轻笔记',
        version: '2.0.0',
        description: 'Offline notes',
        icons: [{ src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
        files: ['index.html'],
        forceUpdate: 'yes',
      }),
    ).toThrow(/forceUpdate/)
  })

  it('validates app manifest and ensures entry/icons are included', () => {
    const manifest = validateAppManifest({
      schemaVersion: 1,
      id: 'quick-notes',
      name: '轻笔记',
      version: '1.0.0',
      description: 'Offline notes',
      icons: [{ src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
      files: ['index.html', 'assets/app.js'],
      permissions: ['storage', 'notify'],
    })

    expect(manifest.entry).toBe('index.html')
    expect(manifest.files).toContain('icons/icon-192.png')
    expect(manifest.permissions).toEqual(['storage', 'notify'])

    expect(() =>
      validateAppManifest({
        schemaVersion: 2,
        id: 'quick-notes',
        name: 'Bad',
        version: '1.0.0',
        description: 'bad',
        icons: [{ src: 'icon.png', sizes: '192x192' }],
        files: ['index.html'],
      }),
    ).toThrow()

    expect(() =>
      validateAppManifest({
        schemaVersion: 1,
        id: 'quick-notes',
        name: 'Missing Entry',
        version: '1.0.0',
        description: 'bad',
        entry: 'main.html',
        icons: [{ src: 'icon.png', sizes: '192x192' }],
        files: ['index.html'],
      }),
    ).toThrow()
  })

  it('normalizes manifest tags and rejects invalid tag declarations', () => {
    const manifest = validateAppManifest({
      schemaVersion: 1,
      id: 'quick-notes',
      name: '轻笔记',
      version: '1.0.0',
      description: 'Offline notes',
      tags: [' 效率 ', '笔记', '效率', ''],
      visibility: 'protected',
      icons: [{ src: 'icons/icon-192.png', sizes: '192x192' }],
      files: ['index.html'],
    })
    expect(manifest.tags).toEqual(['效率', '笔记'])
    expect(manifest.visibility).toBe('protected')

    expect(() =>
      validateAppManifest({
        schemaVersion: 1,
        id: 'quick-notes',
        name: '轻笔记',
        version: '1.0.0',
        description: 'Offline notes',
        tags: '效率',
        icons: [{ src: 'icons/icon-192.png', sizes: '192x192' }],
        files: ['index.html'],
      }),
    ).toThrow(/tags/)

    expect(() =>
      validateAppManifest({
        schemaVersion: 1,
        id: 'quick-notes',
        name: '轻笔记',
        version: '1.0.0',
        description: 'Offline notes',
        visibility: 'secret',
        icons: [{ src: 'icons/icon-192.png', sizes: '192x192' }],
        files: ['index.html'],
      }),
    ).toThrow(/visibility/)
  })

  it('validates registry index and resolves relative manifestUrl and packageUrl', () => {
    const registry = validateRegistryIndex(
      {
        schemaVersion: 1,
        name: 'Demo Store',
        updatedAt: '2026-12-16T00:00:00Z',
        apps: [
          {
            id: 'quick-notes',
            name: '轻笔记',
            version: '0.1.0',
            description: 'Notes',
            manifestUrl: './apps/quick-notes/mortix-manifest.json',
            packageUrl: './apps/quick-notes.zip#ignore',
            packageSize: 1234,
            iconUrl: './apps/quick-notes/icons/icon-192.png',
            tags: ['效率', '笔记'],
          },
          {
            id: 'zip-only',
            name: '仅 ZIP 应用',
            version: '0.2.0',
            description: 'Distributed as zip only',
            packageUrl: './apps/zip-only.zip',
          },
          {
            id: 'zip-manifest-url',
            name: 'ZIP Manifest URL',
            version: '0.3.0',
            description: 'Uses manifestUrl pointing to zip',
            manifestUrl: './apps/zip-manifest.zip',
          },
        ],
      },
      'http://localhost:4174/registry.json',
    )

    expect(registry.apps[0]?.manifestUrl).toBe(
      'http://localhost:4174/apps/quick-notes/mortix-manifest.json',
    )
    expect(registry.apps[0]?.packageUrl).toBe('http://localhost:4174/apps/quick-notes.zip')
    expect(registry.apps[0]?.packageSize).toBe(1234)
    expect(registry.apps[0]?.iconUrl).toBe(
      'http://localhost:4174/apps/quick-notes/icons/icon-192.png',
    )
    expect(registry.apps[1]?.manifestUrl).toBe('http://localhost:4174/apps/zip-only.zip')
    expect(registry.apps[1]?.packageUrl).toBe('http://localhost:4174/apps/zip-only.zip')
    expect(registry.apps[2]?.manifestUrl).toBe('http://localhost:4174/apps/zip-manifest.zip')
  })

  it('guesses MIME types properly and escapes HTML safely', () => {
    expect(guessMimeType('assets/main.js', 'application/octet-stream')).toBe(
      'application/javascript; charset=utf-8',
    )
    expect(guessMimeType('manifest.webmanifest')).toBe('application/manifest+json; charset=utf-8')
    expect(guessMimeType('package.zip')).toBe('application/zip')
    expect(guessMimeType('icon.svg')).toBe('image/svg+xml')
    expect(escapeHtml('<script>"alert(\'1\')&"</script>')).toBe(
      '&lt;script&gt;&quot;alert(&#39;1&#39;)&amp;&quot;&lt;/script&gt;',
    )
  })
})
