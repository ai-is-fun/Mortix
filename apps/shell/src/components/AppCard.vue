<script setup lang="ts">
import { computed } from 'vue'
import type { InstalledAppRecord } from '@mortix/sdk'
import { formatIframeAppHost, getIframeAppUrl, isIframeApp } from '../core/app-mode.js'
import { getAppIconSrc } from '../core/iframe-apps.js'
import { formatBytes } from '../core/installer.js'
import AppIcon from './AppIcon.vue'

const props = defineProps<{
  app: InstalledAppRecord
  checkingUpdate?: boolean
  updateVersion?: string
  autoUpdate?: boolean
  autoUpdating?: boolean
}>()

const emit = defineEmits<{
  (e: 'open', app: InstalledAppRecord): void
  (e: 'installDesktop', app: InstalledAppRecord): void
  (e: 'checkUpdate', app: InstalledAppRecord): void
  (e: 'toggleAutoUpdate', app: InstalledAppRecord, enabled: boolean): void
  (e: 'uninstall', app: InstalledAppRecord): void
}>()

const iconSrc = computed(() => getAppIconSrc(props.app))
const sizeLabel = computed(() => formatBytes(props.app.totalBytes))
const isLocalZip = computed(
  () => props.app.sourceType === 'local-zip' || props.app.sourceUrl.startsWith('local-zip://'),
)
const iframeApp = computed(() => isIframeApp(props.app))
const iframeUrl = computed(() => getIframeAppUrl(props.app))
const sourceHost = computed(() => formatIframeAppHost(props.app.sourceUrl))
const autoUpdateDisabled = computed(() => isLocalZip.value || props.autoUpdating === true)

function handleAutoUpdateChange(event: Event) {
  const input = event.target as HTMLInputElement
  emit('toggleAutoUpdate', props.app, input.checked)
}
</script>

<template>
  <article class="surface-card app-card" :data-app-id="app.id">
    <div class="card-top" @click="emit('open', app)">
      <AppIcon
        :src="iconSrc"
        :name="app.manifest.name"
        :theme-color="app.manifest.themeColor"
        :size="52"
      />
      <div class="card-meta">
        <div class="card-title-row">
          <h3 class="card-title">{{ app.manifest.name }}</h3>
          <span class="version-tag">{{ iframeApp ? '在线' : `v${app.manifest.version}` }}</span>
        </div>
        <p class="card-desc">{{ app.manifest.description }}</p>
      </div>
    </div>

    <div class="card-stats">
      <span v-if="iframeApp" class="badge badge-warning">在线 iframe</span>
      <span v-else class="badge badge-success">已离线缓存</span>
      <span v-if="updateVersion" class="badge update-badge">可更新 v{{ updateVersion }}</span>
      <span v-if="iframeApp" class="stat-text stat-url" :title="app.sourceUrl">
        {{ sourceHost }} · 不支持离线
      </span>
      <span v-else class="stat-text">
        <template v-if="isLocalZip">本地 ZIP · </template>{{ sizeLabel }} · {{ app.manifest.files.length }} 个文件
      </span>
    </div>

    <div class="card-actions">
      <button
        :id="`btn-open-${app.id}`"
        type="button"
        class="btn btn-primary btn-sm open-btn"
        @click="emit('open', app)"
      >
        打开应用
      </button>
      <a
        v-if="iframeApp && iframeUrl"
        :id="`btn-external-${app.id}`"
        :href="iframeUrl"
        target="_blank"
        rel="noopener noreferrer"
        class="btn btn-sm"
        title="部分网站禁止 iframe 嵌入，如容器内显示空白可在此新窗口打开"
      >
        新窗口打开
      </a>
      <button
        v-else
        :id="`btn-desktop-${app.id}`"
        type="button"
        class="btn btn-sm"
        @click="emit('installDesktop', app)"
      >
        安装到桌面
      </button>
      <button
        v-if="!iframeApp"
        :id="`btn-update-${app.id}`"
        type="button"
        class="btn btn-sm btn-ghost"
        :disabled="checkingUpdate || autoUpdating || isLocalZip"
        :title="isLocalZip ? '本地 ZIP 导入，请重新导入新版 ZIP 更新' : undefined"
        @click="emit('checkUpdate', app)"
      >
        {{ autoUpdating ? '自动更新中...' : checkingUpdate ? '检查中...' : updateVersion ? `更新到 v${updateVersion}` : '检查更新' }}
      </button>
      <label
        v-if="!iframeApp"
        class="auto-update-toggle"
        :title="isLocalZip ? '本地 ZIP 导入的应用无法自动检查更新' : '有新版本时在打开应用列表或应用页面时自动更新'"
      >
        <input
          :id="`chk-auto-update-${app.id}`"
          type="checkbox"
          :checked="autoUpdate"
          :disabled="autoUpdateDisabled"
          @change="handleAutoUpdateChange"
        />
        <span>自动更新</span>
      </label>
      <button
        :id="`btn-uninstall-${app.id}`"
        type="button"
        class="btn btn-sm btn-ghost danger-text"
        @click="emit('uninstall', app)"
      >
        卸载
      </button>
    </div>
  </article>
</template>

<style scoped>
.app-card {
  min-width: 0;
  max-width: 100%;
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  transition: border-color 150ms ease, box-shadow 150ms ease, transform 150ms ease;
}

.app-card:hover {
  border-color: var(--border-strong);
  box-shadow: var(--shadow-md);
}

.card-top {
  display: flex;
  gap: 14px;
  align-items: flex-start;
  cursor: pointer;
}

.card-meta {
  min-width: 0;
  flex: 1;
}

.card-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}

.card-title {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
  letter-spacing: -0.01em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.version-tag {
  font-size: 11px;
  font-family: var(--font-mono);
  padding: 2px 6px;
  border-radius: 6px;
  background: var(--bg-subtle);
  color: var(--text-secondary);
  flex-shrink: 0;
}

.card-desc {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.card-stats {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}

.stat-text {
  font-size: 12px;
  color: var(--text-muted);
}

.update-badge {
  color: var(--warning);
  background: var(--warning-soft);
  border-color: color-mix(in srgb, var(--warning) 35%, var(--border));
}

.stat-url {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.open-btn {
  flex: 1;
}

.auto-update-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--text-secondary);
  cursor: pointer;
  user-select: none;
  padding: 0 2px;
}

.auto-update-toggle input {
  margin: 0;
  accent-color: var(--accent);
  cursor: pointer;
}

.auto-update-toggle input:disabled {
  cursor: not-allowed;
}

.auto-update-toggle:has(input:disabled) {
  opacity: 0.55;
  cursor: not-allowed;
}

.danger-text:hover:not(:disabled) {
  color: var(--danger);
  background: var(--danger-soft);
}

@media (max-width: 480px) {
  .app-card {
    padding: 15px;
  }

  .card-actions {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }

  .card-actions .btn {
    width: 100%;
    height: 36px;
  }

  .card-actions .btn-ghost {
    border-color: var(--border);
  }
}
</style>
