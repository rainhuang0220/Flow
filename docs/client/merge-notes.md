# 交接笔记 · 客户端跨平台分支 → Grok（主工程负责人）

> **本轮已迁移到 control-plane 基线。** 当前分支 `feat/cross-platform` ｜ 工作树
> `Flow-worktrees/cross-platform` ｜ 基线 `8e0f43f`（principal 的控制面 checkpoint）。
> 下面 §0 是本轮迁移记录；§1–§7 是上一轮 `feat/client-crossplatform`（基线 `860bf22`，
> 工作树 `client-xplatform`）的历史交接，保留作checkpoint，其端口/库名为旧值。
> **全部本地 commit，未 push，未改 main，未直接集成进主工程分支。**

---

## 0. 本轮：迁移到 control-plane 基线（feat/cross-platform）

### 0.1 迁移方式与 commit 保全

- 用 `git merge --no-ff`（`merge.conflictStyle=zdiff3`）把 `feat/client-crossplatform`
  的 **11 个逻辑 commit 整体并入** `feat/cross-platform`，合并 commit `1c95e79`
  （双亲 `8e0f43f` + `74fee8e`）。**11 个 commit 的 SHA/作者/粒度全部经第二父保留**，
  非一次性 squash。历史分支 `feat/client-crossplatform`（`74fee8e`）原样保留，未删未改。
- 迁移后本轮新增 commit：`98f02e5`（测试环境隔离）、`95c3e64`（契约变更请求）。

### 0.2 重叠文件与冲突处理决策（语义合并，非机械 ours/theirs）

| 文件 | 决策 |
| --- | --- |
| `frontend/src/main.js` | 同时保留 principal 的 `initAuth()` 与我的 `initPwa()`（两条 import 与调用都在）。 |
| `frontend/src/utils/sfu-client.js` | **整文件取 principal 版**（`--ours`）。该文件属禁改边界，拥有票据刷新 / conn_gen / reconnect 语义。我旧的 `retryNow()` 弃用；`manualReconnect` 改调公开 `reconnect()`（耗尽后一次新尝试并换票）。 |
| `frontend/src/views/HomePage.vue` | 自动合并：principal 的历史/管理入口 + 已结束会议拒绝，叠加我的 `joinErrorInfo` 入会错误文案。 |
| `frontend/src/views/MeetingPage.vue` | 共享文件，7 处 hunk 语义合并（我拥有布局/触控/安全区/键盘；principal 拥有 `connHint`/`failureTitle`/`failureDetail` 文案）。详见 §0.3。 |
| `frontend/vite.config.js` | 共用代理改为 **环境变量可覆盖**（`VITE_API_PROXY`/`VITE_SFU_PROXY`），各会话指向自己的端口；默认值 8080/7100 不变。 |

### 0.3 MeetingPage 关键合并点

- **麦克风诊断统一到 principal 的 `connHint`/`classifyPermission`**：删除我并行引入的
  `micError` ref 及其全部赋值（避免两套诊断对同一错误给出冲突文案）。`armMicEndedWatch`
  改用 `problem('device_missing', …)`；`retryMic` 用 `e.diagnostic`。`mediaErrorInfo` 仅保留给屏幕共享。
- **语音优先**：每个远端 peer 专用 **非静音 `<audio>`**（video 恒 muted）——principal 版缺此，保留我的。
- **共享停止定格修复**：远端画面 `v-if="stream[0] === sharingPeerId && hasVideo(stream[1])"`，以共享态广播门控。
- 同时保留 principal 的 `passiveHint` 横幅与我的 `blockedCount` 自动播放横幅。
- 保留我的 bfcache `pagehide`(persisted→skip leave)/`pageshow`(persisted→resumeLevelCtx) 与
  带 `Authorization` 的 fetch keepalive leave；保留 principal 的 `joinErrorText` 与票据接线
  （`joinToken` / `refreshTicket` 经 `meetingStore.reissueTicket`）。
- `mediaErrors.js` 的 `joinErrorInfo` 网络分支改为委托 principal 的 `classifyApiError`（消除重复诊断）；
  该函数保留（HomePage 仍用）。

### 0.4 测试环境隔离（commit `98f02e5`）

- **删除 `killPort`**（旧版 SIGKILL 任意监听者，违反协作铁律）。`assertPortFree` 改为占用即抛错退出并报告 PID。
- 本会话端口：Spring **8180** / SFU **7200** / vite **3100** / preview **4173**，库 **`flow_cross_platform`**。
  `cleanup` 只回收自己 spawn 的子进程。MySQL(3306)、FireGuard(18080)、其他会话进程均未触碰。
- `start-backend.sh`：启动隔离 Spring，**固定 JDK17**（本机默认 JDK25 会让 Lombok 不生成 getter/构造器 → 编译失败）。
- `helpers.js`：**加性** `XPLAT_BACKEND_URL` 覆盖，默认仍 8080（principal 的 e2e 不受影响）；
  `lib/stack.js` 加载时注入本会话后端地址，xplat probe 均先 require stack 再 require helpers。
- `startPreview`（vite build + preview）让 PWA 门禁自包含、可复现，无需手动起预览。

### 0.5 新基线验证状态

- **已验证（无需联合后端）**：`npm run build` ✓（含 HistoryPage/AdminPage/mediaErrors chunk）；
  `node --test connection-diagnostics.test.js public-config.test.js` **6/6 ✓**；SFU `go build` ✓；
  `flow_cross_platform` schema 完整（admit_seq / conn_gen / media_revoke 均在）；隔离端口空闲。
- **阻塞项（Task 3 联合矩阵）**：principal 的 `SchemaPatch`（无条件 `ApplicationRunner`）目录白名单
  只认 `flow_capstone`/`flow_capstone_test`，对 `flow_cross_platform` 抛
  `IllegalStateException: refusing to patch schema`。隔离 Spring 在 JDK17 下**编译通过、Tomcat 起、
  上下文刷新、Hikari 连库成功**，仅在该 guard 处失败退出。`backend/**` 非本会话可改，已按契约把
  **加性一行白名单扩展**请求写入 `docs/collab/changes.md`（commit `95c3e64`），未自行修改后端。
  该请求被应用前，联合 Spring+SFU 门禁无法运行；harness/端口/schema 均已就绪，应用后即可跑。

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