export type MortixPermission = 'storage' | 'notify'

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
  entry: string
  icons: MortixAppIcon[]
  files: string[]
  permissions?: MortixPermission[]
}

export type InstallSourceType = 'manifest' | 'zip' | 'local-zip'

export interface InstalledAppRecord {
  id: string
  manifest: MortixAppManifest
  sourceUrl: string
  sourceType?: InstallSourceType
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

export interface RpcEvent {
  channel: string
  type: 'event'
  event: 'theme-change'
  payload: {
    theme: ResolvedTheme
  }
}

export interface MortixAppInfo {
  id: string
  name: string
  version: string
  mode: 'embedded' | 'standalone'
}

export interface MortixAppStorage {
  get<T = unknown>(key: string): Promise<T | undefined>
  set<T = unknown>(key: string, value: T): Promise<void>
  remove(key: string): Promise<void>
  keys(): Promise<string[]>
  clear(): Promise<void>
}

export interface MortixAppClient {
  readonly appId: string
  readonly mode: 'embedded' | 'standalone'
  readonly storage: MortixAppStorage
  notify(message: string, variant?: ToastVariant): Promise<void>
  getInfo(): Promise<MortixAppInfo>
  theme: {
    get(): Promise<ResolvedTheme>
    onChange(callback: (theme: ResolvedTheme) => void): () => void
  }
}
