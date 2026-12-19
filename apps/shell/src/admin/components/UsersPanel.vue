<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  createDeployToken,
  createUser,
  deleteDeployToken,
  deleteUser,
  formatTime,
  listApps,
  listDeployTokens,
  listUsers,
  replaceUserGrants,
  updateUser,
} from '../api.js'
import {
  userRoleBadgeClass,
  userRoleLabel,
  type AdminApp,
  type AdminDeployToken,
  type AdminUser,
  type UserRole,
  type UserStatus,
} from '../types.js'

const emit = defineEmits<{
  (e: 'notify', message: string, variant?: 'info' | 'success' | 'warning' | 'error'): void
  (e: 'changed'): void
  (e: 'view-sync', userId: string): void
}>()

const users = ref<AdminUser[]>([])
const apps = ref<AdminApp[]>([])
const loading = ref(false)
const error = ref<string | null>(null)
const search = ref('')
const deletingId = ref<string | null>(null)

const filteredUsers = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return users.value
  return users.value.filter(
    (u) =>
      u.username.toLowerCase().includes(q) ||
      (u.displayName ?? '').toLowerCase().includes(q),
  )
})

const showCreate = ref(false)
const creating = ref(false)
const createError = ref<string | null>(null)
const createForm = ref({
  username: '',
  displayName: '',
  password: '',
  role: 'user' as UserRole,
})

const editingUser = ref<AdminUser | null>(null)
const savingEdit = ref(false)
const editError = ref<string | null>(null)
const editForm = ref({
  displayName: '',
  role: 'user' as UserRole,
  status: 'active' as UserStatus,
  password: '',
})

const grantsUser = ref<AdminUser | null>(null)
const grantsSelection = ref<string[]>([])
const savingGrants = ref(false)
const grantsError = ref<string | null>(null)

const tokensUser = ref<AdminUser | null>(null)
const deployTokens = ref<AdminDeployToken[]>([])
const tokensLoading = ref(false)
const tokensError = ref<string | null>(null)
const newTokenName = ref('')
const creatingToken = ref(false)
const createdSecret = ref<string | null>(null)
const deletingTokenId = ref<string | null>(null)

async function load() {
  loading.value = true
  error.value = null
  try {
    const [userList, appList] = await Promise.all([listUsers(), listApps()])
    users.value = userList
    apps.value = appList
  } catch (err) {
    error.value = err instanceof Error ? err.message : '加载用户列表失败'
  } finally {
    loading.value = false
  }
}

function openCreate() {
  createForm.value = { username: '', displayName: '', password: '', role: 'user' }
  createError.value = null
  showCreate.value = true
}

async function handleCreate() {
  if (creating.value) return
  createError.value = null
  if (!createForm.value.username.trim() || !createForm.value.password) {
    createError.value = '请填写用户名和密码'
    return
  }
  creating.value = true
  try {
    await createUser({
      username: createForm.value.username.trim(),
      password: createForm.value.password,
      displayName: createForm.value.displayName.trim() || undefined,
      role: createForm.value.role,
    })
    showCreate.value = false
    emit('notify', '已创建用户', 'success')
    emit('changed')
    await load()
  } catch (err) {
    createError.value = err instanceof Error ? err.message : '创建用户失败'
  } finally {
    creating.value = false
  }
}

function openEdit(user: AdminUser) {
  editingUser.value = user
  editForm.value = {
    displayName: user.displayName ?? '',
    role: user.role,
    status: user.status,
    password: '',
  }
  editError.value = null
}

async function handleSaveEdit() {
  const target = editingUser.value
  if (!target || savingEdit.value) return
  editError.value = null
  savingEdit.value = true
  try {
    const patch: {
      displayName?: string | null
      role?: UserRole
      status?: UserStatus
      password?: string
    } = {
      displayName: editForm.value.displayName.trim() || null,
      role: editForm.value.role,
      status: editForm.value.status,
    }
    if (editForm.value.password) {
      patch.password = editForm.value.password
    }
    await updateUser(target.id, patch)
    editingUser.value = null
    emit('notify', `已更新用户「${target.username}」`, 'success')
    emit('changed')
    await load()
  } catch (err) {
    editError.value = err instanceof Error ? err.message : '保存失败'
  } finally {
    savingEdit.value = false
  }
}

function openGrants(user: AdminUser) {
  grantsUser.value = user
  grantsSelection.value = [...user.grantedAppIds]
  grantsError.value = null
}

function toggleGrantApp(appId: string) {
  if (grantsSelection.value.includes(appId)) {
    grantsSelection.value = grantsSelection.value.filter((id) => id !== appId)
  } else {
    grantsSelection.value = [...grantsSelection.value, appId]
  }
}

async function handleSaveGrants() {
  const target = grantsUser.value
  if (!target || savingGrants.value) return
  grantsError.value = null
  savingGrants.value = true
  try {
    await replaceUserGrants(target.id, grantsSelection.value)
    grantsUser.value = null
    emit('notify', `已更新「${target.username}」的应用授权`, 'success')
    emit('changed')
    await load()
  } catch (err) {
    grantsError.value = err instanceof Error ? err.message : '保存授权失败'
  } finally {
    savingGrants.value = false
  }
}

async function loadTokens(userId: string) {
  tokensLoading.value = true
  tokensError.value = null
  try {
    deployTokens.value = await listDeployTokens(userId)
  } catch (err) {
    tokensError.value = err instanceof Error ? err.message : '加载 Deploy Token 失败'
  } finally {
    tokensLoading.value = false
  }
}

function openTokens(user: AdminUser) {
  tokensUser.value = user
  deployTokens.value = []
  newTokenName.value = ''
  createdSecret.value = null
  tokensError.value = null
  void loadTokens(user.id)
}

function closeTokens() {
  if (creatingToken.value || deletingTokenId.value) return
  tokensUser.value = null
  createdSecret.value = null
}

async function handleCreateToken() {
  const target = tokensUser.value
  if (!target || creatingToken.value) return
  tokensError.value = null
  creatingToken.value = true
  try {
    const { token, secret } = await createDeployToken(target.id, newTokenName.value.trim())
    deployTokens.value = [token, ...deployTokens.value]
    createdSecret.value = secret
    newTokenName.value = ''
    emit('notify', `已为「${target.username}」创建 Deploy Token`, 'success')
  } catch (err) {
    tokensError.value = err instanceof Error ? err.message : '创建 Deploy Token 失败'
  } finally {
    creatingToken.value = false
  }
}

async function handleDeleteToken(token: AdminDeployToken) {
  const target = tokensUser.value
  if (!target || deletingTokenId.value) return
  const confirmed =
    typeof window !== 'undefined'
      ? window.confirm(`确定删除 Deploy Token「${token.name}」吗？删除后使用该 Token 的 CI 将立即失效。`)
      : true
  if (!confirmed) return
  deletingTokenId.value = token.id
  tokensError.value = null
  try {
    await deleteDeployToken(target.id, token.id)
    deployTokens.value = deployTokens.value.filter((item) => item.id !== token.id)
    emit('notify', `已删除 Deploy Token「${token.name}」`, 'success')
  } catch (err) {
    tokensError.value = err instanceof Error ? err.message : '删除 Deploy Token 失败'
  } finally {
    deletingTokenId.value = null
  }
}

async function copyCreatedSecret() {
  if (!createdSecret.value) return
  try {
    await navigator.clipboard.writeText(createdSecret.value)
    emit('notify', '已复制 Deploy Token', 'success')
  } catch {
    emit('notify', '复制失败，请手动选择并复制 Token', 'error')
  }
}

async function handleDelete(user: AdminUser) {
  if (deletingId.value) return
  const confirmed =
    typeof window !== 'undefined'
      ? window.confirm(
          `确定删除用户「${user.username}」吗？该用户的同步数据与会话也会一并清除，操作不可恢复。`,
        )
      : true
  if (!confirmed) return
  deletingId.value = user.id
  try {
    await deleteUser(user.id)
    emit('notify', `已删除用户「${user.username}」`, 'success')
    emit('changed')
    await load()
  } catch (err) {
    emit('notify', err instanceof Error ? err.message : '删除用户失败', 'error')
  } finally {
    deletingId.value = null
  }
}

function visibilityLabel(visibility: AdminApp['visibility']): string {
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
        <h1 class="page-title">用户管理</h1>
        <p class="page-subtitle">
          创建与维护 Mortix 账号，配置用户角色、账号状态以及可访问的应用授权。安装员默认可查看并安装全部应用。
        </p>
      </div>
      <div class="head-actions">
        <button class="btn btn-sm" type="button" :disabled="loading" @click="load">
          {{ loading ? '刷新中...' : '刷新' }}
        </button>
        <button id="btn-create-user" class="btn btn-sm btn-primary" type="button" @click="openCreate">
          + 新建用户
        </button>
      </div>
    </div>

    <p v-if="error" class="error-banner">{{ error }}</p>

    <div class="surface-card table-card">
      <div class="table-toolbar">
        <input
          v-model="search"
          type="search"
          class="input search-input"
          placeholder="搜索用户名或显示名称..."
        />
        <span class="muted">共 {{ users.length }} 位用户</span>
      </div>

      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>用户</th>
              <th>角色</th>
              <th>状态</th>
              <th>应用授权</th>
              <th>最近登录</th>
              <th class="col-actions">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="!loading && filteredUsers.length === 0">
              <td colspan="6" class="empty-cell">暂无匹配用户</td>
            </tr>
            <tr v-for="user in filteredUsers" :key="user.id">
              <td>
                <div class="user-cell">
                  <strong>{{ user.username }}</strong>
                  <span class="muted">{{ user.displayName || '未设置显示名称' }}</span>
                </div>
              </td>
              <td>
                <span class="badge" :class="userRoleBadgeClass(user.role)">
                  {{ userRoleLabel(user.role) }}
                </span>
              </td>
              <td>
                <span class="badge" :class="user.status === 'active' ? 'badge-active' : 'badge-disabled'">
                  {{ user.status === 'active' ? '正常' : '已禁用' }}
                </span>
              </td>
              <td>
                <button
                  type="button"
                  class="btn btn-sm btn-ghost"
                  @click="openGrants(user)"
                >
                  {{ user.grantedAppIds.length }} 个应用
                </button>
              </td>
              <td class="muted nowrap">{{ formatTime(user.lastLoginAt) }}</td>
              <td class="col-actions">
                <div class="action-row">
                  <button class="btn btn-sm" type="button" @click="openEdit(user)">编辑</button>
                  <button class="btn btn-sm" type="button" @click="openGrants(user)">授权</button>
                  <button class="btn btn-sm" type="button" @click="openTokens(user)">
                    Deploy Token
                  </button>
                  <button class="btn btn-sm" type="button" @click="emit('view-sync', user.id)">
                    同步数据
                  </button>
                  <button
                    class="btn btn-sm btn-danger"
                    type="button"
                    :disabled="deletingId === user.id"
                    @click="handleDelete(user)"
                  >
                    {{ deletingId === user.id ? '删除中...' : '删除' }}
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <Teleport to="body">
      <div v-if="showCreate" class="modal-overlay" @click.self="!creating && (showCreate = false)">
        <div class="modal-card">
          <div class="modal-head">
            <div>
              <h2 class="modal-title">新建用户</h2>
              <p class="modal-sub">创建后用户可直接在 Mortix 中登录并开启数据同步。</p>
            </div>
            <button class="btn btn-sm btn-ghost" type="button" @click="showCreate = false">✕</button>
          </div>
          <form class="modal-body" @submit.prevent="handleCreate">
            <div class="row-2">
              <label class="field">
                <span class="field-label">用户名</span>
                <input
                  v-model="createForm.username"
                  class="input"
                  type="text"
                  placeholder="3~32 位字母/数字/下划线"
                  required
                />
              </label>
              <label class="field">
                <span class="field-label">显示名称</span>
                <input v-model="createForm.displayName" class="input" type="text" placeholder="可选" />
              </label>
            </div>
            <div class="row-2">
              <label class="field">
                <span class="field-label">初始密码</span>
                <input
                  v-model="createForm.password"
                  class="input"
                  type="password"
                  placeholder="至少 6 位"
                  required
                />
              </label>
              <label class="field">
                <span class="field-label">角色</span>
                <select v-model="createForm.role" class="select">
                  <option value="user">普通用户</option>
                  <option value="installer">安装员（可安装全部应用）</option>
                  <option value="admin">管理员</option>
                </select>
              </label>
            </div>
            <p v-if="createError" class="error-banner">{{ createError }}</p>
            <div class="modal-foot">
              <button class="btn" type="button" :disabled="creating" @click="showCreate = false">取消</button>
              <button class="btn btn-primary" type="submit" :disabled="creating">
                {{ creating ? '创建中...' : '创建用户' }}
              </button>
            </div>
          </form>
        </div>
      </div>

      <div v-if="editingUser" class="modal-overlay" @click.self="!savingEdit && (editingUser = null)">
        <div class="modal-card">
          <div class="modal-head">
            <div>
              <h2 class="modal-title">编辑用户：{{ editingUser.username }}</h2>
              <p class="modal-sub">可修改显示名称、角色、启用状态，或重置登录密码。</p>
            </div>
            <button class="btn btn-sm btn-ghost" type="button" @click="editingUser = null">✕</button>
          </div>
          <form class="modal-body" @submit.prevent="handleSaveEdit">
            <label class="field">
              <span class="field-label">显示名称</span>
              <input v-model="editForm.displayName" class="input" type="text" placeholder="可选" />
            </label>
            <div class="row-2">
              <label class="field">
                <span class="field-label">角色</span>
                <select v-model="editForm.role" class="select">
                  <option value="user">普通用户</option>
                  <option value="installer">安装员（可安装全部应用）</option>
                  <option value="admin">管理员</option>
                </select>
              </label>
              <label class="field">
                <span class="field-label">状态</span>
                <select v-model="editForm.status" class="select">
                  <option value="active">正常</option>
                  <option value="disabled">已禁用</option>
                </select>
              </label>
            </div>
            <label class="field">
              <span class="field-label">重置密码</span>
              <input
                v-model="editForm.password"
                class="input"
                type="password"
                placeholder="留空表示不修改"
                autocomplete="new-password"
              />
              <span class="field-hint">非本人账号重置密码后，其已有登录会话会被强制失效。</span>
            </label>
            <p v-if="editError" class="error-banner">{{ editError }}</p>
            <div class="modal-foot">
              <button class="btn" type="button" :disabled="savingEdit" @click="editingUser = null">取消</button>
              <button class="btn btn-primary" type="submit" :disabled="savingEdit">
                {{ savingEdit ? '保存中...' : '保存修改' }}
              </button>
            </div>
          </form>
        </div>
      </div>

      <div v-if="grantsUser" class="modal-overlay" @click.self="!savingGrants && (grantsUser = null)">
        <div class="modal-card modal-wide">
          <div class="modal-head">
            <div>
              <h2 class="modal-title">应用授权：{{ grantsUser.username }}</h2>
              <p class="modal-sub">
                勾选后：protected 应用可安装，private 应用可见并可安装。管理员和安装员无需单独授权即可访问全部应用。
              </p>
            </div>
            <button class="btn btn-sm btn-ghost" type="button" @click="grantsUser = null">✕</button>
          </div>
          <div class="modal-body">
            <p v-if="apps.length === 0" class="muted">管理中心暂未上架任何应用。</p>
            <div v-else class="grant-list">
              <label
                v-for="app in apps"
                :key="app.id"
                class="grant-item"
                :class="{ selected: grantsSelection.includes(app.id) }"
              >
                <input
                  type="checkbox"
                  :checked="grantsSelection.includes(app.id)"
                  @change="toggleGrantApp(app.id)"
                />
                <div class="grant-info">
                  <div class="grant-title-row">
                    <strong>{{ app.name }}</strong>
                    <span class="muted">{{ app.id }} · v{{ app.version }}</span>
                    <span class="badge" :class="`badge-${app.visibility}`">
                      {{ visibilityLabel(app.visibility) }}
                    </span>
                  </div>
                  <span class="muted grant-desc">{{ app.description || '暂无描述' }}</span>
                </div>
              </label>
            </div>
            <p v-if="grantsError" class="error-banner">{{ grantsError }}</p>
            <div class="modal-foot">
              <button class="btn" type="button" :disabled="savingGrants" @click="grantsUser = null">取消</button>
              <button class="btn btn-primary" type="button" :disabled="savingGrants" @click="handleSaveGrants">
                {{ savingGrants ? '保存中...' : '保存授权' }}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div v-if="tokensUser" class="modal-overlay" @click.self="closeTokens">
        <div class="modal-card modal-wide">
          <div class="modal-head">
            <div>
              <h2 class="modal-title">Deploy Token：{{ tokensUser.username }}</h2>
              <p class="modal-sub">
                Deploy Token 用于 GitHub Actions 等 CI 环境，通过
                <code>Authorization: Bearer &lt;token&gt;</code> 调用
                <code>POST /api/deploy/apps</code> 直接上传新应用或更新该用户创建的应用。Token
                仅在创建时完整显示一次，请妥善保存。
              </p>
            </div>
            <button class="btn btn-sm btn-ghost" type="button" :disabled="creatingToken" @click="closeTokens">
              ✕
            </button>
          </div>
          <div class="modal-body">
            <div v-if="createdSecret" class="token-secret-box">
              <div class="token-secret-head">
                <strong>新 Token 已创建</strong>
                <span class="muted">请立即复制，关闭后无法再次查看</span>
              </div>
              <div class="token-secret-row">
                <input class="input token-secret-input" type="text" readonly :value="createdSecret" />
                <button class="btn btn-sm btn-primary" type="button" @click="copyCreatedSecret">
                  复制
                </button>
              </div>
            </div>

            <form class="token-create-row" @submit.prevent="handleCreateToken">
              <input
                v-model="newTokenName"
                class="input"
                type="text"
                maxlength="64"
                placeholder="Token 名称，例如 github-actions"
                :disabled="creatingToken"
              />
              <button class="btn btn-primary" type="submit" :disabled="creatingToken">
                {{ creatingToken ? '创建中...' : '+ 创建 Deploy Token' }}
              </button>
            </form>

            <p v-if="tokensError" class="error-banner">{{ tokensError }}</p>
            <p v-if="tokensLoading" class="muted">正在加载 Deploy Token...</p>
            <p v-else-if="deployTokens.length === 0" class="muted">
              该用户还没有 Deploy Token。
            </p>
            <div v-else class="token-list">
              <div v-for="token in deployTokens" :key="token.id" class="token-item">
                <div class="token-info">
                  <strong>{{ token.name }}</strong>
                  <code class="token-prefix">{{ token.tokenPrefix }}…</code>
                  <span class="muted">
                    创建于 {{ formatTime(token.createdAt) }} · 最近使用
                    {{ formatTime(token.lastUsedAt) }}
                  </span>
                </div>
                <button
                  class="btn btn-sm btn-danger"
                  type="button"
                  :disabled="deletingTokenId === token.id"
                  @click="handleDeleteToken(token)"
                >
                  {{ deletingTokenId === token.id ? '删除中...' : '删除' }}
                </button>
              </div>
            </div>

            <p class="field-hint">
              CI 示例：<code>curl -X POST "$MORTIX_URL/api/deploy/apps" -H "Authorization: Bearer
              $MORTIX_DEPLOY_TOKEN" -F "package=@app.zip"</code>
            </p>
            <div class="modal-foot">
              <button class="btn" type="button" :disabled="creatingToken" @click="closeTokens">关闭</button>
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
  flex-wrap: wrap;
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

.search-input {
  max-width: 300px;
  flex: 1 1 220px;
}

.table-wrap {
  overflow-x: auto;
}

.data-table {
  width: 100%;
  border-collapse: collapse;
  min-width: 760px;
}

.data-table th,
.data-table td {
  padding: 11px 14px;
  text-align: left;
  border-bottom: 1px solid var(--border);
  font-size: 13px;
  vertical-align: middle;
}

.data-table th {
  font-size: 12px;
  font-weight: 650;
  color: var(--text-muted);
  background: var(--bg-subtle);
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
  font-size: 12px;
}

.nowrap {
  white-space: nowrap;
}

.col-actions {
  text-align: right;
  white-space: nowrap;
}

.action-row {
  display: inline-flex;
  gap: 6px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.empty-cell {
  text-align: center;
  padding: 28px 14px !important;
  color: var(--text-muted);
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
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.grant-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 13px;
}

.grant-desc {
  font-size: 12px;
  overflow-wrap: anywhere;
}

.token-secret-box {
  padding: 12px;
  border-radius: var(--radius-sm);
  border: 1px solid color-mix(in srgb, var(--success) 40%, var(--border));
  background: var(--success-soft, var(--bg-subtle));
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.token-secret-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 13px;
}

.token-secret-head .muted {
  font-size: 12px;
}

.token-secret-row {
  display: flex;
  gap: 8px;
}

.token-secret-input {
  flex: 1;
  min-width: 0;
  font-family: var(--font-mono);
  font-size: 12px;
}

.token-create-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.token-create-row .input {
  flex: 1 1 220px;
}

.token-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 280px;
  overflow: auto;
}

.token-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
}

.token-info {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 13px;
}

.token-info .muted {
  font-size: 12px;
}

.token-prefix {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--text-secondary);
}
</style>
