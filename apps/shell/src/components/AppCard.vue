<script setup lang="ts">
import { computed } from 'vue'
import type { InstalledAppRecord } from '@mortix/sdk'
import { getAppRouteBase } from '../core/base-url.js'
import { formatBytes } from '../core/installer.js'
import AppIcon from './AppIcon.vue'

const props = defineProps<{
  app: InstalledAppRecord
  checkingUpdate?: boolean
}>()

const emit = defineEmits<{
  (e: 'open', app: InstalledAppRecord): void
  (e: 'installDesktop', app: InstalledAppRecord): void
  (e: 'checkUpdate', app: InstalledAppRecord): void
  (e: 'uninstall', app: InstalledAppRecord): void
}>()

const iconSrc = computed(() => {
  const first = props.app.manifest.icons[0]?.src ?? props.app.generatedIcons?.icon192
  return first ? `${getAppRouteBase(props.app.id)}${first}` : undefined
})

const sizeLabel = computed(() => formatBytes(props.app.totalBytes))
const isLocalZip = computed(
  () => props.app.sourceType === 'local-zip' || props.app.sourceUrl.startsWith('local-zip://'),
)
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
          <span class="version-tag">v{{ app.manifest.version }}</span>
        </div>
        <p class="card-desc">{{ app.manifest.description }}</p>
      </div>
    </div>

    <div class="card-stats">
      <span class="badge badge-success">已离线缓存</span>
      <span class="stat-text">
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
      <button
        :id="`btn-desktop-${app.id}`"
        type="button"
        class="btn btn-sm"
        @click="emit('installDesktop', app)"
      >
        安装到桌面
      </button>
      <button
        :id="`btn-update-${app.id}`"
        type="button"
        class="btn btn-sm btn-ghost"
        :disabled="checkingUpdate || isLocalZip"
        :title="isLocalZip ? '本地 ZIP 导入，请重新导入新版 ZIP 更新' : undefined"
        @click="emit('checkUpdate', app)"
      >
        {{ checkingUpdate ? '检查中...' : '检查更新' }}
      </button>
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

.card-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.open-btn {
  flex: 1;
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
