#!/usr/bin/env node
import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = path.resolve(__dirname, '..')
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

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

function pngChunk(tag, data) {
  const tagBuf = Buffer.from(tag, 'ascii')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(data.length, 0)
  const crcInput = Buffer.concat([tagBuf, data])
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(crcInput), 0)
  return Buffer.concat([lenBuf, crcInput, crcBuf])
}

function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const stride = width * 4
  const scanlines = Buffer.alloc(height * (1 + stride))
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + stride)
    scanlines[rowStart] = 0
    rgba.copy(scanlines, rowStart + 1, y * stride, (y + 1) * stride)
  }

  const idat = zlib.deflateSync(scanlines, { level: 9 })
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

function hexRgb(hex, alpha = 255) {
  const clean = hex.replace(/^#/, '')
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
    a: alpha,
  }
}

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v
}

function cov(distPx) {
  return clamp(0.5 - distPx, 0, 1)
}

function sdRoundedBox(px, py, x0, y0, x1, y1, r) {
  const cx = (x0 + x1) * 0.5
  const cy = (y0 + y1) * 0.5
  const hw = (x1 - x0) * 0.5
  const hh = (y1 - y0) * 0.5
  const radius = Math.min(r, hw, hh)
  const dx = Math.abs(px - cx) - (hw - radius)
  const dy = Math.abs(py - cy) - (hh - radius)
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - radius
}

function sdCircle(px, py, cx, cy, r) {
  return Math.hypot(px - cx, py - cy) - r
}

function sdRing(px, py, cx, cy, r, halfStroke) {
  return Math.abs(Math.hypot(px - cx, py - cy) - r) - halfStroke
}

function sdSegment(px, py, ax, ay, bx, by, halfStroke) {
  const pax = px - ax
  const pay = py - ay
  const bax = bx - ax
  const bay = by - ay
  const denom = bax * bax + bay * bay
  const h = denom > 0 ? clamp((pax * bax + pay * bay) / denom, 0, 1) : 0
  return Math.hypot(pax - bax * h, pay - bay * h) - halfStroke
}

function normalizeAngleRad(rad) {
  const twoPi = Math.PI * 2
  let a = rad % twoPi
  if (a < 0) a += twoPi
  return a
}

function sdArc(px, py, cx, cy, r, halfStroke, startDeg, endDeg) {
  const start = normalizeAngleRad((startDeg * Math.PI) / 180)
  const span = (((endDeg - startDeg) % 360) + 360) % 360
  const spanRad = (span * Math.PI) / 180
  const relAngle = normalizeAngleRad(Math.atan2(py - cy, px - cx) - start)
  if (relAngle <= spanRad) {
    return Math.abs(Math.hypot(px - cx, py - cy) - r) - halfStroke
  }
  const end = start + spanRad
  const sx = cx + r * Math.cos(start)
  const sy = cy + r * Math.sin(start)
  const ex = cx + r * Math.cos(end)
  const ey = cy + r * Math.sin(end)
  return Math.min(Math.hypot(px - sx, py - sy), Math.hypot(px - ex, py - ey)) - halfStroke
}

function blendOver(buf, idx, color, coverage) {
  const srcA = clamp(coverage * (color.a / 255), 0, 1)
  if (srcA <= 0) return

  const srcR = color.r / 255
  const srcG = color.g / 255
  const srcB = color.b / 255

  const dstR = buf[idx] / 255
  const dstG = buf[idx + 1] / 255
  const dstB = buf[idx + 2] / 255
  const dstA = buf[idx + 3] / 255

  const outA = srcA + dstA * (1 - srcA)
  if (outA <= 0) return

  buf[idx] = Math.round(((srcR * srcA + dstR * dstA * (1 - srcA)) / outA) * 255)
  buf[idx + 1] = Math.round(((srcG * srcA + dstG * dstA * (1 - srcA)) / outA) * 255)
  buf[idx + 2] = Math.round(((srcB * srcA + dstB * dstA * (1 - srcA)) / outA) * 255)
  buf[idx + 3] = Math.round(outA * 255)
}

function renderMortixIcon(size, maskable = false) {
  const buf = Buffer.alloc(size * size * 4)
  const bgColor = hexRgb('#18181b')
  const cardLight = hexRgb('#fafafa')
  const accentBlue = hexRgb('#3b82f6')
  const mutedTile = hexRgb('#27272a')
  const borderTile = hexRgb('#3f3f46')

  const padBg = size * 0.06
  const padInner = maskable ? size * 0.22 : size * 0.2
  const gap = size * 0.055
  const inner = size - 2 * padInner
  const tile = (inner - gap) * 0.5
  const r = tile * 0.28
  const x0 = padInner
  const y0 = padInner
  const x1 = padInner + tile + gap
  const y1 = padInner + tile + gap
  const strokeW = Math.max(1, size / 96)
  const dotR = tile * 0.16
  const cxDot = x1 + tile * 0.5
  const cyDot = y1 + tile * 0.5

  for (let y = 0; y < size; y++) {
    const py = y + 0.5
    for (let x = 0; x < size; x++) {
      const px = x + 0.5
      const idx = (y * size + x) * 4

      const bgAlpha = maskable
        ? 1
        : cov(sdRoundedBox(px, py, padBg, padBg, size - padBg, size - padBg, size * 0.22))
      if (bgAlpha <= 0) continue
      blendOver(buf, idx, bgColor, bgAlpha)

      blendOver(buf, idx, cardLight, cov(sdRoundedBox(px, py, x0, y0, x0 + tile, y0 + tile, r)))
      blendOver(buf, idx, accentBlue, cov(sdRoundedBox(px, py, x1, y0, x1 + tile, y0 + tile, r)))

      const dBL = sdRoundedBox(px, py, x0, y1, x0 + tile, y1 + tile, r)
      const dBR = sdRoundedBox(px, py, x1, y1, x1 + tile, y1 + tile, r)
      blendOver(buf, idx, borderTile, cov(dBL))
      blendOver(buf, idx, mutedTile, cov(dBL + strokeW))
      blendOver(buf, idx, borderTile, cov(dBR))
      blendOver(buf, idx, mutedTile, cov(dBR + strokeW))
      blendOver(buf, idx, cardLight, cov(sdCircle(px, py, cxDot, cyDot, dotR)))
    }
  }

  return encodePng(size, size, buf)
}

function renderNotesIcon(size) {
  const buf = Buffer.alloc(size * size * 4)
  const bgColor = hexRgb('#d97706')
  const paper = { r: 255, g: 253, b: 248, a: 255 }
  const line1Color = hexRgb('#b45309')
  const line2Color = hexRgb('#78716c')
  const line3Color = hexRgb('#a8a29e')

  const pad = size * 0.06
  const pLeft = size * 0.24
  const pTop = size * 0.2
  const pRight = size * 0.76
  const pBottom = size * 0.8
  const pRadius = size * 0.08
  const lx0 = size * 0.33
  const lineH = Math.max(2, size * 0.045)
  const lineR = lineH * 0.5

  for (let y = 0; y < size; y++) {
    const py = y + 0.5
    for (let x = 0; x < size; x++) {
      const px = x + 0.5
      const idx = (y * size + x) * 4

      const bgAlpha = cov(sdRoundedBox(px, py, pad, pad, size - pad, size - pad, size * 0.22))
      if (bgAlpha <= 0) continue
      blendOver(buf, idx, bgColor, bgAlpha)
      blendOver(buf, idx, paper, cov(sdRoundedBox(px, py, pLeft, pTop, pRight, pBottom, pRadius)))

      blendOver(
        buf,
        idx,
        line1Color,
        cov(sdRoundedBox(px, py, lx0, size * 0.34, size * 0.66, size * 0.34 + lineH, lineR)),
      )
      blendOver(
        buf,
        idx,
        line2Color,
        cov(sdRoundedBox(px, py, lx0, size * 0.47, size * 0.67, size * 0.47 + lineH, lineR)),
      )
      blendOver(
        buf,
        idx,
        line3Color,
        cov(sdRoundedBox(px, py, lx0, size * 0.6, size * 0.56, size * 0.6 + lineH, lineR)),
      )
    }
  }

  return encodePng(size, size, buf)
}

function renderPomodoroIcon(size) {
  const buf = Buffer.alloc(size * size * 4)
  const bgColor = hexRgb('#dc2626')
  const trackColor = { r: 255, g: 255, b: 255, a: 70 }
  const arcColor = { r: 255, g: 255, b: 255, a: 245 }
  const handColor = { r: 255, g: 255, b: 255, a: 255 }

  const pad = size * 0.06
  const cx = size * 0.5
  const cy = size * 0.5
  const ringR = size * 0.27
  const ringHalfW = Math.max(1.5, size * 0.035)
  const handHalfW = Math.max(1, size * 0.0225)
  const dotR = size * 0.038

  for (let y = 0; y < size; y++) {
    const py = y + 0.5
    for (let x = 0; x < size; x++) {
      const px = x + 0.5
      const idx = (y * size + x) * 4

      const bgAlpha = cov(sdRoundedBox(px, py, pad, pad, size - pad, size - pad, size * 0.22))
      if (bgAlpha <= 0) continue
      blendOver(buf, idx, bgColor, bgAlpha)
      blendOver(buf, idx, trackColor, cov(sdRing(px, py, cx, cy, ringR, ringHalfW)))
      blendOver(buf, idx, arcColor, cov(sdArc(px, py, cx, cy, ringR, ringHalfW, -90, 180)))

      const h1 = cov(sdSegment(px, py, cx, cy, cx, size * 0.35, handHalfW))
      const h2 = cov(sdSegment(px, py, cx, cy, size * 0.61, cy + size * 0.06, handHalfW))
      const dot = cov(sdCircle(px, py, cx, cy, dotR))
      blendOver(buf, idx, handColor, Math.max(h1, h2, dot))
    }
  }

  return encodePng(size, size, buf)
}

async function writeShellIcons(rootDir) {
  const out = path.join(rootDir, 'apps', 'shell', 'public', 'icons')
  await fs.mkdir(out, { recursive: true })
  await fs.writeFile(path.join(out, 'icon-192.png'), renderMortixIcon(192, false))
  await fs.writeFile(path.join(out, 'icon-512.png'), renderMortixIcon(512, false))
  await fs.writeFile(path.join(out, 'maskable-512.png'), renderMortixIcon(512, true))

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <rect x="4" y="4" width="56" height="56" rx="14" fill="#18181b"/>
  <rect x="14" y="14" width="16" height="16" rx="4.5" fill="#fafafa"/>
  <rect x="34" y="14" width="16" height="16" rx="4.5" fill="#3b82f6"/>
  <rect x="14" y="34" width="16" height="16" rx="4.5" fill="#27272a" stroke="#3f3f46" stroke-width="1.5"/>
  <rect x="34" y="34" width="16" height="16" rx="4.5" fill="#27272a" stroke="#3f3f46" stroke-width="1.5"/>
  <circle cx="42" cy="42" r="2.6" fill="#fafafa"/>
</svg>
`
  await fs.writeFile(path.join(rootDir, 'apps', 'shell', 'public', 'favicon.svg'), svg, 'utf8')
}

async function writeExampleIcons(rootDir) {
  const notesOut = path.join(rootDir, 'examples', 'app-notes', 'public', 'icons')
  await fs.mkdir(notesOut, { recursive: true })
  await fs.writeFile(path.join(notesOut, 'icon-192.png'), renderNotesIcon(192))
  await fs.writeFile(path.join(notesOut, 'icon-512.png'), renderNotesIcon(512))

  const pomoOut = path.join(rootDir, 'examples', 'app-pomodoro', 'public', 'icons')
  await fs.mkdir(pomoOut, { recursive: true })
  await fs.writeFile(path.join(pomoOut, 'icon-192.png'), renderPomodoroIcon(192))
  await fs.writeFile(path.join(pomoOut, 'icon-512.png'), renderPomodoroIcon(512))
}

function parseArgs(argv) {
  let target = 'all'
  let root = DEFAULT_ROOT
  let help = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      help = true
    } else if (arg === '--target') {
      target = argv[++i] ?? ''
    } else if (arg === '--root') {
      root = path.resolve(argv[++i] ?? '')
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }
  if (!['shell', 'examples', 'all'].includes(target)) {
    throw new Error(`Invalid --target "${target}" (expected shell, examples, or all)`)
  }
  return { target, root, help }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    console.log('Usage: node scripts/generate-icons.mjs [--target shell|examples|all] [--root <dir>]')
    return
  }
  if (opts.target === 'shell' || opts.target === 'all') {
    await writeShellIcons(opts.root)
  }
  if (opts.target === 'examples' || opts.target === 'all') {
    await writeExampleIcons(opts.root)
  }
  console.log(`Generated icons for target=${opts.target} in ${opts.root}`)
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
