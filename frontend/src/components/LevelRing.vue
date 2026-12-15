<template>
  <span class="level-ring" aria-hidden="true">
    <svg viewBox="0 0 16 16" width="14" height="14" focusable="false">
      <circle
        cx="8"
        cy="8"
        r="6"
        fill="none"
        stroke="#c5ccd4"
        stroke-width="1.75"
        stroke-linecap="butt"
      />
      <circle
        v-if="ring.dash > 0"
        class="arc"
        cx="8"
        cy="8"
        r="6"
        fill="none"
        stroke="var(--blue)"
        stroke-width="1.75"
        stroke-linecap="butt"
        :stroke-dasharray="`${ring.dash} ${ring.circumference}`"
        transform="rotate(-90 8 8)"
      />
    </svg>
  </span>
</template>

<script setup>
import { computed } from 'vue'
import { levelRingGeometry } from '@/utils/level-ring'

const props = defineProps({
  level: { type: Number, default: 0 }
})
const ring = computed(() => levelRingGeometry(props.level))
</script>

<style scoped>
.level-ring { display: inline-flex; flex: none; }
.level-ring svg { display: block; }
</style>
