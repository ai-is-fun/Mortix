export type MortixPermission = 'storage' | 'notify' | 'sync'
export type MortixAppVisibility = 'public' | 'protected' | 'private'

export interface MortixAppIcon {
  src: string
  sizes: string
  type?: string
  purpose?: 'any' | 'maskable' | 'monochrome' | 'any maskable'
}

export interface MortixAppManifest {
  schemaVersion: 1
  id: string
  name: string
  shortName?: string
  version: string
  description: string
  author?: string
  themeColor?: string
  backgroundColor?: string
  tags?: string[]
  visibility?: MortixAppVisibility
  /** 应用要求的最低 Mortix 宿主版本（语义化版本号，如 0.3.2） */
  minHostVersion?: string
  /** 新版本发布时是否要求旧版本在运行/同步前强制完成更新 */
  forceUpdate?: boolean
  entry: string
  icons: MortixAppIcon[]
  files: string[]
  permissions?: MortixPermission[]
}

export type InstallSourceType = 'manifest' | 'zip' | 'local-zip' | 'iframe'

export interface InstalledAppRecord {
  id: string
  manifest: MortixAppManifest
  sourceUrl: string
  sourceType?: InstallSourceType
  openInNewWindow?: boolean
  installedAt: number
  updatedAt: number
  totalBytes: number
  generatedIcons?: {
    icon192?: string
    icon512?: string
  }
}

export interface RegistryAppEntry {
  id: string
  name: string
  shortName?: string
  version: string
  description: string
  author?: string
  iconUrl?: string
  manifestUrl: string
  packageUrl?: string
  packageSize?: number
  tags?: string[]
  themeColor?: string
}

export interface MortixRegistryIndex {
  schemaVersion: 1
  name: string
  description?: string
  updatedAt: string
  apps: RegistryAppEntry[]
}

export type ThemeMode = 'system' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'
export type ToastVariant = 'info' | 'success' | 'warning' | 'error'

export type RpcMethod =
  | 'storage.get'
  | 'storage.set'
  | 'storage.remove'
  | 'storage.keys'
  | 'storage.clear'
  | 'notify'
  | 'theme.get'
  | 'app.getInfo'
  | 'host.menu.register'
  | 'sync.status'
  | 'sync.upsert'
  | 'sync.delete'
  | 'sync.flush'
  | 'sync.pull'
  | 'sync.getCursor'
  | 'sync.setCursor'
  | 'sync.getPendingCount'
  | 'sync.getConflicts'
  | 'sync.resolveConflict'
  | 'sync.clear'

export interface RpcRequest {
  channel: string
  type: 'request'
  requestId: string
  method: RpcMethod
  params?: unknown
}

export interface RpcResponse {
  channel: string
  type: 'response'
  requestId: string
  ok: boolean
  result?: unknown
  error?: string
}

export interface MortixHostMenuAnchor {
  top: number
  right: number
  bottom: number
  left: number
  width?: number
  height?: number
}

export interface MortixHostMenuRegistration {
  supported: boolean
  shellHeaderHidden: boolean
}

export type MortixHostMenuView = 'menu' | 'switcher'

export interface MortixHostMenuOpenOptions {
  view?: MortixHostMenuView
}

export interface MortixHostMenu {
  register(): Promise<MortixHostMenuRegistration>
  open(anchor?: MortixHostMenuAnchor, options?: MortixHostMenuOpenOptions): void
  openAppSwitcher(anchor?: MortixHostMenuAnchor): void
}

export type RpcEvent =
  | {
      channel: string
      type: 'event'
      event: 'theme-change'
      payload: {
        theme: ResolvedTheme
      }
    }
  | {
      channel: string
      type: 'event'
      event: 'host-menu-open'
      payload: {
        anchor?: MortixHostMenuAnchor
        view?: MortixHostMenuView
      }
    }

export interface MortixAppInfo {
  id: string
  name: string
  version: string
  mode: 'embedded' | 'standalone'
  sdkVersion?: string
  hostVersion?: string
}

export interface MortixAppStorage {
  get<T = unknown>(key: string): Promise<T | undefined>
  set<T = unknown>(key: string, value: T): Promise<void>
  remove(key: string): Promise<void>
  keys(): Promise<string[]>
  clear(): Promise<void>
}

// ---------------------------------------------------------------------------
// Sync types
// ---------------------------------------------------------------------------

export interface MortixAccount {
  id: string
  username: string
  displayName: string | null
  role: 'admin' | 'installer' | 'user'
  status?: 'active' | 'disabled'
  createdAt?: number
  lastLoginAt?: number | null
}

export interface MortixAuthMeResponse {
  ok: boolean
  authenticated: boolean
  user: MortixAccount | null
}

export type MortixSyncOp = 'upsert' | 'delete'
export type MortixSyncStrategy = 'conflict-copy' | 'lww'

export interface MortixSyncChangeEnvelope {
  seq: number
  collection: string
  recordId: string
  rev: number
  op: MortixSyncOp
  payload: unknown
  updatedAt: number
  clientId: string
  eventId: string
}

export interface MortixSyncPushChange {
  eventId: string
  collection: string
  recordId: string
  baseRev: number
  rev: number
  op: MortixSyncOp
  payload?: unknown
  updatedAt: number
}

export interface MortixSyncServerRecord {
  collection: string
  recordId: string
  rev: number
  deleted: boolean
  payload: unknown
  updatedAt: number
  clientId: string | null
}

export interface MortixSyncConflict {
  eventId: string
  collection: string
  recordId: string
  baseRev: number
  rev: number
  serverSeq: number
  serverRecord: MortixSyncServerRecord
}

export interface MortixSyncAcceptedChange {
  eventId: string
  collection: string
  recordId: string
  op: MortixSyncOp
  rev: number
  seq: number
  duplicate?: boolean
}

export interface MortixSyncPushResponse {
  ok: boolean
  appId: string
  acceptedEventIds: string[]
  accepted: MortixSyncAcceptedChange[]
  conflicts: MortixSyncConflict[]
  serverSeq: number
  serverTime?: number
}

export interface MortixSyncPullResponse {
  ok: boolean
  appId: string
  changes: MortixSyncChangeEnvelope[]
  nextSeq: number
  hasMore: boolean
  serverTime?: number
}

export interface MortixSyncStatus {
  appId: string
  loggedIn: boolean
  user: MortixAccount | null
}

export interface MortixSyncPullOptions {
  sinceSeq?: number
  limit?: number
  collection?: string
  advanceCursor?: boolean
}

export interface MortixSyncPullResult {
  appId: string
  loggedIn: boolean
  skipped?: boolean
  changes: MortixSyncChangeEnvelope[]
  nextSeq: number
  hasMore: boolean
  cursor: number
}

export interface MortixSyncWriteOptions {
  baseRev?: number
  rev?: number
  strategy?: MortixSyncStrategy
}

export interface MortixSyncWriteResult {
  queued: boolean
  pendingCount: number
  collection: string
  recordId: string
  op: MortixSyncOp
  baseRev: number
  rev: number
  eventId: string
}

export interface MortixSyncFlushResult {
  appId: string
  ok: boolean
  loggedIn: boolean
  skipped?: boolean
  error?: string
  acceptedEventIds: string[]
  accepted: MortixSyncAcceptedChange[]
  conflicts: MortixSyncConflict[]
  serverSeq: number
  remaining: number
}

export interface MortixSyncConflictRecord {
  id: string
  appId: string
  collection: string
  recordId: string
  ownerUserId: string | null
  strategy: MortixSyncStrategy
  local: {
    op: MortixSyncOp
    payload: unknown
    updatedAt: number
    baseRev: number
    rev: number
    eventId: string
  }
  server: MortixSyncServerRecord
  serverSeq: number
  createdAt: number
}

export interface MortixAppSync {
  status(): Promise<MortixSyncStatus>
  upsert(
    collection: string,
    recordId: string,
    payload: unknown,
    options?: MortixSyncWriteOptions,
  ): Promise<MortixSyncWriteResult>
  delete(
    collection: string,
    recordId: string,
    options?: MortixSyncWriteOptions,
  ): Promise<MortixSyncWriteResult>
  flush(): Promise<MortixSyncFlushResult>
  pull(options?: MortixSyncPullOptions): Promise<MortixSyncPullResult>
  getCursor(): Promise<number>
  setCursor(seq: number): Promise<void>
  getPendingCount(): Promise<number>
  getConflicts(): Promise<MortixSyncConflictRecord[]>
  resolveConflict(id: string, resolution: 'keep-local' | 'keep-server'): Promise<void>
  clear(): Promise<void>
}

export interface MortixAppClient {
  readonly appId: string
  readonly mode: 'embedded' | 'standalone'
  readonly sdkVersion: string
  readonly storage: MortixAppStorage
  readonly sync: MortixAppSync
  readonly hostMenu: MortixHostMenu
  notify(message: string, variant?: ToastVariant): Promise<void>
  getInfo(): Promise<MortixAppInfo>
  theme: {
    get(): Promise<ResolvedTheme>
    onChange(callback: (theme: ResolvedTheme) => void): () => void
  }
}
