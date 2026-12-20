<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  createMortixApp,
  type MortixAccount,
  type MortixSyncChangeEnvelope,
  type MortixSyncConflictRecord,
  type ResolvedTheme,
} from '@mortix/sdk'

interface NoteItem {
  id: string
  title: string
  content: string
  pinned: boolean
  updatedAt: number
}

const NOTES_COLLECTION = 'notes'
const NOTES_STORAGE_KEY = 'notes'
const NOTES_SYNC_META_KEY = 'notes-sync-meta'

const mortix = createMortixApp({ appId: 'quick-notes' })
const appVersion = __APP_VERSION__

const theme = ref<ResolvedTheme>('light')
const hostMenuAvailable = ref(mortix.mode === 'embedded')
const notes = ref<NoteItem[]>([])
const activeId = ref<string | null>(null)
const mobileView = ref<'list' | 'editor'>('list')
const searchQuery = ref('')
const saveStatus = ref<'idle' | 'saving' | 'saved'>('idle')
const loaded = ref(false)
const showConflictModal = ref(false)
const resolvingConflictId = ref<string | null>(null)

const syncState = reactive({
  supported: true,
  loggedIn: false,
  user: null as MortixAccount | null,
  pendingCount: 0,
  conflicts: [] as MortixSyncConflictRecord[],
  syncing: false,
  checked: false,
  lastError: '',
})
const syncMeta = reactive({
  seeded: false,
  lastSyncAt: '',
})

let saveTimer: ReturnType<typeof setTimeout> | null = null
let syncTimer: ReturnType<typeof setTimeout> | null = null
let unsubscribeTheme: (() => void) | null = null
let writeChain: Promise<void> = Promise.resolve()
const dirtyNoteIds = new Set<string>()

const sortedNotes = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  const filtered = q
    ? notes.value.filter(
        (n) =>
          n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q),
      )
    : notes.value

  return [...filtered].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    return b.updatedAt - a.updatedAt
  })
})

const activeNote = computed(
  () => notes.value.find((n) => n.id === activeId.value) ?? null,
)

const charCount = computed(() => activeNote.value?.content.length ?? 0)

function applyTheme(next: ResolvedTheme) {
  theme.value = next
  document.documentElement.dataset.theme = next
}

function cloneNote(note: NoteItem): NoteItem {
  return {
    id: note.id,
    title: note.title,
    content: note.content,
    pinned: Boolean(note.pinned),
    updatedAt: Number.isFinite(note.updatedAt) ? note.updatedAt : Date.now(),
  }
}

function normalizeNote(
  candidate: unknown,
  fallback: { id: string; updatedAt?: number },
): NoteItem | null {
  if (!candidate || typeof candidate !== 'object') return null
  const raw = candidate as Record<string, unknown>
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : fallback.id
  if (!id) return null
  return {
    id,
    title: typeof raw.title === 'string' ? raw.title : '未命名笔记',
    content: typeof raw.content === 'string' ? raw.content : '',
    pinned: Boolean(raw.pinned),
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
        ? raw.updatedAt
        : (fallback.updatedAt ?? Date.now()),
  }
}

async function saveLocalNotes() {
  await mortix.storage.set(NOTES_STORAGE_KEY, notes.value.map(cloneNote))
}

async function persistSyncMeta() {
  try {
    await mortix.storage.set(NOTES_SYNC_META_KEY, {
      seeded: syncMeta.seeded,
      lastSyncAt: syncMeta.lastSyncAt,
    })
  } catch {
    // 同步元数据仅用于本地优化，写入失败不影响业务
  }
}

function scheduleNativeSync(delay = 700) {
  if (syncTimer) clearTimeout(syncTimer)
  syncTimer = setTimeout(() => {
    syncTimer = null
    void syncInBackground()
  }, delay)
}

function enqueueNativeWrite(task: () => Promise<void>) {
  writeChain = writeChain
    .then(task)
    .then(() => refreshSyncState())
    .catch((error) => {
      console.warn('[sync] 写入同步队列失败：', error)
    })
  scheduleNativeSync()
}

async function resolveLocalConflictsFor(recordIds: Set<string>) {
  if (recordIds.size === 0) return
  const conflicts = await mortix.sync.getConflicts()
  for (const conflict of conflicts) {
    if (recordIds.has(conflict.recordId)) {
      await mortix.sync.resolveConflict(conflict.id, 'keep-local')
    }
  }
}

function queueNoteUpsert(note: NoteItem) {
  const snapshot = cloneNote(note)
  enqueueNativeWrite(async () => {
    await resolveLocalConflictsFor(new Set([snapshot.id]))
    await mortix.sync.upsert(NOTES_COLLECTION, snapshot.id, snapshot)
  })
}

function queueNoteDeletes(recordIds: string[]) {
  if (recordIds.length === 0) return
  const ids = [...recordIds]
  enqueueNativeWrite(async () => {
    await resolveLocalConflictsFor(new Set(ids))
    for (const id of ids) {
      await mortix.sync.delete(NOTES_COLLECTION, id)
    }
  })
}

async function persistNotes() {
  if (!loaded.value) return
  saveStatus.value = 'saving'
  await saveLocalNotes()
  saveStatus.value = 'saved'

  if (dirtyNoteIds.size > 0) {
    const ids = Array.from(dirtyNoteIds)
    dirtyNoteIds.clear()
    for (const id of ids) {
      const note = notes.value.find((item) => item.id === id)
      if (note) queueNoteUpsert(note)
    }
  }
}

function scheduleSave(noteId?: string) {
  if (!loaded.value) return
  if (noteId) dirtyNoteIds.add(noteId)
  saveStatus.value = 'saving'
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    void persistNotes()
  }, 220)
}

function selectNote(id: string) {
  activeId.value = id
  mobileView.value = 'editor'
}

function createNote() {
  const newNote: NoteItem = {
    id: `note_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: '未命名笔记',
    content: '',
    pinned: false,
    updatedAt: Date.now(),
  }
  notes.value.unshift(newNote)
  activeId.value = newNote.id
  mobileView.value = 'editor'
  dirtyNoteIds.add(newNote.id)
  void persistNotes()
}

function updateActiveTitle(val: string) {
  if (!activeNote.value) return
  activeNote.value.title = val
  activeNote.value.updatedAt = Date.now()
  scheduleSave(activeNote.value.id)
}

function updateActiveContent(val: string) {
  if (!activeNote.value) return
  activeNote.value.content = val
  activeNote.value.updatedAt = Date.now()
  scheduleSave(activeNote.value.id)
}

function togglePin(note: NoteItem) {
  note.pinned = !note.pinned
  note.updatedAt = Date.now()
  dirtyNoteIds.add(note.id)
  void persistNotes()
  void mortix.notify(note.pinned ? '已置顶笔记' : '已取消置顶', 'info')
}

function deleteNote(noteId: string) {
  const idx = notes.value.findIndex((n) => n.id === noteId)
  if (idx === -1) return
  const removed = notes.value[idx]
  notes.value.splice(idx, 1)
  dirtyNoteIds.delete(noteId)
  if (activeId.value === noteId) {
    activeId.value = sortedNotes.value[0]?.id ?? null
  }
  mobileView.value = 'list'
  queueNoteDeletes([noteId])
  void persistNotes()
  void mortix.notify(`已删除「${removed?.title || '笔记'}」`, 'info')
}

async function refreshSyncState() {
  try {
    const [status, pendingCount, conflicts] = await Promise.all([
      mortix.sync.status(),
      mortix.sync.getPendingCount(),
      mortix.sync.getConflicts(),
    ])
    syncState.loggedIn = Boolean(status.loggedIn)
    syncState.user = status.user
    syncState.pendingCount = pendingCount
    syncState.conflicts = conflicts
    syncState.supported = true
  } catch (error) {
    console.warn('[sync] 获取同步状态失败：', error)
  } finally {
    syncState.checked = true
  }
}

function applyRemoteNoteChanges(
  changes: MortixSyncChangeEnvelope[],
  blockedIds: Set<string>,
): { applied: number; toUpload: NoteItem[]; mutated: boolean } {
  const noteMap = new Map(notes.value.map((note) => [note.id, note]))
  const remoteState = new Map<string, NoteItem | null>()

  for (const change of changes) {
    if (change.collection !== NOTES_COLLECTION) continue
    if (change.op === 'delete') {
      remoteState.set(change.recordId, null)
      continue
    }
    const payload =
      change.payload && typeof change.payload === 'object'
        ? { ...(change.payload as Record<string, unknown>), id: change.recordId }
        : { id: change.recordId }
    const remote = normalizeNote(payload, {
      id: change.recordId,
      updatedAt: change.updatedAt,
    })
    if (remote) remoteState.set(change.recordId, remote)
  }

  let applied = 0
  let mutated = false
  const toUpload: NoteItem[] = []

  for (const [recordId, remote] of remoteState) {
    if (blockedIds.has(recordId)) continue
    const local = noteMap.get(recordId)
    if (remote === null) {
      if (local) {
        noteMap.delete(recordId)
        mutated = true
        applied += 1
      }
      continue
    }
    if (!local) {
      noteMap.set(recordId, remote)
      mutated = true
      applied += 1
      continue
    }
    if (local.updatedAt > remote.updatedAt) {
      toUpload.push(cloneNote(local))
      continue
    }
    if (
      local.title !== remote.title ||
      local.content !== remote.content ||
      local.pinned !== remote.pinned ||
      local.updatedAt !== remote.updatedAt
    ) {
      noteMap.set(recordId, remote)
      mutated = true
      applied += 1
    }
  }

  if (!syncMeta.seeded) {
    for (const [recordId, local] of noteMap) {
      if (!remoteState.has(recordId) && !blockedIds.has(recordId)) {
        toUpload.push(cloneNote(local))
      }
    }
  }

  if (mutated) {
    notes.value = Array.from(noteMap.values())
  }

  return { applied, toUpload, mutated }
}

function syncConflictLocalNote(conflict: MortixSyncConflictRecord): NoteItem | null {
  if (conflict.local.op === 'delete') return null
  return normalizeNote(conflict.local.payload, { id: conflict.recordId })
}

function syncConflictServerNote(conflict: MortixSyncConflictRecord): NoteItem | null {
  if (conflict.server.deleted) return null
  return normalizeNote(conflict.server.payload, {
    id: conflict.recordId,
    updatedAt: conflict.server.updatedAt,
  })
}

function syncConflictTitle(conflict: MortixSyncConflictRecord): string {
  return (
    syncConflictLocalNote(conflict)?.title ||
    syncConflictServerNote(conflict)?.title ||
    '未命名笔记'
  )
}

async function syncNative(silent: boolean): Promise<boolean> {
  if (syncState.syncing) {
    if (!silent) await mortix.notify('正在同步中，请稍候...', 'info')
    return false
  }

  syncState.syncing = true
  syncState.lastError = ''

  try {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    if (loaded.value) await persistNotes()
    if (syncTimer) {
      clearTimeout(syncTimer)
      syncTimer = null
    }
    await writeChain

    const status = await mortix.sync.status()
    syncState.loggedIn = Boolean(status.loggedIn)
    syncState.user = status.user
    syncState.checked = true
    if (!status.loggedIn) {
      if (!silent) await mortix.notify('请先在 Mortix 右上角登录账号后再同步', 'warning')
      return false
    }

    const flush = await mortix.sync.flush()
    if (!flush.loggedIn) {
      syncState.loggedIn = false
      syncState.user = null
      if (!silent) await mortix.notify('登录状态已失效，请重新登录', 'warning')
      return false
    }
    if (!flush.ok) {
      const message = flush.error || '推送同步数据失败'
      syncState.lastError = message
      if (!silent) await mortix.notify(message, 'error')
      return false
    }

    let pushed = flush.acceptedEventIds?.length ?? 0
    syncState.pendingCount = flush.remaining
    let conflicts = await mortix.sync.getConflicts()
    const blockedIds = new Set(conflicts.map((item) => item.recordId))

    const collectedChanges: MortixSyncChangeEnvelope[] = []
    let hasMore = true
    let pages = 0
    while (hasMore && pages < 100) {
      const pullResult = await mortix.sync.pull({
        collection: NOTES_COLLECTION,
        limit: 200,
      })
      if (!pullResult.loggedIn) {
        syncState.loggedIn = false
        syncState.user = null
        if (!silent) await mortix.notify('登录状态已失效，请重新登录', 'warning')
        return false
      }
      collectedChanges.push(...pullResult.changes)
      hasMore = pullResult.hasMore
      pages += 1
    }

    const applied = applyRemoteNoteChanges(collectedChanges, blockedIds)
    if (applied.mutated) {
      await saveLocalNotes()
      saveStatus.value = 'saved'
      if (!activeId.value || !notes.value.some((note) => note.id === activeId.value)) {
        activeId.value = sortedNotes.value[0]?.id ?? null
      }
    }

    let uploadError = ''
    if (applied.toUpload.length > 0) {
      for (const note of applied.toUpload) {
        await mortix.sync.upsert(NOTES_COLLECTION, note.id, note)
      }
      const uploadResult = await mortix.sync.flush()
      if (!uploadResult.loggedIn) {
        syncState.loggedIn = false
        syncState.user = null
        if (!silent) await mortix.notify('登录状态已失效，请重新登录', 'warning')
        return false
      }
      pushed += uploadResult.acceptedEventIds?.length ?? 0
      syncState.pendingCount = uploadResult.remaining
      if (!uploadResult.ok) {
        const message = uploadResult.error || '上传本地变更失败'
        if (silent) {
          uploadError = message
        } else {
          syncState.lastError = message
          await mortix.notify(message, 'error')
          return false
        }
      }
      conflicts = await mortix.sync.getConflicts()
    }

    if (!syncMeta.seeded) {
      syncMeta.seeded = true
    }
    syncMeta.lastSyncAt = new Date().toISOString()
    await persistSyncMeta()

    syncState.conflicts = conflicts
    syncState.pendingCount = await mortix.sync
      .getPendingCount()
      .catch(() => syncState.pendingCount)
    syncState.lastError = uploadError

    if (!silent) {
      if (uploadError) {
        await mortix.notify(uploadError, 'warning')
      } else if (conflicts.length > 0) {
        await mortix.notify(`同步完成，但有 ${conflicts.length} 条笔记冲突待处理`, 'warning')
      } else if (pushed > 0 && applied.applied > 0) {
        await mortix.notify(`同步完成：上传 ${pushed} 条，拉取 ${applied.applied} 条`, 'success')
      } else if (pushed > 0) {
        await mortix.notify(`已上传 ${pushed} 条本地变更`, 'success')
      } else if (applied.applied > 0) {
        await mortix.notify(`已拉取 ${applied.applied} 条云端笔记`, 'success')
      } else {
        await mortix.notify('已是最新，无需同步', 'info')
      }
    }
    return true
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    syncState.lastError = message
    if (!silent) await mortix.notify(`同步失败：${message}`, 'error')
    return false
  } finally {
    syncState.syncing = false
    syncState.checked = true
  }
}

async function syncInBackground() {
  if (syncState.syncing) {
    scheduleNativeSync(1200)
    return
  }
  try {
    await syncNative(true)
  } catch (error) {
    console.warn('[sync] 后台同步失败：', error)
  }
}

async function syncNow() {
  return syncNative(false)
}

async function handleSyncClick() {
  if (syncState.syncing) return
  await syncNow()
}

async function resolveSyncConflict(
  conflict: MortixSyncConflictRecord,
  resolution: 'keep-local' | 'keep-server',
) {
  if (resolvingConflictId.value) return
  resolvingConflictId.value = conflict.id
  try {
    await writeChain
    if (resolution === 'keep-server') {
      const noteMap = new Map(notes.value.map((note) => [note.id, note]))
      if (conflict.server.deleted) {
        noteMap.delete(conflict.recordId)
      } else {
        const serverNote = syncConflictServerNote(conflict)
        if (serverNote) noteMap.set(conflict.recordId, serverNote)
      }
      notes.value = Array.from(noteMap.values())
      await saveLocalNotes()
      saveStatus.value = 'saved'
      if (!activeId.value || !notes.value.some((note) => note.id === activeId.value)) {
        activeId.value = sortedNotes.value[0]?.id ?? null
      }
      await mortix.sync.resolveConflict(conflict.id, 'keep-server')
    } else {
      await mortix.sync.resolveConflict(conflict.id, 'keep-local')
      const flush = await mortix.sync.flush()
      if (!flush.loggedIn) {
        await mortix.notify('登录状态已失效，请重新登录', 'warning')
        return
      }
      if (!flush.ok) {
        await mortix.notify(flush.error || '上传本地版本失败', 'error')
        return
      }
    }
    await refreshSyncState()
    if (syncState.conflicts.length === 0) {
      showConflictModal.value = false
    }
    await mortix.notify(
      resolution === 'keep-server' ? '已使用云端版本' : '已保留本地版本',
      'success',
    )
  } catch (error) {
    await mortix.notify(
      `处理冲突失败：${error instanceof Error ? error.message : String(error)}`,
      'error',
    )
  } finally {
    resolvingConflictId.value = null
  }
}

const syncBadgeCount = computed(() =>
  syncState.conflicts.length > 0 ? syncState.conflicts.length : syncState.pendingCount,
)

const syncButtonClass = computed(() => ({
  'is-syncing': syncState.syncing,
  'has-error': Boolean(syncState.lastError) && !syncState.syncing,
  'has-conflicts': syncState.conflicts.length > 0 && !syncState.syncing,
}))

const syncTitle = computed(() => {
  if (syncState.syncing) return '正在同步数据...'
  const parts = ['立即同步']
  if (syncState.conflicts.length > 0) {
    parts.push(`${syncState.conflicts.length} 条冲突待处理`)
  }
  if (syncState.pendingCount > 0) {
    parts.push(`待同步 ${syncState.pendingCount} 条`)
  }
  if (syncState.lastError) {
    parts.push(`上次同步失败：${syncState.lastError}`)
  } else if (syncMeta.lastSyncAt) {
    parts.push(`上次同步：${formatTime(new Date(syncMeta.lastSyncAt).getTime())}`)
  } else if (!syncState.loggedIn) {
    parts.push('未登录，登录后可同步')
  }
  return parts.join(' · ')
})

function exportMarkdown() {
  if (!activeNote.value) return
  const md = `# ${activeNote.value.title || '未命名笔记'}\n\n${activeNote.value.content}\n`
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  const safeName = (activeNote.value.title || 'note').replace(/[\\/:*?"<>|]/g, '_')
  a.href = url
  a.download = `${safeName}.md`
  a.click()
  URL.revokeObjectURL(url)
  void mortix.notify(`已导出 ${safeName}.md`, 'success')
}

function formatPreview(content: string): string {
  return content.replace(/\s+/g, ' ').trim().slice(0, 60) || '空白内容'
}

function formatTime(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`
}

async function initHostMenu() {
  const registration = await mortix.hostMenu.register()
  hostMenuAvailable.value = registration.supported
}

const HOST_MENU_LONG_PRESS_MS = 450
let hostMenuPressTimer: ReturnType<typeof setTimeout> | null = null
let hostMenuPressStart: { x: number; y: number } | null = null
let hostMenuLongPressFired = false

function clearHostMenuPress() {
  if (hostMenuPressTimer !== null) {
    clearTimeout(hostMenuPressTimer)
    hostMenuPressTimer = null
  }
  hostMenuPressStart = null
}

function hostMenuAnchor(target: EventTarget | null) {
  return target instanceof HTMLElement ? target.getBoundingClientRect() : undefined
}

function handleHostMenuPointerDown(ev: PointerEvent) {
  if (ev.pointerType === 'mouse' && ev.button !== 0) return
  clearHostMenuPress()
  hostMenuLongPressFired = false
  const target = ev.currentTarget
  hostMenuPressStart = { x: ev.clientX, y: ev.clientY }
  hostMenuPressTimer = setTimeout(() => {
    hostMenuPressTimer = null
    hostMenuPressStart = null
    hostMenuLongPressFired = true
    mortix.hostMenu.openAppSwitcher(hostMenuAnchor(target))
  }, HOST_MENU_LONG_PRESS_MS)
}

function handleHostMenuPointerMove(ev: PointerEvent) {
  if (!hostMenuPressStart) return
  const dx = ev.clientX - hostMenuPressStart.x
  const dy = ev.clientY - hostMenuPressStart.y
  if (dx * dx + dy * dy > 100) {
    clearHostMenuPress()
  }
}

function handleHostMenuPressEnd() {
  clearHostMenuPress()
}

function handleHostMenuClick(ev: MouseEvent) {
  if (hostMenuLongPressFired) {
    hostMenuLongPressFired = false
    return
  }
  mortix.hostMenu.open(hostMenuAnchor(ev.currentTarget))
}

function handleOnline() {
  void syncInBackground()
}

function handleVisibilityChange() {
  if (document.visibilityState === 'visible') {
    void syncInBackground()
  }
}

onMounted(async () => {
  void initHostMenu()
  applyTheme(await mortix.theme.get())
  unsubscribeTheme = mortix.theme.onChange(applyTheme)

  try {
    const storedSyncMeta = await mortix.storage.get<{
      seeded?: unknown
      lastSyncAt?: unknown
    }>(NOTES_SYNC_META_KEY)
    if (storedSyncMeta && typeof storedSyncMeta === 'object') {
      syncMeta.seeded = storedSyncMeta.seeded === true
      syncMeta.lastSyncAt =
        typeof storedSyncMeta.lastSyncAt === 'string' ? storedSyncMeta.lastSyncAt : ''
    }
  } catch {
    // ignore corrupted sync metadata
  }

  const stored = await mortix.storage.get<unknown>(NOTES_STORAGE_KEY)
  if (Array.isArray(stored)) {
    notes.value = stored
      .map((item) => normalizeNote(item, { id: '' }))
      .filter((note): note is NoteItem => note !== null)
  } else {
    notes.value = [
      {
        id: 'welcome-note',
        title: '欢迎使用轻笔记',
        content:
          '欢迎使用轻笔记。\n\n所有笔记都会实时保存在本地，支持搜索、置顶与 Markdown 导出，随时打开即可继续记录。',
        pinned: true,
        updatedAt: Date.now(),
      },
    ]
    await saveLocalNotes()
  }

  loaded.value = true
  saveStatus.value = 'saved'
  activeId.value = sortedNotes.value[0]?.id ?? null
  void syncInBackground()
  if (typeof window !== 'undefined') {
    window.addEventListener('online', handleOnline)
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange)
  }
})

watch(
  () => notes.value.length,
  (len) => {
    if (len > 0 && !activeNote.value) {
      activeId.value = sortedNotes.value[0]?.id ?? null
    }
  },
)

watch(activeNote, (note) => {
  if (!note) {
    mobileView.value = 'list'
  }
})

onBeforeUnmount(() => {
  if (saveTimer) clearTimeout(saveTimer)
  if (syncTimer) clearTimeout(syncTimer)
  unsubscribeTheme?.()
  if (typeof window !== 'undefined') {
    window.removeEventListener('online', handleOnline)
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleVisibilityChange)
  }
})
</script>

<template>
  <div
    :class="[
      'notes-app',
      mobileView === 'editor' ? 'mobile-editor' : 'mobile-list',
      { 'has-active-note': Boolean(activeNote) },
    ]"
  >
    <aside class="sidebar">
      <div class="sidebar-head">
        <div class="app-brand">
          <span class="dot" />
          <strong>轻笔记</strong>
          <span class="version-badge">v{{ appVersion }}</span>
        </div>
        <div class="sidebar-head-actions">
          <button
            id="btn-sync-notes-sidebar"
            type="button"
            class="host-menu-btn sidebar-sync-btn sync-btn"
            :class="syncButtonClass"
            :disabled="syncState.syncing"
            :aria-label="syncState.syncing ? '正在同步数据' : '立即同步'"
            :aria-busy="syncState.syncing"
            :title="syncTitle"
            @click="handleSyncClick"
          >
            <svg
              class="sync-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.9"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M20 11a8 8 0 0 0-14.5-4.5L5 7" />
              <path d="M4 3v4h4" />
              <path d="M4 13a8 8 0 0 0 14.5 4.5L19 17" />
              <path d="M20 21v-4h-4" />
            </svg>
            <span
              v-if="syncState.lastError && !syncState.syncing && syncBadgeCount === 0"
              class="sync-dot"
              aria-hidden="true"
            />
            <span
              v-else-if="syncBadgeCount > 0 && !syncState.syncing"
              class="sync-badge"
              :class="syncState.conflicts.length > 0 ? 'warn' : 'pending'"
              aria-hidden="true"
            >
              {{ syncBadgeCount > 99 ? '99+' : syncBadgeCount }}
            </span>
          </button>
          <button id="btn-new-note" type="button" class="btn-primary" @click="createNote">
            + 新建
          </button>
          <button
            v-if="hostMenuAvailable"
            id="btn-host-menu"
            type="button"
            class="host-menu-btn"
            aria-label="打开 Mortix 菜单"
            title="Mortix 菜单（长按切换应用）"
            @pointerdown="handleHostMenuPointerDown"
            @pointermove="handleHostMenuPointerMove"
            @pointerup="handleHostMenuPressEnd"
            @pointercancel="handleHostMenuPressEnd"
            @pointerleave="handleHostMenuPressEnd"
            @click="handleHostMenuClick"
            @contextmenu.prevent
          >
            ⋯
          </button>
        </div>
      </div>

      <button
        v-if="syncState.conflicts.length > 0"
        id="btn-sync-conflicts-sidebar"
        type="button"
        class="conflict-banner"
        @click="showConflictModal = true"
      >
        有 {{ syncState.conflicts.length }} 条同步冲突，点击处理
      </button>

      <div class="search-wrap">
        <input
          id="input-note-search"
          v-model="searchQuery"
          type="search"
          class="search-input"
          placeholder="搜索笔记标题或正文..."
        />
      </div>

      <div class="note-list">
        <div v-if="sortedNotes.length === 0" class="empty-list">
          暂无笔记，点击右上角新建一篇吧。
        </div>
        <button
          v-for="item in sortedNotes"
          :key="item.id"
          type="button"
          class="note-row"
          :class="{ active: item.id === activeId }"
          @click="selectNote(item.id)"
        >
          <div class="note-row-top">
            <span class="note-row-title">{{ item.title || '未命名笔记' }}</span>
            <span v-if="item.pinned" class="pin-badge">置顶</span>
          </div>
          <div class="note-row-preview">
            {{ formatPreview(item.content) }}
          </div>
          <div class="note-row-time">{{ formatTime(item.updatedAt) }}</div>
        </button>
      </div>
    </aside>

    <main class="editor-pane">
      <template v-if="activeNote">
        <div class="editor-toolbar">
          <button
            id="btn-mobile-back"
            type="button"
            class="btn-ghost mobile-back-btn"
            @click="mobileView = 'list'"
          >
            ← 列表
          </button>
          <span class="save-indicator save-indicator-desktop">
            {{ saveStatus === 'saving' ? '正在保存...' : '已保存' }} · {{ charCount }} 字
          </span>
          <div class="toolbar-actions">
            <button
              id="btn-sync-notes"
              type="button"
              class="btn-ghost sync-btn toolbar-sync-btn"
              :class="syncButtonClass"
              :disabled="syncState.syncing"
              :aria-label="syncState.syncing ? '正在同步数据' : '立即同步'"
              :aria-busy="syncState.syncing"
              :title="syncTitle"
              @click="handleSyncClick"
            >
              <svg
                class="sync-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.9"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M20 11a8 8 0 0 0-14.5-4.5L5 7" />
                <path d="M4 3v4h4" />
                <path d="M4 13a8 8 0 0 0 14.5 4.5L19 17" />
                <path d="M20 21v-4h-4" />
              </svg>
              <span class="sync-btn-label">
                {{ syncState.syncing ? '同步中' : '同步' }}
              </span>
              <span
                v-if="syncState.lastError && !syncState.syncing && syncBadgeCount === 0"
                class="sync-dot"
                aria-hidden="true"
              />
              <span
                v-else-if="syncBadgeCount > 0 && !syncState.syncing"
                class="sync-badge"
                :class="syncState.conflicts.length > 0 ? 'warn' : 'pending'"
                aria-hidden="true"
              >
                {{ syncBadgeCount > 99 ? '99+' : syncBadgeCount }}
              </span>
            </button>
            <button
              v-if="syncState.conflicts.length > 0"
              id="btn-sync-conflicts"
              type="button"
              class="btn-ghost conflict-btn"
              @click="showConflictModal = true"
            >
              冲突 {{ syncState.conflicts.length }}
            </button>
            <button
              id="btn-pin-note"
              type="button"
              class="btn-ghost"
              :title="activeNote.pinned ? '取消置顶' : '置顶'"
              @click="togglePin(activeNote)"
            >
              {{ activeNote.pinned ? '已置顶' : '置顶' }}
            </button>
            <button id="btn-export-md" type="button" class="btn-ghost" @click="exportMarkdown">
              导出<span class="export-ext"> .md</span>
            </button>
            <button
              id="btn-delete-note"
              type="button"
              class="btn-ghost danger"
              @click="deleteNote(activeNote.id)"
            >
              删除
            </button>
            <button
              v-if="hostMenuAvailable"
              type="button"
              class="host-menu-btn editor-host-menu-btn"
              aria-label="打开 Mortix 菜单"
              title="Mortix 菜单（长按切换应用）"
              @pointerdown="handleHostMenuPointerDown"
              @pointermove="handleHostMenuPointerMove"
              @pointerup="handleHostMenuPressEnd"
              @pointercancel="handleHostMenuPressEnd"
              @pointerleave="handleHostMenuPressEnd"
              @click="handleHostMenuClick"
              @contextmenu.prevent
            >
              ⋯
            </button>
          </div>
          <div
            v-if="syncState.syncing"
            class="sync-progress"
            role="progressbar"
            aria-label="正在同步数据"
          >
            <span class="sync-progress-bar" />
          </div>
        </div>

        <div class="save-indicator save-indicator-mobile">
          {{ saveStatus === 'saving' ? '正在保存...' : '已保存' }} · {{ charCount }} 字
        </div>

        <input
          id="input-note-title"
          :value="activeNote.title"
          type="text"
          class="title-input"
          placeholder="输入笔记标题..."
          @input="updateActiveTitle(($event.target as HTMLInputElement).value)"
        />

        <textarea
          id="textarea-note-content"
          :value="activeNote.content"
          class="content-textarea"
          placeholder="开始记录想法，内容会自动保存..."
          @input="updateActiveContent(($event.target as HTMLTextAreaElement).value)"
        />
      </template>

      <div v-else class="empty-editor">
        <h2>选择或新建一篇笔记</h2>
        <button type="button" class="btn-primary" @click="createNote">创建第一篇笔记</button>
      </div>
    </main>

    <div
      v-if="showConflictModal"
      class="conflict-modal-backdrop"
      @click.self="showConflictModal = false"
    >
      <div class="conflict-modal" role="dialog" aria-modal="true" aria-label="同步冲突处理">
        <div class="conflict-modal-head">
          <div>
            <h3>同步冲突</h3>
            <p>以下笔记在本地和云端都有修改，请选择保留哪一版。</p>
          </div>
          <button
            type="button"
            class="btn-ghost"
            @click="showConflictModal = false"
          >
            关闭
          </button>
        </div>
        <div class="conflict-list">
          <div
            v-for="conflict in syncState.conflicts"
            :key="conflict.id"
            class="conflict-item"
          >
            <div class="conflict-title">{{ syncConflictTitle(conflict) }}</div>
            <div class="conflict-columns">
              <div class="conflict-side">
                <span class="conflict-label">本地版本</span>
                <p class="conflict-preview">
                  {{
                    syncConflictLocalNote(conflict)
                      ? formatPreview(syncConflictLocalNote(conflict)?.content || '')
                      : '本地已删除'
                  }}
                </p>
              </div>
              <div class="conflict-side">
                <span class="conflict-label">云端版本</span>
                <p class="conflict-preview">
                  {{
                    syncConflictServerNote(conflict)
                      ? formatPreview(syncConflictServerNote(conflict)?.content || '')
                      : '云端已删除'
                  }}
                </p>
              </div>
            </div>
            <div class="conflict-actions">
              <button
                type="button"
                class="btn-ghost"
                :disabled="resolvingConflictId === conflict.id"
                @click="resolveSyncConflict(conflict, 'keep-local')"
              >
                保留本地
              </button>
              <button
                type="button"
                class="btn-ghost danger"
                :disabled="resolvingConflictId === conflict.id"
                @click="resolveSyncConflict(conflict, 'keep-server')"
              >
                使用云端
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style>
:root {
  --n-bg: #fffdf8;
  --n-sidebar: #f7f3ea;
  --n-surface: #ffffff;
  --n-hover: #efe9dc;
  --n-active: #ebe2cf;
  --n-border: #e7dfd0;
  --n-text: #1c1917;
  --n-muted: #78716c;
  --n-accent: #d97706;
  --n-warning: #b45309;
  --n-danger: #dc2626;
}

:root[data-theme="dark"] {
  --n-bg: #141416;
  --n-sidebar: #1b1b1e;
  --n-surface: #1f2024;
  --n-hover: #27272c;
  --n-active: #302d26;
  --n-border: #2c2d32;
  --n-text: #f4f4f5;
  --n-muted: #a1a1aa;
  --n-accent: #f59e0b;
  --n-warning: #fbbf24;
  --n-danger: #ef4444;
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

html,
body,
#app {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow-x: clip;
  -webkit-text-size-adjust: 100%;
  background: var(--n-bg);
  color: var(--n-text);
  font-family: "Inter", "PingFang SC", "Microsoft YaHei", system-ui, -apple-system, sans-serif;
}

button {
  font-family: inherit;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
}

.notes-app {
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr);
  width: 100%;
  max-width: 100%;
  height: 100%;
  overflow: hidden;
}

.sidebar {
  display: flex;
  flex-direction: column;
  background: var(--n-sidebar);
  border-right: 1px solid var(--n-border);
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.sidebar-head {
  padding: 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.sidebar-head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.host-menu-btn {
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: 8px;
  border: 1px solid var(--n-border);
  background: var(--n-surface);
  color: var(--n-muted);
  font-size: 16px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  user-select: none;
  -webkit-touch-callout: none;
  touch-action: manipulation;
}

.host-menu-btn:hover {
  background: var(--n-hover);
  color: var(--n-text);
}

.editor-host-menu-btn {
  display: none;
}

.app-brand {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.app-brand strong {
  white-space: nowrap;
  flex-shrink: 0;
}

.dot {
  width: 10px;
  height: 10px;
  border-radius: 3px;
  background: var(--n-accent);
  flex-shrink: 0;
}

.version-badge {
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 999px;
  background: var(--n-surface);
  border: 1px solid var(--n-border);
  color: var(--n-muted);
  white-space: nowrap;
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
}

.btn-primary {
  border: none;
  border-radius: 8px;
  padding: 7px 11px;
  background: var(--n-accent);
  color: #ffffff;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
}

.btn-primary:hover {
  filter: brightness(0.95);
}

.search-wrap {
  padding: 0 14px 10px;
}

.sidebar-sync-btn {
  position: relative;
  overflow: visible;
}

@media (min-width: 721px) {
  .notes-app.has-active-note .sidebar-sync-btn {
    display: none;
  }
}

.toolbar-sync-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  overflow: visible;
}

.sync-btn:disabled {
  cursor: default;
  opacity: 0.8;
}

.sync-btn.is-syncing {
  background: var(--n-hover);
  color: var(--n-accent);
}

.sync-btn.has-error .sync-icon {
  color: var(--n-danger);
}

.sync-btn.has-conflicts .sync-icon {
  color: var(--n-warning);
}

.sync-icon {
  display: block;
  width: 15px;
  height: 15px;
  flex-shrink: 0;
}

.sync-btn.is-syncing .sync-icon {
  animation: sync-spin 0.9s linear infinite;
}

@keyframes sync-spin {
  to {
    transform: rotate(360deg);
  }
}

.sync-dot {
  position: absolute;
  top: -3px;
  right: -3px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--n-danger);
  box-shadow: 0 0 0 2px var(--n-surface);
}

.sync-badge {
  position: absolute;
  top: -5px;
  right: -5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
  box-shadow: 0 0 0 2px var(--n-surface);
}

.sync-badge.pending {
  background: var(--n-accent);
  color: #fff;
}

.sync-badge.warn {
  background: var(--n-warning);
  color: #fff;
}

.sync-progress {
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 2px;
  overflow: hidden;
  background: color-mix(in srgb, var(--n-accent) 15%, transparent);
  pointer-events: none;
}

.sync-progress-bar {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 40%;
  border-radius: 2px;
  background: linear-gradient(90deg, transparent, var(--n-accent), transparent);
  animation: sync-progress-slide 1.1s ease-in-out infinite;
}

@keyframes sync-progress-slide {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(250%);
  }
}

.conflict-btn {
  flex-shrink: 0;
  padding: 4px 8px;
  border-radius: 7px;
  border: 1px solid var(--n-danger);
  background: transparent;
  color: var(--n-danger);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.conflict-btn:hover {
  background: var(--n-danger);
  color: #fff;
}

.conflict-banner {
  margin: 0 14px 10px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--n-danger);
  background: transparent;
  color: var(--n-danger);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}

.conflict-banner:hover {
  background: var(--n-danger);
  color: #fff;
}

.conflict-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(0, 0, 0, 0.42);
}

.conflict-modal {
  width: min(560px, 100%);
  max-height: min(70vh, 640px);
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px;
  border-radius: 14px;
  border: 1px solid var(--n-border);
  background: var(--n-surface);
  color: var(--n-text);
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.28);
  overflow: hidden;
}

.conflict-modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.conflict-modal-head h3 {
  margin: 0 0 4px;
  font-size: 17px;
}

.conflict-modal-head p {
  margin: 0;
  font-size: 12px;
  color: var(--n-muted);
  line-height: 1.5;
}

.conflict-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
  padding-right: 2px;
}

.conflict-item {
  border: 1px solid var(--n-border);
  border-radius: 10px;
  padding: 12px;
  background: var(--n-bg);
}

.conflict-title {
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 8px;
  overflow-wrap: anywhere;
}

.conflict-columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.conflict-side {
  min-width: 0;
}

.conflict-label {
  display: inline-block;
  margin-bottom: 4px;
  font-size: 11px;
  font-weight: 600;
  color: var(--n-muted);
}

.conflict-preview {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--n-text);
  overflow-wrap: anywhere;
}

.conflict-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 10px;
}

.search-input {
  width: 100%;
  height: 34px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--n-border);
  background: var(--n-surface);
  color: var(--n-text);
  font-size: 13px;
  outline: none;
}

.search-input:focus {
  border-color: var(--n-accent);
}

.note-list {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  -webkit-overflow-scrolling: touch;
  padding: 4px 10px calc(16px + env(safe-area-inset-bottom, 0px));
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.empty-list {
  padding: 20px 10px;
  text-align: center;
  font-size: 13px;
  color: var(--n-muted);
}

.note-row {
  text-align: left;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow: hidden;
  padding: 10px 11px;
  border-radius: 10px;
  border: 1px solid transparent;
  background: transparent;
  color: inherit;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.note-row:hover {
  background: var(--n-hover);
}

.note-row.active {
  background: var(--n-active);
  border-color: var(--n-border);
}

.note-row-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  min-width: 0;
}

.note-row-title {
  flex: 1;
  min-width: 0;
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pin-badge {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--n-accent);
  color: #fff;
  flex-shrink: 0;
}

.note-row-preview {
  width: 100%;
  min-width: 0;
  font-size: 12px;
  color: var(--n-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.note-row-time {
  font-size: 11px;
  color: var(--n-muted);
}

.editor-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  padding: 16px 28px calc(24px + env(safe-area-inset-bottom, 0px));
}

.editor-toolbar {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--n-border);
  flex-wrap: wrap;
  flex-shrink: 0;
}

.mobile-back-btn {
  display: none;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.save-indicator {
  font-size: 12px;
  color: var(--n-muted);
}

.save-indicator-mobile {
  display: none;
  padding-top: 8px;
  font-size: 11px;
  flex-shrink: 0;
}

.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.btn-ghost {
  border: 1px solid var(--n-border);
  border-radius: 7px;
  padding: 5px 10px;
  background: transparent;
  color: var(--n-text);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}

.btn-ghost:hover {
  background: var(--n-hover);
}

.btn-ghost.danger:hover {
  color: var(--n-danger);
  border-color: var(--n-danger);
}

.title-input {
  width: 100%;
  min-width: 0;
  max-width: 100%;
  border: none;
  outline: none;
  background: transparent;
  color: var(--n-text);
  font-size: 24px;
  font-weight: 700;
  padding: 18px 0 10px;
  letter-spacing: -0.02em;
  flex-shrink: 0;
}

.content-textarea {
  flex: 1;
  width: 100%;
  min-width: 0;
  min-height: 0;
  max-width: 100%;
  border: none;
  outline: none;
  resize: none;
  background: transparent;
  color: var(--n-text);
  font-family: inherit;
  font-size: 15px;
  line-height: 1.75;
}

.empty-editor {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  color: var(--n-muted);
}

@media (max-width: 720px) {
  .notes-app {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
  }

  .notes-app.mobile-list .editor-pane {
    display: none;
  }

  .notes-app.mobile-editor .sidebar {
    display: none;
  }

  .sidebar {
    border-right: none;
  }

  .sidebar-head {
    padding: calc(12px + env(safe-area-inset-top, 0px)) max(14px, env(safe-area-inset-right, 0px)) 10px max(14px, env(safe-area-inset-left, 0px));
  }

  .search-wrap {
    padding-left: max(14px, env(safe-area-inset-left, 0px));
    padding-right: max(14px, env(safe-area-inset-right, 0px));
    padding-bottom: 10px;
  }

  .conflict-banner {
    margin-left: max(14px, env(safe-area-inset-left, 0px));
    margin-right: max(14px, env(safe-area-inset-right, 0px));
  }

  .search-input {
    height: 40px;
    font-size: 16px;
  }

  .note-list {
    padding: 4px max(10px, env(safe-area-inset-right, 0px)) calc(18px + env(safe-area-inset-bottom, 0px)) max(10px, env(safe-area-inset-left, 0px));
  }

  .editor-pane {
    padding: calc(10px + env(safe-area-inset-top, 0px)) max(14px, env(safe-area-inset-right, 0px)) calc(18px + env(safe-area-inset-bottom, 0px)) max(14px, env(safe-area-inset-left, 0px));
  }

  .editor-toolbar {
    flex-wrap: nowrap;
    gap: 8px;
    padding-bottom: 10px;
  }

  .mobile-back-btn {
    display: inline-flex;
    padding: 6px 10px;
  }

  .editor-host-menu-btn {
    display: inline-flex;
  }

  .toolbar-sync-btn {
    padding: 5px 8px;
  }

  .toolbar-sync-btn .sync-btn-label {
    display: none;
  }

  .save-indicator-desktop {
    display: none;
  }

  .save-indicator-mobile {
    display: block;
  }

  .title-input {
    font-size: 21px;
    padding: 10px 0 8px;
  }

  .content-textarea {
    font-size: 16px;
    line-height: 1.7;
  }
}

@media (max-width: 400px) {
  .export-ext {
    display: none;
  }

  .btn-ghost {
    padding: 5px 8px;
  }
}
</style>
