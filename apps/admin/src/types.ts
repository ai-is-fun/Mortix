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

export interface AdminApp {
  id: string
  name: string
  shortName?: string
  version: string
  description: string
  author?: string
  themeColor?: string
  visibility: AppVisibility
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

export type SettingSource = 'database' | 'env' | 'default'

export interface SystemSettings {
  allowRegistration: boolean
  sessionTtlDays: number
}

export interface SystemSettingsResponse {
  settings: SystemSettings
  sources: {
    allowRegistration: SettingSource
    sessionTtlDays: SettingSource
  }
  envDefaults: SystemSettings
  overrides: {
    allowRegistration: boolean | null
    sessionTtlDays: number | null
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
