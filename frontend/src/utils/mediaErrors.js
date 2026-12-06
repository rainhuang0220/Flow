/**
 * 媒体错误分类 —— 把 DOMException 翻译成用户能行动的话。
 * 设计文档 §2 罪状 5：麦克风被拒 / 设备不存在 / 服务器挂了，
 * 三种故障不许给同一句"加入会议失败"。
 * 语气遵循 §8：冷静、简短、设备回显；每条给出下一步动作。
 */
import { detectCapabilities } from './capabilities'
import { classifyApiError } from './connection-diagnostics'

const MIC_GUIDE = {
  webkit: 'Safari：地址栏左侧「大小」→ 网站设置 → 麦克风改为「允许」；iPhone 另查 设置 → Safari → 麦克风',
  blink: 'Chrome / Edge：点地址栏左侧锁形图标 → 网站设置 → 麦克风改为「允许」',
  gecko: 'Firefox：点地址栏左侧图标 → 连接安全 → 更多信息 → 权限 → 麦克风',
  unknown: '请在浏览器地址栏的站点权限里允许麦克风'
}

/**
 * @param {Error} err getUserMedia / getDisplayMedia / replaceTrack 抛出的错误
 * @param {'mic'|'screen'|'speaker'} kind 场景
 * @returns {{code:string, title:string, detail:string, action:string, severity:'error'|'warning'|'info', canceled?:boolean}}
 */
export function mediaErrorInfo(err, kind = 'mic') {
  const caps = detectCapabilities()
  const name = err?.name || ''
  const guide = MIC_GUIDE[caps.engine] || MIC_GUIDE.unknown

  // 非安全上下文（HTTP 局域网部署）：getUserMedia 整体不存在
  if (name === 'SecurityError' || (name === 'TypeError' && !caps.getUserMedia)) {
    return {
      code: 'insecure-context',
      title: '当前页面不是安全上下文',
      detail: '浏览器只在 HTTPS 或 localhost 下开放麦克风与屏幕共享。',
      action: '请改用 HTTPS 访问，或在本机用 localhost 打开',
      severity: 'error'
    }
  }

  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      if (kind === 'screen') {
        // getDisplayMedia 的 NotAllowedError 多数是用户取消了系统选择器
        return {
          code: 'screen-canceled',
          title: '已取消屏幕共享',
          detail: '没有选择要共享的画面。',
          action: '需要共享时再点一次「屏幕共享」',
          severity: 'info',
          canceled: true
        }
      }
      return {
        code: 'mic-denied',
        title: '麦克风权限被拒绝',
        detail: '浏览器挡住了麦克风，会议里其他人听不到你。',
        action: guide,
        severity: 'error'
      }

    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return {
        code: kind === 'screen' ? 'screen-source-missing' : 'mic-missing',
        title: kind === 'screen' ? '没有可共享的画面' : '找不到麦克风',
        detail: kind === 'screen' ? '系统没有返回任何窗口或屏幕。' : '系统里没有可用的音频输入设备。',
        action: kind === 'screen' ? '确认有打开的窗口后重试' : '插入或启用麦克风后点「重试」',
        severity: 'error'
      }

    case 'NotReadableError':
    case 'TrackStartError':
      return {
        code: 'device-busy',
        title: kind === 'screen' ? '无法读取该画面' : '麦克风被占用',
        detail: '另一个应用或系统进程正在独占这个设备。',
        action: '关闭正在使用麦克风的应用（其他会议软件、录音工具）后重试',
        severity: 'error'
      }

    case 'OverconstrainedError':
      return {
        code: 'device-gone',
        title: '所选设备不可用',
        detail: '指定的麦克风已拔出或被系统停用。',
        action: '在「测试」面板换一个输入设备',
        severity: 'warning'
      }

    case 'AbortError':
      return {
        code: 'device-aborted',
        title: '设备启动被系统中止',
        detail: '操作系统中断了这次采集（常见于来电、休眠唤醒）。',
        action: '稍候点「重试」',
        severity: 'warning'
      }

    case 'NotSupportedError':
      return {
        code: 'unsupported',
        title: kind === 'screen' ? '此设备不支持屏幕共享' : '此浏览器不支持该媒体能力',
        detail:
          kind === 'screen'
            ? '手机浏览器（iPhone Safari / Android Chrome）不开放主动共享屏幕。'
            : '当前浏览器缺少所需的媒体接口。',
        action: kind === 'screen' ? '你仍可观看他人共享并批注；发起共享请用桌面端' : '换用 Chrome / Edge / Safari 最新版',
        severity: 'warning'
      }

    default:
      return {
        code: 'unknown',
        title: kind === 'screen' ? '屏幕共享失败' : '麦克风启动失败',
        detail: err?.message || '发生未知错误。',
        action: '重试一次；若持续失败，打开「测试」面板查看诊断',
        severity: 'error'
      }
  }
}

// 入会链路错误（后端业务驳回 / 网络 / SFU 不可达）→ 可行动的文案
export function joinErrorInfo(err) {
  const msg = String(err?.message || '')
  if (/私密会议|密码/.test(msg)) {
    return { code: 'password', title: msg, action: '', severity: 'warning' }
  }
  if (/已结束/.test(msg)) {
    return { code: 'ended', title: '会议已结束', action: '会议号已失效，请向主持人要新的会议号', severity: 'info' }
  }
  if (/不存在|无效/.test(msg)) {
    return { code: 'not-found', title: '会议号不存在', action: '核对 9 位会议号后重试', severity: 'warning' }
  }
  if (/自由讨论已验证/.test(msg)) {
    return {
      code: 'open-cap',
      title: '自由讨论已到已验证的人数上限',
      action: '当前上限是 20 人。更多人请使用主持会议',
      severity: 'warning'
    }
  }
  if (/人数|已满/.test(msg)) {
    return { code: 'full', title: '会议人数已满', action: '稍后再试，或请主持人扩大上限', severity: 'warning' }
  }
  if (/Network Error|timeout|Failed to fetch|ECONNREFUSED/i.test(msg)) {
    // 网络/服务不可达统一走主工程连接诊断契约，避免两套"连不上服务器"文案
    const found = classifyApiError(err)
    return {
      code: found.code,
      title: found.title,
      detail: found.detail,
      action: '检查网络后重试；自托管部署请确认后端与 SFU 已启动',
      severity: 'error'
    }
  }
  return { code: 'unknown', title: msg || '加入会议失败', action: '重试一次', severity: 'error' }
}