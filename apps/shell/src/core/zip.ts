import {
  guessMimeType,
  isSafeRelativePath,
  validateAppManifest,
  type MortixAppManifest,
} from '@mortix/sdk'

export const MAX_ZIP_ARCHIVE_BYTES = 100 * 1024 * 1024
export const MAX_ZIP_UNCOMPRESSED_BYTES = 150 * 1024 * 1024
export const MAX_ZIP_ENTRIES = 2000

const RESERVED_VIRTUAL_FILES = new Set([
  'manifest.webmanifest',
  '_mortix_pwa_helper.js',
  '_mortix_app_meta.json',
  '_mortix_icon_192.png',
  '_mortix_icon_512.png',
])

const SIG_LOCAL_FILE_HEADER = 0x04034b50
const SIG_CENTRAL_DIR_HEADER = 0x02014b50
const SIG_EOCD = 0x06054b50

const CRC_TABLE = new Uint32Array(256)
for (let i = 0; i < 256; i++) {
  let c = i
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  CRC_TABLE[i] = c >>> 0
}

export interface ZipEntryMeta {
  path: string
  method: number
  crc32: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
}

export interface ZipArchive {
  buffer: ArrayBuffer
  entries: Map<string, ZipEntryMeta>
}

export interface PreparedZipPackage {
  archive: ZipArchive
  rootPrefix: string
  manifest: MortixAppManifest
  requiredFiles: string[]
  iconPreviewUrl: string
  zipBytes: number
}

export interface ExtractedZipAsset {
  relPath: string
  buffer: ArrayBuffer
  contentType: string
}

export function isZipBytes(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 4) return false
  const bytes = new Uint8Array(buffer, 0, 4)
  // PK\x03\x04 (Local file header) or PK\x05\x06 (Empty archive EOCD)
  return (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06))
  )
}

export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
    binary += String.fromCharCode(...chunk)
  }
  return btoa(binary)
}

function isOsJunkPath(normPath: string): boolean {
  if (normPath === '__MACOSX' || normPath.startsWith('__MACOSX/')) return true
  const segments = normPath.split('/')
  if (segments.includes('__MACOSX')) return true
  const base = segments[segments.length - 1]
  return base === '.DS_Store' || base === 'Thumbs.db'
}

export function parseZipArchive(buffer: ArrayBuffer): ZipArchive {
  const len = buffer.byteLength
  if (len < 22) {
    throw new Error('无效的 ZIP 文件：文件大小过小或已损坏')
  }
  if (len > MAX_ZIP_ARCHIVE_BYTES) {
    throw new Error(
      `ZIP 压缩包体积超过限制（最大支持 ${Math.round(MAX_ZIP_ARCHIVE_BYTES / (1024 * 1024))} MB）`,
    )
  }

  const view = new DataView(buffer)
  const minPos = Math.max(0, len - 22 - 65535)
  let eocdOffset = -1
  for (let pos = len - 22; pos >= minPos; pos--) {
    if (view.getUint32(pos, true) === SIG_EOCD) {
      const commentLen = view.getUint16(pos + 20, true)
      if (pos + 22 + commentLen === len) {
        eocdOffset = pos
        break
      }
    }
  }

  if (eocdOffset < 0) {
    throw new Error('无效的 ZIP 文件：未找到中央目录结束标记 (EOCD)')
  }

  const diskNumber = view.getUint16(eocdOffset + 4, true)
  const cdDiskNumber = view.getUint16(eocdOffset + 6, true)
  if (diskNumber !== 0 || cdDiskNumber !== 0) {
    throw new Error('不支持分卷 ZIP 压缩包')
  }

  const cdEntriesOnDisk = view.getUint16(eocdOffset + 8, true)
  const totalEntries = view.getUint16(eocdOffset + 10, true)
  const cdSize = view.getUint32(eocdOffset + 12, true)
  const cdOffset = view.getUint32(eocdOffset + 16, true)

  if (
    cdEntriesOnDisk === 0xffff ||
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    throw new Error('暂不支持 ZIP64 格式压缩包')
  }

  if (cdEntriesOnDisk !== totalEntries) {
    throw new Error('ZIP 中央目录条目数量不一致')
  }

  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error(`ZIP 文件包含条目过多（超过上限 ${MAX_ZIP_ENTRIES}）`)
  }

  if (cdOffset > eocdOffset || cdOffset + cdSize > eocdOffset || cdOffset + cdSize > len) {
    throw new Error('ZIP 中央目录偏移量越界或已损坏')
  }

  const decoder = new TextDecoder('utf-8', { fatal: true })
  const entries = new Map<string, ZipEntryMeta>()
  let offset = cdOffset
  const cdEnd = cdOffset + cdSize
  let totalUncompressedBytes = 0

  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > cdEnd) {
      throw new Error('ZIP 中央目录条目不完整')
    }
    if (view.getUint32(offset, true) !== SIG_CENTRAL_DIR_HEADER) {
      throw new Error('ZIP 中央目录头签名无效')
    }

    const flags = view.getUint16(offset + 8, true)
    const method = view.getUint16(offset + 10, true)
    const crc32 = view.getUint32(offset + 16, true) >>> 0
    const compressedSize = view.getUint32(offset + 20, true) >>> 0
    const uncompressedSize = view.getUint32(offset + 24, true) >>> 0
    const nameLen = view.getUint16(offset + 28, true)
    const extraLen = view.getUint16(offset + 30, true)
    const commentLen = view.getUint16(offset + 32, true)
    const externalAttr = view.getUint32(offset + 38, true) >>> 0
    const localHeaderOffset = view.getUint32(offset + 42, true) >>> 0

    const nameStart = offset + 46
    const nextOffset = nameStart + nameLen + extraLen + commentLen
    if (nextOffset > cdEnd) {
      throw new Error('ZIP 中央目录条目长度越界')
    }

    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      throw new Error('暂不支持 ZIP64 格式条目')
    }

    let rawName: string
    try {
      rawName = decoder.decode(new Uint8Array(buffer, nameStart, nameLen))
    } catch {
      throw new Error('ZIP 包含无法解析为 UTF-8 的文件名')
    }

    offset = nextOffset

    const slashNormalized = rawName.replaceAll('\\', '/')
    if (slashNormalized.endsWith('/')) {
      continue
    }

    const trimmedLeadingDot = slashNormalized.replace(/^(\.\/)+/, '')
    if (!trimmedLeadingDot || isOsJunkPath(trimmedLeadingDot)) {
      continue
    }

    // Reject Unix symlinks (S_IFLNK = 0o120000)
    if (((externalAttr >>> 16) & 0o170000) === 0o120000) {
      throw new Error(`ZIP 包含不允许的符号链接：${trimmedLeadingDot}`)
    }

    if (!isSafeRelativePath(trimmedLeadingDot)) {
      throw new Error(`ZIP 包含不安全的文件路径：${rawName}`)
    }

    if ((flags & 0x0001) !== 0) {
      throw new Error(`不支持加密的 ZIP 压缩包（文件：${trimmedLeadingDot}）`)
    }

    if (method !== 0 && method !== 8) {
      throw new Error(`不支持的 ZIP 压缩算法 (${method})，仅支持 Store (0) 与 Deflate (8)`)
    }

    totalUncompressedBytes += uncompressedSize
    if (totalUncompressedBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new Error(
        `ZIP 解压总大小超过限制（最大支持 ${Math.round(MAX_ZIP_UNCOMPRESSED_BYTES / (1024 * 1024))} MB）`,
      )
    }

    if (entries.has(trimmedLeadingDot)) {
      throw new Error(`ZIP 包含重复路径：${trimmedLeadingDot}`)
    }

    entries.set(trimmedLeadingDot, {
      path: trimmedLeadingDot,
      method,
      crc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    })
  }

  return { buffer, entries }
}

export async function readZipEntry(archive: ZipArchive, entryPath: string): Promise<ArrayBuffer> {
  const entry = archive.entries.get(entryPath)
  if (!entry) {
    throw new Error(`ZIP 中缺少文件：${entryPath}`)
  }

  if (entry.localHeaderOffset + 30 > archive.buffer.byteLength) {
    throw new Error(`ZIP 文件头越界：${entryPath}`)
  }

  const view = new DataView(archive.buffer)
  if (view.getUint32(entry.localHeaderOffset, true) !== SIG_LOCAL_FILE_HEADER) {
    throw new Error(`ZIP 本地文件头签名无效：${entryPath}`)
  }

  const localNameLen = view.getUint16(entry.localHeaderOffset + 26, true)
  const localExtraLen = view.getUint16(entry.localHeaderOffset + 28, true)
  const dataStart = entry.localHeaderOffset + 30 + localNameLen + localExtraLen
  const dataEnd = dataStart + entry.compressedSize

  if (dataStart < 0 || dataEnd > archive.buffer.byteLength) {
    throw new Error(`ZIP 文件数据越界：${entryPath}`)
  }

  const compressedSlice = archive.buffer.slice(dataStart, dataEnd)
  let rawBuffer: ArrayBuffer

  if (entry.method === 0) {
    rawBuffer = compressedSlice
  } else if (entry.method === 8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('当前浏览器环境不支持 DecompressionStream，无法解压 ZIP 应用包')
    }
    try {
      const stream = new Blob([compressedSlice])
        .stream()
        .pipeThrough(new DecompressionStream('deflate-raw'))
      rawBuffer = await new Response(stream).arrayBuffer()
    } catch (err) {
      throw new Error(
        `解压 ZIP 文件 ${entryPath} 失败：${err instanceof Error ? err.message : '数据损坏'}`,
      )
    }
  } else {
    throw new Error(`不支持的 ZIP 压缩算法 (${entry.method})`)
  }

  if (rawBuffer.byteLength !== entry.uncompressedSize) {
    throw new Error(
      `ZIP 文件 ${entryPath} 解压大小校验失败（期望 ${entry.uncompressedSize}，实际 ${rawBuffer.byteLength}）`,
    )
  }

  const actualCrc = computeCrc32(new Uint8Array(rawBuffer))
  if (actualCrc !== entry.crc32) {
    throw new Error(`ZIP 文件 ${entryPath} CRC-32 校验失败`)
  }

  return rawBuffer
}

export async function inspectMortixZip(
  buffer: ArrayBuffer,
  fallbackIconUrl: string,
): Promise<PreparedZipPackage> {
  const archive = parseZipArchive(buffer)

  let rootPrefix = ''
  if (!archive.entries.has('mortix-manifest.json')) {
    const nestedManifests = Array.from(archive.entries.keys()).filter((p) =>
      p.endsWith('/mortix-manifest.json'),
    )
    if (nestedManifests.length === 0) {
      throw new Error('ZIP 压缩包内未找到 mortix-manifest.json，请确认是否为有效的 Mortix 应用包')
    }
    if (nestedManifests.length > 1) {
      throw new Error(
        `ZIP 压缩包内找到多个 mortix-manifest.json（${nestedManifests.join(', ')}），无法确定应用根目录`,
      )
    }
    const manifestEntryPath = nestedManifests[0]!
    rootPrefix = manifestEntryPath.slice(0, -'mortix-manifest.json'.length)
  }

  const manifestBuf = await readZipEntry(archive, `${rootPrefix}mortix-manifest.json`)
  let manifestJson: unknown
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(manifestBuf)
    manifestJson = JSON.parse(text)
  } catch {
    throw new Error('ZIP 内的 mortix-manifest.json 不是有效的 UTF-8 JSON 文件')
  }

  const manifest = validateAppManifest(manifestJson)

  const fileSet = new Set<string>(manifest.files)
  fileSet.add(manifest.entry)
  for (const icon of manifest.icons) {
    fileSet.add(icon.src)
  }
  const requiredFiles = Array.from(fileSet)

  for (const relPath of requiredFiles) {
    if (RESERVED_VIRTUAL_FILES.has(relPath)) {
      throw new Error(`应用包包含 Mortix 保留虚拟文件名：${relPath}`)
    }
  }

  const missingFiles = requiredFiles.filter((relPath) => !archive.entries.has(`${rootPrefix}${relPath}`))
  if (missingFiles.length > 0) {
    const previewList = missingFiles.slice(0, 5).join(', ')
    const suffix = missingFiles.length > 5 ? ` 等 ${missingFiles.length} 个文件` : ''
    throw new Error(`ZIP 压缩包缺少清单声明的文件：${previewList}${suffix}`)
  }

  let iconPreviewUrl = fallbackIconUrl
  const firstIcon = manifest.icons[0]
  if (firstIcon) {
    try {
      const iconBuf = await readZipEntry(archive, `${rootPrefix}${firstIcon.src}`)
      const mime = guessMimeType(firstIcon.src, firstIcon.type)
      const base64 = bytesToBase64(new Uint8Array(iconBuf))
      iconPreviewUrl = `data:${mime};base64,${base64}`
    } catch {
      iconPreviewUrl = fallbackIconUrl
    }
  }

  return {
    archive,
    rootPrefix,
    manifest,
    requiredFiles,
    iconPreviewUrl,
    zipBytes: buffer.byteLength,
  }
}

async function runInBatches<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let index = 0

  async function next(): Promise<void> {
    while (index < items.length) {
      const current = index++
      const item = items[current]
      if (item !== undefined) {
        results[current] = await worker(item)
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => next())
  await Promise.all(workers)
  return results
}

export async function extractMortixZipAssets(
  pkg: PreparedZipPackage,
  onProgress?: (loaded: number, total: number, currentFile: string) => void,
): Promise<ExtractedZipAsset[]> {
  const total = pkg.requiredFiles.length
  let loaded = 0

  return runInBatches(pkg.requiredFiles, 6, async (relPath) => {
    const buffer = await readZipEntry(pkg.archive, `${pkg.rootPrefix}${relPath}`)
    const contentType = guessMimeType(relPath)
    loaded++
    onProgress?.(loaded, total, relPath)
    return { relPath, buffer, contentType }
  })
}
