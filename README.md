# Flow

> 面向个人与小型团队的开源实时会议工具，以语音交流、屏幕共享和协作为核心。

Flow 提供基于浏览器的会议体验，无需安装原生客户端。用户可以通过会议号或邀请链接加入会议，在同一个界面中进行语音讨论、演示和实时批注。

项目采用 Spring Boot 控制平面与 Go SFU 媒体服务分离的架构，支持独立部署，使会议服务和业务数据由部署者自行管理。

**在线体验：** [flow.plainlist.space](https://flow.plainlist.space) · [客户端下载（macOS、Windows、Android）](https://flow.plainlist.space/?install=1) · [自托管部署](deploy/README.md) · [本地开发](docs/product/development.md)

**[下载 Flow 安卓原生开发版 0.1.0-dev.6](https://github.com/rainhuang0220/Flow/releases/download/android-0.1.0-dev.6/Flow-Android-0.1.0-dev.6.apk)**（Android 10+）。直接覆盖安装，从旧版升级后在「我的」登录，保留旧版数据。详见[升级和导入本机记录](android/README.md)。

单击首页大号 FLOW 末尾的蓝点即可下载客户端，无需登录。macOS 和 Windows 目前提供 0.1.0-dev 开发版，macOS 包未公证，Windows 包未签名。安装说明和 SHA-256 校验值可在下载窗口中查看。登录后单击右上角用户名打开个人空间。

## 项目文档

[需求规格说明书](docs/product/requirements.md) · [系统设计说明书](docs/product/system-design.md) · [项目进度与甘特图](docs/product/progress.md) · [开发规范](docs/product/development-standards.md)

## 核心功能

- **会议管理**：创建、加入和结束会议，设置会议密码、查看参会成员与个人会议历史，支持主持人交接。
- **实时语音**：基于 WebRTC 的多人语音通信，支持麦克风控制、音频设备检测及连接质量诊断。
- **屏幕共享与批注**：共享桌面、窗口或浏览器标签页，参会者可在共享画面上实时批注。共享中可切换清晰或流畅，点会议名称旁的网络图标查看本机发送或解码的分辨率与帧率。
- **会议秩序**：支持自由讨论和主持会议两种模式；在主持模式下，发言权与屏幕共享权独立管理。
- **消息与邀请**：支持会议公屏消息、好友管理、私聊及会议邀请。启用 Web Push 后，可在受支持的设备上接收系统通知并进入对应的入会流程。
- **[会议随记](docs/product/meeting-evidence.md)**：在共享画面上点「截图」或按 Alt + X 保存当前画面和可见批注。按 Alt + N 打开或收起本机 Markdown 随记。闭麦后按 Alt + V 开始听写，再按一次插入文字。可在设置里启用 Tab 操作随记。点击「打开 MD」编辑本地文件副本。⌘ / Ctrl + S 保存到本机随记。点击「导出文件」另存为 MD、Word DOC 或 PDF。也可以单独导出一张带任务说明的截图。
- [五款会议系统对照与 Flow 实测](docs/product/meeting-comparison.html) · [SFU 对照方法与原始记录](docs/product/meeting-benchmarks.md)
- **[个人字幕与会议转录](frontend/scripts/CAPTIONS.md)**：中英字幕、翻译和转录在设备上处理。个人字幕只对本人可见。主持人开启转录后，其他成员逐一确认，只有同意之后的发言才纳入。拒绝将离会。主持人可在本机查看、校对和导出逐字稿。
- **跨端使用**：适配桌面与移动浏览器，支持以 PWA 形式安装至系统桌面或主屏幕。

## 技术架构

Flow 将会议业务状态与实时媒体传输分离：Spring Boot 负责用户身份、会议成员关系及权限管理，SFU 负责 WebRTC 连接和媒体转发。客户端首先通过 REST API 获得短期入会票据，再建立媒体连接；房间状态与媒体发布权限由服务端协调。

<table>
  <thead>
    <tr>
      <th width="140">模块</th>
      <th>技术栈</th>
      <th>职责</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td nowrap><a href="frontend/">Web 客户端</a></td>
      <td>Vue 3、Vite、Pinia</td>
      <td>会议界面、媒体采集、WebRTC 信令、消息与批注</td>
    </tr>
    <tr>
      <td nowrap><a href="backend/">控制平面</a></td>
      <td>Java 17、Spring Boot、Spring Security、MyBatis</td>
      <td>REST API、JWT 身份认证、会议管理、邀请及权限控制</td>
    </tr>
    <tr>
      <td nowrap><a href="sfu/">媒体服务</a></td>
      <td>Go、Pion WebRTC</td>
      <td>SFU 转发、WebSocket 信令、媒体发布与订阅</td>
    </tr>
    <tr>
      <td nowrap>数据存储</td>
      <td>MySQL</td>
      <td>用户、会议、参会记录及关系数据</td>
    </tr>
    <tr>
      <td nowrap><a href="deploy/">部署与网络</a></td>
      <td>Docker Compose、Caddy、Coturn（可选）</td>
      <td>HTTPS 接入、反向代理、服务编排与 TURN 中继</td>
    </tr>
  </tbody>
</table>

浏览器通过 HTTPS 访问前端及业务接口，通过 WebSocket 交换媒体信令。WebRTC 媒体通常经 UDP 直接连接 SFU，而非经过 HTTP 反向代理；在受限网络环境下，可配置 STUN/TURN 辅助连接。

## 快速开始

### 自托管部署（Docker Compose）

准备 Docker、Compose v2 和可供客户端访问的主机。以下命令启动一个局域网实例：

```bash
git clone https://github.com/rainhuang0220/Flow.git
cd Flow/deploy

./flow init
./flow check
./flow up --build
./flow status
```

初始化命令生成部署配置和服务密钥。启动后，通过配置中的 HTTPS 地址访问 Flow。局域网部署需要在其他设备上安装并验证本地 CA 证书；公网部署则需配置域名、可信 HTTPS 证书及 SFU 对外可达的媒体端口。

完整配置、注册策略、证书、TURN、备份与升级操作见 [自托管部署指南](deploy/README.md)。已有 Nginx、MySQL 的 Linux 主机也可以采用 [原生服务部署](deploy/native/README.md)。

### 本地开发

推荐环境：JDK 17、Maven、Go 1.25、Node.js 24、MySQL。

在仓库根目录执行：

```bash
cp .env.example .env.local
# 按样例配置数据库连接及服务密钥

(cd frontend && npm ci)
./scripts/init-db.sh
./scripts/dev.sh
```

MySQL 需提前启动。开发脚本会启动 Vite（3000）、Spring Boot（8080）和 SFU（7100），浏览器访问 [http://localhost:3000](http://localhost:3000)。

本地调试字幕和听写时，首次在仓库根目录运行 `python3 frontend/scripts/build-captions.py --dist frontend/public` 准备同源模型。完整发布按[打包说明](frontend/scripts/CAPTIONS.md)构建。

数据库初始化、端口及测试环境配置见 [本地开发指南](docs/product/development.md)。

## 当前状态与使用边界

Flow 已提供公网实例，仍处于持续开发阶段。现阶段优先支持语音会议和共享演示，而非大型视频会议。

<table>
  <thead>
    <tr>
      <th width="140">项目</th>
      <th>当前范围</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td nowrap>会议规模</td>
      <td>自由讨论模式最多 20 人，主持会议模式最多 50 人；实际媒体质量受设备与网络条件影响</td>
    </tr>
    <tr>
      <td nowrap>移动端</td>
      <td>支持参会、观看共享画面与触控批注；发起屏幕共享取决于浏览器采集能力</td>
    </tr>
    <tr>
      <td nowrap>后台邀请</td>
      <td>Web Push 需要浏览器授权、服务端 VAPID 配置与可达的推送服务；iOS 需使用支持 Web Push 的已安装 Web App</td>
    </tr>
    <tr>
      <td nowrap>媒体与扩展</td>
      <td>桌面和移动真机兼容性、弱网恢复及长时间会议仍需持续验证；录像和多节点 SFU 尚未作为正式功能提供</td>
    </tr>
  </tbody>
</table>

更多兼容性与验证边界见 [客户端已知限制](docs/client/known-limitations.md) 和 [媒体工程记录](docs/product/media-engineering.md)。

## 开发与测试

仓库包含 Java 集成测试、Go 信令与媒体测试、前端单元测试、跨浏览器测试及部署验收脚本。

```bash
(cd tools/meeting-transcript && python3.12 -m unittest discover)
(cd backend && mvn test)
(cd sfu && go test ./...)
(cd frontend && npm run test:diagnostics && npm run test:chat && npm run build)
```

后端测试依赖独立测试数据库，运行前请参考 [测试环境配置](docs/product/development.md)。跨浏览器与端到端测试见 [测试指南](frontend/test/xplat/README.md)；持续集成状态见 [GitHub Actions](https://github.com/rainhuang0220/Flow/actions)。

## 同系列 Toolkit

| 工具 | 状态 | 简介 | GitHub |
| --- | --- | --- | --- |
| PlainList | 稳定发布 (v3.0.0) | 计划清单 | <https://github.com/rainhuang0220/PlainList> |
| ***Flow*** | 🔨 进行中 (30%) | 在线会议 | <https://github.com/rainhuang0220/Flow> |
| Untitled | 🔨 幻想中 (0%) | 私人网盘 | <https://github.com/rainhuang0220/Untitled> |
| DocxEditor | 🔨 进行中 (35%) | 文档编辑器 | <https://github.com/rainhuang0220/docxeditor> |
| whereToken | 🔨 进行中 (75%) | Token 用量看板 | <https://github.com/rainhuang0220/whereToken> |

## License

Flow 采用 [MIT License](LICENSE) 开源协议。
