<script setup lang="ts">
import { ref } from 'vue'
import type { InstalledAppRecord } from '@mortix/sdk'
import { updateIframeApp } from '../core/iframe-apps.js'
import { pushToast } from '../core/toasts.js'

const props = defineProps<{
  app: InstalledAppRecord
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'updated', app: InstalledAppRecord): void
}>()

const initialIcon = props.app.manifest.icons[0]?.src ?? ''

const url = ref(props.app.sourceUrl)
const name = ref(props.app.manifest.name)
const description = ref(props.app.manifest.description)
const iconUrl = ref(/^https?:\/\//i.test(initialIcon) ? initialIcon : '')
const openInNewWindow = ref(props.app.openInNewWindow === true)
const saving = ref(false)
const errorMessage = ref<string | null>(null)

async function handleSubmit() {
  if (saving.value) return
  errorMessage.value = null
  saving.value = true
  try {
    const updated = await updateIframeApp(props.app.id, {
      url: url.value,
      name: name.value,
      description: description.value,
      iconUrl: iconUrl.value,
      openInNewWindow: openInNewWindow.value,
    })
    pushToast(`已保存「${updated.manifest.name}」的修改`, 'success')
    emit('updated', updated)
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : '保存修改失败'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="modal-overlay" @click.self="!saving && emit('close')">
    <div class="edit-web-modal" role="dialog" aria-modal="true" aria-label="编辑在线网址应用">
      <header class="modal-head">
        <div>
          <h2 class="modal-title">编辑在线网址应用</h2>
          <p class="modal-sub">修改网址、名称、图标、描述或默认打开方式，修改后立即生效。</p>
        </div>
        <button
          type="button"
          class="btn btn-sm btn-ghost"
          :disabled="saving"
          aria-label="关闭"
          @click="emit('close')"
        >
          ✕
        </button>
      </header>

      <form class="edit-web-form" @submit.prevent="handleSubmit">
        <label class="field">
          <span class="field-label">应用网址 <span class="required">*</span></span>
          <input
            id="input-edit-web-app-url"
            v-model="url"
            type="url"
            class="input"
            placeholder="https://example.com/app/"
            required
          />
        </label>

        <div class="field-row">
          <label class="field">
            <span class="field-label">应用名称（可选）</span>
            <input
              id="input-edit-web-app-name"
              v-model="name"
              type="text"
              class="input"
              placeholder="留空默认使用域名"
              maxlength="60"
            />
          </label>
          <label class="field">
            <span class="field-label">图标 URL（可选）</span>
            <input
              id="input-edit-web-app-icon"
              v-model="iconUrl"
              type="url"
              class="input"
              placeholder="默认使用网站 favicon.ico"
            />
          </label>
        </div>

        <label class="field">
          <span class="field-label">描述（可选）</span>
          <input
            id="input-edit-web-app-desc"
            v-model="description"
            type="text"
            class="input"
            placeholder="一句话介绍这个应用"
            maxlength="140"
          />
        </label>

        <label class="web-app-toggle">
          <input
            id="chk-edit-web-app-open-new-window"
            v-model="openInNewWindow"
            type="checkbox"
          />
          <span class="web-app-toggle-copy">
            <strong>默认以新窗口打开</strong>
            <span>开启后，从启动台点击该应用会直接在浏览器新窗口打开目标网址，不再嵌入容器。</span>
          </span>
        </label>

        <p v-if="errorMessage" class="error-banner">{{ errorMessage }}</p>

        <div class="form-actions">
          <button type="button" class="btn" :disabled="saving" @click="emit('close')">取消</button>
          <button
            id="btn-confirm-edit-web-app"
            type="submit"
            class="btn btn-primary"
            :disabled="!url.trim() || saving"
          >
            {{ saving ? '保存中...' : '保存修改' }}
          </button>
        </div>
      </form>
    </div>
  </div>
</template>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 80;
  background: rgba(15, 23, 42, 0.48);
  backdrop-filter: blur(3px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 18px;
}

.edit-web-modal {
  width: min(560px, 100%);
  max-height: calc(100vh - 36px);
  overflow: auto;
  background: var(--bg-surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-lg);
  padding: 22px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.modal-title {
  margin: 0 0 6px;
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.02em;
}

.modal-sub {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--text-secondary);
}

.edit-web-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.field-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.required {
  color: var(--danger);
}

.field-row {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

.field-row .field {
  flex: 1 1 220px;
}

.web-app-toggle {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-canvas);
  cursor: pointer;
}

.web-app-toggle input {
  margin: 2px 0 0;
  flex-shrink: 0;
}

.web-app-toggle-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  font-size: 13px;
  color: var(--text-primary);
}

.web-app-toggle-copy strong {
  font-weight: 600;
}

.web-app-toggle-copy span {
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-secondary);
}

.error-banner {
  margin: 0;
  padding: 9px 11px;
  border-radius: var(--radius-sm);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
  line-height: 1.5;
}

.form-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}

@media (max-width: 480px) {
  .form-actions .btn {
    flex: 1 1 120px;
  }
}
</style>
