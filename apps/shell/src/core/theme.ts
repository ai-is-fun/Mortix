import { computed, ref } from 'vue'
import { MORTIX_THEME_STORAGE_KEY, type ResolvedTheme, type ThemeMode } from '@mortix/sdk'
import { getSetting, setSetting } from './db.js'

const systemDark = ref(
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : false,
)

function readInitialThemeMode(): ThemeMode {
  if (typeof localStorage !== 'undefined') {
    try {
      const saved = localStorage.getItem(MORTIX_THEME_STORAGE_KEY)
      if (saved === 'light' || saved === 'dark' || saved === 'system') {
        return saved
      }
    } catch {
      // ignore restricted storage access
    }
  }
  return 'system'
}

export const themeMode = ref<ThemeMode>(readInitialThemeMode())

export const resolvedTheme = computed<ResolvedTheme>(() => {
  if (themeMode.value === 'light' || themeMode.value === 'dark') {
    return themeMode.value
  }
  return systemDark.value ? 'dark' : 'light'
})

let listener: ((theme: ResolvedTheme) => void) | null = null

function applyThemeToDocument(theme: ResolvedTheme): void {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.theme = theme
  const metaThemeColor = document.querySelector('meta[name="theme-color"]')
  if (metaThemeColor) {
    metaThemeColor.setAttribute('content', theme === 'dark' ? '#111214' : '#f7f7f5')
  }
}

export async function initTheme(onResolvedChange?: (theme: ResolvedTheme) => void): Promise<void> {
  listener = onResolvedChange ?? null

  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    systemDark.value = media.matches
    media.addEventListener('change', (ev) => {
      systemDark.value = ev.matches
      applyThemeToDocument(resolvedTheme.value)
      listener?.(resolvedTheme.value)
    })
  }

  // 先用本地缓存的主题尽快应用到页面，避免等待 IndexedDB 造成首屏闪烁
  applyThemeToDocument(resolvedTheme.value)

  try {
    const persisted = await getSetting<ThemeMode>('theme')
    if (persisted === 'light' || persisted === 'dark' || persisted === 'system') {
      themeMode.value = persisted
      try {
        localStorage.setItem(MORTIX_THEME_STORAGE_KEY, persisted)
      } catch {
        // ignore restricted storage access
      }
    }
  } catch {
    // ignore IDB read failure during boot
  }

  applyThemeToDocument(resolvedTheme.value)
}

export async function setThemeMode(mode: ThemeMode): Promise<void> {
  themeMode.value = mode
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(MORTIX_THEME_STORAGE_KEY, mode)
    } catch {
      // ignore restricted storage access
    }
  }
  applyThemeToDocument(resolvedTheme.value)
  listener?.(resolvedTheme.value)
  try {
    await setSetting('theme', mode)
  } catch {
    // ignore IDB write errors
  }
}
