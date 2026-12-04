# Flow 

来自简单、实用、高效的协作工具箱。

---

## 项目状态

### 已规划

| 工具 | 状态 | 简介 |
|------|------|------|
| PlainList | 🔨 进行中 (40%) | 计划清单 |
| <u>***Flow***</u> | 🔨 进行中 (10%) | 会议 |
| Untitled | 🔨幻想中 (0%) | 网盘 |
| docxEditor(TBD) | 🔨进行中 (25%) | 文档编辑器 |

---

## Flow — 会议

> 想法的流动，声音的流动，连接的流动。
> SFU 让流归位。

### 坦白说

**这不是一个成熟的 SFU 产品**，而是一个**学习/原型项目**。

| 方面 | 实际情况 |
|------|---------|
| **技术栈** | Go + pion/webrtc (纯 Go 实现，不依赖外部 SDK) |
| **代码来源** | 参考 pion 示例 + ion-sfu 架构 + LiveKit 设计思路 |
| **SFU 核心** | Router 转发逻辑是自研，但底层依赖 pion |
| **特色** | 目前没有核心创新，是一个"可运行的基础骨架" |
| **支撑人数** | 理论上 500+，实际未压测 |

**我们借鉴了谁：**
- pion/webrtc — WebRTC 纯 Go 实现
- ion-sfu — 简洁的 SFU 架构参考
- LiveKit — 房间管理 + SDK 设计思路
- mediasoup — 路由算法思路

**为什么这么设计：**
- 选择 pion 是因为 100% Go，不需要 CGO，方便部署
- 自研 Router 是为了以后可以加调度算法
- Redis PubSub 是为了未来多节点扩展

---

### 架构

```
┌─────────────────────────────────────────────────────────────┐
│                         Client (Vue.js)                     │
│              WebRTC + Flow Client SDK (自研)                │
└────────────────────────────────┬────────────────────────────┘
                                 │ WebSocket
┌────────────────────────────────▼────────────────────────────┐
│                    Go SFU 服务器                            │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐ │
│  │   Room   │  │   Peer   │  │  Router  │  │  Track   │ │
│  │ Manager  │  │ Manager  │  │ (转发)   │  │ Manager  │ │
│  └──────────┘  └──────────┘  └──────────┘  └──────────┘ │
└─────────────────────────────────────────────────────────────┘
                                 │
                    ┌────────────▼────────────┐
                    │    Redis PubSub          │
                    │  (可选，用于多节点)       │
                    └─────────────────────────┘
```

---

### 目录结构

```
txhy/
├── sfu/                      # SFU 服务器 (Go)
│   ├── cmd/server/           # 入口
│   ├── internal/
│   │   ├── sfu/              # SFU 核心
│   │   ├── router/           # 路由转发 (待增强)
│   │   ├── room/             # 房间管理
│   │   ├── peer/             # 对等端管理
│   │   └── config/           # 配置
│   └── pkg/
│       └── redis/            # 分布式支持
│
├── backend/                  # Spring Boot (用户/房间管理 API)
├── frontend/                  # Vue.js (会议界面)
├── flask-service/             # Whisper 语音转写
└── sql/                      # 数据库
```

---

## 待开发 / 规划

### 🔴 必须做（工程缺失）

```
[x] 1. Simulcast — 设计文档已定稿（docs/simulcast-design.md，分 P1/P2/P3），实施排期中
[x] 2. 断线重连 — 已完成（客户端指数退避自动重进房，e2e 验证通过；真 ICE restart 列为后续）
[ ] 3. SFU 节点健康检测 + 自动剔除
[~] 4. 压测 — 压测工具开发中（10-20 客户端投递率/jitter）；500 人档位仍待测
[x] 5. 前端 UI — 已整体重做（导播台设计语言，2026-08-14）
```

### 🟡 核心创新（真正有价值）

```
[ ] 6. Speaker Priority 调度算法
        - 音频电平检测 (RFC6464)
        - 说话者自动提升视频质量
        - 非发言者降为音频/静音视频

[ ] 7. Bandwidth Budget 调度器
        - 房间总带宽有限
        - 动态分配给最需要的人
        - 这是一个真正的算法挑战

[ ] 8. 区域路由 (Regional Forwarding)
        - 基于延迟的智能路由
        - 北京用户走北京节点

[ ] 9. Graceful Degradation
        - 带宽不够时先保声音
        - 再保动作大的人的视频
```

### 🟢 锦上添花

```
[ ] 10. AI 降噪 (CRUSE / DeepFilterNet)
[ ] 11. 虚拟背景 (MediaPipe)
[ ] 12. 实时翻译 (Whisper + 翻译 API)
[ ] 13. 自动会议纪要 (GPT-4)
[ ] 14. 录制服务 (SFU 侧录制)
```

---

## 开发日志

### 2026-08-14（夜间迭代）

**今日目标：免登录可用 + 前端设计重做 + 工程代办推进**

**已完成（全部有自动化证据，脚本在 sfu/test 与 frontend/test/e2e）：**
- **免登录主通路**：未登录用户输入会议号+昵称直接开会（guest 模式直连 SFU，无需 backend/MySQL）；已登录用户保留 backend 完整链路。应用级双人 e2e 通过。
- **前端设计整体重做**：导播台/ON AIR 设计语言（墨色 + 信号红 + 等宽读数），HomePage/MeetingPage/LoginPage 重写，悬浮控制坞 + 视频网格 + 参与者/转录抽屉；摄像头开关上线。
- **断线重连**：WS 意外断开自动指数退避重进房（新 peer），媒体面重建，e2e 验证通过。
- **依赖升级**：vite 5→8.2.1（Rolldown）、vue 3.5/pinia 4/element-plus 2.14，移除死依赖。
- **压测工具**（`sfu/cmd/loadtest`）：12 客户端 100.03%、20 客户端 100.00% 投递率，jitter 亚毫秒，无 goroutine 泄漏。
- **Simulcast 端到端**：服务端按 RID 归层 + 订阅者选层（set-layer/layer-changed，协议 v1.1），前端三层 sendEncodings；默认最高层，切层 PLI 催帧。Go 测试 + 浏览器联验通过。

**下一步（按优先级）：**
1. 500 人档位压测与节点健康检测
2. Bandwidth Budget / Speaker Priority 调度（Simulcast 地基已就位）
3. 真 ICE restart（会话级恢复）
4. backend/whisper 链依赖升级与联调

### 2026-08-14

**今日目标：SFU 真正跑通（pion v4 重写 + 双端真实验证）**

**已完成（全部经硬证据验证）：**
- SFU 核心按真 SFU 单 PC 模型重写：pion/webrtc v3 → **v4.2.18**（v3 依赖树已随上游仓库删除而不可构建）；包依赖单向化 `peer ← router ← room ← sfu ← main`，循环 import 消灭
- 真实媒体面落地：`ReadRTP → WriteRTP` 转发泵、PLI/FIR 重写 SSRC 回传、新订阅者催关键帧
- 信令协议 v1：joined/offer/answer/双向 ICE trickle/broadcast/leave；服务端重协商由 OnNegotiationNeeded 驱动，含 glare 防护（初始 offer 门闸）
- Go 集成测试：进程内双 pion 客户端经 SFU 互收 RTP（10 包 SSRC 逐包校验）+ glare 回归测试，`go test -count=3` 稳定全绿
- **浏览器端到端验证**：headless Chrome 双页面进同一房间，音视频双向 RTP 流通（`getStats` 字节数递增硬断言），脚本 `sfu/test/browser/verify.js` 可复跑
- 前端 `sfu-client.js` 重写为单 PC 模型（mesh 残留清除），`vite build` 通过；死代码 `webrtc.js` 删除
- `sfu/README.md` 重写为实话文档（旧版的 Simulcast/带宽控制/性能指标宣称均为未验证内容，已清除）

**顺手修掉的老 bug**：60s HTTP Read/WriteTimeout 会掐断所有长 WebSocket 通话；`UpdateActivity` 非法指针转换；idleChecker 从未启动。

**下一步（按优先级）：**
1. 10-20 人压测
2. Simulcast 实现 + `remoteCodec` fmtp 补全（当前只复制 MimeType）
3. ICE restart / 断线重连；客户端 perfect negotiation 加固
4. 前端依赖整体升级（vite 5 → 8，含安全补丁）

### 2026-04-03

**今日目标：搭建项目骨架，验证可行性**

**已完成：**
- 项目结构设计
- Go SFU 核心骨架 (Room/Peer/Router/Track)
- pion/webrtc 集成
- Redis PubSub 分布式扩展预留
- Vue.js 前端基础框架
- Spring Boot 后端 API 框架
- Whisper 语音转写服务
- MySQL 数据库设计

**待修复/验证：**
- `[ ]` SFU 编译验证（go mod tidy + 修复依赖）
- `[ ]` WebSocket 信令流程调通
- `[ ]` 2-3 人语音通话验证

**下一步（按优先级）：**
1. SFU 先跑起来（2-3 人通话说）
2. 10-20 人压测
3. Simulcast 实现
4. 录制

---

## 技术栈

| 组件 | 技术 | 原因 |
|------|------|------|
| SFU | Go + pion/webrtc **v4** | 100% Go，无 CGO 依赖 |
| 前端 | Vue 3.5 + Vite 8 + Element Plus | 快速开发 |
| 后端 | Spring Boot 3.5 / Java 17 | 用户、房间、权限、出席的权威。基本会议必须启动它 |
| 转写 | Flask + Whisper | 开源、免费 |
| 数据库 | MySQL | 成熟方案 |
| 缓存 | Redis | 多节点时才需要。单机会议不连接 Redis |

---

## 启动

登录之后才能开会。业务库是 `flow_capstone`，不要把 `sql/init.sql` 再导入一遍：那个脚本是历史库 `txhy_meeting`，这一版不读它，也不改它。密钥放在 gitignore 的 `.env.local`，样例是 `.env.example`。控制面说明、状态机和这次的测试记录在 `docs/capstone/control-plane.md`。

```bash
cp .env.example .env.local
# 编辑 .env.local：填 DB_PASSWORD、JWT_SECRET、FLOW_ADMISSION_SECRET、FLOW_INTERNAL_TOKEN

./scripts/init-db.sh
./scripts/dev.sh
```

`dev.sh` 启动 Spring `127.0.0.1:8080`、SFU `127.0.0.1:7100`、Vite `3000`。MySQL 需要已经在 `DB_PORT`（默认 3306）上运行，脚本不会重启它。Spring、`scripts/init-db.sh` 和 `docker-compose.yml` 读的是同一个 `DB_PORT`。

转写可选，不启动也不影响基本会议：

```bash
cd flask-service && source .venv/bin/activate && PORT=5100 python app.py
```

`docker-compose.yml` 是可选的 MySQL，发布端口是 `DB_PORT`，默认 3306。这一轮没有启动它。容器 HTTP 健康不等于 WebRTC 能通。上面「理论上 500+」仍是旧说法，这次没有压测。转写入口默认隐藏，不是正式功能。本机双浏览器会议的证据在 `docs/capstone/evidence/duo/`。局域网、HTTPS、NAT 和 TURN 没有验证。

开发日志里 2026-08-14 的「免登录直连 SFU」已经关掉：SFU 只接受 Spring 签发的短时票据，成员也不能自己广播「会议结束」。

---

## License

MIT License
