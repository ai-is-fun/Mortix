import type { InstalledAppRecord } from '@mortix/sdk'
import { getMortixBasePath } from './base-url.js'

export interface BuiltinAppContext {
  origin?: string
  basePath?: string
}

function resolveContextOrigin(context?: BuiltinAppContext): string {
  if (context?.origin) return context.origin
  const globalWindow = (globalThis as { window?: { location?: { origin?: string } } }).window
  return globalWindow?.location?.origin ?? ''
}

export function isBuiltinStoreAppUrl(
  sourceUrl: string | null | undefined,
  context?: BuiltinAppContext,
): boolean {
  if (!sourceUrl) return false
  const origin = resolveContextOrigin(context)
  if (!origin || origin === 'null') return false

  let url: URL
  try {
    url = new URL(sourceUrl, origin)
  } catch {
    return false
  }
  if (url.origin !== origin) return false

  const rawBasePath = context?.basePath ?? getMortixBasePath()
  const basePath = rawBasePath.endsWith('/') ? rawBasePath : `${rawBasePath}/`
  return url.pathname.startsWith(`${basePath}store/apps/`)
}

export function resolveAutoUpdateEnabled(
  app: Pick<InstalledAppRecord, 'id' | 'sourceUrl' | 'sourceType'>,
  settings?: Record<string, boolean>,
  context?: BuiltinAppContext,
): boolean {
  const explicit = settings?.[app.id]
  if (typeof explicit === 'boolean') return explicit
  if (app.sourceType === 'local-zip' || app.sourceUrl?.startsWith('local-zip://')) {
    return false
  }
  return isBuiltinStoreAppUrl(app.sourceUrl, context)
}
