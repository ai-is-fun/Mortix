export function shouldBypassShellResourceCache(request: Pick<Request, 'cache'>): boolean {
  return request.cache === 'no-store' || request.cache === 'reload'
}
