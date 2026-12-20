export interface Env {
  DB: D1Database
  APP_BUCKET?: R2Bucket
  ASSETS?: Fetcher
  ADMIN_USERNAME?: string
  ADMIN_PASSWORD?: string
  ALLOW_REGISTRATION?: string
  SESSION_TTL_DAYS?: string
  URL_META_FALLBACK_ENDPOINT?: string
}

export type UserRole = 'admin' | 'installer' | 'user'
export type UserStatus = 'active' | 'disabled'
export type AppVisibility = 'public' | 'protected' | 'private'

export interface UserRow {
  id: string
  username: string
  display_name: string | null
  password_hash: string
  role: UserRole
  status: UserStatus
  created_at: number
  updated_at: number
  last_login_at: number | null
}

export interface AuthUser {
  id: string
  username: string
  displayName: string | null
  role: UserRole
  status: UserStatus
  createdAt: number
  lastLoginAt: number | null
}

export interface AppRow {
  id: string
  visibility: AppVisibility
  tags_json: string
  created_at: number
  updated_at: number
  created_by: string | null
}

export interface AppVersionRow {
  id: string
  app_id: string
  version: string
  manifest_json: string
  package_key: string
  package_size: number
  package_sha256: string
  icon_key: string | null
  icon_content_type: string | null
  is_current: number
  status: string
  created_at: number
  created_by: string | null
}

export interface DeployTokenRow {
  id: string
  user_id: string
  name: string
  token_hash: string
  token_prefix: string
  created_at: number
  last_used_at: number | null
}

export interface SyncChangeRow {
  seq: number
  collection: string
  record_id: string
  rev: number
  op: 'upsert' | 'delete'
  payload: string | null
  updated_at: number
  client_id: string
  event_id: string
}

export interface SyncRecordRow {
  collection: string
  record_id: string
  rev: number
  deleted: number
  payload: string | null
  updated_seq: number
  updated_at: number
  client_id: string | null
}

export interface SyncPushChangeInput {
  eventId: string
  collection: string
  recordId: string
  baseRev?: number
  rev?: number
  op: 'upsert' | 'delete'
  payload?: unknown
  updatedAt?: number
}

export interface SyncConflict {
  eventId: string
  collection: string
  recordId: string
  baseRev: number
  rev: number
  serverSeq: number
  serverRecord: {
    collection: string
    recordId: string
    rev: number
    deleted: boolean
    payload: unknown
    updatedAt: number
    clientId: string | null
  }
}
