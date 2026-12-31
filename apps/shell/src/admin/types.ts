export type UserRole = 'admin' | 'installer' | 'user'

export function userRoleLabel(role: UserRole | string): string {
  if (role === 'admin') return '管理员'
  if (role === 'installer') return '安装员'
  return '普通用户'
}

export function userRoleBadgeClass(role: UserRole | string): string {
  if (role === 'admin') return 'badge-admin'
  if (role === 'installer') return 'badge-installer'
  return ''
}
export type UserStatus = 'active' | 'disabled'
export type AppVisibility = 'public' | 'protected' | 'private'

export interface AdminUser {
  id: string
  username: string
  displayName: string | null
  role: UserRole
  status: UserStatus
  createdAt: number
  lastLoginAt: number | null
  grantedAppIds: string[]
}

export interface AdminDeployToken {
  id: string
  name: string
  tokenPrefix: string
  createdAt: number
  lastUsedAt: number | null
}

export interface AdminApp {
  id: string
  name: string
  shortName?: string
  version: string
  description: string
  author?: string
  themeColor?: string
  visibility: AppVisibility
  forceUpdate: boolean
  tags: string[]
  iconUrl: string | null
  manifestUrl: string
  packageUrl: string
  packageSize: number
  createdAt: number
  updatedAt: number
  publishedAt: number
  grantedUserIds: string[]
}

export interface OverviewStats {
  users: number
  apps: number
  syncChanges: number
}

export interface AdminSyncSummaryItem {
  userId: string
  username: string
  displayName: string | null
  appId: string
  appName: string
  appVersion: string | null
  records: number
  deletedRecords: number
  changes: number
  lastUpdatedAt: number | null
}

export interface AdminSyncTotals {
  records: number
  deletedRecords: number
  changes: number
}

export interface AdminSyncRecord {
  userId: string
  appId: string
  collection: string
  recordId: string
  rev: number
  deleted: boolean
  payload: unknown
  updatedSeq: number
  updatedAt: number
  clientId: string | null
}

export interface AdminSyncChange {
  seq: number
  userId: string
  appId: string
  collection: string
  recordId: string
  rev: number
  op: 'upsert' | 'delete'
  payload: unknown
  updatedAt: number
  clientId: string
  eventId: string
}

export interface AdminSyncRecordListResponse {
  ok: boolean
  records: AdminSyncRecord[]
  total: number
  limit: number
  offset: number
  hasMore: boolean
}

export interface AdminSyncChangeListResponse {
  ok: boolean
  changes: AdminSyncChange[]
  total: number
  limit: number
  offset: number
  hasMore: boolean
}

export interface AdminSyncSummaryResponse {
  ok: boolean
  summary: AdminSyncSummaryItem[]
  totals: AdminSyncTotals
}

export type SettingSource = 'database' | 'env' | 'default'

export interface SystemSettings {
  allowRegistration: boolean
  sessionTtlDays: number
  urlProxy: string
}

export interface SystemSettingsResponse {
  settings: SystemSettings
  sources: {
    allowRegistration: SettingSource
    sessionTtlDays: SettingSource
    urlProxy: SettingSource
  }
  envDefaults: SystemSettings
  overrides: {
    allowRegistration: boolean | null
    sessionTtlDays: number | null
    urlProxy: string | null
  }
}

export interface AuthMeResponse {
  ok: boolean
  authenticated: boolean
  user: {
    id: string
    username: string
    displayName: string | null
    role: UserRole
    status?: UserStatus
  } | null
}
