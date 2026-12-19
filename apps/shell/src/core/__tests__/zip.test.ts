import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import type { MortixAppManifest } from '@mortix/sdk'
import {
  computeCrc32,
  extractMortixZipAssets,
  inspectMortixZip,
  isZipBytes,
  parseZipArchive,
  readZipEntry,
} from '../zip.js'

interface TestZipEntry {
  name: string
  data: Uint8Array | string
  method?: 0 | 8
  flags?: number
  externalAttr?: number
  useDataDescriptor?: boolean
  localExtra?: Uint8Array
  centralExtra?: Uint8Array
  corruptCrc?: boolean
  isDirectory?: boolean
}

function buildTestZip(entries: TestZipEntry[], archiveComment = ''): ArrayBuffer {
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = new TextEncoder().encode(entry.name)
    const rawBytes =
      typeof entry.data === 'string' ? new TextEncoder().encode(entry.data) : entry.data
    const method = entry.isDirectory ? 0 : (entry.method ?? 8)
    const compBytes =
      method === 8 ? new Uint8Array(deflateRawSync(rawBytes)) : rawBytes
    const trueCrc = computeCrc32(rawBytes)
    const crc = entry.corruptCrc ? (trueCrc ^ 0x12345678) >>> 0 : trueCrc
    const flags = (entry.flags ?? 0x0800) | (entry.useDataDescriptor ? 0x0008 : 0)
    const localExtra = entry.localExtra ?? new Uint8Array(0)
    const centralExtra = entry.centralExtra ?? new Uint8Array(0)

    const localHeader = new ArrayBuffer(30)
    const lv = new DataView(localHeader)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, flags, true)
    lv.setUint16(8, method, true)
    lv.setUint16(10, 0, true)
    lv.setUint16(12, 0, true)
    lv.setUint32(14, entry.useDataDescriptor ? 0 : crc, true)
    lv.setUint32(18, entry.useDataDescriptor ? 0 : compBytes.length, true)
    lv.setUint32(22, entry.useDataDescriptor ? 0 : rawBytes.length, true)
    lv.setUint16(26, nameBytes.length, true)
    lv.setUint16(28, localExtra.length, true)

    localParts.push(new Uint8Array(localHeader), nameBytes, localExtra, compBytes)

    let descriptorBytes = new Uint8Array(0)
    if (entry.useDataDescriptor) {
      const dd = new ArrayBuffer(16)
      const dv = new DataView(dd)
      dv.setUint32(0, 0x08074b50, true)
      dv.setUint32(4, crc, true)
      dv.setUint32(8, compBytes.length, true)
      dv.setUint32(12, rawBytes.length, true)
      descriptorBytes = new Uint8Array(dd)
      localParts.push(descriptorBytes)
    }

    const centralHeader = new ArrayBuffer(46)
    const cv = new DataView(centralHeader)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, (3 << 8) | 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, flags, true)
    cv.setUint16(10, method, true)
    cv.setUint16(12, 0, true)
    cv.setUint16(14, 0, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, compBytes.length, true)
    cv.setUint32(24, rawBytes.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint16(30, centralExtra.length, true)
    cv.setUint16(32, 0, true)
    cv.setUint16(34, 0, true)
    cv.setUint16(36, 0, true)
    cv.setUint32(38, entry.externalAttr ?? 0, true)
    cv.setUint32(42, offset, true)

    centralParts.push(new Uint8Array(centralHeader), nameBytes, centralExtra)
    offset +=
      localHeader.byteLength +
      nameBytes.length +
      localExtra.length +
      compBytes.length +
      descriptorBytes.length
  }

  const centralDirSize = centralParts.reduce((sum, p) => sum + p.length, 0)
  const commentBytes = new TextEncoder().encode(archiveComment)
  const eocd = new ArrayBuffer(22)
  const ev = new DataView(eocd)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(4, 0, true)
  ev.setUint16(6, 0, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, centralDirSize, true)
  ev.setUint32(16, offset, true)
  ev.setUint16(20, commentBytes.length, true)

  const allParts = [...localParts, ...centralParts, new Uint8Array(eocd), commentBytes]
  const totalLen = allParts.reduce((sum, p) => sum + p.length, 0)
  const out = new Uint8Array(totalLen)
  let pos = 0
  for (const part of allParts) {
    out.set(part, pos)
    pos += part.length
  }
  return out.buffer
}

const sampleManifest: MortixAppManifest = {
  schemaVersion: 1,
  id: 'zip-notes',
  name: 'ZIP 笔记',
  version: '0.1.0',
  description: 'ZIP 打包测试应用',
  tags: ['效率', '笔记'],
  visibility: 'protected',
  entry: 'index.html',
  icons: [{ src: 'icons/icon-192.svg', sizes: '192x192', type: 'image/svg+xml' }],
  files: ['index.html', 'assets/app.js', 'empty.txt', 'icons/icon-192.svg'],
}

describe('zip reader & mortix zip package inspector', () => {
  it('parses and extracts root ZIP with mixed STORE, DEFLATE, 0-byte, and multi-KB files', async () => {
    const largeJs = `// ${'a'.repeat(18_000)}\nconsole.log('ok');`
    const svgIcon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"></svg>'
    const zipBuf = buildTestZip([
      { name: 'mortix-manifest.json', data: JSON.stringify(sampleManifest), method: 0 },
      { name: 'index.html', data: '<!doctype html><html><body>Hi</body></html>', method: 8 },
      { name: 'assets/app.js', data: largeJs, method: 8 },
      { name: 'empty.txt', data: '', method: 0 },
      { name: 'icons/icon-192.svg', data: svgIcon, method: 8 },
    ])

    expect(isZipBytes(zipBuf)).toBe(true)

    const pkg = await inspectMortixZip(zipBuf, '/icons/icon-192.png')
    expect(pkg.rootPrefix).toBe('')
    expect(pkg.manifest.id).toBe('zip-notes')
    expect(pkg.manifest.tags).toEqual(['效率', '笔记'])
    expect(pkg.manifest.visibility).toBe('protected')
    expect(pkg.iconPreviewUrl.startsWith('data:image/svg+xml;base64,')).toBe(true)

    const progressEvents: number[] = []
    const assets = await extractMortixZipAssets(pkg, (loaded) => {
      progressEvents.push(loaded)
    })

    expect(assets).toHaveLength(4)
    expect(progressEvents).toEqual([1, 2, 3, 4])

    const jsAsset = assets.find((a) => a.relPath === 'assets/app.js')
    expect(jsAsset?.contentType).toBe('application/javascript; charset=utf-8')
    expect(new TextDecoder().decode(jsAsset?.buffer)).toBe(largeJs)

    const emptyAsset = assets.find((a) => a.relPath === 'empty.txt')
    expect(emptyAsset?.buffer.byteLength).toBe(0)
  })

  it('supports data descriptor entries, differing local/central extra lengths, and archive comments', async () => {
    const zipBuf = buildTestZip(
      [
        {
          name: 'mortix-manifest.json',
          data: JSON.stringify(sampleManifest),
          method: 8,
          useDataDescriptor: true,
          localExtra: new Uint8Array([1, 2, 3, 4, 5, 6]),
          centralExtra: new Uint8Array([9, 9]),
        },
        {
          name: 'index.html',
          data: '<html>dd</html>',
          method: 8,
          useDataDescriptor: true,
          localExtra: new Uint8Array([10, 20]),
        },
        { name: 'assets/app.js', data: 'console.log(1)', method: 0 },
        { name: 'empty.txt', data: '', method: 8, useDataDescriptor: true },
        { name: 'icons/icon-192.svg', data: '<svg></svg>', method: 0 },
      ],
      'Mortix ZIP package comment',
    )

    const pkg = await inspectMortixZip(zipBuf, '/fallback.png')
    const assets = await extractMortixZipAssets(pkg)
    const htmlAsset = assets.find((a) => a.relPath === 'index.html')
    expect(new TextDecoder().decode(htmlAsset?.buffer)).toBe('<html>dd</html>')
  })

  it('automatically unwraps a single top-level directory and ignores __MACOSX and .DS_Store', async () => {
    const zipBuf = buildTestZip([
      { name: 'dist/', data: '', isDirectory: true },
      { name: 'dist/mortix-manifest.json', data: JSON.stringify(sampleManifest), method: 8 },
      { name: 'dist/index.html', data: '<html>wrapped</html>', method: 8 },
      { name: 'dist/assets/app.js', data: 'console.log("wrapped")', method: 8 },
      { name: 'dist/empty.txt', data: '', method: 0 },
      { name: 'dist/icons/icon-192.svg', data: '<svg></svg>', method: 8 },
      { name: 'dist/.DS_Store', data: 'junk', method: 0 },
      { name: '__MACOSX/dist/._index.html', data: 'mac-junk', method: 0 },
      { name: 'Thumbs.db', data: 'win-junk', method: 0 },
    ])

    const pkg = await inspectMortixZip(zipBuf, '/fallback.png')
    expect(pkg.rootPrefix).toBe('dist/')
    const assets = await extractMortixZipAssets(pkg)
    expect(assets.map((a) => a.relPath).sort()).toEqual([
      'assets/app.js',
      'empty.txt',
      'icons/icon-192.svg',
      'index.html',
    ])
  })

  it('rejects Zip Slip traversal paths, symlinks, encrypted entries, and corrupted CRC-32', async () => {
    const zipSlip = buildTestZip([{ name: '../evil.js', data: 'alert(1)' }])
    expect(() => parseZipArchive(zipSlip)).toThrow('不安全的文件路径')

    const symlinkZip = buildTestZip([
      { name: 'secret.txt', data: '/etc/passwd', externalAttr: (0o120777 << 16) >>> 0 },
    ])
    expect(() => parseZipArchive(symlinkZip)).toThrow('符号链接')

    const encryptedZip = buildTestZip([
      { name: 'mortix-manifest.json', data: '{}', flags: 0x0001 },
    ])
    expect(() => parseZipArchive(encryptedZip)).toThrow('加密')

    const corruptZip = buildTestZip([
      { name: 'hello.txt', data: 'hello', method: 8, corruptCrc: true },
    ])
    const parsedCorrupt = parseZipArchive(corruptZip)
    await expect(readZipEntry(parsedCorrupt, 'hello.txt')).rejects.toThrow('CRC-32')
  })

  it('rejects non-ZIP payloads, missing/duplicate manifest, missing declared files, and reserved filenames', async () => {
    const notZip = new TextEncoder().encode('{"hello":true}').buffer
    expect(isZipBytes(notZip)).toBe(false)
    await expect(inspectMortixZip(notZip, '/fallback.png')).rejects.toThrow('无效的 ZIP 文件')

    const noManifest = buildTestZip([{ name: 'index.html', data: '<html></html>' }])
    await expect(inspectMortixZip(noManifest, '/fallback.png')).rejects.toThrow(
      '未找到 mortix-manifest.json',
    )

    const dupManifest = buildTestZip([
      { name: 'app-a/mortix-manifest.json', data: JSON.stringify(sampleManifest) },
      { name: 'app-b/mortix-manifest.json', data: JSON.stringify(sampleManifest) },
    ])
    await expect(inspectMortixZip(dupManifest, '/fallback.png')).rejects.toThrow(
      '找到多个 mortix-manifest.json',
    )

    const missingFile = buildTestZip([
      { name: 'mortix-manifest.json', data: JSON.stringify(sampleManifest) },
      { name: 'index.html', data: '<html></html>' },
    ])
    await expect(inspectMortixZip(missingFile, '/fallback.png')).rejects.toThrow(
      '缺少清单声明的文件',
    )

    const reservedManifest: MortixAppManifest = {
      ...sampleManifest,
      files: ['index.html', 'manifest.webmanifest', 'icons/icon-192.svg'],
    }
    const reservedZip = buildTestZip([
      { name: 'mortix-manifest.json', data: JSON.stringify(reservedManifest) },
      { name: 'index.html', data: '<html></html>' },
      { name: 'manifest.webmanifest', data: '{}' },
      { name: 'icons/icon-192.svg', data: '<svg></svg>' },
    ])
    await expect(inspectMortixZip(reservedZip, '/fallback.png')).rejects.toThrow('保留虚拟文件名')
  })
})
