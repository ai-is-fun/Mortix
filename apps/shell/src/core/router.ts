import { ref } from 'vue'
import { getMortixBasePath, withBase } from './base-url.js'

export type MortixRoute = 'home' | 'apps'
export type HomeMode = 'intro' | 'apps'

const envHomeMode = import.meta.env.VITE_HOME_MODE

export const HOME_MODE: HomeMode =
  envHomeMode === 'my' || envHomeMode === 'apps' ? 'apps' : 'intro'

export const route = ref<MortixRoute>('home')

function normalizeRelativePath(pathname: string): string {
  const base = getMortixBasePath(pathname)
  return pathname.slice(base.length).replace(/^\/+|\/+$/g, '')
}

export function resolveRoute(pathname: string, homeMode: HomeMode = HOME_MODE): MortixRoute {
  const rel = normalizeRelativePath(pathname)
  if (rel === 'apps') return 'apps'
  if (rel === '' || rel === 'index.html') {
    return homeMode === 'apps' ? 'apps' : 'home'
  }
  return 'home'
}

export function navigateTo(relPath: string, options?: { replace?: boolean }): void {
  if (typeof window === 'undefined') return
  const target = withBase(relPath)
  const url = new URL(target, window.location.origin)
  if (options?.replace) {
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`)
  } else {
    window.history.pushState({}, '', `${url.pathname}${url.search}${url.hash}`)
  }
  route.value = resolveRoute(window.location.pathname)
}

export function initRouter(): void {
  if (typeof window === 'undefined') return
  const base = getMortixBasePath()
  const rel = window.location.pathname.slice(base.length).replace(/\/+$/, '')
  if (rel === 'p') {
    window.history.replaceState(
      {},
      '',
      `${withBase('apps/')}${window.location.search}${window.location.hash}`,
    )
  }
  route.value = resolveRoute(window.location.pathname)
  window.addEventListener('popstate', () => {
    route.value = resolveRoute(window.location.pathname)
  })
}

export function navigationHref(relPath: string): string {
  return withBase(relPath)
}
