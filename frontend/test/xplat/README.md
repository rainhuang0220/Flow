# Flow 跨平台客户端测试（xplat）

跨浏览器 × 尺寸的客户端自动化测试体系。真实 WebRTC / ICE / DTLS / 自研 SFU 转发，
真实后端鉴权与建房（一次性 admission ticket），真实 HomePage UI 加入流程。仅「音频采集
设备」这一层用 shim 替换（见下），不进应用代码。

本套件跑在 **cross-platform 会话的隔离栈** 上，与主工程（8080/7100/3000，库
`flow_capstone`）互不干扰。端口契约见 `docs/collab/README.md`。

## 覆盖

| 维度 | 取值 |
| --- | --- |
| 引擎 | Chromium（Chrome for Testing）、WebKit（playwright 引擎构建） |
| 尺寸 | desktop 1280×900、mobile 390×844、tablet 820×1180、landscape 844×390 |
| 媒体 | 双端 PC connected、inbound 音频字节增长、outbound>0、**可听输出元件**（非仅 RTP 字节） |
| 布局 | 无横向溢出、控制坞在视口内、触控目标 ≥44px、抽屉开合在视口内、诊断面板渲染 |
| 专项 | 触控批注 / 底栏拖拽、连接诊断、PWA、离开（keepalive）、重连（换票）、共享音频、共享停止定格、自动播放拦截、设备切换 |

## 隔离端口（本会话）

| 服务 | 端口 | 说明 |
| --- | --- | --- |
| Spring 控制面 | **8180** | 库 `flow_cross_platform`；由 `start-backend.sh` 启动，测试栈复用、不自起 |
| SFU | **7200** | `startStack` 自起（`go build` → `lib/.sfu-bin`，已 gitignore） |
| vite dev | **3100** | `startStack` 自起，代理指向 8180/7200 |
| vite preview | **4173** | PWA 门禁自起（`startPreview`：先 `vite build` 再 preview） |

全部可用环境变量覆盖：`XPLAT_SPRING_PORT` / `XPLAT_SFU_PORT` / `XPLAT_WEB_PORT` /
`XPLAT_PREVIEW_PORT` / `XPLAT_BACKEND_URL`。

**协作铁律：绝不杀死任意监听者。** 端口被占时 `assertPortFree` 抛错退出并报告占用
PID——占用者可能是 MySQL(3306)、其他会话的进程或别的项目（如 FireGuard:18080）。
`cleanup` 只回收本套件 `spawn` 的子进程（SIGTERM，2s 后仍存活才 SIGKILL，仍是自己的）。
旧版 `killPort`（SIGKILL 任意监听者）已删除。

## 前置

1. **隔离后端**：先启动 Spring(:8180，库 `flow_cross_platform`)：
   ```bash
   ./start-backend.sh          # 读本仓库根 .env.local；端口被占则退出报告，不杀进程
   ```
   需要 JDK17 + Maven + MySQL:3306。`.env.local`（gitignored）提供 `DB_PASSWORD` /
   `JWT_SECRET` / `FLOW_ADMISSION_SECRET` / `FLOW_INTERNAL_TOKEN`，并强制
   `SPRING_DATASOURCE_URL` 指向 `flow_cross_platform`、`SERVER_PORT=8180`、
   `SFU_BASE_URL=http://127.0.0.1:7200`、`FLOW_CORS_ORIGINS=http://localhost:3100,...`。
   产品注册限额是每来源每分钟 8 次、整机 30 次。矩阵从本机连续建号会超过它，
   所以这个隔离进程把四项登录/注册限额抬到 1000。产品部署不读这里的值。
   首次需建库（不改 `sql/**`，用隔离库名导入 schema）。测试栈复用此后端，不自起。
2. Go 工具链（首次 `startStack` 会 `go build` SFU 到 `lib/.sfu-bin`）。
3. `npm install`（装 `playwright-core`）。
4. 浏览器：CfT Chromium 与 playwright WebKit 需在 `~/Library/Caches/ms-playwright`。
   WebKit 缺失时 `npx playwright-core install webkit`。

SFU 与 Spring 必须共享密钥：`startStack` 从 `.env.local` 取 `SFU_ADMISSION_SECRET`
（= `FLOW_ADMISSION_SECRET`）与 `SFU_INTERNAL_TOKEN`（= `FLOW_INTERNAL_TOKEN`），
缺失则抛错。这样 SFU 才能校验 Spring 签发的一次性票据。

## 运行

```bash
npm test            # 跨浏览器×跨尺寸布局矩阵(8) + 双引擎媒体门禁(2)
npm run test:full   # 追加 13 项 Chromium 专项门禁（共 23 格）
npm run media       # 仅 Chromium 媒体门禁
npm run media:webkit# 仅 WebKit 媒体门禁
npm run probe:touch # 单项专项（其余见 package.json scripts）
```

栈只起一次，各 probe 探测 `:7200/:3100` 已在跑则复用，否则自起（端口被占即退出报告）。
PWA 门禁自带 `vite build` + preview(:4173) 生命周期，无需手动起预览。每个 probe 自带
watchdog，挂死不会拖垮矩阵。退出码 0 = 全过。

`lib/stack.js` 在加载时把本会话后端地址注入 `XPLAT_BACKEND_URL`，共享的
`../e2e/helpers.js`（`makeUser`/`makeRoom`）据此访问 :8180；主工程 e2e 不设此变量、
仍默认 :8080，互不影响。

## 结构

- `lib/stack.js` — 栈生命周期：`ensureBackend`（健康检查 :8180）、`assertPortFree`
  （占用即抛错，**不杀进程**）、`startStack`（build+起 SFU:7200 / vite:3100）、
  `startPreview`（build+起 preview:4173）、`waitHttp`、`readEnvLocal`。
- `lib/page.js` — 引擎启动、`AUDIO_SHIM`、`seedAuth`、`newPage`、`clickButton`、`joinViaUI`、`sampleInbound`。
- `start-backend.sh` — 启动隔离 Spring(:8180，库 `flow_cross_platform`)；端口被占退出报告。
- `probes/probe-layout.js` — 跨引擎×跨尺寸布局门禁（无 CDP，两引擎通用）。
- `probes/probe-webkit-media.js` — WebKit 全双工媒体门禁。
- `verify-media.js` — Chromium 媒体门禁（含可听输出断言）。
- `verify-matrix.js` — 矩阵编排器，逐格 spawn、收集证据、打印结果表。
- `probes/probe-*.js` — 专项门禁（多数 Chromium 专用：CDP 触控 / 安装提示 / 自动播放绕过）。
- RC2 回归：`probe-share-lifecycle.js`（共享生命周期：原生 ended / 重复停止 / 快速启停 / 启动失败释放）、
  `probe-mic-retry.js`（麦克风重试单发送轨）、`probe-ended-defense.js`（终止通知信任边界）。
  修复前基线证据在 `evidence/rc2-baseline/`。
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
- 媒体经原型级 WebAudio shim 注入真实音轨；信令、票据校验、ICE/DTLS、SFU 转发均为真实链路。