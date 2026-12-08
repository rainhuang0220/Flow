# B · 会中聊天契约

基线 `a09f330bb7820b22b5028ff8a8b382b3e0acb68f`。本文件是会中群聊和私聊的接口。`MeetingPage.vue` 的接线留给 A。这里没有离线聊天表，也没有改 Spring 准入。

## 范围

侧栏里的 `ChatPanel` 能打开群聊、点一名成员进入私聊、发送文本和 emoji、显示未读数、在失败后用同一个 `clientMessageId` 重试。群聊草稿和每个私聊草稿分开保存。收到私聊时不改当前发送对象。收件人离开时草稿还在，并写明对方已离开。输入法组合期间的 Enter 不发送。

私聊只进入当前房间里该参与者当前连接的信令队列。连接代数仍由 `admit` 维护：`byPID` 只留同一参与者更高的一代。旧套接字被替换后既不能再把消息发出去，也收不到新的私聊。

## 不在本提交

- 不改 `frontend/src/views/MeetingPage.vue`。现有 `onMessage` 仍会把旧的公开 `broadcast` 聊天显示成 toast。
- 不增加聊天表，不调用 MySQL，不保存会后历史。同页重连前已经收进 `ChatPanel` 的消息留在内存里，刷新页面就没有了。
- 不把私聊改写成群聊。服务器不认识 `type: "chat"` 时，客户端停在「不会改为群发」。

## 组件

`frontend/src/components/ChatPanel.vue`

| Prop | 类型 | 含义 |
| --- | --- | --- |
| `members` | `{ participantId: number, name: string, present?: boolean }[]` | 可选的私聊对象。`present: false` 表示这名参与者没有当前连接。 |
| `selfParticipantId` | `number` | 本端已准入的参与者 id。发送者身份不由输入框填写。 |
| `supported` | `boolean` | 当前 SFU 的 `joined.chat === 1`。缺省或 false 时私聊入口仍可打开，但发送会被拒绝。 |

| 事件 | 载荷 | 何时 |
| --- | --- | --- |
| `send` | `{ v: 1, scope: "room" \| "direct", clientMessageId, text, recipientParticipantId?, legacy? }` | 用户发送或重试，且本地检查通过。载荷里没有发送者字段。 |
| `ack` | `{ scope: "direct", clientMessageId, senderParticipantId }` | 一条私聊已经放进本地缓冲。重复到达的同一条也会再要一次回执。 |

父组件通过 ref 调用：

| 方法 | 作用 |
| --- | --- |
| `receive(data)` | 处理服务器的 `chat-message`。 |
| `result(data)` | 处理 `chat-result`。 |
| `receipt(data)` | 处理 `chat-receipt`。只有 `status: "received"` 把对应消息标成对方已收到。 |
| `legacy({ text, message, fromPeerId })` | 处理旧的公开 `broadcast` 聊天。范围固定是群聊。 |

入口是组件自己的「聊天」按钮。未读是一个数字，不包含正文。群聊和私聊各自计数；正在看的那一条线程不加未读。

正文用文本插值渲染，不用 `v-html`。Vue 的双花括号按纯文本解释，不按 HTML 解释（[模板语法](https://vuejs.org/guide/essentials/template-syntax.html#text-interpolation)）。`displayText` 再去掉双向控制符和除换行、制表符以外的控制字符。

状态文案：

| `status` | 界面 |
| --- | --- |
| `pending` | 正在发送 |
| `accepted` | 服务器已接收，尚未确认对方看到 |
| `received` | 对方已收到 |
| `queue_full` | 发送队列已满，未能送出 |
| `recipient_left` | 对方已离开，草稿已保留 |
| `unsupported` | 当前服务器不支持私聊，不会改为群发 |
| `rate_limited` | 发送太快，请稍后再试 |
| `rejected` | 这条消息没有通过校验 |
| `superseded` | 这条连接已更换，请重试 |
| `legacy` | 已按旧协议群发，服务器不确认送达 |

`queue_full`、`rejected`、`rate_limited`、`recipient_left`、`superseded` 可以重试。`unsupported` 不能改成群发后再试。

## 状态模块

`frontend/src/utils/chat-state.js` 是纯函数。缓冲最多 200 条，超出后丢掉最旧的。每个参与者 10 秒内最多准备 20 次发送。去重键是 `senderParticipantId + clientMessageId`。

`wireChat` 生成 `{ type: "chat", data }`，字段只有 `v`、`scope`、`clientMessageId`、`text`，私聊再加 `recipientParticipantId`。`interpretChatError("unknown message type: chat", "direct")` 返回 `{ status: "unsupported", fallback: "none" }`。

`SFUClient.sendChat` 在 `chatVersion !== 1` 时：私聊直接返回 `unsupported` 并且不写套接字；群聊仍走原来的 `broadcast("chat")`，这是同一范围的旧路径，不是私聊降级。`joined.data.chat === 1` 时 `chatVersion` 为 1。`sendChatAck` 只对私聊发送 `chat-ack`。

`signalOnly: true` 只给不需要媒体的聊天验证用。会议页不传它，原有 offer 处理不变。

## WebSocket

新的客户端帧：

```json
{ "type": "chat", "data": {
  "v": 1,
  "scope": "room",
  "clientMessageId": "8-80-of-A-Za-z0-9_-",
  "text": "最多 2000 个码位"
}}
```

私聊把 `scope` 写成 `"direct"`，并带上大于 0 的 `recipientParticipantId`。群聊禁止带这个字段。两种范围都禁止自报发送者。`v` 必须是数字 1。空文本、超长、控制字符和双向控制符会被拒绝。

服务器发给其他连接的正文：

```json
{ "type": "chat-message", "data": {
  "v": 1,
  "scope": "direct",
  "clientMessageId": "same-id",
  "text": "原文",
  "senderParticipantId": 11,
  "senderName": "甲",
  "recipientParticipantId": 12
}}
```

`senderParticipantId` 和 `senderName` 来自已准入的 `Peer`，不来自客户端字段。群聊省略 `recipientParticipantId`。发送者自己不收回这段正文。

给发送者的结果是 `type: "chat-result"`。`accepted` 表示目标连接的 `TrySendRaw` 成功，字节进了 256 长的信令队列。它不是「对方已经看到」。

收件人把消息放进缓冲后发送：

```json
{ "type": "chat-ack", "data": {
  "v": 1,
  "clientMessageId": "same-id",
  "senderParticipantId": 11
}}
```

只有这条私聊记录上的收件人可以确认。服务器再把 `type: "chat-receipt"`、`status: "received"` 放进发送者当前连接的队列。旧连接收不到这次回执。群聊没有「对方已收到」。

`joined` 增加 `"chat": 1`。`participants`、`peer-joined` 和 `peer-left` 在原有 `id`、`name` 上增加 `participantId`。旧客户端忽略不认识的字段。`onPeerLeft` 仍只把 peer id 交给现有会议页。

## 失败

| 结果 | 含义 | 是否写入去重 | 重试 |
| --- | --- | --- | --- |
| `accepted` | 每个目标的当前队列都收下了字节 | 是 | 同一 id 不再投递一次 |
| `received` | 收件人当前连接确认后，回执进入发送者当前队列 | 已在 accepted 时写入 | 不再出现第二份正文 |
| `queue_full` | `TrySendRaw` 返回 `ErrQueueFull`，这次没有记成成功 | 否 | 可以再送同一个 id |
| `recipient_left` | 本房间没有该参与者的当前连接 | 否 | 人回来后可以再送 |
| `rate_limited` | 该参与者 10 秒内已有 20 次尝试 | 否 | 窗口过去后再试 |
| `superseded` | 调用方不是 `byPID` 里的当前连接 | 否 | 用新连接再试 |
| `rejected` | 字段不合法，或私聊对象是自己 | 否 | 修正后再试 |

`Peer.SendRaw` 在队列满时仍丢弃并返回 nil，供原来的信令使用。聊天只用 `TrySendRaw`，所以队列满是一次明确失败，不会显示成已送达。每个发送者最多记住 128 个已接受的 `clientMessageId`。

公开的旧帧仍由 `canonicalMemberBroadcast` 检查。`chatBody` 只允许 `type`、`message`、`text`。带 `scope` 或 `recipientParticipantId` 的公开帧会被拒绝，因此私聊不能藏在广播里。`handleBroadcast` 仍把合法的旧聊天发给房间里的其他连接。

定向发送比照 LiveKit 的 `destinationIdentities`：空列表发给所有人，非空只发给点名的身份（[Text streams](https://docs.livekit.io/transport/data/text-streams/)）。Jitsi 的私聊走单独的 `sendPrivateTextMessage`，不复用群聊发送（[jitsi-meet chat middleware](https://github.com/jitsi/jitsi-meet/blob/master/react/features/chat/middleware.ts)）。腾讯会议也是在同一个会中界面里切换全体和私聊。

## A 的接线

会议页继续提供成员的 `participantId`。SFU 的 `peer-joined` / `peer-left` 用来更新 `present`，因为能不能送到取决于当前连接，不取决于一张离线表。

```vue
<ChatPanel
  ref="chatPanel"
  :members="chatMembers"
  :self-participant-id="participantId"
  :supported="sfuClient?.chatVersion === 1"
  @send="onChatSend"
  @ack="onChatAck"
/>
```

```js
function onChatSend(payload) {
  const result = sfuClient.sendChat(payload)
  if (result.status !== 'sent') chatPanel.result(result)
}
function onChatAck(payload) {
  sfuClient.sendChatAck(payload)
}
```

构造 `SFUClient` 时把 `onChatMessage` 接到 `chatPanel.receive`，`onChatResult` 接到 `result`，`onChatReceipt` 接到 `receipt`。旧的 `onMessage` 里，`data.type === 'chat'` 改接 `chatPanel.legacy`，避免同一条公开消息再弹出 toast。这些调用都在 A 的文件里完成。
