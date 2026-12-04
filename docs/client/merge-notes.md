# 交接笔记 · 客户端跨平台分支 → Grok（主工程负责人）

分支：`feat/client-crossplatform` ｜ 基线：`860bf22` ｜ 工作树：`Flow-worktrees/client-xplatform`
**全部本地 commit，未 push，未改 main，未触碰主工作树（`feat/capstone-control-plane`）的未提交工作。**

---

## 1. 模块边界（遵守情况）

- 应用代码改动 **仅限 `frontend/`**。
- **未修改服务端协议、SFU 代码、后端代码或公共配置**。SFU（pion/Go）与后端（Spring Boot）只读诊断。
- **不需要契约变更**：本轮唯一跨浏览器媒体疑点（WebKit 第二加入者订阅失败）已定位为 **测试 harness 伪影**，修复只在 `frontend/test/xplat`，与应用/服务端无关（见 §3）。
- 新增文档在 `docs/client/`（acceptance / known-limitations / design-decisions / merge-notes），不改 `docs/frontend-design.md`、`docs/simulcast-design.md`。

## 2. Commit 清单（基线之后）

| commit | 内容 |
| --- | --- |
| `a5a3d5f` | refactor：抽出音频电平引擎 + 设备自检面板 |
| `bdd316a` | feat：能力探测 + 人性化媒体/入会错误文案 |
| `da5491e` | feat：真实移动适配（动态视口/安全区域/响应式控制坞） |
| `95a60b7` | feat：触控批注加固 + 底栏拖拽关闭 |
| `3659d79` | fix：恢复纯音频远端输出 + 自动播放韧性 |
| `27b9c0b` | feat：连接与设备生命周期韧性 |
| `ea785e1` | feat：媒体连接诊断面板 |
| `e179014` | feat：安全轻量 PWA |
| `c424479` | test：跨浏览器 × 跨尺寸客户端测试体系 |
| `6016ea0` | fix：共享停止后远端定格磁贴 + gate/share-stop 回归门禁 |
| *(本轮 docs)* | docs：docs/client 验收手册/已知限制/设计决策/交接笔记 |

## 3. WebKit 订阅疑点：定性为 harness 伪影（无需服务端改动）

- **现象**：playwright WebKit 下第二加入者 remoteStreams=0、收不到 server offer。
- **三方定位**：① 客户端 SDP/WS 抓包：B 收到 0 个 server offer，初始 offer SDP 两引擎结构一致；② SFU debug 日志：WebKit **首加入者 A 的 track 从未注册**（无 "track published"），B 的注册了；③ getStats：A out=0、localAudio muted=true、shimCtxs=[]。
- **根因**：playwright WebKit ① init 后替换 `navigator.mediaDevices` 实例（绕过实例级 shim）；② 内置 mock 音频对 **首加入者** 给静音轨 → outbound=0 → 服务端 `OnTrack` 不触发 → track 不注册 → 第二加入者无从订阅。**这是 mock 媒体伪影，不是应用缺陷，也不是 SFU 缺陷。**
- **修复（仅测试侧）**：`xplat/lib/page.js` 的 AUDIO_SHIM 改装在 `MediaDevices.prototype` + 共享 AudioContext 首个可信手势 resume + `Promise.race([resume,500ms])`。修复后 WebKit 双端真实出声、全双工通过。
- **结论**：SFU 的 `InitialNegotiated` 守卫、`SubscribePeer`、glare guard 行为 **均正确**，无需改动。永久回归门禁 `probe-webkit-media.js`。

## 4. 本轮应用代码修复（frontend 模块内）

**共享停止后远端磁贴定格末帧**（`MeetingPage.vue` 远端磁贴）：
- SFU 停转发后远端视频轨 **仍 live 不 ended**，原 `hasVideo` 只数轨道 → 定格磁贴残留。
- 改为 `v-if="stream[0] === sharingPeerId && hasVideo(stream[1])"`，以共享态广播门控画面。
- 迟到者由既有 `onPeerJoined` 补发 `screen-share-start` 覆盖（已验证）。
- 回归门禁 `gate/share-stop`：早期观看者 + 迟到者 + 两端停止回退，证据 `evidence/share-stop.json`。
- **不涉及服务端**：SFU 保持轨道 live 是其既有行为，前端据共享态渲染即可，无需 SFU 改 track 生命周期。

## 5. 如何跑测试

```bash
# 前置：后端 :8080 已起（JDK17 + MySQL，隔离库 flow_client_baseline）；Go；npm install
cd frontend/test/xplat
npm test            # 布局矩阵(8) + 双引擎媒体(2) = 10 格
npm run test:full   # 追加 10 项 Chromium 专项 = 20 格
npm run media:webkit# 仅 WebKit 全双工媒体
npm run probe:share-stop  # 仅共享停止定格门禁
```

- 栈只起一次，各 probe 复用 :7100/:3000；每 probe 自带 watchdog。
- **最近一次 full 运行：20/20 passed**，证据 `evidence/matrix.json`（逐格 pass/exit/token/耗时）。
- WebKit 缺失：`npx playwright-core install webkit`。CfT Chromium 与 WebKit 在 `~/Library/Caches/ms-playwright`。
- 详见 `frontend/test/xplat/README.md`。

## 6. 诚实边界（务必随成果一起传达）

- **WebKit = playwright 引擎构建，非实体 Safari/iOS**。验证引擎层兼容，**不冒充实体 iPhone 测试**。
- **自动化通过 ≠ 实体通过**。实体 macOS/Windows/Android 验收手册 + iPhone 兼容性证据见 `docs/client/acceptance.md`。
- 扬声器输出路由（setSinkId）**已探测未实现**，有意延后；iOS 后台保活等待实体确认。详见 `docs/client/known-limitations.md`。

## 7. 待 Grok 确认 / 后续可选项

- 无阻塞项。分支可评审合并（合并方式与时机由 Grok 决定，本分支不 push）。
- 可选后续：setSinkId 按设备输出路由（仅 Chromium，能力守卫）——属 mandate「音频路由」尚未落地部分，已记录为 deferred，非本轮范围。
- 实体验收由持设备者按 `acceptance.md` 执行，失败项回填 `known-limitations.md`。