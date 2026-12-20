import type { InstalledAppRecord, MortixAccount } from '@mortix/sdk'
import { apiJson } from './api.js'
import { getSetting, setSetting } from './db.js'

export interface LauncherOrderResponse {
  ok: boolean
  appIds: string[]
  updatedAt: number | null
}

const LAUNCHER_ORDER_SETTING_KEY = 'launcherOrder'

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

export async function readLocalLauncherOrder(): Promise<string[]> {
  try {
    return normalizeOrderIds(await getSetting<unknown>(LAUNCHER_ORDER_SETTING_KEY))
  } catch {
    return []
  }
}

export async function writeLocalLauncherOrder(appIds: string[]): Promise<void> {
  try {
    await setSetting(LAUNCHER_ORDER_SETTING_KEY, normalizeOrderIds(appIds))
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
 * - 未登录：直接使用 IndexedDB 中的本地排序
 * - 登录：云端优先；云端为空时上传本地排序
 * - 网络异常：退回本地排序，不影响启动台使用
 */
export async function syncLauncherOrderOnAuth(
  user: MortixAccount | null,
): Promise<LauncherOrderSyncResult> {
  const localIds = await readLocalLauncherOrder()
  if (!user) {
    return { userId: null, orderIds: localIds }
  }
  try {
    const cloudIds = await fetchCloudLauncherOrder()
    if (cloudIds.length > 0) {
      await writeLocalLauncherOrder(cloudIds)
      return { userId: user.id, orderIds: cloudIds }
    }
    if (localIds.length > 0) {
      try {
        await saveCloudLauncherOrder(localIds)
      } catch {
        // 上传失败时保留本地排序，下次拖拽或登录时会继续同步
      }
      return { userId: user.id, orderIds: localIds }
    }
    return { userId: user.id, orderIds: [] }
  } catch {
    return { userId: user.id, orderIds: localIds }
  }
}

/**
 * 拖拽排序后保存：始终写入 IndexedDB 本地排序；登录状态下同步写入云端。
 * 返回 false 表示云端同步失败（本地已保存）。
 */
export async function persistLauncherOrder(
  user: MortixAccount | null,
  orderIds: string[],
): Promise<boolean> {
  const normalized = normalizeOrderIds(orderIds)
  await writeLocalLauncherOrder(normalized)
  if (!user) return true
  try {
    await saveCloudLauncherOrder(normalized)
    return true
  } catch {
    return false
  }
}
