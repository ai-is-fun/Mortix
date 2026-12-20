<script setup lang="ts">
import { computed, ref, watch } from 'vue'

const props = withDefaults(
  defineProps<{
    src?: string
    name: string
    themeColor?: string
    size?: number
  }>(),
  {
    src: undefined,
    themeColor: '#18181b',
    size: 48,
  },
)

const failed = ref(false)

watch(
  () => props.src,
  () => {
    failed.value = false
  },
)

const initial = computed(() => {
  const clean = props.name.trim()
  return clean ? clean.slice(0, 1).toUpperCase() : 'M'
})

const styleObj = computed(() => ({
  width: `${props.size}px`,
  height: `${props.size}px`,
  borderRadius: `${Math.round(props.size * 0.24)}px`,
  backgroundColor: props.themeColor || '#18181b',
  fontSize: `${Math.round(props.size * 0.44)}px`,
}))
</script>

<template>
  <div class="app-icon" :style="styleObj">
    <img
      v-if="src && !failed"
      :src="src"
      :alt="name"
      class="app-icon-img"
      draggable="false"
      @error="failed = true"
    />
    <span v-else class="app-icon-fallback">{{ initial }}</span>
  </div>
</template>

<style scoped>
.app-icon {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  flex-shrink: 0;
  color: #ffffff;
  font-weight: 650;
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.08);
}

.app-icon-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.app-icon-fallback {
  line-height: 1;
  user-select: none;
}
</style>
