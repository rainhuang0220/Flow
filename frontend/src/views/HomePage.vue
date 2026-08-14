<template>
  <div class="home grain">
    <header class="topbar rise rise-1">
      <div class="wordmark">FLOW<span class="wordmark-dot">·</span><span class="wordmark-sub">会议</span></div>
      <router-link to="/login" class="login-link">登录<span class="login-hint">（可选，解锁转写与存档）</span></router-link>
    </header>

    <main class="stage">
      <div class="hero rise rise-1">
        <div class="onair-line"><span class="onair-dot"></span><span class="onair-text">READY</span></div>
        <h1 class="headline">让想法流动起来</h1>
        <p class="subline">打开浏览器就开会。免登录，输入会议号即可加入。</p>
      </div>

      <div class="panel rise rise-2">
        <label class="field">
          <span class="field-label">会议号</span>
          <input
            v-model="joinForm.roomId"
            class="fi fi-mono"
            placeholder="请输入会议号"
            @keyup.enter="quickJoin"
          />
        </label>
        <label class="field">
          <span class="field-label">你的称呼</span>
          <input
            v-model="joinForm.displayName"
            class="fi"
            placeholder="请输入您的名称"
            @keyup.enter="quickJoin"
          />
        </label>
        <div class="actions">
          <button class="btn btn-primary" :disabled="!joinForm.roomId.trim() || joining" @click="quickJoin">
            <span v-if="joining" class="spinner"></span>{{ joining ? '接入中…' : '加入会议' }}
          </button>
          <button class="btn btn-ghost" :disabled="creating || joining" @click="quickCreate">
            创建新会议
          </button>
        </div>
      </div>

      <div v-if="recentRooms.length > 0" class="recent rise rise-3">
        <h2 class="recent-title">最近的会议</h2>
        <div
          v-for="r in recentRooms"
          :key="r.roomId"
          class="recent-row"
          :class="{ dead: r.status !== 1 }"
          @click="r.status === 1 && joinById(r.roomId)"
        >
          <span class="recent-id">{{ r.roomId }}</span>
          <span class="recent-name">{{ r.roomName }}</span>
          <span class="recent-status" :class="r.status === 1 ? 'live' : 'off'">
            {{ r.status === 1 ? '进行中' : '已结束' }}
          </span>
        </div>
      </div>

      <p class="foot rise rise-3">无需下载，无需账号 —— 声音与想法，即点即通</p>
    </main>

    <!-- 登录用户的创建会议对话框（带密码/人数） -->
    <el-dialog v-model="showCreateDialog" title="创建会议" width="400px">
      <el-form :model="createForm" label-width="80px">
        <el-form-item label="会议名称">
          <el-input v-model="createForm.roomName" placeholder="请输入会议名称" />
        </el-form-item>
        <el-form-item label="会议密码">
          <el-input v-model="createForm.password" type="password" placeholder="可选" show-password />
        </el-form-item>
        <el-form-item label="最大人数">
          <el-input-number v-model="createForm.maxParticipants" :min="2" :max="200" :step="10" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showCreateDialog = false">取消</el-button>
        <el-button type="primary" @click="createMeetingBackend" :loading="creating">创建</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { useMeetingStore } from '@/stores/meeting'
import { useAuthStore } from '@/stores/auth'

const router = useRouter()
const meetingStore = useMeetingStore()
const authStore = useAuthStore()

const showCreateDialog = ref(false)
const creating = ref(false)
const joining = ref(false)
const recentRooms = ref([])

const joinForm = ref({
  roomId: '',
  displayName: authStore.displayName || ''
})

const createForm = ref({
  roomName: '',
  password: '',
  maxParticipants: 50
})

onMounted(async () => {
  authStore.initAuth()
  if (authStore.isLoggedIn) {
    try {
      recentRooms.value = await meetingStore.getRecentRooms()
    } catch (e) {
      console.error('Failed to load recent rooms:', e)
    }
  }
})

// 主通路：未登录 → 免登录直连 SFU；已登录 → backend 校验后进入
async function quickJoin() {
  const id = joinForm.value.roomId.trim()
  if (!id) {
    ElMessage.warning('请输入会议号')
    return
  }
  const name = joinForm.value.displayName.trim() || displayNameOrDefault()

  joining.value = true
  try {
    if (!authStore.isLoggedIn) {
      router.push(`/meeting/${id}?guest=1&name=${encodeURIComponent(name)}`)
      return
    }
    const room = await meetingStore.getRoom(id)
    if (room.status !== 1) {
      ElMessage.error('会议已结束')
      return
    }
    router.push(`/meeting/${id}`)
  } catch (e) {
    ElMessage.error(e.message || '加入会议失败')
  } finally {
    joining.value = false
  }
}

function quickCreate() {
  if (!authStore.isLoggedIn) {
    const id = genRoomId()
    const name = joinForm.value.displayName.trim() || displayNameOrDefault()
    router.push(`/meeting/${id}?guest=1&name=${encodeURIComponent(name)}`)
    return
  }
  showCreateDialog.value = true
}

async function createMeetingBackend() {
  if (!createForm.value.roomName.trim()) {
    ElMessage.warning('请输入会议名称')
    return
  }
  creating.value = true
  try {
    const room = await meetingStore.createRoom(
      createForm.value.roomName,
      createForm.value.password,
      createForm.value.maxParticipants
    )
    ElMessage.success('会议创建成功')
    showCreateDialog.value = false
    router.push(`/meeting/${room.roomId}`)
  } catch (e) {
    ElMessage.error(e.message || '创建会议失败')
  } finally {
    creating.value = false
  }
}

function joinById(roomId) {
  router.push(`/meeting/${roomId}`)
}

function genRoomId() {
  return Math.random().toString(36).slice(2, 10)
}

function displayNameOrDefault() {
  return authStore.displayName || `用户${Math.floor(Math.random() * 1000)}`
}
</script>

<style scoped>
.home {
  min-height: 100vh;
  background:
    radial-gradient(1000px 500px at 75% -10%, rgba(255, 59, 48, 0.07), transparent 60%),
    radial-gradient(800px 500px at 10% 110%, rgba(48, 209, 88, 0.05), transparent 60%),
    var(--ink-1);
  display: flex;
  flex-direction: column;
  position: relative;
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
}
.wordmark-dot { color: var(--signal); margin: 0 2px; }
.wordmark-sub {
  font-size: 13px;
  letter-spacing: 0.35em;
  color: var(--text-2);
  font-weight: 500;
}

.login-link {
  font-size: 13px;
  color: var(--text-2);
  text-decoration: none;
  transition: color 0.2s;
}
.login-link:hover { color: var(--text-1); }
.login-hint { color: var(--text-3); }

.stage {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 20px 24px 60px;
  position: relative;
  z-index: 1;
}

.onair-line {
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: center;
  margin-bottom: 18px;
}
.onair-text {
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.3em;
  color: var(--signal);
}

.headline {
  font-family: var(--font-display);
  font-size: 52px;
  font-weight: 700;
  letter-spacing: 0.02em;
  text-align: center;
}

.subline {
  margin-top: 14px;
  color: var(--text-2);
  font-size: 15px;
  text-align: center;
}

.panel {
  margin-top: 44px;
  width: 420px;
  max-width: 92vw;
  background: rgba(23, 28, 39, 0.72);
  border: 1px solid var(--line);
  border-radius: var(--radius-l);
  padding: 26px 26px 22px;
  backdrop-filter: blur(14px);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.4);
}

.field { display: block; margin-bottom: 16px; }
.field-label {
  display: block;
  font-size: 12px;
  color: var(--text-3);
  margin-bottom: 7px;
  letter-spacing: 0.08em;
}

.fi {
  width: 100%;
  background: var(--ink-1);
  border: 1px solid var(--line);
  border-radius: var(--radius-s);
  color: var(--text-1);
  padding: 12px 14px;
  font-size: 15px;
  font-family: var(--font-body);
  outline: none;
  transition: border-color 0.2s, box-shadow 0.2s;
}
.fi-mono { font-family: var(--font-mono); letter-spacing: 0.12em; }
.fi::placeholder { color: var(--text-3); }
.fi:focus {
  border-color: var(--signal);
  box-shadow: 0 0 0 3px var(--signal-soft);
}

.actions { display: flex; gap: 12px; margin-top: 4px; }

.btn {
  flex: 1;
  border: none;
  border-radius: var(--radius-s);
  padding: 13px 0;
  font-size: 15px;
  font-weight: 600;
  font-family: var(--font-body);
  cursor: pointer;
  transition: transform 0.15s, box-shadow 0.2s, background 0.2s, color 0.2s;
}
.btn:disabled { opacity: 0.4; cursor: not-allowed; }
.btn-primary {
  background: var(--signal);
  color: #fff;
}
.btn-primary:not(:disabled):hover {
  background: #ff5147;
  box-shadow: 0 8px 24px rgba(255, 59, 48, 0.35);
  transform: translateY(-1px);
}
.btn-ghost {
  background: transparent;
  color: var(--text-2);
  border: 1px solid var(--line);
}
.btn-ghost:not(:disabled):hover {
  color: var(--text-1);
  border-color: var(--text-3);
}

.spinner {
  display: inline-block;
  width: 13px;
  height: 13px;
  margin-right: 7px;
  border: 2px solid rgba(255, 255, 255, 0.35);
  border-top-color: #fff;
  border-radius: 50%;
  vertical-align: -2px;
  animation: spin 0.7s linear infinite;
}
@keyframes spin {
  to { transform: rotate(360deg); }
}

.recent {
  margin-top: 36px;
  width: 560px;
  max-width: 94vw;
}
.recent-title {
  font-size: 13px;
  color: var(--text-3);
  font-weight: 500;
  letter-spacing: 0.1em;
  margin-bottom: 10px;
}
.recent-row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px 16px;
  border: 1px solid var(--line-soft);
  border-radius: var(--radius-m);
  margin-bottom: 8px;
  cursor: pointer;
  transition: background 0.2s, border-color 0.2s;
}
.recent-row:hover { background: var(--ink-2); border-color: var(--line); }
.recent-row.dead { opacity: 0.45; cursor: default; }
.recent-id { font-family: var(--font-mono); color: var(--text-2); font-size: 13px; }
.recent-name { flex: 1; font-size: 14px; }
.recent-status { font-size: 12px; }
.recent-status.live { color: var(--green); }
.recent-status.off { color: var(--text-3); }

.foot {
  margin-top: 46px;
  color: var(--text-3);
  font-size: 12.5px;
  letter-spacing: 0.06em;
}

@media (max-width: 560px) {
  .headline { font-size: 34px; }
  .actions { flex-direction: column; }
}
</style>
