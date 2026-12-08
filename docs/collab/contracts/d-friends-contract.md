# D · 好友与站内会议邀请

基线 `a09f330bb7820b22b5028ff8a8b382b3e0acb68f`。分支 `feat/friends-invitations`。本文件是给 A 接线、以及集成时回滚用的契约。会议页和首页仍由 A 改。

控制面继续决定谁是用户、房间是否还开着、谁是主持人。邀请不是入会凭证。接受邀请只把这条邀请标成已接受，然后走现有的 `POST /api/meeting/join`：密码、人数和 admission 都不变。见 `docs/adr/0001-control-plane-owns-membership.md` 和 `MeetingService.join`。

产品参照是飞书的会内邀请：从联系人发邀请，接收人仍经过原来的入会校验。复制链接保持原样，`inviteUrl` 仍是 `/meeting/{roomId}`。

## 不在本专题里的事

- 不改 `HomePage.vue`、`MeetingPage.vue`。会中「邀请」按钮仍是 `data-testid="invite-btn"`。A 把 `InviteComposer` 放进现有邀请弹层，复制会议号和链接留在原处。
- 不改 admission 票据、`GET /api/config/public`、`GET /api/meeting/ice`。
- 不把 `flow_dev_d` 写进 `SchemaPatch` 的默认库名单。默认仍是 `flow_capstone,flow_capstone_test`。
- 不改 Vite 和 Spring 的默认端口。本专题进程用 5177 和 8084。
- 首版没有头像、动态、好友推荐，也没有站外推送。收件箱由页面每 15 秒拉一次。

## 表

三张表由 `SchemaPatch`、`backend/src/test/resources/schema.sql` 和 `sql/flow_capstone.sql` 用同一段 `CREATE TABLE IF NOT EXISTS` 增加。旧程序不读这些表。

`friendship` 用 `uk_friend_pair (user_low, user_high)`。两个用户无论谁先申请，都只有一行。`user_low` 是较小的用户 id。

`meeting_invitation.active_slot` 只在 `PENDING` 时有值，形如 `p:{inviter}:{invitee}:{roomDbId}`。离开 `PENDING` 时把它改回 `NULL`。MySQL 的 UNIQUE 索引允许多个 NULL，因此历史邀请可以留下，同时同一对人在同一房间只能有一条待处理邀请。见 [MySQL 5.7 CREATE INDEX](https://dev.mysql.com/doc/refman/5.7/en/create-index.html)。

`directory_replay` 的主键是 `(actor_id, action, client_request_id)`。会后「用这场好友开新会」用它避免重试再开一间房。

状态转移都用带条件的 `UPDATE`。冲突时再读当前行：已经到达目标状态就当作同一次操作返回，否则 `409 请重试`。事务隔离是 `READ COMMITTED`，和 `MeetingService` 里对房间锁的用法一致。交叉申请如果撞上死锁或锁等待，整次请求重试一次。

### 好友

| 当前 | 操作 | 结果 |
| --- | --- | --- |
| 无行 | 申请 | `PENDING`，申请者是当前用户 |
| `PENDING` 且我是申请者 | 再申请 | 同一行，仍是 `PENDING` |
| `PENDING` 且对方是申请者 | 我再申请，或我接受 | `ACCEPTED` |
| `ACCEPTED` | 再申请或再接受 | `ACCEPTED` |
| `REJECTED` 或 `REMOVED` | 任一方向再申请 | `PENDING`，申请者改成这次的发起人 |
| `PENDING` 且我是对方 | 拒绝 | `REJECTED`。再拒绝仍是 `REJECTED` |
| `PENDING` 且我是申请者 | 取消 | `REMOVED`。再取消仍是 `REMOVED` |
| `ACCEPTED` | 解除 | `REMOVED`，并把双方之间仍有效的邀请改成 `EXPIRED` |

不能向自己申请。用户名先去掉首尾空白，再用 `UserMapper.findByUsername` 做等值查询，不用模糊匹配。显示名不能当用户名。这个库上的用户名排序规则若是 `_ci`，`Bob` 和 `bob` 是同一个人，返回的是库存的用户名。这和登录是同一条规则。

### 邀请

发送人必须已经和对方是 `ACCEPTED`，房间 `status = 1`，并且发送人是主持人，或仍有一条未离开的参会记录。建房本身不算入会，所以主持人可以在进房前邀请。

`clientRequestId` 是 1–64 位的 `[A-Za-z0-9._-]`。同一个发送人、接收人、房间和这个 id 再提交，返回原来的邀请。该房间上如果已经有一条 `PENDING`，换一个 id 也返回这一条，不会再插一行。

| 操作 | 谁 | 结果 |
| --- | --- | --- |
| 接受 | 接收人 | 仍可进入时变成 `ACCEPTED`，`joinPath` 为 `/meeting/{roomId}`。不创建参会记录，不发 admission |
| 再接受 | 接收人 | 房间仍有效时返回同一条 `ACCEPTED` |
| 拒绝 | 接收人 | `REJECTED`。再拒绝仍是 `REJECTED` |
| 取消 | 发送人 | `CANCELLED`。再取消仍是 `CANCELLED` |
| 会议结束、解除好友、发送人不再是主持人或在场参会者 | 接受或读取 | 条件更新为 `EXPIRED`，`enterable` 为 false，`joinPath` 为 null |

会议结束后，原来的 `POST /api/meeting/join` 仍返回 `会议已结束`。密码房在接受之后、加入之前返回 `这是私密会议，请输入密码` 或 `会议密码错误`。人数满时加入返回 `会议室人数已满`。这些都不是邀请接口放行的。

会后开新会要求：来源房间已经结束，调用人能读这场会（主持人，或曾经入会，沿用 `MeetingService.assertCanRead`），被点名的人既参加过这场、又仍是好友。成功后是一间新房间和一组新邀请。同一个 `clientRequestId` 再提交返回同一间房，`replayed` 为 true。

## HTTP

除注册和登录外，下面的接口都要 `Authorization: Bearer`。成功时 HTTP 200，体是 `{"code":200,"message":"success","data":...}`。失败时 HTTP 状态与 `code` 相同，`data` 为 null。分页的 `limit` 缺省 20，大于 50 时按 50 返回。游标原样回传，不要自己拼。

### 好友

`POST /api/friends/requests`

```json
{ "username": "bob" }
```

```json
{
  "friendshipId": 11,
  "status": "PENDING",
  "username": "bob",
  "displayName": "Bob",
  "direction": "outbound"
}
```

`direction` 还有 `inbound` 和 `friend`。

`POST /api/friends/requests/{friendshipId}/accept`

`POST /api/friends/requests/{friendshipId}/reject`

`POST /api/friends/requests/{friendshipId}/cancel`

`POST /api/friends/{friendshipId}/remove`

`GET /api/friends?limit=20&cursor=`

`GET /api/friends/requests?box=inbound&limit=20&cursor=`

`box` 只能是 `inbound` 或 `outbound`。游标形如 `fr|11`、`rq|12`，由服务端发出。

### 邀请

`POST /api/invitations`

```json
{ "roomId": "123456789", "username": "bob", "clientRequestId": "req-1" }
```

```json
{
  "id": 41,
  "status": "PENDING",
  "enterable": true,
  "roomId": "123456789",
  "roomName": "会前",
  "hasPassword": true,
  "joinPath": "/meeting/123456789",
  "inviterUsername": "ada",
  "inviteeUsername": "bob",
  "clientRequestId": "req-1",
  "createdAt": "2026-12-09T10:00:00"
}
```

响应里没有密码。不可进入时 `enterable` 为 false，`joinPath` 为 null。

`POST /api/invitations/{id}/accept`

`POST /api/invitations/{id}/reject`

`POST /api/invitations/{id}/cancel`

`GET /api/invitations/{id}`

`GET /api/invitations?box=inbound&limit=20&cursor=`

第三方访问某条邀请得到 `404 邀请不存在`。

### 收件箱

`GET /api/inbox?limit=20&cursor=`

只返回和当前用户有关的待处理好友申请，以及仍然可进入的待处理邀请。

```json
{
  "items": [
    {
      "kind": "friend_request",
      "id": 12,
      "status": "PENDING",
      "username": "dee",
      "displayName": "Dee",
      "roomId": null,
      "roomName": null,
      "hasPassword": null,
      "joinPath": null,
      "enterable": false,
      "createdAt": "2026-12-09T10:01:00"
    },
    {
      "kind": "meeting_invite",
      "id": 41,
      "status": "PENDING",
      "username": "ada",
      "displayName": "Ada",
      "roomId": "123456789",
      "roomName": "会前",
      "hasPassword": true,
      "joinPath": "/meeting/123456789",
      "enterable": true,
      "createdAt": "2026-12-09T10:02:00"
    }
  ],
  "nextCursor": "in|2026-12-09T10:01:00|friend_request|12",
  "limit": 20
}
```

### 会后

`GET /api/friends/history/{roomId}/contacts`

```json
[{ "friendshipId": 11, "username": "bob", "displayName": "Bob" }]
```

最多 50 人。没有参加过、也不是主持人的用户得到 `403 没有权限`。

`POST /api/friends/history/meetings`

```json
{
  "sourceRoomId": "111222333",
  "roomName": "续会",
  "password": "只在创建时使用",
  "maxParticipants": 4,
  "usernames": ["bob"],
  "clientRequestId": "hist-1"
}
```

```json
{
  "roomId": "987654321",
  "roomName": "续会",
  "hasPassword": true,
  "joinPath": "/meeting/987654321",
  "replayed": false,
  "invitations": []
}
```

`password` 不会出现在响应里。新房间仍是自由讨论，人数上限沿用 `RoomCapacity`。来源房间还开着时返回 `409 会议尚未结束`。

### 常见错误

| 状态 | message |
| --- | --- |
| 400 | 参数不合法 / 不能添加自己 / 不能邀请自己 |
| 401 | 请先登录 |
| 403 | 没有权限 / 需要先成为好友 / 不能接受自己的申请 / 不能拒绝自己的申请 / 会议已结束 / 邀请已失效 / 对方不是这场会议的联系人 |
| 404 | 用户不存在 / 好友关系不存在 / 邀请不存在 / 会议室不存在 |
| 409 | 请重试 / 申请已拒绝 / 申请已取消 / 申请已接受 / 已经是好友 / 还不是好友 / 邀请已拒绝 / 邀请已取消 / 邀请已接受 / 会议尚未结束 |

加入会议时的 `这是私密会议，请输入密码`、`会议密码错误`、`会议室人数已满`、`会议已结束` 仍由原来的 join 返回。

## 给 A 的组件

独立页面是 `/friends`，未登录会去 `/login?redirect=/friends`。A 不需要改这个路由才能接会议页。组件在 `frontend/src/components/friends/`。假数据在 `fixtures.js`。

`FriendDirectory`

- props：`friends`、`inbound`、`outbound`（数组，缺省 `[]`），`busy`（布尔）
- 事件：`request` `{ username }`，`accept` `{ id }`，`reject` `{ id }`，`cancel` `{ id }`，`remove` `{ id }`

`InviteComposer`

- props：`roomId`（字符串），`friends`，`disabled`，`sending`
- 事件：`send` `{ username, clientRequestId, roomId }`
- 建议放在 `MeetingPage.vue` 邀请弹层里、复制链接那一行下面。`roomId` 用当前房间。`friends` 用 `GET /api/friends`。收到 `send` 后 `POST /api/invitations`。弹层里的复制会议号和复制链接不要删。

`InboxList`

- props：`items`，`nextCursor`，`loading`
- 事件：`accept` `{ id, kind }`，`reject` `{ id, kind }`，`open` `{ id, joinPath }`，`load-more` `{ cursor }`
- `kind` 是 `friend_request` 或 `meeting_invite`。`open` 只在 `joinPath` 以 `/meeting/` 开头时跳转。

`HistoryContacts`

- props：`meetings`（`{ roomId, roomName, status }`），`contacts`，`sourceRoomId`，`creating`
- 事件：`select-meeting` `{ roomId }`，`create` `{ sourceRoomId, roomName, usernames, clientRequestId }`

`frontend/src/utils/friends-api.js` 里的 `friendRequestBody`、`invitationBody`、`historyMeetingBody`、`joinPathOf` 负责组包。`INBOX_POLL_MS` 是 15000。页面在隐藏时不轮询。

## 迁移与回滚

升级：启动本专题的 Spring，且 `FLOW_SCHEMA_CATALOGS` 包含当前库。`SchemaPatch` 只会改当前连接上的库。旧库没有这三张表时，启动会补上。再启动一次不会改已有表。

回滚代码：把进程指回 `a09f330`。旧程序不读这三张表，已有会议、密码和 admission 不受影响。表可以留着。

若要在隔离库删表，先确认连接：

```sql
SELECT DATABASE();
```

只有结果是本次实验库 `flow_dev_d` 时才可以：

```sql
DROP TABLE IF EXISTS meeting_invitation;
DROP TABLE IF EXISTS friendship;
DROP TABLE IF EXISTS directory_replay;
```

不要对 `flow_capstone`、`flow_capstone_test`、`flow_public`、`txhy_meeting` 执行。本专题没有执行这些 `DROP` 以外的删除，测试里的 `DROP` 只发生在 `flow_dev_d`，并且删完会立刻用 `SchemaPatch` 建回。

`sql/init.sql` 仍指向历史库，本专题没有改它，也没有执行它。

## 本机隔离进程

```bash
scripts/dev-friends.sh spring
scripts/dev-friends.sh web
```

Spring `127.0.0.1:8084`，Vite `127.0.0.1:5177`，库 `flow_dev_d`。端口已被占用时脚本退出，不会杀掉别人的进程。测试命令：

```bash
mvn -Dtest=SchemaPatchTest,DirectoryFlowTest test
node --test src/utils/friends-api.test.js
```

`DirectoryFlowTest` 在删除行之前检查 `SELECT DATABASE()` 必须是 `flow_dev_d`。

## 公网发布

这次没有发布，也没有备份或改动公网库。下面是以后单独批准时要用的核对，不能用以前的发布许可代替。

影响：新增三张表和 `/api/friends`、`/api/invitations`、`/api/inbox`，以及 `/friends` 页面。join、票据和 SFU 协议不变。一台新 Spring 配旧页面时，新接口只是没人调用。一台旧 Spring 配新页面时，`/friends` 会收到 404。

备份：在目标库上、由有权限的人做 `mysqldump`，只导出那个库。先记下当时的发布 SHA 和进行中的房间号。

回滚：把 Spring 指回批准前的 SHA。新表可留。确认 `SELECT DATABASE()` 之后，才考虑按上面的三句 `DROP` 清理，并且不碰 `flow_public` 和 `txhy_meeting`。

空房核对：发布前后各查一次 `meeting_room` 里 `status = 1` 的房间号。本专题不主动结束任何房间。

## 听感、设备和规模

本专题不改采集、播放或 SFU。不把合成浏览器或接口通过说成听感通过，也没有做 200/300 人测试。产品人数上限不变。

若要在两台已同意的设备上听一次「接受邀请后的普通入会」，两边打开同一 SHA 的 `/friends`，成为好友，主持建房并邀请，对方接受后进入 `/meeting/{roomId}`，有密码就走现有密码门。记录两边的构建、谁发言、谁听到。这不是本专题的通过条件。不要改系统默认输入输出，不要卸载 BlackHole。
