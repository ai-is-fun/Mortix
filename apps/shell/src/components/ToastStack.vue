<script setup lang="ts">
import { dismissToast, toasts } from '../core/toasts.js'
</script>

<template>
  <div class="toast-stack" aria-live="polite">
    <div
      v-for="item in toasts"
      :key="item.id"
      class="toast-item"
      :class="`toast-${item.variant}`"
      @click="dismissToast(item.id)"
    >
      <span class="toast-dot" />
      <span class="toast-msg">{{ item.message }}</span>
    </div>
  </div>
</template>

<style scoped>
.toast-stack {
  position: fixed;
  right: max(16px, env(safe-area-inset-right, 0px));
  bottom: calc(16px + env(safe-area-inset-bottom, 0px));
  z-index: 100;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: min(360px, calc(100vw - 32px));
  pointer-events: none;
}

.toast-item {
  pointer-events: auto;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 10px 14px;
  border-radius: 10px;
  background: var(--bg-surface);
  color: var(--text-primary);
  border: 1px solid var(--border);
  box-shadow: var(--shadow-lg);
  font-size: 13px;
  line-height: 1.4;
  cursor: pointer;
}

.toast-msg {
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.toast-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
  flex-shrink: 0;
}

.toast-success .toast-dot {
  background: var(--success);
}

.toast-warning .toast-dot {
  background: var(--warning);
}

.toast-error .toast-dot {
  background: var(--danger);
}

@media (max-width: 640px) {
  .toast-stack {
    left: max(14px, env(safe-area-inset-left, 0px));
    right: max(14px, env(safe-area-inset-right, 0px));
    bottom: calc(14px + env(safe-area-inset-bottom, 0px));
    max-width: none;
  }
}
</style>
