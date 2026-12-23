<template>
  <Teleport to="body">
    <dialog ref="dialog" class="install" aria-labelledby="install-title" data-testid="install-dialog"
      @click.self="close" @cancel.prevent="close">
      <div class="sheet">
        <header>
          <h2 id="install-title">安装 Flow<span>.</span></h2>
          <button type="button" aria-label="关闭安装窗口" @click="close">
            <svg viewBox="0 0 20 20" width="18" height="18" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M4 4l12 12M16 4 4 16"/></svg>
          </button>
        </header>
        <p class="intro">开发版 · 连接 flow.plainlist.space</p>
        <ul>
          <li v-for="item in platforms" :key="item.name">
            <svg class="platform" width="25" height="25" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path :d="item.icon"/></svg>
            <div class="info">
              <div class="name">
                <h3>{{ item.name }}</h3>
                <select v-if="item.builds.length > 1" v-model="item.index" :aria-label="item.name + ' 芯片架构'">
                  <option v-for="(build, index) in item.builds" :key="build.file" :value="index">{{ build.arch }}</option>
                </select>
                <span v-else-if="item.current && item.name !== 'Android'">{{ item.current.arch }}</span>
              </div>
              <p>{{ item.note }}</p>
            </div>
            <a v-if="item.current" class="download" :class="{ primary: item.name === currentOS }"
              :href="'/downloads/' + item.current.file" :download="item.current.file"
              :aria-label="'下载 ' + item.name + ' ' + item.current.arch">
              <span>下载 {{ item.current.file.split('.').pop().toUpperCase() }}</span>
              <small>{{ sizeLabel(item.current.size) }}</small>
            </a>
            <a v-else class="download" :href="item.fallback" rel="noopener noreferrer" target="_blank">下载页 ↗</a>
          </li>
        </ul>
        <details v-if="installers.length">
          <summary>安装说明与 SHA-256 校验</summary>
          <section v-for="item in platforms.filter(p => p.current)" :key="item.name">
            <h4>{{ item.name }} {{ item.current.arch }} · {{ item.version }}</h4>
            <p>{{ item.guide }}</p>
            <code>{{ item.current.sha256 }}</code>
          </section>
        </details>
        <p v-else class="web">你也可以直接使用网页版开会。</p>
      </div>
    </dialog>
  </Teleport>
</template>
<script setup>
import { onMounted, ref } from 'vue'

const emit = defineEmits(['closed'])
const dialog = ref(null)
const installers = import.meta.env.FLOW_INSTALLERS
const ua = navigator.userAgent
const currentOS = /Android/i.test(ua) ? 'Android' : /Windows/i.test(ua) ? 'Windows'
  : /Macintosh/.test(ua) && navigator.maxTouchPoints < 2 ? 'macOS' : ''

const platforms = ref([
  {
    name: 'macOS', version: '0.1.0-dev', note: 'macOS 14+ · 未公证',
    guide: '打开磁盘映像，将 Flow 拖入「应用程序」。仅有临时签名，系统可能阻止打开。共享屏幕请使用网页版。',
    icon: 'M17 1c.1 2.6-1.9 5-4.6 5 0-2.4 2-4.8 4.6-5ZM20.7 8.4c-4.5 2.9-3.5 8 .5 9.4-1.1 2.2-2.7 5.1-4.8 5.1-1.5 0-2.1-.9-4-.9s-2.6.9-4 .9C5.3 22.9 2.3 16.7 2.3 13 2.3 8.5 5 6.2 8 6.2c1.8 0 3.1 1.1 4.3 1.1s2.9-1.3 5-1.1c1.4.1 2.6.8 3.4 2.2Z'
  },
  {
    name: 'Windows', version: '0.1.0-dev', note: '需 WebView2 · 未签名',
    guide: '完整解压 ZIP，双击 Install.cmd。安装后按窗口提示的路径打开 Flow.exe。',
    icon: 'M2 4.5 10.5 3.3V11H2zM12 3l10-1.5V11H12zM2 12.5h8.5v8.1L2 19.4zM12 12.5h10v10L12 21z'
  },
  {
    name: 'Android', version: '0.1.0-dev.7', note: 'Android 10+ · 0.1.0-dev.7',
    guide: '直接覆盖安装，请勿卸载或清除数据。从旧版升级后，在「我的」登录并按需导入本机随记、逐字稿。安装包内含中英字幕模型。',
    icon: 'M6.2 7.2 4.4 4a.55.55 0 1 1 1-.55l1.85 3.25a12 12 0 0 1 9.5 0L18.6 3.45a.55.55 0 1 1 1 .55l-1.8 3.2C21 9 23.3 12.1 23.6 16H.4C.7 12.1 3 9 6.2 7.2Zm.5 3.6a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2Zm10.6 0a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2Z'
  }
].map(item => ({
  ...item, index: 0,
  fallback: item.name === 'Android' ? 'https://github.com/rainhuang0220/Flow/releases/tag/android-0.1.0-dev.7'
    : 'https://github.com/rainhuang0220/Flow/releases/tag/clients-0.1.0-dev',
  builds: installers.filter(build => build.platform === item.name),
  get current() { return this.builds[this.index] }
})))

function sizeLabel(bytes) {
  return bytes < 1048576 ? Math.round(bytes / 1024) + ' KiB' : (bytes / 1048576).toFixed(1) + ' MiB'
}

function close() {
  dialog.value.close()
  emit('closed')
}

onMounted(() => dialog.value.showModal())
</script>
<style scoped>
.install {
  position: fixed; inset: 0; margin: auto; padding: 0; width: min(464px, calc(100% - 28px));
  max-height: calc(100dvh - 32px); overscroll-behavior: contain; border: 1px solid var(--line);
  border-radius: var(--radius-l); color: var(--text-1); background: var(--ink-2);
  box-shadow: 0 24px 80px #0f172a24; font: 14px/1.5 var(--font-body);
}
.install::backdrop { background: #0f172a33; backdrop-filter: blur(5px); }
.sheet { padding: 22px 26px 6px; }
header, .name { display: flex; align-items: center; gap: 10px; }
header { justify-content: space-between; }
h2 { font: 700 26px/1.25 var(--font-display); }
h2 span { color: var(--signal); }
header button {
  display: grid; place-items: center; width: 40px; height: 40px; margin-right: -9px;
  color: var(--text-2); background: transparent; border: 0; border-radius: 50%; cursor: pointer;
}
header button:hover { background: var(--ink-3); }
p, .name span { font-size: 13px; color: var(--text-2); }
.intro { margin: 3px 0 20px; }
ul { border-block: 1px solid var(--line); }
li {
  display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center;
  column-gap: 16px; padding: 17px 0;
}
li + li { border-top: 1px solid var(--line-soft); }
.platform { color: var(--text-1); }
.name { flex-wrap: wrap; gap: 2px 9px; margin-bottom: 3px; }
h3 { font: 650 17px/1.5 var(--font-display); }
select {
  min-height: 28px; max-width: 100%; border: 1px solid var(--line); border-radius: 7px;
  padding: 2px 4px; background: var(--ink-1); color: var(--text-1); cursor: pointer;
  font: 500 12px var(--font-body);
}
select:hover { border-color: var(--signal); }
.download {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  width: 98px; min-height: 50px; border-radius: 11px; text-decoration: none;
  font-size: 13px; font-weight: 600; background: var(--signal-soft); color: var(--signal);
  transition: background .18s, color .18s;
}
.download small { font: 11px/1.5 var(--font-mono); }
.download.primary, .download:hover { color: white; background: var(--signal); }
.download.primary:hover { background: #1d4ed8; }
summary, .web { padding: 15px 0; font-size: 13px; color: var(--text-2); }
summary { cursor: pointer; }
summary:hover { color: var(--signal); }
section { margin-bottom: 16px; }
section p { margin: 5px 0 7px; line-height: 1.65; }
code { display: block; font: 12px/1.6 var(--font-mono); overflow-wrap: anywhere; user-select: all; color: var(--text-2); }
@media (max-width: 450px) {
  .sheet { padding: 15px 17px 4px; }
  .intro { margin-bottom: 14px; }
  li { column-gap: 10px; padding: 14px 0; }
  .platform { width: 21px; }
  .download { width: 83px; }
  h3 { font-size: 16px; }
  .name { gap: 2px 5px; }
  .info p { font-size: 12px; }
}
@media (max-width: 359px) {
  .platform { display: none; }
  li { grid-template-columns: minmax(0, 1fr) auto; }
}
@media (prefers-reduced-motion: no-preference) {
  .install[open] { animation: install-in .24s cubic-bezier(.22, .8, .23, 1); }
  @keyframes install-in { from { opacity: 0; transform: translateY(8px) scale(.98); } }
}
</style>
