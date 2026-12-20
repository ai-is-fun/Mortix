import type { InstalledAppRecord, MortixAccount } from '@mortix/sdk'
import { ApiError, apiJson } from './api.js'
import { getSetting, setSetting } from './db.js'

export interface LauncherOrderResponse {
  ok: boolean
  appIds: string[]
  updatedAt: number | null
}

const LAUNCHER_ORDER_CACHE_KEY = 'mortix:launcher-order:cache'

export interface LauncherOrderCacheSnapshot {
  userId: string | null
  appIds: string[]
}

function localSettingKey(userId: string | null): string {
  return `launcherOrder:${userId ? `user:${userId}` : 'anon'}`
}

function getCacheStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function readCachedLauncherOrderSnapshot(): LauncherOrderCacheSnapshot | null {
  const storage = getCacheStorage()
  if (!storage) return null
  try {
    const raw = storage.getItem(LAUNCHER_ORDER_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const record = parsed as { userId?: unknown; appIds?: unknown }
    return {
      userId: typeof record.userId === 'string' ? record.userId : null,
      appIds: normalizeOrderIds(record.appIds),
    }
  } catch {
    return null
  }
}

export function readCachedLauncherOrderSync(): string[] {
  return readCachedLauncherOrderSnapshot()?.appIds ?? []
}

export function writeCachedLauncherOrderSync(
  userId: string | null,
  appIds: string[],
): void {
  const storage = getCacheStorage()
  if (!storage) return
  try {
    storage.setItem(
      LAUNCHER_ORDER_CACHE_KEY,
      JSON.stringify({ userId, appIds: normalizeOrderIds(appIds) }),
    )
  } catch {
    // 隐私模式或存储不可用时忽略同步缓存
  }
}

function normalizeOrderIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const id = item.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    result.push(id)
  }
  return result
}

export async function readLocalLauncherOrder(userId: string | null): Promise<string[]> {
  try {
    return normalizeOrderIds(await getSetting<unknown>(localSettingKey(userId)))
  } catch {
    return []
  }
}

export async function writeLocalLauncherOrder(
  userId: string | null,
  appIds: string[],
): Promise<void> {
  const normalized = normalizeOrderIds(appIds)
  writeCachedLauncherOrderSync(userId, normalized)
  try {
    await setSetting(localSettingKey(userId), normalized)
  } catch {
    // 本地存储不可用时仅影响离线缓存，不影响当前会话排序
  }
}

export async function fetchCloudLauncherOrder(): Promise<string[]> {
  const data = await apiJson<LauncherOrderResponse>('/api/launcher/order')
  return normalizeOrderIds(data.appIds)
}

export async function saveCloudLauncherOrder(appIds: string[]): Promise<void> {
  await apiJson<LauncherOrderResponse>('/api/launcher/order', {
    method: 'PUT',
    body: JSON.stringify({ appIds }),
  })
}

export function applyLauncherOrder(
  apps: InstalledAppRecord[],
  orderIds: string[],
): InstalledAppRecord[] {
  const byId = new Map(apps.map((app) => [app.id, app]))
  const ordered: InstalledAppRecord[] = []
  for (const id of orderIds) {
    const app = byId.get(id)
    if (!app) continue
    ordered.push(app)
    byId.delete(id)
  }
  for (const app of apps) {
    if (!byId.has(app.id)) continue
    ordered.push(app)
    byId.delete(app.id)
  }
  return ordered
}

export interface LauncherOrderSyncResult {
  userId: string | null
  orderIds: string[]
}

/**
 * 登录态变化时同步启动台排序：
 * - 未登录：使用匿名本地排序
 * - 登录：云端优先；云端为空时上传本地排序（优先该用户本地缓存，其次匿名顺序）
 * - 网络异常：退回本地缓存，不影响启动台使用
 */
export async function syncLauncherOrderOnAuth(
  user: MortixAccount | null,
): Promise<LauncherOrderSyncResult> {
  const snapshot = readCachedLauncherOrderSnapshot()
  if (!user) {
    const anonOrder = await readLocalLauncherOrder(null)
    if (anonOrder.length > 0) {
      writeCachedLauncherOrderSync(null, anonOrder)
      return { userId: null, orderIds: anonOrder }
    }
    if (snapshot && snapshot.appIds.length > 0) {
      return { userId: snapshot.userId, orderIds: snapshot.appIds }
    }
    return { userId: null, orderIds: [] }
  }
  let cachedUserOrder = await readLocalLauncherOrder(user.id)
  if (cachedUserOrder.length === 0 && snapshot?.userId === user.id) {
    cachedUserOrder = snapshot.appIds
  }
  try {
    const cloudIds = await fetchCloudLauncherOrder()
    if (cloudIds.length > 0) {
      await writeLocalLauncherOrder(user.id, cloudIds)
      return { userId: user.id, orderIds: cloudIds }
    }
    const candidate =
      cachedUserOrder.length > 0 ? cachedUserOrder : await readLocalLauncherOrder(null)
    if (candidate.length > 0) {
      await writeLocalLauncherOrder(user.id, candidate)
      try {
        await saveCloudLauncherOrder(candidate)
      } catch {
        // 上传失败时保留本地排序，下次拖拽或登录时会继续同步
      }
      return { userId: user.id, orderIds: candidate }
    }
    await writeLocalLauncherOrder(user.id, [])
    return { userId: user.id, orderIds: [] }
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      const anonOrder = await readLocalLauncherOrder(null)
      return {
        userId: null,
        orderIds: anonOrder.length > 0 ? anonOrder : (snapshot?.appIds ?? []),
      }
    }
    return {
      userId: user.id,
      orderIds:
        cachedUserOrder.length > 0 ? cachedUserOrder : await readLocalLauncherOrder(null),
    }
  }
}

/**
 * 拖拽排序后保存：始终写入本地缓存；登录状态下同步写入云端。
 * 返回 false 表示云端同步失败（本地已保存）。
 */
export async function persistLauncherOrder(
  user: MortixAccount | null,
  orderIds: string[],
): Promise<boolean> {
  await writeLocalLauncherOrder(user?.id ?? null, orderIds)
  if (!user) return true
  try {
    await saveCloudLauncherOrder(orderIds)
    return true
  } catch {
    return false
  }
}
