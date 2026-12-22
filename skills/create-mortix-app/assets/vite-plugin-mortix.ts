import fs from 'node:fs/promises'
import path from 'node:path'
import type { Plugin, ResolvedConfig } from 'vite'

export type MortixPermission = 'storage' | 'notify'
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
  minHostVersion?: string
  forceUpdate?: boolean
  entry: string
  icons: MortixAppIcon[]
  files: string[]
  permissions?: MortixPermission[]
}

export interface MortixAppPluginOptions {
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
  minHostVersion?: string
  forceUpdate?: boolean
  entry?: string
  icons: MortixAppIcon[]
  permissions?: MortixPermission[]
}

const MORTIX_DEFAULT_MANIFEST_FILE = 'mortix-manifest.json'
const APP_ID_RE = /^[a-z0-9][a-z0-9-]{1,48}$/
const ALLOWED_PERMISSIONS = new Set<MortixPermission>(['storage', 'notify'])
const ALLOWED_VISIBILITIES = new Set<MortixAppVisibility>(['public', 'protected', 'private'])
const RESERVED_FILES = new Set([
  'manifest.webmanifest',
  '_mortix_pwa_helper.js',
  '_mortix_app_meta.json',
  '_mortix_icon_192.png',
  '_mortix_icon_512.png',
])

function isValidAppId(id: string): boolean {
  return typeof id === 'string' && APP_ID_RE.test(id)
}

function isSafeRelativePath(p: string): boolean {
  if (typeof p !== 'string') return false
  const trimmed = p.trim()
  if (!trimmed || trimmed !== p) return false
  if (trimmed.startsWith('/') || trimmed.includes('\\')) return false
  if (trimmed.includes(':') || trimmed.includes('?') || trimmed.includes('#')) return false
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed.charCodeAt(i) < 32) return false
  }
  const segments = trimmed.split('/')
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') return false
  }
  return true
}

function validateAppManifest(raw: unknown): MortixAppManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('[mortixAppPlugin] 应用清单格式无效：根节点必须是 JSON 对象')
  }
  const obj = raw as Record<string, unknown>

  if (obj.schemaVersion !== 1) {
    throw new Error(`[mortixAppPlugin] 不支持的清单 schemaVersion：${String(obj.schemaVersion)}（仅支持 1）`)
  }
  if (typeof obj.id !== 'string' || !isValidAppId(obj.id)) {
    throw new Error(
      `[mortixAppPlugin] 无效的 app id："${String(obj.id ?? '')}"（需 2~49 位小写字母、数字或连字符，且以字母或数字开头）`,
    )
  }
  if (typeof obj.name !== 'string' || !obj.name.trim()) {
    throw new Error('[mortixAppPlugin] 应用清单缺少有效的 name 字段')
  }
  if (typeof obj.version !== 'string' || !obj.version.trim()) {
    throw new Error('[mortixAppPlugin] 应用清单缺少有效的 version 字段')
  }
  if (typeof obj.description !== 'string') {
    throw new Error('[mortixAppPlugin] 应用清单缺少有效的 description 字段')
  }

  const entry =
    obj.entry === undefined
      ? 'index.html'
      : typeof obj.entry === 'string'
        ? obj.entry.trim()
        : ''
  if (!isSafeRelativePath(entry)) {
    throw new Error(`[mortixAppPlugin] 无效的入口文件 entry：${String(obj.entry)}`)
  }

  if (!Array.isArray(obj.icons) || obj.icons.length === 0) {
    throw new Error('[mortixAppPlugin] 应用清单必须至少提供一个 icon')
  }
  const icons: MortixAppIcon[] = obj.icons.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw new Error(`[mortixAppPlugin] icons[${idx}] 格式无效`)
    }
    const iconObj = item as Record<string, unknown>
    if (typeof iconObj.src !== 'string' || !isSafeRelativePath(iconObj.src)) {
      throw new Error(`[mortixAppPlugin] icons[${idx}].src 不是安全的相对路径`)
    }
    if (typeof iconObj.sizes !== 'string' || !iconObj.sizes.trim()) {
      throw new Error(`[mortixAppPlugin] icons[${idx}].sizes 不能为空`)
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
    throw new Error('[mortixAppPlugin] 应用清单必须包含非空的 files 资源列表')
  }
  const fileSet = new Set<string>()
  for (const f of obj.files) {
    if (typeof f !== 'string' || !isSafeRelativePath(f)) {
      throw new Error(`[mortixAppPlugin] files 包含不安全的路径：${String(f)}`)
    }
    if (RESERVED_FILES.has(f)) {
      throw new Error(`[mortixAppPlugin] files 包含 Mortix 保留虚拟文件名：${f}`)
    }
    fileSet.add(f)
  }
  if (!fileSet.has(entry)) {
    throw new Error(`[mortixAppPlugin] 入口文件 "${entry}" 必须包含在 files 列表中`)
  }
  for (const icon of icons) {
    if (!fileSet.has(icon.src)) {
      fileSet.add(icon.src)
    }
  }

  let tags: string[] | undefined
  if (obj.tags !== undefined) {
    if (!Array.isArray(obj.tags)) {
      throw new Error('[mortixAppPlugin] tags 必须是字符串数组')
    }
    const seen = new Set<string>()
    tags = []
    for (const item of obj.tags) {
      if (typeof item !== 'string') {
        throw new Error('[mortixAppPlugin] tags 中每一项必须是字符串')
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
      throw new Error('[mortixAppPlugin] visibility 只能为 public、protected 或 private')
    }
  }

  let minHostVersion: string | undefined
  if (obj.minHostVersion !== undefined) {
    if (
      typeof obj.minHostVersion !== 'string' ||
      !/^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(obj.minHostVersion.trim())
    ) {
      throw new Error('[mortixAppPlugin] minHostVersion 必须为有效的语义化版本号（如 0.3.2）')
    }
    minHostVersion = obj.minHostVersion.trim()
  }
  if (obj.forceUpdate !== undefined && typeof obj.forceUpdate !== 'boolean') {
    throw new Error('[mortixAppPlugin] forceUpdate 必须为布尔值')
  }

  let permissions: MortixPermission[] | undefined
  if (obj.permissions !== undefined) {
    if (!Array.isArray(obj.permissions)) {
      throw new Error('[mortixAppPlugin] permissions 必须是字符串数组')
    }
    permissions = obj.permissions.map((perm) => {
      if (typeof perm !== 'string' || !ALLOWED_PERMISSIONS.has(perm as MortixPermission)) {
        throw new Error(`[mortixAppPlugin] 不支持的权限声明：${String(perm)}`)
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

async function collectFiles(dir: string, rootDir: string, acc: string[] = []): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      await collectFiles(fullPath, rootDir, acc)
    } else if (entry.isFile()) {
      const rel = path.relative(rootDir, fullPath).split(path.sep).join('/')
      if (
        rel === MORTIX_DEFAULT_MANIFEST_FILE ||
        rel.endsWith('.map') ||
        path.basename(rel) === '.DS_Store'
      ) {
        continue
      }
      acc.push(rel)
    }
  }
  return acc
}

export function mortixAppPlugin(options: MortixAppPluginOptions): Plugin {
  let resolvedConfig: ResolvedConfig | null = null

  return {
    name: 'mortix-app-manifest',
    apply: 'build',
    configResolved(config) {
      resolvedConfig = config
      if (config.base !== './' && !config.base.startsWith('./')) {
        console.warn(
          `[mortixAppPlugin] Warning: Vite "base" is "${config.base}". Set \`base: './'\` in vite.config.ts so assets load cleanly under /p/<appId>/.`,
        )
      }
    },
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        return html.replace(/ crossorigin(?=[ >])/g, '')
      },
    },
    async closeBundle() {
      if (!resolvedConfig) {
        throw new Error('[mortixAppPlugin] configResolved was not called')
      }
      if (!isValidAppId(options.id)) {
        throw new Error(`[mortixAppPlugin] Invalid app id: "${options.id}"`)
      }

      const outDir = path.resolve(resolvedConfig.root, resolvedConfig.build.outDir)
      const entry = options.entry ?? 'index.html'
      if (!isSafeRelativePath(entry)) {
        throw new Error(`[mortixAppPlugin] Invalid entry path: "${entry}"`)
      }

      const files = (await collectFiles(outDir, outDir)).sort()
      for (const rel of files) {
        if (RESERVED_FILES.has(rel)) {
          throw new Error(
            `[mortixAppPlugin] Build output contains Mortix reserved virtual file "${rel}". Please rename or remove it.`,
          )
        }
      }

      if (!files.includes(entry)) {
        throw new Error(`[mortixAppPlugin] Entry file "${entry}" not found in build output "${outDir}"`)
      }

      for (const icon of options.icons) {
        if (!isSafeRelativePath(icon.src)) {
          throw new Error(`[mortixAppPlugin] Invalid icon path: "${icon.src}"`)
        }
        if (!files.includes(icon.src)) {
          throw new Error(`[mortixAppPlugin] Icon file "${icon.src}" not found in build output "${outDir}"`)
        }
      }

      const rawManifest: MortixAppManifest = {
        schemaVersion: 1,
        id: options.id,
        name: options.name,
        shortName: options.shortName,
        version: options.version,
        description: options.description,
        author: options.author,
        themeColor: options.themeColor,
        backgroundColor: options.backgroundColor,
        tags: options.tags,
        visibility: options.visibility,
        minHostVersion: options.minHostVersion,
        forceUpdate: options.forceUpdate,
        entry,
        icons: options.icons,
        files,
        permissions: options.permissions,
      }

      const validated = validateAppManifest(rawManifest)
      const manifestOutPath = path.join(outDir, MORTIX_DEFAULT_MANIFEST_FILE)
      await fs.writeFile(manifestOutPath, `${JSON.stringify(validated, null, 2)}\n`, 'utf8')
    },
  }
}
