# Flow 项目进度与甘特图

2026-12-24 · 项目里程碑 **v0.1.0** · [需求规格](requirements.md) · [系统设计](system-design.md)

Android 0.1.0 沿用 [0.1.0-dev.7](https://github.com/rainhuang0220/Flow/releases/tag/android-0.1.0-dev.7)（`637ab5a`）的界面。用户可在首页粘贴邀请、分组输入九位会议号，入会前设置静音和扬声器。会中分别显示麦克风状态和当前发言人。

## v0.1.0 发布范围

| 平台 | 版本与入口 | 安装与使用 |
| --- | --- | --- |
| Web | [在线会议](https://flow.plainlist.space/) | 浏览器直接入会。首页 FLOW 末尾的蓝点打开[客户端下载](https://flow.plainlist.space/?install=1) |
| Android | [0.1.0 正式版](https://github.com/rainhuang0220/Flow/releases/tag/v0.1.0) | `Flow-Android-0.1.0.apk`，安装序号 8（`versionCode`），支持 Android 10 及以上。[覆盖安装与旧记录导入](../../android/README.md) |
| macOS、Windows | [0.1.0-dev](https://github.com/rainhuang0220/Flow/releases/tag/clients-0.1.0-dev) | macOS 包尚未公证，Windows 包尚未签名 |

**自托管**　推送 `v0.1.0` 标签会触发[发布流程](../../.github/workflows/release.yml)，构建 Web、Spring、SFU、MySQL 和 TURN 镜像，并将[部署文件](../../deploy/README.md)打包到与 Android 正式版相同的发布页。发布流程还会为 Linux 的 amd64 和 arm64 各生成一套 Docker 镜像包，可从发布页下载后用 `docker load` 导入。

## 验证结果与待办

- **Android 0.1.0** 在 Android 15 模拟器上从 dev.7 覆盖升级，保留首次安装时间和扬声器偏好。包名及签名证书未变。
- **dev.7 验证记录。** [主线 CI](https://github.com/rainhuang0220/Flow/actions/runs/51419466547) 的 6 项任务通过。另行运行的 [Android 测试](../../android/tests/run.sh) 覆盖会议号、登录、入会、聊天和转录授权。模拟器从 dev.6 覆盖安装 dev.7 后保留了首次安装时间。Chromium 和 WebKit 的[下载测试](../../frontend/test/browser/installers.cjs)核对了当时 6 个安装包的摘要。
- **真机和跨端体验待复验。** 在不同厂商手机上测试耳机切换、外放、后台保活、耗电和弱网重连。与浏览器混合参会时，核对听感、屏幕共享、转录同意与导出内容。
- **长会仍有中断。** [12 月 21 日的本地复验](meeting-quality-automation.md)通过 8 组中的 7 组。50 席、180 分钟场景未通过，[第五次复测](meeting-quality-data/a09-fifty180-retry5-summary.jsonl)在第 28 分钟记录到全部席位断连。需定位原因并重测，再按[质量要求 Q01–Q05](requirements.md)复核权限隔离、恢复和备份还原。

## 12 月交付记录

![12 月 4 日至 24 日的代表性提交和 12 月 17 日拟定的 A 至 F 验证计划](figures/gantt.svg)

8 月 14 日完成 Pion 媒体核心与客户端单连接改造（`a4ae0a2`、`a5b47a4`）。12 月上旬至 17 日的工作包括自托管、主持授权、邀请、网络质量、双语字幕（`5d5d2e7`）和连接重试（`df82f12`）。历史验证见 [RC1](rc1.md)、[RC2](rc2.md)、[RC3](rc3.md) 和[媒体测量](media-measurement.md)。

| 日期 | 主线变化 | 代表提交 |
| --- | --- | --- |
| 18–19 日 | 支持实时会议邀请、共享白板和预约会议 | `db5d70a`、`8d3edbc` |
| 21 日 | 改进断线恢复、音频、共享与设备接续，修正数据库升级顺序 | `b19ba7d`、`5236133` |
| 23 日 | 官网开放多平台下载。Android dev.4 改用原生界面、媒体和本机字幕，dev.5 调整入会与全屏共享 | `24381e9`、`f98d9d2`、`7a085c8` |
| 24 日 | dev.6 重做会议、好友与个人页。dev.7 简化入会和音频控制，区分开麦与正在发言 | `38aec8d`、`637ab5a` |

## 历史计划 · 12 月 17 日拟定

原计划基于 `df82f12`。图中实心标记按 Git 作者日期排列，虚线保留当时建议的验证窗口。A–F 的日期只反映原计划，实际完成情况以验证记录为准。

| 日期 | 工作与依赖 | 交付物和完成条件 |
| --- | --- | --- |
| 18 日 | A　冻结候选基线 | 记录提交、测试栈、样本与设备清单，确认测试数据隔离 |
| 21–23 日 | B　准入和协作，依赖 A | R01–04、R07–08、R10–14、R16–17 回归报告。覆盖并发、越权、邀请与会后查询 |
| 21–24 日 | C　设备和网络，依赖 A | R05–09 真机与长会记录。区分信令、媒体、播放故障，附中断和恢复数据 |
| 22–24 日 | D　转录，依赖 A 和可用浏览器 | R15 逐人确认与重连记录，逐项核对原文、译文、缺段和导出 |
| 25–30 日 | E　修复后复测，依赖 B–D | 合并缺陷清单，复现阻断项并回归，演练备份恢复，列出未测项 |
| 31 日 | F　版本评审，依赖 E | 对照 Q01–05 给出通过、延期或缩小范围的建议，另行决定是否发布 |
