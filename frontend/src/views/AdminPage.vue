<template>
  <div class="admin">
    <header class="topbar">
      <router-link to="/" class="wordmark">FLOW<span class="wordmark-dot">·</span><span class="wordmark-sub">会议</span></router-link>
      <router-link to="/" class="login-link">返回</router-link>
    </header>

    <main class="sheet">
      <div class="onair-line"><span class="onair-dot"></span><span class="onair-text">ADMIN</span></div>
      <h1>运行状态</h1>
      <p v-if="auth.role !== 'ADMIN'" class="err">没有权限。系统管理员和会议主持人不是同一个角色。</p>
      <template v-else>
        <p class="sub">这里只有服务健康和操作审计。管理员看不到私密会议内容和主持人统计。</p>
        <p v-if="error" class="err">{{ error }}</p>
        <section v-if="health" class="cards">
          <article class="card"><span>Spring</span><strong>{{ health.spring }}</strong></article>
          <article class="card"><span>数据库</span><strong>{{ health.database }}</strong><em>{{ health.databaseName }}</em></article>
          <article class="card">
            <span>SFU</span>
            <strong>{{ health.sfu }}</strong>
            <em v-if="health.sfu === 'ok'">{{ health.sfuRooms }} 房间 / {{ health.sfuPeers }} 人</em>
            <em v-else>未连通，不显示人数</em>
          </article>
          <article class="card">
            <span>上次对账</span>
            <strong v-if="health.lastReconcile">结束 {{ health.lastReconcile.ended }} / 跳过失联 {{ health.lastReconcile.skippedUnreachable }}</strong>
            <strong v-else>还没有跑过</strong>
          </article>
        </section>
        <div class="actions">
          <button class="chip" :disabled="busy" @click="load">刷新</button>
          <button class="chip" :disabled="busy" @click="runReconcile">立即对账</button>
        </div>
        <p v-if="reconcileNote" class="sub">{{ reconcileNote }}</p>

        <h2>审计</h2>
        <p v-if="audit.length === 0" class="empty">没有审计记录</p>
        <div v-for="event in audit" :key="event.id" class="row">
          <span class="rid">{{ event.action }}</span>
          <span>{{ event.roomCode || '—' }}</span>
          <span class="meta">{{ event.detail || '—' }}</span>
          <span class="meta">{{ event.createdAt || '' }}</span>
        </div>
        <div v-if="auditTotal > auditSize" class="pager">
          <button class="chip" :disabled="auditPage <= 1" @click="turn(-1)">上一页</button>
          <span class="meta">{{ auditPage }} / {{ auditPages }}</span>
          <button class="chip" :disabled="auditPage >= auditPages" @click="turn(1)">下一页</button>
        </div>
      </template>
    </main>
  </div>
</template>

<script setup>
import { usePageFailure } from '@/utils/failure'
import { computed, onMounted, ref } from 'vue'
import { api, useAuthStore } from '@/stores/auth'

const showFailure = usePageFailure()
const auth = useAuthStore()
const health = ref(null)
const audit = ref([])
const auditTotal = ref(0)
const auditPage = ref(1)
const auditSize = 20
const error = ref('')
const reconcileNote = ref('')
const busy = ref(false)
const auditPages = computed(() => Math.max(1, Math.ceil(auditTotal.value / auditSize)))

onMounted(() => {
  if (auth.role === 'ADMIN') load()
  else showFailure(403)
})

async function load() {
  busy.value = true
  error.value = ''
  try {
    const healthRes = await api.get('/admin/health')
    health.value = healthRes.data.data
    const auditRes = await api.get('/admin/audit', { params: { page: auditPage.value, size: auditSize } })
    audit.value = auditRes.data.data.items || []
    auditTotal.value = auditRes.data.data.total || 0
  } catch (e) {
    if (!showFailure(e)) error.value = e.message || '加载失败'
  } finally {
    busy.value = false
  }
}

async function runReconcile() {
  busy.value = true
  reconcileNote.value = ''
  try {
    const res = await api.post('/admin/reconcile')
    const report = res.data.data
    reconcileNote.value = `检查 ${report.checked}，结束 ${report.ended}，失联跳过 ${report.skippedUnreachable}，漂移 ${report.drift}`
    await load()
  } catch (e) {
    error.value = e.message || '对账失败'
  } finally {
    busy.value = false
  }
}

function turn(delta) {
  auditPage.value += delta
  load()
}
</script>

<style scoped>
.admin {
  min-height: 100vh;
  background:
    radial-gradient(900px 420px at 85% -10%, rgba(37, 99, 235, 0.06), transparent 60%),
    var(--ink-1);
  color: var(--text-1);
}
.topbar { display: flex; justify-content: space-between; align-items: center; padding: 22px 34px; }
.wordmark {
  font-family: var(--font-display);
  font-weight: 700;
  font-size: 20px;
  letter-spacing: 0.22em;
  text-decoration: none;
  color: inherit;
}
.wordmark-dot { color: var(--signal); }
.wordmark-sub { font-size: 13px; letter-spacing: 0.35em; color: var(--text-2); font-weight: 500; }
.login-link { font-size: 13px; color: var(--text-2); text-decoration: none; }
.sheet { max-width: 880px; margin: 0 auto; padding: 12px 24px 48px; }
.onair-line { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.onair-text { font-family: var(--font-mono); font-size: 11px; letter-spacing: 0.3em; color: var(--signal); }
h1, h2 { font-family: var(--font-display); font-weight: 650; letter-spacing: 0.04em; }
h1 { font-size: 40px; }
h2 { font-size: 18px; margin: 28px 0 12px; }
.sub, .empty { color: var(--text-2); font-size: 14px; }
.err { color: var(--amber); }
.cards { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin: 18px 0; }
.card {
  border: 1px solid var(--line-soft);
  border-radius: var(--radius-m);
  padding: 14px 16px;
  background: rgba(255, 255, 255, 0.6);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.card span, .card em, .meta { color: var(--text-3); font-size: 12px; font-style: normal; }
.card strong { font-size: 16px; font-weight: 600; }
.actions, .pager { display: flex; gap: 8px; align-items: center; }
.chip {
  border: 1px solid var(--line);
  background: transparent;
  color: var(--text-2);
  border-radius: 999px;
  padding: 6px 12px;
  cursor: pointer;
}
.chip:disabled { opacity: 0.4; }
.row {
  display: grid;
  grid-template-columns: 180px 120px 1fr auto;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--line-soft);
  font-size: 13px;
}
.rid { font-family: var(--font-mono); }
@media (max-width: 720px) {
  .cards, .row { grid-template-columns: 1fr; }
}
</style>
