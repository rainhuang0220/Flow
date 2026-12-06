# 主持式会议：发言权与共享权

这是给客户端会话的契约。服务端在 `feat/capstone-control-plane` 上实现。本文不改 `frontend/`。

Flow 仍是语音主讲、屏幕共享、批注。不加入摄像头。主持式会议是在现有房间上加的一种模式，不是另一套会议系统。

## 两种模式

| `mode` | 谁可以发布 |
| --- | --- |
| `open` | 今天的会议。服务端不按发言权丢包。缺省就是它 |
| `hosted` | 同时最多一位音频发布者，同时最多一位屏幕发布者。两项独立，可以由不同的人持有 |

创建时省略 `mode`，或传 `open`，得到 open。传 `hosted` 得到主持式。别的值是 400 `参数不合法`。

房主可以在会议进行中切换，不必新建房间，也不必让大家退出再进。会议号、聊天和批注都留在原来的房间里。

`POST /api/meeting/{roomId}/mode`

```json
{"mode":"hosted","floorParticipantId":7,"screenParticipantId":9}
```

只有主持人可以调用。`floorParticipantId` 和 `screenParticipantId` 都可以省略。

| 方向 | 服务端做的事 | 客户端必须做的事 |
| --- | --- | --- |
| open → hosted | 留下至多一位发言者和一位共享者。省略发言者时，沿用当前发言者；没有的话，用已经在房间里的主持人；主持人还没加入则为空。省略共享者时，沿用当前共享者，否则为空。其他人的发布在 SFU 应用这份更新的快照后停止 | 不是自己持有的发送轨要停掉。服务端也会丢 |
| hosted → open | 模式改为 open，两位代数都加一。已经在说话的人可以继续说。服务端不会替任何人打开采集 | **任何麦克风都不得因为这次切换而自动打开。** 只有用户自己按下之后才采集 |

同一次切换只产生一个更新的快照：`modeGen`、`floorGen`、`screenGen` 一起加一。SFU 仍按代数丢掉更旧的快照，所以乱序的通知不会把模式切回去。推送失败时库里的模式已经是新的，SFU 还执行旧的，`mediaApplied` 为 false，重试成功后才收束。切换过程中的入会校验读到的是已提交的那一版。断线不改变模式。主持人离开仍按原来的规则交接，并且不把发言权交出去。

自由讨论有三个不同的数，不要合成一个：

| 数 | 是什么 | 不是什么 |
| --- | --- | --- |
| 2–50 | 创建请求能解析的配置上限。主持式房间可以用满这整个区间 | 容量测量。`max_peers: 500` 也只是 SFU 配置 |
| 50 | 主持式的产品支持上限，就是上面的配置上限 | 本机测到的 1 位发言加 199 位听众。那个测量不抬高接口 |
| 20 | 自由讨论全员发布已经通过的规模，也是自由讨论的产品支持上限 | 主持式的人数 |

创建 open 时，`maxParticipants` 超过 20 返回 400，`自由讨论已验证的人数上限是 20`。省略人数时 open 记 20，hosted 记 50。入会时，房间自己的 `maxParticipants` 仍然生效；房间若是 open，在场达到 20 人后再加入也是这句 400，即使库存的上限更高。已经在房间里的人重进不受这一条限制。

当前在场人数超过 20 时，不能切回 open。返回 409，`自由讨论已验证的人数上限是 20，当前房间不能切回`。房间保持 hosted，库存的 `maxParticipants` 不变。切回之后再加人，停在 20。切回 hosted 之后，又按房间自己的上限加人。主持式测到的人数不会把 20 抬高。

屏幕在 hosted 里仍是一人。open 里服务端仍转发每一路视频；一人共享仍是客户端原有的行为，这次不在 open 上再加一套服务端规则。

公网 `https://flow.plainlist.space` 从 2026-12-07 起跑的是 RC3.0（`90f224a`），记录在 `docs/deployment.md`。上面这三条人数规则里，切回 open 的 409 已经在那一版里。创建和入会也停在 20 的改动还没有部署。不要把配置上限 50 或本机 200 写成自由讨论已经支持的人数。

## 三件事不要混

| | 含义 | 不意味着 |
| --- | --- | --- |
| 发言权 `floorParticipantId` | 这个参会者被允许发布音频 | 麦克风已经打开。服务端不会远程打开麦克风 |
| 共享权 `screenParticipantId` | 这个参会者被允许发布视频（屏幕） | 已经在采集屏幕 |
| `mute` / `unmute` | 成员之间的信令，和以前一样 | 授权或撤销。静音也不是停止发布 |

屏幕采集里带上的系统声音是音频，要另外持有发言权才会被转发。

## 谁可以做什么

主持人是 `meeting_room.host_id`，和以前的交接规则相同。主持人离开时，房间交给 `join_time` 最早、还没离开、有用户 id 的那一位。**发言权和共享权不跟着主持人走。** 离开的人如果正持有其中一项，那一项清空。接任的主持人不会自动拿到。

| 动作 | 谁 |
| --- | --- |
| 举手、取消举手、申请共享、取消申请 | 已经加入的成员。已经持有该项的人再申请，是空操作 |
| 批准、拒绝、撤销 | 只有主持人 |
| 让出，或让给另一位还在房间里的成员 | 当前持有者。目标不合法时，持有者不丢 |
| 读快照 | 主持人，或还在房间里的成员 |

断线（`DISCONNECTED`）不收回授权。同一个人重连后仍可发布，但要自己再打开麦克风或屏幕。离开（`LEFT`）和会议结束会收回。结束会议仍由原来的结束接口做。

空窗是允许的：可以暂时没有发言者。不允许两个人同时被转发。

## 状态怎么唯一

Spring 锁住房间行，在同一个事务里改持有者和代数。`floor_gen` 和 `screen_gen` 各自只增不减。同一个人再次被批准，代数不动。换成别人，或清空，代数加一。

事务里同时写入 `media_grant`。提交之后才通知 SFU。SFU 只接受两代都不比已见过的更旧的快照。旧快照被丢掉，不会把前一位发言者请回来。通知失败就按 `media_revoke` 的方式重试，最多快试 8 次，之后留下 `failed_at`，再低频补偿。

数据库已经转交、SFU 还没收到时，旧的持有者仍被转发，新的持有者的包被丢掉。这是一段只有旧发言者的时间，不是两路一起转发。SFU 切换时先拆掉不再允许的订阅，再放行新的持有者。中间可以没有声音。

SFU 重启后，下一次入会校验会带上当前授权。已经连着的插座会断，重连时重新校验。

## 接口

成功体仍是 `{code, message, data}`。下面的路径都要登录。`{roomId}` 是会议号。

`GET /api/meeting/{roomId}/floor`

```json
{
  "mode": "hosted",
  "floorParticipantId": 7,
  "floorGen": 3,
  "screenParticipantId": null,
  "screenGen": 1,
  "hands": [
    {"participantId": 8, "userId": 2, "displayName": "Bo", "raisedAt": "2026-12-06T12:00:00"}
  ],
  "screenRequests": [
    {"participantId": 9, "userId": 3, "displayName": "Cy", "requestedAt": "2026-12-06T12:00:01"}
  ],
  "you": {
    "participantId": 8,
    "host": false,
    "handRaised": true,
    "screenRequested": false,
    "holdsFloor": false,
    "holdsScreen": false
  },
  "mediaApplied": true
}
```

没有持有者时，两个 id 是 JSON `null`。`mediaApplied` 为 false 表示还有授权行没被 SFU 确认。open 房间也可以 GET，变更类接口则拒绝。

| 方法 | 路径 | 正文 |
| --- | --- | --- |
| POST | `.../floor/hand` | 无 |
| POST | `.../floor/hand/cancel` | 无 |
| POST | `.../floor/grant` | `{"participantId":8}` |
| POST | `.../floor/deny` | `{"participantId":8}` |
| POST | `.../floor/revoke` | 无 |
| POST | `.../floor/yield` | 无，或 `{"participantId":9}` |
| POST | `.../screen/request` | 无 |
| POST | `.../screen/request/cancel` | 无 |
| POST | `.../screen/grant` | `{"participantId":9}` |
| POST | `.../screen/deny` | `{"participantId":9}` |
| POST | `.../screen/revoke` | 无 |
| POST | `.../screen/yield` | 无，或 `{"participantId":8}` |

响应 `data` 都是上面的快照。

| HTTP | `message` | 何时 |
| --- | --- | --- |
| 400 | 参数不合法 | 缺参会者、让给自己、正文不是合法数字 |
| 400 | 对方不在会议中 | 目标已离开或不在这个房间。让出失败时，原持有者还在 |
| 401 | 未登录时由现有安全过滤返回 | |
| 403 | 请先加入会议 | 变更的人还没有参会者行 |
| 403 | 只有主持人可以批准或撤销 | 成员调用批准、拒绝、撤销 |
| 403 | 你没有发言权 | 不是发言者却让出发言权 |
| 403 | 你没有共享权 | 不是共享者却让出共享权 |
| 403 | 没有权限 | 不是主持人也不是成员，却来读 |
| 403 | 会议已结束 | |
| 404 | 会议室不存在 | |
| 409 | 当前会议不是主持模式 | open 房间上的变更 |
| 429 | 尝试过多，请稍后再试 | 同一用户对同一房间的变更，默认每分钟 120 次。GET 不计入 |

创建多一个字段：`POST /api/meeting/create` 的 `mode` 为 `open` 或 `hosted`。房间视图多一个 `mode`。

入会校验 `POST /internal/sfu/admissions/verify` 在原有 `allow`、`gen`、`pid`、`room` 之外增加 `mode`、`floorParticipantId`、`floorGen`、`screenParticipantId`、`screenGen`。旧 SFU 会忽略不认识的字段。

## 通知

SFU 在应用一份快照后，向房间广播，没有 `from`：

```json
{
  "type": "broadcast",
  "data": {
    "type": "floor-state",
    "source": "sfu",
    "mode": "hosted",
    "floorParticipantId": 7,
    "floorGen": 3,
    "screenParticipantId": null,
    "screenGen": 1
  }
}
```

成员发不出这条。`floor-state` 不在成员广播白名单里。会议结束仍只认原来的 `meeting-ended` 且 `source` 为 `sfu`、没有 `from`。收到 `floor-state` 之后再 GET 一次快照，拿到举手和申请列表。

## 迁移顺序

1. 先上这一版服务端也可以。不传 `mode` 的客户端仍是 open，行为和现在一样。
2. 强制执行要等 SFU 一起换。只有 Spring、SFU 还是旧的时，`hosted` 的授权推送会失败并重试，媒体仍按 open 转发。所以不要在只更新了一边的生产上开主持式。
3. 客户端再按 `mode` 分支。open 保持现在的入会即采集麦克风。hosted 按上面的规则，在用户自己打开之前不建立发送轨。
4. 人数上限等容量结论写进部署记录之后再动。这一轮没有改 2–50。
