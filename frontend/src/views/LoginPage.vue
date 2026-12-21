<template>
  <div class="auth grain">
    <header class="topbar rise rise-1">
      <router-link to="/" class="wordmark">FLOW<span class="wordmark-dot">·</span><span class="wordmark-sub">会议</span></router-link>
    </header>

    <main class="stage">
      <div class="panel rise rise-2">
        <div class="onair-line"><span class="onair-dot"></span><span class="onair-text">{{ isRegister ? 'SIGN UP' : 'SIGN IN' }}</span></div>
        <h1 class="title">{{ isRegister ? '创建账号' : '登录' }}</h1>
        <p v-if="embeddedInvite" class="subtitle">请点右上角菜单，在系统浏览器中打开链接，再用受邀账号登录。</p>
        <p v-else class="subtitle">{{ isRegister ? '一个账号，浏览器即开即会' : '登录以加入会议' }}</p>

        <!-- 原生 form：任意字段内 Enter 即提交（行业通行细节） -->
        <form class="form" novalidate @submit.prevent="submit">
          <label class="field">
            <span class="field-label">用户名</span>
            <input
              ref="usernameRef"
              v-model="form.username"
              class="fi"
              :class="{ invalid: errors.username }"
              placeholder="请输入用户名"
              autocomplete="username"
              @blur="validateField('username')"
              @input="errors.username = ''"
            />
            <span v-if="errors.username" class="field-err">{{ errors.username }}</span>
          </label>

          <label class="field">
            <span class="field-label">密码</span>
            <span class="pw-wrap">
              <input
                ref="passwordRef"
                v-model="form.password"
                :type="showPassword ? 'text' : 'password'"
                class="fi has-eye"
                :class="{ invalid: errors.password }"
                :placeholder="isRegister ? '至少 ' + minimumPasswordLength + ' 位' : '请输入密码'"
                :autocomplete="isRegister ? 'new-password' : 'current-password'"
                @blur="validateField('password')"
                @input="errors.password = ''"
              />
              <button
                type="button"
                class="eye"
                :aria-label="showPassword ? '隐藏密码' : '显示密码'"
                @click="showPassword = !showPassword"
              >
                <el-icon><View v-if="!showPassword" /><Hide v-else /></el-icon>
              </button>
            </span>
            <span v-if="errors.password" class="field-err">{{ errors.password }}</span>
          </label>

          <label v-if="isRegister" class="field">
            <span class="field-label">确认密码</span>
            <span class="pw-wrap">
              <input
                v-model="form.confirmPassword"
                :type="showConfirm ? 'text' : 'password'"
                class="fi has-eye"
                :class="{ invalid: errors.confirmPassword }"
                placeholder="再输一次，防手滑"
                autocomplete="new-password"
                @blur="validateField('confirmPassword')"
                @input="errors.confirmPassword = ''"
              />
              <button
                type="button"
                class="eye"
                :aria-label="showConfirm ? '隐藏密码' : '显示密码'"
                @click="showConfirm = !showConfirm"
              >
                <el-icon><View v-if="!showConfirm" /><Hide v-else /></el-icon>
              </button>
            </span>
            <span v-if="errors.confirmPassword" class="field-err">{{ errors.confirmPassword }}</span>
          </label>

          <!-- 服务端驳回（用户不存在/密码错误/用户名已存在）内联展示，不用 toast 打断 -->
          <p v-if="formError" class="form-err" role="alert">{{ formError }}</p>

          <button type="submit" class="btn btn-primary" :disabled="loading">
            <span v-if="loading" class="spinner"></span>{{ loading ? '请稍候…' : (isRegister ? '注册' : '登录') }}
          </button>
        </form>

        <p v-if="registrationOpen" class="switch-line">
          {{ isRegister ? '已有账号？' : '没有账号？' }}
          <button type="button" class="switch-link" @click="toggleMode">{{ isRegister ? '去登录' : '注册一个' }}</button>
        </p>
        <p v-else class="switch-line">注册已关闭。已有账号可以登录并加入会议。</p>
      </div>
    </main>
  </div>
</template>

<script setup>
import { usePageFailure } from '@/utils/failure'
import { computed, ref, nextTick, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { toast } from '@/utils/feedback'
import { useAuthStore } from '@/stores/auth'
import { loadPublicConfig } from '@/utils/public-config'
import { safeReturnPath } from '@/utils/return-path'

const showFailure = usePageFailure()
const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()
const embeddedInvite = computed(() =>
  /MicroMessenger/i.test(navigator.userAgent) &&
  /^\/(invite|meeting)\/[0-9]+(?:[?#/]|$)/.test(safeReturnPath(route.query.redirect))
)

const isRegister = ref(false)
const registrationOpen = ref(true)
const minimumPasswordLength = ref(2)
const loading = ref(false)
const showPassword = ref(false)
const showConfirm = ref(false)
const usernameRef = ref(null)
const passwordRef = ref(null)

const form = ref({ username: '', password: '', confirmPassword: '' })
const errors = ref({ username: '', password: '', confirmPassword: '' })
const formError = ref('')

// 昵称即用户名（产品决策 2026-08-14）：注册时 displayName 直接取 username
const validators = {
  username(v) {
    const name = v.trim()
    if (!name) return '请输入用户名'
    if (name.length < 2 || name.length > 20) return '用户名长度需为 2-20 个字符'
    return ''
  },
  password(v) {
    if (!v) return '请输入密码'
    if (v.length < minimumPasswordLength.value) return '密码至少 ' + minimumPasswordLength.value + ' 位'
    return ''
  },
  confirmPassword(v) {
    if (!isRegister.value) return ''
    if (!v) return '请再输入一次密码'
    if (v !== form.value.password) return '两次输入的密码不一致'
    return ''
  }
}

function validateField(name) {
  errors.value[name] = validators[name](form.value[name])
}

function validateAll() {
  validateField('username')
  validateField('password')
  if (isRegister.value) validateField('confirmPassword')
  return !errors.value.username && !errors.value.password && !errors.value.confirmPassword
}

onMounted(async () => {
  const cfg = await loadPublicConfig()
  minimumPasswordLength.value = Number.isInteger(cfg.minimumPasswordLength) && cfg.minimumPasswordLength >= 2 ? cfg.minimumPasswordLength : 2
  registrationOpen.value = cfg.registration !== 'closed'
  if (!registrationOpen.value) isRegister.value = false
})

function toggleMode() {
  isRegister.value = !isRegister.value
  formError.value = ''
  errors.value = { username: '', password: '', confirmPassword: '' }
  form.value.confirmPassword = ''
  nextTick(() => usernameRef.value?.focus())
}

async function submit() {
  formError.value = ''
  if (!validateAll()) return

  loading.value = true
  try {
    if (isRegister.value) {
      await authStore.register(
        form.value.username.trim(),
        form.value.password,
        form.value.username.trim() // 昵称 = 用户名
      )
      toast.success('注册成功，请登录')
      // 行业通行细节：注册成功回填用户名、清空密码、聚焦密码框，一步进登录
      isRegister.value = false
      form.value.password = ''
      form.value.confirmPassword = ''
      nextTick(() => passwordRef.value?.focus())
    } else {
      await authStore.login(form.value.username.trim(), form.value.password)
      toast.success('登录成功')
      // 登录前置跳转（路由守卫带来的 ?redirect=）原路返回
      const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : ''
      router.push(safeReturnPath(redirect))
    }
  } catch (e) {
    if (e.response?.status >= 500 && showFailure(e)) return
    formError.value = e.message || '操作失败，请稍后再试'
  } finally {
    loading.value = false
  }
}
</script>

<style scoped>
.auth {
  min-height: 100vh;
  background:
    radial-gradient(1100px 520px at 78% -12%, rgba(37, 99, 235, 0.08), transparent 60%),
    radial-gradient(700px 420px at 8% 108%, rgba(48, 209, 88, 0.05), transparent 60%),
    var(--ink-1);
  display: flex;
  flex-direction: column;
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
  white-space: nowrap;
  color: var(--text-1);
  text-decoration: none;
}
.wordmark-dot { color: var(--signal); margin: 0 2px; }
.wordmark-sub {
  font-size: 13px;
  letter-spacing: 0.35em;
  color: var(--text-2);
  font-weight: 500;
}

.stage {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px 22px 48px;
}

.panel {
  width: 400px;
  max-width: 100%;
  background: rgba(255, 255, 255, 0.82);
  border: 1px solid var(--line);
  border-radius: var(--radius-l);
  padding: 30px 30px 24px;
  backdrop-filter: blur(14px);
  box-shadow: 0 24px 60px rgba(15, 23, 42, 0.12);
}

.onair-line {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 18px;
}
.onair-text {
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.3em;
  color: var(--signal);
}

.title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 30px;
  font-weight: 700;
  letter-spacing: 0.04em;
}

.subtitle {
  margin: 8px 0 24px;
  color: var(--text-2);
  font-size: 13.5px;
}

.field { display: block; margin-bottom: 16px; }
.field-label {
  display: block;
  font-size: 12px;
  color: var(--text-3);
  margin-bottom: 8px;
  letter-spacing: 0.08em;
}

.fi {
  width: 100%;
  background: var(--ink-1);
  border: 1px solid var(--line);
  border-radius: var(--radius-s);
  color: var(--text-1);
  padding: 13px 15px;
  font-size: 16px; /* ≥16px：防 iOS Safari 聚焦自动放大 */
  font-family: var(--font-body);
  outline: none;
  transition: border-color 0.2s, box-shadow 0.2s;
}
.fi::placeholder { color: var(--text-3); }
.fi:focus {
  border-color: var(--signal);
  box-shadow: 0 0 0 3px var(--signal-soft);
}
.fi.invalid { border-color: var(--signal); }

.pw-wrap { position: relative; display: block; }
.fi.has-eye { padding-right: 46px; }
.eye {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  width: 34px;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  border-radius: var(--radius-s);
  color: var(--text-3);
  font-size: 17px;
  cursor: pointer;
  transition: color 0.2s, background 0.2s;
}
.eye:hover { color: var(--text-1); background: var(--ink-3); }

.field-err {
  display: block;
  margin-top: 6px;
  font-size: 12px;
  color: var(--signal);
}

.form-err {
  margin: 2px 0 14px;
  padding: 10px 12px;
  border-radius: var(--radius-s);
  background: var(--signal-soft);
  color: var(--signal);
  font-size: 13px;
}

.btn {
  width: 100%;
  border: none;
  border-radius: var(--radius-s);
  padding: 14px 0;
  font-size: 15px;
  font-weight: 600;
  font-family: var(--font-body);
  cursor: pointer;
  transition: transform 0.15s, box-shadow 0.2s, background 0.2s;
}
.btn:disabled { opacity: 0.4; cursor: not-allowed; }
.btn-primary { background: var(--signal); color: #fff; }
.btn-primary:not(:disabled):hover {
  background: #3b74f0;
  box-shadow: 0 10px 26px rgba(37, 99, 235, 0.3);
  transform: translateY(-1px);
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
@keyframes spin { to { transform: rotate(360deg); } }

.switch-line {
  margin-top: 18px;
  text-align: center;
  font-size: 13px;
  color: var(--text-3);
}
.switch-link {
  background: none;
  border: none;
  padding: 0;
  font-size: 13px;
  color: var(--signal);
  cursor: pointer;
}
.switch-link:hover { text-decoration: underline; }

@media (max-width: 480px) {
  .topbar { padding: 18px 22px; }
  .panel { padding: 24px 20px 20px; }
}
</style>
