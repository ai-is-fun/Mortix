<script setup lang="ts">
import { computed, ref } from 'vue'
import type { InstalledAppRecord } from '@mortix/sdk'
import { withBase } from '../core/base-url.js'
import AppCard from './AppCard.vue'

const emptyLogoSrc = withBase('favicon.svg')

const props = defineProps<{
  apps: InstalledAppRecord[]
  checkingAppId: string | null
}>()

const emit = defineEmits<{
  (e: 'open', app: InstalledAppRecord): void
  (e: 'installDesktop', app: InstalledAppRecord): void
  (e: 'checkUpdate', app: InstalledAppRecord): void
  (e: 'uninstall', app: InstalledAppRecord): void
  (e: 'goStore'): void
}>()

const query = ref('')

const filteredApps = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return props.apps
  return props.apps.filter(
    (app) =>
      app.manifest.name.toLowerCase().includes(q) ||
      app.manifest.description.toLowerCase().includes(q) ||
      app.id.toLowerCase().includes(q),
  )
})
</script>

<template>
  <section class="launcher-section">
    <div class="section-header">
      <div>
        <h1 class="page-title">我的应用</h1>
        <p class="page-subtitle">
          所有已安装应用均已本地离线缓存，可在容器内直接运行或单独安装到电脑与手机桌面。
        </p>
      </div>
      <div class="header-tools">
        <input
          v-if="apps.length >= 2"
          id="input-search-installed"
          v-model="query"
          type="search"
          class="input search-input"
          placeholder="搜索已安装应用..."
        />
        <button id="btn-go-store" type="button" class="btn btn-primary" @click="emit('goStore')">
          + 安装远程应用
        </button>
      </div>
    </div>

    <div v-if="apps.length === 0" class="surface-card empty-state">
      <div class="empty-icon" aria-hidden="true">
        <img :src="emptyLogoSrc" alt="" width="44" height="44" />
      </div>
      <h2 class="empty-title">还没有安装任何应用</h2>
      <p class="empty-desc">
        前往「发现与安装」，你可以直接输入远程应用 URL 或 .zip 压缩包地址、导入本地 .zip 包，或从官方应用商店一键安装离线应用。
      </p>
      <button id="btn-empty-go-store" type="button" class="btn btn-primary" @click="emit('goStore')">
        前往发现与安装
      </button>
    </div>

    <div v-else-if="filteredApps.length === 0" class="surface-card empty-state">
      <p class="empty-desc">没有找到匹配「{{ query }}」的已安装应用。</p>
      <button type="button" class="btn" @click="query = ''">清除筛选</button>
    </div>

    <div v-else class="app-grid">
      <AppCard
        v-for="app in filteredApps"
        :key="app.id"
        :app="app"
        :checking-update="checkingAppId === app.id"
        @open="emit('open', $event)"
        @install-desktop="emit('installDesktop', $event)"
        @check-update="emit('checkUpdate', $event)"
        @uninstall="emit('uninstall', $event)"
      />
    </div>
  </section>
</template>

<style scoped>
.launcher-section {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.section-header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.page-title {
  margin: 0 0 6px;
  font-size: 24px;
  font-weight: 700;
  letter-spacing: -0.025em;
}

.page-subtitle {
  margin: 0;
  font-size: 14px;
  color: var(--text-secondary);
}

.header-tools {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  max-width: 100%;
}

.search-input {
  width: 210px;
  min-width: 0;
  height: 36px;
}

.app-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr));
  gap: 16px;
}

.empty-state {
  padding: 44px 24px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}

.empty-icon {
  width: 60px;
  height: 60px;
  border-radius: 16px;
  background: var(--bg-subtle);
  display: flex;
  align-items: center;
  justify-content: center;
}

.empty-title {
  margin: 4px 0 0;
  font-size: 18px;
  font-weight: 650;
}

.empty-desc {
  margin: 0;
  max-width: 460px;
  font-size: 14px;
  line-height: 1.6;
  color: var(--text-secondary);
}

@media (max-width: 640px) {
  .header-tools {
    width: 100%;
  }

  .search-input {
    flex: 1 1 140px;
    width: auto;
  }
}
</style>
