# RC3 本地检查点

## 2026-12-07 状态

RC3.0 已经在公网。`https://flow.plainlist.space` 跑的是 `90f224a`，2026-12-07 01:34–01:37 CST 从 `bb529b84` 换上去的。过程、通话和没有做的事写在 `docs/deployment.md` 的 RC3.0。`main` 仍是 `860bf22`。没有打 Release。

RC3.1 的媒体工作在 `feat/rc3-media-engine`（`0d2f676`），没有并进 `feat/capstone-control-plane`，也没有部署。单层屏幕共享仍是发布路径。不要为了收尾去合那条分支。

这一节以前的文字是升级之前的检查点。下面「公网现在不要动」说的是当时的 `bb529b84`。

记录本文件的提交是 `feat/capstone-control-plane` 上的检查点。它还没有推到 `main`，也没有打 Release。

合并提交是 `6d3ba6d`。它的两个父提交是 `da95ade` 和 `ae6cb06`。`ae6cb06` 是 Qwen 在 `feat/cross-platform` 上的客户端检查点，历史按原样留着，没有压成一个提交。之后 `5e4336a` 补上了竞态测试里迟到应答的收尾，`72a5c3a` 让控制面探针先用环境变量里的 SFU 令牌。

## 这一版是什么

一个房间，一个 SFU，一份 MediaPolicy。`open` 仍是缺省。`hosted` 是主持人在原房间里打开的。三个人数不要合成一个：配置上限 2–50（主持式可以用满，`max_peers: 500` 仍只是配置），主持式产品支持上限就是 50（本机 200/300 不抬高它），自由讨论的产品支持上限等于全员发布已经测过的 20。

| 动作 | 上限 | 超过时 |
| --- | --- | --- |
| 创建 open | 2–20。省略人数时记 20 | 21–50 是 400 `自由讨论已验证的人数上限是 20`；超出 2–50 仍是 400 `参数不合法` |
| 创建 hosted | 2–50。省略人数时记 50 | 400 `参数不合法` |
| 入会 | 房间自己的 `maxParticipants`；open 另外停在 20 | 房间满是 400 `会议室人数已满`。open 到 20 人是 400 `自由讨论已验证的人数上限是 20` |
| 切回 open | 当前在场不超过 20。库存上限不变，之后的入会仍停在 20 | 409，房间保持 hosted，代数不动 |

主持式在本机量到的 200 和 300 不把自由讨论的 20 抬高。切回 hosted 之后，入会重新按房间自己的上限。

单层全分辨率屏幕共享是这一版的发布路径。客户端没有把 simulcast 重新打开。

## 这一轮实际跑过的

都在合并之后的这棵树上。隔离栈是 8180 / 7200 / 3100，库 `flow_cross_platform`。8180 上的 Spring 是 22:53 从 cross-platform 工作区拉起的，类文件里有 `switchMode`，本轮没有重启它，也没有动 8080 / 7100 / 3000。

| 项 | 命令 | 结果 |
| --- | --- | --- |
| Java | `cd backend && mvn test`，JDK 17.0.18，库 `flow_capstone_test`，三个运行时密钥已卸掉 | 103/103，BUILD SUCCESS |
| Go 竞态 | `cd sfu && GOTOOLCHAIN=local go test -race -count=1 -timeout 420s ./...` | 第一次 `TestHostedFloorForwardsOnlyTheHolder` 在关闭连接时对迟到的应答报了 `connection closed`。转发断言本身已经过了。`5e4336a` 之后重跑，退出码 0 |
| 真实 SFU 的 open → hosted → open | 含在上面的 `go test -race` 里，`TestOpenHostedOpenForwardsOnlyTheGrant` | 通过。未授权的一路在切换后不再被转发，同代换人和更旧的 open 快照都是 stale，切回 open 后两路都恢复 |
| 浏览器矩阵 | `node frontend/test/xplat/verify-matrix.js --full` | 26/26。其中 `gate/mode-switch` 25.1 秒，`MODE_SWITCH_PASS`。证据 `frontend/test/xplat/evidence/mode-switch.json` 里 `runtime-open-to-hosted`、`runtime-hosted-to-open` 和 `ok` 都是 true |
| 控制面探针 | `node frontend/test/xplat/probes/probe-control-plane.js` | 13/13，`CONTROL_PLANE_PASS`。结束后 SFU 房间探针是 404 |

第一次矩阵是红的：本仓库 `.env.local` 里的准入密钥和 8180 那个 Spring 用的不是同一份。页面能建会，WebSocket 被 SFU 以 401 拒绝，然后客户端退回首页。那一次不能算门禁。重跑时 SFU 用了正在听的那个 Spring 的密钥，26 格才通过。控制面探针第一次报 `end-sfu-closed` 401，是它读了本仓库的 `.env.local`，而 SFU 用的是另一个令牌。`72a5c3a` 之后用同一个令牌重跑，探针看到 404。

`mediaApplied: false` 在 `FloorControlTest` 里对着失败的推送查过：库里的模式已经是 hosted，GET 和 POST 的响应都是 false，重试成功后才是 true。客户端那一格把一次真实切换的响应改写成 false，确认界面写的是「策略同步中」，而不是限制已经生效。SFU 确认之后这句话消失。

没有重跑画布 1080 的专项。那份证据仍是 Qwen 在 `ae6cb06` 上留下的 `frontend/test/xplat/evidence/share-quality-*.json`。本轮矩阵覆盖的是共享的生命周期、停止和伴随音频，不是分辨率。

## 公网现在不要动

线上仍是 `bb529b84c9c56116d5a252f021169288446826e4`，站点 `https://flow.plainlist.space`。本轮没有连那台机器，没有改它的库、证书、nginx 或其他站点。有人正在开会时不要升级：`systemctl restart` 会把进行中的会拆掉。升级前先放维护页，确认没有会，再动。

### 库

公网是 MySQL 5.7.43，库 `flow_public`，账号仍是原来的八个权限。RC3 比 `bb529b8` 的表多了这些，都是加上去的，不删表、不改旧列的含义：

- `meeting_room`：`meeting_mode`（默认 `open`）、`mode_gen`、`floor_pid`、`floor_gen`、`screen_pid`、`screen_gen`
- `meeting_participant`：`hand_raised_at`、`screen_requested_at`
- 新表 `media_grant`

2026-12-06 在一个用完即删的 MySQL 5.7.44 容器里核过，校对是 `utf8mb4_general_ci`。先导入 `bb529b8` 的 `sql/flow_capstone.sql`，插入一行用户、一行房间、一行参会者，再按 `SchemaPatch` 的语句加列、建表。原来的那一行读回来是 `open`，代数全是 0。用 `bb529b8` 的列清单再插一行，也能成功，并且同样是 `open`。记录在 `docs/capstone/evidence/rc3-mysql57/patch.txt`。这个容器没有碰 `flow_capstone`、`flow_public` 或 `txhy_meeting`。

5.7 上 `ALTER TABLE` 把新列加在表尾。一份全新的 `sql/flow_capstone.sql` 把它们写在 `start_time` 前面。插入都写了列名，两种顺序是同一件事。`CREATE TABLE IF NOT EXISTS` 不会给已经存在的表加列。已有的 `flow_public` 要靠 Spring 启动时的 `SchemaPatch`。

### 三边怎么搭配

| Spring | SFU | 客户端 | 会怎样 |
| --- | --- | --- | --- |
| `bb529b8` | `bb529b8` | 现在的页面 | 公网今天的样子。不要对它发 `hosted` |
| 这一版 | `bb529b8` | 任意 | open 仍可用。hosted 的授权推不进去，`mediaApplied` 保持 false，媒体仍按 open 转发。不要在这种搭配上开主持式 |
| `bb529b8` | 这一版 | 旧页面 | 旧的校验响应没有 `mode`。新 SFU 不替它发明一份授权，房间保持 open |
| 这一版 | 这一版 | 旧页面 | 不传 `mode` 的创建仍是 open。旧页面不会调 `/mode` |
| 这一版 | 这一版 | `ae6cb06` 这一支 | 可以在原房间里 open ↔ hosted。要两台服务一起换完再给页面发 hosted |

新页面如果打到旧服务，`POST /mode` 会失败。客户端把失败显示出来，不把模式改掉，也不另开一间房。

### 已有的人和会

账号、历史会议、审计行都留着。已经结束的房间在补列之后是 `open`，没有发言人。进行中的会在重启时会断。断线不改模式，也不收回已经发出的发言权或共享权。离开才收回。主持人离开时房间交给还在的下一位，发言权和共享权不跟着走。

回滚是把 `/opt/flow-public/current` 指回 `bb529b8` 那个发布目录，重启 Spring 和 SFU，健康之后再拿掉维护页。步骤写在 `deploy/native/README.md` 的 Upgrade, and roll back。新列留在库里，旧代码不读它们。不要删库，不要 `down -v`，不要动别的站点的证书和配置。证书指纹仍是部署记录里的那一枚。

### 还要人看的

这一版可以用来看 1080p 的 IDE、PPT 和 Android 上的观看。本轮没有拿真实的 IDE、PPT 或一部手机做这件事，也没有把这一版装到公网上。单层全分辨率是默认路径，不等待 simulcast 的浏览器解码实验。
