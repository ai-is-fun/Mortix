import type { InstalledAppRecord } from '@mortix/sdk'
import { isIframeApp } from './app-mode.js'
import { getAppRouteBase } from './base-url.js'

export interface FrameLocationSnapshot {
  href: string
  origin: string
  pathname: string
  search: string
  hash: string
}

type AppHomeSource = Pick<InstalledAppRecord, 'id' | 'manifest' | 'sourceUrl' | 'sourceType'>

function normalizePathname(pathname: string): string {
  if (pathname.length <= 1) return pathname
  return pathname.replace(/\/+$/, '')
}

export function getAppHomeUrl(app: AppHomeSource, baseHref: string): string {
  if (isIframeApp(app)) return app.sourceUrl
  return new URL(getAppRouteBase(app.id), baseHref).toString()
}

export function readSameOriginFrameLocation(
  iframe: HTMLIFrameElement | null | undefined,
  hostOrigin: string,
): FrameLocationSnapshot | null {
  try {
    const location = iframe?.contentWindow?.location
    if (!location || location.origin !== hostOrigin) return null
    return {
      href: location.href,
      origin: location.origin,
      pathname: location.pathname,
      search: location.search,
      hash: location.hash,
    }
  } catch {
    return null
  }
}

export function isAppHomeLocation(
  location: Pick<FrameLocationSnapshot, 'origin' | 'pathname' | 'search' | 'hash'>,
  homeHref: string,
): boolean {
  let home: URL
  try {
    home = new URL(homeHref)
  } catch {
    return false
  }
  if (location.origin !== home.origin) return false
  if (normalizePathname(location.pathname) !== normalizePathname(home.pathname)) return false
  if (location.search !== home.search) return false
  if (home.hash) return location.hash === home.hash
  return location.hash === '' || location.hash === '#/' || location.hash === '#'
}

export function navigateSameOriginFrameToHome(
  iframe: HTMLIFrameElement,
  homeHref: string,
): boolean {
  const frameWindow = iframe.contentWindow
  if (!frameWindow) return false
  try {
    void frameWindow.location.href
  } catch {
    return false
  }
  try {
    frameWindow.location.replace(homeHref)
    return true
  } catch {
    return false
  }
}
