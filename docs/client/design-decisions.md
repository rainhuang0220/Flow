# Flow 客户端设计决策

记录 `feat/client-crossplatform` 分支（基线 `860bf22`）跨 commits 的关键决策与取舍。
每条给「决策 / 理由 / 落点」，便于回溯与评审。视觉与产品定位以 `docs/frontend-design.md` 为权威。

---

## D1. 能力探测优先于 UA 嗅探（`bdd316a`）
- **决策**：`utils/capabilities.js` 探测 **特性**（getUserMedia/getDisplayMedia/setSinkId/visualViewport/dvh/safeArea/pointerEvents/coalescedEvents…），不嗅探浏览器版本。每个不可用能力给 **原因**（`screenShareBlock='mobile'|'insecure'|'unsupported'`、`micBlock`）。
- **理由**：版本嗅探脆弱且会说谎（iOS 上所有浏览器都是 WebKit；iPadOS 13+ 桌面 UA 伪装 Macintosh）。探测特性 + 用 `maxTouchPoints` 区分 iPadOS，才能正确降级。
- **落点**：UI 据原因 **解释并降级**，不静默藏按钮（设计文档铁律 2：状态永远可见，用户不许猜）。缓存单例 + `__resetCapabilitiesForTest` 供 e2e 注入。

## D2. 错误分类学：把 DOMException 翻译成可行动的话（`bdd316a`）
- **决策**：`utils/mediaErrors.js` 把每种故障映射到 `{code,title,detail,action,severity}`，按引擎给权限指引（webkit/blink/gecko）。入会链路错误（`joinErrorInfo`）区分 密码/已结束/不存在/已满/网络。
- **理由**：设计文档 §2 罪状 5——麦克风被拒 / 设备不存在 / 服务器挂了，**三种故障不许给同一句「加入会议失败」**。语气冷静、简短、设备回显，每条给下一步动作。
- **落点**：用户取消屏幕共享选择器（NotAllowedError on screen）判为 `info/canceled`，**不是故障**，不弹错误。

## D3. 语音优先的音频输出架构（`3659d79`）
- **决策**：每个远端 peer 常驻 **专用 unmuted `<audio>` 元件** 作为声音唯一通路；视频元件 **永远 muted**（只负责画面）。本地共享预览也 muted 防回授。
- **理由**：WebRTC 远端音频需要 **输出 sink**。AnalyserNode `source→analyser` 只做电平分析 **不播放声音**。把声音挂在视频轨上会导致纯音频发布者静默、纯音频↔共享切换断档或双重播放。
- **落点**：`useMediaPlayback.attach(key,el,stream,{muted})` 统一接管 srcObject/播放；`blockedCount` 只统计 `blocked && !muted`（避免 muted 视频误报）。回归门禁断言 **可听输出元件**，非仅 RTP 字节。

## D4. 真实移动适配，不是 CSS 缩放（`da5491e`）
- **决策**：`composables/useViewport.js` 用 `visualViewport` 实测写 `--vvh/--vvtop/--kbd`；CSS 优先 `100dvh + env(safe-area-inset-*)`；响应式控制坞、横竖屏重排、软键盘上移。
- **理由**：brief 明令「不要将简单 CSS 缩放称为移动端适配」。100vh 在 iOS 被工具栏遮挡；软键盘侵占视口；刘海/手势条需安全区域。这些必须实测，不能靠媒体查询缩放。
- **落点**：`isCompact(<768)/isMedium(<1200)/isLandscape` 暴露给布局算法与批注画布重绘；rAF 节流 sync。布局门禁断言无横向溢出、控制坞在视口内、触控目标 ≥44px。

## D5. 触控批注与底栏拖拽（`95a60b7`）
- **决策**：批注用 Pointer Events + `getCoalescedEvents` 高频采样；底部抽屉支持 **下拉拖拽关闭**。
- **理由**：移动端批注是「观看他人共享并互动」的核心（移动端不能主动共享，但能批注）。手指笔迹需平滑；抽屉需符合移动手势直觉。
- **落点**：`AnnotationLayer.vue`；触控目标 ≥44px；批注层不遮挡控制坞。gate/touch 用 CDP 真实触控注入验证。

## D6. 连接与设备生命周期韧性（`27b9c0b`）
- **决策**：
  - **bfcache**：`pagehide` 的 `event.persisted===true` 表示 **冻结（可能恢复）非卸载** → 跳过破坏性 leave；`pageshow` persisted → 恢复。
  - **离开**：用 **fetch keepalive**（携带 Authorization 且能在页面卸载后存活），不用 sendBeacon（无法带 header）。契约要求 leave 带 Authorization。
  - **设备**：`devicechange` 刷新列表；`armMicEndedWatch` 监听 track `ended`（设备丢失/OS 中断）。**`track.stop()` 不触发 ended**，主动停止与被动中断分开处理。
  - **重连**：reconnect = rejoin（单 PC 模型），`onJoined` 以服务端名单重建 participants/remoteStreams 避免残留。
- **理由**：移动前后台切换、锁屏、来电、网络切换是真实高频场景；静默失败或重复 leave 会破坏会议态。
- **落点**：gate/leave（keepalive）、gate/reconnect、gate/device。

## D7. 媒体连接诊断（`ea785e1`）
- **决策**：`ConnectionDiagnostics.vue` 用 getStats 采样 **差值**：candidate-pair RTT、candidateType(host/srflx/prflx/relay)、inbound-rtp bytesReceived/packetsLost/jitter、codec mimeType；1s 间隔算 kbps/丢包。
- **理由**：mandate 5——用户可理解的失败提示与连接诊断。裸 getStats 不可读，需翻译成「网络往返/丢包/码率/通路类型」。
- **落点**：诊断面板 + 复制按钮（`padding-bottom:96px` 防控制坞遮挡）。gate/diag-panel、gate/diag-mobile。

## D8. 安全轻量 PWA（`e179014`）
- **决策**：
  - SW **绝不缓存/拦截 `/api` `/sfu` `/ws`**（实时业务与信令必须走网络）。
  - 导航 **network-first**；哈希静态资源 **cache-first**。
  - **用户可控更新**：install 不 skipWaiting；更新横幅由用户触发。**会中（/meeting/*）隐藏更新横幅**，不打断会议。
  - **仅 PROD 注册** SW（dev 不注册，避免 HMR 缓存干扰）。
- **理由**：mandate 6——安全、轻量。会议工具最怕 SW 缓存了信令或会中弹更新打断通话。
- **落点**：`public/sw.js`、`manifest.webmanifest`、`utils/pwa.js`、`PwaUpdate.vue`、图标（192/512/maskable/apple-touch）。gate/pwa 验证安装 + 会中门禁。

## D9. 组件/媒体逻辑拆分（`a5a3d5f`）
- **决策**：从 ~1850 行 MeetingPage 抽出 **音频电平引擎**（`useAudioLevels.js`）与 **设备自检面板**（`DeviceTestPanel.vue`）。
- **理由**：mandate 8——**有实际收益时** 才拆。电平引擎是可复用、可独立测试的媒体逻辑；设备面板是自包含 UI。不为拆而拆。
- **落点**：MeetingPage 聚焦会议编排；电平/设备各自内聚。

## D10. 跨浏览器 × 跨尺寸测试体系（`c424479`）
- **决策**：`test/xplat` 用 puppeteer-core（Chromium/CfT）+ playwright-core（WebKit）。矩阵 = {chromium,webkit} × {desktop,mobile,tablet,landscape} 布局(8) + 双引擎媒体(2) + Chromium 专项门禁。**真 WebRTC/ICE/DTLS/SFU、真后端鉴权建房、真 HomePage UI 加入**，仅「音频采集设备」层用 shim。
- **理由**：mandate 7。CDP 是 Chromium 特有，布局门禁用 **无 CDP** 路径两引擎通用；专项（触控/安装/自动播放）只在 Chromium。
- **落点**：`verify-matrix.js` 编排，栈只起一次各 probe 复用，每 probe 自带 watchdog，证据 `evidence/*.json` 入库（截图 gitignore）。

## D11. 共享停止定格磁贴修复（本次）
- **决策**：远端画面门控 `stream[0] === sharingPeerId && hasVideo(stream[1])`，以 **共享态广播** 而非轨道存在决定是否渲染画面。
- **理由**：SFU 停转发后远端视频轨 **仍 live 不 ended**，单数轨道会留定格末帧。无摄像头产品里远端视频即共享，`sharingPeerId` 是权威共享信号（已驱动角标/批注/主讲布局）。迟到者由 `onPeerJoined` 补发 start 覆盖。
- **落点**：MeetingPage 远端磁贴；回归门禁 gate/share-stop（早期观看者 + 迟到者 + 两端停止回退）。详见 known-limitations §3.2。

## D12. 视觉克制：遵循设计权威，不引入无关装饰
- **决策**：严格遵循 `frontend-design.md` 的 **浅色 ON AIR** 体系——ink 中性、line #e2e6eb、signal #2563eb（主色/ON AIR/危险，**危险是蓝色**）、amber #d97706（警告/共享/重连）、green #16a34a（麦克风开/在线）；font-display Avenir Next/Futura/PingFang SC，font-mono SF Mono/Menlo；圆角 8/12/18；触控 ≥44px；**无摄像头**（产品决策）。
- **理由**：brief 明令保持浅色 ON AIR 与语音+屏幕共享优先定位。会议工具的视觉应 **克制、技术化、状态可读**，不是装饰性仪表盘。新增的诊断/设备/PWA UI 一律沿用浅色 pill + mono 技术读数 + **单一质量 pill**，不引入与产品无关的多色/动效/声音。
- **落点**：所有新增组件复用 global.css 设计令牌；反馈层自建（`utils/feedback.js` toast/confirmBox），**禁用 ElMessage/ElMessageBox**，Element Plus 精简到 ElIcon + 9 图标。

## D13. 共享生命周期：页面是唯一结束策略责任方（RC2 F6，`e7b4f24`）
- **决策**：
  - `sfu-client.startScreenShare({onEnded})` 在 **采集成功后立即** 接线 `track.onended`（先于 `replaceVideoTrack` 协商），结束回调由页面注入；sfu-client **不再自行决定结束后做什么**。页面删除对 `onended` 的二次赋值。
  - `stopScreenShare()` 删除 `restoreCamera` 参数与摄像头分支；无调用者的 `enableVideo()` 一并删除。**共享结束绝不请求摄像头**（无摄像头产品决策）。
  - 启动失败（协商抛错）在 catch 中 **释放已采集轨道**：解绑 ended、从 localStream 移除、sender 若持有则置 null、stop。
  - 页面用 **promise 串行队列**（`enqueueShare`）编排启停：toggle 在 **执行时** 判定状态，ended 回调把停止排队。重复停止幂等（`!screenStream.value` 早退，只广播一次）。
  - 本地预览：先置 `currentScreenShare/isScreenSharing` 让 v-if 磁贴渲染，`await nextTick()` 后 ref 就绪再 `attachPlayback`。
- **理由（实证修正评审表述）**：两个 `onended` 是 **属性赋值**，正常成功路径里页面赋值在同一微任务 drain 内覆盖 sfu-client 赋值，**并非双监听器必然同时触发**。真实暴露面是：① ended 在启动协商 **异步窗口** 内触发时两边都未接线 → 共享态卡死；② 启动失败泄漏 live 采集轨；③ 快速启停并发可致状态与轨道不一致；④ `restoreCamera=true` 分支本身违反无摄像头决策。基线探针逐项实证（`evidence/rc2-baseline/share-lifecycle.json`：预览未挂、双广播、双击后仍共享、窗口 ended 卡死、失败泄漏第 9 条 live 轨）。
- **落点**：`sfu-client.js` startScreenShare/stopScreenShare；`MeetingPage.vue` shareQueue/toggle/start/stop。回归门禁 gate/share-lifecycle（17 断言：原生 ended 合成、重复停止、快速启停、同 tick 双击、窗口 ended、启动失败、音频连续、无摄像头调用）。**合成 ended ≠ 实体原生停止栏**，后者列入 acceptance §1.14 实体项。

## D14. 麦克风重试：单发送轨替换，不重复协商（RC2 F10，`952b51b`）
- **决策**：新增 `sfu-client.retryMic()`：采集一条新音轨（失败给 `classifyPermission` 诊断）→ 继承旧轨静音态 → **已有 audio sender 走 `replaceTrack`（零协商）**；尚无 sender（入会时被拒）才换轨后 `publish()` 一次 → 旧轨 `stop()` + 从 localStream 移除。失败路径释放新轨。页面 `retryMic` 只调它，保留横幅/诊断清理与电平重挂。
- **理由**：旧实现 `initLocalStream + publish` 会覆盖 localStream 不停旧轨（采集泄漏），且 publish 的 `senders.some(s=>s.track===track)` 去重对新轨失效 → 第二个 audio m-line + 重复 offer。基线实证：重试后 2 sender/2 transceiver、旧轨 live、offers 1→2。修复后 1 sender、旧轨 ended、offers 1→1、对端音频字节持续增长。
- **落点**：与 `switchMic`（设备选择）同一 replaceTrack 模型；回归门禁 gate/mic-retry（拒绝入会重试 + 两轮设备丢失重试）。

## D15. 终止通知信任边界：from 缺失才是服务端（RC2 F1，客户端防御）
- **决策**：页面 `onMessage` 的 `meeting-ended` 分支 **先判 `if (from) return`**：带 from 的一律视为参会者伪造，不驱动拆会。真实主持人结束（REST → SFU 关房广播）不受影响。
- **理由（源码 + 实证双重确认）**：SFU `closeRoomHTTP → Router.BroadcastExcept → peer.SendJSON` 的信封 **不含 from**（`json:"from,omitempty"`）；`handleBroadcast` 对参会者广播 **强制覆写 `From=p.ID`**（非空），参会者无法伪造 from 缺失。Go `encoding/json` 大小写不敏感 + 后键覆盖 → `{"type":"meeting-ended","Type":"chat"}` 能过 `allowedBroadcast` 白名单而浏览器读到 `data.type="meeting-ended"`——基线探针实证该 casing-bypass 拆掉了受害者会议。plain/from-spoof 伪造被白名单拒绝（只回发送者 error）。
- **落点**：**SFU 仍是主要权限边界**；载荷归一化（按解析结果重marshal 或拒绝重复/变体键）是服务端主修，已走协作契约反馈 Grok，本分支未改 `sfu/**`。回归门禁 gate/ended-defense（三种伪造 + 真实结束 from=absent 契约断言，独立房间防级联污染）。

---

## 模块边界
- 客户端改动限于 `frontend/`。**未改服务端协议或公共配置**。
- WebKit 订阅问题定位为 **测试 harness 伪影**（见 known-limitations §1.2），修复只在 `test/xplat`，**不需要服务端契约变更**。
- SFU（pion/Go）与后端（Spring Boot）为 Grok 模块，本分支只读诊断，未修改。