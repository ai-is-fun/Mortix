#!/usr/bin/env node
import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import zlib from 'node:zlib'

const SYMBOLS = new Set(['grid', 'note', 'timer', 'check', 'list', 'spark', 'code', 'chart'])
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
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0 // compression
  ihdr[11] = 0 // filter
  ihdr[12] = 0 // interlace

  const stride = width * 4
  const scanlines = Buffer.alloc(height * (1 + stride))
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + stride)
    scanlines[rowStart] = 0 // filter type 0 (None)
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

function printHelp() {
  console.log(`Usage: node generate-icons.mjs [options]

Generate anti-aliased RGBA PNG icons for Mortix sub-apps using pure Node.js (zero dependencies).

Options:
  --out <dir>       Output directory (default: "public/icons")
  --bg <hex>        6-digit background hex color (default: "#2563eb")
  --fg <hex>        6-digit foreground hex color (default: "#ffffff")
  --symbol <name>   Icon motif: grid | note | timer | check | list | spark | code | chart (default: "grid")
  --sizes <csv>     Comma-separated sizes in 32..1024 (default: "192,512")
  --maskable        Also generate maskable-512.png (full-bleed background with safe padding)
  -h, --help        Show this help message
`)
}

function parseHexColor(value, flagName) {
  const raw = String(value ?? '').trim()
  const match = raw.match(/^#?([0-9a-fA-F]{6})$/)
  if (!match) {
    throw new Error(`Invalid hex color for ${flagName}: "${value}" (expected 6-digit hex like #2563eb)`)
  }
  const hex = match[1]
  return {
    r: Number.parseInt(hex.slice(0, 2), 16),
    g: Number.parseInt(hex.slice(2, 4), 16),
    b: Number.parseInt(hex.slice(4, 6), 16),
  }
}

function parseSizes(csv) {
  const parts = String(csv ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (parts.length === 0) {
    throw new Error('--sizes must contain at least one integer size')
  }
  const sizes = []
  for (const part of parts) {
    if (!/^\d+$/.test(part)) {
      throw new Error(`Invalid size "${part}" in --sizes`)
    }
    const n = Number(part)
    if (n < 32 || n > 1024) {
      throw new Error(`Size ${n} out of allowed range (32..1024)`)
    }
    sizes.push(n)
  }
  return Array.from(new Set(sizes))
}

function parseArgs(argv) {
  const opts = {
    out: 'public/icons',
    bg: '#2563eb',
    fg: '#ffffff',
    symbol: 'grid',
    sizes: '192,512',
    maskable: false,
    help: false,
  }
  const valueFlags = new Map([
    ['--out', 'out'],
    ['--bg', 'bg'],
    ['--fg', 'fg'],
    ['--symbol', 'symbol'],
    ['--sizes', 'sizes'],
  ])
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      opts.help = true
      continue
    }
    if (arg === '--maskable') {
      opts.maskable = true
      continue
    }
    const eqIdx = arg.indexOf('=')
    const flag = eqIdx >= 0 ? arg.slice(0, eqIdx) : arg
    const mapped = valueFlags.get(flag)
    if (!mapped) {
      throw new Error(`Unknown option: ${arg}`)
    }
    const val = eqIdx >= 0 ? arg.slice(eqIdx + 1) : argv[++i]
    if (val === undefined) {
      throw new Error(`Missing value for option: ${flag}`)
    }
    opts[mapped] = val
  }
  return opts
}

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v
}

function coverageFromDist(distPx) {
  return clamp(0.5 - distPx, 0, 1)
}

function sdRoundedRect(px, py, cx, cy, halfW, halfH, r) {
  const dx = Math.abs(px - cx) - (halfW - r)
  const dy = Math.abs(py - cy) - (halfH - r)
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r
}

function sdRoundedBox(px, py, x0, y0, x1, y1, r) {
  const cx = (x0 + x1) * 0.5
  const cy = (y0 + y1) * 0.5
  const hw = (x1 - x0) * 0.5
  const hh = (y1 - y0) * 0.5
  return sdRoundedRect(px, py, cx, cy, hw, hh, Math.min(r, hw, hh))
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
  const capDist = Math.min(Math.hypot(px - sx, py - sy), Math.hypot(px - ex, py - ey))
  return capDist - halfStroke
}

function sdStar4(px, py, cx, cy, outerR, innerR) {
  const x = Math.abs(px - cx)
  const y = Math.abs(py - cy)
  // Two diagonal triangles per quadrant combined cleanly via line SDF
  const d1 = sdSegment(x, y, outerR * 0.02, 0, 0, outerR * 0.02, 0) // unused placeholder avoided below
  void d1
  // Normalized 4-point star via hyperbolic diamond boundary converted to pixel space approximation
  const k = innerR / outerR
  const nx = x / outerR
  const ny = y / outerR
  // Exact boundary of concave 4-point star formed by connecting (1,0)-(k,k)-(0,1)
  const s = nx <= ny ? [nx, ny] : [ny, nx]
  // Segment from (0, 1) to (k, k)
  const ax = 0
  const ay = 1
  const bx = k
  const by = k
  const pax = s[0] - ax
  const pay = s[1] - ay
  const bax = bx - ax
  const bay = by - ay
  const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay), 0, 1)
  const distToEdge = Math.hypot(pax - bax * h, pay - bay * h) * outerR
  // Sign test: cross product of (bx-ax, by-ay) and (s[0]-ax, s[1]-ay)
  const cross = bax * pay - bay * pax
  return cross >= 0 ? -distToEdge : distToEdge
}

function blendOver(buf, idx, color, alpha) {
  if (alpha <= 0) return
  const srcA = clamp(alpha, 0, 1)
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

function renderIcon(size, bgColor, fgColor, symbol, maskable) {
  const buf = Buffer.alloc(size * size * 4)
  const pad = maskable ? 0 : size * 0.06
  const bgRadius = maskable ? 0 : size * 0.22
  const scale = maskable ? 0.72 : 0.88
  const offset = (1 - scale) * 0.5

  const toCanvas = (u) => (offset + u * scale) * size

  for (let y = 0; y < size; y++) {
    const py = y + 0.5
    for (let x = 0; x < size; x++) {
      const px = x + 0.5
      const idx = (y * size + x) * 4

      const bgAlpha = maskable
        ? 1
        : coverageFromDist(sdRoundedBox(px, py, pad, pad, size - pad, size - pad, bgRadius))
      if (bgAlpha <= 0) continue

      blendOver(buf, idx, bgColor, bgAlpha)

      // Map pixel into motif coordinate [0, 1] scaled for maskable vs standard padding
      let fgAlpha = 0
      let softAlpha = 0

      if (symbol === 'grid') {
        const g = 0.075 * scale * size
        const left0 = toCanvas(0.18)
        const tileW = (toCanvas(0.82) - toCanvas(0.18) - g) * 0.5
        const r = tileW * 0.26
        const x0 = left0
        const x1 = left0 + tileW + g
        const y0 = left0
        const y1 = left0 + tileW + g

        const dTL = sdRoundedBox(px, py, x0, y0, x0 + tileW, y0 + tileW, r)
        const dTR = sdRoundedBox(px, py, x1, y0, x1 + tileW, y0 + tileW, r)
        const dBL = sdRoundedBox(px, py, x0, y1, x0 + tileW, y1 + tileW, r)
        const dBR = sdRoundedBox(px, py, x1, y1, x1 + tileW, y1 + tileW, r)
        fgAlpha = Math.max(coverageFromDist(dTL), coverageFromDist(dBL), coverageFromDist(dBR))
        softAlpha = coverageFromDist(dTR) * 0.55
      } else if (symbol === 'note') {
        const sheet = sdRoundedBox(
          px,
          py,
          toCanvas(0.22),
          toCanvas(0.18),
          toCanvas(0.78),
          toCanvas(0.82),
          0.09 * scale * size,
        )
        const sw = 0.032 * scale * size
        const l1 = sdSegment(px, py, toCanvas(0.32), toCanvas(0.35), toCanvas(0.68), toCanvas(0.35), sw)
        const l2 = sdSegment(px, py, toCanvas(0.32), toCanvas(0.50), toCanvas(0.68), toCanvas(0.50), sw)
        const l3 = sdSegment(px, py, toCanvas(0.32), toCanvas(0.65), toCanvas(0.56), toCanvas(0.65), sw)
        const sheetCov = coverageFromDist(sheet)
        const lineCut = Math.max(coverageFromDist(l1), coverageFromDist(l2), coverageFromDist(l3))
        fgAlpha = sheetCov * (1 - lineCut)
        softAlpha = sheetCov * lineCut * 0.35
      } else if (symbol === 'timer') {
        const cx = size * 0.5
        const cy = size * 0.5
        const r = 0.28 * scale * size
        const stroke = 0.04 * scale * size
        const track = sdRing(px, py, cx, cy, r, stroke)
        const arc = sdArc(px, py, cx, cy, r, stroke, -90, 175)
        const h1 = sdSegment(px, py, cx, cy, cx, toCanvas(0.33), 0.025 * scale * size)
        const h2 = sdSegment(px, py, cx, cy, toCanvas(0.62), toCanvas(0.56), 0.025 * scale * size)
        const dot = sdCircle(px, py, cx, cy, 0.04 * scale * size)
        softAlpha = coverageFromDist(track) * 0.32
        fgAlpha = Math.max(
          coverageFromDist(arc),
          coverageFromDist(h1),
          coverageFromDist(h2),
          coverageFromDist(dot),
        )
      } else if (symbol === 'check') {
        const cx = size * 0.5
        const cy = size * 0.5
        const ring = sdRing(px, py, cx, cy, 0.31 * scale * size, 0.032 * scale * size)
        const sw = 0.046 * scale * size
        const s1 = sdSegment(px, py, toCanvas(0.32), toCanvas(0.51), toCanvas(0.45), toCanvas(0.64), sw)
        const s2 = sdSegment(px, py, toCanvas(0.45), toCanvas(0.64), toCanvas(0.69), toCanvas(0.37), sw)
        softAlpha = coverageFromDist(ring) * 0.38
        fgAlpha = Math.max(coverageFromDist(s1), coverageFromDist(s2))
      } else if (symbol === 'list') {
        const rDot = 0.042 * scale * size
        const sw = 0.038 * scale * size
        const rows = [0.30, 0.50, 0.70]
        const ends = [0.78, 0.68, 0.74]
        for (let i = 0; i < rows.length; i++) {
          const ry = toCanvas(rows[i])
          const dot = sdCircle(px, py, toCanvas(0.24), ry, rDot)
          const bar = sdSegment(px, py, toCanvas(0.36), ry, toCanvas(ends[i]), ry, sw)
          fgAlpha = Math.max(fgAlpha, coverageFromDist(dot), coverageFromDist(bar))
        }
      } else if (symbol === 'spark') {
        const mainStar = sdStar4(px, py, toCanvas(0.46), toCanvas(0.52), 0.30 * scale * size, 0.08 * scale * size)
        const subStar = sdStar4(px, py, toCanvas(0.73), toCanvas(0.27), 0.11 * scale * size, 0.032 * scale * size)
        fgAlpha = coverageFromDist(mainStar)
        softAlpha = coverageFromDist(subStar) * 0.85
      } else if (symbol === 'code') {
        const sw = 0.038 * scale * size
        const lTop = sdSegment(px, py, toCanvas(0.38), toCanvas(0.33), toCanvas(0.21), toCanvas(0.50), sw)
        const lBot = sdSegment(px, py, toCanvas(0.21), toCanvas(0.50), toCanvas(0.38), toCanvas(0.67), sw)
        const rTop = sdSegment(px, py, toCanvas(0.62), toCanvas(0.33), toCanvas(0.79), toCanvas(0.50), sw)
        const rBot = sdSegment(px, py, toCanvas(0.79), toCanvas(0.50), toCanvas(0.62), toCanvas(0.67), sw)
        const slash = sdSegment(px, py, toCanvas(0.55), toCanvas(0.28), toCanvas(0.45), toCanvas(0.72), sw * 0.85)
        fgAlpha = Math.max(
          coverageFromDist(lTop),
          coverageFromDist(lBot),
          coverageFromDist(rTop),
          coverageFromDist(rBot),
        )
        softAlpha = coverageFromDist(slash) * 0.72
      } else if (symbol === 'chart') {
        const r = 0.035 * scale * size
        const b1 = sdRoundedBox(px, py, toCanvas(0.22), toCanvas(0.54), toCanvas(0.36), toCanvas(0.76), r)
        const b2 = sdRoundedBox(px, py, toCanvas(0.43), toCanvas(0.38), toCanvas(0.57), toCanvas(0.76), r)
        const b3 = sdRoundedBox(px, py, toCanvas(0.64), toCanvas(0.22), toCanvas(0.78), toCanvas(0.76), r)
        const base = sdSegment(px, py, toCanvas(0.18), toCanvas(0.78), toCanvas(0.82), toCanvas(0.78), 0.024 * scale * size)
        fgAlpha = Math.max(coverageFromDist(b1), coverageFromDist(b2), coverageFromDist(b3))
        softAlpha = coverageFromDist(base) * 0.5
      }

      if (softAlpha > 0) {
        blendOver(buf, idx, fgColor, softAlpha * bgAlpha)
      }
      if (fgAlpha > 0) {
        blendOver(buf, idx, fgColor, fgAlpha * bgAlpha)
      }
    }
  }

  return encodePng(size, size, buf)
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    printHelp()
    return
  }

  const symbol = opts.symbol.trim().toLowerCase()
  if (!SYMBOLS.has(symbol)) {
    throw new Error(`Unsupported symbol "${opts.symbol}". Choose one of: ${Array.from(SYMBOLS).join(', ')}`)
  }

  const bgColor = parseHexColor(opts.bg, '--bg')
  const fgColor = parseHexColor(opts.fg, '--fg')
  const sizes = parseSizes(opts.sizes)
  const outDir = path.resolve(opts.out)

  await fs.mkdir(outDir, { recursive: true })

  for (const size of sizes) {
    const filePath = path.join(outDir, `icon-${size}.png`)
    const png = renderIcon(size, bgColor, fgColor, symbol, false)
    await fs.writeFile(filePath, png)
    console.log(`[generate-icons] Wrote ${filePath} (${size}x${size}, ${png.length} bytes)`)
  }

  if (opts.maskable) {
    const filePath = path.join(outDir, 'maskable-512.png')
    const png = renderIcon(512, bgColor, fgColor, symbol, true)
    await fs.writeFile(filePath, png)
    console.log(`[generate-icons] Wrote ${filePath} (512x512 maskable, ${png.length} bytes)`)
  }
}

main().catch((err) => {
  console.error(`[generate-icons] Error: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
