<template>
  <div class="home-page">
    <div class="container">
      <div class="header">
        <h1 class="title">腾讯会议</h1>
        <p class="subtitle">简单、高效的在线会议平台</p>
      </div>

      <div class="actions">
        <el-card class="action-card" shadow="hover">
          <div class="action-icon create-icon">
            <el-icon :size="40"><Plus /></el-icon>
          </div>
          <h3>创建会议</h3>
          <p>创建一个新的会议室</p>
          <el-button type="primary" @click="showCreateDialog = true">立即创建</el-button>
        </el-card>

        <el-card class="action-card" shadow="hover">
          <div class="action-icon join-icon">
            <el-icon :size="40"><Enter /></el-icon>
          </div>
          <h3>加入会议</h3>
          <p>输入会议号加入</p>
          <el-input
            v-model="joinRoomId"
            placeholder="请输入会议号"
            @keyup.enter="joinRoom"
          />
          <el-button type="success" @click="joinRoom" :disabled="!joinRoomId">加入</el-button>
        </el-card>
      </div>

      <div class="recent-rooms" v-if="recentRooms.length > 0">
        <h2>最近的会议</h2>
        <el-table :data="recentRooms" style="width: 100%" @row-click="handleRowClick">
          <el-table-column prop="roomId" label="会议号" width="120" />
          <el-table-column prop="roomName" label="会议名称" />
          <el-table-column prop="startTime" label="开始时间" width="180" />
          <el-table-column prop="status" label="状态" width="100">
            <template #default="{ row }">
              <el-tag :type="row.status === 1 ? 'success' : 'info'">
                {{ row.status === 1 ? '进行中' : '已结束' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="120">
            <template #default="{ row }">
              <el-button
                type="primary"
                size="small"
                :disabled="row.status !== 1"
                @click.stop="quickJoin(row.roomId)"
              >
                加入
              </el-button>
            </template>
          </el-table-column>
        </el-table>
      </div>

      <div class="footer">
        <p>无需下载，点击即可开会</p>
      </div>
    </div>

    <!-- 创建会议对话框 -->
    <el-dialog v-model="showCreateDialog" title="创建会议" width="400px">
      <el-form :model="createForm" label-width="80px">
        <el-form-item label="会议名称">
          <el-input v-model="createForm.roomName" placeholder="请输入会议名称" />
        </el-form-item>
        <el-form-item label="会议密码">
          <el-input
            v-model="createForm.password"
            type="password"
            placeholder="可选，不设置则无需密码"
            show-password
          />
        </el-form-item>
        <el-form-item label="最大人数">
          <el-input-number
            v-model="createForm.maxParticipants"
            :min="2"
            :max="200"
            :step="10"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showCreateDialog = false">取消</el-button>
        <el-button type="primary" @click="createMeeting" :loading="creating">
          创建
        </el-button>
      </template>
    </el-dialog>

    <!-- 加入会议对话框 -->
    <el-dialog v-model="showJoinDialog" title="加入会议" width="400px">
      <el-form :model="joinForm" label-width="80px">
        <el-form-item label="会议号">
          <el-input v-model="joinForm.roomId" placeholder="请输入8位会议号" />
        </el-form-item>
        <el-form-item label="您的名称">
          <el-input v-model="joinForm.displayName" placeholder="请输入您的名称" />
        </el-form-item>
        <el-form-item label="会议密码">
          <el-input
            v-model="joinForm.password"
            type="password"
            placeholder="如果会议有密码请输入"
            show-password
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showJoinDialog = false">取消</el-button>
        <el-button type="success" @click="confirmJoin" :loading="joining">加入</el-button>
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
const showJoinDialog = ref(false)
const creating = ref(false)
const joining = ref(false)
const recentRooms = ref([])
const joinRoomId = ref('')

const createForm = ref({
  roomName: '',
  password: '',
  maxParticipants: 50
})

const joinForm = ref({
  roomId: '',
  displayName: authStore.displayName || '',
  password: ''
})

onMounted(async () => {
  authStore.initAuth()
  try {
    recentRooms.value = await meetingStore.getRecentRooms()
  } catch (e) {
    console.error('Failed to load recent rooms:', e)
  }
})

async function createMeeting() {
  if (!createForm.value.roomName.trim()) {
    ElMessage.warning('请输入会议名称')
    return
  }

  creating.value = true
  try {
    if (authStore.isLoggedIn) {
      // 登录用户：走 backend（房间落库、密码、转写等完整功能）
      const room = await meetingStore.createRoom(
        createForm.value.roomName,
        createForm.value.password,
        createForm.value.maxParticipants
      )
      ElMessage.success('会议创建成功')
      showCreateDialog.value = false
      router.push(`/meeting/${room.roomId}`)
    } else {
      // 免登录主通路：会议号即房间标识，SFU 按需自动创建
      const id = genRoomId()
      showCreateDialog.value = false
      router.push(`/meeting/${id}?guest=1&name=${encodeURIComponent(displayNameOrDefault())}`)
    }
  } catch (e) {
    ElMessage.error(e.message || '创建会议失败')
  } finally {
    creating.value = false
  }
}

function joinRoom() {
  if (!joinRoomId.value.trim()) {
    ElMessage.warning('请输入会议号')
    return
  }
  joinForm.value.roomId = joinRoomId.value
  showJoinDialog.value = true
}

async function confirmJoin() {
  if (!joinForm.value.roomId.trim()) {
    ElMessage.warning('请输入会议号')
    return
  }

  joining.value = true
  try {
    if (authStore.isLoggedIn) {
      const room = await meetingStore.getRoom(joinForm.value.roomId)
      if (room.status !== 1) {
        ElMessage.error('会议已结束')
        return
      }
      router.push(`/meeting/${joinForm.value.roomId}`)
    } else {
      // 免登录主通路：直接进房，SFU 按需自动创建/加入
      showJoinDialog.value = false
      router.push(`/meeting/${joinForm.value.roomId.trim()}?guest=1&name=${encodeURIComponent(joinForm.value.displayName.trim() || displayNameOrDefault())}`)
    }
  } catch (e) {
    ElMessage.error(e.message || '加入会议失败')
  } finally {
    joining.value = false
  }
}

function genRoomId() {
  return Math.random().toString(36).slice(2, 10)
}

function displayNameOrDefault() {
  return authStore.displayName || `用户${Math.floor(Math.random() * 1000)}`
}

function quickJoin(roomId) {
  router.push(`/meeting/${roomId}`)
}

function handleRowClick(row) {
  if (row.status === 1) {
    quickJoin(row.roomId)
  }
}
</script>

<style scoped>
.home-page {
  width: 100%;
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
  padding: 40px 20px;
}

.container {
  max-width: 900px;
  width: 100%;
}

.header {
  text-align: center;
  margin-bottom: 60px;
  color: white;
}

.title {
  font-size: 56px;
  font-weight: 700;
  margin-bottom: 16px;
  text-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
}

.subtitle {
  font-size: 20px;
  opacity: 0.9;
}

.actions {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 24px;
  margin-bottom: 40px;
}

.action-card {
  text-align: center;
  padding: 40px 30px;
  border-radius: 16px;
  transition: transform 0.3s;
}

.action-card:hover {
  transform: translateY(-4px);
}

.action-icon {
  width: 80px;
  height: 80px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 0 auto 20px;
}

.create-icon {
  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
  color: white;
}

.join-icon {
  background: linear-gradient(135deg, #11998e 0%, #38ef7d 100%);
  color: white;
}

.action-card h3 {
  font-size: 24px;
  margin-bottom: 8px;
  color: #333;
}

.action-card p {
  color: #666;
  margin-bottom: 20px;
}

.action-card .el-input {
  margin-bottom: 16px;
}

.recent-rooms {
  background: white;
  border-radius: 16px;
  padding: 30px;
  margin-bottom: 40px;
}

.recent-rooms h2 {
  margin-bottom: 20px;
  color: #333;
}

.footer {
  text-align: center;
  color: rgba(255, 255, 255, 0.8);
  font-size: 14px;
}
</style>
