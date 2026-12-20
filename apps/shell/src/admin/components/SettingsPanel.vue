<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { getSettings, updateSettings } from '../api.js'
import type { SettingSource, SystemSettingsResponse } from '../types.js'

const emit = defineEmits<{
  (e: 'notify', message: string, variant?: 'info' | 'success' | 'warning' | 'error'): void
  (e: 'changed'): void
}>()

const loading = ref(false)
const saving = ref(false)
const error = ref<string | null>(null)
const state = ref<SystemSettingsResponse | null>(null)

const allowOverride = ref(false)
const allowValue = ref(true)
const ttlOverride = ref(false)
const ttlValue = ref<number | string>(30)
const proxyOverride = ref(false)
const proxyValue = ref('')

function applyState(data: SystemSettingsResponse) {
  state.value = data
  allowOverride.value = data.overrides.allowRegistration !== null
  allowValue.value =
    data.overrides.allowRegistration ?? data.envDefaults.allowRegistration
  ttlOverride.value = data.overrides.sessionTtlDays !== null
  ttlValue.value = data.overrides.sessionTtlDays ?? data.envDefaults.sessionTtlDays
  proxyOverride.value = data.overrides.urlMetaProxy !== null
  proxyValue.value =
    data.overrides.urlMetaProxy ?? data.envDefaults.urlMetaProxy ?? ''
}

function parseProxyTemplate(raw: string): string | null {
  const template = raw.trim()
  if (!template || template.length > 512) return null
  if (!template.includes('{url}')) return null
  try {
    const probe = new URL(template.replaceAll('{url}', 'https://example.com/'))
    if (probe.protocol !== 'http:' && probe.protocol !== 'https:') return null
  } catch {
    return null
  }
  return template
}

async function load() {
  loading.value = true
  error.value = null
  try {
    applyState(await getSettings())
  } catch (err) {
    error.value = err instanceof Error ? err.message : '加载系统设置失败'
  } finally {
    loading.value = false
  }
}

async function handleSave() {
  if (saving.value) return
  error.value = null
  let parsedTtl: number | null = null
  if (ttlOverride.value) {
    parsedTtl = Number(ttlValue.value)
    if (!Number.isInteger(parsedTtl) || parsedTtl < 1 || parsedTtl > 365) {
      error.value = '会话有效期必须为 1~365 的整数天数'
      return
    }
  }
  let parsedProxy: string | null = null
  if (proxyOverride.value) {
    parsedProxy = parseProxyTemplate(proxyValue.value)
    if (parsedProxy === null) {
      error.value = '公共代理地址必须为包含 {url} 占位符的 http/https 地址'
      return
    }
  }
  saving.value = true
  try {
    const data = await updateSettings({
      allowRegistration: allowOverride.value ? allowValue.value : null,
      sessionTtlDays: ttlOverride.value ? parsedTtl : null,
      urlMetaProxy: proxyOverride.value ? parsedProxy : null,
    })
    applyState(data)
    emit('notify', '系统设置已保存', 'success')
    emit('changed')
  } catch (err) {
    error.value = err instanceof Error ? err.message : '保存系统设置失败'
  } finally {
    saving.value = false
  }
}

async function handleReset() {
  if (saving.value) return
  error.value = null
  saving.value = true
  try {
    const data = await updateSettings({
      allowRegistration: null,
      sessionTtlDays: null,
      urlMetaProxy: null,
    })
    applyState(data)
    emit('notify', '已清除管理中心覆盖，恢复为环境变量默认值', 'success')
    emit('changed')
  } catch (err) {
    error.value = err instanceof Error ? err.message : '恢复默认设置失败'
  } finally {
    saving.value = false
  }
}

function sourceLabel(source: SettingSource): string {
  if (source === 'database') return '管理中心覆盖'
  if (source === 'env') return '环境变量'
  return '内置默认'
}

function sourceClass(source: SettingSource): string {
  return source === 'database' ? 'source-override' : source === 'env' ? 'source-env' : 'source-default'
}

onMounted(() => {
  void load()
})
</script>

<template>
  <section class="panel-section settings-panel">
    <div class="page-head">
      <div>
        <h1 class="page-title">系统设置</h1>
        <p class="page-subtitle">
          在管理中心覆盖环境变量 ALLOW_REGISTRATION、SESSION_TTL_DAYS 与 URL_META_PROXY；未覆盖时自动回退到环境变量默认值。
        </p>
      </div>
      <div class="head-actions">
        <button class="btn btn-sm" type="button" :disabled="loading || saving" @click="load">
          {{ loading ? '刷新中...' : '刷新' }}
        </button>
      </div>
    </div>

    <p v-if="error" class="error-banner">{{ error }}</p>

    <div v-if="loading && !state" class="loading-text">正在加载系统设置...</div>

    <template v-else-if="state">
      <div class="settings-grid">
        <article class="surface-card setting-card">
          <div class="setting-head">
            <div>
              <h2>自助注册</h2>
              <p class="setting-desc">
                控制普通用户能否在 Mortix Shell 中自行注册账号。关闭后仅管理员可在管理中心创建用户。
              </p>
            </div>
            <span class="badge setting-source" :class="sourceClass(state.sources.allowRegistration)">
              {{ sourceLabel(state.sources.allowRegistration) }}
            </span>
          </div>

          <label class="override-toggle">
            <input
              id="chk-override-registration"
              v-model="allowOverride"
              type="checkbox"
              :disabled="saving"
            />
            <span>在管理中心覆盖 <code>ALLOW_REGISTRATION</code></span>
          </label>

          <div class="setting-control" :class="{ disabled: !allowOverride }">
            <label class="value-toggle">
              <input
                id="chk-allow-registration"
                v-model="allowValue"
                type="checkbox"
                :disabled="!allowOverride || saving"
              />
              <span>允许新用户自助注册（当前生效：{{ state.settings.allowRegistration ? '开启' : '关闭' }}）</span>
            </label>
          </div>

          <p class="setting-meta">
            环境变量默认值：
            <strong>{{ state.envDefaults.allowRegistration ? 'true（允许）' : 'false（禁止）' }}</strong>
            <template v-if="!allowOverride">；当前使用默认值</template>
          </p>
        </article>

        <article class="surface-card setting-card">
          <div class="setting-head">
            <div>
              <h2>登录会话有效期</h2>
              <p class="setting-desc">
                设置登录 Cookie 与会话记录的有效天数，仅对保存后新登录的会话生效。
              </p>
            </div>
            <span class="badge setting-source" :class="sourceClass(state.sources.sessionTtlDays)">
              {{ sourceLabel(state.sources.sessionTtlDays) }}
            </span>
          </div>

          <label class="override-toggle">
            <input
              id="chk-override-session-ttl"
              v-model="ttlOverride"
              type="checkbox"
              :disabled="saving"
            />
            <span>在管理中心覆盖 <code>SESSION_TTL_DAYS</code></span>
          </label>

          <div class="setting-control ttl-control" :class="{ disabled: !ttlOverride }">
            <input
              id="input-session-ttl"
              v-model.number="ttlValue"
              type="number"
              min="1"
              max="365"
              step="1"
              class="input ttl-input"
              :disabled="!ttlOverride || saving"
            />
            <span>天（1~365，当前生效：{{ state.settings.sessionTtlDays }} 天）</span>
          </div>

          <p class="setting-meta">
            环境变量默认值：<strong>{{ state.envDefaults.sessionTtlDays }} 天</strong>
            <template v-if="!ttlOverride">；当前使用默认值</template>
          </p>
        </article>

        <article class="surface-card setting-card">
          <div class="setting-head">
            <div>
              <h2>在线网址信息代理</h2>
              <p class="setting-desc">
                配置可跨域代理任意请求的公共代理地址（例如 <code>https://any.paddings.cn/gh-proxy/{url}</code>）。
                配置后前端会优先通过该代理直接抓取目标网页标题与描述，失败或未配置时再回退到 CF 后端。
              </p>
            </div>
            <span class="badge setting-source" :class="sourceClass(state.sources.urlMetaProxy)">
              {{ sourceLabel(state.sources.urlMetaProxy) }}
            </span>
          </div>

          <label class="override-toggle">
            <input
              id="chk-override-url-meta-proxy"
              v-model="proxyOverride"
              type="checkbox"
              :disabled="saving"
            />
            <span>在管理中心覆盖 <code>URL_META_PROXY</code></span>
          </label>

          <div class="setting-control" :class="{ disabled: !proxyOverride }">
            <input
              id="input-url-meta-proxy"
              v-model="proxyValue"
              type="url"
              class="input"
              placeholder="https://any.paddings.cn/gh-proxy/{url}"
              :disabled="!proxyOverride || saving"
            />
            <p class="setting-meta proxy-help">
              <code>{'{url}'}</code> 会被替换为完整目标网址，且代理需返回允许跨域的响应头（如 <code>Access-Control-Allow-Origin: *</code>）。
            </p>
          </div>

          <p class="setting-meta">
            环境变量默认值：
            <strong>{{ state.envDefaults.urlMetaProxy || '未配置' }}</strong>
            <template v-if="!proxyOverride">；当前使用默认值</template>
          </p>
        </article>
      </div>

      <div class="settings-actions">
        <button
          id="btn-save-settings"
          class="btn btn-primary"
          type="button"
          :disabled="saving || loading"
          @click="handleSave"
        >
          {{ saving ? '保存中...' : '保存设置' }}
        </button>
        <button
          id="btn-reset-settings"
          class="btn"
          type="button"
          :disabled="saving || loading"
          @click="handleReset"
        >
          清除覆盖，恢复环境变量默认
        </button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.settings-panel {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.loading-text {
  padding: 24px;
  text-align: center;
  color: var(--text-muted);
  font-size: 13px;
}

.settings-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: 14px;
}

.setting-card {
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.setting-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.setting-head h2 {
  margin: 0 0 5px;
  font-size: 16px;
  font-weight: 650;
}

.setting-desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.setting-source {
  flex-shrink: 0;
}

.source-override {
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 35%, var(--border));
  background: var(--accent-soft);
}

.source-env {
  color: var(--success);
  border-color: color-mix(in srgb, var(--success) 30%, var(--border));
  background: var(--success-soft);
}

.source-default {
  color: var(--text-secondary);
}

.override-toggle,
.value-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  cursor: pointer;
}

.override-toggle {
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
}

.override-toggle input,
.value-toggle input {
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
  cursor: pointer;
}

.setting-control {
  padding: 12px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
}

.setting-control.disabled {
  opacity: 0.6;
}

.ttl-control {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  color: var(--text-secondary);
}

.ttl-input {
  width: 110px;
  flex-shrink: 0;
}

.setting-meta {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-muted);
}

.setting-meta strong {
  color: var(--text-secondary);
  word-break: break-all;
}

.proxy-help {
  margin-top: 8px;
}

.settings-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
</style>
