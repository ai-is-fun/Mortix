<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { createMortixApp, type ResolvedTheme } from '@mortix/sdk'

type TimerMode = 'focus' | 'short' | 'long'

interface FocusSession {
  id: string
  task: string
  minutes: number
  mode: TimerMode
  completedAt: number
}

const PRESETS: Record<TimerMode, { label: string; minutes: number }> = {
  focus: { label: '专注工作', minutes: 25 },
  short: { label: '短休息', minutes: 5 },
  long: { label: '长休息', minutes: 15 },
}

const mortix = createMortixApp({ appId: 'focus-timer' })
const appVersion = __APP_VERSION__

const theme = ref<ResolvedTheme>('light')
const hostMenuAvailable = ref(mortix.mode === 'embedded')
const currentMode = ref<TimerMode>('focus')
const customMinutes = ref(25)
const remainingSeconds = ref(25 * 60)
const running = ref(false)
const taskLabel = ref('专注推进当前任务')
const sessions = ref<FocusSession[]>([])

let timerHandle: ReturnType<typeof setInterval> | null = null
let unsubscribeTheme: (() => void) | null = null

const totalSeconds = computed(() => Math.max(60, customMinutes.value * 60))
const progressRatio = computed(() => {
  const ratio = 1 - remainingSeconds.value / totalSeconds.value
  return Math.min(1, Math.max(0, ratio))
})

const RING_RADIUS = 88
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS
const dashOffset = computed(() => RING_CIRCUMFERENCE * (1 - progressRatio.value))

const formattedTime = computed(() => {
  const mins = Math.floor(remainingSeconds.value / 60)
  const secs = remainingSeconds.value % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
})

const todaySessions = computed(() => {
  const startOfDay = new Date()
  startOfDay.setHours(0, 0, 0, 0)
  const ts = startOfDay.getTime()
  return sessions.value.filter((s) => s.completedAt >= ts && s.mode === 'focus')
})

const todayFocusMinutes = computed(() =>
  todaySessions.value.reduce((sum, s) => sum + s.minutes, 0),
)

function applyTheme(next: ResolvedTheme) {
  theme.value = next
  document.documentElement.dataset.theme = next
}

function playOfflineChime() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const now = ctx.currentTime
    const notes = [523.25, 659.25, 783.99]
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, now + idx * 0.14)
      gain.gain.setValueAtTime(0.001, now + idx * 0.14)
      gain.gain.exponentialRampToValueAtTime(0.16, now + idx * 0.14 + 0.03)
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.35)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + idx * 0.14)
      osc.stop(now + idx * 0.14 + 0.38)
    })
  } catch {
    // Ignore audio context restrictions
  }
}

async function saveSessions() {
  await mortix.storage.set('sessions', sessions.value.map((s) => ({ ...s })))
}

async function completeCurrentSession() {
  pauseTimer()
  playOfflineChime()

  const record: FocusSession = {
    id: `sess_${Date.now()}`,
    task: taskLabel.value.trim() || PRESETS[currentMode.value].label,
    minutes: customMinutes.value,
    mode: currentMode.value,
    completedAt: Date.now(),
  }
  sessions.value.unshift(record)
  if (sessions.value.length > 50) {
    sessions.value = sessions.value.slice(0, 50)
  }
  await saveSessions()

  remainingSeconds.value = totalSeconds.value
  await mortix.notify(
    `${PRESETS[currentMode.value].label}完成 (${customMinutes.value} 分钟)`,
    'success',
  )
}

function startTimer() {
  if (running.value) return
  running.value = true
  timerHandle = setInterval(() => {
    if (remainingSeconds.value <= 1) {
      remainingSeconds.value = 0
      void completeCurrentSession()
    } else {
      remainingSeconds.value--
    }
  }, 1000)
}

function pauseTimer() {
  running.value = false
  if (timerHandle) {
    clearInterval(timerHandle)
    timerHandle = null
  }
}

function resetTimer() {
  pauseTimer()
  remainingSeconds.value = totalSeconds.value
}

function selectMode(mode: TimerMode) {
  pauseTimer()
  currentMode.value = mode
  customMinutes.value = PRESETS[mode].minutes
  remainingSeconds.value = customMinutes.value * 60
}

function adjustMinutes(delta: number) {
  if (running.value) return
  const next = Math.min(90, Math.max(1, customMinutes.value + delta))
  customMinutes.value = next
  remainingSeconds.value = next * 60
}

async function clearSessions() {
  sessions.value = []
  await saveSessions()
  await mortix.notify('已清空历史专注记录', 'info')
}

function formatClock(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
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

  const saved = await mortix.storage.get<FocusSession[]>('sessions')
  if (Array.isArray(saved)) {
    sessions.value = saved
  }
})

onBeforeUnmount(() => {
  pauseTimer()
  unsubscribeTheme?.()
})
</script>

<template>
  <div class="pomo-page">
    <div class="pomo-card">
      <header class="pomo-head">
        <div class="brand-row">
          <span class="brand-dot" />
          <strong>番茄专注</strong>
        </div>
        <div class="pomo-head-actions">
          <span class="version-pill">v{{ appVersion }}</span>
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
      </header>

      <div class="preset-tabs" role="tablist">
        <button
          v-for="(meta, key) in PRESETS"
          :key="key"
          type="button"
          class="preset-btn"
          :class="{ active: currentMode === key }"
          @click="selectMode(key as TimerMode)"
        >
          {{ meta.label }}
        </button>
      </div>

      <div class="ring-wrap">
        <svg class="ring-svg" viewBox="0 0 210 210" aria-hidden="true">
          <circle class="ring-track" cx="105" cy="105" :r="RING_RADIUS" />
          <circle
            class="ring-progress"
            cx="105"
            cy="105"
            :r="RING_RADIUS"
            :stroke-dasharray="RING_CIRCUMFERENCE"
            :stroke-dashoffset="dashOffset"
          />
        </svg>
        <div class="ring-center">
          <div class="time-display">{{ formattedTime }}</div>
          <div class="duration-adjust">
            <button
              type="button"
              class="adj-btn"
              :disabled="running || customMinutes <= 1"
              aria-label="减少 5 分钟"
              @click="adjustMinutes(-5)"
            >
              -5m
            </button>
            <span class="dur-label">{{ customMinutes }} 分钟</span>
            <button
              type="button"
              class="adj-btn"
              :disabled="running || customMinutes >= 90"
              aria-label="增加 5 分钟"
              @click="adjustMinutes(5)"
            >
              +5m
            </button>
          </div>
        </div>
      </div>

      <input
        id="input-focus-task"
        v-model="taskLabel"
        type="text"
        class="task-input"
        placeholder="当前专注任务..."
      />

      <div class="controls">
        <button
          id="btn-timer-toggle"
          type="button"
          class="btn-main"
          @click="running ? pauseTimer() : startTimer()"
        >
          {{ running ? '暂停计时' : '开始专注' }}
        </button>
        <button id="btn-timer-reset" type="button" class="btn-sec" @click="resetTimer">
          重置
        </button>
        <button
          id="btn-timer-finish"
          type="button"
          class="btn-sec"
          @click="completeCurrentSession"
        >
          记为完成
        </button>
      </div>
    </div>

    <section class="history-card">
      <div class="history-head">
        <div>
          <h2>今日专注统计</h2>
          <p class="history-sub">
            已完成 {{ todaySessions.length }} 轮 · 累计 {{ todayFocusMinutes }} 分钟
          </p>
        </div>
        <button
          v-if="sessions.length > 0"
          id="btn-clear-sessions"
          type="button"
          class="btn-clear"
          @click="clearSessions"
        >
          清空记录
        </button>
      </div>

      <div v-if="sessions.length === 0" class="history-empty">
        完成一次计时后，记录会自动保存在本地。
      </div>
      <ul v-else class="session-list">
        <li v-for="item in sessions.slice(0, 8)" :key="item.id" class="session-row">
          <div class="session-main">
            <span class="session-tag">{{ PRESETS[item.mode].label }}</span>
            <span class="session-task">{{ item.task }}</span>
          </div>
          <span class="session-meta">{{ item.minutes }}m · {{ formatClock(item.completedAt) }}</span>
        </li>
      </ul>
    </section>
  </div>
</template>

<style>
:root {
  --p-bg: #fcfaf9;
  --p-card: #ffffff;
  --p-subtle: #f5f0ef;
  --p-border: #eadfde;
  --p-text: #1c1917;
  --p-muted: #78716c;
  --p-accent: #dc2626;
  --p-accent-hover: #b91c1c;
}

:root[data-theme="dark"] {
  --p-bg: #121214;
  --p-card: #1a1b1f;
  --p-subtle: #25272d;
  --p-border: #2e3038;
  --p-text: #f4f4f5;
  --p-muted: #a1a1aa;
  --p-accent: #ef4444;
  --p-accent-hover: #dc2626;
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
  min-height: 100%;
  overflow-x: clip;
  -webkit-text-size-adjust: 100%;
  background: var(--p-bg);
  color: var(--p-text);
  font-family: "Inter", "PingFang SC", "Microsoft YaHei", system-ui, -apple-system, sans-serif;
}

button {
  font-family: inherit;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
}

.pomo-page {
  width: 100%;
  max-width: 520px;
  margin: 0 auto;
  padding: calc(20px + env(safe-area-inset-top, 0px)) max(16px, env(safe-area-inset-right, 0px)) calc(36px + env(safe-area-inset-bottom, 0px)) max(16px, env(safe-area-inset-left, 0px));
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.pomo-card,
.history-card {
  width: 100%;
  min-width: 0;
  max-width: 100%;
  background: var(--p-card);
  border: 1px solid var(--p-border);
  border-radius: 18px;
  padding: 22px;
}

.pomo-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}

.brand-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 16px;
}

.brand-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--p-accent);
  flex-shrink: 0;
}

.pomo-head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.version-pill {
  font-size: 11px;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--p-subtle);
  color: var(--p-muted);
  flex-shrink: 0;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.host-menu-btn {
  width: 30px;
  height: 30px;
  padding: 0;
  border-radius: 8px;
  border: 1px solid var(--p-border);
  background: var(--p-card);
  color: var(--p-muted);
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
  background: var(--p-subtle);
  color: var(--p-text);
}

.preset-tabs {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
  padding: 4px;
  border-radius: 12px;
  background: var(--p-subtle);
  margin-bottom: 20px;
}

.preset-btn {
  border: none;
  border-radius: 9px;
  min-height: 36px;
  padding: 8px 6px;
  background: transparent;
  color: var(--p-muted);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.preset-btn.active {
  background: var(--p-card);
  color: var(--p-text);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
}

.ring-wrap {
  position: relative;
  width: 210px;
  max-width: 100%;
  height: 210px;
  margin: 0 auto 20px;
}

.ring-svg {
  width: 100%;
  height: 100%;
  transform: rotate(-90deg);
}

.ring-track {
  fill: none;
  stroke: var(--p-subtle);
  stroke-width: 10;
}

.ring-progress {
  fill: none;
  stroke: var(--p-accent);
  stroke-width: 10;
  stroke-linecap: round;
  transition: stroke-dashoffset 250ms linear;
}

.ring-center {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
}

.time-display {
  font-size: 40px;
  font-weight: 750;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
}

.duration-adjust {
  display: flex;
  align-items: center;
  gap: 8px;
}

.adj-btn {
  border: 1px solid var(--p-border);
  border-radius: 6px;
  background: var(--p-subtle);
  color: var(--p-text);
  font-size: 11px;
  min-height: 28px;
  padding: 4px 9px;
  cursor: pointer;
}

.adj-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.dur-label {
  font-size: 12px;
  color: var(--p-muted);
}

.task-input {
  width: 100%;
  min-width: 0;
  height: 38px;
  padding: 0 12px;
  margin-bottom: 14px;
  border-radius: 10px;
  border: 1px solid var(--p-border);
  background: var(--p-bg);
  color: var(--p-text);
  font-size: 14px;
  text-align: center;
  outline: none;
}

.task-input:focus {
  border-color: var(--p-accent);
}

.controls {
  display: flex;
  gap: 8px;
}

.btn-main {
  flex: 1;
  height: 40px;
  border: none;
  border-radius: 10px;
  background: var(--p-accent);
  color: #ffffff;
  font-size: 14px;
  font-weight: 650;
  cursor: pointer;
}

.btn-main:hover {
  background: var(--p-accent-hover);
}

.btn-sec {
  height: 40px;
  padding: 0 14px;
  border-radius: 10px;
  border: 1px solid var(--p-border);
  background: transparent;
  color: var(--p-text);
  font-size: 13px;
  font-weight: 550;
  cursor: pointer;
  white-space: nowrap;
}

.btn-sec:hover {
  background: var(--p-subtle);
}

.history-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}

.history-head h2 {
  margin: 0 0 3px;
  font-size: 15px;
  font-weight: 650;
}

.history-sub {
  margin: 0;
  font-size: 12px;
  color: var(--p-muted);
}

.btn-clear {
  border: none;
  background: transparent;
  color: var(--p-muted);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
}

.btn-clear:hover {
  color: var(--p-accent);
}

.history-empty {
  font-size: 13px;
  color: var(--p-muted);
  padding: 6px 0;
}

.session-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.session-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
  padding: 9px 11px;
  border-radius: 10px;
  background: var(--p-subtle);
  font-size: 13px;
}

.session-main {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.session-tag {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--p-card);
  color: var(--p-accent);
  flex-shrink: 0;
}

.session-task {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.session-meta {
  font-size: 12px;
  color: var(--p-muted);
  flex-shrink: 0;
}

@media (max-width: 640px) {
  .task-input {
    font-size: 16px;
    height: 42px;
  }
}

@media (max-width: 480px) {
  .pomo-page {
    padding: calc(14px + env(safe-area-inset-top, 0px)) max(12px, env(safe-area-inset-right, 0px)) calc(28px + env(safe-area-inset-bottom, 0px)) max(12px, env(safe-area-inset-left, 0px));
    gap: 14px;
  }

  .pomo-card,
  .history-card {
    padding: 16px;
    border-radius: 16px;
  }

  .controls {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }

  .btn-main {
    grid-column: 1 / -1;
    height: 44px;
    font-size: 15px;
  }

  .btn-sec {
    height: 42px;
    padding: 0 10px;
  }
}
</style>
