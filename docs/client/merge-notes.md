# 交接笔记 · 客户端跨平台分支 → Grok（主工程负责人）

> **当前 HEAD：RC2 修复链 `07117f7` → `e7b4f24` → `952b51b` → `17b4d0f` + 本轮 docs commit。**
> 分支 `feat/cross-platform` ｜ 工作树 `Flow-worktrees/cross-platform`。
> 第一轮迁移基线 `8e0f43f`（principal 的控制面 checkpoint，§0.1–§0.5）；第二轮把 self-host 集成检查点
> `cb07c34` 并入并完成联合验证（§0.6）；第三轮 RC2 客户端隐私与媒体生命周期修复（§0.7，基线 `a6e8389` = RC1）。
> 下面 §0 是迁移与联合验证记录；§1–§7 是上一轮 `feat/client-crossplatform`（基线 `860bf22`，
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
- **阻塞项已解除（详见 §0.6）**：GLM 的 `9ba8da7` 把 `SchemaPatch` 目录白名单配置化
  （`flow.schema.catalogs` / `FLOW_SCHEMA_CATALOGS`，未列出的库仍拒绝）。本会话据此在隔离环境声明
  `FLOW_SCHEMA_CATALOGS=flow_cross_platform`（**显式声明本进程可操作的库，非删除安全白名单**），
  `backend/**` 一行未改。隔离 Spring（JDK17，8180）正常启动；联合矩阵与控制面契约已在第二轮全部跑通。

### 0.6 第二轮：集成 self-host 检查点 + 联合验证（本次，HEAD `b697c8f`）

- **新集成检查点**：principal 把 `feat/deployment-ci`（GLM 自托管栈）并入控制面，形成 `cb07c34`
  （双亲 `9328ddc` + `7e6ca52`）。本会话用 `git merge --no-ff` 把 `cb07c34` 并入 `feat/cross-platform`
  → 合并 commit `b697c8f`（双亲 `7871608` + `cb07c34`）。第一轮 11 个客户端 commit 经 `1c95e79`
  的第二父原样保留（SHA/作者/粒度不变），未 squash。`9ba8da7` 已是 HEAD 祖先
  （`git merge-base --is-ancestor 9ba8da7 HEAD` 成立），配置化 SchemaPatch 确在合并树中。
- **本次测试环境/探针修复（均 `frontend/test/xplat`，未碰应用代码与冻结协议）**：
  - `start-backend.sh`：`FLOW_SCHEMA_CATALOGS` 默认 `flow_cross_platform`；`FLOW_CORS_ORIGINS` 增列预览 :4173
    （PWA 生产预览门禁的 POST join 带 `Origin:4173`，旧白名单只 :3100 → 403 → 退回首页，详见 known-limitations §1.5）。
  - `probe-reconnect.js`：修正过期假设（`max=1/attempts=1` + 失败标题「信令重连没有成功」），RECONNECT_PASS。
  - `lib/page.js`：join helper 的 `waitForFunction` 改用正确三参签名（honor 20s/300ms）。
  - 新增 `probe-control-plane.js`（13 项控制面契约联合断言）与 `probe-history-admin-mobile.js`（历史/管理页移动体验）。
- **联合验证结果（隔离栈 8180/7200/3100/4173，库 `flow_cross_platform`）**：
  - **完整 20-cell 矩阵 20/20**（8 布局 + 2 双引擎媒体 + 10 Chromium 专项；含 corrected `lib/page.js` 重跑），
    证据 `evidence/matrix.json`；旧基线 20/20 归档于 `evidence/pre-control-plane/`，不被本轮替代。
  - **控制面契约 13/13**（`evidence/control-plane.json`）：admission ticket（`v1.` + pc connected）、
    Spring ICE 拉取并应用、伪造票/已消费票拒绝、重连换票（**conn_gen 1→2 / reconnect_count 0→1**）、
    REST leave 200、主持人顺延（host→guest）、REST end 200、房间 status=0、SFU probe 404 `{peers:0,present:false}`、
    信令 socket 全关、已结束房间拒绝入会（退回首页）。
  - **历史/管理页移动体验 5/5**（`evidence/history-admin-mobile.json`，390×844）：历史页列出已结束房间
    （`.st.off` + `.row.dead` + 筛选 chips）、管理页 ADMIN 重登 200 显示 4 张健康卡（`dbName=flow_cross_platform`，非拒绝）、
    两页 `scrollWidth=innerWidth=390` 无横向溢出；截图 `evidence/history-mobile.png` · `admin-mobile.png`（gitignore）。
  - **Chromium + WebKit 双向音频**：media/chromium 与 media/webkit 均 `audibleA/B=true`（真 WebRTC/ICE/DTLS/SFU）。
  - **PWA 生产构建**：gate/pwa 在 vite build + preview :4173 验证可安装 + 会中不弹更新横幅。
- **重点核验项**（自动播放 / 音频连续性 / 共享画面 / 停止共享 / 触控批注 / 前后台切换 / 重连）均由上述矩阵专项覆盖并通过；
  实体手感仍按 `acceptance.md` 由持设备者确认，**自动化通过 ≠ 实体通过**。
- **集成建议**：本分支可评审合并（方式与时机由 principal 决定，本分支不 push）。合并时取 `frontend/` 客户端改动
  与 `frontend/test/xplat` 隔离 harness；`backend/**` 无需任何客户端侧改动（SchemaPatch 已由 9ba8da7 配置化）。
  自托管/预览部署须把真实访问源加入 `FLOW_CORS_ORIGINS`，并按进程声明 `FLOW_SCHEMA_CATALOGS`。

### 0.7 第三轮：RC2 客户端隐私与媒体生命周期修复（本次，基线 `a6e8389` = RC1）

- **任务来源**：`sonus-review-handoff/client-media-review.md` + `rc1-final-review.md`。本会话负责
  **F6（共享生命周期）/ F10（麦克风重试）/ F1（客户端防御面）/ F8（客户端验收文档）**。
  开局确认工作树干净后 `git merge --ff-only a6e8389` 快进到 RC1。
- **Commit 链（回归先行，逐项修复）**：
  1. `07117f7` test(xplat)：三个 RC2 回归探针 + **RC1 基线证据**（`evidence/rc2-baseline/`）。
     基线逐项实证缺陷触发条件：share-lifecycle 5 FAIL（预览未挂 / 双广播 / 同 tick 双击后仍共享 /
     协商窗口 ended 卡死 / 启动失败泄漏 live 采集轨）；mic-retry 6 FAIL（2 sender / 旧轨 live / offers 1→2）；
     ended-defense 1 FAIL（casing-bypass 拆会；plain/from-spoof 被服务端白名单拒绝，真实结束 from=absent 契约成立）。
     三探针挂入 `--full` 矩阵（20→23 格），watchdog 适配 150s 单格上限。
  2. `e7b4f24` fix(frontend)：**F6** — 页面是共享结束策略唯一责任方；`startScreenShare({onEnded})`
     采集后立即接线（覆盖协商异步窗口）；启动失败释放采集轨；删除 `restoreCamera` 分支与无调用者的
     `enableVideo()`（**共享结束绝不请求摄像头**）；页面 promise 串行队列 + 幂等停止 + nextTick 预览。
     gate/share-lifecycle **17/17**。
  3. `952b51b` fix(frontend)：**F10** — `sfu-client.retryMic()`：有 audio sender 走 `replaceTrack`
     （零协商），无 sender（入会被拒）才 publish 一次；旧轨 stop+移除，失败释放新轨。gate/mic-retry **10/10**。
  4. `17b4d0f` fix(frontend)：**F1** — `meeting-ended` 带 `from` 一律忽略（服务端关房通知无 from，
     参会者广播被 handleBroadcast 强制覆写 From）。gate/ended-defense **6/6**。
  5. *(本轮 docs)*：D13–D15、known-limitations §3.7–3.9、acceptance F8 修正 + §1.14/1.15 实体项、协作反馈。
- **实证修正评审表述（F6）**：两个 `onended` 是**属性赋值**，正常路径页面赋值在同一微任务 drain 内
  覆盖 sfu-client 赋值，**不是「双监听器必然同时触发」**。真实暴露面是协商异步窗口、启动失败泄漏、
  快速启停竞态与摄像头分支（详见 design-decisions D13 / known-limitations §3.7）。
- **联合验证（隔离栈 8180/7200/3100/4173，库 `flow_cross_platform`，JDK17）**：
  - **完整 23-cell 矩阵 23/23**（8 布局 + 2 双引擎媒体 + 13 Chromium 专项，含三个 RC2 新门禁），
    证据 `evidence/matrix.json`；RC1 的 20/20 记录不被本轮替代（基线证据在 `evidence/rc2-baseline/`）。
  - **控制面契约 13/13 重跑**（`evidence/control-plane.json`）：admission/换票/leave/end/主持人顺延/
    已结束房间拒绝入会等全部保持——F1 客户端防御未触碰服务端契约。
  - **历史/管理页移动体验 5/5 重跑**（`evidence/history-admin-mobile.json`）。
  - **生产构建通过**（`vite build`，gate/pwa 另在 preview :4173 验证可安装 + 会中不弹更新横幅）。
- **模块边界**：仅 `frontend/` + `docs/client/`（+ `docs/collab/changes.md` 反馈通道）。
  **`sfu/**`、`backend/**`、`deploy/**` 一行未改**。三项他模块反馈已走协作契约：
  ① SFU 广播载荷归一化（F1 服务端主修，Grok）；② `deploy/test/device-checklist.md` §3 摄像头验收项
  与无摄像头产品决策冲突（GLM；该文件 CA 指纹顺序已正确，无需改）；③ `docs/product/rc1.md`
  「eight WebKit layout cells」应为 4 WebKit 布局格（8 格是两引擎合计，Grok）。
- **诚实边界**：合成 ended（dispatchEvent）≠ 实体原生停止栏；WebKit = 引擎构建非实体 Safari/iOS。
  原生停止栏与麦克风拔插重试的实体手感列入 acceptance §1.14/§1.15 与 known-limitations §4，
  **通过前不标注实体通过**。未 push、未改 main、未发布 Release。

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