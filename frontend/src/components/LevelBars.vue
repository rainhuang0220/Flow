<template>
  <!-- 说话电平柱：三根柱随 RMS 电平起伏，muted/无声时回落到基线灰 -->
  <span class="lv" :class="{ live: level > 0.03 }" aria-hidden="true">
    <i
      v-for="(k, i) in [0.55, 1, 0.72]"
      :key="i"
      :style="{ transform: `scaleY(${(0.22 + Math.min(1, level) * k * 0.78).toFixed(3)})` }"
    ></i>
  </span>
</template>

<script setup>
defineProps({
  level: { type: Number, default: 0 }
})
</script>

<style scoped>
.lv {
  display: inline-flex;
  align-items: flex-end;
  gap: 2.5px;
  height: 14px;
  margin-left: 6px;
  vertical-align: baseline;
}
.lv i {
  width: 3.5px;
  height: 14px;
  border-radius: 2px;
  background: var(--text-3);
  transform-origin: bottom;
  transition: transform 0.08s linear;
}
.lv.live i { background: var(--green); }
</style>
