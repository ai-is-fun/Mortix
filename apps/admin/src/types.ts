export type UserRole = 'admin' | 'user'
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
