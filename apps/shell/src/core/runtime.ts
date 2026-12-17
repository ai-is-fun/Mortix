export type RuntimeIssueCode =
  | 'insecure-context'
  | 'cache-storage-missing'
  | 'service-worker-missing'
  | 'service-worker-failed'

export interface RuntimeEnv {
  isSecureContext?: boolean
  hasCacheStorage?: boolean
  hasServiceWorker?: boolean
  protocol?: string
  hostname?: string
  port?: string
  origin?: string
  pathname?: string
  search?: string
  hash?: string
  swError?: string | null
}

export interface RuntimeCapabilityCheck {
  ok: boolean
  isSecureContext: boolean
  hasCacheStorage: boolean
  hasServiceWorker: boolean
  issueCode: RuntimeIssueCode | null
  title: string
  message: string
  httpsUpgradeUrl: string | null
}

export function getCacheStorage(): CacheStorage | null {
  try {
    const storage = (globalThis as typeof globalThis & { caches?: CacheStorage }).caches
    if (storage && typeof storage.open === 'function' && typeof storage.delete === 'function') {
      return storage
    }
    return null
  } catch {
    return null
  }
}

export function isLocalhostHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/\.$/, '')
  if (!normalized) return false
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '[::1]' ||
    normalized.endsWith('.localhost')
  )
}

function buildHttpsUpgradeUrl(
  protocol: string,
  hostname: string,
  port: string,
  pathname: string,
  search: string,
  hash: string,
): string | null {
  if (protocol !== 'http:' || !hostname || isLocalhostHostname(hostname)) {
    return null
  }
  if (port !== '' && port !== '80') {
    return null
  }
  const safeHost = hostname.includes(':') && !hostname.startsWith('[') ? `[${hostname}]` : hostname
  const safePath = pathname || '/'
  return `https://${safeHost}${safePath}${search}${hash}`
}

export function detectRuntimeCapabilities(env?: RuntimeEnv): RuntimeCapabilityCheck {
  const hasExplicitEnv =
    env !== undefined &&
    (env.isSecureContext !== undefined ||
      env.hasCacheStorage !== undefined ||
      env.hasServiceWorker !== undefined ||
      env.swError !== undefined)

  if (typeof window === 'undefined' && !hasExplicitEnv) {
    return {
      ok: true,
      isSecureContext: true,
      hasCacheStorage: false,
      hasServiceWorker: false,
      issueCode: null,
      title: '',
      message: '',
      httpsUpgradeUrl: null,
    }
  }

  const loc = typeof window !== 'undefined' ? window.location : undefined
  const protocol = env?.protocol ?? loc?.protocol ?? ''
  const hostname = env?.hostname ?? loc?.hostname ?? ''
  const port = env?.port ?? loc?.port ?? ''
  const origin = env?.origin ?? loc?.origin ?? ''
  const pathname = env?.pathname ?? loc?.pathname ?? '/'
  const search = env?.search ?? loc?.search ?? ''
  const hash = env?.hash ?? loc?.hash ?? ''

  const isSecureContext =
    env?.isSecureContext ??
    (typeof window !== 'undefined' && typeof window.isSecureContext === 'boolean'
      ? window.isSecureContext
      : protocol === 'https:' || isLocalhostHostname(hostname))

  const hasCacheStorage = env?.hasCacheStorage ?? getCacheStorage() !== null

  const hasServiceWorker =
    env?.hasServiceWorker ??
    (typeof navigator !== 'undefined' &&
      'serviceWorker' in navigator &&
      Boolean(navigator.serviceWorker))

  if (!isSecureContext) {
    const httpsUpgradeUrl = buildHttpsUpgradeUrl(
      protocol,
      hostname,
      port,
      pathname,
      search,
      hash,
    )
    const originLabel = origin || (protocol && hostname ? `${protocol}//${hostname}${port ? `:${port}` : ''}` : '')
    const message =
      protocol === 'http:'
        ? `当前正通过非加密 HTTP（${originLabel || 'http://'}）访问。浏览器安全策略仅在 HTTPS 或 localhost 环境下开放 Cache Storage（caches）与 Service Worker，因此无法缓存安装和离线运行应用。请改用 HTTPS 地址访问。`
        : '当前页面未处于浏览器安全上下文（Secure Context，可能被嵌入在非 HTTPS 页面中或 TLS 证书不受信任），浏览器已禁用 Cache Storage（caches）与 Service Worker。请在独立的安全 HTTPS 标签页中打开 Mortix。'

    return {
      ok: false,
      isSecureContext: false,
      hasCacheStorage,
      hasServiceWorker,
      issueCode: 'insecure-context',
      title: '当前处于非安全上下文（需使用 HTTPS）',
      message,
      httpsUpgradeUrl,
    }
  }

  if (!hasCacheStorage) {
    return {
      ok: false,
      isSecureContext: true,
      hasCacheStorage: false,
      hasServiceWorker,
      issueCode: 'cache-storage-missing',
      title: '当前浏览器环境不支持 Cache Storage',
      message:
        '当前浏览器未开放 Cache Storage API（caches），无法将应用资源缓存到本地。这通常发生在便携版浏览器、应用内 WebView、隐私/无痕模式或禁用了站点存储的场景，请改用原版 Chrome、Edge 或 Safari 的标准窗口访问。',
      httpsUpgradeUrl: null,
    }
  }

  if (!hasServiceWorker) {
    return {
      ok: false,
      isSecureContext: true,
      hasCacheStorage: true,
      hasServiceWorker: false,
      issueCode: 'service-worker-missing',
      title: '当前浏览器环境不支持 Service Worker',
      message:
        'Mortix 需要 Service Worker 来虚拟托管已安装的离线应用，当前浏览器未开放该接口（常见于应用内内置浏览器 WebView 或隐私/无痕模式）。请改用 Chrome、Edge 或 Safari 的标准窗口访问。',
      httpsUpgradeUrl: null,
    }
  }

  if (env?.swError) {
    return {
      ok: false,
      isSecureContext: true,
      hasCacheStorage: true,
      hasServiceWorker: true,
      issueCode: 'service-worker-failed',
      title: '离线运行时（Service Worker）初始化失败',
      message: `Service Worker 注册失败：${env.swError}。请检查 HTTPS 证书是否受信任、/sw.js 是否可正常访问，并避免在无痕/隐私模式下使用。`,
      httpsUpgradeUrl: null,
    }
  }

  return {
    ok: true,
    isSecureContext: true,
    hasCacheStorage: true,
    hasServiceWorker: true,
    issueCode: null,
    title: '',
    message: '',
    httpsUpgradeUrl: null,
  }
}

export function formatCacheStorageError(err: unknown): Error {
  const errName = err instanceof Error ? err.name : ''
  const rawMessage = err instanceof Error ? err.message : String(err)

  if (errName === 'SecurityError' || /insecure|security|denied/i.test(rawMessage)) {
    return new Error(
      '写入本地离线缓存被浏览器安全策略拒绝。请确认通过受信任的 HTTPS 访问，未启用无痕/隐私模式，且未禁用站点存储权限。',
    )
  }

  if (errName === 'QuotaExceededError' || /quota/i.test(rawMessage)) {
    return new Error(
      '浏览器本地存储配额不足，无法写入应用缓存。请释放磁盘空间或卸载部分已安装应用后重试。',
    )
  }

  return new Error(`写入本地离线缓存失败：${rawMessage || '未知错误'}`)
}
