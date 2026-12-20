import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MORTIX_RPC_CHANNEL,
  type InstalledAppRecord,
  type RpcEvent,
  type RpcRequest,
  type RpcResponse,
} from '@mortix/sdk'
import { createHostBridge, sanitizeHostMenuAnchor } from '../host-bridge.js'

interface FakeWindow {
  location: { origin: string }
  addEventListener: (type: string, listener: (event: MessageEvent) => void) => void
  removeEventListener: (type: string, listener: (event: MessageEvent) => void) => void
  dispatchMessage: (event: { origin?: string; source?: unknown; data?: unknown }) => void
}

function createFakeWindow(): FakeWindow {
  const listeners = new Set<(event: MessageEvent) => void>()
  return {
    location: { origin: 'https://mortix.test' },
    addEventListener(type, listener) {
      if (type === 'message') listeners.add(listener)
    },
    removeEventListener(type, listener) {
      if (type === 'message') listeners.delete(listener)
    },
    dispatchMessage(event) {
      for (const listener of listeners) {
        listener({
          origin: event.origin ?? 'https://mortix.test',
          source: event.source ?? null,
          data: event.data,
        } as MessageEvent)
      }
    },
  }
}

const demoApp: InstalledAppRecord = {
  id: 'demo-app',
  manifest: {
    schemaVersion: 1,
    id: 'demo-app',
    name: '示例应用',
    version: '1.0.0',
    description: '',
    entry: 'index.html',
    icons: [],
    files: ['index.html'],
  },
  sourceUrl: 'https://example.com/apps/demo-app/mortix-manifest.json',
  installedAt: 1,
  updatedAt: 1,
  totalBytes: 0,
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('host bridge host menu', () => {
  it('acknowledges host menu registration and forwards sanitized open events', async () => {
    const win = createFakeWindow()
    vi.stubGlobal('window', win)

    const onHostMenuRegister = vi.fn()
    const onHostMenuOpen = vi.fn()
    const bridge = createHostBridge({
      onToast: vi.fn(),
      getTheme: () => 'light',
      onHostMenuRegister,
      onHostMenuOpen,
    })

    const sourceWindow = { postMessage: vi.fn() }
    bridge.attach({ contentWindow: sourceWindow } as unknown as HTMLIFrameElement, demoApp)

    const request: RpcRequest = {
      channel: MORTIX_RPC_CHANNEL,
      type: 'request',
      requestId: 'req_1',
      method: 'host.menu.register',
    }
    win.dispatchMessage({ source: sourceWindow, data: request })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(onHostMenuRegister).toHaveBeenCalledWith(demoApp)
    expect(sourceWindow.postMessage).toHaveBeenCalledTimes(1)
    const response = sourceWindow.postMessage.mock.calls[0]?.[0] as RpcResponse
    expect(response).toMatchObject({
      channel: MORTIX_RPC_CHANNEL,
      type: 'response',
      requestId: 'req_1',
      ok: true,
      result: { supported: true, shellHeaderHidden: true },
    })
    expect(sourceWindow.postMessage.mock.calls[0]?.[1]).toBe('https://mortix.test')

    const event: RpcEvent = {
      channel: MORTIX_RPC_CHANNEL,
      type: 'event',
      event: 'host-menu-open',
      payload: {
        anchor: { top: 10, right: 100, bottom: 40, left: 60, width: 40, height: 30 },
      },
    }
    win.dispatchMessage({ source: sourceWindow, data: event })

    expect(onHostMenuOpen).toHaveBeenCalledWith(
      {
        top: 10,
        right: 100,
        bottom: 40,
        left: 60,
        width: 40,
        height: 30,
      },
      'menu',
    )

    const switcherEvent: RpcEvent = {
      channel: MORTIX_RPC_CHANNEL,
      type: 'event',
      event: 'host-menu-open',
      payload: { view: 'switcher' },
    }
    win.dispatchMessage({ source: sourceWindow, data: switcherEvent })
    expect(onHostMenuOpen).toHaveBeenLastCalledWith(undefined, 'switcher')

    bridge.destroy()
  })

  it('routes background iframe RPCs and broadcasts theme changes to all attached apps', async () => {
    const win = createFakeWindow()
    vi.stubGlobal('window', win)

    const onHostMenuOpen = vi.fn()
    const bridge = createHostBridge({
      onToast: vi.fn(),
      getTheme: () => 'dark',
      onHostMenuOpen,
    })

    const firstWindow = { postMessage: vi.fn() }
    const secondWindow = { postMessage: vi.fn() }
    const firstIframe = { contentWindow: firstWindow } as unknown as HTMLIFrameElement
    const secondIframe = { contentWindow: secondWindow } as unknown as HTMLIFrameElement
    const secondApp: InstalledAppRecord = { ...demoApp, id: 'second-app' }

    bridge.attach(firstIframe, demoApp)
    bridge.attach(secondIframe, secondApp)

    win.dispatchMessage({
      source: firstWindow,
      data: {
        channel: MORTIX_RPC_CHANNEL,
        type: 'request',
        requestId: 'bg_1',
        method: 'theme.get',
      } satisfies RpcRequest,
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const response = firstWindow.postMessage.mock.calls[0]?.[0] as RpcResponse
    expect(response).toMatchObject({
      type: 'response',
      requestId: 'bg_1',
      ok: true,
      result: 'dark',
    })

    win.dispatchMessage({
      source: firstWindow,
      data: {
        channel: MORTIX_RPC_CHANNEL,
        type: 'event',
        event: 'host-menu-open',
        payload: {},
      } satisfies RpcEvent,
    })
    expect(onHostMenuOpen).not.toHaveBeenCalled()

    win.dispatchMessage({
      source: secondWindow,
      data: {
        channel: MORTIX_RPC_CHANNEL,
        type: 'event',
        event: 'host-menu-open',
        payload: {},
      } satisfies RpcEvent,
    })
    expect(onHostMenuOpen).toHaveBeenCalledTimes(1)

    bridge.notifyThemeChange('light')
    expect(firstWindow.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ event: 'theme-change', payload: { theme: 'light' } }),
      'https://mortix.test',
    )
    expect(secondWindow.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ event: 'theme-change', payload: { theme: 'light' } }),
      'https://mortix.test',
    )

    bridge.detach(firstIframe)
    firstWindow.postMessage.mockClear()
    win.dispatchMessage({
      source: firstWindow,
      data: {
        channel: MORTIX_RPC_CHANNEL,
        type: 'request',
        requestId: 'bg_2',
        method: 'theme.get',
      } satisfies RpcRequest,
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(firstWindow.postMessage).not.toHaveBeenCalled()

    bridge.destroy()
  })

  it('ignores messages from other origins or sources', () => {
    const win = createFakeWindow()
    vi.stubGlobal('window', win)

    const onHostMenuRegister = vi.fn()
    const onHostMenuOpen = vi.fn()
    const bridge = createHostBridge({
      onToast: vi.fn(),
      getTheme: () => 'light',
      onHostMenuRegister,
      onHostMenuOpen,
    })

    const sourceWindow = { postMessage: vi.fn() }
    const otherWindow = { postMessage: vi.fn() }
    bridge.attach({ contentWindow: sourceWindow } as unknown as HTMLIFrameElement, demoApp)

    win.dispatchMessage({
      origin: 'https://evil.test',
      source: sourceWindow,
      data: {
        channel: MORTIX_RPC_CHANNEL,
        type: 'event',
        event: 'host-menu-open',
        payload: {},
      } satisfies RpcEvent,
    })
    win.dispatchMessage({
      source: otherWindow,
      data: {
        channel: MORTIX_RPC_CHANNEL,
        type: 'request',
        requestId: 'req_2',
        method: 'host.menu.register',
      } satisfies RpcRequest,
    })

    expect(onHostMenuOpen).not.toHaveBeenCalled()
    expect(onHostMenuRegister).not.toHaveBeenCalled()
    expect(sourceWindow.postMessage).not.toHaveBeenCalled()
    expect(otherWindow.postMessage).not.toHaveBeenCalled()

    bridge.destroy()
  })
})

describe('sanitizeHostMenuAnchor', () => {
  it('keeps finite rectangles and drops invalid input', () => {
    expect(
      sanitizeHostMenuAnchor({ top: 1, right: 2, bottom: 3, left: 4 }),
    ).toEqual({ top: 1, right: 2, bottom: 3, left: 4 })
    expect(
      sanitizeHostMenuAnchor({ top: 1, right: 2, bottom: 3, left: 4, width: 5, height: Number.NaN }),
    ).toEqual({ top: 1, right: 2, bottom: 3, left: 4, width: 5 })
    expect(sanitizeHostMenuAnchor({ top: 1, right: 2, bottom: 3 })).toBeUndefined()
    expect(sanitizeHostMenuAnchor({ top: Number.NaN, right: 2, bottom: 3, left: 4 })).toBeUndefined()
    expect(sanitizeHostMenuAnchor('bad')).toBeUndefined()
  })
})
