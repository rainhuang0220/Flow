# Flow 跨平台客户端测试（xplat）

跨浏览器 × 跨尺寸的客户端自动化测试体系。真实 WebRTC / ICE / DTLS / 自研 SFU 转发，
真实后端鉴权与建房，真实 HomePage UI 加入流程。仅「音频采集设备」这一层用 shim
替换（见下），不进应用代码。

## 覆盖

| 维度 | 取值 |
| --- | --- |
| 引擎 | Chromium（Chrome for Testing）、WebKit（playwright 引擎构建） |
| 尺寸 | desktop 1280×900、mobile 390×844、tablet 820×1180、landscape 844×390 |
| 媒体 | 双端 PC connected、inbound 音频字节增长、outbound>0、**可听输出元件**（非仅 RTP 字节） |
| 布局 | 无横向溢出、控制坞在视口内、触控目标 ≥44px、抽屉开合在视口内、诊断面板渲染 |
| 专项 | 触控批注 / 底栏拖拽、连接诊断、PWA、离开（keepalive）、重连、共享音频、共享停止定格、自动播放拦截、设备切换 |

## 前置

1. 后端 `:8080` 已启动（JDK17 + 隔离库 `flow_client_baseline`，见 `docs/client/acceptance`）。
   测试栈复用此后端，不自起。
2. Go 工具链（首次 `startStack` 会 `go build` SFU 到 `lib/.sfu-bin`，已 gitignore）。
3. `npm install`（装 `playwright-core`）。
4. 浏览器：CfT Chromium 与 playwright WebKit 需在 `~/Library/Caches/ms-playwright`。
   WebKit 缺失时 `npx playwright-core install webkit`。

## 运行

```bash
npm test            # 跨浏览器×跨尺寸布局矩阵(8) + 双引擎媒体门禁(2)
npm run test:full   # 追加 10 项 Chromium 专项门禁（共 20 格）
npm run media       # 仅 Chromium 媒体门禁
npm run media:webkit# 仅 WebKit 媒体门禁
npm run probe:touch # 单项专项（其余见 package.json scripts）
```

栈只起一次，各 probe 探测 `:7100/:3000` 已在跑则复用，否则自起（先杀 stale listener）。
每个 probe 自带 watchdog，挂死不会拖垮矩阵。退出码 0 = 全过。

## 结构

- `lib/stack.js` — 栈生命周期：`ensureBackend`（健康检查 :8080）、`startStack`（build+起 SFU:7100 / vite:3000）、`killPort`、`waitHttp`。
- `lib/page.js` — 引擎启动、`AUDIO_SHIM`、`seedAuth`、`newPage`、`clickButton`、`joinViaUI`、`sampleInbound`。
- `probes/probe-layout.js` — 跨引擎×跨尺寸布局门禁（无 CDP，两引擎通用）。
- `probes/probe-webkit-media.js` — WebKit 全双工媒体门禁。
- `verify-media.js` — Chromium 媒体门禁（含可听输出断言）。
- `verify-matrix.js` — 矩阵编排器，逐格 spawn、收集证据、打印结果表。
- `probes/probe-*.js` — 专项门禁（多数 Chromium 专用：CDP 触控 / 安装提示 / 自动播放绕过）。
- `evidence/*.json` — 文本证据（入库）；`matrix.json` 为汇总。截图等二进制已 gitignore。

## 音频采集 shim（为何需要）

- **macOS 26**：Chrome `--use-fake-device-for-media-stream` 音频采集挂死（video fake 正常）。
  shim 用 `OscillatorNode → MediaStreamAudioDestinationNode` 合成真实 `MediaStreamTrack`，
  WebRTC/ICE/DTLS/SFU 全部保持真实。
- **WebKit（playwright）**：其 mock 音频对「首个加入者」给出 **muted 静音轨**（outbound=0），
  导致服务端 `OnTrack` 不触发、该 track 不注册、第二加入者无从订阅。这不是应用缺陷，
  是 mock 媒体伪影。shim 因此装在 **`MediaDevices.prototype`** 上（playwright 在 init 后替换
  `navigator.mediaDevices` 实例，实例级覆盖会被绕过；原型级对替换后的实例仍生效），
  并用**共享 AudioContext + 首个可信手势 resume**（WebKit 要求手势内启动 AudioContext，
  而应用在导航后 mount 才 getUserMedia，手势已失效）。修复后 WebKit 双端真实出声、全双工通过。

## 诚实边界

- 此处 **WebKit 是 playwright 的引擎构建，不是实体 Safari / iOS**。它验证 WebKit 引擎层的
  媒体与布局兼容，**不冒充实体 iPhone 测试**。实体 macOS / Windows / Android 验收手册与
  iPhone 兼容性证据见 `docs/client/acceptance` 与 `docs/client/known-limitations`。
- 自动播放拦截、安装提示（`beforeinstallprompt`）、CDP 触控等为 Chromium 特有路径，
  相应专项只在 Chromium 跑；WebKit 侧覆盖媒体 + 布局 + 渲染。