import { ref } from 'vue'
import type { MortixAccount } from '@mortix/sdk'
import { getMortixBasePath, rebaseDeploymentUrl } from './base-url.js'
import type { UrlMetaResult } from './url-meta.js'

export type { UrlMetaResult }

export type CloudAppVisibility = 'public' | 'protected' | 'private'

export interface CloudAppAccess {
  canSee: boolean
  canInstall: boolean
  granted: boolean
  grantRequired: boolean
  reason?: string
}

export interface CloudApp {
  id: string
  name: string
  shortName?: string
  version: string
  description: string
  author?: string
  themeColor?: string
  minHostVersion?: string
  forceUpdate?: boolean
  visibility: CloudAppVisibility
  tags: string[]
  iconUrl: string | null
  manifestUrl: string
  packageUrl: string
  packageSize: number
  createdAt: number
  updatedAt: number
  publishedAt: number
  access: CloudAppAccess
  builtin?: boolean
}

export class ApiError extends Error {
  status: number
  code: string

  constructor(status: number, message: string, code = 'error') {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

export function apiUrl(path: string): string {
  const base = getMortixBasePath().replace(/\/+$/, '')
  const cleanPath = path.startsWith('/') ? path : `/${path}`
  return `${base}${cleanPath}`
}

export async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers)
  if (init?.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  try {
    return await fetch(apiUrl(path), {
      credentials: 'include',
      ...init,
      headers,
    })
  } catch (err) {
    throw new ApiError(
      0,
      `无法连接到 Mortix 服务：${err instanceof Error ? err.message : '网络错误'}`,
      'network_error',
    )
  }
}

export async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(path, init)
  const text = await res.text()
  let data: unknown = null
  if (text.trim()) {
    try {
      data = JSON.parse(text)
    } catch {
      if (!res.ok) {
        throw new ApiError(res.status, `请求失败（HTTP ${res.status}）`, 'http_error')
      }
      throw new ApiError(res.status, '服务端返回了非 JSON 响应（请确认已部署 Worker 后端）', 'invalid_response')
    }
  }
  if (!res.ok) {
    const obj = (data ?? {}) as { error?: string; code?: string }
    throw new ApiError(res.status, obj.error || `请求失败（HTTP ${res.status}）`, obj.code || 'http_error')
  }
  return data as T
}

export const currentUser = ref<MortixAccount | null>(null)
export const authInitialized = ref(false)
export const authServiceAvailable = ref(true)
export const registrationEnabled = ref(true)
export const authConfigLoaded = ref(false)

export async function refreshAuthConfig(): Promise<boolean> {
  try {
    const data = await apiJson<{ allowRegistration: boolean }>('/api/auth/config')
    registrationEnabled.value = data.allowRegistration !== false
    authServiceAvailable.value = true
  } catch (err) {
    if (err instanceof ApiError && err.status === 0) {
      authServiceAvailable.value = false
    }
  } finally {
    authConfigLoaded.value = true
  }
  return registrationEnabled.value
}

export async function refreshAuth(): Promise<MortixAccount | null> {
  try {
    const data = await apiJson<{ authenticated: boolean; user: MortixAccount | null }>('/api/auth/me')
    currentUser.value = data.authenticated && data.user ? data.user : null
    authServiceAvailable.value = true
  } catch (err) {
    currentUser.value = null
    if (err instanceof ApiError && err.status === 0) {
      authServiceAvailable.value = false
    }
  } finally {
    authInitialized.value = true
  }
  return currentUser.value
}

export async function loginAccount(
  username: string,
  password: string,
): Promise<MortixAccount> {
  const data = await apiJson<{ user: MortixAccount }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  })
  currentUser.value = data.user
  authServiceAvailable.value = true
  return data.user
}

export async function registerAccount(
  username: string,
  password: string,
  displayName?: string,
): Promise<MortixAccount> {
  const data = await apiJson<{ user: MortixAccount }>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ username, password, displayName }),
  })
  currentUser.value = data.user
  authServiceAvailable.value = true
  return data.user
}

export async function logoutAccount(): Promise<void> {
  try {
    await apiJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' })
  } catch {
    // 即使服务端不可达，也清理本地登录态展示
  } finally {
    currentUser.value = null
  }
}

export function normalizeCloudAppUrls(app: CloudApp): CloudApp {
  const iconUrl = app.iconUrl ? rebaseDeploymentUrl(app.iconUrl) : app.iconUrl
  return {
    ...app,
    iconUrl,
    manifestUrl: rebaseDeploymentUrl(app.manifestUrl) ?? app.manifestUrl,
    packageUrl: rebaseDeploymentUrl(app.packageUrl) ?? app.packageUrl,
  }
}

export async function fetchCloudApps(): Promise<CloudApp[]> {
  const data = await apiJson<{ apps: CloudApp[] }>('/api/apps')
  authServiceAvailable.value = true
  return Array.isArray(data.apps) ? data.apps.map(normalizeCloudAppUrls) : []
}

export async function fetchUrlMeta(url: string): Promise<UrlMetaResult> {
  return apiJson<UrlMetaResult>(`/api/url-meta?url=${encodeURIComponent(url)}`)
}

export async function fetchUrlProxyConfig(): Promise<string | null> {
  const data = await apiJson<{ ok: boolean; urlProxy?: string | null }>('/api/url-proxy/config')
  const proxy = typeof data.urlProxy === 'string' ? data.urlProxy.trim() : ''
  return proxy || null
}
