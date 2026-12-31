import { unzipSync, zipSync } from 'fflate'
import {
  isValidAppId,
  validateAppManifest,
  type MortixAppManifest,
} from '@mortix/sdk'
import type { AppVisibility, AuthUser, Env } from './types.js'
import {
  HttpError,
  jsonResponse,
  randomId,
  readJson,
  resolveRequestOrigin,
  safeJsonParse,
  sha256HexFromBytes,
} from './utils.js'
import { getOptionalUser } from './auth.js'

const MAX_PACKAGE_BYTES = 50 * 1024 * 1024
const MANIFEST_FILE_NAME = 'mortix-manifest.json'

interface AppJoinedRow {
  id: string
  visibility: AppVisibility
  force_update: number
  tags_json: string
  created_at: number
  updated_at: number
  created_by: string | null
  version_id: string
  version: string
  manifest_json: string
  package_key: string
  package_size: number
  package_sha256: string
  icon_key: string | null
  icon_content_type: string | null
  version_created_at: number
}

interface AccessInfo {
  canSee: boolean
  canInstall: boolean
  granted: boolean
  grantRequired: boolean
  reason?: string
}

function parseVisibility(raw: unknown, fallback: AppVisibility = 'protected'): AppVisibility {
  if (raw === undefined || raw === null || raw === '') return fallback
  if (raw === 'public' || raw === 'protected' || raw === 'private') return raw
  throw new HttpError(400, 'visibility 只能为 public、protected 或 private', 'invalid_visibility')
}

function parseForceUpdate(raw: unknown, fallback = false): boolean {
  if (raw === undefined || raw === null || raw === '') return fallback
  if (typeof raw === 'boolean') return raw
  if (typeof raw === 'string') {
    const value = raw.trim().toLowerCase()
    if (value === 'true' || value === '1' || value === 'on') return true
    if (value === 'false' || value === '0' || value === 'off') return false
  }
  throw new HttpError(400, 'forceUpdate 必须为布尔值', 'invalid_force_update')
}

function manifestJsonWithForceUpdate(manifestJson: string, forceUpdate: boolean): string {
  const manifest = safeJsonParse<Record<string, unknown> | null>(manifestJson, null)
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return manifestJson
  if (forceUpdate) {
    manifest.forceUpdate = true
  } else {
    delete manifest.forceUpdate
  }
  return JSON.stringify(manifest)
}

function manifestDeclaresForceUpdate(manifestJson: string): boolean {
  const manifest = safeJsonParse<Record<string, unknown> | null>(manifestJson, null)
  return manifest?.forceUpdate === true
}

function normalizeTags(values: unknown[]): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    if (typeof value !== 'string') continue
    const tag = value.trim()
    if (!tag || seen.has(tag)) continue
    seen.add(tag)
    result.push(tag)
    if (result.length >= 20) break
  }
  return result
}

function parseTags(raw: unknown): string[] {
  if (raw === undefined || raw === null || raw === '') return []
  if (Array.isArray(raw)) {
    return normalizeTags(raw)
  }
  if (typeof raw !== 'string') return []
  const trimmed = raw.trim()
  if (!trimmed) return []
  if (trimmed.startsWith('[')) {
    const parsed = safeJsonParse<unknown>(trimmed, [])
    if (Array.isArray(parsed)) return normalizeTags(parsed)
  }
  return normalizeTags(trimmed.split(/[,，]/g))
}

function mergeTags(...sources: unknown[]): string[] {
  const all: unknown[] = []
  for (const source of sources) {
    if (Array.isArray(source)) {
      all.push(...source)
    }
  }
  return normalizeTags(all)
}

function contentTypeForExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case 'png':
      return 'image/png'
    case 'svg':
      return 'image/svg+xml'
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg'
    case 'webp':
      return 'image/webp'
    case 'ico':
      return 'image/x-icon'
    case 'gif':
      return 'image/gif'
    default:
      return 'application/octet-stream'
  }
}

function normalizeZipPath(name: string): string {
  return name.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '')
}

function findManifestEntry(files: Map<string, Uint8Array>): { manifestPath: string; basePrefix: string } {
  const candidates = Array.from(files.keys())
    .filter((name) => name === MANIFEST_FILE_NAME || name.endsWith(`/${MANIFEST_FILE_NAME}`))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
  const manifestPath = candidates[0]
  if (!manifestPath) {
    throw new HttpError(400, `应用包中缺少 ${MANIFEST_FILE_NAME}`, 'manifest_missing')
  }
  const basePrefix = manifestPath.slice(0, manifestPath.length - MANIFEST_FILE_NAME.length)
  return { manifestPath, basePrefix }
}

export function computeAccess(
  app: { id: string; visibility: AppVisibility },
  user: AuthUser | null,
  grantedAppIds: Set<string>,
): AccessInfo {
  if (user?.role === 'admin' || user?.role === 'installer') {
    return { canSee: true, canInstall: true, granted: true, grantRequired: false }
  }
  const granted = grantedAppIds.has(app.id)
  if (app.visibility === 'public') {
    return { canSee: true, canInstall: true, granted, grantRequired: false }
  }
  if (app.visibility === 'protected') {
    if (!user) {
      return {
        canSee: true,
        canInstall: false,
        granted: false,
        grantRequired: true,
        reason: '登录并获得管理员授权后才能安装该应用',
      }
    }
    return {
      canSee: true,
      canInstall: granted,
      granted,
      grantRequired: !granted,
      reason: granted ? undefined : '该应用需要管理员授权后才能安装',
    }
  }
  // private
  return {
    canSee: granted,
    canInstall: granted,
    granted,
    grantRequired: !granted,
    reason: granted ? undefined : '该应用仅对已授权用户可见',
  }
}

function buildAppView(
  row: AppJoinedRow,
  request: Request,
  access: AccessInfo,
): Record<string, unknown> {
  const manifest = safeJsonParse<MortixAppManifest | null>(row.manifest_json, null)
  const origin = resolveRequestOrigin(request)
  const base = `${origin}/api/apps/${encodeURIComponent(row.id)}`
  const iconUrl = row.icon_key
    ? `${base}/icon?v=${encodeURIComponent(row.version)}`
    : manifest?.icons?.[0]
      ? `${base}/icon?v=${encodeURIComponent(row.version)}`
      : null
  return {
    id: row.id,
    name: manifest?.name ?? row.id,
    shortName: manifest?.shortName,
    version: row.version,
    description: manifest?.description ?? '',
    author: manifest?.author,
    themeColor: manifest?.themeColor,
    minHostVersion: manifest?.minHostVersion,
    forceUpdate: row.force_update === 1,
    visibility: row.visibility,
    tags: safeJsonParse<string[]>(row.tags_json, []),
    iconUrl,
    manifestUrl: `${base}/${MANIFEST_FILE_NAME}`,
    packageUrl: `${base}/package.zip`,
    packageSize: row.package_size,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    publishedAt: row.version_created_at,
    access,
  }
}

const APP_JOIN_SQL = `
  SELECT a.id, a.visibility, a.force_update, a.tags_json, a.created_at, a.updated_at, a.created_by,
         v.id AS version_id, v.version, v.manifest_json, v.package_key, v.package_size,
         v.package_sha256, v.icon_key, v.icon_content_type, v.created_at AS version_created_at
  FROM apps a
  JOIN app_versions v ON v.app_id = a.id AND v.is_current = 1
`

export async function loadGrantedAppIds(env: Env, userId: string): Promise<Set<string>> {
  const res = await env.DB.prepare('SELECT app_id FROM app_grants WHERE user_id = ?')
    .bind(userId)
    .all<{ app_id: string }>()
  return new Set((res.results ?? []).map((r) => r.app_id))
}

async function loadAppJoined(env: Env, appId: string): Promise<AppJoinedRow | null> {
  if (!isValidAppId(appId)) return null
  return env.DB.prepare(`${APP_JOIN_SQL} WHERE a.id = ?`).bind(appId).first<AppJoinedRow>()
}

async function listAppsJoined(env: Env): Promise<AppJoinedRow[]> {
  const res = await env.DB.prepare(`${APP_JOIN_SQL} ORDER BY a.updated_at DESC`).all<AppJoinedRow>()
  return res.results ?? []
}

export async function handlePublicListApps(request: Request, env: Env): Promise<Response> {
  const user = await getOptionalUser(request, env)
  const granted = user ? await loadGrantedAppIds(env, user.id) : new Set<string>()
  const rows = await listAppsJoined(env)
  const apps = rows
    .map((row) => {
      const access = computeAccess({ id: row.id, visibility: row.visibility }, user, granted)
      return { row, access }
    })
    .filter((item) => item.access.canSee)
    .map((item) => buildAppView(item.row, request, item.access))

  return jsonResponse({ ok: true, apps, authenticated: Boolean(user) })
}

export async function handlePublicGetApp(
  request: Request,
  env: Env,
  appId: string,
): Promise<Response> {
  const user = await getOptionalUser(request, env)
  const row = await loadAppJoined(env, appId)
  if (!row) throw new HttpError(404, '应用不存在', 'app_not_found')
  const granted = user ? await loadGrantedAppIds(env, user.id) : new Set<string>()
  const access = computeAccess({ id: row.id, visibility: row.visibility }, user, granted)
  if (!access.canSee) throw new HttpError(404, '应用不存在或无权访问', 'app_not_found')
  return jsonResponse({ ok: true, app: buildAppView(row, request, access) })
}

export async function handlePublicGetManifest(
  request: Request,
  env: Env,
  appId: string,
): Promise<Response> {
  const user = await getOptionalUser(request, env)
  const row = await loadAppJoined(env, appId)
  if (!row) throw new HttpError(404, '应用不存在', 'app_not_found')
  const granted = user ? await loadGrantedAppIds(env, user.id) : new Set<string>()
  const access = computeAccess({ id: row.id, visibility: row.visibility }, user, granted)
  if (!access.canSee) throw new HttpError(404, '应用不存在或无权访问', 'app_not_found')
  return new Response(manifestJsonWithForceUpdate(row.manifest_json, row.force_update === 1), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

export async function handlePublicGetPackage(
  request: Request,
  env: Env,
  appId: string,
): Promise<Response> {
  const user = await getOptionalUser(request, env)
  const row = await loadAppJoined(env, appId)
  if (!row) throw new HttpError(404, '应用不存在', 'app_not_found')
  const granted = user ? await loadGrantedAppIds(env, user.id) : new Set<string>()
  const access = computeAccess({ id: row.id, visibility: row.visibility }, user, granted)
  if (!access.canSee) throw new HttpError(404, '应用不存在或无权访问', 'app_not_found')
  if (!access.canInstall) {
    throw new HttpError(403, access.reason ?? '该应用需要管理员授权后才能安装', 'grant_required')
  }
  if (!env.APP_BUCKET) {
    throw new HttpError(500, '服务端未配置 R2 应用包存储', 'r2_not_configured')
  }
  const object = await env.APP_BUCKET.get(row.package_key)
  if (!object) throw new HttpError(404, '应用安装包不存在', 'package_not_found')

  const forceUpdate = row.force_update === 1
  const shouldPatchManifest = forceUpdate || manifestDeclaresForceUpdate(row.manifest_json)
  let body: ReadableStream | Uint8Array = object.body
  let contentLength = object.size

  if (shouldPatchManifest) {
    const rawZip = new Uint8Array(await object.arrayBuffer())
    const entries = unzipSync(rawZip)
    const manifestEntry = Object.keys(entries).find((name) => {
      const normalized = normalizeZipPath(name)
      return normalized === MANIFEST_FILE_NAME || normalized.endsWith(`/${MANIFEST_FILE_NAME}`)
    })
    if (manifestEntry) {
      const manifestBytes = entries[manifestEntry]!
      const manifestText = new TextDecoder().decode(manifestBytes)
      const patchedText = manifestJsonWithForceUpdate(manifestText, forceUpdate)
      if (patchedText !== manifestText) {
        const encoded = new TextEncoder().encode(patchedText)
        const manifestOut = new Uint8Array(encoded.byteLength)
        manifestOut.set(encoded)
        entries[manifestEntry] = manifestOut
        const patchedZip = zipSync(entries)
        body = patchedZip
        contentLength = patchedZip.byteLength
      }
    }
  }

  const headers = new Headers()
  headers.set('Content-Type', 'application/zip')
  const safeVersion = row.version.replace(/[^a-zA-Z0-9._-]/g, '_')
  headers.set('Content-Disposition', `attachment; filename="${row.id}-${safeVersion}.zip"`)
  headers.set('Content-Length', String(contentLength))
  headers.set('Cache-Control', 'no-store')
  headers.set('X-Content-Type-Options', 'nosniff')
  if (!shouldPatchManifest && object.httpEtag) headers.set('ETag', object.httpEtag)
  return new Response(body, { status: 200, headers })
}

export async function handlePublicGetIcon(
  request: Request,
  env: Env,
  appId: string,
): Promise<Response> {
  const user = await getOptionalUser(request, env)
  const row = await loadAppJoined(env, appId)
  if (!row) throw new HttpError(404, '应用不存在', 'app_not_found')
  const granted = user ? await loadGrantedAppIds(env, user.id) : new Set<string>()
  const access = computeAccess({ id: row.id, visibility: row.visibility }, user, granted)
  if (!access.canSee) throw new HttpError(404, '应用不存在或无权访问', 'app_not_found')
  if (!env.APP_BUCKET) throw new HttpError(500, '服务端未配置 R2 应用包存储', 'r2_not_configured')
  if (!row.icon_key) throw new HttpError(404, '该应用未提供图标', 'icon_not_found')

  const object = await env.APP_BUCKET.get(row.icon_key)
  if (!object) throw new HttpError(404, '图标不存在', 'icon_not_found')
  const headers = new Headers()
  headers.set('Content-Type', row.icon_content_type || 'application/octet-stream')
  headers.set('Content-Length', String(object.size))
  headers.set('Cache-Control', row.visibility === 'public' ? 'public, max-age=3600' : 'private, no-store')
  headers.set('X-Content-Type-Options', 'nosniff')
  return new Response(object.body, { status: 200, headers })
}

export async function handleAdminListApps(request: Request, env: Env): Promise<Response> {
  const rows = await listAppsJoined(env)
  const grantsRes = await env.DB.prepare('SELECT user_id, app_id FROM app_grants').all<{
    user_id: string
    app_id: string
  }>()
  const grantsByApp = new Map<string, string[]>()
  for (const grant of grantsRes.results ?? []) {
    const list = grantsByApp.get(grant.app_id) ?? []
    list.push(grant.user_id)
    grantsByApp.set(grant.app_id, list)
  }
  const apps = rows.map((row) => ({
    ...buildAppView(row, request, {
      canSee: true,
      canInstall: true,
      granted: true,
      grantRequired: false,
    }),
    grantedUserIds: (grantsByApp.get(row.id) ?? []).sort(),
  }))
  return jsonResponse({ ok: true, apps })
}

export interface UploadAppOptions {
  expectedAppId?: string
  restrictOwnership?: boolean
}

export async function handleAdminUploadApp(request: Request, env: Env, actor: AuthUser): Promise<Response> {
  return uploadAppPackage(request, env, actor)
}

export async function handleDeployUploadApp(
  request: Request,
  env: Env,
  actor: AuthUser,
  appId?: string,
): Promise<Response> {
  return uploadAppPackage(request, env, actor, {
    expectedAppId: appId,
    restrictOwnership: actor.role !== 'admin',
  })
}

export async function uploadAppPackage(
  request: Request,
  env: Env,
  actor: AuthUser,
  options: UploadAppOptions = {},
): Promise<Response> {
  if (!env.APP_BUCKET) {
    throw new HttpError(500, '服务端未配置 R2 应用包存储（APP_BUCKET）', 'r2_not_configured')
  }

  const contentType = request.headers.get('Content-Type') ?? ''
  if (!contentType.toLowerCase().includes('multipart/form-data')) {
    throw new HttpError(400, '请使用 multipart/form-data 上传应用包', 'invalid_content_type')
  }

  let form: FormData
  try {
    form = await request.formData()
  } catch {
    throw new HttpError(400, '解析上传表单失败', 'invalid_form_data')
  }

  const fileEntry = form.get('package') as unknown as File | string | null
  if (!fileEntry || typeof fileEntry === 'string') {
    throw new HttpError(400, '缺少应用包文件字段 package', 'package_missing')
  }
  const fileSize = typeof fileEntry.size === 'number' ? fileEntry.size : 0
  if (fileSize <= 0) throw new HttpError(400, '应用包为空', 'package_empty')
  if (fileSize > MAX_PACKAGE_BYTES) {
    throw new HttpError(413, `应用包过大（最大 ${Math.round(MAX_PACKAGE_BYTES / (1024 * 1024))} MB）`, 'package_too_large')
  }

  const zipBytes = new Uint8Array(await fileEntry.arrayBuffer())
  let unzipped: Record<string, Uint8Array>
  try {
    unzipped = unzipSync(zipBytes)
  } catch {
    throw new HttpError(400, '应用包不是有效的 ZIP 文件', 'invalid_zip')
  }

  const files = new Map<string, Uint8Array>()
  for (const [rawName, data] of Object.entries(unzipped)) {
    if (rawName.endsWith('/')) continue
    const name = normalizeZipPath(rawName)
    if (!name || name.includes('..')) continue
    files.set(name, data)
  }

  const { manifestPath, basePrefix } = findManifestEntry(files)
  const manifestBytes = files.get(manifestPath)
  if (!manifestBytes) throw new HttpError(400, '无法读取应用清单', 'manifest_missing')

  let manifestRaw: unknown
  try {
    manifestRaw = JSON.parse(new TextDecoder('utf-8').decode(manifestBytes))
  } catch {
    throw new HttpError(400, 'mortix-manifest.json 不是有效的 JSON', 'invalid_manifest')
  }

  let manifest: MortixAppManifest
  try {
    manifest = validateAppManifest(manifestRaw)
  } catch (err) {
    throw new HttpError(400, err instanceof Error ? err.message : '应用清单校验失败', 'invalid_manifest')
  }
  // 强制更新由管理端按应用配置，忽略应用包清单里自带的 forceUpdate 声明
  if (manifest.forceUpdate !== undefined) {
    delete manifest.forceUpdate
  }
  let storedZipBytes = zipBytes
  if (
    manifestRaw &&
    typeof manifestRaw === 'object' &&
    !Array.isArray(manifestRaw) &&
    Object.prototype.hasOwnProperty.call(manifestRaw, 'forceUpdate')
  ) {
    const normalizedEntries: Record<string, Uint8Array> = {}
    for (const [name, data] of files) {
      normalizedEntries[name] = data
    }
    const encoded = new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`)
    const manifestOut = new Uint8Array(encoded.byteLength)
    manifestOut.set(encoded)
    normalizedEntries[manifestPath] = manifestOut
    storedZipBytes = zipSync(normalizedEntries)
  }

  const missingFiles = manifest.files.filter((rel) => !files.has(`${basePrefix}${rel}`))
  if (missingFiles.length > 0) {
    throw new HttpError(
      400,
      `应用包缺少清单声明的资源文件：${missingFiles.slice(0, 5).join(', ')}${missingFiles.length > 5 ? ' 等' : ''}`,
      'package_incomplete',
    )
  }

  const formAppId = form.get('appId')
  const expectedAppId =
    options.expectedAppId ??
    (typeof formAppId === 'string' && formAppId.trim() ? formAppId.trim() : undefined)
  if (expectedAppId && manifest.id !== expectedAppId) {
    throw new HttpError(
      400,
      `应用包 ID（${manifest.id}）与目标应用（${expectedAppId}）不一致`,
      'app_id_mismatch',
    )
  }

  const existingApp = await env.DB.prepare(
    'SELECT id, visibility, force_update, tags_json, created_by FROM apps WHERE id = ?',
  )
    .bind(manifest.id)
    .first<{
      id: string
      visibility: AppVisibility
      force_update: number
      tags_json: string
      created_by: string | null
    }>()

  if (existingApp && options.restrictOwnership && existingApp.created_by !== actor.id) {
    throw new HttpError(403, '只能更新由该用户创建的应用', 'app_not_owned')
  }

  const formVisibility = form.get('visibility')
  // 更新已有应用时沿用旧版本可见性，避免再次上传时误覆盖管理员已调整的可见性
  const visibility = existingApp
    ? existingApp.visibility
    : parseVisibility(
        typeof formVisibility === 'string' && formVisibility
          ? formVisibility
          : manifest.visibility,
        'protected',
      )
  const existingTags = existingApp ? parseTags(safeJsonParse<unknown>(existingApp.tags_json, [])) : []
  const formTags = form.get('tags')
  const extraFormTags =
    typeof formTags === 'string' && formTags.trim() ? parseTags(formTags) : []
  // 自动读取应用包内清单的 tags，并与旧版本标签及上传时填写的补充标签合并
  const tags = mergeTags(existingTags, manifest.tags ?? [], extraFormTags)
  const forceUpdate = parseForceUpdate(
    form.get('forceUpdate'),
    existingApp ? existingApp.force_update === 1 : false,
  )

  const sha256 = await sha256HexFromBytes(storedZipBytes)
  const storedFileSize = storedZipBytes.byteLength
  const now = Date.now()
  const versionId = randomId('ver')
  const packageKey = `app-packages/${manifest.id}/${manifest.version}/${sha256.slice(0, 12)}-${now}.zip`

  let iconKey: string | null = null
  let iconContentType: string | null = null
  const primaryIcon = manifest.icons.find((icon) => icon.src.toLowerCase().endsWith('.png')) ?? manifest.icons[0]
  if (primaryIcon) {
    const iconBytes = files.get(`${basePrefix}${primaryIcon.src}`)
    if (iconBytes && iconBytes.byteLength > 0) {
      const dotIdx = primaryIcon.src.lastIndexOf('.')
      const ext = dotIdx >= 0 ? primaryIcon.src.slice(dotIdx + 1).toLowerCase() : 'png'
      iconContentType = contentTypeForExt(ext)
      iconKey = `app-packages/${manifest.id}/${manifest.version}/icon-${sha256.slice(0, 12)}.${ext}`
      await env.APP_BUCKET.put(iconKey, iconBytes, {
        httpMetadata: { contentType: iconContentType },
      })
    }
  }

  const oldVersions = await env.DB.prepare(
    'SELECT id, package_key, icon_key FROM app_versions WHERE app_id = ? AND is_current = 1',
  )
    .bind(manifest.id)
    .all<{ id: string; package_key: string; icon_key: string | null }>()

  try {
    await env.APP_BUCKET.put(packageKey, storedZipBytes, {
      httpMetadata: { contentType: 'application/zip' },
      customMetadata: {
        appId: manifest.id,
        version: manifest.version,
        sha256,
      },
    })
  } catch (err) {
    if (iconKey) {
      await env.APP_BUCKET.delete(iconKey).catch(() => undefined)
    }
    throw new HttpError(500, `保存应用包失败：${err instanceof Error ? err.message : '未知错误'}`, 'storage_error')
  }

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO apps (id, visibility, force_update, tags_json, created_at, updated_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         visibility = excluded.visibility,
         force_update = excluded.force_update,
         tags_json = excluded.tags_json,
         updated_at = excluded.updated_at`,
    ).bind(manifest.id, visibility, forceUpdate ? 1 : 0, JSON.stringify(tags), now, now, actor.id),
    // 当前只保留最新版本：移除旧版本记录，表结构仍保留 version / is_current 以支持未来多版本
    env.DB.prepare('DELETE FROM app_versions WHERE app_id = ?').bind(manifest.id),
    env.DB.prepare(
      `INSERT INTO app_versions
         (id, app_id, version, manifest_json, package_key, package_size, package_sha256,
          icon_key, icon_content_type, is_current, status, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'published', ?, ?)`,
    ).bind(
      versionId,
      manifest.id,
      manifest.version,
      JSON.stringify(manifest),
      packageKey,
      storedFileSize,
      sha256,
      iconKey,
      iconContentType,
      now,
      actor.id,
    ),
  ])

  // 只保留最新版本：清理旧版本的包对象（保留归档元数据，结构上预留未来多版本）
  for (const old of oldVersions.results ?? []) {
    if (old.package_key && old.package_key !== packageKey) {
      await env.APP_BUCKET.delete(old.package_key).catch(() => undefined)
    }
    if (old.icon_key && old.icon_key !== iconKey) {
      await env.APP_BUCKET.delete(old.icon_key).catch(() => undefined)
    }
  }

  const row = await loadAppJoined(env, manifest.id)
  if (!row) throw new HttpError(500, '保存应用后读取失败', 'internal_error')
  const view = buildAppView(row, request, {
    canSee: true,
    canInstall: true,
    granted: true,
    grantRequired: false,
  })
  return jsonResponse(
    { ok: true, app: view, created: !existingApp },
    { status: existingApp ? 200 : 201 },
  )
}

export async function handleAdminUpdateApp(
  request: Request,
  env: Env,
  appId: string,
): Promise<Response> {
  const existing = await env.DB.prepare('SELECT * FROM apps WHERE id = ?').bind(appId).first<{
    id: string
    visibility: AppVisibility
    force_update: number
    tags_json: string
  }>()
  if (!existing) throw new HttpError(404, '应用不存在', 'app_not_found')

  const body = await readJson<{ visibility?: unknown; tags?: unknown; forceUpdate?: unknown }>(request)
  const visibility = parseVisibility(body.visibility, existing.visibility)
  const tags = body.tags === undefined ? safeJsonParse<string[]>(existing.tags_json, []) : parseTags(body.tags)
  const forceUpdate = parseForceUpdate(body.forceUpdate, existing.force_update === 1)
  await env.DB.prepare(
    'UPDATE apps SET visibility = ?, tags_json = ?, force_update = ?, updated_at = ? WHERE id = ?',
  )
    .bind(visibility, JSON.stringify(tags), forceUpdate ? 1 : 0, Date.now(), appId)
    .run()

  const row = await loadAppJoined(env, appId)
  if (!row) throw new HttpError(404, '应用不存在', 'app_not_found')
  return jsonResponse({
    ok: true,
    app: buildAppView(row, request, {
      canSee: true,
      canInstall: true,
      granted: true,
      grantRequired: false,
    }),
  })
}

export async function handleAdminDeleteApp(env: Env, appId: string): Promise<Response> {
  const existing = await env.DB.prepare('SELECT id FROM apps WHERE id = ?').bind(appId).first<{ id: string }>()
  if (!existing) throw new HttpError(404, '应用不存在', 'app_not_found')

  const versions = await env.DB.prepare('SELECT package_key, icon_key FROM app_versions WHERE app_id = ?')
    .bind(appId)
    .all<{ package_key: string; icon_key: string | null }>()

  await env.DB.batch([
    env.DB.prepare('DELETE FROM app_grants WHERE app_id = ?').bind(appId),
    env.DB.prepare('DELETE FROM app_versions WHERE app_id = ?').bind(appId),
    env.DB.prepare('DELETE FROM apps WHERE id = ?').bind(appId),
  ])

  if (env.APP_BUCKET) {
    for (const version of versions.results ?? []) {
      await env.APP_BUCKET.delete(version.package_key).catch(() => undefined)
      if (version.icon_key) {
        await env.APP_BUCKET.delete(version.icon_key).catch(() => undefined)
      }
    }
  }

  return jsonResponse({ ok: true })
}
