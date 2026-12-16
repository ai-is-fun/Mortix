import { validateRegistryIndex, type MortixRegistryIndex } from '@mortix/sdk'
import { saveRegistry, type RegistryRecord } from './db.js'

export interface RegistryFetchResult {
  record: RegistryRecord
  index: MortixRegistryIndex
  fromCache: boolean
  error?: string
}

export async function fetchRegistryIndex(record: RegistryRecord): Promise<RegistryFetchResult> {
  try {
    const res = await fetch(record.url, { mode: 'cors', cache: 'no-store' })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`)
    }
    const raw = (await res.json()) as unknown
    const index = validateRegistryIndex(raw, record.url)
    const updated: RegistryRecord = {
      ...record,
      lastFetchedAt: Date.now(),
      cachedIndex: index,
    }
    await saveRegistry(updated)
    return { record: updated, index, fromCache: false }
  } catch (err) {
    const message = err instanceof Error ? err.message : '商店源拉取失败'
    if (record.cachedIndex) {
      return {
        record,
        index: record.cachedIndex,
        fromCache: true,
        error: `离线回退到上次缓存（${message}）`,
      }
    }
    throw new Error(`无法加载商店源 (${record.url})：${message}`)
  }
}

export function normalizeRegistryUrl(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) throw new Error('请输入有效的商店索引 URL')
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error(`无效的 URL：${trimmed}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('仅支持 http 或 https 协议')
  }
  if (!url.pathname.endsWith('.json')) {
    const base = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`
    url.pathname = `${base}registry.json`
  }
  url.hash = ''
  return url.toString()
}
