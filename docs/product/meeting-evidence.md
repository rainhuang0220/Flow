# Flow 会议随记与附图任务

2026-12-19 · 基线 `ef32bfd`，对照本次工作区。[五款产品对照表](meeting-comparison.html) · [对比与实测 PDF](meeting-records/comparison.pdf) · [随记界面](meeting-records/notebook-actions.png)

## 用一次图表评审走完流程

两张图只差一个单位。主讲人圈出错误，先说两张都要改，后来改口说只修第二张。散会后缺席的同学需要知道改哪一张、哪些内容别碰、以哪个期限为准。下例是演示用的假设情境。

1. 入会后按 **Alt + X**，把当前共享画面、可见批注和时间插入自己的随记。也能点画面上的「截图」。没有人共享时，支持的桌面浏览器会请你选择一个窗口，截完释放采集。也可以粘贴图片。保存前请确认有权记录。
2. 在会议主界面按 **Alt + N** 打开随记，再按收起，写下 `# 图表复核`。按「待办」插入任务，预览时可勾选。快捷键只在会议页面生效，Mac 用 Option。手机可用面板按钮。
3. 关闭会议麦克风，戴上耳机。按 **Alt + V** 开始听写，首次确认权限，看到「正在听写」再说“只改第二张图的纵轴单位，第一张保留原样”。再按一次插入，最长 30 秒。点「丢弃」可取消。请复核数字、否定与姓名。
4. 在截图下点「用图建任务」，先写清最后决定。选中笔记中的文字可以预填任务。若这台设备上有本账号同场会议的已授权逐字稿，可选择截图前后一分钟内的原话。选择原话以后，还可选一条更晚的补充或改口。界面会提示可能漏掉的限制条件、数字校对和后续改口。核对后填写负责人、截止时间和验收方法。例如“小林，周四 15 点前，图二纵轴标明毫秒，图一与原图一致”。缺项显示待定。
5. 「写入随记」留在自己的文档里。「导出这项任务」只导出当前核对的内容、所选发言与所选图，不自动发给别人。会后在「我的会议 → 本机随记」继续编辑或删除。

## 打开和编辑文件

面板上方有三个[文件按钮](meeting-records/notebook-actions.png)，会中与会后操作一致。

- **打开 MD** 从本地选择 UTF-8 的 .md 或 .markdown 文件，上限 32 MiB。已有随记时，确认后追加副本。Flow 能恢复自己导出的内嵌 PNG。外部链接、相对路径图片和 HTML 保留为文本，浏览器不会自动联网取图。Flow 已取消打开文件的快捷键。
- **保存** 或 **⌘ / Ctrl + S** 立即把正文和配图写入这台设备当前账号的本场随记，写入成功后显示时间。原文件保持不变。编辑时仍有自动保存。
- **[导出文件](meeting-records/notebook-actions-export.png)** 选择 Markdown、Word DOC 或 PDF，另存一份。要只给同学看一件事，用截图下面的「用图建任务」，整理后单独导出。

听写建议第一次点「听写」，等权限与模型准备好再开口，如需长按 Shift + Tab 听写，在「设置 → 通用」开启「Tab 操作随记」。短按仍用于反向导航。Flow 不监听 Fn。它可由 [macOS 设置](https://support.apple.com/zh-cn/guide/mac-help/-kbdm162/mac)分配给输入法或系统听写，[网页也可能收不到按键事件](https://developer.mozilla.org/en-US/docs/Web/API/UI_Events/Keyboard_event_key_values)。习惯用微信输入法时，焦点放在编辑框即可使用输入法本身的语音输入。

| 快捷键 | 操作 |
| --- | --- |
| Tab、Shift + Tab | 默认导航焦点。开启设置中的「Tab 操作随记」后，可在会议主区或随记编辑区打开与收起。短按组合键向前一个控件移动，长按听写。聊天、设置、表单和模态框保留焦点导航 |
| Alt + N、Alt + V、Alt + X | 打开或收起随记、点按启停听写、截图 |
| ⌘ / Ctrl + B、I、K、E | 加粗、斜体、链接、行内代码 |
| ⌘ / Ctrl + Shift + X | 删除线 |
| ⌘ / Ctrl + 1 到 6、0 | 当前行或所选多行的标题级别，0 还原正文。也支持加 Shift 的组合及工具栏下拉选择 |

浏览器可能优先截获数字键组合，特别是 [Chrome 切换标签页](https://support.google.com/chrome/answer/157179?hl=zh-Hans)。快捷键仅在网页收到事件时生效。Markdown 的标题、加粗、斜体、删除线、代码、普通列表、任务、引用和独占一行的本机配图有专门的显示或排版。复杂表格、嵌套标记及链接保留文本，完整 Markdown 以 MD 文件为准。PDF 在本机嵌入中文字体，首次导出需要加载同站点字体资源，常见中文可选中复制。DOC 使用 Word 97–2003 二进制格式。

**保存边界**　浏览器按账号与会议号在 IndexedDB 保存，未做额外加密。清除站点数据、换浏览器或换设备后无法自动找回。见到存储失败或版本冲突提示时立即导出。完整 .md 会嵌入正文引用的 PNG，文件可能很大，部分阅读器会阻止 data URL。内置预览支持标题、待办、引用、截图和普通文本。删除本机内容不会撤回已经导出的文件。

## 五方对比与 SFU

[五款产品规格、官方来源、原始性能日志与复现实验](meeting-benchmarks.md)。这次补入飞书，更新了腾讯会议的限时字幕体验，并分开标注公开规格和接收端测量结果。

## 技术取舍与失败边界

| 要解决的事 | 已做的选择 | 代价和替代方案 |
| --- | --- | --- |
| 留住讲者翻页前圈出的内容 | 按键时同步取视频帧，按显示区域裁掉批注层留白，合成 PNG 后异步入库 | 保留收到的分辨率。系统截屏会多一次选区，整段录像需要更多空间。收到的帧本身模糊时无法恢复原稿 |
| 随时记一句，避免误开会议麦克风 | 复用字幕的 SenseVoice 模型文件、校验、缓存和浏览器推理代码。单独创建听写音轨和 Worker，短句结束即停采，成功后最多保留空闲引擎 60 秒 | 同开字幕和听写会增加内存。首次加载原文约 165 MiB。听写流不接入会议发送器，正常通话仍经过 SFU |
| 防止把“先别提交”变成任务 | 摘录显示原句，优先保留限制和后来的改动，最多 12 条，附逐字稿。负责人和期限由人核定 | 关键词会漏口语。相邻发言仅供挑选，不能由时间相近推定因果。个人字幕不会自动加入交接 |
| 给缺席者看足够的信息 | 按截图单独确认导出，校对前后文字并列。完整手记另行导出 | 需要用户检查导出的图片和正文。屏幕中其他敏感信息不会自动打码 |

主持人转录沿用现有参会确认流程，每位其他成员同意后才纳入其后续发言，拒绝将离会。听写功能没有改变会议转录的授权规则。

## 文件操作复验

[浏览器日志](meeting-records/evidence/notebook-actions.log.txt)记录了会中按 ⌘S 仍保持共享、会后点击打开文件、按 ⌘S、Ctrl+S 和点击保存后逐次读取版本号与正文、取消导出及三种文件头校验。打开了本地测试文件，验证 Flow 未处理打开快捷键。本机存储冲突时不会强制覆盖另一份笔记。

本轮[213 项诊断](meeting-records/evidence/diagnostics-actions.log.txt)和[14 项聊天测试](meeting-records/evidence/chat-actions.log.txt)通过。[真实识别模型加合成语音](meeting-records/evidence/speech-actions.log.txt)验证长按 Shift + Tab、松开插入和结束采集。[工具栏](meeting-records/evidence/dock-actions.log.txt)另测采集约束被拒绝时保留原选择、重试切档以及窄屏。前端[生产构建](meeting-records/evidence/build-actions.log.txt)通过，按需加载的 PDF 字体处理模块仍有体积提示。SFU [全量测试](meeting-records/evidence/go-actions.log.txt)、go vet 和[发言权切换的竞态检查](meeting-records/evidence/split-race.log.txt)通过。

[答辩选材的文字说明](meeting-choices.md) · [新版 SFU 实测草图](meeting-records/performance.png) · [初版 SFU 实测图](meeting-records/original-performance.png)

## 12 月 19 日初版文件与交互复验

[打开样例 MD](meeting-records/exports/sample.md) · [Word DOC](meeting-records/exports/sample.doc) · [PDF](meeting-records/exports/sample.pdf) · [浏览器测试日志](meeting-records/evidence/keyboard-final.log.txt) · [工具栏测试](meeting-records/evidence/dock-end.log.txt)

真实模型配合合成麦克风音轨验证了长按听写和松开插入，短按组合键未触发录音。Chrome 自动化直接向页面发送 ⌘B 和 ⌘1–6，验证了网页收到事件后的文本与预览变化，不能证明操作系统和浏览器一定会把按键交给网页。已检查 Markdown 导入不覆盖已有内容、嵌入图片往返和三种导出的文件头。DOC 用有中文字体的 LibreOffice 重开，PDF 用 Poppler 渲染，能看到中文、重点格式与带标记的图。Word 桌面客户端未经验证。初版 PDF 子集化缺字，已改成导出时按需嵌入同站点字体。DOC 初版在独立阅读器中丢图，已补齐二进制图像容器。

前端诊断 211 项及聊天 14 项通过。生产构建通过，PDF 字体处理库为按需加载的大文件。SFU 全量测试与 go vet 通过，[竞态检查](meeting-records/evidence/race.log.txt)覆盖路由、服务和集成测试。Android 只做过编译。所有本轮结果来自本机，未发布公网版本。

## 12 月 18 日首版本机结果

macOS arm64、Chrome 160.0.8195.19、无头浏览器。真实 Vue 页面、本机模型、IndexedDB 与合成媒体。会议 API、信令和共享源是测试替身。每轮新开浏览器，模型由本机文件提供，授权对话框自动确认。三次用同一段合成语音。

| 操作与终点 | 第 1 轮 | 第 2 轮 | 第 3 轮 | 中位数 |
| --- | ---: | ---: | ---: | ---: |
| Alt + X 至 1080p 合成图写入并显示已保存 | 52 ms | 47 ms | 43 ms | 47 ms |
| 首次 Alt + V 至显示正在听写 | 3482 ms | 3514 ms | 3448 ms | 3482 ms |
| 成功插入后立即再次启动至正在听写 | 63 ms | 63 ms | 64 ms | 63 ms |

听写三次均输出“本周五下午3点，提交实验报告。”。另外在个人字幕入口注入模拟远端音轨，三次均出现“实验报告”。日志中的 real ASR 包含模型准备、播放等待和插入，不能用作纯推理耗时。此处没有测公网下载、真实多人通话或多说话人识别率。[第 1 轮](meeting-records/evidence/notes-1.log.txt) · [第 2 轮](meeting-records/evidence/notes-2.log.txt) · [第 3 轮](meeting-records/evidence/notes-3.log.txt)

[边界测试](meeting-records/evidence/edge.log.txt)覆盖取消窗口选择、临时轨释放、拒绝麦克风后保留草稿与静音、仅导出核对内容、历史页重开、账号隔离、旧版本写入冲突和删除。[会议工具栏回归](meeting-records/evidence/dock.log.txt)另测窄屏。前端测试通过 208 项诊断和 14 项聊天测试。前端生产构建通过。12 月 19 日新增文件选择与二进制导出，Java 编译通过，未验证 APK 和手机文件打开体验。

### 摘录的对照与反例

每组提供固定逐句文本，人工标明是否值得进入摘录。两版使用相同输入和 12 条上限。先做开发组，再固定新规则追加不同措辞的挑战组。两组均为自拟案例，未做独立盲标。开发组含 12 个重复模式的设备确认问题，分开报告以免夸大收益。[全部样本与计算](../../frontend/scripts/bench-notes.mjs) · [原始结果及每条错误](meeting-records/evidence/bench.log.txt)

| 文本组 | 版本 | 应保留中选中 | 应忽略中误收 | 漏掉 |
| --- | --- | ---: | ---: | ---: |
| 5 段 29 句 · 开发 | ef32bfd | 4/11 | 16/18 | 7 |
| 同上 | 当前 | 9/11 | 1/18 | 2 |
| 4 段 20 句 · 挑战 | ef32bfd | 2/11 | 3/9 | 9 |
| 同上 | 当前 | 6/11 | 2/9 | 5 |

开发组仍漏“图三纵轴缺单位”“把颜色调浅一点”，误收“请稍等，我切一下屏幕”。挑战组仍漏“小陈下班前给我一张高清图”“等小吴点头再发”等，并误收“周三我在北京出差”。这解释了为什么保留原话、完整逐字稿和人工核对。结果只评价文本筛选，不能外推为真实会议准确率。

### 复现

在包含基线提交的仓库根目录执行。需要本地 Chrome、Node、前端及 frontend/test/e2e 依赖。首次按[模型说明](../../frontend/scripts/CAPTIONS.md)准备文件。语音生成示例适用于安装 Tingting 音色的 Mac。用其他语音应同步修改断言。

```sh
node frontend/scripts/bench-notes.mjs
cd frontend
npm run test:diagnostics
npm run test:chat
npm run build
node test/browser/meeting-dock.cjs
node test/browser/notebook.cjs
samples="$(mktemp -d)"
say -v Tingting -o "$samples/speech.aiff" '本周五下午三点，提交实验报告。'
afconvert -f WAVE -d LEI16@16000 "$samples/speech.aiff" "$samples/speech.wav"
FLOW_CAPTIONS_DIR="$PWD/public/captions-v1" FLOW_SPEECH_WAV="$samples/speech.wav" node test/browser/notebook.cjs
```

## 还需用户验证的两个问题

1. **这是不是经常付出代价的问题？** 请 5 位近期参加过评审的人各回忆上次改错图、漏掉改口或反复找原话的经历，记录当时用什么工具、耗时和返工。招募时不要先演示功能。若大家找不到近期具体案例，降低这条路线的优先级。
2. **陌生人能否少返工？** 准备两份难度相同、数字不同的图表任务，交叉轮换“现用工具加手写笔记”和“Flow 截图交接”的顺序。不给操作提示，记录主持人额外整理时间、独立导出人数、缺席者 30 秒内首次找对图和位置的人数、误执行已取消要求的次数。保留求助和放弃。错发私人内容或把禁止事项当成任务就先处理失败。观察下一次会议组织者主动选什么。

跨产品通话质量另测。用相同两台设备、账号状态和材料，轮换五款产品，各做 5 轮桌面互连与 5 轮桌面加手机。记录点击邀请到双方正确复述随机短码的秒数、读对小字数字的比例、共享后第一帧可读的秒数、相同受控断连后恢复双向听懂的秒数。把失败次数和总尝试数放在中位数之前。分列冷启动与已缓存、字幕开与关，披露客户端版本和服务器位置。尚未取得这组数据，不能据此排名。
