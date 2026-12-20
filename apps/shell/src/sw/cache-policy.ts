export type ShellHomeMode = 'intro' | 'apps'

export function shouldBypassShellResourceCache(request: Pick<Request, 'cache'>): boolean {
  return request.cache === 'no-store' || request.cache === 'reload'
}

export function isLandingShellPagePath(relPath: string): boolean {
  return relPath === '' || relPath === 'index.html'
}

export function isShellPageCacheable(relPath: string, homeMode: ShellHomeMode): boolean {
  if (homeMode === 'intro' && isLandingShellPagePath(relPath)) return false
  return true
}
