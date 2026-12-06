# 控制面（2026-12-03）

这是课程记录，不是产品首页。产品说明在根 `README.md`，自建部署在 `deploy/README.md`，集成验收以 `docs/product/rc1.md` 里写明的提交为准。下文的通过次数是当时那次运行，不能累加成后来的集成版本已经通过。

基线是 `860bf224fb62c9e862f9bc9cd9354c0bbaaeb92e`。这一版不重写 Go SFU，不换会议产品，不重做导播台界面。Spring Boot 仍是业务权威，Go SFU 仍是媒体权威。两边没有同一个数据库事务。

历史库 `txhy_meeting`（`sql/init.sql`）没有被读取、迁移或删除。新库只叫 `flow_capstone`。测试库只叫 `flow_capstone_test`。

## 和基线的差别

| 基线 | 这一版 |
| --- | --- |
| 用户密码和房间密码明文比较、明文返回 | BCrypt。接口只给 `hasPassword`。非 bcrypt 的旧值在一次成功校验后改写成哈希。历史明文用户没有被导入 |
| 未登录可以拉 `/api/meeting/recent`，响应带房间密码 | 该接口删除。登录用户只能看自己主持或参加过的会议 |
| SFU `/ws?room=&name=` 会建房 | `/ws` 只认 `ticket`。没有票据是 401 |
| 签名没过期就能进已结束的房间 | SFU 先验 HMAC，再问校验器。房间不是进行中、票据已用过或已作废，都拒绝 |
| 成员可以广播 `meeting-ended` | 客户端只能转发 mute / unmute / screen-share-start / screen-share-stop / chat / anno-*。结束会议由 Spring 写库，再由 SFU 在内部关闭时广播 |
| 人数和离开是先查后写 | 锁房间行，再计数、插入、离开、换主持人 |
| 列表接口会把超过 10 分钟且 MySQL 里没有人的房间直接结束，不问 SFU | 对账单独跑。SFU 连不上就不结束 |
| 游客可以 join | 加入必须登录。会议页路由守卫只是体验，不是安全边界 |
| Java STOMP `/ws` 开着但前端不用 | 默认关闭（`flow.legacy-stomp.enabled`、`flow.legacy-signaling.enabled`） |
| 转写服务是旁路 | 仍然可选。基本会议不连 Flask |

## 谁说了算

```mermaid
flowchart LR
  browser[Vue 客户端]
  spring[Spring :8080]
  mysql[(flow_capstone)]
  sfu[Go SFU 127.0.0.1:7100]
  browser -->|登录、建房、加入、离开、结束| spring
  spring --> mysql
  spring -->|90 秒票据| browser
  browser -->|WebSocket ticket| sfu
  sfu -->|POST /internal/sfu/admissions/verify| spring
  spring -->|房间状态、票据、参会者| mysql
  sfu -->|媒体转发| browser
```

Spring 决定：用户、角色、房间是否存在、房间是进行中还是已结束、谁是主持人、能不能加入、出席记录、管理审计。

SFU 决定：这条 WebSocket 上的对等端、RTP 转发、层转发。它不发会议号，也不把未过期签名当成入场券。

内部调用带 `X-Flow-Internal`。SFU 默认只绑 `127.0.0.1`。Spring 默认只绑 `127.0.0.1:8080`。`/health` 仍然公开，只报汇总人数，不报房间名单。

## 数据

```mermaid
erDiagram
  USER ||--o{ MEETING_ROOM : hosts
  USER ||--o{ MEETING_PARTICIPANT : joins
  MEETING_ROOM ||--o{ MEETING_PARTICIPANT : contains
  MEETING_ROOM ||--o{ ADMISSION_TICKET : issues
  MEETING_PARTICIPANT ||--o{ ADMISSION_TICKET : presents
  MEETING_ROOM ||--o{ AUDIT_EVENT : records
  MEDIA_REVOKE }o--|| MEETING_ROOM : retries
```

`user` 存账号和 bcrypt 密码。`meeting_room.status` 1 是进行中，0 是已结束，`admit_seq` 是入会栅栏。`meeting_participant.conn_gen` 是这一次连接的代。`admission_ticket` 是 90 秒票据，用过或作废都不能再进。`media_revoke` 是关媒体失败后的补偿队列，`failed_at` 表示快重试已经用完。`audit_event` 只记动作和短原因，不记密码、JWT 或票据。历史库 `txhy_meeting` 不在这张图里。

## 入会

```mermaid
sequenceDiagram
  participant B as 浏览器
  participant S as Spring
  participant M as MySQL
  participant G as SFU
  B->>S: POST /api/meeting/join
  S->>S: 按用户和会议号限流
  S->>M: 锁房间，校验密码和人数
  S->>M: admit_seq 加一，签发 90 秒票据
  S-->>B: ticket
  B->>G: WebSocket /ws?ticket
  G->>G: 核对 HMAC
  G->>S: POST /internal/sfu/admissions/verify
  S->>M: 锁房间，消费票据，conn_gen 加一
  S-->>G: allow, gen
  G->>G: 代际不旧才登记，替换同一个人的旧插座
  G->>S: POST /internal/sfu/peers/connected
```

重连不改 `join_time`。它走 `POST /api/meeting/ticket`，同样把 `admit_seq` 加一。对账如果拿着旧序号，就不能把这个房间结掉。

## 结案

```mermaid
flowchart TD
  A[进行中的房间] --> B{谁触发}
  B -->|主持人结束| C[锁房间并结束]
  B -->|最后一人离开| C
  B -->|对账| D{SFU 快照}
  D -->|未知| E[跳过]
  D -->|有人| F[不结束，必要时记漂移]
  D -->|404 或缺人| G[累计观测]
  G --> H{宽限已过且次数够，序号未变}
  H -->|否| E
  H -->|是| C
  C --> I[库提交]
  I --> J[通知 SFU 关 PeerConnection]
  J -->|失败| K[media_revoke 快重试，耗尽后低频补偿]
```

一次或两次 404 停在「累计观测」，不会走到结案。

## 状态

没有单独的「已创建」状态。创建成功就是进行中，因为产品没有预约，前端把 `status !== 1` 当成已结束。

```mermaid
stateDiagram-v2
  [*] --> ACTIVE: 创建
  ACTIVE --> ENDED: 主持人结束 / 最后一人离开 / 对账确认空闲
  ENDED --> [*]
```

`meeting_room.status`：1 进行中，0 已结束。已结束不再打开。

参会者：`AUTHORIZED`（入会成功，还没被 SFU 消费票据）、`CONNECTED`（票据已消费）、`DISCONNECTED`（SFU 回调，房间不结束）、`LEFT`（终态，不会被断开回调盖掉）。

同一用户再次加入复用未离开的那一行。主持人创建房间时不占座位，加入才占。人数上限接口允许 2–50，缺省 50，为的是现有创建请求。目标使用规模是 2–20 人。50 不是压测结论。

离开：只有这一行的用户能离开。重复离开没有第二次主持人顺延。主持人离开且房间里还有人时，主持人交给 `join_time` 最早、未离开、有用户 id 的那一位。最后一人离开会结束房间，然后通知 SFU 关闭。数据库提交成功之后才关 SFU。关失败时响应里 `sfuClosed` 是 false，房间在库里仍然已结束。

## 票据

`v1.` + base64url(规范 JSON) + `.` + base64url(HMAC-SHA256)。JSON 键顺序是 `exp, jti, name, pid, room, uid`。房间号是字符串。`jti` 32 字符。有效期 90 秒。

SFU 先核对 HMAC，再把原始票据交给校验器。Spring 再核对 HMAC，并检查：票据未作废、未消费、房间进行中、参会者不是 LEFT。通过后消费 `jti`。重连必须 `POST /api/meeting/ticket` 换一张。旧的未消费票据作废。

Go 和 Java 共用这一条测试向量（密钥只出现在测试代码里）：

`v1.eyJleHAiOjE4OTM0NTYwMDAsImp0aSI6IjAxMjM0NTY3ODlhYmNkZWYwMTIzNDU2Nzg5YWJjZGVmIiwibmFtZSI6IkFkYSIsInBpZCI6Nywicm9vbSI6IjEyMzQ1Njc4OSIsInVpZCI6M30.2Me7McMhuOHr1caNkS7LvsmPMEsUQO2veBjwi4-SEz4`

## 权限

| 动作 | 未登录 | 参会者 | 主持人 | 系统管理员 |
| --- | --- | --- | --- | --- |
| 注册、登录、健康检查 | 可以 | 可以 | 可以 | 可以 |
| 建房、加入、看自己的会议 | 不可以 | 可以 | 可以 | 可以，但是管理员身份不带来主持人权力 |
| 结束会议、看出席统计 | 不可以 | 不可以 | 可以 | 不可以 |
| 看转写 | 不可以 | 参加过这场可以 | 可以 | 没有参加就不可以 |
| 审计、服务健康、手动对账 | 不可以 | 不可以 | 不可以 | 可以 |
| 内部校验票据 | 仅内部令牌 | 同左 | 同左 | 同左 |

系统管理员和房间主持人不是一回事。没有自动提权。管理员审计页不返回密码和转写正文。

登录失败一律「用户名或密码错误」。校验失败是「参数不合法」，不回显被拒绝的值。JWT 角色只有 `USER` 或 `ADMIN`，8 小时。

限流是单机内存窗口，键里不放密码、票据或 JWT。过期窗口会清掉。

| 动作 | 键 | 默认 |
| --- | --- | --- |
| 登录 | `login:{来源地址}:{用户名}` | 每分钟 8 次 |
| 加入 | `join:{用户 id}:{会议号}` | 每分钟 8 次 |
| 会议密码错误 | `pw:{用户 id}:{会议号}` | 每分钟 5 次，满了以后正确密码也要等 |

加入不再用来源地址分桶。同一代理后面的不同账号各算各的。密码错误只锁出错的那个用户。测试 profile 把加入放到每分钟 1000 次；`ProductionThresholdTest` 把加入改回 8、密码改成 3，验证同一地址的 12 个用户能加入，且一个人的错误密码不挡住另一个人。

昵称长度是 Unicode 码点，Java 和 Go 都是最多 100。一个汉字算 1，不算 3 个字节。注册时就拒绝更长的昵称，避免账号建成之后票据被 SFU 丢掉。

## 对账

这是这一版唯一的专项，不是新的 simulcast 调度。现有的按 RID 转发还在。浏览器屏幕共享能不能稳定出多层，这次没有测量，所以不把合成 RTP 说成屏幕共享收益。

调度默认每 30 秒。也可以 `POST /internal/reconcile` 或 `POST /api/admin/reconcile`。只看开始时间早于空闲窗口（默认 10 分钟）的进行中房间。

| SFU 探测 | 动作 |
| --- | --- |
| 连不上，或 JSON 不像一份房间快照 | 不结束。审计 `RECONCILE_SKIP` |
| 200，`present:true`，`peers` > 0 | 不结束。库里没有活跃参会者则审计 `RECONCILE_DRIFT` |
| 200，`present:true`，`peers` = 0 | 空房观测。默认要连续 2 次，并且离第一次观测已过宽限（默认 90 秒），才允许结案 |
| 404，`present:false`，`peers` = 0 | 进程里没有这个房间，常见于 SFU 重启。这不是散会。默认要连续 3 次，并且宽限已过，才允许结案。一次或两次 404 不结束 |

宽限期内 `admit_seq` 变了，或者又探测到人，这次结案判断作废，计数从头再来。结案前仍会再锁房间：序号与探测前不一致，或参会活动不早于空闲截止时间，就不结束。

`GET /internal/rooms/{id}`：404 且 `present:false`、`peers` 为整数 0，只表示内存里没有房间对象。200 必须带相同房间号、`present:true` 和非负整数 `peers`，`peers` = 0 才是「房间还在、里面没人」。缺字段、类型不对、401、500、超时都是未知，不能结案。

对账在探测前记下 `meeting_room.admit_seq`。加入、换票和校验票据都会在行锁里把序号加一。结案时重新锁行：序号变了，或参会活动不早于空闲截止时间，就不结束。SFU 在同一把 `admitMu` 里检查房间墓碑再创建房间，所以校验已经成功、会议随后被结束的那条连接不能把房间再建出来。

离开在 `READ COMMITTED` 里做。事务一开始的普通读只用来找到房间，真正的计数、顺延和是否结束都发生在锁住房间行之后，并且避开 MyBatis 会话缓存。这样在等锁期间提交的加入或另一次离开不会被旧快照吃掉。

连接有 `conn_gen`。校验票据只消费票据并把状态放回 `AUTHORIZED`。SFU 加入成功后才回调 connected。断开回调带旧的 generation 时，不会覆盖更新的 `CONNECTED`。同一个参会者的新 WebSocket 会替换旧的，不额外占一个媒体席。离开或结束会议会关掉对应的 PeerConnection，而不只是信令插座。关失败写入 `media_revoke`。快重试最多 8 次。第 8 次仍失败就写下 `failed_at`，审计 `MEDIA_REVOKE_FAILED`，管理健康检查里能看到未完成的条数。之后每 10 分钟再试一小批，成功则审计 `MEDIA_REVOKE_RECOVERED`。不会在耗尽之后无声丢掉。

列表「我的会议」不会顺手结束房间。

统计里的 `media` 永远是 null。控制面不采集 RTP，不编造带宽、丢包或抖动。平均加入延迟只在 `join_latency_ms` 真有值时给出。

## 接口

成功体是 `{code, message, data}`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/auth/register` | 公开 |
| POST | `/api/auth/login` | 公开。返回 token、userId、username、displayName、role |
| GET | `/api/auth/me` | 无密码字段 |
| POST | `/api/meeting/create` | `roomName`、可选 `password`、`maxParticipants` 2–50。open 超过已验证的 20 人被拒绝；hosted 可以用到 50 |
| GET | `/api/meeting/room/{roomId}` | `hasPassword`，无密码字段 |
| GET | `/api/meeting/mine` | `items,total,page,size`。`status` 可选，`sort` 只接受升序或降序 |
| POST | `/api/meeting/join` | 返回 `joinToken` 与 `participantId` |
| POST | `/api/meeting/ticket` | 重连换票 |
| POST | `/api/meeting/leave` | `{participantId}`。需要 Authorization。`sendBeacon` 带不上这个头 |
| POST | `/api/meeting/end/{roomId}` | 仅主持人。`data.sfuClosed` |
| GET | `/api/meeting/{roomId}/stats` | 仅主持人 |
| GET | `/api/transcription/room/{roomDbId}` | 主持或参加过 |
| GET | `/api/admin/health` | spring、database、databaseName、sfu、人数仅在 SFU 通时出现、lastReconcile、mediaRevokeFailed |
| GET | `/api/admin/audit` | 分页 |
| POST | `/internal/sfu/admissions/verify` | `{ticket}` |
| POST | `/internal/sfu/peers/disconnected` | 只把状态改成 DISCONNECTED |

## 本地启动

样例在 `.env.example`。本机密钥放 `.env.local`，该文件已被 gitignore。不要把密码写进仓库。

```bash
# 只创建 flow_capstone。不碰 3306 上已有的其他库。
./scripts/init-db.sh

# Spring 127.0.0.1:8080、SFU 127.0.0.1:7100、Vite 3000
./scripts/dev.sh
```

`DB_PORT` 同时被 Spring、`scripts/init-db.sh` 和 `docker-compose.yml` 读取，默认 3306。本机 3306 已经被占用时，在 `.env.local` 里改成同一个空闲端口，三处一起变。Compose 只是可选的 MySQL，这一轮没有启动它。

转写源码还在，界面入口默认隐藏，也不下载模型。它不是这项产品的正式功能。不启动 Flask，基本会议不受影响。

支持边界：

| 环境 | 状态 |
| --- | --- |
| 本机 `127.0.0.1`，HTTP，两个 Chrome，假采集设备，真 WebRTC | 2026-12-04 跑通。见 `docs/capstone/evidence/duo/` |
| 局域网 | 未验证 |
| HTTPS | 未验证 |
| NAT 之后的家庭网络 | 未验证 |
| TURN | 没有配置，也没有验证 |
| 语音转写、会议纪要 | 不是正式功能 |

没有购买外部服务，也没有新增必须付费的依赖。HTTP 容器起来不等于 UDP/ICE 能通。

## 这次实际跑过的测试

2026-12-04，本机。没有 reset，没有推送，没有动 `txhy_meeting`。

Java 必须让测试配置生效。若环境里已有 `JWT_SECRET`、`FLOW_ADMISSION_SECRET` 或 `FLOW_INTERNAL_TOKEN`，它们会盖过 `application-test.yml`。下面这次是先取消这三个变量，只留数据库口令。

```bash
cd backend && mvn test
```

退出码 0。库是 `flow_capstone_test`。40 个测试，0 失败。

| 测试集 | 通过 |
| --- | --- |
| `ControlPlaneTest` | 29 |
| `AdmissionAndLimitTest` | 6 |
| `ProductionThresholdTest` | 2 |
| `HttpSfuGatewayTest` | 3 |

其中包含：同一地址 12 个用户按生产阈值加入、密码错误不连坐、中文昵称注册后能入会、只换票不改 `join_time` 的序号栅栏、两次 404 不结案、第三次缺席前有活动则撤销、快重试耗尽后留下 `failed_at` 再补偿、等锁期间插入的参会者不会被离开事务擦掉、两个离开一起等锁后房间只结束一次。

Go：

```bash
cd sfu && GOTOOLCHAIN=local go test ./... -count=1 -timeout 420s
```

当前工作树一次全量退出码 0：`internal/admission` 0.583s，`test` 7.674s。日志 `docs/capstone/evidence/simulcast/current-full.log`。基线 `860bf22` 的独立工作区同命令也是退出码 0，`test` 5.737s。基线还没有 `internal/admission`。

`TestSimulcastLayerForward` 各跑 3 次，不改断言、不加大超时：

| 次序 | 当前工作树 | 基线 860bf22 |
| --- | --- | --- |
| 1 | 通过，0.10s，3 层都登记 | 通过，0.10s |
| 2 | 通过 | 通过 |
| 3 | 失败，11.06s | 通过 |

失败那次的阶段：三层 RTP 在 SFU peer 还是 `connecting` 时就开始泵；客户端和对端随后都到了 `connected`（ICE/DTLS 完成）；10 秒内 `LayerCount` 仍是 0，OnTrack 没有登记层。应答里已经有 `a=rid` 和 `a=simulcast:send q;h;f`。所以失败点在连接完成之后的第一包，不是信令没谈成。3 次里 1 次这样，不能写成稳定。原始日志在 `docs/capstone/evidence/simulcast/`。

双浏览器是隔离端口上的 Spring、当前 SFU 和 Vite，Chrome 假采集设备，WebRTC 没有 mock。命令是 `node frontend/test/e2e/launch-duo.js`，退出码 0。证据在 `docs/capstone/evidence/duo/result.json` 和同目录截图。会议号 626128038：双向音频入站字节从 0 增到 5839 和 6247；静音后再打开；远端视频入站 640 字节；批注像素出现在另一端；断线后 `conn_gen` 从 1 到 2，`reconnect_count` 从 0 到 1；主持人离开后库里的主持人变成后加入的那位；结束之后信令插座为 0，房间状态 0，SFU 探测 404；历史页看到已结束；管理页读到 `flow_capstone_test`。

## 课程六维

| 维 | 看什么 | 结论 |
| --- | --- | --- |
| 需求与边界 | 还是浅色 ON AIR，语音和屏幕共享优先 | 转写入口隐藏，不称正式功能。局域网、HTTPS、NAT、TURN 未验证 |
| 架构 | 两段式准入、序号栅栏、代际、对账与补偿 | 图和接口在本文。Spring 与 SFU 仍不是同一个事务 |
| 实现 | 本轮点名的八项 | 有对应测试。离开改为读已提交并在锁后重读 |
| 测试 | 命令、退出码、原始日志 | Java 40/40。Go 全量各 1 次通过。Simulcast 当前 3 次中 1 次失败。双浏览器退出码 0 |
| 工程 | 能按 README 配起来，且不靠付费服务 | `DB_PORT` 三处一致。Compose 没有实际启动 |
| 特色 | 准入、栅栏、补偿、已有 Simulcast | 前三项有确定性测试。Simulcast 机制还在，通过率不能写成 100% |

## 还没做

TURN、500 人、多 SFU、录制、把 `txhy_meeting` 迁进来、Docker Compose 实际启动、物理麦克风。Whisper 模型没有下载。Simulcast 在连接完成后仍可能 10 秒内登记 0 层。
