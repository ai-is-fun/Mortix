#!/usr/bin/env node
import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

const APP_ID_RE = /^[a-z0-9][a-z0-9-]{1,48}$/
const ALLOWED_PERMISSIONS = new Set(['storage', 'notify'])
const ALLOWED_VISIBILITIES = new Set(['public', 'protected', 'private'])
const RESERVED_FILES = new Set([
  'manifest.webmanifest',
  '_mortix_pwa_helper.js',
  '_mortix_app_meta.json',
  '_mortix_icon_192.png',
  '_mortix_icon_512.png',
])
const IGNORED_FILES = new Set(['mortix-manifest.json', '.DS_Store', '_headers', '_redirects'])

function printHelp() {
  console.log(`Usage: node generate-manifest.mjs --dir <dist-dir> [options]

Generate a Mortix-compliant mortix-manifest.json for a built static sub-app directory.

Options:
  --dir <path>              Build output directory (required)
  --config <path>           JSON config file with manifest metadata
  --id <app-id>             Sub-app ID (/^[a-z0-9][a-z0-9-]{1,48}$/)
  --name <name>             Display name
  --short-name <name>       Short name for PWA home screen
  --version <ver>           Semver string (e.g. "0.1.0")
  --description <desc>      Brief description
  --author <author>         Author name
  --theme-color <hex>       Theme color (e.g. "#2563eb")
  --background-color <hex>  Splash background color (e.g. "#ffffff")
  --tags <list>             Comma-separated tags (e.g. "效率,笔记")
  --visibility <value>      Initial visibility: public | protected | private
  --min-host-version <ver>  Minimum required Mortix host version (semver, e.g. "0.3.2")
  --force-update            Mark this release as a forced update
  --entry <rel-path>        HTML entry relative path (default: "index.html")
  --permissions <list>      Comma-separated permissions ("storage,notify")
  --no-strip-crossorigin    Do not strip crossorigin attributes from entry HTML
  -h, --help                Show this help message
`)
}

function isValidAppId(id) {
  return typeof id === 'string' && APP_ID_RE.test(id)
}

function isSafeRelativePath(p) {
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

function parseArgs(argv) {
  const opts = {
    stripCrossorigin: true,
  }
  const valueFlags = new Map([
    ['--dir', 'dir'],
    ['--config', 'config'],
    ['--id', 'id'],
    ['--name', 'name'],
    ['--short-name', 'shortName'],
    ['--version', 'version'],
    ['--description', 'description'],
    ['--author', 'author'],
    ['--theme-color', 'themeColor'],
    ['--background-color', 'backgroundColor'],
    ['--tags', 'tags'],
    ['--visibility', 'visibility'],
    ['--min-host-version', 'minHostVersion'],
    ['--entry', 'entry'],
    ['--permissions', 'permissions'],
  ])

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      opts.help = true
      continue
    }
    if (arg === '--no-strip-crossorigin') {
      opts.stripCrossorigin = false
      continue
    }
    if (arg === '--force-update') {
      opts.forceUpdate = true
      continue
    }

    const eqIdx = arg.indexOf('=')
    const flag = eqIdx >= 0 ? arg.slice(0, eqIdx) : arg
    const mapped = valueFlags.get(flag)
    if (!mapped) {
      throw new Error(`Unknown option: ${arg}`)
    }
    let val
    if (eqIdx >= 0) {
      val = arg.slice(eqIdx + 1)
    } else {
      val = argv[++i]
      if (val === undefined) {
        throw new Error(`Missing value for option: ${flag}`)
      }
    }
    opts[mapped] = val
  }
  return opts
}

async function collectFiles(dir, rootDir, acc = []) {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      await collectFiles(fullPath, rootDir, acc)
    } else if (entry.isFile()) {
      const rel = path.relative(rootDir, fullPath).split(path.sep).join('/')
      if (IGNORED_FILES.has(rel) || IGNORED_FILES.has(path.basename(rel)) || rel.endsWith('.map')) {
        continue
      }
      acc.push(rel)
    }
  }
  return acc
}

function stripCrossoriginInHtml(html) {
  return html.replace(/<(script|link)\b[^>]*>/gi, (tag) =>
    tag.replace(/\s+crossorigin(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s/>]*))?(?=[\s/>])/gi, ''),
  )
}

function autoDetectIcons(files) {
  const fileSet = new Set(files)
  const detected = []
  const candidates = [
    { paths: ['icons/icon-192.png', 'icon-192.png'], sizes: '192x192', type: 'image/png' },
    { paths: ['icons/icon-512.png', 'icon-512.png'], sizes: '512x512', type: 'image/png' },
  ]
  for (const cand of candidates) {
    const hit = cand.paths.find((p) => fileSet.has(p))
    if (hit) {
      detected.push({
        src: hit,
        sizes: cand.sizes,
        type: cand.type,
        purpose: 'any',
      })
    }
  }
  return detected
}

function validateAndNormalizeManifest(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Manifest root must be a JSON object')
  }
  if (raw.schemaVersion !== 1) {
    throw new Error(`Unsupported schemaVersion: ${String(raw.schemaVersion)} (must be 1)`)
  }
  if (typeof raw.id !== 'string' || !isValidAppId(raw.id)) {
    throw new Error(
      `Invalid app id "${String(raw.id ?? '')}". Must match /^[a-z0-9][a-z0-9-]{1,48}$/`,
    )
  }
  if (typeof raw.name !== 'string' || !raw.name.trim()) {
    throw new Error('Missing required non-empty "name"')
  }
  if (typeof raw.version !== 'string' || !raw.version.trim()) {
    throw new Error('Missing required non-empty "version"')
  }
  if (typeof raw.description !== 'string') {
    throw new Error('Missing required "description" string')
  }

  const entry =
    raw.entry === undefined
      ? 'index.html'
      : typeof raw.entry === 'string'
        ? raw.entry.trim()
        : ''
  if (!isSafeRelativePath(entry)) {
    throw new Error(`Invalid entry path: ${String(raw.entry)}`)
  }

  if (!Array.isArray(raw.icons) || raw.icons.length === 0) {
    throw new Error(
      'No icons found. Provide icons in --config or place icons/icon-192.png / icons/icon-512.png in the build directory.',
    )
  }

  const icons = raw.icons.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw new Error(`icons[${idx}] must be an object`)
    }
    if (typeof item.src !== 'string' || !isSafeRelativePath(item.src)) {
      throw new Error(`icons[${idx}].src is not a safe relative path: ${String(item.src)}`)
    }
    if (typeof item.sizes !== 'string' || !item.sizes.trim()) {
      throw new Error(`icons[${idx}].sizes must be non-empty`)
    }
    const icon = {
      src: item.src,
      sizes: item.sizes.trim(),
    }
    if (typeof item.type === 'string' && item.type.trim()) {
      icon.type = item.type.trim()
    }
    if (typeof item.purpose === 'string' && item.purpose.trim()) {
      icon.purpose = item.purpose.trim()
    }
    return icon
  })

  if (!Array.isArray(raw.files) || raw.files.length === 0) {
    throw new Error('files list cannot be empty')
  }
  const fileSet = new Set()
  for (const f of raw.files) {
    if (typeof f !== 'string' || !isSafeRelativePath(f)) {
      throw new Error(`Unsafe file path in files list: ${String(f)}`)
    }
    if (RESERVED_FILES.has(f)) {
      throw new Error(`Build output collides with reserved Mortix virtual file: ${f}`)
    }
    fileSet.add(f)
  }
  if (!fileSet.has(entry)) {
    throw new Error(`Entry file "${entry}" not found in build directory`)
  }
  for (const icon of icons) {
    if (!fileSet.has(icon.src)) {
      throw new Error(`Icon file "${icon.src}" not found in build directory`)
    }
  }

  let tags
  if (raw.tags !== undefined) {
    if (!Array.isArray(raw.tags)) {
      throw new Error('tags must be an array of strings')
    }
    const seen = new Set()
    tags = []
    for (const item of raw.tags) {
      if (typeof item !== 'string') {
        throw new Error('tags must be an array of strings')
      }
      const tag = item.trim()
      if (!tag || seen.has(tag)) continue
      seen.add(tag)
      tags.push(tag)
      if (tags.length >= 20) break
    }
  }

  if (raw.visibility !== undefined) {
    if (typeof raw.visibility !== 'string' || !ALLOWED_VISIBILITIES.has(raw.visibility)) {
      throw new Error('visibility must be one of: public, protected, private')
    }
  }

  let minHostVersion
  if (raw.minHostVersion !== undefined) {
    const value = typeof raw.minHostVersion === 'string' ? raw.minHostVersion.trim() : ''
    if (!/^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value)) {
      throw new Error('minHostVersion must be a valid semver string (e.g. 0.3.2)')
    }
    minHostVersion = value
  }
  if (raw.forceUpdate !== undefined && typeof raw.forceUpdate !== 'boolean') {
    throw new Error('forceUpdate must be a boolean')
  }

  let permissions
  if (raw.permissions !== undefined) {
    if (!Array.isArray(raw.permissions)) {
      throw new Error('permissions must be an array of strings')
    }
    permissions = raw.permissions.map((perm) => {
      if (typeof perm !== 'string' || !ALLOWED_PERMISSIONS.has(perm)) {
        throw new Error(`Unsupported permission "${String(perm)}". Allowed: storage, notify`)
      }
      return perm
    })
  }

  const manifest = {
    schemaVersion: 1,
    id: raw.id,
    name: raw.name.trim(),
    version: raw.version.trim(),
    description: raw.description.trim(),
    entry,
    icons,
    files: Array.from(fileSet),
  }
  if (typeof raw.shortName === 'string' && raw.shortName.trim()) {
    manifest.shortName = raw.shortName.trim()
  }
  if (typeof raw.author === 'string' && raw.author.trim()) {
    manifest.author = raw.author.trim()
  }
  if (typeof raw.themeColor === 'string' && raw.themeColor.trim()) {
    manifest.themeColor = raw.themeColor.trim()
  }
  if (typeof raw.backgroundColor === 'string' && raw.backgroundColor.trim()) {
    manifest.backgroundColor = raw.backgroundColor.trim()
  }
  if (tags !== undefined && tags.length > 0) {
    manifest.tags = tags
  }
  if (typeof raw.visibility === 'string') {
    manifest.visibility = raw.visibility
  }
  if (minHostVersion) {
    manifest.minHostVersion = minHostVersion
  }
  if (raw.forceUpdate === true) {
    manifest.forceUpdate = true
  }
  if (permissions) {
    manifest.permissions = permissions
  }
  return manifest
}

async function main() {
  const cli = parseArgs(process.argv.slice(2))
  if (cli.help) {
    printHelp()
    return
  }
  if (!cli.dir) {
    printHelp()
    throw new Error('--dir <dist-dir> is required')
  }

  const distDir = path.resolve(cli.dir)
  const stat = await fs.stat(distDir).catch(() => null)
  if (!stat || !stat.isDirectory()) {
    throw new Error(`Build directory does not exist or is not a directory: ${distDir}`)
  }

  let config = {}
  if (cli.config) {
    const configPath = path.resolve(cli.config)
    const rawConfig = await fs.readFile(configPath, 'utf8')
    const parsed = JSON.parse(rawConfig)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`--config file must contain a JSON object: ${configPath}`)
    }
    config = parsed
  }

  const files = (await collectFiles(distDir, distDir)).sort()
  if (files.length === 0) {
    throw new Error(`Build directory is empty: ${distDir}`)
  }

  const entry = cli.entry ?? config.entry ?? 'index.html'
  if (cli.stripCrossorigin && files.includes(entry) && /\.(?:html?|htm)$/i.test(entry)) {
    const entryPath = path.join(distDir, entry)
    const originalHtml = await fs.readFile(entryPath, 'utf8')
    const patchedHtml = stripCrossoriginInHtml(originalHtml)
    if (patchedHtml !== originalHtml) {
      await fs.writeFile(entryPath, patchedHtml, 'utf8')
      console.log(`[generate-manifest] Stripped crossorigin attribute(s) from ${entry}`)
    }
  }

  const icons =
    Array.isArray(config.icons) && config.icons.length > 0 ? config.icons : autoDetectIcons(files)

  let permissions = config.permissions
  if (cli.permissions !== undefined) {
    permissions = cli.permissions
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  }

  let tags = config.tags
  if (cli.tags !== undefined) {
    tags = cli.tags
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean)
  }

  const candidate = {
    schemaVersion: 1,
    id: cli.id ?? config.id,
    name: cli.name ?? config.name,
    shortName: cli.shortName ?? config.shortName,
    version: cli.version ?? config.version,
    description: cli.description ?? config.description ?? '',
    author: cli.author ?? config.author,
    themeColor: cli.themeColor ?? config.themeColor,
    backgroundColor: cli.backgroundColor ?? config.backgroundColor,
    tags,
    visibility: cli.visibility ?? config.visibility,
    minHostVersion: cli.minHostVersion ?? config.minHostVersion,
    forceUpdate: cli.forceUpdate ?? config.forceUpdate,
    entry,
    icons,
    files,
    permissions,
  }

  const manifest = validateAndNormalizeManifest(candidate)
  const outPath = path.join(distDir, 'mortix-manifest.json')
  await fs.writeFile(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

  console.log(
    `[generate-manifest] Wrote ${outPath} (id=${manifest.id}, version=${manifest.version}, files=${manifest.files.length})`,
  )
}

main().catch((err) => {
  console.error(`[generate-manifest] Error: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
