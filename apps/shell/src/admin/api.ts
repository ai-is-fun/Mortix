import { rebaseDeploymentUrl, withBase } from '../core/base-url.js'
import type {
  AdminApp,
  AdminDeployToken,
  AdminSyncChangeListResponse,
  AdminSyncRecordListResponse,
  AdminSyncSummaryResponse,
  AdminUser,
  AppVisibility,
  AuthMeResponse,
  OverviewStats,
  SystemSettingsResponse,
  UserRole,
  UserStatus,
} from './types.js'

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
  return withBase(path)
}

function normalizeAdminApp(app: AdminApp): AdminApp {
  return {
    ...app,
    iconUrl: app.iconUrl ? rebaseDeploymentUrl(app.iconUrl) : app.iconUrl,
    manifestUrl: rebaseDeploymentUrl(app.manifestUrl) ?? app.manifestUrl,
    packageUrl: rebaseDeploymentUrl(app.packageUrl) ?? app.packageUrl,
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers)
  if (init?.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  let res: Response
  try {
    res = await fetch(apiUrl(path), {
      credentials: 'include',
      ...init,
      headers,
    })
  } catch (err) {
    throw new ApiError(
      0,
      `无法连接服务端：${err instanceof Error ? err.message : '网络错误'}`,
      'network_error',
    )
  }
  const text = await res.text()
  let data: unknown = null
  if (text.trim()) {
    try {
      data = JSON.parse(text)
    } catch {
      if (res.ok) {
        throw new ApiError(res.status, '服务端返回了非 JSON 响应', 'invalid_response')
      }
    }
  }
  if (!res.ok) {
    const obj = (data ?? {}) as { error?: string; code?: string }
    throw new ApiError(res.status, obj.error || `请求失败（HTTP ${res.status}）`, obj.code || 'http_error')
  }
  return data as T
}

export async function getMe(): Promise<AuthMeResponse> {
  return request<AuthMeResponse>('/api/auth/me')
}

export async function login(username: string, password: string): Promise<void> {
  await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  })
}

export async function logout(): Promise<void> {
  try {
    await request('/api/auth/logout', { method: 'POST' })
  } catch {
    // ignore
  }
}

export async function getOverview(): Promise<OverviewStats> {
  const data = await request<{ stats: OverviewStats }>('/api/admin/overview')
  return data.stats
}

export async function getSettings(): Promise<SystemSettingsResponse> {
  const data = await request<{ ok: boolean } & SystemSettingsResponse>('/api/admin/settings')
  return {
    settings: data.settings,
    sources: data.sources,
    envDefaults: data.envDefaults,
    overrides: data.overrides,
  }
}

export async function updateSettings(input: {
  allowRegistration?: boolean | null
  sessionTtlDays?: number | null
  urlProxy?: string | null
}): Promise<SystemSettingsResponse> {
  const data = await request<{ ok: boolean } & SystemSettingsResponse>('/api/admin/settings', {
    method: 'PUT',
    body: JSON.stringify(input),
  })
  return {
    settings: data.settings,
    sources: data.sources,
    envDefaults: data.envDefaults,
    overrides: data.overrides,
  }
}

export async function listUsers(): Promise<AdminUser[]> {
  const data = await request<{ users: AdminUser[] }>('/api/admin/users')
  return data.users
}

export async function createUser(input: {
  username: string
  password: string
  displayName?: string
  role: UserRole
}): Promise<AdminUser> {
  const data = await request<{ user: AdminUser }>('/api/admin/users', {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return data.user
}

export async function updateUser(
  userId: string,
  patch: {
    displayName?: string | null
    role?: UserRole
    status?: UserStatus
    password?: string
  },
): Promise<AdminUser> {
  const data = await request<{ user: AdminUser }>(`/api/admin/users/${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
  return data.user
}

export async function deleteUser(userId: string): Promise<void> {
  await request(`/api/admin/users/${encodeURIComponent(userId)}`, { method: 'DELETE' })
}

export async function replaceUserGrants(userId: string, appIds: string[]): Promise<string[]> {
  const data = await request<{ grantedAppIds: string[] }>(
    `/api/admin/users/${encodeURIComponent(userId)}/grants`,
    {
      method: 'PUT',
      body: JSON.stringify({ appIds }),
    },
  )
  return data.grantedAppIds
}

export async function listDeployTokens(userId: string): Promise<AdminDeployToken[]> {
  const data = await request<{ tokens: AdminDeployToken[] }>(
    `/api/admin/users/${encodeURIComponent(userId)}/deploy-tokens`,
  )
  return data.tokens
}

export async function createDeployToken(
  userId: string,
  name: string,
): Promise<{ token: AdminDeployToken; secret: string }> {
  const data = await request<{ token: AdminDeployToken; secret: string }>(
    `/api/admin/users/${encodeURIComponent(userId)}/deploy-tokens`,
    {
      method: 'POST',
      body: JSON.stringify({ name }),
    },
  )
  return { token: data.token, secret: data.secret }
}

export async function deleteDeployToken(userId: string, tokenId: string): Promise<void> {
  await request(
    `/api/admin/users/${encodeURIComponent(userId)}/deploy-tokens/${encodeURIComponent(tokenId)}`,
    { method: 'DELETE' },
  )
}

export async function listApps(): Promise<AdminApp[]> {
  const data = await request<{ apps: AdminApp[] }>('/api/admin/apps')
  return data.apps.map(normalizeAdminApp)
}

export function uploadApp(
  file: File,
  visibility: AppVisibility,
  tags: string,
  forceUpdate: boolean,
  onProgress?: (percent: number) => void,
): Promise<AdminApp> {
  const form = new FormData()
  form.append('package', file)
  form.append('visibility', visibility)
  form.append('tags', tags)
  form.append('forceUpdate', forceUpdate ? 'true' : 'false')

  return new Promise<AdminApp>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', apiUrl('/api/admin/apps'))
    xhr.withCredentials = true
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && onProgress) {
        onProgress(Math.round((ev.loaded / ev.total) * 100))
      }
    }
    xhr.onerror = () => reject(new ApiError(0, '上传失败：网络错误', 'network_error'))
    xhr.onload = () => {
      let payload: unknown = null
      try {
        payload = xhr.responseText ? JSON.parse(xhr.responseText) : null
      } catch {
        payload = null
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        const app = (payload as { app?: AdminApp } | null)?.app
        if (app) resolve(normalizeAdminApp(app))
        else reject(new ApiError(xhr.status, '上传成功但响应格式异常', 'invalid_response'))
        return
      }
      const obj = (payload ?? {}) as { error?: string; code?: string }
      reject(new ApiError(xhr.status, obj.error || `上传失败（HTTP ${xhr.status}）`, obj.code || 'http_error'))
    }
    xhr.send(form)
  })
}

export async function updateApp(
  appId: string,
  patch: { visibility?: AppVisibility; tags?: string[]; forceUpdate?: boolean },
): Promise<AdminApp> {
  const data = await request<{ app: AdminApp }>(`/api/admin/apps/${encodeURIComponent(appId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
  return normalizeAdminApp(data.app)
}

export async function deleteApp(appId: string): Promise<void> {
  await request(`/api/admin/apps/${encodeURIComponent(appId)}`, { method: 'DELETE' })
}

export async function replaceAppGrants(appId: string, userIds: string[]): Promise<string[]> {
  const data = await request<{ grantedUserIds: string[] }>(
    `/api/admin/apps/${encodeURIComponent(appId)}/grants`,
    {
      method: 'PUT',
      body: JSON.stringify({ userIds }),
    },
  )
  return data.grantedUserIds
}

export async function getSyncSummary(): Promise<AdminSyncSummaryResponse> {
  return request<AdminSyncSummaryResponse>('/api/admin/sync')
}

export interface SyncQueryParams {
  userId?: string
  appId?: string
  collection?: string
  limit?: number
  offset?: number
}

function buildSyncQuery(params: SyncQueryParams): string {
  const search = new URLSearchParams()
  if (params.userId) search.set('userId', params.userId)
  if (params.appId) search.set('appId', params.appId)
  if (params.collection) search.set('collection', params.collection)
  if (params.limit !== undefined) search.set('limit', String(params.limit))
  if (params.offset !== undefined) search.set('offset', String(params.offset))
  const query = search.toString()
  return query ? `?${query}` : ''
}

export async function listSyncRecords(
  params: SyncQueryParams = {},
): Promise<AdminSyncRecordListResponse> {
  return request<AdminSyncRecordListResponse>(`/api/admin/sync/records${buildSyncQuery(params)}`)
}

export async function listSyncChanges(
  params: SyncQueryParams = {},
): Promise<AdminSyncChangeListResponse> {
  return request<AdminSyncChangeListResponse>(`/api/admin/sync/changes${buildSyncQuery(params)}`)
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  const mb = kb / 1024
  return `${mb.toFixed(2)} MB`
}

export function formatTime(ts: number | null | undefined): string {
  if (!ts) return '—'
  try {
    return new Date(ts).toLocaleString('zh-CN', { hour12: false })
  } catch {
    return '—'
  }
}
