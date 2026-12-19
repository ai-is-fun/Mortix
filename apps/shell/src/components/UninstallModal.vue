<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { idbCountAppKeys, type InstalledAppRecord } from '@mortix/sdk'
import { isIframeApp } from '../core/app-mode.js'
import { formatBytes } from '../core/installer.js'

const props = defineProps<{
  app: InstalledAppRecord
  busy?: boolean
}>()

const emit = defineEmits<{
  (e: 'cancel'): void
  (e: 'confirm', clearData: boolean): void
}>()

const clearData = ref(true)
const dataKeyCount = ref<number | null>(null)
const iframeApp = computed(() => isIframeApp(props.app))

onMounted(async () => {
  try {
    dataKeyCount.value = await idbCountAppKeys(props.app.id)
  } catch {
    dataKeyCount.value = null
  }
})
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('cancel')">
    <div class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="uninstall-title">
      <h2 id="uninstall-title" class="modal-title">卸载「{{ app.manifest.name }}」</h2>
      <p v-if="iframeApp" class="modal-desc">
        卸载将移除该在线网址应用在 Mortix 中的入口记录（不会影响目标网站本身）。它未缓存离线资源，也无法安装到桌面。
      </p>
      <p v-else class="modal-desc">
        卸载将立即删除本地缓存的 {{ app.manifest.files.length }} 个应用文件（释放
        {{ formatBytes(app.totalBytes) }}），并注销其在 Mortix 中的入口。若你曾将它添加到桌面，旧快捷方式再次打开时也会显示已卸载提示。
      </p>

      <label class="checkbox-row">
        <input id="chk-clear-data" v-model="clearData" type="checkbox" />
        <span>
          同时清除该应用保存在本地的业务数据
          <template v-if="dataKeyCount !== null">（当前 {{ dataKeyCount }} 条记录）</template>
        </span>
      </label>

      <div class="modal-actions">
        <button type="button" class="btn" :disabled="busy" @click="emit('cancel')">取消</button>
        <button
          id="btn-confirm-uninstall"
          type="button"
          class="btn btn-danger"
          :disabled="busy"
          @click="emit('confirm', clearData)"
        >
          {{ busy ? '正在卸载...' : '确认卸载' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-title {
  margin: 0 0 8px;
  font-size: 17px;
  font-weight: 650;
}

.modal-desc {
  margin: 0 0 16px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.checkbox-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 12px;
  margin-bottom: 18px;
  border-radius: var(--radius-sm);
  background: var(--bg-subtle);
  font-size: 13px;
  line-height: 1.45;
  cursor: pointer;
}

.checkbox-row input {
  margin-top: 2px;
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
