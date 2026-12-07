# RC3 本地检查点

## RC3.0.1

这一节是联合检查点。记录它的提交在 `feat/capstone-control-plane` 上。没有合并 `main`，没有打 Release。写下这一节时还没有部署，公网当时是 `90f224a`。同一天的公网升级写在这一节末尾的「公网」。`feat/rc3-media-engine` 的 `18ec49e` 没有合进来。屏幕共享仍是单层全分辨率，simulcast 没有打开。

合并提交是 `436a972`。两个父提交是 `af25a64` 和 `7a5523d`。Qwen 的六次提交按原历史留着，没有压扁：`337713e` 无麦共享和房主自获权，`10db3d5` 邀请入口，`38d1f05` 等待卡，`c13dd19` 双击，`1398490` 回归证据，`7a5523d` 交接说明。`af25a64` 这一支也留着：自由讨论创建和加入停在已验证的 20，主持会议仍用配置上限 2–50，Spring 单元把 143 记为成功，以及只删带标记的测试账号。

`5e4944e` 补上采集窗口。房主先采集、再向既有的 `screen/grant` 要共享权、获权之后才发布。取消选择器不会授权。确认接管的是当时那一位持有者；采集返回时若已经换成别人，就丢掉采集，不接管。同一次队列里的第二次点击变成停止。发布失败、人已离开、或房间不再是这次点击时的主持式，都不留 live 轨道。`mediaApplied: false` 仍然发布，发言权抽屉写「策略同步中：媒体限制尚未生效」。服务端没有新接口。房主授给自己本来就合法：只校验主持人，以及目标还在会里。

### 这一轮从用户路径上看到的

隔离栈是 8180 / 7200 / 3100，库 `flow_cross_platform`。8180 上的 Spring 是 12 月 6 日从 cross-platform 工作区拉起的，本轮没有重启它，也没有动 8080 / 7100 / 3000。SFU 用的是正在听的那个 Spring 的准入密钥。浏览器是 Playwright Chromium。屏幕采集是画布上的真实 `MediaStream`，`addTransceiver` 仍走引擎。`streams: [null]` 仍然抛出 `Failed to convert value to 'MediaStream'`。

| 用户做的事 | 结果 |
| --- | --- |
| 房主新建主持会议，不开麦，不申请、不批准，直接点共享 | 共享权落到房主自己，没有共享申请，视频轨 live。`host-direct-share-self-grant` |
| 麦克风权限被拒绝后点共享 | 共享仍然开始，没有去要摄像头。`mic-denied-still-shares` |
| 普通成员有共享权、没有发言权，点共享 | 能共享，房主看得到。撤销后轨道结束。`listener-screen-only-shares` |
| 房主确认接管后，选择器取消 | 对方仍持有、仍在共享，房主没有 live 采集。`picker-cancel-does-not-takeover` |
| 选择器还开着时，共享权给了别人 | 回来后不接管，采集轨道全部 ended。`capture-window-does-not-steal` |
| 房主空闲时同一拍点两次共享 | 只采集一次，结束时是停止，没有残留。`host-rapid-double-click-off` |
| 停止后再共享，以及原生 `ended` | 单视频 sender，轨道结束，不打开摄像头。`reshare-single-sender`、`native-stop-releases`，开放房间的 `share-lifecycle` 同样通过 |
| 自获权之后发布失败 | 不进入共享态，采集全部 ended。`self-grant-publish-failure-releases` |
| 授权响应被改成 `mediaApplied: false` | 本地仍发布，抽屉写「策略同步中：媒体限制尚未生效」。`media-applied-false-syncing`。模式切换那一格在真实切换上看到同一句话，SFU 确认后消失 |
| 采集还没返回时离开会议 | 没有向服务端要共享权，轨道 ended。`leave-during-capture-no-grant` |
| 邀请 | 顶栏「邀请」打开后才有会议号和链接。`INVITE_PASS` |
| 自由讨论人数 | 服务端测试拒绝 open 创建 50，主持会议 50 仍可创建。浏览器里把房间堆到 21 人再切回自由讨论，得到 409，房间保持主持会议 |

Java `mvn test` 是 103/103，JDK 17.0.18，库 `flow_capstone_test`。这里面有自由讨论 20 和主持会议 50，也有房主把发言权和共享权授给自己。控制面探针 13/13，`end-sfu-closed` 是 404。没有重跑 Go 竞态，也没有做容量压测：`sfu/` 相对公网的 `90f224a` 没有行为改动。

### 还不能当成已经通过的

真实操作系统的屏幕选择器没有人点过。主观画质、1080p 的 IDE 或 PPT、手机上的观看，这一轮都没有做。Playwright 的 WebKit 没有重跑，不能把它写成一部 iPhone。公网单元当时还没有 reload，这一版当时也还没有装到 `https://flow.plainlist.space`。这两件在「公网」里做完了。系统选择器、IDE/PPT 和 Android 仍然要人在设备上验收。

### 相对公网 `90f224a` 还没部署的

`5e4336a` 和 `72a5c3a` 已经在公网那次提交里。还没上去的是 `90f224a` 之后的这些：

- `af817fb` Spring 单元模板把正常停止的 143 当成成功。主机上的单元没改。
- `bb1fd10` 自由讨论的创建、加入和切回停在 20。主持会议仍是 2–50。
- `c4b3e10`、`af25a64` 只清理带标记的测试数据，并在一次性的 MySQL 5.7 上核对回滚。没有碰 `flow_public`。
- `337713e` 到 `7a5523d`，以及 `5e4944e`：无麦共享、房主直接要发言权和共享权、邀请入口、采集窗口。单层共享。

### 公网

2026-12-07 12:09–12:10 CST，`https://flow.plainlist.space` 换成 `9dd6d7e45c40d15ee61d1d1e4107eb72724a1486`。入口：登录后创建会议，选主持会议，不开麦克风，点屏幕共享。邀请在顶栏「邀请」，点开才出现。回滚目录仍是 `90f224a`。Spring 单元已 `daemon-reload`，`SuccessExitStatus=143`，这次停止记为 success。过程、通话和没有做的事写在 `docs/deployment.md` 的 RC3.0.1。浏览器里的屏幕是画布 `MediaStream` 或 Chrome 的假采集界面，不是操作系统的屏幕选择器。

## 2026-12-07 状态

RC3.0.1 已经在公网。`https://flow.plainlist.space` 跑的是 `9dd6d7e`，2026-12-07 12:10:07 CST 从 `90f224a` 换上去的。`90f224a` 是当天 01:34–01:37 CST 从 `bb529b84` 换上去的，并留在主机上作回滚。过程写在 `docs/deployment.md`。`main` 仍是 `860bf22`。没有打 Release。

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
