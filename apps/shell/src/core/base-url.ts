import { MORTIX_APP_ROUTE_PREFIX } from '@mortix/sdk'

export function getMortixBasePath(pathname?: string): string {
  const raw =
    pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/')
  const stripped = raw.replace(/(?:\/(?:shell|my|admin)(?:\/index\.html|\/)?|\/index\.html)$/, '')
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

