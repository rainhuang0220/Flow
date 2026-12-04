# Flow SFU — 自研 WebRTC SFU 服务器

基于 Go + pion/webrtc **v4** 的纯 Go SFU。每个客户端与服务器之间只有**一条** PeerConnection，发布与订阅复用它。

> 本文档只描述**已验证**的能力。验证证据：`go test ./test/`（进程内双客户端 RTP 互通）与 `test/browser/verify.js`（真实 Chrome 双页面端到端）。未验证的功能一律列在"尚未实现"一节。

## 当前状态（2026-08-14）

| 能力 | 状态 | 证据 |
|------|------|------|
| 编译 / vet / 集成测试 | ✅ 通过 | `go build/vet/test ./...` exit 0 |
| 双客户端音频经 SFU 互通 | ✅ 通过 | `TestE2EAudioForward`：B 收满 10 个 RTP 包、SSRC 逐包校验 |
| 信令协议 v1（join/offer/answer/ICE/broadcast/leave） | ✅ 通过 | `TestSignalingBasics` |
| 浏览器双页面真实通话（demo 页） | ✅ 通过 | `test/browser/verify.js`（headless Chrome + getStats 字节数断言，证据 `result.json`） |
| 信令→媒体重协商（服务端发起，防 glare） | ✅ 通过 | 同上两条覆盖 |
| PLI/FIR 回传（SSRC 重写）、新订阅者催关键帧 | ✅ 实现已验证 | 集成测试/浏览器验证间接覆盖 |
| **Simulcast 归层转发** | ✅ 通过 | `TestSimulcastLayerForward`（默认最高层、set-layer 切换+回执，载荷标记断言）；浏览器联验单人单磁贴 |

## 尚未实现（诚实清单）

- 真 ICE restart（当前为客户端自动重进房恢复媒体，已验证；会话级恢复是后续项）
- 录制、Speaker Priority 调度、Bandwidth Budget（Simulcast 是其地基，现已就位）
- Redis 多节点：只有 Publish 通路，无 Subscriber，属预留断头路（单机无影响）
- RTX 重传流未协商（v1 取舍）；`layerRank` 对未知 RID 命名走启发式
- 500 人档位压测（现有数据见下，仅覆盖 12-20 人）

## 信令协议 v1.1

在 v1 基础上增加 simulcast 选层：

```
C→S  {"type":"set-layer","data":{"publisher":<peerID>,"layer":"q"|"h"|"f"}}
S→C  {"type":"layer-changed","data":{"publisher":<peerID>,"layer":<rid>}}   # 切换成功回执；未知发布者/层回 error
```

- 发布端视频走三层 sendEncodings（q/h/f = 4/2/1 缩放）；SFU 归层后**每个订阅者只收到一层**。
- 未发 set-layer 的订阅者默认给最高层；更高层后到达时自动升级（显式 set-layer 后则 pin 住）。
- 切层时 SFU 向发布者对应层 SSRC 发 PLI 催关键帧。

## 压测（2026-08-14 实测，`cmd/loadtest`）

| 规模 | 订阅对 | 投递率 | jitter RMS 均值/最大 | goroutine 稳态→结束 |
|------|--------|--------|----------------------|---------------------|
| 12 客户端 / 15s | 132/132 | 100.03%* | 0.507ms / 0.919ms | 1084 → 2（无泄漏） |
| 20 客户端 / 10s | 380/380 | 100.00% | 0.719ms / 0.959ms | 2124 → 2（无泄漏） |

\* 100.03% 是测量窗口边缘效应（窗口前 <1ms 发出的包在窗口内到达），非重复计数。另经 `-race` 复跑无数据竞争。500 人档位未测——当前数据只代表 12-20 人规模。这行是修正前的原始记录，数字不改。

2026-12-04 起，投递率只计算窗口内发出的 RTP 序号，每个序号只算一次。窗口前已在途的包和重复包分开打印，不进入投递率，投递率因此不会再高于 100%。上表两行仍是当时的原始结果。

复跑：`GOPROXY=https://goproxy.cn,direct go run ./cmd/loadtest -n 12 -dur 15`（进程内自举 SFU；`-port` 可指向外部实例）。

## 快速开始

要求：Go 1.24+（本机验证工具链 go1.25.7）。国内网络建议 `GOPROXY=https://goproxy.cn,direct`。

SFU 不再接受 `?room=&name=`。浏览器客户端是仓库里的 Vue 应用。进程要有 `SFU_ADMISSION_SECRET`、`SFU_INTERNAL_TOKEN`，以及 `SFU_CONTROL_URL`（指向 Spring）或显式的 `SFU_ADMISSION_LOCAL=1`（只给本机测试，签名未过期也进不了已结束的房间）。默认绑 `127.0.0.1:7100`。完整启动见仓库根目录 `./scripts/dev.sh`。

```bash
cd sfu
SFU_ADMISSION_LOCAL=1 \
SFU_ADMISSION_SECRET=... \
SFU_INTERNAL_TOKEN=... \
GOPROXY=https://goproxy.cn,direct go run ./cmd/server
```

**端口说明**：默认 7100。macOS 的 7000 被 ControlCenter（AirPlay 接收器）占用，故不用作默认值。本地内存模式不会向 Spring 核对房间，不要把它当成正式入会。

## 测试

```bash
# 集成测试：进程内双 pion 客户端经 SFU 互收 RTP
GOPROXY=https://goproxy.cn,direct go test -count=1 -v ./test/

# 浏览器端到端：headless Chrome 双页面 + getStats 字节数硬断言
# （需要本机装有 Chrome；脚本自动启动/关闭 SFU，证据写 result.json）
cd test/browser && npm install && node verify.js
```

## 架构

```
client A ─┐                         ┌── TrackLocalStaticRTP ──▶ client B
          │ WS 信令 + 1 条 PC        │
          ▼                         ▼
        Server (internal/sfu) ──▶ Room ──▶ Router（媒体面）
                                          ├─ forwardLoop: ReadRTP → WriteRTP
                                          └─ forwardRTCP: PLI/FIR 改写 SSRC 回传发布者
```

包依赖单向：`peer ← router ← room ← sfu ← main`（循环 import 已消灭）。

- `internal/peer`：单条 PeerConnection 封装；信令发送队列（仅信令）；协商互斥锁 + glare 防护；ICE 候选在 remote description 就绪前排队。
- `internal/router`：track 分发。为每个订阅者建 `TrackLocalStaticRTP`（**streamID = 发布者 peerID**，客户端据此把流关联到参与者）。
- `internal/room`：参与者管理、空闲房间回收。
- `internal/sfu`：信令 v1 + HTTP API + demo 页（embed）。
- `pkg/redis`：可选预留，连接失败自动降级为单机模式。

## 信令协议 v1

连接：`ws://<host>:<port>/ws?room=<roomID>&name=<name>`（缺参返回 400）

```
S→C  joined     {peer_id, room_id, participants:[{id,name}]}
S→C  peer-joined {id,name}      S→C  peer-left {id}
C→S  offer {sdp}      # 客户端初始发布（只发一次）
S→C  answer {sdp}
S→C  offer {sdp}      # 服务端为新订阅 track 发起重协商（OnNegotiationNeeded 驱动）
C→S  answer {sdp}
双向 ice-candidate {candidate}   # 双向 trickle；远端描述未就绪时服务端侧会排队
C→S  broadcast {data} → 其他人收到 broadcast {from, data}（自己不回声）
C→S  leave {}
S→C  error {message}
```

HTTP API：`GET /health`、`GET /api/rooms`、`POST /api/room/create {"name":"..."}`、`GET /`（demo 页）。

## License

MIT
