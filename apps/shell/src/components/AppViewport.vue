<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { InstalledAppRecord } from '@mortix/sdk'
import { getIframeAppUrl, isIframeApp } from '../core/app-mode.js'
import { getAppRouteBase } from '../core/base-url.js'
import { getAppIconSrc } from '../core/iframe-apps.js'
import AppIcon from './AppIcon.vue'

const props = defineProps<{
  app: InstalledAppRecord
  allApps: InstalledAppRecord[]
}>()

const emit = defineEmits<{
  (e: 'back'): void
  (e: 'switchApp', app: InstalledAppRecord): void
  (e: 'installDesktop', app: InstalledAppRecord): void
  (e: 'uninstall', app: InstalledAppRecord): void
  (e: 'iframeReady', iframe: HTMLIFrameElement | null): void
}>()

const iframeEl = ref<HTMLIFrameElement | null>(null)
const reloadNonce = ref(0)
const menuOpen = ref(false)

const iframeApp = computed(() => isIframeApp(props.app))
const iframeUrl = computed(() => getIframeAppUrl(props.app))

const appSrc = computed(() => {
  if (iframeApp.value) return iframeUrl.value ?? ''
  const base = getAppRouteBase(props.app.id)
  return reloadNonce.value > 0 ? `${base}?_r=${reloadNonce.value}` : base
})

const frameKey = computed(() => `${props.app.id}:${reloadNonce.value}`)
const iconSrc = computed(() => getAppIconSrc(props.app))

watch(
  () => props.app.id,
  () => {
    menuOpen.value = false
  },
)

watch(
  [iframeEl, () => props.app.id],
  () => {
    emit('iframeReady', iframeEl.value)
  },
  { flush: 'post' },
)

function handleKeydown(ev: KeyboardEvent) {
  if (ev.key === 'Escape' && menuOpen.value) {
    menuOpen.value = false
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown)
  emit('iframeReady', null)
})

function handleSelectChange(ev: Event) {
  const targetId = (ev.target as HTMLSelectElement).value
  const found = props.allApps.find((a) => a.id === targetId)
  if (found && found.id !== props.app.id) {
    emit('switchApp', found)
  }
}

function reloadFrame() {
  reloadNonce.value++
  menuOpen.value = false
}

function handleInstallFromMenu() {
  menuOpen.value = false
  emit('installDesktop', props.app)
}

function handleUninstallFromMenu() {
  menuOpen.value = false
  emit('uninstall', props.app)
}
</script>

<template>
  <div class="viewport-shell">
    <header class="viewport-bar">
      <div class="bar-inner">
        <div class="bar-left">
          <button
            id="btn-viewport-back"
            type="button"
            class="btn btn-sm back-btn"
            aria-label="返回 Mortix"
            @click="emit('back')"
          >
            <span class="back-arrow" aria-hidden="true">←</span>
            <span class="back-text">Mortix</span>
          </button>

          <div class="active-app-chip">
            <AppIcon
              :src="iconSrc"
              :name="app.manifest.name"
              :theme-color="app.manifest.themeColor"
              :size="24"
            />
            <select
              v-if="allApps.length > 1"
              class="app-switcher"
              :value="app.id"
              aria-label="切换已安装应用"
              @change="handleSelectChange"
            >
              <option v-for="item in allApps" :key="item.id" :value="item.id">
                {{ item.manifest.name }}
              </option>
            </select>
            <span v-else class="active-app-name">{{ app.manifest.name }}</span>
            <span class="app-ver">{{ iframeApp ? '在线' : `v${app.manifest.version}` }}</span>
          </div>
        </div>

        <div class="bar-right">
          <div class="desktop-actions">
            <button id="btn-viewport-reload" type="button" class="btn btn-sm btn-ghost" @click="reloadFrame">
              重载
            </button>
            <a
              v-if="iframeApp && iframeUrl"
              id="btn-viewport-external"
              :href="iframeUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="btn btn-sm btn-primary"
              title="部分网站禁止 iframe 嵌入，如容器内显示空白可在此新窗口打开"
            >
              新窗口打开
            </a>
            <button
              v-else
              id="btn-viewport-desktop"
              type="button"
              class="btn btn-sm btn-primary"
              @click="emit('installDesktop', app)"
            >
              安装到桌面
            </button>
            <button
              id="btn-viewport-uninstall"
              type="button"
              class="btn btn-sm btn-ghost danger-link"
              @click="emit('uninstall', app)"
            >
              卸载
            </button>
          </div>

          <div class="mobile-actions">
            <a
              v-if="iframeApp && iframeUrl"
              id="btn-viewport-external-mobile"
              :href="iframeUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="btn btn-sm btn-primary mobile-install-btn"
            >
              新窗口
            </a>
            <button
              v-else
              id="btn-viewport-desktop-mobile"
              type="button"
              class="btn btn-sm btn-primary mobile-install-btn"
              @click="emit('installDesktop', app)"
            >
              装桌面
            </button>
            <button
              id="btn-viewport-more"
              type="button"
              class="btn btn-sm mobile-more-btn"
              aria-label="更多操作"
              aria-haspopup="menu"
              :aria-expanded="menuOpen"
              @click="menuOpen = !menuOpen"
            >
              ⋯
            </button>
          </div>
        </div>
      </div>

      <div v-if="menuOpen" class="menu-backdrop" @click="menuOpen = false" />
      <div v-if="menuOpen" class="mobile-menu" role="menu" aria-label="应用操作菜单">
        <div class="menu-header">
          <span class="menu-app-name">{{ app.manifest.name }}</span>
          <span class="menu-app-ver">{{ iframeApp ? '在线' : `v${app.manifest.version}` }}</span>
        </div>
        <button
          id="btn-mobile-menu-reload"
          type="button"
          class="menu-item"
          role="menuitem"
          @click="reloadFrame"
        >
          重新加载应用
        </button>
        <a
          v-if="iframeApp && iframeUrl"
          id="btn-mobile-menu-external"
          :href="iframeUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="menu-item menu-item-link"
          role="menuitem"
        >
          在新窗口打开
        </a>
        <button
          v-else
          id="btn-mobile-menu-desktop"
          type="button"
          class="menu-item"
          role="menuitem"
          @click="handleInstallFromMenu"
        >
          安装到桌面 (独立 PWA)
        </button>
        <div class="menu-divider" />
        <button
          id="btn-mobile-menu-uninstall"
          type="button"
          class="menu-item menu-item-danger"
          role="menuitem"
          @click="handleUninstallFromMenu"
        >
          卸载此应用
        </button>
      </div>
    </header>

    <div class="frame-wrap">
      <iframe
        :key="frameKey"
        ref="iframeEl"
        class="app-frame"
        :title="app.manifest.name"
        :src="appSrc"
        allowfullscreen
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"
      />
    </div>
  </div>
</template>

<style scoped>
.viewport-shell {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 100%;
  height: 100%;
  height: 100dvh;
  overflow: hidden;
  background: var(--bg-canvas);
}

.viewport-bar {
  position: relative;
  z-index: 40;
  padding-top: env(safe-area-inset-top, 0px);
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.bar-inner {
  height: 46px;
  padding-left: max(12px, env(safe-area-inset-left, 0px));
  padding-right: max(12px, env(safe-area-inset-right, 0px));
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}

.bar-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
}

.bar-right {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.desktop-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.mobile-actions {
  display: none;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.back-btn {
  flex-shrink: 0;
}

.active-app-chip {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
}

.active-app-name {
  font-size: 13px;
  font-weight: 650;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.app-switcher {
  height: 30px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 600;
  min-width: 0;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.app-ver {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.menu-backdrop {
  position: fixed;
  inset: 0;
  z-index: 49;
  background: transparent;
}

.mobile-menu {
  position: fixed;
  top: calc(50px + env(safe-area-inset-top, 0px));
  right: max(10px, env(safe-area-inset-right, 0px));
  z-index: 60;
  min-width: 196px;
  max-width: calc(100vw - 20px);
  padding: 6px;
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  border: 1px solid var(--border);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.menu-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px 8px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 4px;
}

.menu-app-name {
  font-size: 13px;
  font-weight: 650;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.menu-app-ver {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.menu-item {
  width: 100%;
  text-align: left;
  border: none;
  border-radius: 8px;
  padding: 9px 10px;
  background: transparent;
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 500;
}

.menu-item:hover {
  background: var(--bg-subtle);
}

.menu-item-link {
  display: block;
  text-decoration: none;
  box-sizing: border-box;
}

.menu-divider {
  height: 1px;
  background: var(--border);
  margin: 4px 0;
}

.menu-item-danger {
  color: var(--danger);
}

.menu-item-danger:hover {
  background: var(--danger-soft);
}

.frame-wrap {
  flex: 1;
  width: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  position: relative;
}

.app-frame {
  width: 100%;
  height: 100%;
  border: none;
  display: block;
  background: var(--bg-canvas);
}

.danger-link:hover {
  color: var(--danger);
  background: var(--danger-soft);
}

@media (max-width: 640px) {
  .bar-inner {
    padding-left: max(8px, env(safe-area-inset-left, 0px));
    padding-right: max(8px, env(safe-area-inset-right, 0px));
    gap: 6px;
  }

  .bar-left {
    gap: 6px;
  }

  .back-btn {
    width: 34px;
    height: 34px;
    padding: 0;
    justify-content: center;
  }

  .back-text {
    display: none;
  }

  .active-app-chip {
    gap: 6px;
  }

  .app-switcher {
    font-size: 16px;
    height: 34px;
    max-width: 100%;
  }

  .app-ver {
    display: none;
  }

  .desktop-actions {
    display: none;
  }

  .mobile-actions {
    display: flex;
  }

  .mobile-install-btn {
    height: 34px;
    padding: 0 10px;
  }

  .mobile-more-btn {
    width: 34px;
    height: 34px;
    padding: 0;
    font-size: 16px;
    line-height: 1;
  }
}
</style>
