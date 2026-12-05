# Flow 客户端已知限制与缺陷日志

诚实记录边界。**自动化通过 ≠ 实体通过；引擎构建通过 ≠ 实体 Safari/iOS 通过。**
本文件区分三类：① 测试装置/环境限制 ② 平台固有限制（含降级应对）③ 已修复缺陷日志（附回归门禁）。

---

## 1. 测试装置 / 环境限制

### 1.1 macOS 26 · Chrome fake-audio 采集挂死
- **现象**：`--use-fake-device-for-media-stream` 的 **音频** 采集在 macOS 26（darwin 25.5.0 arm64）挂死；video fake 正常。
- **影响**：仅自动化测试装置，**与实体硬件无关**。实体 Chrome/Safari 用真实麦克风不受影响。
- **应对**：`xplat/lib/page.js` 的 `AUDIO_SHIM` 用 `OscillatorNode → MediaStreamAudioDestinationNode` 合成真实 `MediaStreamTrack`。WebRTC/ICE/DTLS/SFU 全部保持真实，只替换「采集设备」这一层，shim 不进应用代码。

### 1.2 playwright WebKit · mock 音频首加入者静音
- **现象**：playwright WebKit ① 在 init 脚本后 **替换 `navigator.mediaDevices` 实例**（实例级 getUserMedia 覆盖被绕过）；② 其内置 mock 音频对 **首个加入者** 给 **muted 静音轨** → outbound RTP=0 → 服务端 `OnTrack` 不触发 → track 不注册 → 第二加入者 `SubscribePeer` 找不到可订阅轨 → 无 subscribe offer。
- **定性**：**测试装置伪影，不是应用缺陷，也不是服务端缺陷**。三方证据定位：客户端 SDP/WS 抓包（B 收到 0 个 server offer）、SFU debug 日志（A 的 track 从未注册）、getStats（A out=0、localAudio muted=true、shimCtxs=[]）。
- **应对**：shim 装在 **`MediaDevices.prototype`**（对替换后的实例仍生效）+ **共享 AudioContext 在 init 创建、首个可信手势 resume**（capture 阶段 pointerdown/click/keydown/touchstart）+ `Promise.race([resume, 500ms])` 防 getUserMedia 挂死。修复后 WebKit 双端真实出声、全双工通过（`evidence/webkit-media.json`）。
- **残留**：该修复只在测试 harness。实体 Safari 用真实采集，无此问题。

### 1.3 WebKit = 引擎构建，非实体 Safari / iOS
- `xplat` 的 WebKit 是 **playwright 的引擎构建**，验证 WebKit 引擎层的媒体/布局/渲染兼容。
- **不冒充实体 iPhone 测试**。实体 iPhone 验收见 `acceptance.md` §5.4 清单，由持有设备者补做。
- CDP（触控注入、`beforeinstallprompt`、自动播放绕过）为 **Chromium 特有**，相应专项只在 Chromium 跑；WebKit 侧覆盖媒体 + 布局 + 渲染。

### 1.4 自动化未覆盖的实体维度
真实 OS 权限弹窗、真实扬声器/麦克风硬件路由、真实触控手感、真实锁屏/来电中断、真实网络切换（WiFi↔蜂窝）、
真实发热降频——这些 **只能实体确认**，自动化不声称覆盖。

### 1.5 新基线（control-plane）联合测试环境
- **JDK17 必需**：本机默认 JDK 为 25，项目 `java.version=17`，parent 管理的 Lombok 在 JDK25 上
  **不生成 getter/构造器/builder** → 后端整片编译失败（`找不到符号 getId()/getLeaveTime()`、构造器无法应用）。
  `start-backend.sh` 已固定 Homebrew `openjdk@17`（`java_home -v 17` 在本机不可靠，会回退到 25）。JDK17 下编译通过。
- **SchemaPatch 目录白名单（已解决，无需改后端）**：GLM 的 `9ba8da7` 把白名单配置化
  （`flow.schema.catalogs` / 环境 `FLOW_SCHEMA_CATALOGS`，逗号分隔，默认仍是两个 capstone 库，
  **未列出的库依旧拒绝**）。本会话据此在隔离环境显式声明 `FLOW_SCHEMA_CATALOGS=flow_cross_platform`
  （**不是删除安全白名单，而是声明本进程允许操作的库**），`backend/**` 一行未改。
  `flow_cross_platform` schema 已完整（admit_seq / conn_gen / media_revoke 均在），SchemaPatch 的每个 patch
  在该库都是幂等 no-op，此前仅名字 guard 挡住启动。`9ba8da7` 已随集成检查点 `cb07c34` 并入本分支
  （`git merge-base --is-ancestor 9ba8da7 HEAD` 成立）；隔离 Spring（JDK17，8180）正常启动并通过健康检查。
- **端口隔离**：本会话 Spring 8180 / SFU 7200 / vite 3100 / preview 4173，库 `flow_cross_platform`。
  旧 `killPort`（SIGKILL 任意监听者）已删除，改为占用即退出报告；只回收自己 spawn 的子进程。
- **CORS 预览源白名单（测试环境缺口，已修）**：PWA 门禁用 vite **生产预览 :4173**（非 dev :3100）。
  vite 代理 `changeOrigin:true` 改写 Host 但**透传浏览器 Origin**，故预览页 POST `/api/meeting/join` 带
  `Origin: http://localhost:4173`；若 `FLOW_CORS_ORIGINS` 只列 :3100 → Spring 返 **403 Invalid CORS request**
  → MeetingPage catch → 退回首页（表现为「会中更新横幅门禁」失败）。**这不是客户端/后端代码缺陷，是测试环境白名单缺口**。
  已在 `.env.local` 与 `start-backend.sh` 把 :4173（localhost/127.0.0.1）显式入 `FLOW_CORS_ORIGINS`。
  实体生产/预览部署须把真实访问源加入 `FLOW_CORS_ORIGINS`（见 self-host 指南）。
- **重连门禁的过期假设（测试侧，已修）**：`probe-reconnect.js` 旧版把 `_maxReconnectAttempts=0`，
  使 `_reconnectAttempts` 停在 0——这是真实重试永远不会出现的状态，导致 `connect()` 跳过 `refreshTicket`
  复用已消费票据；且等待的失败标题是旧文案「连接已断开」，而合并后 `onReconnectFailed` 设「信令重连没有成功」。
  改为 `max=1/attempts=1` + 正确标题后 RECONNECT_PASS。**应用重连语义（principal 的 sfu-client）未改**。
- **waitForFunction 签名（测试 harness，部分修，良性残留）**：Playwright `waitForFunction(fn, arg, options)`
  的 options 是**第三参**。共享 `lib/page.js` 的 join helper 与本次新增 probe 已用正确签名（`fn, null, {timeout,polling}`）。
  13 个历史 gate probe 仍把 `{timeout}` 误置第二参——**良性**：默认 30s 超时比各 probe 预期（5–25s）更宽松、
  raf 轮询比 300ms 更快，故所有 PASS 结果不变，仅失败路径延迟受影响（cell watchdog 仍兜底）。
  为避免无意义 churn 未逐一改历史文件，如实记录为已知 harness nit。
- **newPage 的 `shim` 参数语义（RC2 发现，harness nit）**：`lib/page.js` 的 `newPage({shim})` 只做真值判断——
  传函数（如 probe-share-stop 的 `shim: DISPLAY_SHIM`）**不会安装该函数**，安装的仍是 AUDIO_SHIM；
  probe-share-stop 的屏幕画面实际来自 `--use-fake-device-for-media-stream` 的 fake 采集，门禁语义不受影响。
  RC2 新探针一律在 `newPage` 之后 **显式 `addInitScript(SHIM)`**，保证包装链在 AUDIO_SHIM 之上。
  历史文件未改（避免 churn），如实记录。

---

## 2. 平台固有限制（含降级应对）

### 2.1 iOS / Safari 自动播放需用户手势
- 无手势的 `HTMLMediaElement.play()` 与 `AudioContext.resume()` 会被拒（NotAllowedError / suspended）。
- **应对**：`useMediaPlayback` 登记被挡元件（仅 unmuted 承载声音者计入 `blockedCount`，避免 muted 视频误报），
  给全局「轻触恢复声音」出口，并在 pointerdown/keydown/visibilitychange(visible)/pageshow 重试。
- **状态**：代码路径已实现并经 Chromium 模拟门禁（gate/autoplay-block）；**实体 Safari 手势恢复手感待实体确认**。

### 2.2 移动浏览器不能主动屏幕共享
- iPhone Safari（含 iOS 上所有浏览器，均 WebKit）与 Android Chrome **不开放主动 `getDisplayMedia`**。
- **应对**：`capabilities.screenShareBlock='mobile'` → 共享按钮降级 + 解释文案
  「此设备不支持屏幕共享 / 你仍可观看他人共享并批注；发起共享请用桌面端」。**不假设移动端能主动共享，不静默藏按钮**。
- 移动端仍可 **观看** 桌面端共享并 **触控批注**（gate/touch 验证）。

### 2.3 扬声器输出路由（setSinkId）未实现
- `capabilities.setSinkId` 已探测（Chromium=true，WebKit=false），但 **应用未用它做按设备输出路由**。
- 远端声音跟随 **系统默认输出**；设备测试面板的「扬声器测试」是经 AudioContext 向默认输出播蜂鸣，**不是输出设备选择**。
- **状态**：有意延后（deferred）。若后续实现，须 `setSinkId` 能力守卫（仅 Chromium），WebKit 降级为跟随系统。
- 这是 mandate「音频路由」中 **尚未落地** 的部分，如实记录，不声称已实现。

### 2.4 iOS 后台 / 锁屏 WebRTC 保活（不确定）
- iOS 对后台 WebRTC 限制严格。应用有 visibilitychange/pageshow 重试与 `armMicEndedWatch`，
  但 **回前台能否真正自愈需实体 iPhone 确认**。未声称已验证。

### 2.5 非安全上下文（HTTP 局域网）
- `getUserMedia`/`getDisplayMedia` 仅 HTTPS/localhost 开放。HTTP LAN-IP 访问会整体禁用采集。
- **应对**：`mediaErrors.insecure-context` 明确文案 + 引导改 HTTPS。实体手机验收须按 `acceptance.md` §0.2 走 HTTPS/隧道。

---

## 3. 已修复缺陷日志（附回归门禁）

### 3.1 纯音频远端听不到（voice-first 静默）— 已修复 `3659d79`
- **根因**：WebRTC 远端音频需要 **输出 sink**（media 元件 srcObject 或 WebAudio destination）。
  原实现 AnalyserNode `source→analyser` 只做电平分析，**不播放声音** → 看到磁贴却听不到人。
- **修复**：每个远端 peer 常驻 **专用 unmuted `<audio>` 元件**（声音唯一通路，不依赖视频轨）；视频元件永远 muted（只负责画面）。
- **回归门禁**：`verify-media.js` / `probe-webkit-media.js` 的 **可听输出断言**（`audibleA/B`：元件 srcObject && !paused && !muted && live audio track），非仅 RTP 字节。

### 3.2 共享停止后远端磁贴定格末帧 — 已修复 `6016ea0`
- **根因**：SFU 停止转发后，远端视频轨 **仍保持 `live`（不触发 ended）**，但不再有新帧。
  原 `hasVideo(stream)` 只数 `getVideoTracks().length>0`，轨道仍在 → `<video v-if>` 继续渲染 → **定格末帧磁贴残留**。
  且 `screen-share-stop` 广播在 SFU 重协商 **之前** 到达，仅清 `sharingPeerId`（角标/批注退出），不触发视频轨移除。
  **单靠 liveness 检查无法修复**（轨道一直 live）。
- **实证**：`probe-share-stop.js` 修复前 — A 停止后 B 在 +4000ms 仍有 1 个 `<video>`，track `readyState:"live"`、`currentTime` 定格 0.19。
- **修复**：远端画面渲染门控改为 `stream[0] === sharingPeerId && hasVideo(stream[1])`。
  无摄像头产品里远端视频即共享，共享态以 `sharingPeerId` 广播为准（已驱动角标/批注/主讲布局）。
  停止共享 → `sharingPeerId=null` → v-if false → 回到头像 fallback；`setVideoRef(null)` 同步 detach 播放登记；`<audio>` 无 v-if，声音不断。
- **迟到者**：`onPeerJoined` 里共享者补发 `screen-share-start`，迟到者 `sharingPeerId` 被置位 → 仍能看到进行中的共享（已验证）。
- **回归门禁**：`gate/share-stop`（`probe-share-stop.js`）— 断言 ① 早期观看者停止后无残留 video ② **迟到者能看到共享** ③ 停止后两端均无残留 video、角标清除。证据 `evidence/share-stop.json`。

### 3.3 Vue 函数 ref 无限渲染循环 — 已修复（早期）
- **根因**：Vue 每次 patch 都调用函数 ref；ref 回调内写渲染依赖的响应式状态 → 无限循环。
- **修复**：元件登记 store 用 **非响应式普通对象 + 幂等守卫**（`setVideoRef`/`setAudioRef` 同元素重复 patch 直接 return）。

### 3.4 useMediaPlayback 误报声音被挡 — 已修复 `3659d79`
- **根因**：muted 视频/本地共享预览被挡也计入 blockedCount → 误报「声音被拦截」。
- **修复**：只统计 `blocked && !muted` 的承载声音元件。

### 3.5 诊断复制按钮被控制坞遮挡 — 已修复 `ea785e1`
- **修复**：`.drawer-list padding-bottom:96px`，抽屉内容不被贴底控制坞遮挡。

### 3.6 自动播放拦截门禁断言对象错误 — 已修复（测试侧）
- **根因**：Chrome 对 MediaStream(srcObject) 自动播放豁免（授麦克风后），直接断言 element.paused 测不到拦截路径。
- **修复**：mock `HTMLMediaElement.prototype.play` 拒 NotAllowedError 直到可信手势，**断言应用横幅**（非 element.paused）。gate/autoplay-block。

### 3.7 屏幕共享生命周期缺陷组（RC2 F6）— 已修复 `e7b4f24`
- **根因（逐项实证，修正评审「两个 onended 都触发」的表述）**：`onended` 是**属性赋值**，正常成功路径里页面赋值在同一微任务 drain 内覆盖 sfu-client 赋值，**不是双监听器必然同时触发**。真实暴露面：
  ① ended 在启动协商**异步窗口**内触发（`replaceVideoTrack → renegotiate → createOffer` 的 await 期间）时两边都未接线 → 共享态卡死（基线：sharing=true、轨道 live）；
  ② 启动失败只 log+rethrow → **已采集 live 轨泄漏**（基线：第 9 条 display 轨仍 live）；
  ③ 停止无幂等守卫、广播无条件 → 重复 ended 产生**重复 screen-share-stop 广播**（基线：2 次）；
  ④ 本地预览在 v-if 磁贴渲染**前** attach（ref 为 null）→ **srcObject 从未挂上**（基线：hasSrc=false）；
  ⑤ `restoreCamera=true` 默认分支会请求摄像头——页面虽传 false 避开，分支存在本身违反无摄像头决策。
- **修复**：见 design-decisions D13（单一结束责任方 + 立即接线 + 失败释放 + 串行队列 + 幂等停止 + nextTick 预览 + 删除摄像头分支/enableVideo）。
- **回归门禁**：gate/share-lifecycle **17/17**（原生 ended 合成、重复停止、快速启停、同 tick 双击、窗口 ended、启动失败、无摄像头调用、音频连续）。基线 5 FAIL 归档 `evidence/rc2-baseline/share-lifecycle.json`。
- **诚实边界**：合成 ended（`dispatchEvent`）**不改 readyState**，不等价于真实原生停止栏；实体 Chrome/Safari 停止栏行为是 acceptance §1.14 实体项，**未声称已实体验证**。

### 3.8 麦克风重试产生重复音轨（RC2 F10）— 已修复 `952b51b`
- **根因**：页面 retryMic = `initLocalStream`（覆盖 localStream **不停旧轨**）+ `publish`（新轨绕过 `senders.some(s=>s.track===track)` 去重）→ 第二个 audio m-line + 重复 offer。
- **实证（基线）**：设备丢失重试后 **2 audio sender / 2 transceiver**、旧轨仍 **live**（采集未释放）、offers **1→2**；对端虽仍能听到声音（audio-continues PASS），但发送面已 duplicated。
- **修复**：见 D14（`sfu-client.retryMic()`：有 sender 走 replaceTrack 零协商，无 sender 才 publish 一次；旧轨 stop+移除；失败释放新轨）。
- **回归门禁**：gate/mic-retry **10/10**（拒绝入会重试 + 两轮设备丢失：senders=1、旧轨 ended、offers 1→1、对端音频字节持续增长）。基线归档 `evidence/rc2-baseline/mic-retry.json`。

### 3.9 伪造 meeting-ended 拆会（RC2 F1 客户端面）— 客户端防御已落 `17b4d0f`
- **根因**：页面 `onMessage` 不区分通知来源。SFU `allowedBroadcast` 用 Go `encoding/json`（大小写不敏感 + 后键覆盖）→ `{"type":"meeting-ended","Type":"chat"}` 过白名单（读 "chat"），浏览器读 `data.type="meeting-ended"` → 受害者拆会。
- **实证（基线）**：casing-bypass 拆掉受害者（path=/、endedToast=true）；plain-forged / from-spoof 被白名单拒绝（只回发送者 error，受害者无感）；真实主持人结束的信封 **from 缺失**（`peer.SendJSON` 无 From），REST end 200、全员退出。
- **修复（客户端防御）**：见 D15——`meeting-ended` 带 from 一律忽略。gate/ended-defense **6/6**（三种伪造 + 真实结束 from=absent 契约，独立房间防级联污染）。
- **未解决（服务端主修，已走协作契约反馈）**：SFU 广播**载荷归一化**（按解析结果重 marshal 或拒绝重复/变体键）。在服务端修复落地前，客户端防御是 casing-bypass 的唯一屏障；**其他消费同一广播的未来客户端仍会暴露**。SFU 仍是主要权限边界，本分支未改 `sfu/**`。

---

## 4. 待实体确认项（不声称已修复/已验证）

| 项 | 现状 | 需确认 |
| --- | --- | --- |
| iOS 后台/锁屏回前台 WebRTC 自愈 | 有重试代码路径 | 实体 iPhone 实际保活行为 |
| iOS PWA standalone 媒体权限持久化 | 有 standalone 探测 | 实体添加到主屏幕后权限弹窗 |
| 真实扬声器/听筒/蓝牙路由切换手感 | 跟随系统默认输出 | 实体设备切换手感 |
| 共享停止定格修复的实体表现 | 自动化 gate/share-stop 通过（Chromium） | 实体 Safari/Android 上对端磁贴回退 |
| **浏览器原生停止栏停共享（RC2）** | 合成 ended 门禁 gate/share-lifecycle 通过 | **实体 Chrome/Safari 原生停止栏**：预览消失、对端回头像、无摄像头弹窗、音频不断（acceptance §1.14） |
| **麦克风拔插重试手感（RC2）** | gate/mic-retry / gate/device 通过（合成 ended） | 实体拔插/系统中断后重试：声音恢复、无双重声音（acceptance §1.15） |
| SFU ICE 跨设备可达性 | 同机自动化通过 | 实体手机 ↔ 开发机 SFU 的 LAN/隧道媒体通路 |

> 以上回填责任在实体验收人（`acceptance.md` §6 模板）。**通过前不标注「实体通过」。**