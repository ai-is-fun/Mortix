<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  formatTime,
  getSyncSummary,
  listApps,
  listSyncChanges,
  listSyncRecords,
  listUsers,
} from '../api.js'
import type {
  AdminApp,
  AdminSyncChange,
  AdminSyncRecord,
  AdminSyncSummaryItem,
  AdminSyncTotals,
  AdminUser,
} from '../types.js'

const props = defineProps<{
  initialUserId?: string
}>()

const users = ref<AdminUser[]>([])
const apps = ref<AdminApp[]>([])
const summary = ref<AdminSyncSummaryItem[]>([])
const totals = ref<AdminSyncTotals>({ records: 0, deletedRecords: 0, changes: 0 })
const loading = ref(false)
const error = ref<string | null>(null)

const filterUserId = ref(props.initialUserId ?? '')
const filterAppId = ref('')
const collectionInput = ref('')
const appliedCollection = ref('')
const viewMode = ref<'records' | 'changes'>('records')

const PAGE_SIZE = 50
const records = ref<AdminSyncRecord[]>([])
const changes = ref<AdminSyncChange[]>([])
const total = ref(0)
const offset = ref(0)
const loadingData = ref(false)
const dataError = ref<string | null>(null)
const inspecting = ref<{ title: string; payload: unknown } | null>(null)
let requestToken = 0

const userMap = computed(() => new Map(users.value.map((user) => [user.id, user])))
const appMap = computed(() => new Map(apps.value.map((app) => [app.id, app])))

const hasPrev = computed(() => offset.value > 0)
const hasNext = computed(() => offset.value + PAGE_SIZE < total.value)
const currentCount = computed(() =>
  viewMode.value === 'records' ? records.value.length : changes.value.length,
)
const pageSummary = computed(() => {
  if (total.value === 0) return '共 0 条'
  return `第 ${offset.value + 1}-${Math.min(offset.value + currentCount.value, total.value)} 条，共 ${total.value} 条`
})

const inspectText = computed(() => {
  const payload = inspecting.value?.payload
  if (payload === null || payload === undefined) return '（无数据）'
  try {
    return typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2)
  } catch {
    return String(payload)
  }
})

function userLabel(userId: string): string {
  const user = userMap.value.get(userId)
  if (!user) return userId
  return user.displayName ? `${user.username}（${user.displayName}）` : user.username
}

function appShortLabel(appId: string): string {
  return appMap.value.get(appId)?.name ?? appId
}

function previewPayload(payload: unknown, deleted = false): string {
  if (deleted) return '（记录已删除）'
  if (payload === null || payload === undefined) return '—'
  let text: string
  try {
    text = typeof payload === 'string' ? payload : JSON.stringify(payload)
  } catch {
    text = String(payload)
  }
  if (!text) return '—'
  return text.length > 140 ? `${text.slice(0, 140)}…` : text
}

async function loadMetaAndSummary() {
  loading.value = true
  error.value = null
  try {
    const [userList, appList, syncSummary] = await Promise.all([
      listUsers(),
      listApps(),
      getSyncSummary(),
    ])
    users.value = userList
    apps.value = appList
    summary.value = syncSummary.summary
    totals.value = syncSummary.totals
  } catch (err) {
    error.value = err instanceof Error ? err.message : '加载同步数据概览失败'
  } finally {
    loading.value = false
  }
}

async function loadData() {
  const token = ++requestToken
  loadingData.value = true
  dataError.value = null
  try {
    const params = {
      userId: filterUserId.value || undefined,
      appId: filterAppId.value || undefined,
      collection: appliedCollection.value || undefined,
      limit: PAGE_SIZE,
      offset: offset.value,
    }
    if (viewMode.value === 'records') {
      const res = await listSyncRecords(params)
      if (token !== requestToken) return
      records.value = res.records
      total.value = res.total
    } else {
      const res = await listSyncChanges(params)
      if (token !== requestToken) return
      changes.value = res.changes
      total.value = res.total
    }
  } catch (err) {
    if (token !== requestToken) return
    dataError.value = err instanceof Error ? err.message : '加载同步数据失败'
  } finally {
    if (token === requestToken) {
      loadingData.value = false
    }
  }
}

async function refreshAll() {
  await loadMetaAndSummary()
  await loadData()
}

function applyFilter() {
  appliedCollection.value = collectionInput.value.trim()
  offset.value = 0
  void loadData()
}

function resetFilter() {
  filterUserId.value = ''
  filterAppId.value = ''
  collectionInput.value = ''
  appliedCollection.value = ''
  offset.value = 0
  void loadData()
}

function viewSummaryRow(item: AdminSyncSummaryItem) {
  const unchanged =
    filterUserId.value === item.userId && filterAppId.value === item.appId
  filterUserId.value = item.userId
  filterAppId.value = item.appId
  collectionInput.value = ''
  appliedCollection.value = ''
  offset.value = 0
  if (unchanged) {
    void loadData()
  }
}

function prevPage() {
  if (!hasPrev.value) return
  offset.value = Math.max(0, offset.value - PAGE_SIZE)
  void loadData()
}

function nextPage() {
  if (!hasNext.value) return
  offset.value += PAGE_SIZE
  void loadData()
}

function inspectRecord(row: AdminSyncRecord) {
  inspecting.value = {
    title: `当前记录：${row.collection} / ${row.recordId}`,
    payload: row.payload,
  }
}

function inspectChange(row: AdminSyncChange) {
  inspecting.value = {
    title: `变更 #${row.seq}（${row.op}）：${row.collection} / ${row.recordId}`,
    payload: row.payload,
  }
}

watch([filterUserId, filterAppId], () => {
  offset.value = 0
  void loadData()
})

watch(viewMode, () => {
  offset.value = 0
  void loadData()
})

watch(
  () => props.initialUserId,
  (value) => {
    filterUserId.value = value ?? ''
  },
)

onMounted(() => {
  void refreshAll()
})
</script>

<template>
  <section class="panel-section">
    <div class="page-head">
      <div>
        <h1 class="page-title">用户同步数据</h1>
        <p class="page-subtitle">
          按用户与应用审核子应用上传的同步记录与变更历史，数据严格按 user_id + app_id 隔离，仅管理员可查看。
        </p>
      </div>
      <div class="head-actions">
        <button class="btn btn-sm" type="button" :disabled="loading" @click="refreshAll">
          {{ loading ? '刷新中...' : '刷新' }}
        </button>
      </div>
    </div>

    <p v-if="error" class="error-banner">{{ error }}</p>

    <div class="summary-cards">
      <div class="surface-card summary-card">
        <span class="stat-label">当前记录数</span>
        <strong class="stat-value">{{ totals.records }}</strong>
        <span class="stat-desc">含已删除记录 {{ totals.deletedRecords }} 条</span>
      </div>
      <div class="surface-card summary-card">
        <span class="stat-label">变更日志数</span>
        <strong class="stat-value">{{ totals.changes }}</strong>
        <span class="stat-desc">完整保留 upsert / delete 变更信封</span>
      </div>
      <div class="surface-card summary-card">
        <span class="stat-label">涉及组合</span>
        <strong class="stat-value">{{ summary.length }}</strong>
        <span class="stat-desc">用户 + 应用同步数据分组</span>
      </div>
    </div>

    <div class="surface-card table-card">
      <div class="table-toolbar">
        <h2 class="card-title">同步数据概览</h2>
        <span class="muted">点击任意行可查看该用户在该应用下的同步数据</span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>用户</th>
              <th>应用</th>
              <th>当前记录</th>
              <th>已删除</th>
              <th>变更日志</th>
              <th>最近更新</th>
              <th class="col-actions">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="!loading && summary.length === 0">
              <td colspan="7" class="empty-cell">暂无任何用户同步数据</td>
            </tr>
            <tr v-for="item in summary" :key="`${item.userId}::${item.appId}`">
              <td>
                <div class="user-cell">
                  <strong>{{ item.username }}</strong>
                  <span class="muted">{{ item.displayName || item.userId }}</span>
                </div>
              </td>
              <td>
                <div class="user-cell">
                  <strong>{{ item.appName }}</strong>
                  <span class="muted">
                    <code>{{ item.appId }}</code>
                    <template v-if="item.appVersion"> · v{{ item.appVersion }}</template>
                  </span>
                </div>
              </td>
              <td>{{ item.records }}</td>
              <td>{{ item.deletedRecords }}</td>
              <td>{{ item.changes }}</td>
              <td class="muted nowrap">{{ formatTime(item.lastUpdatedAt) }}</td>
              <td class="col-actions">
                <button class="btn btn-sm" type="button" @click="viewSummaryRow(item)">
                  查看数据
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="surface-card filter-card">
      <div class="filter-row">
        <label class="field">
          <span class="field-label">用户</span>
          <select v-model="filterUserId" class="select">
            <option value="">全部用户</option>
            <option v-for="user in users" :key="user.id" :value="user.id">
              {{ user.username }}{{ user.displayName ? `（${user.displayName}）` : '' }}
            </option>
          </select>
        </label>
        <label class="field">
          <span class="field-label">应用</span>
          <select v-model="filterAppId" class="select">
            <option value="">全部应用</option>
            <option v-for="app in apps" :key="app.id" :value="app.id">
              {{ app.name }}（{{ app.id }}）
            </option>
          </select>
        </label>
        <label class="field">
          <span class="field-label">集合（collection）</span>
          <input
            v-model="collectionInput"
            class="input"
            type="text"
            placeholder="精确匹配，如 notes"
            @keyup.enter="applyFilter"
          />
        </label>
        <div class="filter-actions">
          <button class="btn btn-sm btn-primary" type="button" @click="applyFilter">查询</button>
          <button class="btn btn-sm" type="button" @click="resetFilter">重置</button>
        </div>
      </div>
    </div>

    <div class="surface-card table-card">
      <div class="table-toolbar">
        <div class="mode-tabs" role="tablist" aria-label="同步数据视图">
          <button
            type="button"
            class="mode-tab"
            :class="{ active: viewMode === 'records' }"
            @click="viewMode = 'records'"
          >
            当前数据记录
          </button>
          <button
            type="button"
            class="mode-tab"
            :class="{ active: viewMode === 'changes' }"
            @click="viewMode = 'changes'"
          >
            变更历史
          </button>
        </div>
        <span class="muted">{{ loadingData ? '加载中...' : pageSummary }}</span>
      </div>

      <p v-if="dataError" class="error-banner inline-error">{{ dataError }}</p>

      <div v-if="viewMode === 'records'" class="table-wrap">
        <table class="data-table sync-table">
          <thead>
            <tr>
              <th>用户</th>
              <th>应用</th>
              <th>集合</th>
              <th>记录 ID</th>
              <th>Rev</th>
              <th>状态</th>
              <th>数据内容</th>
              <th>更新时间</th>
              <th class="col-actions">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="!loadingData && records.length === 0">
              <td colspan="9" class="empty-cell">暂无匹配的同步记录</td>
            </tr>
            <tr v-for="row in records" :key="`${row.userId}-${row.appId}-${row.collection}-${row.recordId}`">
              <td class="nowrap">{{ userLabel(row.userId) }}</td>
              <td class="nowrap">{{ appShortLabel(row.appId) }}</td>
              <td><code>{{ row.collection }}</code></td>
              <td><code>{{ row.recordId }}</code></td>
              <td>{{ row.rev }}</td>
              <td>
                <span class="badge" :class="row.deleted ? 'badge-private' : 'badge-public'">
                  {{ row.deleted ? '已删除' : '正常' }}
                </span>
              </td>
              <td class="payload-cell">
                <code class="payload-preview">{{ previewPayload(row.payload, row.deleted) }}</code>
              </td>
              <td class="muted nowrap">{{ formatTime(row.updatedAt) }}</td>
              <td class="col-actions">
                <button class="btn btn-sm" type="button" @click="inspectRecord(row)">
                  查看 JSON
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-else class="table-wrap">
        <table class="data-table sync-table">
          <thead>
            <tr>
              <th>Seq</th>
              <th>用户</th>
              <th>应用</th>
              <th>集合</th>
              <th>记录 ID</th>
              <th>操作</th>
              <th>Rev</th>
              <th>数据内容</th>
              <th>更新时间</th>
              <th class="col-actions">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="!loadingData && changes.length === 0">
              <td colspan="10" class="empty-cell">暂无匹配的同步变更日志</td>
            </tr>
            <tr v-for="row in changes" :key="row.seq">
              <td class="muted">{{ row.seq }}</td>
              <td class="nowrap">{{ userLabel(row.userId) }}</td>
              <td class="nowrap">{{ appShortLabel(row.appId) }}</td>
              <td><code>{{ row.collection }}</code></td>
              <td><code>{{ row.recordId }}</code></td>
              <td>
                <span class="badge" :class="row.op === 'delete' ? 'badge-private' : 'badge-public'">
                  {{ row.op }}
                </span>
              </td>
              <td>{{ row.rev }}</td>
              <td class="payload-cell">
                <code class="payload-preview">{{ previewPayload(row.payload, row.op === 'delete') }}</code>
              </td>
              <td class="muted nowrap">{{ formatTime(row.updatedAt) }}</td>
              <td class="col-actions">
                <button class="btn btn-sm" type="button" @click="inspectChange(row)">
                  查看 JSON
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="pagination">
        <span class="muted">{{ pageSummary }}</span>
        <div class="page-actions">
          <button class="btn btn-sm" type="button" :disabled="!hasPrev || loadingData" @click="prevPage">
            上一页
          </button>
          <button class="btn btn-sm" type="button" :disabled="!hasNext || loadingData" @click="nextPage">
            下一页
          </button>
        </div>
      </div>
    </div>

    <Teleport to="body">
      <div v-if="inspecting" class="modal-overlay" @click.self="inspecting = null">
        <div class="modal-card modal-wide">
          <div class="modal-head">
            <div>
              <h2 class="modal-title">同步数据内容</h2>
              <p class="modal-sub">{{ inspecting.title }}</p>
            </div>
            <button class="btn btn-sm btn-ghost" type="button" @click="inspecting = null">✕</button>
          </div>
          <div class="modal-body">
            <pre class="json-view">{{ inspectText }}</pre>
            <div class="modal-foot">
              <button class="btn btn-primary" type="button" @click="inspecting = null">关闭</button>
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

.summary-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
}

.summary-card {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.stat-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.stat-value {
  font-size: 26px;
  font-weight: 750;
  letter-spacing: -0.03em;
}

.stat-desc {
  font-size: 12px;
  color: var(--text-muted);
}

.table-card {
  overflow: hidden;
}

.table-toolbar {
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.card-title {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
}

.table-wrap {
  overflow-x: auto;
}

.data-table {
  width: 100%;
  border-collapse: collapse;
  min-width: 760px;
}

.sync-table {
  min-width: 1100px;
}

.data-table th,
.data-table td {
  padding: 10px 12px;
  text-align: left;
  border-bottom: 1px solid var(--border);
  font-size: 12.5px;
  vertical-align: middle;
}

.data-table th {
  font-size: 12px;
  font-weight: 650;
  color: var(--text-muted);
  background: var(--bg-subtle);
  white-space: nowrap;
}

.data-table tbody tr:last-child td {
  border-bottom: none;
}

.data-table tbody tr:hover {
  background: color-mix(in srgb, var(--bg-subtle) 55%, transparent);
}

.user-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.user-cell .muted {
  font-size: 11.5px;
}

.nowrap {
  white-space: nowrap;
}

.col-actions {
  text-align: right;
  white-space: nowrap;
}

.empty-cell {
  text-align: center;
  padding: 28px 14px !important;
  color: var(--text-muted);
}

.filter-card {
  padding: 14px;
}

.filter-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
  align-items: end;
}

.filter-actions {
  display: flex;
  gap: 8px;
  align-items: center;
  padding-bottom: 1px;
}

.mode-tabs {
  display: inline-flex;
  align-items: center;
  padding: 3px;
  border-radius: 9px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
}

.mode-tab {
  border: none;
  background: transparent;
  border-radius: 6px;
  height: 28px;
  padding: 0 11px;
  font-size: 12.5px;
  font-weight: 550;
  color: var(--text-secondary);
  white-space: nowrap;
}

.mode-tab.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-sm);
}

.inline-error {
  margin: 12px 14px 0;
}

.payload-cell {
  max-width: 280px;
}

.payload-preview {
  display: block;
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  color: var(--text-secondary);
}

.pagination {
  padding: 11px 14px;
  border-top: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12px;
}

.page-actions {
  display: flex;
  gap: 8px;
}

.json-view {
  margin: 0;
  padding: 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: min(60vh, 520px);
  overflow: auto;
}
</style>
