<script setup lang="ts">
import { computed } from 'vue'
import type { InstalledAppRecord } from '@mortix/sdk'
import { getAppRouteBase } from '../core/base-url.js'
import AppIcon from './AppIcon.vue'

const props = defineProps<{
  app: InstalledAppRecord
}>()

const emit = defineEmits<{
  (e: 'close'): void
}>()

const standaloneUrl = computed(() => getAppRouteBase(props.app.id))
const iconSrc = computed(() => {
  const first = props.app.manifest.icons[0]?.src ?? props.app.generatedIcons?.icon192
  return first ? `${getAppRouteBase(props.app.id)}${first}` : undefined
})

function openStandaloneWindow() {
  window.open(standaloneUrl.value, '_blank', 'noopener')
  emit('close')
}
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')">
    <div class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="install-guide-title">
      <div class="modal-head">
        <AppIcon
          :src="iconSrc"
          :name="app.manifest.name"
          :theme-color="app.manifest.themeColor"
          :size="44"
        />
        <div class="modal-head-text">
          <h2 id="install-guide-title" class="modal-title">安装「{{ app.manifest.name }}」到桌面</h2>
          <p class="modal-sub">独立 PWA 作用域：<code>{{ standaloneUrl }}</code></p>
        </div>
      </div>

      <div class="guide-body">
        <p class="guide-lead">
          Mortix 为每个应用分配了独立的离线页面和 Web App Manifest，安装后的桌面图标可直接启动该应用，并与容器内共享同一份本地数据。
        </p>

        <ul class="guide-list">
          <li>
            <strong>电脑端 Chrome / Edge：</strong>
            打开独立窗口后，点击右下角浮出的「安装到桌面」或浏览器地址栏右侧安装图标即可。
          </li>
          <li>
            <strong>iOS Safari：</strong>
            打开独立页面后，点击底部分享图标 →「添加到主屏幕」，即可离线从主屏幕打开。
          </li>
          <li>
            <strong>Android Chrome：</strong>
            点击浏览器右上角菜单 →「添加到主屏幕」或「安装应用」创建独立入口。
          </li>
        </ul>
      </div>

      <div class="modal-actions">
        <button type="button" class="btn" @click="emit('close')">取消</button>
        <button
          id="btn-open-standalone-pwa"
          type="button"
          class="btn btn-primary"
          @click="openStandaloneWindow"
        >
          在独立窗口打开并安装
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
  margin: 0 0 3px;
  font-size: 17px;
  font-weight: 650;
}

.modal-sub {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.modal-sub code {
  font-family: var(--font-mono);
  background: var(--bg-subtle);
  padding: 1px 5px;
  border-radius: 5px;
  overflow-wrap: anywhere;
  word-break: break-all;
}

.guide-body {
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.guide-lead {
  margin: 0 0 12px;
}

.guide-list {
  margin: 0 0 18px;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 8px;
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
