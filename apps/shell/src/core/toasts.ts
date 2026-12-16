import { ref } from 'vue'
import type { ToastVariant } from '@mortix/sdk'

export interface ToastItem {
  id: number
  message: string
  variant: ToastVariant
}

export const toasts = ref<ToastItem[]>([])
let seq = 0

export function pushToast(message: string, variant: ToastVariant = 'info', durationMs = 3200): void {
  const id = ++seq
  toasts.value.push({ id, message, variant })
  if (toasts.value.length > 4) {
    toasts.value.shift()
  }
  setTimeout(() => {
    dismissToast(id)
  }, durationMs)
}

export function dismissToast(id: number): void {
  const idx = toasts.value.findIndex((t) => t.id === id)
  if (idx !== -1) {
    toasts.value.splice(idx, 1)
  }
}
