# Flow 系统设计说明书

2026-12-18 · 随记迭代基于 `ef32bfd` · [需求规格](requirements.md) · [附录 B　开发规范](development-standards.md)

## 1　总体架构与部署边界

一次会议有两类状态。Spring 和 MySQL 记录谁有权参会、谁能发布、房间是否结束。Go SFU 维护当前连接并选择要转发的媒体。浏览器用短期票据把两者关联起来。即使信令连接正常，仍要单独检验音频和共享画面是否到达。

![浏览器通过 Caddy 访问控制面与信令，WebRTC 独立连接 SFU，浏览器可加载本机推理引擎](figures/architecture.svg)

### 组件与职责

| 组件 | 实现入口 | 设计职责 |
| --- | --- | --- |
| 单一 Web 客户端 | [Vue 路由](../../frontend/src/router/index.js) | Vue 3、Pinia 管理页面和状态。桌面与移动共用会议页，根据设备能力显示采集和播放操作 |
| 控制面 | [Spring 服务](../../backend/src/main/java/com/txhy/meeting/service/) | Java 17、Spring Security、MyBatis 处理身份、授权、出席记录、好友、邀请、审计和对账 |
| 媒体面 | [Pion SFU](../../sfu/internal/) | WebSocket 负责协商、成员事件和会中消息。WebRTC 负责语音和屏幕轨道，按订阅者转发 |
| 端侧推理 | [字幕引擎](../../frontend/scripts/CAPTIONS.md) | 浏览器 Worker 执行语音识别、翻译，基础通话不依赖模型 |

### 网络路径

自托管默认由 Caddy 提供同源 HTTPS，转发 `/api/*` 和 `/sfu/ws`，公开汇总健康检查。服务间 `/internal/*` 只走内部网络并校验 `X-Flow-Internal`。媒体优先走可达的 UDP 地址，可配置 Coturn 中继。应用通过 `/api/meeting/ice` 获取配置，长期中继密钥留在服务端。

设计依据见[成员归属](../adr/0001-control-plane-owns-membership.md)、[边缘代理和媒体](../adr/0002-edge-proxy-and-direct-udp.md)、[单一客户端](../adr/0003-one-web-client.md)。本地端口与环境见[开发指南](development.md)，生产拓扑见[自托管指南](../../deploy/README.md)。

## 2　入会协议与数据一致性

### 从链接到首条媒体轨道

1. **登录与路由**　访问 `/meeting/:roomId` 或 `/invite/:id` 时保留站内返回路径。登录 JWT 用于 REST。邀请经校验后仍走正常入会流程。
2. **预留席位**　浏览器向 `POST /api/meeting/join` 提交九位字符串 `roomId` 和可选 `password`。Spring 限流并锁定房间行，检查状态及密码。先查当前用户活动席位，仅新增时计数。返回 `participantId`、`room`、`displayName` 及有效期 90 秒的单次 `ticket`。
3. **消费票据**　客户端携票据建立 `/sfu/ws`。SFU 验签后调用 `POST /internal/sfu/admissions/verify`。Spring 核对房间、用户、席位、过期、撤销和消费状态，在事务内消费票据并增加连接代数。任一步失败均拒绝接入。
4. **建立媒体**　SFU 用参会记录 ID 和代数登记连接，更高代替换旧连接。浏览器收到 `joined` 后协商媒体，独立观察 ICE、收包、解码及播放。重连通过 `POST /api/meeting/ticket` 换票，保留原加入时间。

### 核心实体与约束

| 数据 | 关系与关键字段 | 一致性要求 |
| --- | --- | --- |
| `user`、`meeting_room` | 用户可主持多场。外部会议号与库内主键分开，`host_id` 指向当前主持人 | 密码用 BCrypt。建房即进行中，结束后不复开 |
| `meeting_participant` | 连接用户与房间，一次出席可对应多代连接 | 用 `conn_gen` 区分重连，新连接不受旧断开回调影响 |
| `admission_ticket` | 一个席位可先后获取多张票据，按 `jti` 定位 | 一票仅成功消费一次，已离席或已结会时拒绝 |
| `media_grant`、`media_revoke` | 分别保存权限同步及撤销任务 | 提交后分发，失败补偿。授权、离席与整房关闭按作用范围处理 |
| `audit_event` | 操作者、动作、房间及原因 | 用于核查拒绝、交接及对账，避免保存凭证 |

### 状态转换

房间 `status` 从进行中（1）变为已结束（0）。席位从 `AUTHORIZED` 到 `CONNECTED`，网络掉线可进入 `DISCONNECTED` 并通过换票恢复。主动离开进入终态 `LEFT`。房间的 `admit_seq` 随准入活动递增，阻止对账按旧快照结束刚有成员进入的房间。

实现见[建表脚本](../../sql/flow_capstone.sql)、[启动补丁](../../backend/src/main/java/com/txhy/meeting/service/SchemaPatch.java)和[会议服务](../../backend/src/main/java/com/txhy/meeting/service/MeetingService.java)。

## 3　会议控制与异常恢复

### 授权如何落到媒体

自由讨论允许多人发布。主持会议使用两组独立的持有者和版本号。主讲人 A 与演示者 B 可以同时工作。若主持人把发言权从 A 交给 C，SFU 应停止转发 A 的音频，保留 B 的屏幕，等待 C 主动开麦。共享中的系统音频也受发言权约束。

| 操作 | 接口，相对 `/api/meeting` | 约束与结果 |
| --- | --- | --- |
| 创建与查询 | `POST /create`、`GET /room/{roomId}` | 创建用 `roomName`、`mode`、`maxParticipants` 和可选密码，房间视图用 `hasPassword` 标记 |
| 读权限与切换 | `GET /{roomId}/floor`、`POST /{roomId}/mode` | 仅主持人可切换。超过 20 人转 `open` 返回 409，仍为 `hosted` |
| 申请与授权 | `POST /{roomId}/floor/hand`、`POST /{roomId}/screen/request` | 两组资源分别提供 `grant`、`deny`、`revoke`、`yield`。批准目标用参会记录 ID |
| 离开与结束 | `POST /leave`、`POST /end/{roomId}` | 离开核对本人 `participantId`。主持权按加入顺序交接，原持有人的发布权清空 |
| 历史与统计 | `GET /mine`、`GET /{roomId}/stats` | 分别按本人和当前主持人鉴权 |

Spring 锁房间更新授权和版本。SFU 按版本应用快照，丢弃迟到的旧授权。若 `mediaApplied=false`，数据库已提交，媒体侧可能仍执行旧策略。页面提示同步中，待补偿后重读。共享选择器返回时还要复核房间与持有人，取消、失权或发布失败均释放采集。

### 故障与处理

- **信令中断**　当前客户端的已建立连接关闭会先调用 `onLeft` 清除页面加入标志，非主动关闭再安排重连。最多 5 次，退避上限 8 秒。恢复后重取成员与权限。应复测重连期间聊天入口和草稿，不把页面标志当作服务端离席。
- **首次 ICE 卡住**　仅在纯 STUN 配置、初次检查约 4 秒仍无响应、目标为 UDP host 且至少已发 5 次检查等条件满足时，尝试一次不带 ICE 服务器的直连。保留 TURN 和强制中继策略。
- **结会或对账失败**　主动结会先提交业务状态，再通知 SFU，撤销失败入队重试。对账遇 SFU 不可达则跳过，有人在会则保留。仅在空闲、多次观测、宽限及准入序号复核均满足时结束。

参见[权限契约](floor-control.md)、[重试判定](../../frontend/src/utils/ice-retry.js)、[对账逻辑](../../backend/src/main/java/com/txhy/meeting/service/RoomReconciler.java)。

## 4　协作数据、授权与验证

### 消息的接收者和保存位置

| 通道 | 路由方式 | 保存和失败处理 |
| --- | --- | --- |
| 会中公屏与私聊 | SFU 从已准入连接识别发送人。私聊仅路由到同房目标参会者的当前连接 | 页面内存保留消息。重试沿用 `clientMessageId`。仅对端回执表示收到，不支持私聊则停止发送 |
| 屏幕批注 | 浏览器把 `anno-*` 事件经 SFU 发至房内，接收端绘制到当前共享画面 | 批注层随共享生命周期管理，不提供会后回放 |
| 好友与站内邀请 | Spring 通过 `/api/friends`、`/api/invitations`、`/api/inbox` 按账号鉴权 | `friendship`、`meeting_invitation` 记录关系和状态，`directory_replay` 支持请求重放，`friend_message` 存好友消息及已读时间 |
| Web Push | `/api/push/subscription` 绑定订阅，通知定位邀请，打开后重新鉴权 | 启动补丁创建 `web_push_subscription`。通知可用性与邀请状态分开 |

### 转录的信任边界

主持人发起转录时，SFU 核验主持权限。各参会者按请求和当前连接确认，重连不继承旧授权。主持端按获准音轨在本机识别，逐字稿保存在当前浏览器的 IndexedDB。个人字幕在自己的设备上单独运行。会中语音仍经 SFU 传输。

[个人随记](../../frontend/src/notebook/)使用独立存储，按账号和房间索引。截图同步合成视频原始帧与可见笔迹。听写使用独立麦克风流和音频工作线程，复用字幕模型文件。交接按截图时间与本机逐字稿对齐，允许人工选择，不自动引用。见[实现与核验记录](meeting-evidence.md)。

### 需求与验证入口

| 需求 | 主要实现 | 建议核验入口 |
| --- | --- | --- |
| R01–04、R13–14、R16 | 登录、会议服务、管理接口、对账 | [Java 集成测试](../../backend/src/test/java/com/txhy/meeting/)、[部署核对表](../../deploy/test/device-checklist.md) |
| R05–09 | WebRTC、授权与采集状态 | [跨浏览器探针](../../frontend/test/xplat/README.md)、[SFU 测试](../../sfu/internal/sfu/) |
| R10–12 | [聊天协议](../../sfu/internal/sfu/chat.go)、好友与邀请 | 三账号隔离、重复发送、推送拒绝与过期邀请 |
| R15、R17 | [同意协议](../../sfu/internal/sfu/notes.go)、[随记](../../frontend/src/notebook/) | 重新确认、换人、截图、听写、导出和账号隔离，见[浏览器测试](../../frontend/test/browser/notebook.cjs) |

跨模块验收按[非功能要求](requirements.md)记录环境与结果。开发、测试和回滚步骤见[开发规范](development-standards.md)。
