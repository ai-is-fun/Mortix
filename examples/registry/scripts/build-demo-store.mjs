import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const registryRoot = path.resolve(__dirname, '..')
const examplesRoot = path.resolve(registryRoot, '..')
const repoRoot = path.resolve(examplesRoot, '..')
const outDir = path.join(registryRoot, 'dist')
const shellStoreDir = path.join(repoRoot, 'apps', 'shell', 'public', 'store')

const SOURCES = [
  {
    sourceDist: path.join(examplesRoot, 'app-notes', 'dist'),
    tags: ['笔记', '效率', 'Markdown'],
  },
  {
    sourceDist: path.join(examplesRoot, 'app-pomodoro', 'dist'),
    tags: ['专注', '计时器', '番茄钟'],
  },
]

const CRC_TABLE = new Uint32Array(256)
for (let i = 0; i < 256; i++) {
  let c = i
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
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

    const unixMode = 0o100644 >>> 0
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

async function packAppZip(appDir, manifest) {
  const relPaths = Array.from(new Set(['mortix-manifest.json', ...manifest.files])).sort()
  const entries = await Promise.all(
    relPaths.map(async (relPath) => {
      const fullPath = path.join(appDir, relPath)
      const [stat, data] = await Promise.all([fs.stat(fullPath), fs.readFile(fullPath)])
      return { relPath, data, mtime: stat.mtime }
    }),
  )
  return buildZipBuffer(entries)
}

async function main() {
  await fs.rm(outDir, { recursive: true, force: true })
  await fs.mkdir(path.join(outDir, 'apps'), { recursive: true })

  const registryApps = []

  for (const item of SOURCES) {
    const manifestPath = path.join(item.sourceDist, 'mortix-manifest.json')
    const raw = await fs.readFile(manifestPath, 'utf8')
    const manifest = JSON.parse(raw)

    const targetDir = path.join(outDir, 'apps', manifest.id)
    await fs.cp(item.sourceDist, targetDir, { recursive: true })

    const zipBuf = await packAppZip(targetDir, manifest)
    await fs.writeFile(path.join(outDir, 'apps', `${manifest.id}.zip`), zipBuf)

    const primaryIcon = manifest.icons?.[0]?.src
    registryApps.push({
      id: manifest.id,
      name: manifest.name,
      shortName: manifest.shortName,
      version: manifest.version,
      description: manifest.description,
      author: manifest.author,
      themeColor: manifest.themeColor,
      tags: item.tags,
      manifestUrl: `./apps/${manifest.id}/mortix-manifest.json`,
      packageUrl: `./apps/${manifest.id}.zip`,
      packageSize: zipBuf.byteLength,
      iconUrl: primaryIcon ? `./apps/${manifest.id}/${primaryIcon}` : undefined,
    })
  }

  const registryIndex = {
    schemaVersion: 1,
    name: 'Mortix 示例应用商店',
    description: 'Mortix 官方维护的轻量离线 Web 应用目录。',
    updatedAt: new Date().toISOString(),
    apps: registryApps,
  }

  await fs.writeFile(
    path.join(outDir, 'registry.json'),
    `${JSON.stringify(registryIndex, null, 2)}\n`,
    'utf8',
  )

  await fs.rm(shellStoreDir, { recursive: true, force: true })
  await fs.mkdir(shellStoreDir, { recursive: true })
  await fs.cp(outDir, shellStoreDir, { recursive: true })

  console.log(
    `[Mortix Store] Built ${registryApps.length} apps (+ .zip packages) into ${outDir} and ${shellStoreDir}`,
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
