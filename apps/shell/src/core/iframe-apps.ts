import type { InstalledAppRecord, MortixAppManifest } from '@mortix/sdk'
import { getAppRouteBase } from './base-url.js'
import { getInstalledApp, putInstalledApp } from './db.js'
import { isIframeApp } from './app-mode.js'

export interface IframeAppInput {
  url: string
  name?: string
  description?: string
  iconUrl?: string
  openInNewWindow?: boolean
}

export interface InstallIframeAppResult {
  record: InstalledAppRecord
  created: boolean
}

export function normalizeIframeAppUrl(rawInput: string): URL {
  const raw = rawInput.trim()
  if (!raw) {
    throw new Error('请输入要嵌入的应用网址')
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`无效的网址格式：${raw}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`仅支持 http 或 https 网址：${url.protocol}`)
  }
  return url
}

function normalizeOptionalHttpUrl(rawInput: string | undefined, label: string): string | null {
  const raw = (rawInput ?? '').trim()
  if (!raw) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`${label}格式无效：${raw}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${label}仅支持 http 或 https：${url.protocol}`)
  }
  return url.toString()
}

function hashString(input: string): string {
  let hash = 2166136261
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36).padStart(7, '0')
}

export function createIframeAppId(url: URL): string {
  const hostSlug = url.hostname
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30)
    .replace(/-+$/g, '')
  return `web-${hostSlug || 'site'}-${hashString(url.toString())}`
}

export function deriveIframeAppName(url: URL): string {
  const host = url.hostname.replace(/^www\./i, '') || url.host
  return url.pathname && url.pathname !== '/'
    ? `${host}${url.pathname.replace(/\/$/, '')}`
    : host
}

export function buildIframeAppRecord(input: IframeAppInput, now = Date.now()): InstalledAppRecord {
  const url = normalizeIframeAppUrl(input.url)
  const id = createIframeAppId(url)
  const name = (input.name ?? '').trim() || deriveIframeAppName(url)
  const description =
    (input.description ?? '').trim() ||
    `在线网址应用（iframe 嵌入 ${url.origin}），需要联网访问，不支持离线缓存与安装到桌面。`
  const iconUrl =
    normalizeOptionalHttpUrl(input.iconUrl, '图标 URL') ?? `${url.origin}/favicon.ico`

  const manifest: MortixAppManifest = {
    schemaVersion: 1,
    id,
    name,
    version: 'online',
    description,
    themeColor: '#2563eb',
    entry: 'index.html',
    icons: [{ src: iconUrl, sizes: 'any' }],
    files: [],
    tags: ['在线网址'],
  }

  return {
    id,
    manifest,
    sourceUrl: url.toString(),
    sourceType: 'iframe',
    openInNewWindow: input.openInNewWindow === true,
    installedAt: now,
    updatedAt: now,
    totalBytes: 0,
  }
}

export async function installIframeApp(input: IframeAppInput): Promise<InstallIframeAppResult> {
  const record = buildIframeAppRecord(input)
  const existing = await getInstalledApp(record.id)
  if (existing && isIframeApp(existing)) {
    return { record: existing, created: false }
  }
  await putInstalledApp(record)
  return { record, created: true }
}

export async function updateIframeApp(
  appId: string,
  input: IframeAppInput,
  now = Date.now(),
): Promise<InstalledAppRecord> {
  const existing = await getInstalledApp(appId)
  if (!existing || !isIframeApp(existing)) {
    throw new Error('未找到该在线网址应用')
  }
  const url = normalizeIframeAppUrl(input.url)
  const nextId = createIframeAppId(url)
  if (nextId !== existing.id) {
    const conflict = await getInstalledApp(nextId)
    if (conflict) {
      throw new Error('该网址应用已存在')
    }
  }
  const name = (input.name ?? '').trim() || deriveIframeAppName(url)
  const description =
    (input.description ?? '').trim() ||
    `在线网址应用（iframe 嵌入 ${url.origin}），需要联网访问，不支持离线缓存与安装到桌面。`
  const iconUrl =
    normalizeOptionalHttpUrl(input.iconUrl, '图标 URL') ?? `${url.origin}/favicon.ico`
  const updated: InstalledAppRecord = {
    ...existing,
    manifest: {
      ...existing.manifest,
      name,
      description,
      icons: [{ src: iconUrl, sizes: 'any' }],
    },
    sourceUrl: url.toString(),
    openInNewWindow: input.openInNewWindow === true,
    updatedAt: now,
  }
  await putInstalledApp(updated)
  return updated
}

export async function setIframeAppOpenInNewWindow(
  appId: string,
  openInNewWindow: boolean,
): Promise<InstalledAppRecord> {
  const existing = await getInstalledApp(appId)
  if (!existing || !isIframeApp(existing)) {
    throw new Error('未找到该在线网址应用')
  }
  const updated: InstalledAppRecord = {
    ...existing,
    openInNewWindow,
  }
  await putInstalledApp(updated)
  return updated
}

export function getAppIconSrc(app: InstalledAppRecord): string | undefined {
  if (isIframeApp(app)) {
    const icon = app.manifest.icons[0]?.src
    return icon && /^https?:\/\//i.test(icon) ? icon : undefined
  }
  const first = app.manifest.icons[0]?.src ?? app.generatedIcons?.icon192
  return first ? `${getAppRouteBase(app.id)}${first}` : undefined
}
