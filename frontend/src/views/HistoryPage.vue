<template>
  <div class="hist">
    <header class="topbar">
      <router-link to="/" class="wordmark">FLOW<span class="wordmark-dot">·</span><span class="wordmark-sub">会议</span></router-link>
      <nav class="nav">
        <router-link to="/" class="login-link">返回</router-link>
        <button class="login-link as-btn" @click="logout">退出</button>
      </nav>
    </header>

    <main class="sheet">
      <div class="onair-line"><span class="onair-dot"></span><span class="onair-text">HISTORY</span></div>
      <h1>我的会议</h1>
      <p class="sub">这里列出你主持、参加过的会议和已接受的预定会议。</p>

      <section v-if="books.length" class="archive">
        <h2>本机随记</h2>
        <small>保存在此设备，清除应用或网站数据前请导出 Markdown。</small>
        <template v-for="item in books" :key="item.key">
          <div class="entry">
            <div><strong>{{ item.name }}</strong><small>{{ formatRoomId(item.room) }} · {{ new Date(item.updated).toLocaleString() }} · {{ item.shots.length }} 张图</small></div>
            <button class="chip on" @click="opened = opened === item.key ? '' : item.key">{{ opened === item.key ? '收起' : '查看随记' }}</button>
          </div>
          <Notebook v-if="opened === item.key" visible :account="auth.userId" :room="item.room" :name="item.name" @deleted="opened = ''" />
        </template>
      </section>
      <section v-if="docs.length" class="archive">
        <h2>本机逐字稿</h2>
        <small>仅保存在此设备，清除应用或网站数据前请导出。</small>
        <div v-for="doc in docs" :key="doc.key" class="entry">
          <div><strong>{{ doc.name }}</strong><small>{{ formatRoomId(doc.room) }} · {{ new Date(doc.started).toLocaleString() }} · {{ inProgress(doc.key) ? '整理中' : doc.rows.filter(r=>r.kind==='segment').length + ' 句' }}</small></div>
          <button class="chip on" @click="selected = doc.key">查看逐字稿</button>
        </div>
        <TranscriptViewer v-if="chosen" :key="chosen.key" :doc="chosen" :pending="inProgress(chosen.key)" @close="selected = ''" />
      </section>
      <div class="filters">
        <button class="chip" :class="{ on: status === null }" @click="setStatus(null)">全部</button>
        <button class="chip" :class="{ on: status === 2 }" @click="setStatus(2)">已预定</button>
        <button class="chip" :class="{ on: status === 1 }" @click="setStatus(1)">进行中</button>
        <button class="chip" :class="{ on: status === 0 }" @click="setStatus(0)">已结束</button>
        <button class="chip" @click="toggleSort">{{ sort === 'desc' ? '最新在前' : '最早在前' }}</button>
      </div>

      <p v-if="error" class="err">{{ error }}</p>
      <p v-else-if="!loading && items.length === 0" class="empty">还没有会议记录</p>

      <button
        v-for="item in items"
        :key="item.roomId"
        class="row"
        :class="{ dead: item.status === 0 }"
        :disabled="item.status === 0"
        @click="open(item)"
      >
        <span class="rid">{{ formatRoomId(item.roomId) }}</span>
        <span class="name">{{ item.roomName }}<small v-if="item.scheduledAt">{{ formatSchedule(item.scheduledAt) }}</small></span>
        <span class="meta">{{ item.host ? '主持' : '参加' }}<template v-if="item.startTime"> · {{ item.participantCount }} 人</template></span>
        <span class="meta">{{ item.status === 2 ? '' : formatDuration(item.myDurationSeconds) }}</span>
        <span class="st" :class="item.status === 2 ? 'scheduled' : item.status === 1 ? 'live' : 'off'">{{ meetingStatus(item, now) }}</span>
      </button>

      <div v-if="total > size" class="pager">
        <button class="chip" :disabled="page <= 1" @click="turn(-1)">上一页</button>
        <span class="meta">{{ page }} / {{ pages }}</span>
        <button class="chip" :disabled="page >= pages" @click="turn(1)">下一页</button>
      </div>
    </main>
  </div>
</template>

<script setup>
import { usePageFailure } from '@/utils/failure'
import Notebook from '@/notebook/Notebook.vue'
import { listBooks } from '@/notebook/book'
import TranscriptViewer from '@/components/TranscriptViewer.vue'
import { getTranscripts, inProgress } from '@/captions/archive'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { formatSchedule, meetingStatus } from '@/utils/schedule'
import { formatRoomId } from '@/utils/roomId'
import { useAuthStore } from '@/stores/auth'
import { useMeetingStore } from '@/stores/meeting'

const showFailure = usePageFailure()
const router = useRouter()
const auth = useAuthStore()
const meetings = useMeetingStore()

const now = ref(Date.now())
let clock
onMounted(() => {
  clock = setInterval(() => { now.value = Date.now() }, 10000)
  window.addEventListener('flow-schedule-accepted', load)
})
onUnmounted(() => {
  clearInterval(clock)
  window.removeEventListener('flow-schedule-accepted', load)
})
const items = ref([])
const total = ref(0)
const page = ref(1)
const size = 10
const status = ref(null)
const sort = ref('desc')
const loading = ref(false)
const error = ref('')
const pages = computed(() => Math.max(1, Math.ceil(total.value / size)))

const books = ref([]), opened = ref('')
let reading = 0
async function refreshBooks() {
  const generation = ++reading
  const account = auth.userId
  const result = await listBooks(account).catch(() => [])
  if (generation === reading && auth.userId === account) books.value = result
}
onMounted(() => {
  window.addEventListener('flow-notebooks',refreshBooks)
  void refreshBooks()
})
onUnmounted(() => window.removeEventListener('flow-notebooks',refreshBooks))

const docs = ref([])
const selected = ref('')
const chosen = computed(() => docs.value.find(doc => doc.key === selected.value))
let epoch = 0
async function refreshDocs() {
  const n = ++epoch
  const items = await getTranscripts(auth.userId)
  if (n === epoch) docs.value = items
}
onMounted(() => {
  window.addEventListener('flow-transcripts', refreshDocs)
  void refreshDocs()
  void load()
})
onUnmounted(() => window.removeEventListener('flow-transcripts', refreshDocs))

async function load() {
  loading.value = true
  error.value = ''
  try {
    const result = await meetings.getMyMeetings(page.value, size, status.value, sort.value)
    items.value = result.items || []
    total.value = result.total || 0
  } catch (e) {
    if (!showFailure(e)) error.value = e.message || '加载失败'
  } finally {
    loading.value = false
  }
}

function setStatus(next) {
  status.value = next
  page.value = 1
  load()
}

function toggleSort() {
  sort.value = sort.value === 'desc' ? 'asc' : 'desc'
  page.value = 1
  load()
}

function turn(delta) {
  page.value += delta
  load()
}

function open(item) {
  if (item.status === 1 || item.status === 2) router.push(`/meeting/${item.roomId}`)
}

function formatDuration(seconds) {
  if (seconds == null) return '—'
  const value = Number(seconds)
  if (!Number.isFinite(value) || value < 0) return '—'
  const minutes = Math.floor(value / 60)
  const rest = value % 60
  return `${minutes} 分 ${rest} 秒`
}

async function logout() {
  await auth.logout()
  router.push('/')
}
</script>

<style scoped>
.archive { background:var(--ink-2); border-radius:16px; padding:18px; margin:0 0 24px; border:1px solid var(--line) }
.archive h2 { font-size:18px }
.archive small { display:block; color:var(--text-2); font-size:13px; margin-top:6px }
.entry { margin-top:14px; padding-top:14px; border-top:1px solid var(--line); display:flex; align-items:center; justify-content:space-between; gap:10px; overflow-wrap:anywhere }
.entry button { flex:none; min-height:44px }

.hist {
  min-height: 100vh;
  background:
    radial-gradient(900px 420px at 85% -10%, rgba(37, 99, 235, 0.06), transparent 60%),
    var(--ink-1);
  color: var(--text-1);
}
.topbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 22px 34px;
}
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
.nav { display: flex; gap: 12px; align-items: center; }
.login-link { font-size: 13px; color: var(--text-2); text-decoration: none; background: none; }
.as-btn { border: 1px solid var(--line); border-radius: var(--radius-s); padding: 5px 12px; cursor: pointer; }
.sheet { max-width: 880px; margin: 0 auto; padding: 12px 24px 48px; }
.onair-line { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.onair-text { font-family: var(--font-mono); font-size: 11px; letter-spacing: 0.3em; color: var(--signal); }
h1 { font-family: var(--font-display); font-size: 40px; font-weight: 650; letter-spacing: 0.04em; }
.sub { margin: 8px 0 22px; color: var(--text-2); font-size: 14px; }
.filters { display: flex; gap: 8px; margin-bottom: 16px; flex-wrap: wrap; }
.chip {
  border: 1px solid var(--line);
  background: transparent;
  color: var(--text-2);
  border-radius: 999px;
  padding: 6px 12px;
  cursor: pointer;
  font-size: 13px;
}
.chip.on { color: var(--signal); border-color: var(--signal); }
.chip:disabled { opacity: 0.4; cursor: default; }
.row {
  width: 100%;
  display: grid;
  grid-template-columns: 120px 1fr auto auto auto;
  gap: 12px;
  align-items: center;
  text-align: left;
  padding: 12px 16px;
  margin-bottom: 8px;
  border: 1px solid var(--line-soft);
  border-radius: var(--radius-m);
  background: rgba(255, 255, 255, 0.6);
  color: inherit;
  cursor: pointer;
}
.row.dead { opacity: 0.55; cursor: default; }
.rid { font-family: var(--font-mono); color: var(--text-2); font-size: 13px; }
.name { font-size: 14px; overflow-wrap: anywhere; }
.name small { display: block; margin-top: 4px; font-size: 12px; color: var(--text-2); }
.st.scheduled { color: var(--signal); }
.meta { font-size: 12px; color: var(--text-3); }
.st { font-size: 12px; }
.st.live { color: var(--green); }
.st.off { color: var(--text-3); }
.empty, .err { color: var(--text-2); margin: 18px 0; }
.err { color: var(--amber); }
.pager { display: flex; gap: 12px; align-items: center; margin-top: 16px; }
@media (max-width: 720px) {
  .row { grid-template-columns: 1fr 1fr; }
}
</style>
