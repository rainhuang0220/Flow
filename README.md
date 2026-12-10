# Flow

打开浏览器就开会。输入会议号加入，用电脑或手机说话，看对方共享的屏幕。Flow 跑在你自己的机器上，不经过一家会议云。

自建一台：`deploy/README.md`。本地开发：`docs/product/development.md`。做到哪一步：`docs/product/roadmap.md`。

## 同系列 Toolkit

| 工具 | 状态 | 简介 | GitHub |
| --- | --- | --- | --- |
| PlainList | 稳定发布 (v3.0.0) | 计划清单 | <https://github.com/rainhuang0220/PlainList> |
| ***Flow*** | 🔨 进行中 (30%) | 在线会议 | <https://github.com/rainhuang0220/Flow> |
| Untitled | 🔨 幻想中 (0%) | 私人网盘 | <https://github.com/rainhuang0220/Untitled> |
| DocxEditor | 🔨 进行中 (35%) | 文档编辑器 | <https://github.com/rainhuang0220/docxeditor> |
| whereToken | 🔨 进行中 (75%) | Token 用量看板 | <https://github.com/rainhuang0220/whereToken> |

## 一台机器上有什么

浏览器里的页面、Spring Boot 管账号和房间、Go SFU 转发音视频。电话和页面之间的媒体走 UDP，不走页面的 HTTPS 连接。边缘用 Caddy：局域网用它自己的根证书，公网名字用 Let's Encrypt。公网签发这一条还没有在真实域名上跑过。

登录之后才能开会。注册可以打开，也可以关掉。关掉之后，已有账号仍能登录、入会。空库要先有一个引导管理员，避免谁都进不去。没有邀请系统。

## 设备

| 目标 | 状态 |
| --- | --- |
| macOS 桌面浏览器 | 支持目标。实体验收还没做 |
| Windows 桌面浏览器 | 支持目标。实体验收还没做 |
| Android Chrome | 支持目标。实体验收还没做 |
| iPhone Safari | 没有实体机。有 Playwright WebKit 引擎构建和平台文档。这不是实体通过 |

手机浏览器不能主动共享屏幕，可以看桌面共享并批注。后台通话和听筒、扬声器、蓝牙的切换没有实体证据。输出跟着系统默认设备，应用没有做 `setSinkId` 路由。细节在 `docs/client/known-limitations.md`。

## 网络

本机 `localhost` 是安全上下文，麦克风可用。手机用 `http://` 加局域网地址不是安全上下文，麦克风不会开。手机要装部署导出的根证书，再打开 `https://` 那台机器的地址。

同一局域网里，浏览器把媒体发到 SFU 公布的地址。没有公网地址、没有可用的 TURN 时，NAT 后面的两个人不一定连得上。Docker Desktop 上的 Coturn 在虚拟机的网络里，手机不一定够得到。STUN 默认是公共服务器，只帮助发现地址，不转发媒体。

## 还没验证的能力

500 人、多台 SFU、录制、转写、付费 API，都不是现在的产品。Simulcast 能协商层，但不能写成稳定。课程里的旧数字在 `docs/capstone/control-plane.md`，那是当时那次运行，不是这一版的累计通过。集成候选的命令和证据在 `docs/product/rc1.md`。后续媒体测量在 `docs/product/media-engineering.md`。

## 许可

MIT
