<script setup lang="ts">
import { computed } from 'vue'
import type { InstalledAppRecord } from '@mortix/sdk'
import { getIframeAppUrl, isIframeApp } from '../core/app-mode.js'
import { getAppRouteBase } from '../core/base-url.js'
import { getAppIconSrc } from '../core/iframe-apps.js'
import AppIcon from './AppIcon.vue'

const props = defineProps<{
  app: InstalledAppRecord
}>()

const emit = defineEmits<{
  (e: 'close'): void
}>()

const iframeApp = computed(() => isIframeApp(props.app))
const iframeUrl = computed(() => getIframeAppUrl(props.app))
const standaloneUrl = computed(() => getAppRouteBase(props.app.id))
const iconSrc = computed(() => getAppIconSrc(props.app))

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
          <h2 v-if="iframeApp" id="install-guide-title" class="modal-title">
            「{{ app.manifest.name }}」是在线网址应用
          </h2>
          <h2 v-else id="install-guide-title" class="modal-title">
            安装「{{ app.manifest.name }}」到桌面
          </h2>
          <p v-if="iframeApp" class="modal-sub">
            目标网址：<code>{{ app.sourceUrl }}</code>
          </p>
          <p v-else class="modal-sub">独立 PWA 作用域：<code>{{ standaloneUrl }}</code></p>
        </div>
      </div>

      <div v-if="iframeApp" class="guide-body">
        <p class="guide-lead">
          在线网址应用通过 iframe 嵌入目标网站运行，不缓存本地离线资源，也不提供 Mortix 独立 PWA 安装到桌面能力。你可以在容器内直接使用，或到浏览器新窗口打开目标网址。
        </p>
      </div>

      <div v-else class="guide-body">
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
        <a
          v-if="iframeApp && iframeUrl"
          id="btn-open-external-url"
          :href="iframeUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="btn btn-primary"
          @click="emit('close')"
        >
          在新窗口打开
        </a>
        <button
          v-else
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
