import { MORTIX_APP_ROUTE_PREFIX } from '@mortix/sdk'

export function getMortixBasePath(pathname?: string): string {
  const raw =
    pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/')
  const stripped = raw.replace(/(?:\/shell(?:\/index\.html|\/)?|\/index\.html)$/, '')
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

export function getDefaultDemoRegistryUrl(): string {
  const configured =
    typeof import.meta !== 'undefined' &&
    typeof import.meta.env !== 'undefined' &&
    typeof import.meta.env.VITE_DEFAULT_REGISTRY_URL === 'string'
      ? import.meta.env.VITE_DEFAULT_REGISTRY_URL.trim()
      : ''
  if (configured) {
    return configured
  }
  if (typeof window === 'undefined') {
    return 'http://localhost:4173/demo-store/registry.json'
  }
  return new URL(withBase('demo-store/registry.json'), window.location.origin).toString()
}
