#!/usr/bin/env node
import { execFileSync } from 'node:child_process'

const input = process.argv[2]

if (!input) {
  console.error('用法: node scripts/verify-host-runtime.mjs <https://your-mortix-host>')
  process.exit(1)
}

const base = input.replace(/\/+$/, '')
const endpoint = `${base}/api/host/version`

let info
try {
  const res = await fetch(endpoint, { cache: 'no-store' })
  if (!res.ok) {
    console.error(`获取宿主版本失败: HTTP ${res.status} (${endpoint})`)
    process.exit(1)
  }
  info = await res.json()
} catch (err) {
  console.error(`无法请求 ${endpoint}: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
}

let localHead = process.env.GITHUB_SHA?.trim() || ''
if (!localHead) {
  try {
    localHead = execFileSync('git', ['rev-parse', 'HEAD']).toString().trim()
  } catch {
    localHead = ''
  }
}

console.log(
  JSON.stringify(
    {
      endpoint,
      deployed: {
        version: info.version ?? null,
        buildId: info.buildId ?? null,
        shellVersion: info.shellVersion ?? null,
        runtimeVersion: info.runtimeVersion ?? null,
        runtimeSha256: info.runtimeSha256 ?? null,
        sourceCommit: info.sourceCommit ?? null,
        builtAt: info.builtAt ?? null,
      },
      localHead: localHead || null,
    },
    null,
    2,
  ),
)

if (!localHead) {
  console.warn('无法获取本地 git HEAD，跳过一致性比对')
  process.exit(0)
}

if (!info.sourceCommit || info.sourceCommit === 'unknown') {
  console.error('线上宿主版本信息未记录 sourceCommit，无法确认是否与仓库 HEAD 一致')
  process.exit(2)
}

if (info.sourceCommit !== localHead) {
  console.error(`不一致：线上运行时来自 ${info.sourceCommit}，本地 HEAD 为 ${localHead}`)
  process.exit(1)
}

console.log('一致：线上宿主运行时与本地 HEAD 相同')
