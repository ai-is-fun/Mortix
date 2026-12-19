import { runtimeCapabilities } from './pwa.js'
import { pushToast } from './toasts.js'

export function guardAppOpen(event: MouseEvent): void {
  if (runtimeCapabilities.value.ok) return
  event.preventDefault()
  pushToast(runtimeCapabilities.value.message, 'error', 5500)
}
