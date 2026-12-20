import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMortixApp } from '../client.js'
import { MORTIX_RPC_CHANNEL } from '../protocol.js'
import type { RpcRequest, RpcResponse } from '../types.js'

type MessageListener = (event: MessageEvent) => void

interface FakeWindow {
  location: { origin: string; pathname: string }
  self: unknown
  top: unknown
  parent: { postMessage: ReturnType<typeof vi.fn> }
  addEventListener: (type: string, listener: MessageListener) => void
  removeEventListener: (type: string, listener: MessageListener) => void
  dispatchMessage: (data: unknown, origin?: string) => void
}

function createFakeWindow(options: { embedded?: boolean; handleRequest?: (req: RpcRequest) => RpcResponse } = {}): FakeWindow {
  const listeners = new Set<MessageListener>()
  const win = {
    location: { origin: 'https://mortix.test', pathname: '/p/demo-app/' },
    self: null as unknown,
    top: null as unknown,
    parent: { postMessage: vi.fn() },
    addEventListener(type: string, listener: MessageListener) {
      if (type === 'message') listeners.add(listener)
    },
    removeEventListener(type: string, listener: MessageListener) {
      if (type === 'message') listeners.delete(listener)
    },
    dispatchMessage(data: unknown, origin = 'https://mortix.test') {
      for (const listener of listeners) {
        listener({ origin, data } as MessageEvent)
      }
    },
  } as FakeWindow

  win.self = win
  win.top = options.embedded === false ? win : {}
  win.parent.postMessage.mockImplementation((message: unknown) => {
    const req = message as RpcRequest
    if (req?.type === 'request' && options.handleRequest) {
      const response = options.handleRequest(req)
      win.dispatchMessage(response)
    }
  })
  return win
}

function registerResponse(req: RpcRequest, result: unknown, ok = true): RpcResponse {
  return {
    channel: MORTIX_RPC_CHANNEL,
    type: 'response',
    requestId: req.requestId,
    ok,
    result,
    error: ok ? undefined : '不支持的 RPC 方法：host.menu.register',
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Mortix SDK host menu', () => {
  it('registers host header takeover and opens the shell menu with an anchor event', async () => {
    const win = createFakeWindow({
      handleRequest: (req) =>
        registerResponse(req, { supported: true, shellHeaderHidden: true }),
    })
    vi.stubGlobal('window', win)

    const mortix = createMortixApp({ appId: 'demo-app' })
    expect(mortix.mode).toBe('embedded')

    await expect(mortix.hostMenu.register()).resolves.toEqual({
      supported: true,
      shellHeaderHidden: true,
    })

    const registerCall = win.parent.postMessage.mock.calls[0]
    expect(registerCall?.[0]).toMatchObject({
      channel: MORTIX_RPC_CHANNEL,
      type: 'request',
      method: 'host.menu.register',
    })
    expect(registerCall?.[1]).toBe('https://mortix.test')

    mortix.hostMenu.open({ top: 10, right: 100, bottom: 40, left: 60, width: 40, height: 30 })

    const openCall = win.parent.postMessage.mock.calls[1]
    expect(openCall?.[0]).toMatchObject({
      channel: MORTIX_RPC_CHANNEL,
      type: 'event',
      event: 'host-menu-open',
      payload: {
        anchor: { top: 10, right: 100, bottom: 40, left: 60, width: 40, height: 30 },
      },
    })
    expect(openCall?.[1]).toBe('https://mortix.test')
  })

  it('treats unsupported shells or invalid anchors gracefully', async () => {
    const win = createFakeWindow({
      handleRequest: (req) => registerResponse(req, undefined, false),
    })
    vi.stubGlobal('window', win)

    const mortix = createMortixApp({ appId: 'demo-app' })
    await expect(mortix.hostMenu.register()).resolves.toEqual({
      supported: false,
      shellHeaderHidden: false,
    })

    mortix.hostMenu.open({
      top: Number.NaN,
      right: 100,
      bottom: 40,
      left: 60,
    })
    const openCall = win.parent.postMessage.mock.calls[1]
    expect(openCall?.[0]).toMatchObject({
      event: 'host-menu-open',
      payload: {},
    })
  })

  it('requests the app switcher view directly', async () => {
    const win = createFakeWindow({
      handleRequest: (req) =>
        registerResponse(req, { supported: true, shellHeaderHidden: true }),
    })
    vi.stubGlobal('window', win)

    const mortix = createMortixApp({ appId: 'demo-app' })
    await mortix.hostMenu.register()

    mortix.hostMenu.openAppSwitcher({ top: 10, right: 100, bottom: 40, left: 60 })
    const switcherCall = win.parent.postMessage.mock.calls[1]
    expect(switcherCall?.[0]).toMatchObject({
      channel: MORTIX_RPC_CHANNEL,
      type: 'event',
      event: 'host-menu-open',
      payload: {
        anchor: { top: 10, right: 100, bottom: 40, left: 60 },
        view: 'switcher',
      },
    })

    mortix.hostMenu.open(
      { top: 20, right: 120, bottom: 50, left: 80 },
      { view: 'menu' },
    )
    const menuCall = win.parent.postMessage.mock.calls[2]
    expect(menuCall?.[0]).toMatchObject({
      event: 'host-menu-open',
      payload: {
        anchor: { top: 20, right: 120, bottom: 50, left: 80 },
        view: 'menu',
      },
    })
  })

  it('keeps standalone mode as a no-op', async () => {
    const win = createFakeWindow({ embedded: false })
    vi.stubGlobal('window', win)

    const mortix = createMortixApp({ appId: 'demo-app' })
    expect(mortix.mode).toBe('standalone')
    await expect(mortix.hostMenu.register()).resolves.toEqual({
      supported: false,
      shellHeaderHidden: false,
    })

    mortix.hostMenu.open({ top: 0, right: 10, bottom: 10, left: 0 })
    expect(win.parent.postMessage).not.toHaveBeenCalled()
  })
})
