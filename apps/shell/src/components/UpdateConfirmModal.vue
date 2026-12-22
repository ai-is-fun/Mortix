<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue'
import type { InstalledAppRecord, MortixAppManifest } from '@mortix/sdk'
import { getAppIconSrc } from '../core/iframe-apps.js'
import type { InstallProgress } from '../core/installer.js'
import AppIcon from './AppIcon.vue'

const props = defineProps<{
  app: InstalledAppRecord
  latestManifest: MortixAppManifest
  forceUpdate?: boolean
  hostCompatibilityMessage?: string
  busy?: boolean
  progress?: InstallProgress | null
}>()

const emit = defineEmits<{
  (e: 'cancel'): void
  (e: 'confirm'): void
}>()

const iconSrc = computed(() => getAppIconSrc(props.app))

const progressLabel = computed(() => {
  if (!props.busy) return ''
  const p = props.progress
  if (!p) return '正在更新...'
  switch (p.phase) {
    case 'manifest':
      return '正在校验远程清单...'
    case 'downloading':
      if (p.currentFile === '__zip__') {
        return '正在下载 ZIP 应用包...'
      }
      return `正在下载资源 (${p.loaded}/${p.total})...`
    case 'extracting':
      return `正在解压应用包 (${p.loaded}/${p.total})...`
    case 'caching':
      return `正在写入本地缓存 (${p.loaded}/${p.total})...`
    case 'saving':
      return '正在保存应用信息...'
    default:
      return '正在更新...'
  }
})

function reloadHost() {
  if (typeof window !== 'undefined') window.location.reload()
}

function handleKeyDown(event: KeyboardEvent) {
  if (event.key === 'Escape' && !props.busy && !props.forceUpdate) {
    emit('cancel')
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeyDown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeyDown)
})
</script>

<template>
  <div class="modal-backdrop" @click.self="!busy && !forceUpdate && emit('cancel')">
    <div class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="update-confirm-title">
      <div class="modal-head">
        <AppIcon
          :src="iconSrc"
          :name="app.manifest.name"
          :theme-color="app.manifest.themeColor"
          :size="44"
        />
        <div class="modal-head-text">
          <h2 id="update-confirm-title" class="modal-title">
            {{ forceUpdate ? '「' + app.manifest.name + '」需要强制更新' : '发现「' + app.manifest.name + '」新版本' }}
          </h2>
          <div class="version-compare">
            <span class="ver-chip">v{{ app.manifest.version }}</span>
            <span class="ver-arrow" aria-hidden="true">→</span>
            <span class="ver-chip ver-chip-new">v{{ latestManifest.version }}</span>
          </div>
        </div>
      </div>

      <p class="modal-desc">
        <template v-if="forceUpdate">
          该版本包含必须升级的数据或同步格式变更，更新前旧版本将不能继续使用。更新过程不会清除已保存的本地数据。
        </template>
        <template v-else>
          新版本包含 {{ latestManifest.files.length }} 个应用文件。更新过程不会清除已保存的本地数据；如果暂不更新，当前版本仍可继续正常使用。
        </template>
      </p>

      <p v-if="hostCompatibilityMessage" class="modal-warning" role="alert">
        {{ hostCompatibilityMessage }}
      </p>

      <div v-if="busy && progressLabel" class="update-progress" role="status" aria-live="polite">
        {{ progressLabel }}
      </div>

      <div class="modal-actions">
        <button
          v-if="!forceUpdate"
          id="btn-cancel-update"
          type="button"
          class="btn"
          :disabled="busy"
          @click="emit('cancel')"
        >
          暂不更新
        </button>
        <button
          v-if="hostCompatibilityMessage"
          id="btn-reload-host"
          type="button"
          class="btn btn-primary"
          @click="reloadHost"
        >
          刷新重试宿主
        </button>
        <button
          v-else
          id="btn-confirm-update"
          type="button"
          class="btn btn-primary"
          :disabled="busy"
          @click="emit('confirm')"
        >
          {{ busy ? '正在更新...' : forceUpdate ? '必须更新' : '立即更新' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-head {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 14px;
}

.modal-head-text {
  min-width: 0;
  flex: 1;
}

.modal-title {
  margin: 0 0 6px;
  font-size: 17px;
  font-weight: 650;
}

.version-compare {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.ver-chip {
  font-size: 12px;
  font-family: var(--font-mono);
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--bg-subtle);
  color: var(--text-secondary);
}

.ver-chip-new {
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}

.ver-arrow {
  font-size: 12px;
  color: var(--text-muted);
}

.modal-desc {
  margin: 0 0 16px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.update-progress {
  padding: 10px 12px;
  margin-bottom: 16px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  font-size: 12px;
  color: var(--text-secondary);
}

.modal-warning {
  margin: 0 0 16px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: color-mix(in srgb, var(--danger) 12%, var(--bg-surface));
  color: var(--danger);
  font-size: 12px;
  line-height: 1.5;
}

.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}

@media (max-width: 480px) {
  .modal-actions .btn {
    flex: 1;
    height: 40px;
  }
}
</style>
