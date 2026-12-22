/// <reference lib="webworker" />
import {
  MORTIX_APP_CACHE_PREFIX,
  MORTIX_SHELL_CACHE_PREFIX,
} from '@mortix/sdk'
import { getIframeAppUrl, isIframeApp } from '../core/app-mode.js'
import { checkAppHostCompatibility } from '../core/app-compat.js'
import { autoUpdateAppIfEnabled } from './app-updater.js'
import { resolveInstalledApp, toCleanResponse } from './app-resolver.js'
import {
  isLandingShellPagePath,
  isShellPageCacheable,
  shouldBypassShellResourceCache,
  type ShellHomeMode,
} from './cache-policy.js'
import {
  buildAppWebManifest,
  buildPwaHelperScript,
  getAppScopePath,
  injectHostHeadTags,
  MORTIX_RUNTIME_FILE,
  normalizeBasePath,
  parseAppRoute,
  renderCacheMissingPage,
  renderHostIncompatiblePage,
  renderUninstalledPage,
  resolveAppAssetUrl,
} from './virtual-host.js'

declare const __MORTIX_SHELL_VERSION__: string
declare const __MORTIX_APP_VERSION__: string
declare const __MORTIX_BUILD_ID__: string
declare const __MORTIX_PRECACHE_URLS__: string[]
declare const __MORTIX_RUNTIME_JS__: string
declare const __MORTIX_HOME_MODE__: string

const sw = self as unknown as ServiceWorkerGlobalScope

const SHELL_VERSION = typeof __MORTIX_SHELL_VERSION__ === 'string' ? __MORTIX_SHELL_VERSION__ : 'dev'
const APP_VERSION = typeof __MORTIX_APP_VERSION__ === 'string' ? __MORTIX_APP_VERSION__ : '0.0.0'
const BUILD_ID = typeof __MORTIX_BUILD_ID__ === 'string' ? __MORTIX_BUILD_ID__ : 'dev'
const HOME_MODE: ShellHomeMode = __MORTIX_HOME_MODE__ === 'apps' ? 'apps' : 'intro'
const PRECACHE_RELS = Array.isArray(__MORTIX_PRECACHE_URLS__) ? __MORTIX_PRECACHE_URLS__ : []
const RUNTIME_JS = typeof __MORTIX_RUNTIME_JS__ === 'string' ? __MORTIX_RUNTIME_JS__ : ''
const SHELL_CACHE_NAME = `${MORTIX_SHELL_CACHE_PREFIX}${SHELL_VERSION}`

const SCOPE_URL = sw.registration?.scope ?? new URL('./', sw.location.href).toString()
const SCOPE_PATH = normalizeBasePath(new URL(SCOPE_URL).pathname)

function scopeResolve(relPath: string): string {
  const clean = relPath.replace(/^\/+/, '')
  return new URL(clean, SCOPE_URL).toString()
}

async function precacheShellAssets(cache: Cache): Promise<void> {
  await Promise.all(
    PRECACHE_RELS.map(async (rel) => {
      const targetUrl = scopeResolve(rel)
      const res = await fetch(new Request(targetUrl, { cache: 'reload' }))
      if (!res.ok) {
        throw new Error(`Failed to precache "${rel}" (HTTP ${res.status})`)
      }
      const clean = await toCleanResponse(res)
      if (rel === '') {
        await Promise.all([
          cache.put(targetUrl, clean.clone()),
          cache.put(scopeResolve('index.html'), clean),
        ])
      } else if (rel.endsWith('/')) {
        await Promise.all([
          cache.put(targetUrl, clean.clone()),
          cache.put(scopeResolve(`${rel}index.html`), clean),
        ])
      } else {
        await cache.put(targetUrl, clean)
      }
    }),
  )
}

sw.addEventListener('install', (event: ExtendableEvent) => {
  event.waitUntil(
    (async () => {
      if (PRECACHE_RELS.length > 0) {
        const cache = await caches.open(SHELL_CACHE_NAME)
        await precacheShellAssets(cache)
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
  const data = event.data as { type?: string; appId?: unknown } | undefined
  if (!data) return
  if (data.type === 'SKIP_WAITING') {
    void sw.skipWaiting()
  } else if (data.type === 'PING' && event.ports[0]) {
    event.ports[0].postMessage({
      type: 'PONG',
      version: SHELL_VERSION,
      appVersion: APP_VERSION,
      buildId: BUILD_ID,
    })
  } else if (data.type === 'CHECK_APP_UPDATE' && typeof data.appId === 'string' && data.appId) {
    const port = event.ports[0]
    const appId = data.appId
    const task = autoUpdateAppIfEnabled(appId, {
      origin: sw.location.origin,
      basePath: SCOPE_PATH,
    })
    if (port) {
      void task.then((outcome) => {
        port.postMessage({
          type: 'MORTIX_APP_UPDATE_RESULT',
          appId,
          updated: outcome.updated,
          version: outcome.version,
        })
      })
    }
    event.waitUntil(task.then(() => undefined))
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

  try {
    const resolved = await resolveInstalledApp(parsed.appId, SCOPE_PATH)
    if (resolved.status === 'missing') {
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

    const record = resolved.record

    if (isIframeApp(record)) {
      const externalUrl = getIframeAppUrl(record)
      if (externalUrl) {
        return Response.redirect(externalUrl, 302)
      }
      return new Response('Invalid online app URL', { status: 400 })
    }

    const hostCompatibility = checkAppHostCompatibility(record.manifest, APP_VERSION)
    if (!hostCompatibility.ok) {
      const isHtmlNavigation =
        request.mode === 'navigate' ||
        parsed.relPath === '' ||
        parsed.relPath.endsWith('.html')
      if (isHtmlNavigation && hostCompatibility.minHostVersion) {
        return new Response(
          renderHostIncompatiblePage(
            record,
            {
              hostVersion: hostCompatibility.hostVersion,
              minHostVersion: hostCompatibility.minHostVersion,
              message: hostCompatibility.message,
            },
            SCOPE_PATH,
          ),
          {
            status: 200,
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-store',
            },
          },
        )
      }
      return new Response(
        hostCompatibility.message || '当前 Mortix 宿主版本过低，请先升级宿主',
        {
          status: 503,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        },
      )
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
      return new Response(
        buildPwaHelperScript(record, SCOPE_PATH, {
          buildId: BUILD_ID,
          version: APP_VERSION,
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/javascript; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        },
      )
    }

    if (parsed.relPath === MORTIX_RUNTIME_FILE) {
      return new Response(RUNTIME_JS, {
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
      if (request.mode === 'navigate' || parsed.relPath === '') {
        return new Response(renderCacheMissingPage(record, SCOPE_PATH), {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        })
      }
      return new Response(`Offline asset not found: ${targetRel}`, {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      })
    }

    const contentType = cached.headers.get('Content-Type') ?? ''
    if (isEntryRequest || contentType.toLowerCase().includes('text/html')) {
      const rawHtml = await cached.text()
      const patchedHtml = injectHostHeadTags(rawHtml, record, SCOPE_PATH)
      return new Response(patchedHtml, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      })
    }

    return cached
  } catch {
    return new Response('Mortix offline app container unavailable', {
      status: 503,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    })
  }
}

function fallbackShellEntry(relPath: string): string {
  if (relPath === 'apps' || relPath.startsWith('apps/')) return 'apps/'
  return ''
}

function normalizeShellCacheRel(relPath: string): string {
  if (relPath === 'apps') return 'apps/'
  return relPath
}

function isShellPagePath(relPath: string): boolean {
  return (
    relPath === '' ||
    relPath === 'index.html' ||
    relPath === 'apps' ||
    relPath === 'apps/' ||
    relPath === 'apps/index.html'
  )
}

async function cacheShellPage(cache: Cache, relPath: string, response: Response): Promise<void> {
  const clean = await toCleanResponse(response)
  if (relPath === '' || relPath === 'index.html') {
    await Promise.all([
      cache.put(scopeResolve(''), clean.clone()),
      cache.put(scopeResolve('index.html'), clean),
    ])
    return
  }
  if (relPath.endsWith('/')) {
    await Promise.all([
      cache.put(scopeResolve(relPath), clean.clone()),
      cache.put(scopeResolve(`${relPath}index.html`), clean),
    ])
    return
  }
  if (relPath === 'apps/index.html') {
    const dir = relPath.slice(0, -'index.html'.length)
    await Promise.all([
      cache.put(scopeResolve(dir), clean.clone()),
      cache.put(scopeResolve(relPath), clean),
    ])
    return
  }
  await cache.put(scopeResolve(relPath), clean)
}

async function revalidateShellPage(
  cache: Cache,
  relPath: string,
  request: Request,
): Promise<void> {
  try {
    const networkRes = await fetch(request)
    if (networkRes.ok) {
      await cacheShellPage(cache, normalizeShellCacheRel(relPath), networkRes.clone())
    }
  } catch {
    // 离线或请求失败时保留已有离线缓存
  }
}

async function revalidateShellResource(
  cache: Cache,
  relPath: string,
  request: Request,
): Promise<void> {
  try {
    const networkRes = await fetch(request)
    if (networkRes.ok) {
      const clean = await toCleanResponse(networkRes.clone())
      await cache.put(scopeResolve(relPath), clean)
    }
  } catch {
    // 离线或请求失败时保留已有缓存
  }
}

async function handleShellRequest(
  request: Request,
  relPath: string,
  onBackgroundTask?: (task: Promise<void>) => void,
): Promise<Response> {
  // Landing 介绍页（/）不进入 PWA 缓存，仅网络直取；离线时返回 503
  if (HOME_MODE === 'intro' && isLandingShellPagePath(relPath)) {
    try {
      return await fetch(request)
    } catch {
      return new Response('Mortix offline resource unavailable', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      })
    }
  }

  // Dev mode: network-first with fallback
  if (PRECACHE_RELS.length === 0) {
    try {
      return await fetch(request)
    } catch {
      const cache = await caches.open(SHELL_CACHE_NAME)
      const cached = await cache.match(request)
      if (cached) return toCleanResponse(cached)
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
      await cache.put(cacheUrl, await toCleanResponse(networkRes.clone()))
    }
    return networkRes
  }

  // 内置示例应用商店静态资源（/store/*）：缓存优先 + 后台更新
  // 版本更新检查会携带 cache: 'no-store'，必须绕过离线缓存直接取网络最新包
  if (relPath.startsWith('store/')) {
    const cacheUrl = scopeResolve(relPath)
    if (shouldBypassShellResourceCache(request)) {
      const networkRes = await fetch(request)
      if (networkRes.ok) {
        const clean = await toCleanResponse(networkRes.clone())
        await cache.put(cacheUrl, clean)
      }
      return networkRes
    }
    const cached = await cache.match(cacheUrl)
    if (cached) {
      onBackgroundTask?.(revalidateShellResource(cache, relPath, request))
      return toCleanResponse(cached)
    }
    const networkRes = await fetch(request)
    if (networkRes.ok) {
      const clean = await toCleanResponse(networkRes.clone())
      await cache.put(cacheUrl, clean)
    }
    return networkRes
  }

  const normalizedRel = normalizeShellCacheRel(relPath)

  // SPA routes (/、/apps/)：缓存优先立即返回，并在后台静默刷新
  const cached = await cache.match(scopeResolve(normalizedRel))
  if (cached) {
    onBackgroundTask?.(revalidateShellPage(cache, relPath, request))
    return toCleanResponse(cached)
  }

  try {
    const networkRes = await fetch(request)
    if (networkRes.ok && isShellPagePath(relPath) && isShellPageCacheable(relPath, HOME_MODE)) {
      await cacheShellPage(cache, normalizedRel, networkRes.clone())
    }
    return networkRes
  } catch {
    if (
      request.mode === 'navigate' ||
      relPath === '' ||
      relPath === 'apps/'
    ) {
      const fallbackRel = fallbackShellEntry(relPath)
      const fallback =
        (await cache.match(scopeResolve(fallbackRel))) ||
        (await cache.match(scopeResolve(`${fallbackRel}index.html`))) ||
        (await cache.match(scopeResolve('index.html')))
      if (fallback) return toCleanResponse(fallback)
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

  if (relPath === 'sw.js' || relPath.startsWith('api/')) {
    return
  }

  if (relPath === 'p' || relPath === 'p/') {
    event.respondWith(Response.redirect(new URL(`${SCOPE_PATH}apps/`, url.origin).toString(), 302))
    return
  }

  if (relPath.startsWith('p/')) {
    event.respondWith(handleAppRequest(request, url))
    return
  }

  const backgroundTasks: Promise<void>[] = []
  const responsePromise = handleShellRequest(request, relPath, (task) => {
    backgroundTasks.push(task)
  })
  event.respondWith(responsePromise)
  event.waitUntil(
    responsePromise
      .then(() => Promise.all(backgroundTasks))
      .then(() => undefined)
      .catch(() => undefined),
  )
})
