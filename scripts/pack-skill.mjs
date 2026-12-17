#!/usr/bin/env node
import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')

const IGNORED_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'node_modules'])
const SKILL_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

const CRC_TABLE = new Uint32Array(256)
for (let i = 0; i < 256; i++) {
  let c = i
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  CRC_TABLE[i] = c >>> 0
}

function crc32(buf) {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function toDosDateTime(date) {
  const year = Math.max(1980, date.getFullYear())
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((date.getSeconds() >> 1) & 0x1f)
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f)
  return { dosTime, dosDate }
}

function buildZipBuffer(entries) {
  const localParts = []
  const centralParts = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.relPath, 'utf8')
    const rawData = entry.data
    const crc = crc32(rawData)
    const deflated = zlib.deflateRawSync(rawData, { level: 9 })
    const useDeflate = deflated.length < rawData.length
    const method = useDeflate ? 8 : 0
    const compData = useDeflate ? deflated : rawData
    const { dosTime, dosDate } = toDosDateTime(entry.mtime)

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(0x0800, 6)
    localHeader.writeUInt16LE(method, 8)
    localHeader.writeUInt16LE(dosTime, 10)
    localHeader.writeUInt16LE(dosDate, 12)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(compData.length, 18)
    localHeader.writeUInt32LE(rawData.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)

    localParts.push(localHeader, nameBuf, compData)

    const unixMode = (entry.relPath.endsWith('.mjs') ? 0o100755 : 0o100644) >>> 0
    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE((3 << 8) | 20, 4)
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(0x0800, 8)
    centralHeader.writeUInt16LE(method, 10)
    centralHeader.writeUInt16LE(dosTime, 12)
    centralHeader.writeUInt16LE(dosDate, 14)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(compData.length, 20)
    centralHeader.writeUInt32LE(rawData.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    centralHeader.writeUInt32LE((unixMode << 16) >>> 0, 38)
    centralHeader.writeUInt32LE(offset >>> 0, 42)

    centralParts.push(centralHeader, nameBuf)
    offset += localHeader.length + nameBuf.length + compData.length
  }

  const centralDirSize = centralParts.reduce((sum, b) => sum + b.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDirSize, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, ...centralParts, eocd])
}

function parseFrontmatter(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!match) {
    throw new Error('SKILL.md is missing valid YAML frontmatter (--- ... ---)')
  }
  const lines = match[1].split(/\r?\n/)
  const fields = {}
  for (const line of lines) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/)
    if (kv && !line.startsWith(' ')) {
      let val = kv[2].trim()
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1)
      }
      fields[kv[1]] = val
    }
  }
  return fields
}

async function collectSkillFiles(dir, baseDir, acc = []) {
  const dirents = await fs.readdir(dir, { withFileTypes: true })
  for (const entry of dirents) {
    if (IGNORED_NAMES.has(entry.name)) continue
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      await collectSkillFiles(fullPath, baseDir, acc)
    } else if (entry.isFile()) {
      const relPath = path.relative(baseDir, fullPath).split(path.sep).join('/')
      const st = await fs.stat(fullPath)
      const data = await fs.readFile(fullPath)
      acc.push({ relPath, data, mtime: st.mtime })
    }
  }
  return acc
}

function parseArgs(argv) {
  let skill = null
  let out = null
  let help = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      help = true
    } else if (arg === '--skill') {
      skill = argv[++i]
      if (!skill) throw new Error('Missing value for --skill')
    } else if (arg === '--out') {
      out = argv[++i]
      if (!out) throw new Error('Missing value for --out')
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }
  return { skill, out, help }
}

async function discoverSkills() {
  const skillsRoot = path.join(rootDir, 'skills')
  const dirents = await fs.readdir(skillsRoot, { withFileTypes: true }).catch(() => [])
  const found = []
  for (const dirent of dirents) {
    if (!dirent.isDirectory() || dirent.name.startsWith('.')) continue
    const skillMd = path.join(skillsRoot, dirent.name, 'SKILL.md')
    const st = await fs.stat(skillMd).catch(() => null)
    if (st && st.isFile()) {
      found.push(dirent.name)
    }
  }
  return found.sort()
}

async function packSingleSkill(skillName, outPathOverride) {
  const skillDir = path.join(rootDir, 'skills', skillName)
  const dirStat = await fs.stat(skillDir).catch(() => null)
  if (!dirStat || !dirStat.isDirectory()) {
    throw new Error(`Skill directory not found: ${skillDir}`)
  }

  const skillMdPath = path.join(skillDir, 'SKILL.md')
  const skillMdRaw = await fs.readFile(skillMdPath, 'utf8').catch(() => null)
  if (!skillMdRaw) {
    throw new Error(`SKILL.md not found in ${skillDir}`)
  }

  const fm = parseFrontmatter(skillMdRaw)
  if (fm.name !== skillName) {
    throw new Error(`Frontmatter "name" ("${fm.name}") must match directory name ("${skillName}")`)
  }
  if (!SKILL_NAME_RE.test(fm.name) || fm.name.length > 64) {
    throw new Error(`Invalid frontmatter "name": "${fm.name}"`)
  }
  if (!fm.description || fm.description.length > 1024) {
    throw new Error(
      `Frontmatter "description" must be 1..1024 chars (got ${fm.description?.length ?? 0})`,
    )
  }

  for (const field of ['display_name', 'display_name_en', 'description_zh', 'description_en', 'author']) {
    if (!fm[field] || !fm[field].trim()) {
      throw new Error(`Frontmatter "${field}" is required for WorkBuddy Marketplace`)
    }
  }
  if (!fm.version || !SEMVER_RE.test(fm.version)) {
    throw new Error(
      `Frontmatter "version" must be a valid SemVer string (got "${fm.version ?? ''}")`,
    )
  }

  const entries = (await collectSkillFiles(skillDir, skillDir)).sort((a, b) =>
    a.relPath.localeCompare(b.relPath),
  )
  const entrySet = new Set(entries.map((e) => e.relPath))

  // Verify every explicit resource reference in SKILL.md exists on disk
  const linkRe = /(?:\]\(|<path-to-skill>\/)((?:references|assets|scripts)\/[A-Za-z0-9._/-]+)/g
  const referenced = new Set()
  let m
  while ((m = linkRe.exec(skillMdRaw)) !== null) {
    const cleanRef = m[1].replace(/[),.;:`'"]+$/, '')
    referenced.add(cleanRef)
    if (!entrySet.has(cleanRef)) {
      throw new Error(`SKILL.md references missing file: "${cleanRef}"`)
    }
  }

  for (const e of entries) {
    if (
      (e.relPath.startsWith('references/') ||
        e.relPath.startsWith('assets/') ||
        e.relPath.startsWith('scripts/')) &&
      !referenced.has(e.relPath)
    ) {
      console.warn(`[pack-skill] Warning: file "${e.relPath}" is not referenced in SKILL.md`)
    }
  }

  const outZip = outPathOverride
    ? path.resolve(outPathOverride)
    : path.join(rootDir, 'dist', 'skills', `${skillName}.zip`)
  await fs.mkdir(path.dirname(outZip), { recursive: true })

  const zipBuf = buildZipBuffer(entries)
  await fs.writeFile(outZip, zipBuf)

  console.log(`[pack-skill] Created WorkBuddy-ready skill archive: ${outZip} (${zipBuf.length} bytes)`)
  console.log('[pack-skill] Archive entries (SKILL.md at ZIP root):')
  for (const e of entries) {
    console.log(`  - ${e.relPath} (${e.data.length} bytes)`)
  }
}

async function main() {
  const cli = parseArgs(process.argv.slice(2))
  if (cli.help) {
    console.log(`Usage: node scripts/pack-skill.mjs [--skill <name>] [--out <zip-path>]

Packages skill directory/directories under skills/<name>/ into WorkBuddy-compatible ZIP archive(s)
with SKILL.md placed directly at the ZIP root. Defaults to packing all skills under skills/.`)
    return
  }

  if (cli.skill) {
    await packSingleSkill(cli.skill, cli.out)
  } else {
    const skills = await discoverSkills()
    if (skills.length === 0) {
      throw new Error(`No skills found under ${path.join(rootDir, 'skills')}`)
    }
    if (cli.out && skills.length > 1) {
      throw new Error('--out can only be used together with --skill when multiple skills exist')
    }
    for (const skillName of skills) {
      await packSingleSkill(skillName, skills.length === 1 ? cli.out : null)
    }
  }

  console.log(
    '\nWorkBuddy 导入方法：专家·技能·连接器 → 技能 → 添加技能 → 上传技能，选择生成的 .zip 文件即可。',
  )
}

main().catch((err) => {
  console.error(`[pack-skill] Error: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
