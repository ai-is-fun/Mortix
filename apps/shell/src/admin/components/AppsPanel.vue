<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  deleteApp,
  formatBytes,
  formatTime,
  listApps,
  listUsers,
  replaceAppGrants,
  updateApp,
  uploadApp,
} from '../api.js'
import { withBase } from '../../core/base-url.js'
import { inspectMortixZip } from '../../core/zip.js'
import {
  userRoleBadgeClass,
  userRoleLabel,
  type AdminApp,
  type AdminUser,
  type AppVisibility,
} from '../types.js'

const emit = defineEmits<{
  (e: 'notify', message: string, variant?: 'info' | 'success' | 'warning' | 'error'): void
  (e: 'changed'): void
}>()

const apps = ref<AdminApp[]>([])
const users = ref<AdminUser[]>([])
const loading = ref(false)
const error = ref<string | null>(null)
const deletingId = ref<string | null>(null)

const fileInput = ref<HTMLInputElement | null>(null)
const selectedFile = ref<File | null>(null)
const uploadVisibility = ref<AppVisibility>('public')
const uploadTags = ref('')
const uploadForceUpdate = ref(false)
const uploading = ref(false)
const uploadProgress = ref(0)
const uploadError = ref<string | null>(null)
const dragOver = ref(false)
const parsingFile = ref(false)
const parsedPackageInfo = ref<{
  id: string
  name: string
  version: string
  tags: string[]
  visibility?: AppVisibility
  forceUpdate: boolean
} | null>(null)
let parseSeq = 0

const grantsApp = ref<AdminApp | null>(null)
const grantsSelection = ref<string[]>([])
const savingGrants = ref(false)
const grantsError = ref<string | null>(null)

const editingApp = ref<AdminApp | null>(null)
const editVisibility = ref<AppVisibility>('protected')
const editTags = ref('')
const editForceUpdate = ref(false)
const savingEdit = ref(false)
const editError = ref<string | null>(null)

const visibilityOptions: { value: AppVisibility; label: string; hint: string }[] = [
  { value: 'public', label: 'public · 公开', hint: '所有用户可见并可直接安装' },
  { value: 'protected', label: 'protected · 授权可装', hint: '所有人可见，登录并授权后允许安装' },
  { value: 'private', label: 'private · 私有', hint: '仅管理员、安装员或授权用户可见并可安装' },
]

const uploadVisibilityHint = computed(() => {
  const base = visibilityOptions.find((opt) => opt.value === uploadVisibility.value)?.hint ?? ''
  return `${base}。更新已有应用时会自动沿用旧版本可见性。`
})

const uploadParseHint = computed(() => {
  if (parsingFile.value) return '正在解析应用包内容...'
  const info = parsedPackageInfo.value
  if (!info) return ''
  const parts = [`${info.name} v${info.version}`]
  if (info.visibility) parts.push(`可见性 ${info.visibility}`)
  if (info.tags.length > 0) parts.push(`标签 ${info.tags.join('、')}`)
  if (info.forceUpdate) parts.push('强制更新')
  return `已解析：${parts.join(' · ')}`
})

async function load() {
  loading.value = true
  error.value = null
  try {
    const [appList, userList] = await Promise.all([listApps(), listUsers()])
    apps.value = appList
    users.value = userList
  } catch (err) {
    error.value = err instanceof Error ? err.message : '加载应用列表失败'
  } finally {
    loading.value = false
  }
}

function chooseFile() {
  if (uploading.value) return
  fileInput.value?.click()
}

async function setFile(file: File | null) {
  const seq = ++parseSeq
  uploadError.value = null
  parsedPackageInfo.value = null
  if (!file) {
    parsingFile.value = false
    return
  }
  if (!file.name.toLowerCase().endsWith('.zip')) {
    uploadError.value = '请选择 .zip 格式的 Mortix 应用包'
    selectedFile.value = null
    parsingFile.value = false
    return
  }
  selectedFile.value = file
  uploadVisibility.value = 'public'
  uploadTags.value = ''
  uploadForceUpdate.value = false
  parsingFile.value = true
  try {
    const buffer = await file.arrayBuffer()
    if (seq !== parseSeq) return
    const pkg = await inspectMortixZip(buffer, withBase('icons/icon-192.png'))
    if (seq !== parseSeq) return
    const manifest = pkg.manifest
    uploadVisibility.value = manifest.visibility ?? 'public'
    uploadTags.value = (manifest.tags ?? []).join(', ')
    uploadForceUpdate.value = apps.value.find((app) => app.id === manifest.id)?.forceUpdate ?? false
    parsedPackageInfo.value = {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      tags: manifest.tags ?? [],
      visibility: manifest.visibility,
      forceUpdate: uploadForceUpdate.value,
    }
  } catch (err) {
    if (seq !== parseSeq) return
    selectedFile.value = null
    uploadError.value = err instanceof Error ? err.message : '解析应用包失败'
  } finally {
    if (seq === parseSeq) parsingFile.value = false
  }
}

function handleFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0] ?? null
  input.value = ''
  void setFile(file)
}

function handleDrop(event: DragEvent) {
  dragOver.value = false
  if (uploading.value) return
  const file = event.dataTransfer?.files?.[0] ?? null
  void setFile(file)
}

async function handleUpload() {
  if (uploading.value || parsingFile.value) return
  uploadError.value = null
  if (!selectedFile.value) {
    uploadError.value = '请先选择应用 .zip 安装包'
    return
  }
  uploading.value = true
  uploadProgress.value = 0
  try {
    const app = await uploadApp(
      selectedFile.value,
      uploadVisibility.value,
      uploadTags.value,
      uploadForceUpdate.value,
      (percent) => {
        uploadProgress.value = percent
      },
    )
    parseSeq++
    selectedFile.value = null
    uploadTags.value = ''
    uploadForceUpdate.value = false
    parsedPackageInfo.value = null
    parsingFile.value = false
    emit('notify', `已发布应用「${app.name}」v${app.version}`, 'success')
    emit('changed')
    await load()
  } catch (err) {
    uploadError.value = err instanceof Error ? err.message : '上传应用失败'
  } finally {
    uploading.value = false
    uploadProgress.value = 0
  }
}

async function handleVisibilityChange(app: AdminApp, event: Event) {
  const select = event.target as HTMLSelectElement
  const next = select.value as AppVisibility
  try {
    const updated = await updateApp(app.id, { visibility: next })
    const idx = apps.value.findIndex((item) => item.id === app.id)
    if (idx >= 0) apps.value[idx] = { ...apps.value[idx]!, ...updated }
    emit('notify', `「${app.name}」可见性已调整为 ${next}`, 'success')
  } catch (err) {
    select.value = app.visibility
    emit('notify', err instanceof Error ? err.message : '更新可见性失败', 'error')
  }
}

function parseTagInput(raw: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const part of raw.split(/[,，]/g)) {
    const tag = part.trim()
    if (!tag || seen.has(tag)) continue
    seen.add(tag)
    result.push(tag)
    if (result.length >= 20) break
  }
  return result
}

async function handleForceUpdateChange(app: AdminApp, event: Event) {
  const input = event.target as HTMLInputElement
  const next = input.checked
  try {
    const updated = await updateApp(app.id, { forceUpdate: next })
    const idx = apps.value.findIndex((item) => item.id === app.id)
    if (idx >= 0) apps.value[idx] = { ...apps.value[idx]!, ...updated }
    emit('notify', `「${app.name}」强制更新已${next ? '开启' : '关闭'}`, 'success')
    emit('changed')
  } catch (err) {
    input.checked = app.forceUpdate
    emit('notify', err instanceof Error ? err.message : '更新强制更新设置失败', 'error')
  }
}

function openEdit(app: AdminApp) {
  editingApp.value = app
  editVisibility.value = app.visibility
  editTags.value = app.tags.join(', ')
  editForceUpdate.value = app.forceUpdate
  editError.value = null
}

async function handleSaveEdit() {
  const target = editingApp.value
  if (!target || savingEdit.value) return
  editError.value = null
  savingEdit.value = true
  try {
    const updated = await updateApp(target.id, {
      visibility: editVisibility.value,
      tags: parseTagInput(editTags.value),
      forceUpdate: editForceUpdate.value,
    })
    const idx = apps.value.findIndex((item) => item.id === target.id)
    if (idx >= 0) apps.value[idx] = { ...apps.value[idx]!, ...updated }
    editingApp.value = null
    emit('notify', `已更新应用「${target.name}」`, 'success')
    emit('changed')
    await load()
  } catch (err) {
    editError.value = err instanceof Error ? err.message : '保存应用信息失败'
  } finally {
    savingEdit.value = false
  }
}

function openGrants(app: AdminApp) {
  grantsApp.value = app
  grantsSelection.value = [...app.grantedUserIds]
  grantsError.value = null
}

function toggleGrantUser(userId: string) {
  if (grantsSelection.value.includes(userId)) {
    grantsSelection.value = grantsSelection.value.filter((id) => id !== userId)
  } else {
    grantsSelection.value = [...grantsSelection.value, userId]
  }
}

async function handleSaveGrants() {
  const target = grantsApp.value
  if (!target || savingGrants.value) return
  grantsError.value = null
  savingGrants.value = true
  try {
    const grantedUserIds = await replaceAppGrants(target.id, grantsSelection.value)
    const idx = apps.value.findIndex((item) => item.id === target.id)
    if (idx >= 0) apps.value[idx] = { ...apps.value[idx]!, grantedUserIds }
    grantsApp.value = null
    emit('notify', `已更新「${target.name}」的授权用户`, 'success')
    emit('changed')
    await load()
  } catch (err) {
    grantsError.value = err instanceof Error ? err.message : '保存授权失败'
  } finally {
    savingGrants.value = false
  }
}

async function handleDelete(app: AdminApp) {
  if (deletingId.value) return
  const confirmed =
    typeof window !== 'undefined'
      ? window.confirm(
          `确定删除应用「${app.name}」(v${app.version}) 吗？应用包与相关授权会一并删除，已安装用户的本地数据不受影响。`,
        )
      : true
  if (!confirmed) return
  deletingId.value = app.id
  try {
    await deleteApp(app.id)
    emit('notify', `已删除应用「${app.name}」`, 'success')
    emit('changed')
    await load()
  } catch (err) {
    emit('notify', err instanceof Error ? err.message : '删除应用失败', 'error')
  } finally {
    deletingId.value = null
  }
}

function visibilityLabel(visibility: AppVisibility): string {
  if (visibility === 'public') return '公开'
  if (visibility === 'protected') return '授权可装'
  return '私有授权'
}

onMounted(() => {
  void load()
})
</script>

<template>
  <section class="panel-section">
    <div class="page-head">
      <div>
        <h1 class="page-title">应用管理</h1>
        <p class="page-subtitle">
          上传 Mortix 子应用 .zip 安装包并管理可见性、强制更新设置。应用仅保留最新版本，重复上传同 id 应用会更新版本并覆盖旧包。
        </p>
      </div>
      <div class="head-actions">
        <button class="btn btn-sm" type="button" :disabled="loading" @click="load">
          {{ loading ? '刷新中...' : '刷新' }}
        </button>
      </div>
    </div>

    <p v-if="error" class="error-banner">{{ error }}</p>

    <div class="surface-card upload-card">
      <div class="upload-head">
        <div>
          <h2 class="card-title">上传新应用 / 更新版本</h2>
          <p class="card-sub">
            应用包内需包含 <code>mortix-manifest.json</code>（位于包根目录或单层子目录），选择压缩包后会自动解析其中的初始可见性（<code>visibility</code>）与标签（<code>tags</code>）并填入下方表单，服务端会再次校验清单与资源完整性。更新已有应用时会沿用旧版本可见性并合并历史标签。
          </p>
        </div>
      </div>

      <div
        class="dropzone"
        :class="{ active: dragOver, disabled: uploading }"
        @dragover.prevent="dragOver = true"
        @dragleave.prevent="dragOver = false"
        @drop.prevent="handleDrop"
      >
        <input
          ref="fileInput"
          type="file"
          accept=".zip,application/zip"
          hidden
          @change="handleFileChange"
        />
        <div class="dropzone-info">
          <strong v-if="selectedFile">{{ selectedFile.name }}</strong>
          <strong v-else>拖拽应用 .zip 到此处，或点击选择文件</strong>
          <span class="muted">
            {{ selectedFile ? formatBytes(selectedFile.size) : '最大支持 50 MB 的 Mortix 应用包' }}
          </span>
          <span v-if="uploadParseHint" class="parse-hint">{{ uploadParseHint }}</span>
        </div>
        <button class="btn btn-sm" type="button" :disabled="uploading" @click="chooseFile">
          {{ selectedFile ? '重新选择' : '选择 .zip' }}
        </button>
      </div>

      <div class="upload-options">
        <label class="field">
          <span class="field-label">初始可见性</span>
          <select v-model="uploadVisibility" class="select" :disabled="uploading || parsingFile">
            <option v-for="opt in visibilityOptions" :key="opt.value" :value="opt.value">
              {{ opt.label }}
            </option>
          </select>
          <span class="field-hint">{{ uploadVisibilityHint }}</span>
        </label>
        <label class="field">
          <span class="field-label">标签</span>
          <input
            v-model="uploadTags"
            class="input"
            type="text"
            placeholder="用逗号分隔，例如：效率, 笔记"
            :disabled="uploading || parsingFile"
          />
          <span class="field-hint">
            选择应用包后会自动解析 mortix-manifest.json 的 tags 并填入此处，可继续修改；服务端会与旧版本已设置的标签合并去重。
          </span>
        </label>
        <label class="field">
          <span class="field-label">强制更新</span>
          <span class="checkbox-inline">
            <input
              v-model="uploadForceUpdate"
              type="checkbox"
              :disabled="uploading || parsingFile"
            />
            <span>新版本发布后强制旧版本用户升级</span>
          </span>
          <span class="field-hint">
            更新已有应用时自动带入当前设置；应用包清单中的 forceUpdate 声明会被忽略，以管理端设置为准。
          </span>
        </label>
      </div>

      <div v-if="uploading" class="progress-box">
        <div class="progress-meta">
          <span>正在上传应用包并校验...</span>
          <span>{{ uploadProgress }}%</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill" :style="{ width: `${uploadProgress}%` }" />
        </div>
      </div>

      <p v-if="uploadError" class="error-banner">{{ uploadError }}</p>

      <div class="upload-foot">
        <button
          id="btn-upload-app"
          class="btn btn-primary"
          type="button"
          :disabled="uploading || parsingFile || !selectedFile"
          @click="handleUpload"
        >
          {{ parsingFile ? '解析中...' : uploading ? '上传中...' : '上传并发布' }}
        </button>
      </div>
    </div>

    <div class="app-list-head">
      <h2 class="card-title">已上架应用（{{ apps.length }}）</h2>
    </div>

    <div v-if="loading && apps.length === 0" class="muted">正在加载应用列表...</div>
    <div v-else-if="apps.length === 0" class="surface-card empty-card">
      还没有上架任何应用。上传第一个 Mortix 应用 .zip 安装包后，普通用户即可在 Mortix 壳中看到它。
    </div>

    <div v-else class="app-grid">
      <article
        v-for="app in apps"
        :key="app.id"
        class="surface-card app-card"
        :data-admin-app-id="app.id"
      >
        <div class="app-top">
          <div class="app-icon" :style="app.themeColor ? { background: app.themeColor } : undefined">
            <img v-if="app.iconUrl" :src="app.iconUrl" :alt="app.name" />
            <span v-else>{{ (app.shortName || app.name).slice(0, 1) }}</span>
          </div>
          <div class="app-info">
            <div class="app-title-row">
              <h3>{{ app.name }}</h3>
              <span class="badge">v{{ app.version }}</span>
              <span class="badge" :class="`badge-${app.visibility}`">
                {{ visibilityLabel(app.visibility) }}
              </span>
              <span v-if="app.forceUpdate" class="badge badge-force">强制更新</span>
            </div>
            <p class="app-desc">{{ app.description || '暂无描述' }}</p>
            <div class="app-meta muted">
              <span><code>{{ app.id }}</code></span>
              <span>{{ formatBytes(app.packageSize) }}</span>
              <span>更新于 {{ formatTime(app.updatedAt) }}</span>
            </div>
          </div>
        </div>

        <div class="app-tags" v-if="app.tags.length">
          <span v-for="tag in app.tags" :key="tag" class="tag">{{ tag }}</span>
        </div>

        <div class="app-controls">
          <label class="inline-control">
            <span class="field-label">可见性</span>
            <select
              class="select select-sm"
              :value="app.visibility"
              @change="handleVisibilityChange(app, $event)"
            >
              <option value="public">public · 公开</option>
              <option value="protected">protected · 授权可装</option>
              <option value="private">private · 私有</option>
            </select>
          </label>

          <label class="inline-control">
            <span class="field-label">强制更新</span>
            <input
              type="checkbox"
              :checked="app.forceUpdate"
              @change="handleForceUpdateChange(app, $event)"
            />
          </label>

          <div class="app-actions">
            <button class="btn btn-sm" type="button" @click="openEdit(app)">编辑</button>
            <button class="btn btn-sm" type="button" @click="openGrants(app)">
              授权用户（{{ app.grantedUserIds.length }}）
            </button>
            <button
              class="btn btn-sm btn-danger"
              type="button"
              :disabled="deletingId === app.id"
              @click="handleDelete(app)"
            >
              {{ deletingId === app.id ? '删除中...' : '删除' }}
            </button>
          </div>
        </div>
      </article>
    </div>

    <Teleport to="body">
      <div v-if="editingApp" class="modal-overlay" @click.self="!savingEdit && (editingApp = null)">
        <div class="modal-card">
          <div class="modal-head">
            <div>
              <h2 class="modal-title">编辑应用：{{ editingApp.name }}</h2>
              <p class="modal-sub">修改已上架应用的可见性与标签。</p>
            </div>
            <button class="btn btn-sm btn-ghost" type="button" @click="editingApp = null">✕</button>
          </div>
          <form class="modal-body" @submit.prevent="handleSaveEdit">
            <label class="field">
              <span class="field-label">可见性</span>
              <select v-model="editVisibility" class="select" :disabled="savingEdit">
                <option v-for="opt in visibilityOptions" :key="opt.value" :value="opt.value">
                  {{ opt.label }}
                </option>
              </select>
            </label>
            <label class="field">
              <span class="field-label">标签</span>
              <input
                v-model="editTags"
                class="input"
                type="text"
                placeholder="用逗号分隔，例如：效率, 笔记"
                :disabled="savingEdit"
              />
              <span class="field-hint">最多 20 个标签，自动去重；留空表示清除标签。</span>
            </label>
            <label class="field">
              <span class="field-label">强制更新</span>
              <span class="checkbox-inline">
                <input v-model="editForceUpdate" type="checkbox" :disabled="savingEdit" />
                <span>开启后，已安装旧版本的用户必须更新后才能继续使用</span>
              </span>
            </label>
            <p v-if="editError" class="error-banner">{{ editError }}</p>
            <div class="modal-foot">
              <button class="btn" type="button" :disabled="savingEdit" @click="editingApp = null">取消</button>
              <button class="btn btn-primary" type="submit" :disabled="savingEdit">
                {{ savingEdit ? '保存中...' : '保存修改' }}
              </button>
            </div>
          </form>
        </div>
      </div>

      <div v-if="grantsApp" class="modal-overlay" @click.self="!savingGrants && (grantsApp = null)">
        <div class="modal-card modal-wide">
          <div class="modal-head">
            <div>
              <h2 class="modal-title">授权用户：{{ grantsApp.name }}</h2>
              <p class="modal-sub">
                当前可见性：{{ visibilityLabel(grantsApp.visibility) }}。protected / private 应用需授权后才能被对应用户访问。
              </p>
            </div>
            <button class="btn btn-sm btn-ghost" type="button" @click="grantsApp = null">✕</button>
          </div>
          <div class="modal-body">
            <p v-if="users.length === 0" class="muted">暂无普通用户可授权。</p>
            <div v-else class="grant-list">
              <label
                v-for="user in users"
                :key="user.id"
                class="grant-item"
                :class="{ selected: grantsSelection.includes(user.id) }"
              >
                <input
                  type="checkbox"
                  :checked="grantsSelection.includes(user.id)"
                  @change="toggleGrantUser(user.id)"
                />
                <div class="grant-info">
                  <div class="grant-title-row">
                    <strong>{{ user.username }}</strong>
                    <span class="muted">{{ user.displayName || '未设置显示名称' }}</span>
                    <span class="badge" :class="userRoleBadgeClass(user.role)">
                      {{ userRoleLabel(user.role) }}
                    </span>
                  </div>
                </div>
              </label>
            </div>
            <p class="field-hint">
              管理员和安装员始终可以查看并安装全部应用；此处授权主要用于普通用户。
            </p>
            <p v-if="grantsError" class="error-banner">{{ grantsError }}</p>
            <div class="modal-foot">
              <button class="btn" type="button" :disabled="savingGrants" @click="grantsApp = null">取消</button>
              <button class="btn btn-primary" type="button" :disabled="savingGrants" @click="handleSaveGrants">
                {{ savingGrants ? '保存中...' : '保存授权' }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.panel-section {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.page-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.page-title {
  margin: 0 0 5px;
  font-size: 23px;
  font-weight: 700;
  letter-spacing: -0.02em;
}

.page-subtitle {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.head-actions {
  display: flex;
  gap: 8px;
}

.upload-card {
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.card-title {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
}

.card-sub {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.5;
}

.dropzone {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 16px;
  border-radius: var(--radius-sm);
  border: 1px dashed var(--border-strong);
  background: var(--bg-subtle);
  transition: border-color 120ms ease, background-color 120ms ease;
}

.dropzone.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.dropzone.disabled {
  opacity: 0.65;
}

.dropzone-info {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.dropzone-info strong {
  overflow-wrap: anywhere;
}

.dropzone-info .muted {
  font-size: 12px;
}

.parse-hint {
  font-size: 12px;
  color: var(--success);
  overflow-wrap: anywhere;
}

.upload-options {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 12px;
}

.checkbox-inline {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  font-size: 13px;
  color: var(--text-primary);
}

.progress-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.progress-meta {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-secondary);
}

.progress-track {
  height: 6px;
  border-radius: 999px;
  background: var(--bg-subtle);
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  background: var(--accent);
  transition: width 140ms ease;
}

.upload-foot {
  display: flex;
  justify-content: flex-end;
}

.app-list-head {
  margin-top: 4px;
}

.empty-card {
  padding: 28px;
  text-align: center;
  color: var(--text-muted);
  font-size: 13px;
}

.app-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 340px), 1fr));
  gap: 12px;
}

.app-card {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.app-top {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}

.app-icon {
  width: 46px;
  height: 46px;
  border-radius: 11px;
  background: #18181b;
  color: #fff;
  display: grid;
  place-items: center;
  font-weight: 700;
  font-size: 18px;
  overflow: hidden;
  flex-shrink: 0;
}

.app-icon img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.app-info {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.app-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.app-title-row h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
}

.app-desc {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.app-meta {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 11.5px;
}

.app-tags {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}

.tag {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  color: var(--text-muted);
}

.app-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}

.inline-control {
  display: flex;
  align-items: center;
  gap: 6px;
}

.app-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.grant-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 400px;
  overflow: auto;
}

.grant-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  cursor: pointer;
}

.grant-item.selected {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.grant-item input {
  margin-top: 3px;
}

.grant-info {
  min-width: 0;
}

.grant-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 13px;
}

@media (max-width: 640px) {
  .upload-options {
    grid-template-columns: 1fr;
  }
}
</style>
