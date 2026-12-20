import { ref } from 'vue'
import { getMortixBasePath, withBase } from './base-url.js'
import { detectRuntimeCapabilities, type RuntimeCapabilityCheck } from './runtime.js'
import {
  createShellUpdateController,
  SHELL_RELOAD_GUARD_KEY,
  type ShellUpdateController,
  type ShellUpdateState,
  type SwControllerInfo,
} from './shell-updater.js'

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>
}

const RESUME_UPDATE_CHECK_COOLDOWN_MS = 5_000
const SHELL_PERIODIC_UPDATE_CHECK_MS = 5 * 60_000

export const SHELL_APP_VERSION =
  typeof __MORTIX_APP_VERSION__ === 'string' ? __MORTIX_APP_VERSION__ : '0.0.0'
export const SHELL_BUILD_ID =
  typeof __MORTIX_BUILD_ID__ === 'string' ? __MORTIX_BUILD_ID__ : 'dev'

export const swReady = ref(false)
export const swControlled = ref(false)
export const swError = ref<string | null>(null)
export const runtimeCapabilities = ref<RuntimeCapabilityCheck>(detectRuntimeCapabilities())
export const isOnline = ref(typeof navigator !== 'undefined' ? navigator.onLine : true)
export const canInstallShell = ref(false)
export const isStandalone = ref(false)
export const isIos = ref(false)
export const shellUpdate = ref<ShellUpdateState>({ phase: 'idle', message: '' })
export const shellUpdateReady = ref(false)

let deferredPrompt: BeforeInstallPromptEvent | null = null
let initialized = false
let swInitPromise: Promise<void> | null = null
let swRegistration: ServiceWorkerRegistration | null = null
let lastUpdateCheckAt = 0
let updateCheckInFlight: Promise<void> | null = null
let updateController: ShellUpdateController | null = null
let shellUpdateReadyResolved = false
let resolveShellUpdateReady: (() => void) | null = null
const shellUpdateReadyPromise = new Promise<void>((resolve) => {
  resolveShellUpdateReady = resolve
})

function markShellUpdateReady(): void {
  if (shellUpdateReadyResolved) return
  shellUpdateReadyResolved = true
  shellUpdateReady.value = true
  resolveShellUpdateReady?.()
  resolveShellUpdateReady = null
}

export function waitForShellUpdateCheck(): Promise<void> {
  return shellUpdateReadyPromise
}

export function isShellUpdatePending(): boolean {
  const state = shellUpdate.value
  if (state.phase === 'downloading' || state.phase === 'activating') return true
  if (state.phase === 'updated' && !state.autoReloadSuppressed) return true
  return false
}

export function refreshRuntimeCapabilities(): RuntimeCapabilityCheck {
  const result = detectRuntimeCapabilities({ swError: swError.value })
  runtimeCapabilities.value = result
  return result
}

function detectPlatformFlags() {
  if (typeof window === 'undefined') return
  const ua = navigator.userAgent || ''
  isIos.value =
    /iphone|ipad|ipod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  isStandalone.value =
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches) ||
    Boolean((navigator as { standalone?: boolean }).standalone)
}

function readReloadGuardTs(): number | null {
  try {
    const raw = window.sessionStorage.getItem(SHELL_RELOAD_GUARD_KEY)
    if (!raw) return null
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : null
  } catch {
    return null
  }
}

function writeReloadGuardTs(ts: number): void {
  try {
    window.sessionStorage.setItem(SHELL_RELOAD_GUARD_KEY, String(ts))
  } catch {
    // ignore storage errors
  }
}

async function pingControllerInfo(timeoutMs = 300): Promise<SwControllerInfo | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null
  const controller = navigator.serviceWorker.controller
  if (!controller || typeof MessageChannel === 'undefined') return null

  return new Promise<SwControllerInfo | null>((resolve) => {
    let settled = false
    const channel = new MessageChannel()
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        channel.port1.close()
      } catch {
        // ignore
      }
      resolve(null)
    }, timeoutMs)

    channel.port1.onmessage = (ev: MessageEvent) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const data = ev.data as { type?: string; appVersion?: unknown; buildId?: unknown } | undefined
      if (data?.type !== 'PONG') {
        try {
          channel.port1.close()
        } catch {
          // ignore
        }
        resolve(null)
        return
      }
      const appVersion =
        typeof data.appVersion === 'string' && data.appVersion.trim()
          ? data.appVersion.trim()
          : null
      const buildId =
        typeof data.buildId === 'string' && data.buildId.trim() ? data.buildId.trim() : null
      try {
        channel.port1.close()
      } catch {
        // ignore
      }
      resolve({ appVersion, buildId })
    }

    try {
      controller.postMessage({ type: 'PING' }, [channel.port2])
    } catch {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(null)
    }
  })
}

export async function checkShellUpdate(): Promise<void> {
  if (typeof navigator !== 'undefined') {
    isOnline.value = navigator.onLine
  }
  if (!swRegistration || !isOnline.value) return
  if (updateCheckInFlight) return updateCheckInFlight

  lastUpdateCheckAt = Date.now()
  const reg = swRegistration
  updateCheckInFlight = (async () => {
    try {
      await reg.update().catch(() => undefined)
      updateController?.syncRegistration(reg)
    } finally {
      updateCheckInFlight = null
    }
  })()
  return updateCheckInFlight
}

function scheduleResumeUpdateCheck(): void {
  if (typeof navigator !== 'undefined') {
    isOnline.value = navigator.onLine
  }
  if (!isOnline.value || !swRegistration || updateCheckInFlight) return
  if (Date.now() - lastUpdateCheckAt < RESUME_UPDATE_CHECK_COOLDOWN_MS) return
  void checkShellUpdate()
}

export function reloadForShellUpdate(): void {
  if (updateController) {
    updateController.reloadNow()
  } else if (typeof window !== 'undefined') {
    window.location.reload()
  }
}

export function dismissShellUpdateNotice(): void {
  updateController?.dismiss()
}

export async function initPwa(): Promise<void> {
  if (initialized || typeof window === 'undefined') return
  initialized = true

  detectPlatformFlags()
  refreshRuntimeCapabilities()

  window.addEventListener('online', () => {
    isOnline.value = true
    scheduleResumeUpdateCheck()
  })
  window.addEventListener('offline', () => {
    isOnline.value = false
  })
  window.addEventListener('pageshow', (ev) => {
    if (ev.persisted) {
      scheduleResumeUpdateCheck()
    }
  })
  window.addEventListener('focus', () => {
    scheduleResumeUpdateCheck()
  })

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        scheduleResumeUpdateCheck()
      }
    })
  }

  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault()
    deferredPrompt = ev as BeforeInstallPromptEvent
    canInstallShell.value = true
  })

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null
    canInstallShell.value = false
  })

  if (
    runtimeCapabilities.value.isSecureContext &&
    runtimeCapabilities.value.hasServiceWorker &&
    'serviceWorker' in navigator
  ) {
    const initialHasController = Boolean(navigator.serviceWorker.controller)
    swControlled.value = initialHasController

    updateController = createShellUpdateController({
      currentVersion: SHELL_APP_VERSION,
      currentBuildId: SHELL_BUILD_ID,
      initialHasController,
      onStateChange: (state) => {
        shellUpdate.value = state
        if (state.phase === 'updated' || state.phase === 'error' || state.phase === 'idle') {
          markShellUpdateReady()
        }
      },
      reload: () => window.location.reload(),
      pingControllerInfo: () => pingControllerInfo(300),
      readGuardTs: readReloadGuardTs,
      writeGuardTs: writeReloadGuardTs,
    })

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      swControlled.value = Boolean(navigator.serviceWorker.controller)
      void updateController?.handleControllerChange()
    })

    swInitPromise = (async () => {
      try {
        swError.value = null
        const reg = await navigator.serviceWorker.register(withBase('sw.js'), {
          scope: getMortixBasePath(),
          updateViaCache: 'none',
        })
        swRegistration = reg
        lastUpdateCheckAt = Date.now()
        updateController?.attachRegistration(reg)

        await navigator.serviceWorker.ready
        swReady.value = true
        swControlled.value = Boolean(navigator.serviceWorker.controller)
        refreshRuntimeCapabilities()
        await Promise.race([
          reg.update().catch(() => undefined),
          new Promise<void>((resolve) => {
            setTimeout(resolve, 10_000)
          }),
        ])
        updateController?.syncRegistration(reg)
        if (!isShellUpdatePending()) {
          markShellUpdateReady()
        }
      } catch (err) {
        swError.value = err instanceof Error ? err.message : String(err)
        refreshRuntimeCapabilities()
        console.error('[Mortix] Service Worker 注册失败:', err)
        markShellUpdateReady()
      }
    })()

    setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      scheduleResumeUpdateCheck()
    }, SHELL_PERIODIC_UPDATE_CHECK_MS)

    await swInitPromise
  } else {
    markShellUpdateReady()
  }
}

export async function waitForServiceWorkerReady(timeoutMs = 5000): Promise<boolean> {
  if (swReady.value) return true
  if (!runtimeCapabilities.value.ok || swError.value) return false

  if (swInitPromise) {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        swInitPromise,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs)
        }),
      ])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
    return swReady.value
  }

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && navigator.serviceWorker) {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const ready = await Promise.race([
        navigator.serviceWorker.ready.then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), timeoutMs)
        }),
      ])
      if (ready) {
        swReady.value = true
        swControlled.value = Boolean(navigator.serviceWorker.controller)
      }
      return ready
    } catch {
      return false
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  return false
}

export async function promptInstallShell(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferredPrompt) return 'unavailable'
  await deferredPrompt.prompt()
  const { outcome } = await deferredPrompt.userChoice
  deferredPrompt = null
  canInstallShell.value = false
  return outcome
}
