<template>
  <div class="captions" data-testid="live-captions" role="log" aria-label="本机实时字幕" aria-relevant="additions text">
    <article v-for="row in rows" :key="row.id" :class="{ draft: row.partial }">
      <header>{{ row.speaker }} <span>{{ row.partial ? '临时字幕' : '原文已定稿' }}</span></header>
      <p dir="auto">{{ row.text }}</p>
      <p v-if="row.translation?.text" class="translated" :lang="row.translation.target">
        {{ row.translation.text }}
      </p>
      <small v-if="row.translation?.alerts?.length">请复核 · {{ row.translation.alerts.join('、') }}</small>
      <small v-else-if="row.translation?.failed">暂未译出，已保留原文</small>
    </article>
  </div>
</template>

<script setup>
defineProps({ rows: { type: Array, required: true } })
</script>

<style scoped>
.captions { overflow-wrap:anywhere; text-align:left; font-size:15px; line-height:1.45 }
article + article { margin-top:10px; padding-top:8px; border-top:1px solid #828b993d }
header { display:flex; gap:8px; font-size:12px; font-weight:600; opacity:.82 }
header span { margin-left:auto; flex:none; font-weight:400 }
p { margin:3px 0 0; white-space:pre-line }
.translated { font-weight:650 }
small { display:block; margin-top:4px; font-weight:600; font-size:12px; color:var(--caption-warning, var(--text-2)) }
.draft header::before { content:""; align-self:center; width:6px; height:6px; border-radius:50%; background:currentColor }
</style>
