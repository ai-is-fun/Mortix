export type ShellUpdatePhase = 'idle' | 'downloading' | 'activating' | 'updated' | 'error'

export interface ShellUpdateState {
  phase: ShellUpdatePhase
  message: string
  targetVersion?: string
  autoReloadSuppressed?: boolean
}

export interface SwControllerInfo {
  appVersion: string | null
  buildId: string | null
}

export const SHELL_AUTO_RELOAD_DELAY_MS = 1600
export const SHELL_RELOAD_GUARD_MS = 5000
export const SHELL_ERROR_DISMISS_MS = 5000
export const SHELL_RELOAD_GUARD_KEY = 'mortix:shell-auto-reload-ts'

export interface SwWorkerLike {
  state: string
  postMessage(msg: unknown): void
  addEventListener(type: 'statechange', listener: () => void): void
}

export interface SwRegistrationLike {
  installing: SwWorkerLike | null
  waiting: SwWorkerLike | null
  addEventListener(type: 'updatefound', listener: () => void): void
}

export interface ShellUpdateControllerOptions {
  currentVersion: string
  currentBuildId: string
  initialHasController: boolean
  onStateChange: (state: ShellUpdateState) => void
  reload: () => void
  pingControllerInfo?: () => Promise<SwControllerInfo | null>
  now?: () => number
  readGuardTs?: () => number | null
  writeGuardTs?: (ts: number) => void
  autoReloadDelayMs?: number
  reloadGuardMs?: number
  errorDismissMs?: number
}

export interface ShellUpdateController {
  attachRegistration(reg: SwRegistrationLike): void
  syncRegistration(reg: SwRegistrationLike): void
  handleControllerChange(): Promise<void>
  reloadNow(): void
  dismiss(): void
  dispose(): void
}

export function createShellUpdateController(
  options: ShellUpdateControllerOptions,
): ShellUpdateController {
  const now = options.now ?? (() => Date.now())
  const autoReloadDelayMs = options.autoReloadDelayMs ?? SHELL_AUTO_RELOAD_DELAY_MS
  const reloadGuardMs = options.reloadGuardMs ?? SHELL_RELOAD_GUARD_MS
  const errorDismissMs = options.errorDismissMs ?? SHELL_ERROR_DISMISS_MS

  let hasActiveController = options.initialHasController
  let reloadScheduled = false
  let controllerBehindPage = false
  let controllerChangeSeq = 0
  let disposed = false
  let reloadTimer: ReturnType<typeof setTimeout> | null = null
  let errorTimer: ReturnType<typeof setTimeout> | null = null
  let currentState: ShellUpdateState = { phase: 'idle', message: '' }
  const trackedWorkers = new WeakSet<SwWorkerLike>()
  const attachedRegs = new WeakSet<SwRegistrationLike>()

  function setState(next: ShellUpdateState) {
    if (disposed) return
    if (errorTimer !== null && next.phase !== 'error') {
      clearTimeout(errorTimer)
      errorTimer = null
    }
    currentState = next
    options.onStateChange(next)
  }

  if (hasActiveController && options.pingControllerInfo) {
    void options
      .pingControllerInfo()
      .then((info) => {
        if (disposed || reloadScheduled) return
        if (info?.buildId && info.buildId !== options.currentBuildId) {
          controllerBehindPage = true
          if (currentState.phase === 'downloading' || currentState.phase === 'activating') {
            setState({ phase: 'idle', message: '' })
          }
        }
      })
      .catch(() => {
        // Ignore initial controller ping errors
      })
  }

  function trackWorker(worker: SwWorkerLike | null, skipInitialPrompt = false) {
    if (!worker || !hasActiveController || reloadScheduled || trackedWorkers.has(worker)) {
      return
    }
    trackedWorkers.add(worker)

    let reachedActivated = worker.state === 'activated'

    if (!skipInitialPrompt) {
      if (worker.state === 'installing') {
        if (!controllerBehindPage) {
          setState({
            phase: 'downloading',
            message: '发现 Mortix 新版本，正在下载更新...',
          })
        }
      } else if (worker.state === 'installed' || worker.state === 'activating') {
        if (!controllerBehindPage) {
          setState({
            phase: 'activating',
            message: '新版本已下载，正在应用更新...',
          })
        }
        if (worker.state === 'installed') {
          worker.postMessage({ type: 'SKIP_WAITING' })
        }
      }
    }

    worker.addEventListener('statechange', () => {
      if (disposed) return
      if (worker.state === 'installed') {
        if (!reloadScheduled && !controllerBehindPage) {
          setState({
            phase: 'activating',
            message: '新版本已下载，正在应用更新...',
          })
        }
        worker.postMessage({ type: 'SKIP_WAITING' })
      } else if (worker.state === 'activating') {
        if (!reloadScheduled && !controllerBehindPage) {
          setState({
            phase: 'activating',
            message: '新版本已下载，正在应用更新...',
          })
        }
      } else if (worker.state === 'activated') {
        reachedActivated = true
      } else if (worker.state === 'redundant' && !reachedActivated && !reloadScheduled) {
        if (!controllerBehindPage) {
          setState({
            phase: 'error',
            message: 'Mortix 更新失败，将在网络恢复后重试',
          })
          if (errorTimer !== null) {
            clearTimeout(errorTimer)
          }
          errorTimer = setTimeout(() => {
            errorTimer = null
            if (!disposed && currentState.phase === 'error') {
              setState({ phase: 'idle', message: '' })
            }
          }, errorDismissMs)
        }
      }
    })
  }

  function syncRegistration(reg: SwRegistrationLike) {
    if (!hasActiveController || disposed) return
    if (reg.waiting && !trackedWorkers.has(reg.waiting)) {
      if (!controllerBehindPage) {
        setState({
          phase: 'activating',
          message: '发现 Mortix 新版本，正在应用更新...',
        })
      }
      reg.waiting.postMessage({ type: 'SKIP_WAITING' })
      trackWorker(reg.waiting, true)
    }
    if (reg.installing) {
      trackWorker(reg.installing)
    }
  }

  return {
    syncRegistration,

    attachRegistration(reg: SwRegistrationLike) {
      syncRegistration(reg)
      if (!attachedRegs.has(reg)) {
        attachedRegs.add(reg)
        reg.addEventListener('updatefound', () => {
          if (hasActiveController && reg.installing) {
            trackWorker(reg.installing)
          }
        })
      }
    },

    async handleControllerChange() {
      if (disposed) return
      if (!hasActiveController) {
        hasActiveController = true
        return
      }
      if (reloadScheduled) return

      const seq = ++controllerChangeSeq
      const info = options.pingControllerInfo
        ? await options.pingControllerInfo().catch(() => null)
        : null

      if (disposed || reloadScheduled || seq !== controllerChangeSeq) return

      if (info?.buildId && info.buildId === options.currentBuildId) {
        controllerBehindPage = false
        if (currentState.phase !== 'idle') {
          setState({ phase: 'idle', message: '' })
        }
        return
      }

      controllerBehindPage = false

      const lastReload = options.readGuardTs?.() ?? null
      if (lastReload !== null && now() - lastReload < reloadGuardMs) {
        setState({
          phase: 'updated',
          message: 'Mortix 已更新到最新版本，请刷新页面以应用',
          autoReloadSuppressed: true,
        })
        return
      }

      reloadScheduled = true
      const targetVer =
        info?.appVersion && info.appVersion !== options.currentVersion
          ? info.appVersion
          : undefined
      setState({
        phase: 'updated',
        ...(targetVer ? { targetVersion: targetVer } : {}),
        message: targetVer
          ? `Mortix 已更新至 v${targetVer}，即将自动刷新页面...`
          : 'Mortix 更新成功，即将自动刷新页面...',
      })

      reloadTimer = setTimeout(() => {
        reloadTimer = null
        if (disposed) return
        options.writeGuardTs?.(now())
        options.reload()
      }, autoReloadDelayMs)
    },

    reloadNow() {
      if (reloadTimer !== null) {
        clearTimeout(reloadTimer)
        reloadTimer = null
      }
      reloadScheduled = true
      options.writeGuardTs?.(now())
      options.reload()
    },

    dismiss() {
      if (currentState.phase === 'error' || currentState.autoReloadSuppressed) {
        setState({ phase: 'idle', message: '' })
      }
    },

    dispose() {
      disposed = true
      if (reloadTimer !== null) {
        clearTimeout(reloadTimer)
        reloadTimer = null
      }
      if (errorTimer !== null) {
        clearTimeout(errorTimer)
        errorTimer = null
      }
    },
  }
}
