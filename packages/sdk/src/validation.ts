import { MORTIX_DEFAULT_MANIFEST_FILE } from './protocol.js'
import { parseSemver } from './version.js'
import type {
  MortixAppIcon,
  MortixAppManifest,
  MortixAppVisibility,
  MortixPermission,
  MortixRegistryIndex,
  RegistryAppEntry,
} from './types.js'

const APP_ID_RE = /^[a-z0-9][a-z0-9-]{1,48}$/
const ALLOWED_PERMISSIONS = new Set<MortixPermission>(['storage', 'notify', 'sync'])
const ALLOWED_VISIBILITIES = new Set<MortixAppVisibility>(['public', 'protected', 'private'])

export function isValidAppId(id: string): boolean {
  return typeof id === 'string' && APP_ID_RE.test(id)
}

export function isSafeRelativePath(p: string): boolean {
  if (typeof p !== 'string') return false
  const trimmed = p.trim()
  if (!trimmed || trimmed !== p) return false
  if (trimmed.startsWith('/') || trimmed.includes('\\')) return false
  if (trimmed.includes(':') || trimmed.includes('?') || trimmed.includes('#')) return false
  // Check control chars without regex control-range lint surprises
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed.charCodeAt(i) < 32) return false
  }
  const segments = trimmed.split('/')
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') return false
  }
  return true
}

export function isZipUrl(input: string): boolean {
  const raw = input.trim()
  if (!raw) return false
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return false
    }
    return url.pathname.toLowerCase().endsWith('.zip')
  } catch {
    return false
  }
}

export function normalizeManifestUrl(input: string): string {
  const raw = input.trim()
  if (!raw) {
    throw new Error('请输入有效的远程应用 URL')
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`无效的 URL 格式：${raw}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`仅支持 http 或 https 协议：${url.protocol}`)
  }
  const lowerPath = url.pathname.toLowerCase()
  if (!lowerPath.endsWith('.json') && !lowerPath.endsWith('.zip')) {
    const basePath = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`
    url.pathname = `${basePath}${MORTIX_DEFAULT_MANIFEST_FILE}`
  }
  url.hash = ''
  return url.toString()
}

export function resolveRelativeUrl(baseManifestUrl: string, relPath: string): string {
  if (!isSafeRelativePath(relPath)) {
    throw new Error(`不安全的资源相对路径：${relPath}`)
  }
  return new URL(relPath, baseManifestUrl).toString()
}

function normalizeUrlMaybeRelative(baseUrl: string | undefined, value: string): string {
  const trimmed = value.trim()
  if (!trimmed) {
    throw new Error('URL 不能为空')
  }
  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = new URL(trimmed)
    return parsed.toString()
  }
  if (baseUrl) {
    return new URL(trimmed, baseUrl).toString()
  }
  throw new Error(`需要完整 http/https URL：${trimmed}`)
}

export function validateAppManifest(raw: unknown): MortixAppManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('应用清单格式无效：根节点必须是 JSON 对象')
  }
  const obj = raw as Record<string, unknown>

  if (obj.schemaVersion !== 1) {
    throw new Error(`不支持的清单 schemaVersion：${String(obj.schemaVersion)}（仅支持 1）`)
  }
  if (typeof obj.id !== 'string' || !isValidAppId(obj.id)) {
    throw new Error(
      `无效的 app id："${String(obj.id ?? '')}"（需 2~49 位小写字母、数字或连字符，且以字母或数字开头）`,
    )
  }
  if (typeof obj.name !== 'string' || !obj.name.trim()) {
    throw new Error('应用清单缺少有效的 name 字段')
  }
  if (typeof obj.version !== 'string' || !obj.version.trim()) {
    throw new Error('应用清单缺少有效的 version 字段')
  }
  if (typeof obj.description !== 'string') {
    throw new Error('应用清单缺少有效的 description 字段')
  }

  const entry =
    obj.entry === undefined
      ? 'index.html'
      : typeof obj.entry === 'string'
        ? obj.entry.trim()
        : ''
  if (!isSafeRelativePath(entry)) {
    throw new Error(`无效的入口文件 entry：${String(obj.entry)}`)
  }

  if (!Array.isArray(obj.icons) || obj.icons.length === 0) {
    throw new Error('应用清单必须至少提供一个 icon')
  }
  const icons: MortixAppIcon[] = obj.icons.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw new Error(`icons[${idx}] 格式无效`)
    }
    const iconObj = item as Record<string, unknown>
    if (typeof iconObj.src !== 'string' || !isSafeRelativePath(iconObj.src)) {
      throw new Error(`icons[${idx}].src 不是安全的相对路径`)
    }
    if (typeof iconObj.sizes !== 'string' || !iconObj.sizes.trim()) {
      throw new Error(`icons[${idx}].sizes 不能为空`)
    }
    const icon: MortixAppIcon = {
      src: iconObj.src,
      sizes: iconObj.sizes.trim(),
    }
    if (typeof iconObj.type === 'string' && iconObj.type.trim()) {
      icon.type = iconObj.type.trim()
    }
    if (typeof iconObj.purpose === 'string' && iconObj.purpose.trim()) {
      icon.purpose = iconObj.purpose.trim() as MortixAppIcon['purpose']
    }
    return icon
  })

  if (!Array.isArray(obj.files) || obj.files.length === 0) {
    throw new Error('应用清单必须包含非空的 files 资源列表')
  }
  const fileSet = new Set<string>()
  for (const f of obj.files) {
    if (typeof f !== 'string' || !isSafeRelativePath(f)) {
      throw new Error(`files 包含不安全的路径：${String(f)}`)
    }
    fileSet.add(f)
  }
  if (!fileSet.has(entry)) {
    throw new Error(`入口文件 "${entry}" 必须包含在 files 列表中`)
  }
  for (const icon of icons) {
    if (!fileSet.has(icon.src)) {
      fileSet.add(icon.src)
    }
  }

  let tags: string[] | undefined
  if (obj.tags !== undefined) {
    if (!Array.isArray(obj.tags)) {
      throw new Error('tags 必须是字符串数组')
    }
    const seen = new Set<string>()
    tags = []
    for (const item of obj.tags) {
      if (typeof item !== 'string') {
        throw new Error('tags 中每一项必须是字符串')
      }
      const tag = item.trim()
      if (!tag || seen.has(tag)) continue
      seen.add(tag)
      tags.push(tag)
      if (tags.length >= 20) break
    }
  }

  if (obj.visibility !== undefined) {
    if (
      typeof obj.visibility !== 'string' ||
      !ALLOWED_VISIBILITIES.has(obj.visibility as MortixAppVisibility)
    ) {
      throw new Error('visibility 只能为 public、protected 或 private')
    }
  }

  let minHostVersion: string | undefined
  if (obj.minHostVersion !== undefined) {
    if (
      typeof obj.minHostVersion !== 'string' ||
      !parseSemver(obj.minHostVersion)
    ) {
      throw new Error(
        `minHostVersion 必须为有效的语义化版本号（如 0.3.2）：${String(obj.minHostVersion)}`,
      )
    }
    minHostVersion = obj.minHostVersion.trim()
  }
  if (obj.forceUpdate !== undefined && typeof obj.forceUpdate !== 'boolean') {
    throw new Error('forceUpdate 必须为布尔值')
  }

  let permissions: MortixPermission[] | undefined
  if (obj.permissions !== undefined) {
    if (!Array.isArray(obj.permissions)) {
      throw new Error('permissions 必须是字符串数组')
    }
    permissions = obj.permissions.map((perm) => {
      if (typeof perm !== 'string' || !ALLOWED_PERMISSIONS.has(perm as MortixPermission)) {
        throw new Error(`不支持的权限声明：${String(perm)}`)
      }
      return perm as MortixPermission
    })
  }

  const manifest: MortixAppManifest = {
    schemaVersion: 1,
    id: obj.id,
    name: obj.name.trim(),
    version: obj.version.trim(),
    description: obj.description.trim(),
    entry,
    icons,
    files: Array.from(fileSet),
  }

  if (typeof obj.shortName === 'string' && obj.shortName.trim()) {
    manifest.shortName = obj.shortName.trim()
  }
  if (typeof obj.author === 'string' && obj.author.trim()) {
    manifest.author = obj.author.trim()
  }
  if (typeof obj.themeColor === 'string' && obj.themeColor.trim()) {
    manifest.themeColor = obj.themeColor.trim()
  }
  if (typeof obj.backgroundColor === 'string' && obj.backgroundColor.trim()) {
    manifest.backgroundColor = obj.backgroundColor.trim()
  }
  if (tags !== undefined && tags.length > 0) {
    manifest.tags = tags
  }
  if (typeof obj.visibility === 'string') {
    manifest.visibility = obj.visibility as MortixAppVisibility
  }
  if (permissions) {
    manifest.permissions = permissions
  }
  if (minHostVersion) {
    manifest.minHostVersion = minHostVersion
  }
  if (obj.forceUpdate === true) {
    manifest.forceUpdate = true
  }

  return manifest
}

export function validateRegistryIndex(raw: unknown, registryUrl?: string): MortixRegistryIndex {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('商店索引格式无效：根节点必须是 JSON 对象')
  }
  const obj = raw as Record<string, unknown>
  if (obj.schemaVersion !== 1) {
    throw new Error(`不支持的商店索引 schemaVersion：${String(obj.schemaVersion)}`)
  }
  if (typeof obj.name !== 'string' || !obj.name.trim()) {
    throw new Error('商店索引缺少 name 字段')
  }
  if (typeof obj.updatedAt !== 'string' || !obj.updatedAt.trim()) {
    throw new Error('商店索引缺少 updatedAt 字段')
  }
  if (!Array.isArray(obj.apps)) {
    throw new Error('商店索引缺少 apps 数组')
  }

  const apps: RegistryAppEntry[] = obj.apps.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw new Error(`apps[${idx}] 格式无效`)
    }
    const entry = item as Record<string, unknown>
    if (typeof entry.id !== 'string' || !isValidAppId(entry.id)) {
      throw new Error(`apps[${idx}].id 无效`)
    }
    if (typeof entry.name !== 'string' || !entry.name.trim()) {
      throw new Error(`apps[${idx}].name 无效`)
    }
    if (typeof entry.version !== 'string' || !entry.version.trim()) {
      throw new Error(`apps[${idx}].version 无效`)
    }
    if (typeof entry.description !== 'string') {
      throw new Error(`apps[${idx}].description 无效`)
    }
    const hasManifestUrl = typeof entry.manifestUrl === 'string' && entry.manifestUrl.trim().length > 0
    const hasPackageUrl = typeof entry.packageUrl === 'string' && entry.packageUrl.trim().length > 0
    if (!hasManifestUrl && !hasPackageUrl) {
      throw new Error(`apps[${idx}].manifestUrl 无效`)
    }

    let resolvedPackageUrl: string | undefined
    if (hasPackageUrl) {
      const pkgParsed = new URL(normalizeUrlMaybeRelative(registryUrl, entry.packageUrl as string))
      pkgParsed.hash = ''
      resolvedPackageUrl = pkgParsed.toString()
    }

    const manifestUrl = hasManifestUrl
      ? normalizeManifestUrl(normalizeUrlMaybeRelative(registryUrl, entry.manifestUrl as string))
      : (resolvedPackageUrl as string)

    const result: RegistryAppEntry = {
      id: entry.id,
      name: entry.name.trim(),
      version: entry.version.trim(),
      description: entry.description.trim(),
      manifestUrl,
    }

    if (resolvedPackageUrl) {
      result.packageUrl = resolvedPackageUrl
    }
    if (
      typeof entry.packageSize === 'number' &&
      Number.isFinite(entry.packageSize) &&
      entry.packageSize >= 0
    ) {
      result.packageSize = Math.round(entry.packageSize)
    }

    if (typeof entry.shortName === 'string' && entry.shortName.trim()) {
      result.shortName = entry.shortName.trim()
    }
    if (typeof entry.author === 'string' && entry.author.trim()) {
      result.author = entry.author.trim()
    }
    if (typeof entry.iconUrl === 'string' && entry.iconUrl.trim()) {
      result.iconUrl = normalizeUrlMaybeRelative(registryUrl, entry.iconUrl)
    }
    if (Array.isArray(entry.tags)) {
      result.tags = entry.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
    }
    if (typeof entry.themeColor === 'string' && entry.themeColor.trim()) {
      result.themeColor = entry.themeColor.trim()
    }

    return result
  })

  const index: MortixRegistryIndex = {
    schemaVersion: 1,
    name: obj.name.trim(),
    updatedAt: obj.updatedAt.trim(),
    apps,
  }
  if (typeof obj.description === 'string' && obj.description.trim()) {
    index.description = obj.description.trim()
  }
  return index
}

const MIME_MAP: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  js: 'application/javascript; charset=utf-8',
  mjs: 'application/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  webmanifest: 'application/manifest+json; charset=utf-8',
  zip: 'application/zip',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  ico: 'image/x-icon',
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
  wasm: 'application/wasm',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
}

export function guessMimeType(filePath: string, headerContentType?: string | null): string {
  const cleanPath = filePath.split('?')[0]?.split('#')[0] ?? filePath
  const lastDot = cleanPath.lastIndexOf('.')
  const ext = lastDot >= 0 ? cleanPath.slice(lastDot + 1).toLowerCase() : ''
  if (ext && MIME_MAP[ext]) {
    return MIME_MAP[ext]
  }
  if (
    headerContentType &&
    headerContentType.trim() &&
    !headerContentType.toLowerCase().includes('application/octet-stream')
  ) {
    return headerContentType
  }
  return 'application/octet-stream'
}

export function escapeHtml(str: string): string {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}
