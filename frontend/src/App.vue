<template>
  <div id="app">
    <router-view />
    <FeedbackHost />
  </div>
</template>

<script setup>
import FeedbackHost from '@/components/FeedbackHost.vue'
</script>

<style>
* {
  margin: 0;
  padding: 0;
  box-sizing: border-box;
}

html, body, #app {
  width: 100%;
  height: 100%;
}

#app {
  background: var(--ink-1);
}
</style>
