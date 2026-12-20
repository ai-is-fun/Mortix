import type { InstalledAppRecord } from '@mortix/sdk'

export function isIframeApp(
  app: Pick<InstalledAppRecord, 'sourceType'> | null | undefined,
): boolean {
  return app?.sourceType === 'iframe'
}

export function shouldOpenIframeAppInNewWindow(
  app: Pick<InstalledAppRecord, 'sourceType' | 'openInNewWindow'> | null | undefined,
): boolean {
  return isIframeApp(app) && app?.openInNewWindow === true
}

export function getIframeAppUrl(
  app: Pick<InstalledAppRecord, 'sourceType' | 'sourceUrl'>,
): string | null {
  if (!isIframeApp(app)) return null
  try {
    const url = new URL(app.sourceUrl)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.toString()
  } catch {
    return null
  }
}

export function formatIframeAppHost(urlString: string): string {
  try {
    const url = new URL(urlString)
    return url.host
  } catch {
    return urlString
  }
}
