/// <reference lib="webworker" />
import {
  MORTIX_APP_CACHE_PREFIX,
  MORTIX_META_DB,
  MORTIX_META_DB_VERSION,
  MORTIX_SHELL_CACHE_PREFIX,
  type InstalledAppRecord,
} from '@mortix/sdk'
import {
  buildAppWebManifest,
  buildPwaHelperScript,
  getAppScopePath,
  injectPwaHeadTags,
  normalizeBasePath,
  parseAppRoute,
  renderUninstalledPage,
  resolveAppAssetUrl,
} from './virtual-host.js'

declare const __MORTIX_SHELL_VERSION__: string
declare const __MORTIX_PRECACHE_URLS__: string[]

const sw = self as unknown as ServiceWorkerGlobalScope

const SHELL_VERSION = typeof __MORTIX_SHELL_VERSION__ === 'string' ? __MORTIX_SHELL_VERSION__ : 'dev'
const PRECACHE_RELS = Array.isArray(__MORTIX_PRECACHE_URLS__) ? __MORTIX_PRECACHE_URLS__ : []
const SHELL_CACHE_NAME = `${MORTIX_SHELL_CACHE_PREFIX}${SHELL_VERSION}`

const SCOPE_URL = sw.registration?.scope ?? new URL('./', sw.location.href).toString()
const SCOPE_PATH = normalizeBasePath(new URL(SCOPE_URL).pathname)

function scopeResolve(relPath: string): string {
  const clean = relPath.replace(/^\/+/, '')
  return new URL(clean, SCOPE_URL).toString()
}

function readInstalledApp(appId: string): Promise<InstalledAppRecord | undefined> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(MORTIX_META_DB, MORTIX_META_DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains('apps')) {
          db.createObjectStore('apps', { keyPath: 'id' })
        }
        if (!db.objectStoreNames.contains('registries')) {
          db.createObjectStore('registries', { keyPath: 'url' })
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' })
        }
      }
      req.onsuccess = () => {
        const db = req.result
        if (!db.objectStoreNames.contains('apps')) {
          db.close()
          resolve(undefined)
          return
        }
        const tx = db.transaction('apps', 'readonly')
        const getReq = tx.objectStore('apps').get(appId)
        getReq.onsuccess = () => {
          db.close()
          resolve(getReq.result as InstalledAppRecord | undefined)
        }
        getReq.onerror = () => {
          db.close()
          resolve(undefined)
        }
      }
      req.onerror = () => resolve(undefined)
    } catch {
      resolve(undefined)
    }
  })
}

sw.addEventListener('install', (event: ExtendableEvent) => {
  event.waitUntil(
    (async () => {
      if (PRECACHE_RELS.length > 0) {
        const cache = await caches.open(SHELL_CACHE_NAME)
        await cache.addAll(PRECACHE_RELS.map((rel) => scopeResolve(rel)))
      }
      await sw.skipWaiting()
    })(),
  )
})

sw.addEventListener('activate', (event: ExtendableEvent) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys()
      await Promise.all(
        keys.map((key) => {
          // CRITICAL: Never delete mortix-app-* caches during Shell updates!
          if (key.startsWith(MORTIX_SHELL_CACHE_PREFIX) && key !== SHELL_CACHE_NAME) {
            return caches.delete(key)
          }
          return Promise.resolve(false)
        }),
      )
      await sw.clients.claim()
    })(),
  )
})

sw.addEventListener('message', (event: ExtendableMessageEvent) => {
  const data = event.data as { type?: string } | undefined
  if (!data) return
  if (data.type === 'SKIP_WAITING') {
    void sw.skipWaiting()
  } else if (data.type === 'PING' && event.ports[0]) {
    event.ports[0].postMessage({ type: 'PONG', version: SHELL_VERSION })
  }
})

async function handleAppRequest(request: Request, url: URL): Promise<Response> {
  const parsed = parseAppRoute(url.pathname, SCOPE_PATH)
  if (!parsed) {
    return new Response('Invalid Mortix app path', { status: 400 })
  }

  if (!parsed.hasTrailingSlash) {
    const redirectUrl = new URL(`${getAppScopePath(parsed.appId, SCOPE_PATH)}${url.search}`, url.origin).toString()
    return Response.redirect(redirectUrl, 302)
  }

  const record = await readInstalledApp(parsed.appId)
  if (!record) {
    if (request.mode === 'navigate' || parsed.relPath === '' || parsed.relPath.endsWith('.html')) {
      return new Response(renderUninstalledPage(parsed.appId, SCOPE_PATH), {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      })
    }
    return new Response('App not installed', { status: 404 })
  }

  if (parsed.relPath === 'manifest.webmanifest') {
    return new Response(JSON.stringify(buildAppWebManifest(record, SCOPE_PATH), null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/manifest+json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    })
  }

  if (parsed.relPath === '_mortix_pwa_helper.js') {
    return new Response(buildPwaHelperScript(record, SCOPE_PATH), {
      status: 200,
      headers: {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    })
  }

  const cache = await caches.open(`${MORTIX_APP_CACHE_PREFIX}${parsed.appId}`)
  const targetRel = parsed.relPath === '' ? record.manifest.entry : parsed.relPath
  let cached = await cache.match(resolveAppAssetUrl(parsed.appId, targetRel, SCOPE_PATH))

  let isEntryRequest = targetRel === record.manifest.entry
  if (!cached && request.mode === 'navigate') {
    cached = await cache.match(resolveAppAssetUrl(parsed.appId, record.manifest.entry, SCOPE_PATH))
    isEntryRequest = true
  }

  if (!cached) {
    return new Response(`Offline asset not found: ${targetRel}`, {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }

  const contentType = cached.headers.get('Content-Type') ?? ''
  if (isEntryRequest || contentType.toLowerCase().includes('text/html')) {
    const rawHtml = await cached.text()
    const patchedHtml = injectPwaHeadTags(rawHtml, record, SCOPE_PATH)
    return new Response(patchedHtml, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    })
  }

  return cached
}

async function handleShellRequest(request: Request, url: URL, relPath: string): Promise<Response> {
  if (relPath === 'shell') {
    return Response.redirect(new URL(`${SCOPE_PATH}shell/${url.search}`, url.origin).toString(), 302)
  }

  // Dev mode: network-first with fallback
  if (PRECACHE_RELS.length === 0) {
    try {
      return await fetch(request)
    } catch {
      const cache = await caches.open(SHELL_CACHE_NAME)
      const cached = await cache.match(request)
      if (cached) return cached
      throw new Error('Offline in dev mode')
    }
  }

  const cache = await caches.open(SHELL_CACHE_NAME)

  // Immutable hashed assets & static icons: cache-first
  if (
    relPath.startsWith('assets/') ||
    relPath.startsWith('icons/') ||
    relPath === 'favicon.svg' ||
    relPath === 'shell-manifest.webmanifest'
  ) {
    const cacheUrl = scopeResolve(relPath)
    const cached = await cache.match(cacheUrl)
    if (cached) return cached
    const networkRes = await fetch(request)
    if (networkRes.ok) {
      await cache.put(cacheUrl, networkRes.clone())
    }
    return networkRes
  }

  // Shell pages / navigation: serve directly at both / and /shell/ with instant offline precache fallback
  try {
    const networkRes = await fetch(request)
    if (networkRes.ok) {
      if (relPath === '' || relPath === 'index.html') {
        await cache.put(scopeResolve('index.html'), networkRes.clone())
      } else if (relPath === 'shell/' || relPath === 'shell/index.html') {
        await cache.put(scopeResolve('shell/index.html'), networkRes.clone())
      }
    }
    return networkRes
  } catch {
    const directMatch = await cache.match(scopeResolve(relPath))
    if (directMatch) return directMatch
    if (request.mode === 'navigate' || relPath === '' || relPath.startsWith('shell/')) {
      const fallbackRel = relPath.startsWith('shell/') ? 'shell/index.html' : 'index.html'
      const fallback = await cache.match(scopeResolve(fallbackRel))
      if (fallback) return fallback
    }
    return new Response('Mortix offline resource unavailable', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }
}

sw.addEventListener('fetch', (event: FetchEvent) => {
  const { request } = event
  if (request.method !== 'GET') return

  const url = new URL(request.url)
  if (url.origin !== sw.location.origin) return
  if (!url.pathname.startsWith(SCOPE_PATH)) return

  const relPath = url.pathname.slice(SCOPE_PATH.length)

  if (relPath === 'sw.js' || relPath.startsWith('demo-store/')) return

  if (relPath === 'p' || relPath === 'p/') {
    event.respondWith(Response.redirect(new URL(`${SCOPE_PATH}shell/`, url.origin).toString(), 302))
    return
  }

  if (relPath.startsWith('p/')) {
    event.respondWith(handleAppRequest(request, url))
    return
  }

  event.respondWith(handleShellRequest(request, url, relPath))
})
