<template>
  <div ref="picker" class="direction">
    <div class="field">
      <label :for="id">翻译方向</label>
      <button
        :id="id" type="button" role="combobox" aria-label="翻译方向"
        :aria-expanded="open" :aria-controls="listId"
        :aria-activedescendant="open ? listId + active : undefined"
        @click="toggle" @keydown="onKeydown"
      >
        {{ options[selected].label }}
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
      </button>
    </div>
    <ul v-show="open" :id="listId" role="listbox" aria-label="翻译方向" @pointerdown.prevent>
      <li
        v-for="(option, index) in options" :id="listId + index" :key="option.value"
        role="option" :aria-selected="index === selected" :class="{ active: index === active }"
        @pointermove="active = index" @click="choose(index)"
      >
        {{ option.label }}
        <svg v-if="index === selected" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="m3 8 3.5 3.5L13 5" />
        </svg>
      </li>
    </ul>
  </div>
</template>

<script setup>
import { computed, ref, useId, watch } from 'vue'

const target = defineModel({ type: String, required: true })
const options = [
  { value: 'auto', label: '中英互译' },
  { value: 'zh', label: '译成中文' },
  { value: 'en', label: '译成英文' }
]
const id = useId()
const listId = id + '-options'
const selected = computed(() => options.findIndex(option => option.value === target.value))
const picker = ref(null)
const open = ref(false)
const active = ref(0)

// Closing on blur would move the caption buttons between pointerdown and click.
watch(open, (visible, _, onCleanup) => {
  if (!visible) return
  function closeOutside(event) {
    if (!picker.value.contains(event.target)) open.value = false
  }
  document.addEventListener('click', closeOutside, true)
  onCleanup(() => document.removeEventListener('click', closeOutside, true))
})

function toggle(event) {
  event.currentTarget.focus({ preventScroll: true })
  active.value = selected.value
  open.value = !open.value
}

function choose(index) {
  target.value = options[index].value
  open.value = false
}

function onKeydown(event) {
  const { key } = event
  if (key === 'Tab') { open.value = false; return }
  if (key === 'Escape' && !open.value) return
  // Keep meeting shortcuts out of the picker while it has focus.
  event.stopPropagation()
  if (!['Escape', 'Enter', ' ', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return
  event.preventDefault()
  if (key === 'Escape') open.value = false
  else if (key === 'Home' || key === 'End') {
    open.value = true
    active.value = key === 'Home' ? 0 : options.length - 1
  } else if (!open.value) toggle(event)
  else if (key === 'Enter' || key === ' ') choose(active.value)
  else {
    const step = key === 'ArrowDown' || key === 'ArrowRight' ? 1 : -1
    active.value = (active.value + step + options.length) % options.length
  }
}
</script>

<style scoped>
.direction { border: 1px solid var(--line); border-radius: var(--radius-m); }
.field, button, li { display: flex; align-items: center; }
label { flex: 1; align-self: stretch; display: flex; align-items: center; padding-left: 14px; cursor: pointer; }
button, li { cursor: pointer; min-height: 44px; font: inherit; color: inherit; }
button { border: none; background: transparent; gap: 10px; padding: 0 14px; border-radius: var(--radius-m); }

button[aria-expanded="true"] { color: var(--signal); }
svg { fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
button svg { transition: transform .15s; }
button[aria-expanded="true"] svg { transform: rotate(180deg); }
ul { border-top: 1px solid var(--line-soft); padding: 4px; }
li { padding: 0 10px; justify-content: space-between; border-radius: var(--radius-s); }
li.active { background: var(--ink-3); }
li[aria-selected="true"] { color: var(--signal); background: var(--signal-soft); font-weight: 600; }
@media (hover: hover) and (pointer: fine) {
  .field:hover { background: var(--ink-1); border-radius: var(--radius-m); }
  li { min-height: 36px; }
}
@media (max-height: 440px) and (min-width: 480px) {
  ul { display: flex; }
  li { flex: 1; }
}
</style>
