<template>
  <div class="selection">
    <span aria-live="polite">已选 {{ selected.length }} / {{ max }} 人</span>
    <button type="button" data-testid="invite-select-all" :disabled="disabled || !names.size || (full && !canClear)"
      @click="toggle">{{ canClear ? '取消全选' : full ? '已达上限' : '全选' }}</button>
  </div>
</template>

<script setup>
import { computed } from 'vue'

const selected = defineModel({ type: Array, required: true })
const props = defineProps({ people: { type: Array, required: true }, max: { type: Number, required: true }, disabled: Boolean })
const names = computed(() => new Set(props.people.map(person => person.username)))
const full = computed(() => selected.value.length >= props.max)
const canClear = computed(() => {
  const count = selected.value.filter(name => names.value.has(name)).length
  return count > 0 && (count === names.value.size || full.value)
})

function toggle() {
  // Keep selections outside the current search, including when clearing results.
  if (canClear.value) {
    selected.value = selected.value.filter(name => !names.value.has(name))
  } else {
    selected.value = [...new Set([...selected.value, ...names.value])].slice(0, props.max)
  }
}
</script>

<style scoped>
.selection { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex: none; white-space: nowrap; }
span { color: var(--text-2); font-size: 12px; font-variant-numeric: tabular-nums; }
button {
  min-height: 32px; min-width: 48px; padding: 0 9px; border: 0; border-radius: var(--radius-s);
  background: var(--signal-soft); color: var(--signal); font: inherit; font-size: 13px; font-weight: 550; cursor: pointer;
}
button:hover:not(:disabled) { background: var(--signal); color: white; }
button:disabled { opacity: .5; cursor: default; }
</style>
