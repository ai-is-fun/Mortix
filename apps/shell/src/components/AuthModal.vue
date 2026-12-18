<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { MortixAccount } from '@mortix/sdk'
import {
  authConfigLoaded,
  loginAccount,
  refreshAuthConfig,
  registerAccount,
  registrationEnabled,
} from '../core/api.js'
import { withBase } from '../core/base-url.js'

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'authenticated', user: MortixAccount): void
}>()

const mode = ref<'login' | 'register'>('login')
const username = ref('')
const password = ref('')
const displayName = ref('')
const submitting = ref(false)
const errorMessage = ref<string | null>(null)
const adminUrl = withBase('admin/')

const canRegister = computed(() => authConfigLoaded.value && registrationEnabled.value)

function switchMode(next: 'login' | 'register') {
  if (submitting.value) return
  if (next === 'register' && !canRegister.value) return
  mode.value = next
  errorMessage.value = null
}

onMounted(() => {
  void refreshAuthConfig().then((allowed) => {
    if (!allowed) mode.value = 'login'
  })
})

watch(canRegister, (allowed) => {
  if (!allowed && mode.value === 'register') {
    mode.value = 'login'
  }
})

async function handleSubmit() {
  if (submitting.value) return
  errorMessage.value = null
  if (!username.value.trim()) {
    errorMessage.value = '请输入用户名'
    return
  }
  if (!password.value) {
    errorMessage.value = '请输入密码'
    return
  }
  submitting.value = true
  try {
    const user =
      mode.value === 'login'
        ? await loginAccount(username.value.trim(), password.value)
        : await registerAccount(
            username.value.trim(),
            password.value,
            displayName.value.trim() || undefined,
          )
    emit('authenticated', user)
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : '操作失败，请稍后重试'
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div class="modal-overlay" @click.self="!submitting && emit('close')">
    <div class="auth-modal" role="dialog" aria-modal="true" aria-label="Mortix 账号登录">
      <header class="modal-head">
        <div>
          <h2 class="modal-title">
            {{ mode === 'login' || !canRegister ? '登录 Mortix 账号' : '注册 Mortix 账号' }}
          </h2>
          <p class="modal-sub">
            登录后即可使用账号相关能力并获取管理中心分配的应用授权。不登录也不影响本地离线使用。
          </p>
        </div>
        <button
          type="button"
          class="btn btn-sm btn-ghost"
          :disabled="submitting"
          aria-label="关闭"
          @click="emit('close')"
        >
          ✕
        </button>
      </header>

      <div v-if="canRegister" class="mode-tabs">
        <button
          type="button"
          class="mode-tab"
          :class="{ active: mode === 'login' }"
          @click="switchMode('login')"
        >
          登录
        </button>
        <button
          type="button"
          class="mode-tab"
          :class="{ active: mode === 'register' }"
          @click="switchMode('register')"
        >
          注册新账号
        </button>
      </div>

      <form class="auth-form" @submit.prevent="handleSubmit">
        <label class="field">
          <span class="field-label">用户名</span>
          <input
            v-model="username"
            type="text"
            class="input"
            autocomplete="username"
            placeholder="3~32 位字母、数字、下划线或连字符"
            required
          />
        </label>

        <label v-if="mode === 'register' && canRegister" class="field">
          <span class="field-label">显示名称（可选）</span>
          <input v-model="displayName" type="text" class="input" placeholder="例如：张三" />
        </label>

        <label class="field">
          <span class="field-label">密码</span>
          <input
            v-model="password"
            type="password"
            class="input"
            :autocomplete="mode === 'login' ? 'current-password' : 'new-password'"
            placeholder="至少 6 位"
            required
          />
        </label>

        <p v-if="errorMessage" class="error-banner">{{ errorMessage }}</p>

        <button type="submit" class="btn btn-primary submit-btn" :disabled="submitting">
          {{
            submitting
              ? '请稍候...'
              : mode === 'login'
                ? '登录'
                : '注册并登录'
          }}
        </button>
      </form>

      <p class="footnote">
        已有管理员账号也可直接前往
        <a :href="adminUrl" target="_blank" rel="noopener">管理中心</a>
        管理用户与应用。
      </p>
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

.auth-modal {
  width: min(420px, 100%);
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

.mode-tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 4px;
  border-radius: 10px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
}

.mode-tab {
  border: none;
  background: transparent;
  border-radius: 7px;
  padding: 8px 10px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
}

.mode-tab.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-sm);
}

.auth-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.field-label {
  font-size: 12px;
  font-weight: 600;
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

.submit-btn {
  width: 100%;
}

.footnote {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.5;
}

.footnote a {
  color: var(--accent);
  text-decoration: none;
}
</style>
