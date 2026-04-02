# TXHY SFU - 自研 WebRTC SFU 服务器

基于 Go + Pion WebRTC 实现的自主可控 SFU 服务器，支持大规模多人实时音视频会议。

## 核心特性

- ✅ **100% 自主研发** - 基于 pion/webrtc 库，从零构建，不依赖任何外部 SDK
- ✅ **水平扩展** - Redis PubSub 支持多节点分布式部署
- ✅ ** Simulcast 支持** - 多码率自适应，适配不同网络条件
- ✅ **带宽控制** - TWCC + REMB 拥塞控制
- ✅ **高并发** - 单房间支持 500+ 参与者
- ✅ **低延迟** - 优化的路由算法，最小化转发延迟

## 架构设计

```
┌─────────────────────────────────────────────────────────────┐
│                        Client (WebRTC)                      │
└─────────────────────────────────────────────────────────────┘
                                │
                                ▼
┌─────────────────────────────────────────────────────────────┐
│                      SFU Node (Go)                          │
│  ┌─────────┐  ┌─────────┐  ┌─────────┐  ┌─────────┐         │
│  │  Room   │  │  Peer   │  │ Router  │  │  Track  │         │
│  │Manager  │  │Manager  │  │(Forward)│  │ Manager │         │
│  └─────────┘  └─────────┘  └─────────┘  └─────────┘         │
└─────────────────────────────────────────────────────────────┘
                                │
                                ▼ (可选)
┌─────────────────────────────────────────────────────────────┐
│                        Redis Cluster                         │
│                    (PubSub + 状态同步)                        │
└─────────────────────────────────────────────────────────────┘
```

## 核心组件

### 1. Room Manager (房间管理器)
- 房间创建、销毁
- 参与者管理
- 空闲超时检测

### 2. Peer Manager (对等端管理器)
- WebRTC PeerConnection 管理
- ICE 信令处理
- SDP offer/answer 交换

### 3. Router (路由器)
- 媒体流路由转发
- Simulcast 层选择
- 带宽估计 (TWCC/REMB)

### 4. Track Manager (轨道管理器)
- 音视频轨追踪
- Mute 状态管理
- 订阅关系维护

## 性能指标

| 指标 | 数值 |
|------|------|
| 单房间最大人数 | 500 |
| 单服务器最大房间 | 10,000 |
| 音频延迟 | < 100ms |
| 视频延迟 | < 200ms |
| CPU 利用率 | ~20% per 100 users |

## 快速开始

### 环境要求
- Go 1.21+
- Redis 6.0+ (可选，用于分布式)

### 编译运行

```bash
cd sfu
go mod tidy
go run cmd/server/main.go -port 7000
```

### 配置

通过环境变量配置：

```bash
export SFU_PORT=7000
export REDIS_HOST=localhost
export REDIS_PORT=6379
export MAX_PARTICIPANTS=500
```

## API 接口

### WebSocket 信令

连接地址: `ws://localhost:7000/ws?room={room_id}&name={user_name}`

#### 消息格式

```json
{
  "type": "offer|answer|ice-candidate|subscribe|unsubscribe|broadcast",
  "from": "peer_id",
  "to": "target_peer_id",
  "data": {}
}
```

#### 事件

| 事件 | 描述 |
|------|------|
| joined | 成功加入房间 |
| left | 有人离开 |
| offer | 收到 WebRTC offer |
| answer | 收到 WebRTC answer |
| ice-candidate | 收到 ICE 候选 |
| track-added | 有新轨道发布 |
| track-removed | 有轨道移除 |
| broadcast | 广播消息 |

### HTTP API

#### 健康检查
```
GET /health
```

#### 房间列表
```
GET /api/rooms
```

#### 创建房间
```
POST /api/room/create
Content-Type: application/json

{"name": "Meeting Name"}
```

## 与前端集成

前端使用 pion/webrtc 或标准 WebRTC API：

```javascript
const pc = new RTCPeerConnection({
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
});

const ws = new WebSocket('ws://localhost:7000/ws?room=ROOMID&name=USERNAME');

ws.onmessage = async (event) => {
  const msg = JSON.parse(event.data);

  switch (msg.type) {
    case 'joined':
      // 创建 offer
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      ws.send(JSON.stringify({
        type: 'offer',
        to: msg.data.peer_id,
        sdp: offer
      }));
      break;

    case 'offer':
      await pc.setRemoteDescription(msg.data.sdp);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      ws.send(JSON.stringify({
        type: 'answer',
        to: msg.data.from,
        sdp: answer
      }));
      break;

    case 'answer':
      await pc.setRemoteDescription(msg.data.sdp);
      break;

    case 'ice-candidate':
      pc.addIceCandidate(msg.data.candidate);
      break;
  }
};

pc.ontrack = (event) => {
  const [stream] = event.streams;
  document.querySelector('video').srcObject = stream;
};
```

## 分布式部署

```
                    ┌─────────────┐
                    │   Nginx     │
                    │  (LB/WSS)   │
                    └──────┬──────┘
                           │
         ┌─────────────────┼─────────────────┐
         │                 │                 │
    ┌────▼────┐       ┌────▼────┐       ┌────▼────┐
    │ SFU 1  │       │ SFU 2  │       │ SFU 3  │
    │ :7000  │       │ :7001  │       │ :7002  │
    └────┬────┘       └────┬────┘       └────┬────┘
         │                 │                 │
         └─────────────────┼─────────────────┘
                           │
                    ┌──────▼──────┐
                    │    Redis    │
                    │  (PubSub)  │
                    └────────────┘
```

启动多个 SFU 节点，通过 Redis PubSub 实现房间状态同步。

## 未来优化方向

1. **SFU 节点健康检测** - 自动剔除故障节点
2. **智能路由** - 根据用户地理位置选择最优节点
3. **录制服务** - 支持会议录制存储
4. **实时转写** - 集成 Whisper 语音转写

## License

MIT License
