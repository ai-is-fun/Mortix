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
const IGNORED_DISK_FILES = new Set(['mortix-manifest.json', '.DS_Store', '_headers', '_redirects'])
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function printHelp() {
  console.log(`Usage: node validate-subapp.mjs <dist-dir> [--strict]

Validate a built Mortix sub-app directory against Mortix manifest, offline asset,
HTML/CSS safety, and PWA icon requirements.

Options:
  --strict    Treat warnings as failures (non-zero exit code)
  -h, --help  Show this help message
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

async function collectDiskFiles(dir, rootDir, acc = []) {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      await collectDiskFiles(fullPath, rootDir, acc)
    } else if (entry.isFile()) {
      const rel = path.relative(rootDir, fullPath).split(path.sep).join('/')
      if (
        IGNORED_DISK_FILES.has(rel) ||
        IGNORED_DISK_FILES.has(path.basename(rel)) ||
        rel.endsWith('.map')
      ) {
        continue
      }
      acc.push(rel)
    }
  }
  return acc
}

async function isRegularFile(filePath) {
  const stat = await fs.stat(filePath).catch(() => null)
  return Boolean(stat && stat.isFile())
}

function parsePngHeader(buf) {
  if (buf.length < 24) {
    return { valid: false, reason: `PNG file too small (${buf.length} bytes)` }
  }
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { valid: false, reason: 'Invalid PNG signature (not a real PNG binary)' }
  }
  const chunkType = buf.subarray(12, 16).toString('ascii')
  if (chunkType !== 'IHDR') {
    return { valid: false, reason: `Missing IHDR chunk (found "${chunkType}")` }
  }
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  return { valid: true, width, height }
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`
  return `${(kb / 1024).toFixed(2)} MB`
}

function parseCli(argv) {
  let dirArg = null
  let strict = false
  let help = false

  for (const arg of argv) {
    if (arg === '-h' || arg === '--help') {
      help = true
    } else if (arg === '--strict') {
      strict = true
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`)
    } else if (!dirArg) {
      dirArg = arg
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`)
    }
  }
  return { dirArg, strict, help }
}

async function main() {
  const { dirArg, strict, help } = parseCli(process.argv.slice(2))
  if (help) {
    printHelp()
    return
  }
  if (!dirArg) {
    printHelp()
    process.exit(1)
  }

  const distDir = path.resolve(dirArg)
  const errors = []
  const warnings = []

  const dirStat = await fs.stat(distDir).catch(() => null)
  if (!dirStat || !dirStat.isDirectory()) {
    console.error(`[ERROR] Directory does not exist or is not a directory: ${distDir}`)
    process.exit(1)
  }

  const manifestPath = path.join(distDir, 'mortix-manifest.json')
  if (!(await isRegularFile(manifestPath))) {
    console.error(`[ERROR] Missing mortix-manifest.json in ${distDir}`)
    process.exit(1)
  }

  let manifest
  try {
    const raw = await fs.readFile(manifestPath, 'utf8')
    manifest = JSON.parse(raw)
  } catch (err) {
    console.error(
      `[ERROR] Failed to parse mortix-manifest.json: ${err instanceof Error ? err.message : String(err)}`,
    )
    process.exit(1)
  }

  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    console.error('[ERROR] mortix-manifest.json root must be a JSON object')
    process.exit(1)
  }

  // 1. Core manifest fields
  if (manifest.schemaVersion !== 1) {
    errors.push(`schemaVersion must be 1 (got ${String(manifest.schemaVersion)})`)
  }
  if (typeof manifest.id !== 'string' || !isValidAppId(manifest.id)) {
    errors.push(
      `Invalid id "${String(manifest.id ?? '')}" (must match /^[a-z0-9][a-z0-9-]{1,48}$/)`,
    )
  }
  if (typeof manifest.name !== 'string' || !manifest.name.trim()) {
    errors.push('Manifest "name" must be a non-empty string')
  }
  if (typeof manifest.version !== 'string' || !manifest.version.trim()) {
    errors.push('Manifest "version" must be a non-empty string')
  }
  if (typeof manifest.description !== 'string') {
    errors.push('Manifest "description" must be a string')
  }

  if (typeof manifest.themeColor !== 'string' || !manifest.themeColor.trim()) {
    warnings.push('Manifest missing "themeColor" (recommended for shell cards and PWA status bar)')
  }
  if (typeof manifest.backgroundColor !== 'string' || !manifest.backgroundColor.trim()) {
    warnings.push('Manifest missing "backgroundColor" (recommended for PWA splash background)')
  }

  // 1.5 Tags
  if (manifest.tags !== undefined) {
    if (!Array.isArray(manifest.tags)) {
      errors.push('Manifest "tags" must be an array of strings')
    } else {
      for (const tag of manifest.tags) {
        if (typeof tag !== 'string' || !tag.trim()) {
          errors.push(`Manifest "tags" contains invalid tag: ${JSON.stringify(tag)}`)
        }
      }
    }
  }

  // 1.6 Visibility
  if (manifest.visibility !== undefined) {
    if (typeof manifest.visibility !== 'string' || !ALLOWED_VISIBILITIES.has(manifest.visibility)) {
      errors.push(
        `Manifest "visibility" must be one of public, protected, private (got ${JSON.stringify(manifest.visibility)})`,
      )
    }
  }

  // 2. Permissions
  if (manifest.permissions !== undefined) {
    if (!Array.isArray(manifest.permissions)) {
      errors.push('Manifest "permissions" must be an array')
    } else {
      for (const perm of manifest.permissions) {
        if (typeof perm !== 'string' || !ALLOWED_PERMISSIONS.has(perm)) {
          errors.push(`Unsupported permission "${String(perm)}" (allowed: storage, notify)`)
        }
      }
    }
  }

  // 3. Files list & disk completeness
  const declaredFileSet = new Set()
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    errors.push('Manifest "files" must be a non-empty array')
  } else {
    for (const f of manifest.files) {
      if (typeof f !== 'string' || !isSafeRelativePath(f)) {
        errors.push(`Unsafe relative path in files: "${String(f)}"`)
        continue
      }
      if (RESERVED_FILES.has(f)) {
        errors.push(`files contains Mortix reserved virtual filename: "${f}"`)
      }
      if (declaredFileSet.has(f)) {
        warnings.push(`Duplicate entry in manifest.files: "${f}"`)
      }
      declaredFileSet.add(f)

      const absPath = path.join(distDir, f)
      if (!(await isRegularFile(absPath))) {
        errors.push(`Declared file missing on disk: "${f}"`)
      }
    }
  }

  const diskFiles = (await collectDiskFiles(distDir, distDir)).sort()
  let totalBytes = 0
  for (const rel of diskFiles) {
    if (RESERVED_FILES.has(rel)) {
      errors.push(`Build directory contains Mortix reserved virtual filename: "${rel}"`)
    }
    if (!declaredFileSet.has(rel)) {
      errors.push(
        `File exists on disk but is missing from manifest.files (will 404 offline): "${rel}"`,
      )
    }
    const st = await fs.stat(path.join(distDir, rel)).catch(() => null)
    if (st) totalBytes += st.size
  }

  // 4. Entry check
  const entry =
    manifest.entry === undefined
      ? 'index.html'
      : typeof manifest.entry === 'string'
        ? manifest.entry.trim()
        : ''
  if (!isSafeRelativePath(entry)) {
    errors.push(`Invalid entry path: "${String(manifest.entry)}"`)
  } else {
    if (!declaredFileSet.has(entry)) {
      errors.push(`Entry file "${entry}" must be included in manifest.files`)
    }
    if (!(await isRegularFile(path.join(distDir, entry)))) {
      errors.push(`Entry file missing on disk: "${entry}"`)
    }
  }

  // 5. Icons & PNG header verification
  if (!Array.isArray(manifest.icons) || manifest.icons.length === 0) {
    errors.push('Manifest "icons" must contain at least one icon')
  } else {
    let has192Png = false
    let has512Png = false

    for (let i = 0; i < manifest.icons.length; i++) {
      const icon = manifest.icons[i]
      if (!icon || typeof icon !== 'object') {
        errors.push(`icons[${i}] must be an object`)
        continue
      }
      if (typeof icon.src !== 'string' || !isSafeRelativePath(icon.src)) {
        errors.push(`icons[${i}].src is not a safe relative path: "${String(icon.src)}"`)
        continue
      }
      if (typeof icon.sizes !== 'string' || !icon.sizes.trim()) {
        errors.push(`icons[${i}].sizes must be a non-empty string`)
      }
      if (!declaredFileSet.has(icon.src)) {
        errors.push(`icons[${i}].src ("${icon.src}") must be included in manifest.files`)
      }

      const iconPath = path.join(distDir, icon.src)
      const exists = await isRegularFile(iconPath)
      if (!exists) {
        errors.push(`Icon file missing on disk: "${icon.src}"`)
        continue
      }

      const isPng =
        icon.type === 'image/png' || icon.src.toLowerCase().endsWith('.png')
      if (isPng) {
        if (typeof icon.sizes === 'string' && icon.sizes.includes('192')) has192Png = true
        if (typeof icon.sizes === 'string' && icon.sizes.includes('512')) has512Png = true

        const buf = await fs.readFile(iconPath)
        const png = parsePngHeader(buf)
        if (!png.valid) {
          errors.push(`Invalid PNG icon "${icon.src}": ${png.reason}`)
        } else if (typeof icon.sizes === 'string') {
          const dimMatch = icon.sizes.trim().match(/^(\d+)x(\d+)$/i)
          if (dimMatch) {
            const declaredW = Number(dimMatch[1])
            const declaredH = Number(dimMatch[2])
            if (png.width !== declaredW || png.height !== declaredH) {
              errors.push(
                `PNG icon "${icon.src}" dimensions are ${png.width}x${png.height}, but manifest declares "${icon.sizes}"`,
              )
            }
          }
        }
      }
    }

    if (!has192Png) {
      warnings.push('No 192x192 PNG icon declared in manifest.icons (recommended for PWA installability)')
    }
    if (!has512Png) {
      warnings.push('No 512x512 PNG icon declared in manifest.icons (recommended for PWA installability)')
    }
  }

  // 6. Entry HTML static checks
  if (isSafeRelativePath(entry) && /\.(?:html?|htm)$/i.test(entry)) {
    const entryPath = path.join(distDir, entry)
    if (await isRegularFile(entryPath)) {
      const html = await fs.readFile(entryPath, 'utf8')

      // Check crossorigin on <script> or <link>
      const assetTags = html.match(/<(?:script|link)\b[^>]*>/gi) ?? []
      for (const tag of assetTags) {
        if (/\bcrossorigin(?=[\s=/>])/i.test(tag)) {
          errors.push(
            `Entry HTML contains "crossorigin" attribute on asset tag (${tag.slice(0, 80)}...). Strip crossorigin so cached assets work smoothly in sandboxed origins.`,
          )
          break
        }
      }

      // Check root-absolute asset URLs (/assets/..., /icons/...) while allowing // protocol-relative
      const rootAbsTagRe =
        /<(?:script|link|img|source)\b[^>]*\s(?:src|href)\s*=\s*(?:"(\/(?!\/)[^"]*)"|'(\/(?!\/)[^']*)'|(\/(?!\/)[^\s>]*))/gi
      let absMatch
      const foundAbs = new Set()
      while ((absMatch = rootAbsTagRe.exec(html)) !== null) {
        const val = absMatch[1] ?? absMatch[2] ?? absMatch[3]
        if (val) foundAbs.add(val)
      }
      if (foundAbs.size > 0) {
        errors.push(
          `Entry HTML uses root-absolute asset path(s) (${Array.from(foundAbs).slice(0, 3).join(', ')}). Sub-apps run under /p/<appId>/, so use relative paths (set Vite \`base: './'\`).`,
        )
      }

      // Viewport check
      const metaTags = html.match(/<meta\b[^>]*>/gi) ?? []
      const viewportTag = metaTags.find((tag) => /\bname\s*=\s*["']?viewport["']?/i.test(tag))
      if (!viewportTag) {
        warnings.push('Entry HTML is missing <meta name="viewport" ... viewport-fit=cover>')
      } else if (!/viewport-fit\s*=\s*cover/i.test(viewportTag)) {
        warnings.push('Entry HTML viewport meta should include "viewport-fit=cover" for notched mobile screens')
      }

      // Pre-existing manifest or base tag warning
      const linkTags = html.match(/<link\b[^>]*>/gi) ?? []
      const hasManifestLink = linkTags.some((tag) =>
        /\brel\s*=\s*(?:"[^"]*\bmanifest\b[^"]*"|'[^']*\bmanifest\b[^']*'|manifest(?=[\s/>]))/i.test(
          tag,
        ),
      )
      if (hasManifestLink) {
        warnings.push(
          'Entry HTML includes <link rel="manifest">; Mortix SW strips & replaces it at runtime—prefer omitting it in sub-apps.',
        )
      }
      if (/<base\b[^>]*>/i.test(html)) {
        warnings.push(
          'Entry HTML includes <base>; Mortix SW injects <base href="/p/<appId>/"> dynamically—prefer omitting it.',
        )
      }

      // External http/https asset links in HTML
      const extHtmlRe =
        /<(?:script|link|img|source)\b[^>]*\s(?:src|href)\s*=\s*["']?(https?:\/\/[^"'\s>]+)/gi
      const extHtmlUrls = new Set()
      let extMatch
      while ((extMatch = extHtmlRe.exec(html)) !== null) {
        if (extMatch[1]) extHtmlUrls.add(extMatch[1])
      }
      if (extHtmlUrls.size > 0) {
        warnings.push(
          `Entry HTML references external URL(s) (${Array.from(extHtmlUrls).slice(0, 3).join(', ')}), which will fail when offline.`,
        )
      }
    }
  }

  // 7. Static scans on bundled CSS & JS assets
  for (const rel of declaredFileSet) {
    const absPath = path.join(distDir, rel)
    if (!(await isRegularFile(absPath))) continue

    if (rel.toLowerCase().endsWith('.css')) {
      const css = await fs.readFile(absPath, 'utf8')
      const extCssUrls = []
      const importRe = /@import\s+(?:url\(\s*)?["']?(https?:\/\/[^"')\s]+)/gi
      const urlRe = /url\(\s*["']?(https?:\/\/[^"')\s]+)/gi
      let m
      while ((m = importRe.exec(css)) !== null) extCssUrls.push(m[1])
      while ((m = urlRe.exec(css)) !== null) extCssUrls.push(m[1])
      if (extCssUrls.length > 0) {
        warnings.push(
          `CSS file "${rel}" references external URL(s) (${extCssUrls.slice(0, 2).join(', ')}), which will fail when offline.`,
        )
      }
    } else if (/\.(?:js|mjs)$/i.test(rel)) {
      const js = await fs.readFile(absPath, 'utf8')
      if (/\blocalStorage\s*\.\s*(?:setItem|removeItem|clear)\s*\(/.test(js)) {
        warnings.push(
          `JS file "${rel}" mutates localStorage directly. Use mortix.storage.* instead so data is isolated per appId and cleaned on uninstall.`,
        )
      }
      if (/\bserviceWorker\s*\.\s*register\s*\(/.test(js)) {
        warnings.push(
          `JS file "${rel}" calls serviceWorker.register(). Sub-apps must NOT register their own Service Worker.`,
        )
      }
    }
  }

  // Print report
  const appLabel =
    typeof manifest.id === 'string' && typeof manifest.version === 'string'
      ? `${manifest.id}@${manifest.version}`
      : path.basename(distDir)

  console.log(`=== Mortix Sub-App Validation: ${appLabel} ===`)
  console.log(
    `Directory: ${distDir} | Files: ${diskFiles.length} | Total size: ${formatBytes(totalBytes)}`,
  )

  for (const err of errors) {
    console.error(`[ERROR] ${err}`)
  }
  for (const warn of warnings) {
    console.warn(`[WARN]  ${warn}`)
  }

  const failed = errors.length > 0 || (strict && warnings.length > 0)
  if (failed) {
    console.error(
      `Result: FAIL (${errors.length} error(s), ${warnings.length} warning(s)${strict ? ', --strict enabled' : ''})`,
    )
    process.exit(1)
  }

  if (warnings.length > 0) {
    console.log(`Result: PASS with ${warnings.length} warning(s)`)
  } else {
    console.log('Result: PASS (0 errors, 0 warnings)')
  }
}

main().catch((err) => {
  console.error(`[validate-subapp] Unexpected error: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
