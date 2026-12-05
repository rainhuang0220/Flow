# RC2 正确性修复（2026-12-05）

基线是 `a6e8389f16e9fb5c389403211a69118f2cae0db5`。分支 `feat/capstone-control-plane`。本轮不 push、不合并 `main`、不发 Release。不改 `frontend/`，不改 `sfu/cmd/loadtest/`，不碰 `txhy_meeting`，不重启 flow-deploy、flow-accept 或其他 Session 的进程。

审查报告在 `~/Desktop/Flow-worktrees/sonus-review-handoff/rc1-final-review.md`。下面的定级以源码为准，不照抄报告。

## 定级

| 项 | 报告 | 本轮 | 理由 |
| --- | --- | --- | --- |
| F1 | P1 | 修 | 成员广播可被浏览器当成「主持人已结束会议」。源码与报告一致。 |
| F2 | 降为 P2 | 仍修，不接受降级 | 降级依赖「SFU 空闲关闭会自愈」。空闲关闭只在房间里没有人时发生（`participantCount == 0`）。已经 ENDED、但 SFU 里还有人的房间不会走这条路径，对账也只扫 ACTIVE。崩溃窗口留下的连接不会自己消失。 |
| F3 | P2 | 修 | 代际下界写在活连接索引上，断开就把下界删掉。 |
| F4 / F5 | P2 | 修 | 开放注册没有前置限额；登录桶用原始用户名，和数据库的等价比较不是同一套规则。 |
| F9 | 降为 P3 | 修 | 同代 `connected` 可以盖掉已经写下的 `DISCONNECTED`。对账不会把一个仍标 CONNECTED 的人当成已断开。跨代重连必须保留。 |
| F6 / F7 / F8 / F10 | — | 不在本轮 | F6 在客户端。F7 明确交给其他模型，且禁止改 `sfu/cmd/loadtest/`。F8 是验收文档。 |

## 决定

### F1

成员 `broadcast` 只转发按白名单重新编码的对象。重复键、仅大小写不同的键、未知字段、非法类型都不转发。控制面关闭房间时，SFU 自己发 `data.source = "sfu"` 且信封没有 `from`。契约在 `docs/collab/changes.md`。

### F2

结束房间、最后一人离开、普通成员离开、对账结束，都在**同一业务事务**里插入 `media_revoke`，提交后再立刻执行。执行失败留给原有快速重试和慢补偿。回滚则连同 outbox 一起撤销。关闭和踢人在 SFU 上重复调用仍然成功（已关闭的房间返回 200，重复 drop 返回 200），所以「执行了但没写上 done」可以再执行。成功路径不改成等调度器。

### F3

`seen[room][pid]` 是见过的最高代际，和 `byPID` 分开。admit 拒绝 `gen <= seen`。断开不降低 `seen`。控制面的 drop 把下界抬到被撤销的代际，并且只拆掉不比它更新的活连接。房间关闭后保留墓碑 15 分钟（票据 TTL 是 90 秒），扫掉 `ended` 和该房间的 `seen`。进行中的房间为每个曾经入会的参会者留一个 int64，直到房间结束；这是下界，不能在离开时删。

### F4 / F5

注册：先判断关闭（永远 403，不占额度），再做不访问数据库的格式检查，然后才是来源额度与单机总额，这两步都在查重和 BCrypt 之前。登录：来源粗限流在查库和 BCrypt 之前；查到用户后按 `user.id` 计账号额度，再 BCrypt。不用原始用户名当桶，避免和 `utf8mb4_*_ci` 的等价规则不一致。来源地址只在直连对端属于 `FLOW_TRUSTED_PROXIES` 时才解析 `X-Forwarded-For`，并从右向左跳过可信跳。来源桶有上限，满了就拒绝新键，避免用海量地址撑内存。账号桶只在用户真实存在时增加。默认：注册每来源每分钟 8、全集群每分钟 30；登录每来源每分钟 60、每账号每分钟 8。测试配置把这些抬高，避免原有套件互相占额度。

### F9

`markConnected` 只从 `AUTHORIZED` 进入 `CONNECTED`。`markDisconnected` 可以从 `AUTHORIZED` 或 `CONNECTED` 进入 `DISCONNECTED`，同一 `conn_gen` 的迟到 `connected` 不能把它翻回去。新票据会把状态设回 `AUTHORIZED` 并加代际，下一代仍可连接。更老的代际对不上 `conn_gen`，不会拆掉新连接。

## 红灯（修复前，断言失败，不是编译失败）

F1，`go test ./test -run TestAmbiguousMemberBroadcastIsNotRelayed`：

```text
relayed an uncanonical broadcast:
{"type":"broadcast","from":"peer-69e9b3cf","data":{"type":"meeting-ended","Type":"chat"}}
{"type":"broadcast","from":"peer-69e9b3cf","data":{"TYPE":"mute"}}
{"type":"broadcast","from":"peer-69e9b3cf","data":{"type":"mute","source":"sfu"}}
```

`TestControlPlaneMeetingEndedHasNoPeerFrom` 收到的是 `{"type":"broadcast","data":{"type":"meeting-ended"}}`，没有 `source`。

F3，`TestStaleGenerationCannotJoinAfterNewerLeaves`：新代断开后旧代收到了 `joined`。日志是 `participant new ... left` 之后 `participant old ... joined`。

F9，`ControlPlaneTest`：

```text
sameGenerationDisconnectIsTerminal: expected <DISCONNECTED> but was <CONNECTED>
disconnectBeforeConnectIsTerminalForThatGeneration: expected <DISCONNECTED> but was <CONNECTED>
```

F2，`revokeRowIsDurableBeforeTheSfuCallReturns`：SFU 调用还堵在 `closeRoom` 里时，`media_revoke` 行数是 0。`expected: <true> but was: <false>`。

F4 / F5：

```text
LoginAccountLimitTest.caseVariantsShareOneAccountBucket: Status expected:<429> but was:<401>
LoginSourceLimitTest.directClientIgnoresForwardedFor: Status expected:<429> but was:<401>
LoginSourceLimitTest.trustedProxyUsesTheRightmostUntrustedHop: Status expected:<429> but was:<401>
RegisterSourceLimitTest.oneSourceCannotRegisterWithoutABound: Status expected:<429> but was:<200>
RegisterGlobalLimitTest.rotatingSourcesStillHitTheNodeBudget: Status expected:<429> but was:<200>
```

`Ada` / `ada` 在这台库上算同一个用户名，大小写断言没有因为排序规则而跳过。

## 绿灯

Java，JDK 17，库 `flow_capstone_test`，未设置 `JWT_SECRET`、`FLOW_ADMISSION_SECRET`、`FLOW_INTERNAL_TOKEN`：

```text
mvn test
Tests run: 83, Failures: 0, Errors: 0, Skipped: 0
BUILD SUCCESS
```

其中 `ControlPlaneTest` 39。没有放宽原有断言或超时。

Go：

```text
cd sfu && GOTOOLCHAIN=local go test -race -count=1 -timeout 420s ./...
```

`internal/sfu`、`test`、`cmd/loadtest` 以及其余有测试的包都是 `ok`。本轮没有改 `sfu/cmd/loadtest/`。

## 未验证

- 没有改 `frontend/`。现有页面仍只看 `data.type === 'meeting-ended'`。伪造广播已经不会被转发；Qwen 仍需按 `docs/collab/changes.md` 加上 `from` 为空且 `source === "sfu"` 的检查。
- 没有做真实进程杀死。提交后退出用 `skipMediaDispatch` 加上一个新的 `MediaRevoker` 重放；确认丢失用 `dropAck`；重复执行用两个 worker 堵在同一次 `closeRoom`。SFU 对已关闭房间和重复 drop 返回 200，这一点沿用现有处理函数，没有再跑一遍真 SFU 的 HTTP。
- 代际墓碑的 15 分钟清扫用测试里的时间参数调用 `sweepLocked`，没有等真实 15 分钟。
- 可信代理只做了地址函数和 MockMvc。没有对着正在跑的 Caddy 验证 `X-Forwarded-For`。
- 没有跑双浏览器、没有动 flow-deploy / flow-accept、没有 push、没有合并 `main`。

