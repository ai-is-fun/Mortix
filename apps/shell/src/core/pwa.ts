import { ref } from 'vue'
import { getMortixBasePath, withBase } from './base-url.js'

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>
}

export const swReady = ref(false)
export const swControlled = ref(false)
export const isOnline = ref(typeof navigator !== 'undefined' ? navigator.onLine : true)
export const canInstallShell = ref(false)
export const isStandalone = ref(false)
export const isIos = ref(false)

let deferredPrompt: BeforeInstallPromptEvent | null = null
let initialized = false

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

  if ('serviceWorker' in navigator) {
    swControlled.value = Boolean(navigator.serviceWorker.controller)
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      swControlled.value = Boolean(navigator.serviceWorker.controller)
    })

    try {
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
    } catch (err) {
      console.error('[Mortix] Service Worker 注册失败:', err)
    }
  }
}

export async function promptInstallShell(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferredPrompt) return 'unavailable'
  await deferredPrompt.prompt()
  const { outcome } = await deferredPrompt.userChoice
  deferredPrompt = null
  canInstallShell.value = false
  return outcome
}
