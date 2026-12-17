import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createShellUpdateController,
  SHELL_AUTO_RELOAD_DELAY_MS,
  SHELL_ERROR_DISMISS_MS,
  SHELL_RELOAD_GUARD_MS,
  type ShellUpdateState,
  type SwControllerInfo,
  type SwRegistrationLike,
  type SwWorkerLike,
} from '../shell-updater.js'

interface MockWorker extends SwWorkerLike {
  postMessage: ReturnType<typeof vi.fn>
  setState: (next: string) => void
}

interface MockRegistration extends SwRegistrationLike {
  triggerUpdateFound: (worker: MockWorker) => void
}

function makeWorker(initialState = 'installing'): MockWorker {
  const listeners: Array<() => void> = []
  const worker: MockWorker = {
    state: initialState,
    postMessage: vi.fn(),
    addEventListener(type, listener) {
      if (type === 'statechange') {
        listeners.push(listener)
      }
    },
    setState(next: string) {
      worker.state = next
      for (const cb of [...listeners]) {
        cb()
      }
    },
  }
  return worker
}

function makeRegistration(opts?: {
  installing?: MockWorker | null
  waiting?: MockWorker | null
}): MockRegistration {
  const listeners: Array<() => void> = []
  const reg: MockRegistration = {
    installing: opts?.installing ?? null,
    waiting: opts?.waiting ?? null,
    addEventListener(type, listener) {
      if (type === 'updatefound') {
        listeners.push(listener)
      }
    },
    triggerUpdateFound(worker: MockWorker) {
      reg.installing = worker
      for (const cb of [...listeners]) {
        cb()
      }
    },
  }
  return reg
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('createShellUpdateController', () => {
  it('stays idle and does not reload on first-ever SW claim', async () => {
    const states: ShellUpdateState[] = []
    const reload = vi.fn()
    const controller = createShellUpdateController({
      currentVersion: '0.1.0',
      currentBuildId: '0.1.0-aaa',
      initialHasController: false,
      onStateChange: (s) => states.push(s),
      reload,
    })

    const reg = makeRegistration()
    controller.attachRegistration(reg)

    const worker = makeWorker('installing')
    reg.triggerUpdateFound(worker)
    worker.setState('installed')
    worker.setState('activating')
    worker.setState('activated')
    await controller.handleControllerChange()

    await vi.advanceTimersByTimeAsync(SHELL_AUTO_RELOAD_DELAY_MS * 2)

    expect(states).toEqual([])
    expect(reload).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('tracks downloading -> activating -> updated and auto-reloads with target version on stale page', async () => {
    const states: ShellUpdateState[] = []
    const reload = vi.fn()
    const writeGuardTs = vi.fn()
    let nowMs = 10_000
    let activeInfo: SwControllerInfo = { appVersion: '0.1.0', buildId: '0.1.0-aaa' }

    const controller = createShellUpdateController({
      currentVersion: '0.1.0',
      currentBuildId: '0.1.0-aaa',
      initialHasController: true,
      onStateChange: (s) => states.push(s),
      reload,
      pingControllerInfo: vi.fn(async () => activeInfo),
      now: () => nowMs,
      readGuardTs: () => null,
      writeGuardTs,
    })

    await Promise.resolve()

    const reg = makeRegistration()
    controller.attachRegistration(reg)

    const worker = makeWorker('installing')
    reg.triggerUpdateFound(worker)
    expect(states[states.length - 1]).toEqual({
      phase: 'downloading',
      message: '发现 Mortix 新版本，正在下载更新...',
    })

    worker.setState('installed')
    expect(states[states.length - 1]).toEqual({
      phase: 'activating',
      message: '新版本已下载，正在应用更新...',
    })
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })

    worker.setState('activating')
    worker.setState('activated')
    activeInfo = { appVersion: '0.2.0', buildId: '0.2.0-bbb' }
    await controller.handleControllerChange()

    expect(states[states.length - 1]).toEqual({
      phase: 'updated',
      targetVersion: '0.2.0',
      message: 'Mortix 已更新至 v0.2.0，即将自动刷新页面...',
    })

    expect(reload).not.toHaveBeenCalled()
    nowMs = 11_600
    await vi.advanceTimersByTimeAsync(SHELL_AUTO_RELOAD_DELAY_MS)

    expect(writeGuardTs).toHaveBeenCalledWith(11_600)
    expect(reload).toHaveBeenCalledTimes(1)
    controller.dispose()
  })

  it('deduplicates when fresh online page already matches new SW buildId, then notifies on subsequent update', async () => {
    const states: ShellUpdateState[] = []
    const reload = vi.fn()
    let activeInfo: SwControllerInfo = { appVersion: '0.1.0', buildId: '0.1.0-aaa' }

    const controller = createShellUpdateController({
      currentVersion: '0.2.0',
      currentBuildId: '0.2.0-bbb',
      initialHasController: true,
      onStateChange: (s) => states.push(s),
      reload,
      pingControllerInfo: vi.fn(async () => activeInfo),
    })

    // Initial ping resolves showing controller is behind current fresh page
    await Promise.resolve()

    const reg = makeRegistration()
    controller.attachRegistration(reg)

    // SW catches up from 0.1.0-aaa -> 0.2.0-bbb: no banner flash, still activates cleanly
    const catchupWorker = makeWorker('installing')
    reg.triggerUpdateFound(catchupWorker)
    expect(states).toEqual([])

    catchupWorker.setState('installed')
    expect(catchupWorker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })
    expect(states).toEqual([])

    catchupWorker.setState('activating')
    catchupWorker.setState('activated')
    activeInfo = { appVersion: '0.2.0', buildId: '0.2.0-bbb' }
    await controller.handleControllerChange()

    await vi.advanceTimersByTimeAsync(SHELL_AUTO_RELOAD_DELAY_MS * 2)
    expect(states).toEqual([])
    expect(reload).not.toHaveBeenCalled()

    // Later real update to 0.3.0-ccc while tab stayed open MUST notify and auto-reload
    const nextWorker = makeWorker('installing')
    reg.triggerUpdateFound(nextWorker)
    expect(states[states.length - 1]).toEqual({
      phase: 'downloading',
      message: '发现 Mortix 新版本，正在下载更新...',
    })

    nextWorker.setState('installed')
    expect(states[states.length - 1]).toEqual({
      phase: 'activating',
      message: '新版本已下载，正在应用更新...',
    })

    nextWorker.setState('activated')
    activeInfo = { appVersion: '0.3.0', buildId: '0.3.0-ccc' }
    await controller.handleControllerChange()

    expect(states[states.length - 1]).toEqual({
      phase: 'updated',
      targetVersion: '0.3.0',
      message: 'Mortix 已更新至 v0.3.0，即将自动刷新页面...',
    })

    await vi.advanceTimersByTimeAsync(SHELL_AUTO_RELOAD_DELAY_MS)
    expect(reload).toHaveBeenCalledTimes(1)
    controller.dispose()
  })

  it('clears notice and skips reload when migrating from legacy SW without buildId to matching buildId', async () => {
    const states: ShellUpdateState[] = []
    const reload = vi.fn()
    let activeInfo: SwControllerInfo = { appVersion: null, buildId: null }

    const controller = createShellUpdateController({
      currentVersion: '0.2.0',
      currentBuildId: '0.2.0-bbb',
      initialHasController: true,
      onStateChange: (s) => states.push(s),
      reload,
      pingControllerInfo: vi.fn(async () => activeInfo),
    })

    await Promise.resolve()

    const reg = makeRegistration()
    controller.attachRegistration(reg)

    const worker = makeWorker('installing')
    reg.triggerUpdateFound(worker)
    expect(states[states.length - 1]?.phase).toBe('downloading')

    worker.setState('installed')
    expect(states[states.length - 1]?.phase).toBe('activating')

    worker.setState('activated')
    activeInfo = { appVersion: '0.2.0', buildId: '0.2.0-bbb' }
    await controller.handleControllerChange()

    expect(states[states.length - 1]).toEqual({ phase: 'idle', message: '' })
    await vi.advanceTimersByTimeAsync(SHELL_AUTO_RELOAD_DELAY_MS * 2)
    expect(reload).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('activates waiting worker once even with repeated syncRegistration calls', async () => {
    const states: ShellUpdateState[] = []
    const reload = vi.fn()
    const waiting = makeWorker('installed')
    const reg = makeRegistration({ waiting })

    const controller = createShellUpdateController({
      currentVersion: '0.1.0',
      currentBuildId: '0.1.0-aaa',
      initialHasController: true,
      onStateChange: (s) => states.push(s),
      reload,
    })

    controller.attachRegistration(reg)
    controller.syncRegistration(reg)
    controller.attachRegistration(reg)

    expect(waiting.postMessage).toHaveBeenCalledTimes(1)
    expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })
    expect(states).toEqual([
      {
        phase: 'activating',
        message: '发现 Mortix 新版本，正在应用更新...',
      },
    ])

    waiting.setState('activating')
    waiting.setState('activated')
    await controller.handleControllerChange()

    await vi.advanceTimersByTimeAsync(SHELL_AUTO_RELOAD_DELAY_MS)
    expect(reload).toHaveBeenCalledTimes(1)
    controller.dispose()
  })

  it('emits error state on failed install and auto-dismisses without reloading', async () => {
    const states: ShellUpdateState[] = []
    const reload = vi.fn()
    const controller = createShellUpdateController({
      currentVersion: '0.1.0',
      currentBuildId: '0.1.0-aaa',
      initialHasController: true,
      onStateChange: (s) => states.push(s),
      reload,
    })

    const reg = makeRegistration()
    controller.attachRegistration(reg)

    const worker = makeWorker('installing')
    reg.triggerUpdateFound(worker)
    worker.setState('redundant')

    expect(states[states.length - 1]).toEqual({
      phase: 'error',
      message: 'Mortix 更新失败，将在网络恢复后重试',
    })

    await vi.advanceTimersByTimeAsync(SHELL_ERROR_DISMISS_MS)
    expect(states[states.length - 1]).toEqual({ phase: 'idle', message: '' })
    expect(reload).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('suppresses automatic reload when within reload loop guard window', async () => {
    const states: ShellUpdateState[] = []
    const reload = vi.fn()
    const nowMs = 20_000

    const controller = createShellUpdateController({
      currentVersion: '0.1.0',
      currentBuildId: '0.1.0-aaa',
      initialHasController: true,
      onStateChange: (s) => states.push(s),
      reload,
      now: () => nowMs,
      readGuardTs: () => nowMs - (SHELL_RELOAD_GUARD_MS - 500),
    })

    await controller.handleControllerChange()

    await vi.advanceTimersByTimeAsync(SHELL_AUTO_RELOAD_DELAY_MS * 2)
    expect(reload).not.toHaveBeenCalled()
    expect(states).toEqual([
      {
        phase: 'updated',
        message: 'Mortix 已更新到最新版本，请刷新页面以应用',
        autoReloadSuppressed: true,
      },
    ])
    controller.dispose()
  })

  it('reloads once immediately on reloadNow() and cancels pending auto-reload timer', async () => {
    const states: ShellUpdateState[] = []
    const reload = vi.fn()
    const writeGuardTs = vi.fn()
    const controller = createShellUpdateController({
      currentVersion: '0.1.0',
      currentBuildId: '0.1.0-aaa',
      initialHasController: true,
      onStateChange: (s) => states.push(s),
      reload,
      now: () => 30_000,
      writeGuardTs,
    })

    await controller.handleControllerChange()
    expect(reload).not.toHaveBeenCalled()

    controller.reloadNow()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(writeGuardTs).toHaveBeenCalledWith(30_000)

    await vi.advanceTimersByTimeAsync(SHELL_AUTO_RELOAD_DELAY_MS * 2)
    expect(reload).toHaveBeenCalledTimes(1)
    controller.dispose()
  })

  it('notifies and reloads on a real update later in a long-lived first-visit tab', async () => {
    const states: ShellUpdateState[] = []
    const reload = vi.fn()
    const controller = createShellUpdateController({
      currentVersion: '0.1.0',
      currentBuildId: '0.1.0-aaa',
      initialHasController: false,
      onStateChange: (s) => states.push(s),
      reload,
    })

    const reg = makeRegistration()
    controller.attachRegistration(reg)

    // Initial install claims controller silently
    const firstWorker = makeWorker('installing')
    reg.triggerUpdateFound(firstWorker)
    firstWorker.setState('installed')
    firstWorker.setState('activated')
    await controller.handleControllerChange()
    expect(states).toEqual([])
    expect(reload).not.toHaveBeenCalled()

    // Later real update in the same tab
    const secondWorker = makeWorker('installing')
    reg.triggerUpdateFound(secondWorker)
    expect(states[states.length - 1]).toEqual({
      phase: 'downloading',
      message: '发现 Mortix 新版本，正在下载更新...',
    })

    secondWorker.setState('installed')
    secondWorker.setState('activated')
    await controller.handleControllerChange()
    expect(states[states.length - 1]).toEqual({
      phase: 'updated',
      message: 'Mortix 更新成功，即将自动刷新页面...',
    })

    await vi.advanceTimersByTimeAsync(SHELL_AUTO_RELOAD_DELAY_MS)
    expect(reload).toHaveBeenCalledTimes(1)
    controller.dispose()
  })
})
