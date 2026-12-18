import {
  idbClearApp,
  idbGet,
  idbKeys,
  idbRemove,
  idbSet,
  MORTIX_RPC_CHANNEL,
  type InstalledAppRecord,
  type MortixSyncPullOptions,
  type MortixSyncWriteOptions,
  type ResolvedTheme,
  type RpcEvent,
  type RpcRequest,
  type RpcResponse,
  type ToastVariant,
} from '@mortix/sdk'
import { getAppSyncEngine } from './sync.js'

export interface HostBridgeOptions {
  onToast: (message: string, variant?: ToastVariant) => void
  getTheme: () => ResolvedTheme
}

export interface HostBridge {
  attach(iframe: HTMLIFrameElement | null, app: InstalledAppRecord | null): void
  notifyThemeChange(theme: ResolvedTheme): void
  destroy(): void
}

export function createHostBridge(options: HostBridgeOptions): HostBridge {
  let currentIframe: HTMLIFrameElement | null = null
  let currentApp: InstalledAppRecord | null = null

  function sendResponse(
    targetWindow: WindowProxy,
    requestId: string,
    ok: boolean,
    result?: unknown,
    error?: string,
  ): void {
    const payload: RpcResponse = {
      channel: MORTIX_RPC_CHANNEL,
      type: 'response',
      requestId,
      ok,
      result,
      error,
    }
    targetWindow.postMessage(payload, window.location.origin)
  }

  async function handleRpc(req: RpcRequest, app: InstalledAppRecord): Promise<unknown> {
    const params = (req.params ?? {}) as Record<string, unknown>

    switch (req.method) {
      case 'storage.get': {
        if (typeof params.key !== 'string' || !params.key) {
          throw new Error('storage.get 需要非空字符串 key')
        }
        return idbGet(app.id, params.key)
      }
      case 'storage.set': {
        if (typeof params.key !== 'string' || !params.key) {
          throw new Error('storage.set 需要非空字符串 key')
        }
        await idbSet(app.id, params.key, params.value)
        return undefined
      }
      case 'storage.remove': {
        if (typeof params.key !== 'string' || !params.key) {
          throw new Error('storage.remove 需要非空字符串 key')
        }
        await idbRemove(app.id, params.key)
        return undefined
      }
      case 'storage.keys': {
        return idbKeys(app.id)
      }
      case 'storage.clear': {
        await idbClearApp(app.id)
        return undefined
      }
      case 'notify': {
        const message = typeof params.message === 'string' ? params.message.trim() : ''
        if (!message) return undefined
        const variant =
          params.variant === 'success' ||
          params.variant === 'warning' ||
          params.variant === 'error' ||
          params.variant === 'info'
            ? params.variant
            : 'info'
        options.onToast(`${app.manifest.name}：${message}`, variant)
        return undefined
      }
      case 'theme.get': {
        return options.getTheme()
      }
      case 'app.getInfo': {
        return {
          id: app.id,
          name: app.manifest.name,
          version: app.manifest.version,
          mode: 'embedded' as const,
        }
      }
      case 'sync.status': {
        return getAppSyncEngine(app.id).status()
      }
      case 'sync.upsert': {
        const collection = typeof params.collection === 'string' ? params.collection : ''
        const recordId = typeof params.recordId === 'string' ? params.recordId : ''
        const writeOptions = (params.options ?? undefined) as MortixSyncWriteOptions | undefined
        return getAppSyncEngine(app.id).upsert(collection, recordId, params.payload, writeOptions)
      }
      case 'sync.delete': {
        const collection = typeof params.collection === 'string' ? params.collection : ''
        const recordId = typeof params.recordId === 'string' ? params.recordId : ''
        const writeOptions = (params.options ?? undefined) as MortixSyncWriteOptions | undefined
        return getAppSyncEngine(app.id).delete(collection, recordId, writeOptions)
      }
      case 'sync.flush': {
        return getAppSyncEngine(app.id).flush()
      }
      case 'sync.pull': {
        const pullOptions = (params.options ?? undefined) as MortixSyncPullOptions | undefined
        return getAppSyncEngine(app.id).pull(pullOptions)
      }
      case 'sync.getCursor': {
        return getAppSyncEngine(app.id).getCursor()
      }
      case 'sync.setCursor': {
        if (typeof params.seq !== 'number' || !Number.isFinite(params.seq)) {
          throw new Error('sync.setCursor 需要数字 seq')
        }
        await getAppSyncEngine(app.id).setCursor(params.seq)
        return undefined
      }
      case 'sync.getPendingCount': {
        return getAppSyncEngine(app.id).getPendingCount()
      }
      case 'sync.getConflicts': {
        return getAppSyncEngine(app.id).getConflicts()
      }
      case 'sync.resolveConflict': {
        const id = typeof params.id === 'string' ? params.id : ''
        if (!id) throw new Error('sync.resolveConflict 需要冲突 id')
        if (params.resolution !== 'keep-local' && params.resolution !== 'keep-server') {
          throw new Error('resolution 只能为 keep-local 或 keep-server')
        }
        await getAppSyncEngine(app.id).resolveConflict(id, params.resolution)
        return undefined
      }
      case 'sync.clear': {
        await getAppSyncEngine(app.id).clear()
        return undefined
      }
      default:
        throw new Error(`不支持的 RPC 方法：${String(req.method)}`)
    }
  }

  const onMessage = (event: MessageEvent) => {
    if (event.origin !== window.location.origin) return
    if (!currentIframe?.contentWindow || event.source !== currentIframe.contentWindow) return
    if (!currentApp) return

    const data = event.data as RpcRequest | undefined
    if (!data || typeof data !== 'object') return
    if (data.channel !== MORTIX_RPC_CHANNEL || data.type !== 'request') return
    if (typeof data.requestId !== 'string') return

    const sourceWindow = event.source as WindowProxy
    const app = currentApp

    void handleRpc(data, app)
      .then((result) => {
        sendResponse(sourceWindow, data.requestId, true, result)
      })
      .catch((err) => {
        sendResponse(
          sourceWindow,
          data.requestId,
          false,
          undefined,
          err instanceof Error ? err.message : 'RPC 执行失败',
        )
      })
  }

  window.addEventListener('message', onMessage)

  return {
    attach(iframe, app) {
      currentIframe = iframe
      currentApp = app
    },
    notifyThemeChange(theme) {
      if (!currentIframe?.contentWindow) return
      const ev: RpcEvent = {
        channel: MORTIX_RPC_CHANNEL,
        type: 'event',
        event: 'theme-change',
        payload: { theme },
      }
      currentIframe.contentWindow.postMessage(ev, window.location.origin)
    },
    destroy() {
      window.removeEventListener('message', onMessage)
      currentIframe = null
      currentApp = null
    },
  }
}
