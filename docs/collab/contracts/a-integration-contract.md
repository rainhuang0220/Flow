# A 集成契约：会中槽位、共享入口、网络采样

分支 `feat/meeting-ux`。集成起点 `a09f330bb7820b22b5028ff8a8b382b3e0acb68f`。本文件是 B（聊天）和 D（好友邀请）的接线合同。组件还没进仓库时，槽位保持空，不占布局。

## 注册点

`frontend/src/meeting/extensions.js`

| 字段 | 空值 | 就绪后 |
| --- | --- | --- |
| `chat` | `null` | B 的组件。赋值后底栏出现「聊天」，会议页挂上聊天槽。 |
| `friendsInvite` | `null` | D 的组件。赋值后出现在现有邀请弹层里，不替换会议号和链接。 |

`MeetingPage.vue` 用 `reactive()` 包住这个对象。只改这两个字段，不要在 B/D 的组件里再写一套会议页状态。

## 聊天槽 `data-slot="chat"`

未注册时节点带 `hidden`，`data-testid="slot-chat"`。

| 方向 | 名字 | 含义 |
| --- | --- | --- |
| prop | `roomId` | 当前会议号 |
| prop | `selfParticipantId` | 本端业务参会者 id |
| prop | `peers` | 页面上的参会者列表 |
| prop | `connectionGeneration` | 当前 SFU `peer_id`。重连后会变，B 用它丢掉旧连接上的发送。 |
| prop | `canSend` | 已入会且连接状态为 `connected` |
| event | `send` | 用户发送一条群聊或私聊。载荷由 B 定义，至少含 `scope`、`recipientParticipantId`、`clientMessageId`、`text`。 |
| event | `retry` | 重试一条失败消息，带原来的 `clientMessageId`。 |
| event | `select-peer` | 切换私聊对象。`null` 表示回到群聊。 |
| event | `close` | 关掉聊天面板。 |

A 侧这四个事件目前是空函数：`onChatSend`、`onChatRetry`、`onChatSelectPeer`、`onChatClose`。B 的组件自己完成发送和渲染。需要会议页做的事再改这些函数，不要把聊天状态写进 `MeetingPage.vue` 的其它数据。

底栏按钮只在 `chat` 非空时渲染，`data-testid="chat-btn"`，点击 `onChatOpen`。

## 好友邀请槽 `data-slot="friends-invite"`

在现有「邀请伙伴加入」弹层内，会议号和链接之下。未注册时 `hidden`，`data-testid="slot-friends-invite"`。点顶栏「邀请」才打开弹层，这一条不变。

| 方向 | 名字 | 含义 |
| --- | --- | --- |
| prop | `roomId` | 当前会议号 |
| prop | `selfUserId` | 登录用户 id |
| prop | `inviteLink` | 页面已经生成的邀请链接 |
| event | `invited` | 发出一条站内邀请之后。A 不据此改会议成员。 |
| event | `close` | 关掉邀请弹层，走现有 `closeInvite`。 |

接受邀请后的进会仍走现有密码、容量和 admission，不在这个槽里另开一条入会路径。

## 共享按钮

底栏 `data-testid="share-btn"` 始终调用现有 `onShareButton`。文案由 `shareDockLabel`（`frontend/src/utils/share-control.js`）决定：

- 正在共享：可见文字是「停止共享」，窄屏也是这四个字。
- 未共享：桌面「共享屏幕」，宽度小于 768 时「共享」。
- 主持会议里还没有共享权的普通成员：「申请共享」或「取消申请」。
- 能力不够时按钮仍在，可见文字保持「共享屏幕」或「共享」，说明放在 `title` 和 `aria-label`。

启停、权限、采集清理不在这个契约里重写。画质三档在宽度小于 768 时先收起，给停止共享留位置。

## 网络采样

纯函数 `foldNetworkSample` / `emptyNetworkBook`，文件 `frontend/src/utils/network-sample.js`。`ConnectionDiagnostics.vue` 在 `live` 或 `active` 时每秒采样，并向会议页发出 `reading`：

| 字段 | 含义 |
| --- | --- |
| `label` | 顶栏芯片文字：正在加入、已连接、测量中、网络不稳、正在重连、已转入后台、播放受限、连接失败 |
| `phase` | `joining`、`connected`、`measuring`、`unstable`、`reconnecting`、`background`、`playback-blocked`、`failed` |
| `explain` | 给 `title` 和诊断说明的一句话 |
| `grade` | `good`、`fair`、`poor`、`unknown` |
| `pill` | 诊断药丸：良好、一般、较差、测量中、播放受限等 |

采样规则：

- 候选对用 `RTCTransportStats.selectedCandidatePairId`。这个 id 对不上报告里的 pair 时，不改拿另一条 succeeded pair。报告里根本没有 transport 选择时，才退回已废弃的 `pair.selected`，再退回 nominated。往返时延是这条候选对的 `currentRoundTripTime`，单位从秒换成毫秒，语义是本机到 SFU，不是两端之间。依据是 [W3C WebRTC Stats：selectedCandidatePairId](https://www.w3.org/TR/webrtc-stats/#dom-rtctransportstats-selectedcandidatepairid)。
- `packetsReceived`、`packetsLost`、`bytesReceived` 按 stats id 做差。第一次、换了 id、计数变小、间隔超过 5 秒，都只建立基线，不算丢包。活跃音频流再汇总，并标出丢包最高的那一条。
- 连续两拍坏样本才把芯片升到「网络不稳」。从「网络不稳」恢复要连续两拍正常样本。缺时延不当成 0。
- `document.hidden` 时芯片是「已转入后台」，这一拍不计入丢包或时延。
- `playbackBlocked` 为真且网络没有升到不稳时，芯片是「播放受限」，说明里写明这不是丢包。播放被拦截的横幅仍由现有 `useMediaPlayback` 负责。

## 不在本契约里

C 的音频对照、E 的逐字稿、F 的压测都不写进会议页。B/D 的服务端消息和数据库也不在这个分支。
