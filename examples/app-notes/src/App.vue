<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { createMortixApp, type ResolvedTheme } from '@mortix/sdk'

interface NoteItem {
  id: string
  title: string
  content: string
  pinned: boolean
  updatedAt: number
}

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

let saveTimer: ReturnType<typeof setTimeout> | null = null
let unsubscribeTheme: (() => void) | null = null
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

async function persistNotes() {
  if (!loaded.value) return
  saveStatus.value = 'saving'
  await mortix.storage.set('notes', notes.value.map((n) => ({ ...n })))
  saveStatus.value = 'saved'

  if (dirtyNoteIds.size > 0) {
    const ids = Array.from(dirtyNoteIds)
    dirtyNoteIds.clear()
    for (const id of ids) {
      const note = notes.value.find((item) => item.id === id)
      if (!note) continue
      try {
        await mortix.sync.upsert('notes', note.id, { ...note })
      } catch {
        // 同步队列失败不影响本地笔记保存
      }
    }
    void mortix.sync.flush().catch(() => undefined)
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
  void mortix.sync
    .delete('notes', noteId)
    .then(() => mortix.sync.flush())
    .catch(() => undefined)
  void persistNotes()
  void mortix.notify(`已删除「${removed?.title || '笔记'}」`, 'info')
}

async function syncFromServer() {
  try {
    await mortix.sync.flush()
    const result = await mortix.sync.pull()
    if (!result.loggedIn || result.changes.length === 0) return
    for (const change of result.changes) {
      if (change.op === 'delete') {
        notes.value = notes.value.filter((item) => item.id !== change.recordId)
        continue
      }
      const payload = (change.payload ?? {}) as Partial<NoteItem>
      const nextNote: NoteItem = {
        id: change.recordId,
        title: typeof payload.title === 'string' ? payload.title : '未命名笔记',
        content: typeof payload.content === 'string' ? payload.content : '',
        pinned: Boolean(payload.pinned),
        updatedAt: typeof payload.updatedAt === 'number' ? payload.updatedAt : change.updatedAt,
      }
      const idx = notes.value.findIndex((item) => item.id === nextNote.id)
      if (idx >= 0) {
        notes.value[idx] = nextNote
      } else {
        notes.value.push(nextNote)
      }
    }
    await mortix.storage.set('notes', notes.value.map((n) => ({ ...n })))
    if (!activeNote.value) {
      activeId.value = sortedNotes.value[0]?.id ?? null
    }
  } catch {
    // 未登录或离线时忽略同步错误，本地使用不受影响
  }
}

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

onMounted(async () => {
  void initHostMenu()
  applyTheme(await mortix.theme.get())
  unsubscribeTheme = mortix.theme.onChange(applyTheme)

  const stored = await mortix.storage.get<NoteItem[]>('notes')
  if (Array.isArray(stored)) {
    notes.value = stored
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
    await mortix.storage.set('notes', notes.value.map((n) => ({ ...n })))
  }

  loaded.value = true
  saveStatus.value = 'saved'
  activeId.value = sortedNotes.value[0]?.id ?? null
  void syncFromServer()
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
  unsubscribeTheme?.()
})
</script>

<template>
  <div :class="['notes-app', mobileView === 'editor' ? 'mobile-editor' : 'mobile-list']">
    <aside class="sidebar">
      <div class="sidebar-head">
        <div class="app-brand">
          <span class="dot" />
          <strong>轻笔记</strong>
          <span class="version-badge">v{{ appVersion }}</span>
        </div>
        <div class="sidebar-head-actions">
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
          <button id="btn-new-note" type="button" class="btn-primary" @click="createNote">
            + 新建
          </button>
        </div>
      </div>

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
    padding: 0 max(14px, env(safe-area-inset-right, 0px)) 10px max(14px, env(safe-area-inset-left, 0px));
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
