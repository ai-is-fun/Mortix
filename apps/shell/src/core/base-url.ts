import { MORTIX_APP_ROUTE_PREFIX } from '@mortix/sdk'

interface LocationLike {
  pathname?: string
  origin?: string
}

function getGlobalWindowLocation(): LocationLike | null {
  const globalWindow = (globalThis as { window?: { location?: LocationLike } }).window
  return globalWindow?.location ?? null
}

export function getMortixBasePath(pathname?: string): string {
  const raw = pathname ?? getGlobalWindowLocation()?.pathname ?? '/'
  const stripped = raw.replace(/(?:\/(?:apps|my|admin)(?:\/index\.html|\/)?|\/index\.html)$/, '')
  if (!stripped || stripped === '/') return '/'
  const withLeading = stripped.startsWith('/') ? stripped : `/${stripped}`
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`
}

export function withBase(relPath: string): string {
  const clean = relPath.replace(/^\/+/, '')
  return `${getMortixBasePath()}${clean}`
}

export function getAppRouteBase(appId: string): string {
  const prefix = MORTIX_APP_ROUTE_PREFIX.replace(/^\/+/, '')
  return `${getMortixBasePath()}${prefix}${appId}/`
}

function isDeploymentApiPath(pathname: string, basePath: string): boolean {
  const base = basePath.endsWith('/') ? basePath : `${basePath}/`
  const prefixes = [`${base}api/apps/`]
  if (base !== '/') prefixes.push('/api/apps/')
  return prefixes.some((prefix) => pathname.startsWith(prefix))
}

export function rebaseDeploymentUrl(
  rawUrl: string | null | undefined,
  options?: { origin?: string; basePath?: string },
): string | null {
  if (!rawUrl) return rawUrl ?? null
  const origin = options?.origin ?? getGlobalWindowLocation()?.origin ?? ''
  if (!origin || origin === 'null') return rawUrl
  let parsed: URL
  try {
    parsed = new URL(rawUrl, origin)
  } catch {
    return rawUrl
  }
  const basePath = options?.basePath ?? getMortixBasePath()
  if (!isDeploymentApiPath(parsed.pathname, basePath)) {
    return rawUrl
  }
  if (parsed.origin === origin) {
    return parsed.toString()
  }
  return `${origin}${parsed.pathname}${parsed.search}${parsed.hash}`
}

