import { createMortixSyncEngine, type MortixAppSync } from '@mortix/sdk'
import { getMortixBasePath } from './base-url.js'

const engines = new Map<string, MortixAppSync>()

export function getAppSyncEngine(appId: string): MortixAppSync {
  let engine = engines.get(appId)
  if (!engine) {
    engine = createMortixSyncEngine({
      appId,
      apiBase: getMortixBasePath().replace(/\/+$/, ''),
      autoFlushDelayMs: 400,
    })
    engines.set(appId, engine)
  }
  return engine
}

export async function flushAllAppOutbox(appIds: string[], timeoutMs = 12000): Promise<void> {
  if (appIds.length === 0) return
  const tasks = appIds.map(async (appId) => {
    try {
      await Promise.race([
        getAppSyncEngine(appId).flush(),
        new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
      ])
    } catch {
      // 单个应用同步失败不影响其他应用
    }
  })
  await Promise.allSettled(tasks)
}

export async function clearAppSyncLocalState(appId: string): Promise<void> {
  const engine = engines.get(appId) ?? getAppSyncEngine(appId)
  try {
    await engine.clear()
  } catch {
    // ignore local sync cleanup failures
  }
}
