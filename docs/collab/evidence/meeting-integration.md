# Flow 会中集成验收

集成分支为 `codex/flow-meeting-integration`。基线 `a09f330`，首页布局回滚点 `751788e`。集成了 A 的首页与会控、B 的会中聊天、C 的可选诊断、D 的好友与站内邀请。

## 主要使用路径

- 登录后从首页「好友」进入好友列表、收件箱或会后再约。在会议顶栏打开「邀请」，可复制原链接，或选好友发站内邀请。收件人从收件箱打开原会议，密码和准入仍由现有入会流程验证。
- 会中底栏的聊天按钮打开同一个侧栏。群聊、私聊各自保留草稿，私聊正文只下发给当前收件连接。确认结果丢失时可以按同一消息 ID 重试，已确认的结果可随重连恢复。已离会成员的会话仍可阅读。
- 会中 URL 带 `?audioDiag=1` 时，设置里的「同屋音频」可导出本地 JSON。默认关闭。报告包含版本、阈值、抽头和近期判定，可导出的设备信息省略名称与设备 ID。报告中无 PCM。正式构建用 `VITE_FLOW_BUILD_SHA` 写入版本。诊断无法从已处理的入站流反推出发送端保护前的波形。
- SFU 的 Simulcast 回归在原基线和集成分支都曾报告订阅层竞态。单独提交 `08bd4b5` 在原有锁内取转发快照，持续使用现有 RTP 改写和目标层校验。

## 本地复跑

安装 `frontend` 和 `frontend/test/e2e` 的依赖。前端可运行 `npm run test:diagnostics`、`npm run test:chat`，以及 `frontend/test/browser` 下的 `home-history.cjs`、`meeting-dock.cjs`、`risk-path.cjs` 和 `chat-three.cjs`。

启动独立的 MySQL、Spring、SFU 和 Vite 后，在 `frontend` 中执行 `node test/browser/meeting-integration.cjs`。默认 Vite 入口是 `http://127.0.0.1:5186`，可用 `FLOW_INTEGRATION_URL` 指向另一个隔离入口。本轮 Spring 用 `8186`、SFU 用 `7216`、临时 MySQL 容器映射到 `33386`。浏览器用三个独立登录和真实的本地 Spring 准入及 SFU 连接。麦克风设备为 Chrome 合成夹具。

Java 全套用独立 MySQL 的 `flow_capstone_test`，`DirectoryFlowTest` 使用同一临时容器的 `flow_dev_d`，测试进程沿用测试配置中的内部令牌。Go 用 `go test -race ./...`。

## 发布边界

本地候选可回到任一专题前的提交。公网升级需要核对当前应用版本、活跃会议和实际连接的数据库，按需备份数据库及原发布包。好友功能新增三张表，Spring 需允许对目标库应用增量建表。回滚应用时可保留这些表，旧版本不读取它们。正式切换、空房核对与备份属于另一次已批准的发布。本轮实体听感、系统共享选择器和 200/300 人验收仍待完成。
