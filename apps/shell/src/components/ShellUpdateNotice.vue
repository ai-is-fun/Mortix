<script setup lang="ts">
import {
  dismissShellUpdateNotice,
  reloadForShellUpdate,
  shellUpdate,
} from '../core/pwa.js'
</script>

<template>
  <div
    v-if="shellUpdate.phase !== 'idle'"
    id="shell-update-notice"
    class="shell-update-notice"
    :class="`phase-${shellUpdate.phase}`"
    role="status"
    aria-live="polite"
  >
    <span
      v-if="shellUpdate.phase === 'downloading' || shellUpdate.phase === 'activating'"
      class="notice-spinner"
      aria-hidden="true"
    />
    <span
      v-else-if="shellUpdate.phase === 'updated'"
      class="notice-dot success"
      aria-hidden="true"
    />
    <span
      v-else-if="shellUpdate.phase === 'error'"
      class="notice-dot error"
      aria-hidden="true"
    />

    <span class="notice-text">{{ shellUpdate.message }}</span>

    <button
      v-if="shellUpdate.phase === 'updated'"
      id="btn-shell-reload-now"
      type="button"
      class="btn btn-sm btn-primary notice-btn"
      @click="reloadForShellUpdate"
    >
      立即刷新
    </button>
    <button
      v-else-if="shellUpdate.phase === 'error'"
      id="btn-shell-update-dismiss"
      type="button"
      class="btn btn-sm btn-ghost notice-btn"
      @click="dismissShellUpdateNotice"
    >
      关闭
    </button>
  </div>
</template>

<style scoped>
.shell-update-notice {
  position: fixed;
  top: calc(14px + env(safe-area-inset-top, 0px));
  left: 50%;
  transform: translateX(-50%);
  z-index: 110;
  width: max-content;
  max-width: min(440px, calc(100vw - 28px));
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  color: var(--text-primary);
  border: 1px solid var(--border);
  box-shadow: var(--shadow-lg);
}

.shell-update-notice.phase-updated {
  border-color: color-mix(in srgb, var(--success) 40%, var(--border));
}

.shell-update-notice.phase-error {
  border-color: color-mix(in srgb, var(--danger) 40%, var(--border));
}

.notice-spinner {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 2px solid var(--border-strong);
  border-top-color: var(--accent);
  flex-shrink: 0;
  animation: shell-update-spin 0.75s linear infinite;
}

.notice-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.notice-dot.success {
  background: var(--success);
}

.notice-dot.error {
  background: var(--danger);
}

.notice-text {
  min-width: 0;
  font-size: 13px;
  line-height: 1.4;
  font-weight: 500;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.notice-btn {
  flex-shrink: 0;
}

@keyframes shell-update-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
