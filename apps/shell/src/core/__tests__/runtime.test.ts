import { afterEach, describe, expect, it, vi } from 'vitest'
import { deleteAppCacheBestEffort, installOrUpdateApp } from '../installer.js'
import { detectRuntimeCapabilities, formatCacheStorageError } from '../runtime.js'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('runtime capability detection', () => {
  it('reports ok when secure context, Cache Storage, and Service Worker are available', () => {
    const cap = detectRuntimeCapabilities({
      isSecureContext: true,
      hasCacheStorage: true,
      hasServiceWorker: true,
      protocol: 'https:',
      hostname: 'mortix.example.com',
      origin: 'https://mortix.example.com',
    })

    expect(cap.ok).toBe(true)
    expect(cap.issueCode).toBeNull()
    expect(cap.httpsUpgradeUrl).toBeNull()
  })

  it('detects plain HTTP on standard port and offers HTTPS upgrade URL', () => {
    const cap = detectRuntimeCapabilities({
      isSecureContext: false,
      hasCacheStorage: false,
      hasServiceWorker: false,
      protocol: 'http:',
      hostname: 'example.com',
      port: '',
      origin: 'http://example.com',
      pathname: '/shell/',
      search: '?tab=store',
      hash: '',
    })

    expect(cap.ok).toBe(false)
    expect(cap.issueCode).toBe('insecure-context')
    expect(cap.httpsUpgradeUrl).toBe('https://example.com/shell/?tab=store')
    expect(cap.message).toContain('HTTPS')
  })

  it('detects plain HTTP on custom port without generating broken HTTPS upgrade URL', () => {
    const cap = detectRuntimeCapabilities({
      isSecureContext: false,
      hasCacheStorage: false,
      hasServiceWorker: false,
      protocol: 'http:',
      hostname: '192.168.1.10',
      port: '4173',
      origin: 'http://192.168.1.10:4173',
      pathname: '/shell/',
      search: '',
      hash: '',
    })

    expect(cap.ok).toBe(false)
    expect(cap.issueCode).toBe('insecure-context')
    expect(cap.httpsUpgradeUrl).toBeNull()
  })

  it('detects insecure context even on https:// origin (e.g. embedded inside HTTP iframe)', () => {
    const cap = detectRuntimeCapabilities({
      isSecureContext: false,
      hasCacheStorage: false,
      hasServiceWorker: false,
      protocol: 'https:',
      hostname: 'example.com',
      port: '',
      origin: 'https://example.com',
      pathname: '/shell/',
    })

    expect(cap.ok).toBe(false)
    expect(cap.issueCode).toBe('insecure-context')
    expect(cap.httpsUpgradeUrl).toBeNull()
  })

  it('detects missing Cache Storage in an otherwise secure context', () => {
    const cap = detectRuntimeCapabilities({
      isSecureContext: true,
      hasCacheStorage: false,
      hasServiceWorker: true,
    })

    expect(cap.ok).toBe(false)
    expect(cap.issueCode).toBe('cache-storage-missing')
    expect(cap.message).toContain('Cache Storage')
  })

  it('detects missing Service Worker in an otherwise secure context', () => {
    const cap = detectRuntimeCapabilities({
      isSecureContext: true,
      hasCacheStorage: true,
      hasServiceWorker: false,
    })

    expect(cap.ok).toBe(false)
    expect(cap.issueCode).toBe('service-worker-missing')
    expect(cap.message).toContain('Service Worker')
  })

  it('reports Service Worker registration failures clearly', () => {
    const cap = detectRuntimeCapabilities({
      isSecureContext: true,
      hasCacheStorage: true,
      hasServiceWorker: true,
      swError: 'Failed to register',
    })

    expect(cap.ok).toBe(false)
    expect(cap.issueCode).toBe('service-worker-failed')
    expect(cap.message).toContain('Failed to register')
  })
})

describe('formatCacheStorageError', () => {
  it('translates SecurityError into actionable Chinese guidance', () => {
    const err = new Error('The operation is insecure.')
    err.name = 'SecurityError'
    const formatted = formatCacheStorageError(err)
    expect(formatted.message).toContain('安全策略拒绝')
    expect(formatted.message).toContain('HTTPS')
  })

  it('translates QuotaExceededError into storage quota message', () => {
    const err = new Error('Quota exceeded')
    err.name = 'QuotaExceededError'
    const formatted = formatCacheStorageError(err)
    expect(formatted.message).toContain('配额不足')
  })

  it('wraps generic errors cleanly', () => {
    const formatted = formatCacheStorageError(new Error('Disk I/O failure'))
    expect(formatted.message).toContain('Disk I/O failure')
  })
})

describe('installOrUpdateApp runtime guard', () => {
  it('fails fast with clear HTTPS error instead of throwing "caches is not defined"', async () => {
    vi.stubGlobal('window', {
      isSecureContext: false,
      location: {
        protocol: 'http:',
        hostname: 'example.com',
        port: '',
        origin: 'http://example.com',
        pathname: '/shell/',
        search: '',
        hash: '',
      },
    })
    vi.stubGlobal('caches', undefined)

    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    let caught: unknown
    try {
      await installOrUpdateApp('http://example.com/store/apps/quick-notes/mortix-manifest.json')
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(Error)
    const message = (caught as Error).message
    expect(message).not.toContain('caches is not defined')
    expect(message).toContain('HTTPS')
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('deleteAppCacheBestEffort', () => {
  it('resolves within timeout even if CacheStorage.delete hangs', async () => {
    vi.stubGlobal('caches', {
      open: vi.fn(),
      delete: vi.fn(() => new Promise<boolean>(() => {})),
    })

    const start = Date.now()
    await expect(deleteAppCacheBestEffort('quick-notes', 20)).resolves.toBeUndefined()
    expect(Date.now() - start).toBeLessThan(1000)
  })

  it('resolves cleanly if CacheStorage.delete rejects', async () => {
    vi.stubGlobal('caches', {
      open: vi.fn(),
      delete: vi.fn(() => Promise.reject(new Error('Storage locked'))),
    })

    await expect(deleteAppCacheBestEffort('quick-notes', 100)).resolves.toBeUndefined()
  })
})
