<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { InstalledAppRecord } from '@mortix/sdk'
import { getAppRouteBase } from '../core/base-url.js'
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

const appSrc = computed(() => {
  const base = getAppRouteBase(props.app.id)
  return reloadNonce.value > 0 ? `${base}?_r=${reloadNonce.value}` : base
})

const iconSrc = computed(() => {
  const first = props.app.manifest.icons[0]?.src ?? props.app.generatedIcons?.icon192
  return first ? `${getAppRouteBase(props.app.id)}${first}` : undefined
})

watch(
  [iframeEl, () => props.app.id],
  () => {
    emit('iframeReady', iframeEl.value)
  },
  { flush: 'post' },
)

onBeforeUnmount(() => {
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
}
</script>

<template>
  <div class="viewport-shell">
    <header class="viewport-bar">
      <div class="bar-left">
        <button id="btn-viewport-back" type="button" class="btn btn-sm" @click="emit('back')">
          ← Mortix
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
          <span class="app-ver">v{{ app.manifest.version }}</span>
        </div>
      </div>

      <div class="bar-right">
        <button id="btn-viewport-reload" type="button" class="btn btn-sm btn-ghost" @click="reloadFrame">
          重载
        </button>
        <button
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
    </header>

    <div class="frame-wrap">
      <iframe
        ref="iframeEl"
        class="app-frame"
        :title="app.manifest.name"
        :src="appSrc"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"
      />
    </div>
  </div>
</template>

<style scoped>
.viewport-shell {
  display: flex;
  flex-direction: column;
  height: 100dvh;
  background: var(--bg-canvas);
}

.viewport-bar {
  height: 46px;
  padding: 0 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}

.bar-left,
.bar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.active-app-chip {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.active-app-name {
  font-size: 13px;
  font-weight: 650;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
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
  max-width: 170px;
}

.app-ver {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
}

.frame-wrap {
  flex: 1;
  min-height: 0;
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

@media (max-width: 600px) {
  .app-ver {
    display: none;
  }
}
</style>
