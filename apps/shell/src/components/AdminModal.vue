<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import AdminView from '../admin/AdminView.vue'

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'requireLogin'): void
  (e: 'logout'): void
}>()

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    emit('close')
  }
}

onMounted(() => {
  document.addEventListener('keydown', handleKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <Teleport to="body">
    <div class="admin-modal-overlay" @click.self="emit('close')">
      <div
        class="admin-modal-panel"
        role="dialog"
        aria-modal="true"
        aria-label="管理中心"
      >
        <div class="admin-modal-topbar">
          <span class="admin-modal-brand">管理中心</span>
          <button
            id="btn-close-admin"
            type="button"
            class="admin-modal-close"
            aria-label="关闭管理中心"
            @click="emit('close')"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
            >
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
            关闭
          </button>
        </div>
        <div class="admin-modal-body">
          <AdminView
            @require-login="emit('requireLogin')"
            @logout="emit('logout')"
          />
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.admin-modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 70;
  padding: calc(14px + env(safe-area-inset-top, 0px))
    max(14px, env(safe-area-inset-right, 0px))
    calc(14px + env(safe-area-inset-bottom, 0px))
    max(14px, env(safe-area-inset-left, 0px));
  background: rgba(15, 16, 18, 0.52);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
}

.admin-modal-panel {
  width: min(1240px, 100%);
  height: min(92dvh, calc(100dvh - 28px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px)));
  max-height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: var(--radius-lg);
  border: 1px solid var(--border);
  background: var(--bg-canvas);
  box-shadow: var(--shadow-lg);
}

.admin-modal-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px 10px 18px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-surface);
  flex-shrink: 0;
}

.admin-modal-brand {
  font-size: 13px;
  font-weight: 650;
  color: var(--text-secondary);
  letter-spacing: 0.02em;
}

.admin-modal-close {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 32px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 550;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}

.admin-modal-close:hover {
  background: var(--bg-subtle);
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.admin-modal-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  width: 100%;
  max-width: 1200px;
  margin: 0 auto;
  padding: 22px max(20px, env(safe-area-inset-right, 0px)) calc(32px + env(safe-area-inset-bottom, 0px))
    max(20px, env(safe-area-inset-left, 0px));
}

@media (max-width: 640px) {
  .admin-modal-body {
    padding: 16px max(14px, env(safe-area-inset-right, 0px)) 24px max(14px, env(safe-area-inset-left, 0px));
  }
}
</style>
