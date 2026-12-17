import { ref } from 'vue'
import { getMortixBasePath, withBase } from './base-url.js'
import { detectRuntimeCapabilities, type RuntimeCapabilityCheck } from './runtime.js'

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>
}

export const swReady = ref(false)
export const swControlled = ref(false)
export const swError = ref<string | null>(null)
export const runtimeCapabilities = ref<RuntimeCapabilityCheck>(detectRuntimeCapabilities())
export const isOnline = ref(typeof navigator !== 'undefined' ? navigator.onLine : true)
export const canInstallShell = ref(false)
export const isStandalone = ref(false)
export const isIos = ref(false)

let deferredPrompt: BeforeInstallPromptEvent | null = null
let initialized = false
let swInitPromise: Promise<void> | null = null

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

export async function initPwa(): Promise<void> {
  if (initialized || typeof window === 'undefined') return
  initialized = true

  detectPlatformFlags()
  refreshRuntimeCapabilities()

  window.addEventListener('online', () => {
    isOnline.value = true
  })
  window.addEventListener('offline', () => {
    isOnline.value = false
  })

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
    swControlled.value = Boolean(navigator.serviceWorker.controller)
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      swControlled.value = Boolean(navigator.serviceWorker.controller)
    })

    swInitPromise = (async () => {
      try {
        swError.value = null
        const reg = await navigator.serviceWorker.register(withBase('sw.js'), {
          scope: getMortixBasePath(),
        })
        if (reg.waiting) {
          reg.waiting.postMessage({ type: 'SKIP_WAITING' })
        }
        reg.addEventListener('updatefound', () => {
          const installing = reg.installing
          if (!installing) return
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              installing.postMessage({ type: 'SKIP_WAITING' })
            }
          })
        })
        await navigator.serviceWorker.ready
        swReady.value = true
        swControlled.value = Boolean(navigator.serviceWorker.controller)
        refreshRuntimeCapabilities()
      } catch (err) {
        swError.value = err instanceof Error ? err.message : String(err)
        refreshRuntimeCapabilities()
        console.error('[Mortix] Service Worker 注册失败:', err)
      }
    })()

    await swInitPromise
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
