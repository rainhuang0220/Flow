<template>
  <div class="login-page">
    <div class="login-container">
      <el-card class="login-card">
        <template #header>
          <div class="card-header">
            <h2>{{ isRegister ? '注册账号' : '登录账号' }}</h2>
          </div>
        </template>

        <el-form :model="form" :rules="rules" ref="formRef" label-width="80px">
          <el-form-item label="用户名" prop="username">
            <el-input v-model="form.username" placeholder="请输入用户名" />
          </el-form-item>

          <el-form-item label="密码" prop="password">
            <el-input
              v-model="form.password"
              type="password"
              placeholder="请输入密码"
              show-password
            />
          </el-form-item>

          <el-form-item label="确认密码" prop="confirmPassword" v-if="isRegister">
            <el-input
              v-model="form.confirmPassword"
              type="password"
              placeholder="再输一次，防手滑"
              show-password
            />
          </el-form-item>
        </el-form>

        <div class="actions">
          <el-button type="primary" @click="submit" :loading="loading">
            {{ isRegister ? '注册' : '登录' }}
          </el-button>
          <el-button @click="isRegister = !isRegister">
            {{ isRegister ? '已有账号？登录' : '没有账号？注册' }}
          </el-button>
        </div>
      </el-card>
    </div>
  </div>
</template>

<script setup>
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { toast } from '@/utils/feedback'
import { useAuthStore } from '@/stores/auth'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()

const isRegister = ref(false)
const loading = ref(false)
const formRef = ref(null)

const form = ref({
  username: '',
  password: '',
  confirmPassword: ''
})

// 昵称即用户名（产品决策 2026-08-14）：注册时 displayName 直接取 username
const rules = {
  username: [{ required: true, message: '请输入用户名', trigger: 'blur' }],
  password: [{ required: true, message: '请输入密码', trigger: 'blur' }],
  confirmPassword: [
    { required: true, message: '请再输入一次密码', trigger: 'blur' },
    {
      validator: (_r, v, cb) => (v === form.value.password ? cb() : cb(new Error('两次输入的密码不一致'))),
      trigger: 'blur'
    }
  ]
}

async function submit() {
  try {
    await formRef.value.validate()
  } catch (e) {
    return
  }

  loading.value = true
  try {
    if (isRegister.value) {
      await authStore.register(
        form.value.username,
        form.value.password,
        form.value.username // 昵称 = 用户名
      )
      toast.success('注册成功，请登录')
      isRegister.value = false
      form.value.confirmPassword = ''
    } else {
      await authStore.login(form.value.username, form.value.password)
      toast.success('登录成功')
      // 登录前置跳转（路由守卫带来的 ?redirect=）原路返回
      const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : ''
      router.push(redirect.startsWith('/') ? redirect : '/')
    }
  } catch (e) {
    toast.error(e.message || '操作失败')
  } finally {
    loading.value = false
  }
}
</script>

<style scoped>
.login-page {
  width: 100%;
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  background:
    radial-gradient(1000px 500px at 75% -10%, rgba(37, 99, 235, 0.07), transparent 60%),
    var(--ink-1);
}

.login-container {
  width: 400px;
}

.login-card {
  border-radius: var(--radius-l);
  border: 1px solid var(--line);
}

.card-header h2 {
  text-align: center;
  margin: 0;
  font-family: var(--font-display);
  letter-spacing: 0.05em;
}

.actions {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 24px;
}

.actions .el-button {
  width: 100%;
}
</style>
