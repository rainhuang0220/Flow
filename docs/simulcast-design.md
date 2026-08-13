# Simulcast 设计文档（Flow SFU）

> 状态：设计定稿（2026-08-14），待实施。依据：pion/webrtc v4.2.18 本地源码核实 + 本仓库 router/peer 现状。
> 原则：不写半成品代码。本文给出可分阶段验收的实施路径。

## 1. 目标

发布端对同一摄像头画面编码多个码率层（如 180p/360p/720p），SFU 按订阅者需求**选择性转发其中一层**，而非全量转发。这是 Bandwidth Budget 调度与 500 人规模的前置能力（README 代办 #1 与 #7 的地基）。

## 2. 现状约束（代码事实）

- `router.go` 的 `trackState` 一个发布轨一份：`remote *webrtc.TrackRemote` 直接泵给各订阅者的 `TrackLocalStaticRTP`。无"层"概念。
- `remoteCodec()` 只复制 `MimeType`，丢 `fmtp`（H264 profile-level-id、VP9 等需要）。
- RTX 重传流未处理（pion 默认不协商 RTX 则暂无害；开启 simulcast 后浏览器默认带 RTX，需明确策略）。
- 信令 v1 无层偏好消息。

## 3. pion v4 机制（已核实）

- 浏览器端：`addTransceiver`/`addTrack` 时给 `sendEncodings: [{rid:'q',scaleResolutionDownBy:4},{rid:'h',scaleResolutionDownBy:2},{rid:'f'}]`，即按层发送。
- SFU 端：每层以独立 `TrackRemote` 送达，`OnTrack` 逐层触发；`TrackRemote.RID()` 区分层（`track_remote.go:71`），同一 MID 下的各 RID 即同一源的不同层。`rtpreceiver.go` 内有 `receiveForRid` 通路；官方示例 `examples/simulcast/main.go` 演示了按层收取并回显。
- 切层时订阅者需要新层的关键帧：向发布者 `WriteRTCP(PLI, MediaSSRC=目标层SSRC)`。

## 4. 设计

### 4.1 Router 改造（核心）

```
trackState（一个发布源）
 └─ layers: map[rid]*layerState     // 每层一条 TrackRemote + 自己的泵循环
     └─ layerState{ rid, ssrc, remote, subs: map[peerID]*subscription }
```

- `AddTrack` 按 `(publisherID, mid, rid)` 归层：同 publisher 同 MID 的不同 RID 并入同一 `trackState`。
- `subscription` 增加 `layer string`（当前转发哪层）。转发泵改为**按订阅者的目标层**取包：每个 layerState 一个读泵，向"当前选中该层"的订阅者写。
- **切层**：订阅者改选层时 → 从其旧层订阅集合移除、加入新层 → 立即向发布者对应层 SSRC 发 PLI 催关键帧 → 新层下一个关键帧起可解码。切换期丢包可接受（几百毫秒）。
- 移除发布者时按 trackState 整体拆除（现有 RemovePeer 逻辑扩展到 layers）。

### 4.2 remoteCodec 补全

`RTPCodecCapability` 除 `MimeType` 外复制 `SDPFmtpLine`（来自 `track.Codec().SDPFmtpLine`）。RTX：v1 不协商（MediaEngine 不注册 RTX 即可天然规避重传流）；显式记录此取舍。

### 4.3 信令协议增量（v1.1，向后兼容）

```
C→S  {"type":"set-layer","data":{"publisher":<peerID>,"layer":"q"|"h"|"f"}}
S→C  {"type":"layer-changed","data":{"publisher":<peerID>,"layer":<rid>}}   # 确认/回执
```

未发 `set-layer` 的订阅者默认策略：**P1 阶段固定给最高层（f）**；P2 阶段默认按"其在 UI 中的磁贴大小"由客户端上报。

### 4.4 前端（sfu-client）

- `publish()` 视频轨改走 `addTransceiver(track, {direction:'sendonly', sendEncodings:[...]})`，三层固定 q/h/f。
- 新增 `setLayer(publisherID, layer)` 发 v1.1 消息；MeetingPage 在全屏/小窗切换时调用（P2）。
- 音频不发多层（无意义）。

## 5. 测试与验收

1. **Go 集成测试**（`TestSimulcastLayerForward`）：进程内发布端用三条 TrackLocalStaticRTP 模拟 q/h/f（不同 SSRC，offer 里带 rid a=simulcast —— 或直接信任 pion 的 RID 通路，用真实 SDP 含 simulcast attr 的 offer）；断言订阅者只收到所选层的 SSRC 包；`set-layer` 后断言收到新层 SSRC。
2. **浏览器验证**：fake 摄像头下 Chrome 支持 sendEncodings；在 demo 页加层选择下拉，verify 脚本断言订阅端 `getStats()` 只见一层 inbound 视频。
3. 指标：三订阅者分别取 q/h/f 时，服务端视频转发带宽 ≈ 单层的 3 份独立，而非 3 层全量 ×3。

## 6. 分阶段

- **P1（管道打通）**：归层 + 固定最高层转发 + fmtp 补全 + Go 测试。范围约 router.go 重构 + 少量 peer/sfu 改动。
- **P2（可选层）**：set-layer 信令 + 切层 + PLI + 前端联动。
- **P3（调度联动）**：与 Bandwidth Budget/Speaker Priority 结合（README #6/#7/#9）——届时层选择由调度器输出。

## 7. 风险与对策

| 风险 | 对策 |
|------|------|
| 切层瞬间花屏 | PLI 催帧 + 接受短暂丢包；UI 层切换先停在低层再升 |
| 浏览器 rid 命名差异（0/1/2 vs q/h/f） | 服务端不假设语义，按 `scaleResolutionDownBy` 排序映射 low/mid/high |
| 与重连/ glare 门闸的交互 | 切层只走信令，不动既有协商门闸；客户端重发 offer 路径不变 |
| RTX/FEC 干扰层判定 | P1 不协商 RTX（见 4.2），后续需要重传时再按 SSRC 关联 apt 归层 |
