# C 音频诊断契约

基线 `a09f330bb7820b22b5028ff8a8b382b3e0acb68f`。分支 `research/audio-diagnostics`。工作树 `/Users/rainhuang/Desktop/Flow-wt-c`。本文件只约定 C 的诊断输出。`MeetingPage.vue` 仍由 A 接线。

## 不改的行为

阈值、浏览器 AEC、陷波、宽带增益下限和静音意图保持 `a09f330` 的数值与调用关系。

| 项 | 值 | 位置 |
| --- | --- | --- |
| 峰中比 | ≥ 80，极窄 ≥ 140 | `frontend/src/utils/feedback-risk.js` `RISK_THRESHOLDS` |
| 频段 | 280–5200 Hz，主峰容差 40 Hz | 同上 |
| 能量 | RMS ≥ 0.05 或峰值 ≥ 0.11 | 同上 |
| 确认 | 增长 700 ms，极窄 900 ms，持续 1600 ms | 同上 |
| 释放 / 冷却 | 1500 ms / 12 s | 同上 |
| 增益下限 / 陷波 | 0.45 / 最多 3 个、约 −18 dB | `frontend/src/utils/feedback-suppressor.js` |
| 采集 | `echoCancellation: true`，`noiseSuppression` 随模式，`autoGainControl: false` | `audioCaptureConstraints` |

`echoCancellation: true` 表示由浏览器决定消除多少。MDN 对 `true` 的说明是：至少要尝试 `remote-only` 那么多，并应该尝试接近 `all`。[MDN echoCancellation](https://developer.mozilla.org/en-US/docs/Web/API/MediaTrackConstraints/echoCancellation)。浏览器 AEC 在样本到达页面之前运行，见 `audio-chain.js` 文件头。本专题没有第二套消除器，也没有改采集约束。

`RTCAudioSourceStats.echoReturnLoss` 属于 W3C WebRTC Stats 的 `media-source` 统计。本诊断不读它；缺失时不要写成 0。[webrtc-stats](https://www.w3.org/TR/webrtc-stats/#dom-rtcaudiosourcestats-echoreturnloss)

## 显式开关

`audioDiagnosticsEnabled()` 只在下面任一条件为真时返回 true：

- 查询参数 `audioDiag=1`
- `localStorage['flow.audioDiag'] === '1'`

读不到 `location` 或存储抛错时返回 false。默认关闭。`createFeedbackRisk({ diagnostics: true })` 才保存事件。关闭时 `diagnostics().events` 为空。

`recordRaw: true` 会被拒绝。`rawRecording` 恒为 false。事件里没有 PCM、音轨样本、IP、账号或 SDP。

## 事件字段

每条事件：

| 字段 | 含义 |
| --- | --- |
| `t` | 调用方时钟，毫秒 |
| `sourceId` | `local`、`host-local` 或 `remote:<peerId>` |
| `peakHz` | 主峰频率 |
| `bands` | 可选。七段 `{from, to, peak}`，只在诊断请求频段时出现 |
| `rms` / `peak` / `peakToMedian` | 当前帧能量和峰中比 |
| `stableMs` | 同一主峰已经连续多久 |
| `playing` / `playback` | 是否可听，以及 `playing` / `blocked` / `muted` / `switched` 等 |
| `protection` | `{ducked, gain, notches:[{hz, depthDb}]}`，没有保护时为 null |
| `pre` | 可选。保护前的 rms、peak、peakHz、peakToMedian，不是样本 |
| `gapMs` | 这一帧与上一帧的间隔，未满 500 ms 时为 0 |
| `decision` | `latched` / `confirming` / `rejected` / `released` / `reset` / `cooldown` / `cleared` |
| `reject` | 下面的拒绝理由，锁定后为 null |
| `alert` / `suspected` | 这一帧结束时的提示状态 |
| `rawRecording` | false |

频段边界：0–280、280–500、500–1000、1000–2000、2000–3500、3500–5200、5200–24000 Hz。`useAudioLevels({ diagnostics: false })` 仍是默认。只有 `diagnostics: true` 时，`readSpectrum` 才附带 `bands`。电平柱和提示判定用的 rms、主峰、峰中比不变。

拒绝理由：`autoplay-blocked`、`muted`、`not-playing`、`output-switched`、`source-cleared`、`below-band`、`above-band`、`ratio-low`、`energy-low`、`frequency-changed`、`confirming`、`sampling-gap`（记在 `gapMs`）、`protection-first`、`cooldown`、`released`。

`clearSource(id, { reason, playback })` 的第二个参数是可选的。不传时理由是 `source-cleared`。旧调用方式不变。

`protectionNotice(effect)` 在增益已下降或已有陷波时返回 `已自动抑制疑似尖声`。它不打开风险横幅。

抽头身份用 `describeAudioTap`。字段是 role、sink、trackId、label、readyState、muted、enabled、deviceId，以及 `getSettings()` 里的 echoCancellation、noiseSuppression、autoGainControl、sampleRate、channelCount。`rawRecording` 为 false。

## 两个抽头

会议页把 `sfuClient.localStream` 交给 `attachLocalMeter`。这条流来自 `getUserMedia`，在发送链的增益和陷波之前。发送轨是 `createSendChain` 里 `MediaStreamDestination` 的输出。远端分析器接的是入站 `MediaStream`，不是 `<audio>` 元素，所以它看不到元素音量，但听得到发送端已经处理过的样本。`remoteAudible` 在自动播放被拦截、暂停、静音、音量为 0、结束或音轨不可用时返回 false。会议页现在对这种远端直接 `clearSource`，确认窗口会立刻丢掉，而不是走 1500 ms 释放。

合成对照（`tools/audio-lab` 场景 E，2.4 s、2700 Hz、幅度 0.1131，约 RMS 0.08）：

| 抽头 | 提示 | 证据 |
| --- | --- | --- |
| 保护前 | 触发，`extreme`，主峰 2695 Hz，RMS 0.080255 | 门槛够，横幅会亮 |
| 保护后 | 不触发 | 100 ms 时保护已压下；处理后 RMS 最低 0.010115，低于 0.05。拒绝理由先是 `confirming`，随后是 `protection-first` |

这是状态和抽头的差别，不是门槛太高。没有下调任何阈值。耳朵仍可能听见大约 −40 dBFS 的窄带残余。本地麦克风开着时，现有本地抽头本来就是保护前的采集，横幅仍按原规则确认。麦克风关掉的那一端只能看到保护后的远端抽头，所以可能听见尖声而没有横幅。

## 给 A 的最小补丁

不要改阈值、`howlGuard.push`、`setSendGain`、`setFeedbackTargets` 或 `audioIntent`。只把诊断接到现有回调。未加 `audioDiag=1` 时，`diagnostics` 为 false，事件数组保持为空。

```javascript
import {
  audioDiagnosticsEnabled,
  createFeedbackRisk,
  protectionNotice
} from '@/utils/feedback-risk'

const feedbackRisk = createFeedbackRisk({
  diagnostics: audioDiagnosticsEnabled(),
  build: window.__FLOW_GIT_SHA__ || null
})

// onLocalSpectrum 里，howlGuard.push 之后，原有的增益和陷波赋值不动：
const protection = {
  ducked: Boolean(decision.ducked),
  gain: decision.gain,
  notches: decision.notches || []
}
if (micLive.value) {
  feedbackRisk.push({
    id: 'local',
    ...frame,
    playing: true,
    playback: 'playing',
    protection
  }, 100, now)
} else {
  feedbackRisk.clearSource('local', { reason: 'muted', playback: 'muted' })
}

// onRemoteSpectrum：
const id = `remote:${peerId}`
if (!remotePlaying(peerId)) {
  const blocked = playbackBlocked(`a-${peerId}`)
  feedbackRisk.clearSource(id, {
    reason: blocked ? 'autoplay-blocked' : (speakerMuted.value ? 'muted' : 'not-playing'),
    playback: blocked ? 'blocked' : (speakerMuted.value ? 'muted' : 'paused')
  })
} else {
  feedbackRisk.push({
    id,
    ...frame,
    playing: true,
    playback: 'playing',
    protection: howlEffect.value
  }, 100, now)
}

// onMicSwitched 里现有的 clearSource('local') 改为：
feedbackRisk.clearSource('local', { reason: 'output-switched', playback: 'switched' })
```

详情里可以显示 `protectionNotice(howlEffect)`。只在保护已经动作且风险横幅没亮时作为说明。它不是第二条告警，也不代替横幅。

`useAudioLevels` 增加了可选的 `diagnostics: false` 和 `tapSnapshot()`。A 不传 `diagnostics` 时，频谱帧没有 `bands`。需要频段时再传 `diagnostics: audioDiagnosticsEnabled()`。

页面要核对构建时，在加载脚本前设置 `window.__FLOW_GIT_SHA__`。诊断页 `frontend/risk-harness.html` 已经这样做。会议页等 A 接线，不要在这个分支改 `MeetingPage.vue`。

## 可走完的入口

`frontend/risk-harness.html` 用真实 `AudioContext` 和 `readSpectrum` 走通正例，再用同一套 `createFeedbackRisk` 走语音、音乐、提示音、自动播放拦截、切输出、静音、变频、采样间隙、保护先压下和 12 s 冷却。浏览器脚本是 `frontend/test/browser/risk-path.cjs`，Vite 只绑 `127.0.0.1:5176`。Spring `8083` 没有启动，没有连接数据库。

两端身份：

- host：`local-capture`，分析器抽头，不接到扬声器
- guest：`remote-inbound`，另一条静音目的流

两边显示同一个 SHA，两条 `trackId` 不同，`rawRecording` 都是 false。

## 实体听感

本环境没有第二台设备，也没有做同屋或异屋播放。脚本是 `tools/audio-lab/listen-pair.sh`。两端分别执行 `host` 和 `guest`。它不打开麦克风、不改音量、不启动服务、不杀进程。`--check-sha` 只在 5176 已经由本专题的 Vite 提供服务时核对 `feedback-risk.js`。服务不在时退出码 2。

同一对设备、原有音量，按这个顺序，每次只改一项：耳机、异屋、同屋单外放、同屋双外放。需要时再用同一音量打开 [WebRTC 原生示例](https://webrtc.github.io/samples/src/content/peerconnection/pc1/)。单讲和双讲都记。记下谁在说话、谁听见尖声、那一端横幅有没有亮、有没有“已自动抑制疑似尖声”。出现尖声就立刻静音或离会。没有尖声就写“本场未复现”。不要为了复现去下调阈值。

空房：两端静音 10 秒。预期没有横幅；没加 `audioDiag=1` 时会议页不保存诊断帧；没有 wav、webm 或会议录音。

## 发布仍需单独批准

本轮没有公网发布，也没有把历史会话里的命令当成批准。

影响：诊断默认关闭。未接线前会议页行为与 `a09f330` 相同。没有数据库迁移，没有改 `txhy_meeting`、`flow_capstone` 或 `flow_capstone_test`。没有动 8080、7100、3000、18080。

备份：主工作树 `feat/capstone-control-plane` 仍停在 `a09f330`。本分支从该提交长出。首页回滚点 `751788e` 没有被修改。

回滚：在本工作树 `git checkout a09f330` 或 `git revert` 本分支上的提交。不要重置主分支，不要推 `main`。

空房核对：上一节的 10 秒静音。发布前还要在候选构建上再做一次，并记录两端实际加载的 SHA。

## 真实规模

没有跑 200 或 300 人会议。`feedback-risk.test.js` 里 200 和 300 个源只是同一进程里的合成频谱，用来锁 12 s 冷却只有一个时钟。不能把它写成容量结果。
