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
    <div class="mortix-modal-overlay" @click.self="emit('close')">
      <div
        class="mortix-modal-panel admin-modal-panel"
        role="dialog"
        aria-modal="true"
        aria-label="管理中心"
      >
        <div class="mortix-modal-topbar">
          <div class="mortix-modal-heading">
            <span class="mortix-modal-title">管理中心</span>
            <p class="mortix-modal-sub">账号管理、应用分发、权限授权与系统设置。</p>
          </div>
          <button
            id="btn-close-admin"
            type="button"
            class="mortix-modal-close"
            aria-label="关闭管理中心"
            @click="emit('close')"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              width="14"
              height="14"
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
        <div class="mortix-modal-body admin-modal-body">
          <AdminView
            embedded
            @require-login="emit('requireLogin')"
            @logout="emit('logout')"
          />
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.admin-modal-panel {
  width: min(1240px, 100%);
}

.admin-modal-body {
  width: 100%;
  max-width: 1200px;
  margin: 0 auto;
  padding: 20px max(20px, env(safe-area-inset-right, 0px))
    calc(28px + env(safe-area-inset-bottom, 0px)) max(20px, env(safe-area-inset-left, 0px));
}

@media (max-width: 640px) {
  .admin-modal-body {
    padding: 16px max(14px, env(safe-area-inset-right, 0px)) 24px
      max(14px, env(safe-area-inset-left, 0px));
  }
}
</style>
