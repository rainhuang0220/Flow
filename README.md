<p align="center">
  <a href="https://flow.plainlist.space/"><img src="frontend/public/icons/icon-192.png" width="64" alt="Flow"></a>
</p>

<h1 align="center">Flow</h1>

<p align="center">
  <b>开源语音会议，支持屏幕共享、实时批注和本机字幕。</b>
</p>

<p align="center">
  基于 WebRTC 和 Go SFU 转发语音与共享画面，支持 Docker Compose 部署。
</p>

<p align="center">
  <a href="https://flow.plainlist.space/"><b>在线开会</b></a> ·
  <a href="https://flow.plainlist.space/?install=1"><b>下载客户端</b></a> ·
  <a href="deploy/README.md"><b>自托管部署</b></a>
</p>

<p align="center">
  <a href="README.md"><b>简体中文</b></a> ·
  <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/rainhuang0220/Flow/releases"><img height="19" src="https://img.shields.io/github/v/release/rainhuang0220/Flow?style=flat-square&amp;color=2563eb" alt="最新版本"></a>
  <a href="https://github.com/rainhuang0220/Flow/actions/workflows/ci.yml"><img height="19" src="https://img.shields.io/github/actions/workflow/status/rainhuang0220/Flow/ci.yml?branch=main&amp;style=flat-square&amp;label=CI" alt="主线构建"></a>
  <a href="LICENSE"><img height="19" src="https://img.shields.io/badge/license-MIT-202832?style=flat-square" alt="MIT 许可证"></a>
  <a href="android/README.md"><img height="19" src="https://img.shields.io/badge/Android-10%2B-2563eb?style=flat-square" alt="Android 10+"></a>
</p>

## 使用 Flow

用浏览器打开邀请链接，或在[官网](https://flow.plainlist.space/)输入会议号即可入会。点击首页 **FLOW** 末尾的蓝点，可免登录打开[客户端下载](https://flow.plainlist.space/?install=1)，查看安装说明和 SHA-256 校验值。

- **Android 10 及以上**　[下载原生客户端 v0.1.0](https://github.com/rainhuang0220/Flow/releases/download/v0.1.0/Flow-Android-0.1.0.apk)。可直接覆盖旧版，登录入口在底部「我的」。从早期网页封装版升级时，按[导入说明](android/README.md)迁移本机随记和逐字稿。
- **macOS 和 Windows**　[下载 0.1.0-dev 开发版](https://github.com/rainhuang0220/Flow/releases/tag/clients-0.1.0-dev)。macOS 包尚未公证，Windows 包尚未签名。

客户端连接 Flow 官网。自托管用户可通过浏览器访问自己的实例。[v0.1.0 发布页](https://github.com/rainhuang0220/Flow/releases/tag/v0.1.0)提供部署文件、Linux amd64 和 arm64 镜像包及导入步骤。

## 项目文档

[本地开发](docs/product/development.md) · [需求规格说明书](docs/product/requirements.md) · [系统设计说明书](docs/product/system-design.md) · [项目进度与甘特图](docs/product/progress.md) · [开发规范](docs/product/development-standards.md)

## 核心功能

- **会议管理**　创建、加入和结束会议，设置会议密码、查看参会成员与个人会议历史，支持主持人交接。
- **实时语音**　基于 WebRTC 的多人语音通信，支持麦克风控制、音频设备检测及连接质量诊断。
- **屏幕共享与批注**　共享桌面、窗口或浏览器标签页，参会者可在共享画面上实时批注。共享中可切换清晰或流畅，点会议名称旁的网络图标查看本机发送或解码的分辨率与帧率。
- **会议秩序**　支持自由讨论和主持会议两种模式。在主持模式下，发言权与屏幕共享权独立管理。
- **消息与邀请**　支持会议公屏消息、好友管理、私聊及会议邀请。启用 Web Push 后，可在受支持的设备上接收系统通知并进入对应的入会流程。
- **[会议随记](docs/product/meeting-evidence.md)**　在网页端的共享画面上点「截图」或按 Alt + X 保存当前画面和可见批注。按 Alt + N 打开或收起本机 Markdown 随记。闭麦后按 Alt + V 开始听写，再按一次插入文字。可在设置里启用 Tab 操作随记。点击「打开 MD」编辑本地文件副本。⌘ / Ctrl + S 保存到本机随记。点击「导出文件」另存为 MD、Word DOC 或 PDF。也可以单独导出一张带任务说明的截图。
- **[个人字幕与会议转录](frontend/scripts/CAPTIONS.md)**　中英字幕、翻译和转录在设备上处理。个人字幕只对本人可见。主持人开启转录后，其他成员逐一确认，只有同意之后的发言才纳入。拒绝将离会。主持人可在本机查看、校对和导出逐字稿。
- **跨端使用**　支持桌面和移动浏览器、PWA、原生 Android 客户端以及 macOS 和 Windows 开发版。

## 技术架构

Spring Boot 管理用户身份、会议成员和权限。选择性转发单元（SFU）负责 WebRTC 连接和媒体转发。客户端首先通过 REST API 获得短期入会票据，再建立媒体连接。房间状态与媒体发布权限由服务端协调。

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
      <td nowrap><a href="android/">Android 客户端</a></td>
      <td>Android View、WebRTC、MediaProjection、ONNX Runtime</td>
      <td>原生入会界面、语音通话、屏幕共享、本机字幕与翻译</td>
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

浏览器通过 HTTPS 访问前端及业务接口，通过 WebSocket 交换媒体信令。WebRTC 媒体通常经 UDP 直接连接 SFU，而非经过 HTTP 反向代理。在受限网络环境下，可配置 STUN/TURN 辅助连接。

## 快速开始

### 自托管部署（Docker Compose）

准备 Docker、Compose v2 和可供客户端访问的主机。以下命令从 v0.1.0 源码启动一个局域网实例。

```bash
git clone --branch v0.1.0 --depth 1 https://github.com/rainhuang0220/Flow.git
cd Flow/deploy

./flow init
./flow check
./flow up --build
./flow status
```

初始化命令生成部署配置和服务密钥。启动后，通过配置中的 HTTPS 地址访问 Flow。局域网部署需要在其他设备上安装并验证本地 CA 证书。公网部署则需配置域名、可信 HTTPS 证书及 SFU 对外可达的媒体端口。

完整配置、注册策略、证书、TURN、备份与升级操作见 [自托管部署指南](deploy/README.md)。已有 Nginx、MySQL 的 Linux 主机也可以采用 [原生服务部署](deploy/native/README.md)。

### 本地开发

建议使用 JDK 17、Maven、Go 1.25、Node.js 24、MySQL。

在仓库根目录运行以下命令。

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

Flow v0.1.0 支持语音会议与屏幕协作，暂未提供摄像头视频。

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
      <td>自由讨论模式最多 20 人，主持会议模式最多 50 人。实际媒体质量受设备与网络条件影响</td>
    </tr>
    <tr>
      <td nowrap>移动端</td>
      <td>支持参会、观看共享画面和触控批注。Android 原生客户端经系统授权后可共享屏幕，移动网页端取决于浏览器的采集能力</td>
    </tr>
    <tr>
      <td nowrap>后台邀请</td>
      <td>Web Push 需要浏览器授权、服务端 VAPID 配置与可达的推送服务。iOS 需使用支持 Web Push 的已安装 Web App</td>
    </tr>
    <tr>
      <td nowrap>媒体与扩展</td>
      <td>桌面和移动真机兼容性、弱网恢复及长时间会议仍需持续验证。录像和多节点 SFU 尚未作为正式功能提供</td>
    </tr>
  </tbody>
</table>

[2026 年 12 月 21 日的本地长会测试](docs/product/meeting-quality-automation.md)中，50 席、180 分钟场景在第 28 分钟出现全员断连，仍待修复和复测。更多兼容性与验证边界见 [客户端已知限制](docs/client/known-limitations.md) 和 [媒体工程记录](docs/product/media-engineering.md)。

## 开发与测试

仓库包含 Java 集成测试、Go 信令与媒体测试、前端和 Android 单元测试、跨浏览器测试及部署验收脚本。

```bash
(cd tools/meeting-transcript && python3.12 -m unittest discover)
(cd backend && mvn test)
(cd sfu && go test ./...)
bash android/tests/run.sh
(cd frontend && npm run test:diagnostics && npm run test:chat && npm run build)
```

后端测试依赖独立测试数据库，运行前请参考 [测试环境配置](docs/product/development.md)。Android 测试需要 SDK Platform 35 和[构建时缓存的依赖](android/README.md)。跨浏览器与端到端测试见 [测试指南](frontend/test/xplat/README.md)。持续集成状态见 [GitHub Actions](https://github.com/rainhuang0220/Flow/actions)。

## 同系列 Toolkit

| 工具 | 状态 | 简介 | GitHub |
| --- | --- | --- | --- |
| PlainList | 稳定发布 (v3.0.0) | 计划清单 | <https://github.com/rainhuang0220/PlainList> |
| ***Flow*** | [v0.1.0](https://github.com/rainhuang0220/Flow/releases/tag/v0.1.0) | 语音会议与屏幕协作 | <https://github.com/rainhuang0220/Flow> |
| Untitled | 🔨 幻想中 (0%) | 私人网盘 | <https://github.com/rainhuang0220/Untitled> |
| DocxEditor | 🔨 进行中 (35%) | 文档编辑器 | <https://github.com/rainhuang0220/docxeditor> |
| whereToken | 🔨 进行中 (75%) | Token 用量看板 | <https://github.com/rainhuang0220/whereToken> |

## 许可证

Flow 采用 [MIT License](LICENSE) 开源协议。

## 三款 SFU 的音频转发与单、双连接对照

2026-12-19 · 同机 20 席，1 人发言、19 人收听。三款媒体服务在同一台 Apple M4 上轮流运行，各测 6 轮。每轮预热 8 秒、采样 10 秒，每款服务的听众共收齐 57,000 个音频包。

| 音频转发指标 | Flow SFU | Janus VideoRoom | Jitsi Videobridge |
| --- | ---: | ---: | ---: |
| 延迟中位数（ms） | 0.68 | 0.77 | 1.13 |
| P95 延迟（ms） | 1.36 | 1.73 | 2.01 |
| 服务端 CPU（单核） | 6.8% | 13.0% | 28.8% |

计时从发送端写入 RTP 包前到听众端读包返回，包含同机网络栈，不含公网传输、采集、编解码、缓冲和播放。先算每轮的中位数和 P95，再各取 6 轮中位数。CPU 只统计媒体服务进程，100% 对应一个逻辑核。[测试环境与方法](docs/product/meeting-benchmarks.md#20-人同机音频转发) · [18 轮原始数据](docs/product/meeting-records/evidence/relay-audio.jsonl)

**语音与 720p 共享共用一条连接，总连接数减半。** 在 Flow SFU 的 [5 对实验](docs/product/meeting-benchmarks.md#单连接的收益)中，单连接同房共用 20 条连接，双连接分房共用 40 条。两组的音频延迟中位数分别为 0.66 和 0.57 ms，服务端 CPU 占用中位数分别为 14.0% 和 14.3%。两组 CPU 波动范围重叠，尚无法确认单连接能稳定降低 CPU 占用。

## 五款会议系统的规格

[2026-12-19 规格快照](docs/product/meeting-benchmarks.md#五款产品怎么比) · ∞ 表示没有套餐时限，实际时长受部署环境和连接稳定性影响。— 表示没有统一规格。

| 会议规格 | Flow<br>自建 | 腾讯会议<br>免费版 | 飞书会议<br>已认证基础版 | Jitsi Meet<br>自建 | Nextcloud Talk<br>自建 · HPB |
| --- | --- | --- | --- | --- | --- |
| 单场时长（分钟） | ∞ | 40 | 60 | ∞ | ∞ |
| 参会上限（人） | 50 | 100 | 25 | — | — |
| 共享分辨率 | 2.5K | 2.5K | 2K | 可配置 | 自动协商 |
| 共享帧率（fps） | 30 | 30 | 30 | 30 | — |
| 摄像头视频 | 未提供 | 支持 | 支持 | 支持 | 支持 |
| 实时字幕 | 内置 | 限时体验 | 商业版起 | 加装 Jigasi | 加装转录应用 |
| 媒体服务 | Flow SFU | 厂商托管 | 厂商托管 | Videobridge | Janus |

- **时长与人数**　腾讯会议按 3 人及以上常规会议、不用加时卡计算。每人按一台终端计，Flow 主持会议上限 50 人，自由讨论上限 20 人。自建容量还受部署资源和网络制约。
- **屏幕共享**　分辨率与帧率上限分开列示。Flow 的[接收端测试](docs/product/meeting-benchmarks.md#会中切换共享画质)中，16∶10 和 16∶9 各测 6 轮，清晰档分别收到 2560 × 1600 和 2560 × 1440。飞书的 2K 受额度限制，30 fps 对应 720p 流畅模式。Jitsi 的 30 fps 为配置示例。
- **字幕与部署**　字幕一行只比较启用方式，未横测识别准确率。Flow 在浏览器本机运行原文识别模型，首次准备约 165 MiB。Nextcloud Talk 按启用高性能后端（HPB）列示。[规格来源与口径](docs/product/meeting-benchmarks.md#云会议资料与表格口径)
