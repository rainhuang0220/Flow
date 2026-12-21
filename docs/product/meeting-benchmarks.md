# 五方规格对照与 Flow 媒体实测

2026-12-19 · 基线 `ef32bfd` · [答辩选材草稿](meeting-choices.md) · [三页投屏稿](meeting-comparison.html) · [打印 PDF](meeting-records/comparison.pdf) · [随记功能与验证](meeting-evidence.md)

[五款会议规格](meeting-records/comparison.png) · [同机性能对比](meeting-records/performance.png) · [换人发言图](meeting-records/flow-sfu.png) · [原 SFU 数据图](meeting-records/flow-sfu-detail.png)

## 五款产品怎么比

Flow 采用 Pion WebRTC v4，自己实现了房间内媒体路由、发言权与共享权控制、订阅调整和反馈转发。ICE、DTLS、SRTP 等基础协议使用 Pion。这里的“自研”指会议媒体服务和调度逻辑。Go 服务有真实的 RTP 输入输出，可以用同一组发布者重复实验。

| 对手 | 公开可核实的差异 | 实际取舍 |
| --- | --- | --- |
| 腾讯会议 | 免费版支持发起 100 人会议、单场 40 分钟，Flow 主持模式产品上限 50 人 | 大规模免运维部署是腾讯会议的长处。Flow 部署者可以检查路由逻辑、尝试新的授权策略并在接收端验证。没有同环境延迟或弱网数据 |
| 飞书会议 | 国内基础免费版已认证组织 25 方、未认证 10 方，单场 60 分钟 | 对已认证组织，Flow 主持模式可容纳的设备数上限是 2 倍，限每人一台设备。自由讨论上限 20，低于 25。自建方需要承担服务器与维护费用 |
| Jitsi Meet | JVB 同属 SFU，已有跨地域桥接。支持调整共享采集帧率 | Flow 将分辨率与帧率一起调节，并由听众的客户端报告解码值。Flow 当前只验证单节点，没有证明具备 JVB 那样的跨地域能力 |
| Nextcloud Talk | 高性能后端包含 SFU，浏览器源码分别建立常规和屏幕共享的 peer | Flow 在同一条 RTCPeerConnection 上加减共享轨，不需为共享再建独立传输。减少了要协调的连接，代价是共享需要重协商，而且必须处理两侧媒体编号不同。下方的单、双连接对照都运行 Flow |

**字幕部署**　Flow 的浏览器在本机运行原文识别，首次约 165 MiB。Jitsi 的官方方案要部署代理并配置识别后端。Talk 在自建服务器上安装实时转录应用。腾讯会议和飞书面向终端用户提供服务。表内直接列启用方式，识别准确度和维护成本尚未横测。Flow 不提供摄像头视频。

## 20 人同机音频转发

**Flow 的音频包转发延迟中位数为 0.68 ms。** 同一台 Mac 依次运行三款服务，一人发言、十九人收听。Flow 比 Janus 少 0.09 ms，比 Jitsi Videobridge 少 0.45 ms。服务端 CPU 也最低。三者的中位数只相差不到半毫秒，判断用户是否能听出差别，还要测实际播放。

| 音频转发指标 | Flow SFU | Janus VideoRoom 1.1.2 | Jitsi Videobridge 2.3-358-gf8efaa72c |
| --- | ---: | ---: | ---: |
| 延迟 P50 | **0.68 ms** | 0.77 ms | 1.13 ms |
| 延迟 P95 | **1.36 ms** | 1.73 ms | 2.01 ms |
| 服务进程 CPU | **6.8%** | 13.0% | 28.8% |
| 听众侧收包 | 57,000 / 57,000 | 57,000 / 57,000 | 57,000 / 57,000 |

- [18 轮原始值](meeting-records/evidence/relay-audio.jsonl)和[复现脚本](../../sfu/cmd/relaybench/README.md)。Apple M4、Docker Linux arm64、10 个逻辑核，Go 1.25.7、Pion WebRTC 4.2.18、Ubuntu 24.04，JVB 使用 Temurin 17。每轮新启一个服务进程，预热 8 秒，采样 10 秒，三款服务的六种顺序各跑一次。JVM 编译及进程预热仍会影响这类短会测试。
- FFmpeg 8.0.1 生成固定种子的粉红噪声，Opus 48 kHz 双声道、64 kbps，每包 20 ms，每秒 50 包。每款每轮应收 500 × 19 = 9,500 包。测试端使用同一个进程的单调时钟，从调用 WriteRTP 前计时，到各个听众的 ReadRTP 返回为止。按载荷匹配，重复包只记第一次。包含测试端收发、SRTP、同机网络栈及 SFU。未计入录音、编解码、抖动缓冲、播放和公网传输。
- 每轮对所有成功送达的音频包取 P50 和 P95，再分别取六轮中位数。P95 表示该轮 95% 的送达包在这个时间内到达。六轮 P50 的范围依次为 0.55–0.69、0.73–0.79、1.02–1.15 ms。CPU 用 Linux 服务进程的用户态和内核态时间增量除以实际经过的时间，100% 对应一个逻辑核。压测端单独记账。用未舍入的中位数计算，Flow 比 Janus 和 JVB 的服务进程 CPU 分别低 47.9% 和 76.5%。
- [Jitsi 的桥接接口](https://github.com/jitsi/jitsi-videobridge/blob/master/doc/rest-colibri2.md)和 [Janus VideoRoom](https://janus.conf.meetecho.com/docs/videoroom.html)走各自正式的 WebRTC 转发路径。[Nextcloud Talk 的一体化镜像](https://github.com/nextcloud/all-in-one/blob/main/Containers/talk/Dockerfile)使用 Janus。本次只对照上述具体组件及版本，未启动 Nextcloud、Jitsi Meet 的完整产品，也未对腾讯会议或飞书发起云端会议。
- 预跑发现只听不说的模拟端用 recvonly 会触发 Pion 反复协商。改为与 [Flow 浏览器](../../frontend/src/utils/sfu-client.js)相同的 inactive 占位后，4 人试跑的服务端 offer 从 12,140 次降至 3 次。旧预跑不计入排名。正式测试中 Flow 每轮 19 次，各听众收到一条新轨。已同步修正 capacity 的只听模式，[修正后重测 50 人](meeting-records/evidence/relay-capacity.log.txt)，全部连上，49 名听众在 4 秒内合计收到 9,800 包。下面早期的 50 人记录保留当时的测法。

## 单连接的收益

**20 人共享时，连接数减半。** 单连接的服务端 CPU 中位数低 0.3 个百分点，降幅约 2.1%，音频包的中位延迟高 0.09 ms。两组 CPU 的波动范围重叠，五对里有四对的单连接 CPU 较低，五对都是双连接音频更快。现有数据支持连接数减少，尚不足以宣传稳定节省 CPU、降低延迟或省电。

| 同一套 Flow SFU | 单连接 · 同房 | 双连接 · 分房 |
| --- | ---: | ---: |
| 连接总数 | **20** | 40 |
| 音频 P50 | 0.66 ms | **0.57 ms** |
| 音频 P95 | 1.38 ms | **1.14 ms** |
| 服务端 CPU 中位数 | **14.0%** | 14.3% |
| CPU 范围 | 12.1%–15.6% | 12.8%–17.0% |

[完整五对样本](meeting-records/evidence/relay-screen.jsonl)在同一进程中用一个房间承载两路媒体，或用两个独立房间分别承载两路媒体。每对交换先后顺序，两种方案均由一个人同时发送上述 Opus 与 1280 × 720、30 fps、目标 1.2 Mbps 的预编码 VP8 动画，其他 19 人接收。每种方案收到 47,500 个音频包，所有听众的每轮采样均收到 300 个视频帧结束标记。这里只验证转发，真实解码另用 Chrome 测。房间管理开销也会随方案变化，无法拆出连接条数的独立因果效应。

[第一批数据](meeting-records/evidence/relay-screen-first.jsonl)第 7 轮耗时 11.64 秒，超过 10 秒窗口的 5% 容差，程序停止。该轮 P95 达 63.63 ms。整批单独保留，随后从头跑完整组。前六轮组成的三对里，单连接 CPU 均较低。

## 共享画面延迟

[常规切档的 6 轮时间码记录](meeting-records/evidence/tab-latency.log.txt)共读到 1,003 帧，有 0 帧未通过校验。延迟中位数 **51 ms**，P95 为 **84 ms**，最慢 316 ms。六轮接收尺寸均为 2560 × 1600。[本组帧率检查](meeting-records/evidence/tab-latency.err.txt)五轮通过，第五轮显示回调为 23.97 帧/秒，低于 24 的阈值，最长两帧间隔 283 ms。统计包含该轮全部 144 个时间码。开启逐帧读图时，解码帧率中位数 29.58，显示回调帧率中位数 28.41。规格页中的 30 帧来自共享档位，常规帧率测试不做读图。

[浏览器测试](../../frontend/test/browser/bench-share.cjs)使用同一台 Mac 上的 Chrome 160，源标签页每次绘制前把毫秒时间码写成两排互补的黑白格，加一字节校验。接收端在视频帧回调中取时并读图。两页使用同一浏览器时间基准。自动档运行 2.6 秒后切到清晰档，等 1.2 秒，采样 6 秒。汇总全部通过校验的帧。这个测量包含采集、编码、转发、解码和接收端浏览器调度，截止到显示回调，未计入物理显示器和公网。

另有[首帧后马上切档的六轮](meeting-records/evidence/tab-latency-immediate.log.txt)，前两轮只有 8.50 和 17.33 帧/秒的显示回调，[未通过帧率检查](meeting-records/evidence/tab-latency-immediate.err.txt)。全部 821 帧的中位延迟是 50 ms，P95 为 267 ms，最慢 1,134 ms。两批按不同启动时序分别报告。立即切档的用例可用 `FLOW_SHARE_LATENCY=immediate` 复现。尚未隔离启动负载、读图开销和切档时机各自的影响。

## 云会议资料与表格口径

[社区横评](https://post.smzdm.com/p/a26oqe4p/)给出腾讯会议最低 80 ms 和飞书会议约 130 ms。[另一篇测评](https://post.smzdm.com/p/anv79vp0/)也提到 80 ms。文章未提供可复核的逐次数据、计时起止点和设备环境。最低值与约数不能直接排名，也不能同上面的 SFU 收包时间相减。[V2EX 的讨论](https://v2ex.com/t/850356)涉及共享清晰度，版本较早，只用于了解用户在意什么。未找到两款桌面端同设备、同负载、同进程范围的 CPU 横评。

| 投屏项 | 采用的定义 |
| --- | --- |
| ∞ | 所列自建版本没有按套餐设置的单场分钟数上限。部署者仍可设置超时和资源限制。腾讯按三人及以上免费常规会议、不用[加时卡](https://meeting.tencent.com/support/topic/1978/index.html)计 |
| 参会人数 | 每人一台终端。Flow 选主持模式，飞书选已认证基础版。两个自建项目没有统一人数规格，用斜杠留空 |
| 共享分辨率和帧率 | 表中 Flow 和腾讯会议的 2.5K 均指 2560 × 1600，沿用[华硕](https://www.asus.com/laptops/for-gaming/tuf-gaming/asus-tuf-gaming-a16-2025/techspec/)和[联想](https://news.lenovo.com/pressroom/press-releases/tab-plus-gen-2-smarter-more-immersive-entertainment/)的屏幕规格写法。飞书公开口径为额度内 2K，额度用尽后 720p，30 fps 见 720p 流畅模式。Jitsi 使用[可配置帧率](https://github.com/jitsi/handbook/blob/master/docs/dev-guide/configuration.md)与 [30 帧设置示例](https://github.com/jitsi/jitsi-meet/issues/5977)。Talk 依赖浏览器协商，未找到统一的 30 帧规格 |
| 摄像头与字幕 | Flow 没有摄像头发布，表中留空。字幕一行比较启用方式。现有听写复用字幕模型，需闭麦并主动开始，识别结果进个人随记。正常会议的声音仍经 SFU 转发 |

## 会中切换共享画质

[腾讯会议的免费版自动与自定义画质](https://meeting.tencent.com/support/topic/2134/)公开支持最高 2560 × 1600、30 帧/秒。对标时用同一段动态材料同时统计分辨率和帧率。飞书的画质权益与流畅模式设备条件单独列。

Flow 的画质按钮只有共享开始后才会出现。[改前复现](meeting-records/evidence/tab-baseline.log.txt)从自动档进入，点击清晰、流畅后仍在采集 1920 × 1080、15 帧/秒。原因是只改了编码端，源头没有给它更多像素和帧。现在同一条已获授权的媒体轨使用 applyConstraints 重新采样，保持源比例。切换失败会保留原选择并提示。浏览器会按设备和网络调节，分辨率不够的窗口没有额外细节可恢复。

[浏览器程序](../../frontend/test/browser/bench-share.cjs)在一台 Mac 上启动 Chrome 160 和本地 Flow SFU。两个生产 SFUClient 使用各自的连接。听众先收合成声音，再看发布者共享。Chrome 用 getDisplayMedia 采集专用标签页，内容为 16 px 字和 16 个动态柱条。用浏览器参数选择受控标签页，接收页面保持可见。没有采集用户桌面。[调试记录](meeting-records/evidence/tab-before.log.txt)中曾自动聚焦到来源页，接收端已解码但页面没有呈现回调，故改用 CaptureController 保持接收页可见。

- 每种比例独立建会 6 次。先开自动档，等第一帧后预热 0.8 秒，采样约 1.8 秒。随后交替按“清晰、流畅”和“流畅、清晰”切换，两次都在同一条轨上完成。每次切换等待 1.2 秒，采样约 6 秒。首帧只归自动档，切换时的最长回调间隔单独记录。
- 呈现帧率用视频元素 requestVideoFrameCallback 的回调数除以实测时长。回调可能合并，不能代表物理显示器。解码帧率用接收端 framesDecoded 增量计算。尺寸是接收视频原生宽高，记录采样窗口出现过的所有尺寸。短窗口边界可能多计或少计一帧。发送和解码的实时读数也可以在会议网络图标下查看，静止且无新增帧时不显示。
- 自动档原先请求 15 帧，两个比例各有一轮启动期只呈现 9.99 帧/秒，低于预设的 10 帧下限，两组脚本均报错。[16∶10 记录](meeting-records/evidence/tab-1600.log.txt)和[16∶9 记录](meeting-records/evidence/tab-1440.log.txt)保留。现在自动档允许每秒采集 30 帧，维持 3.5 Mbps 发送上限、细节优先和 1080p 高度上限。清晰档适合小字，8 Mbps 上限。流畅档使用动态内容提示，4 Mbps 上限。对没有变化的屏幕不承诺持续刷新，动态场景的终端开销可能上升。
- 验收用相同阈值。每次需要保留原连接与原共享轨，在预热和采样阶段都收到音频包，回调中观察到的所有尺寸都符合该素材与档位，自动档呈现不低于 10 帧/秒，手动档不低于 24 帧/秒。阈值用于本机回归检测。录制、播放听感、跨网络和竞品未在此条件下测试。

### 结果

[16∶10 动态标签页](meeting-records/evidence/tab30-1600.log.txt)和[16∶9 动态标签页](meeting-records/evidence/tab30-1440.log.txt)共 12 次独立启动、24 次切换。全部达到本机回归阈值。下表速度为每秒帧数。首帧、取样窗口与手动切档分别计时。

| 源尺寸 | 档位 | 接收端全窗口尺寸 | 尺寸通过 | 解码中位数 | 呈现中位数 | 最低轮均呈现 | 窗口内最长帧间隔 |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| 2560 × 1600 | 清晰 | 2560 × 1600 | 6/6 | 29.99 | 29.16 | 27.83 | 100 ms |
| 2560 × 1600 | 流畅 | 1728 × 1080 | 6/6 | 29.99 | 29.58 | 28.16 | 83 ms |
| 2560 × 1440 | 清晰 | 2560 × 1440 | 6/6 | 29.99 | 29.83 | 27.99 | 83 ms |
| 2560 × 1440 | 流畅 | 1920 × 1080 | 6/6 | 30.08 | 29.83 | 28.99 | 83 ms |

自动档在开头 1.8 秒采样窗的呈现中位数从 14.98 提高到 28.04，最慢一轮从 9.99 到 11.10。两批首帧中位数分别为 378.5 和 396.5 毫秒，未见首帧改善。后一批最慢首帧 1.482 秒，切档预热时最长帧间隔 533 毫秒。两批样本量小，网络条件不能外推。完整采样窗口与预热期都收到音频包，只能证明音频有传输，不能证明没有任何听觉间断。

另测 [5 次停止、重新共享](meeting-records/evidence/tab-resume.log.txt)。停止时旧采集轨结束，排空 500 毫秒后观察 800 毫秒，5 次都没有新增解码帧，各收到 40 个音频包。重新授权选择同一来源，5 次都复用双方原连接，接收端恢复到 2560 × 1440。调用重新共享至至少 4 帧且达到原宽度的中位数为 297 毫秒。使用自动选择的本地标签页，没有计入用户考虑和选择窗口的时间。

## 换发言人时共享能否继续

[三人媒体测试](../../sfu/test/split_grants_test.go)里甲、乙都在发音频包和模拟视频包。主持模式先让甲发言、乙共享。切换为乙发言后再重放旧授权。丙在切换前后都从乙原来的共享轨收到包，切换后确认乙的声音到达，等待 150 毫秒排空在途包再检查 600 毫秒，甲的旧音轨收包数没有增加。[三轮结果](meeting-records/evidence/split-grants.log.txt)全部通过。这个用例验证选择性转发与权限，不测视频解码。

## 试验一　发言权能否真正限制音频下行

场景为 20 人汇报。即使其他 19 个客户端持续推送媒体，旁听者也应只收到获权者的音频。对照组与实验组使用同一个 Go SFU、20 个独立 Pion 客户端、相同的 20 路合成 PCMU 音频。每个发布者每 20 ms 发送 160 字节。工具的 mesh 参数代表 SFU 全转发，所有客户端仍连接 SFU。gated 只授予一个人发言权。hosted 用来观察通常的单人发布负载。

- [媒体权限](../../sfu/internal/router/policy.go)分别判断音频和共享轨。[转发循环](../../sfu/internal/router/router.go)在订阅变化之外逐包检查当前权限。旧授权、同版本冲突、切换后收包和回到自由模式由[媒体测试](../../sfu/test/floor_grant_test.go)验证。控制面尚在同步时不提前承诺已经静音。
- 在同一台 macOS arm64 机器上启动单进程测试，禁用外部 ICE 服务。全部客户端建连后预热 1 秒，再取 8 秒接收计数差。三组轮换顺序，各 3 次。每轮只统计客户端收到的 RTP 包数乘以已知载荷长度，单位 MB 为十进制。没有计算包头、重传开销、上行或公网流量。进程内 CPU 和 RSS 包含客户端。
- 20 人全转发时每个接收端最多收到另外 19 路。只有一人获权时，19 个听众各收一路，发言人不收自己的回音。最终三轮中位数为 152,002 包与 7,600 包。采样按墙钟计时，窗口边界和调度会让实收略多于或少于理想包数，不能推算投递率。380 条订阅降到 19 条，减少 95%。其意义是强制执行主持规则，代价是其他人不能同时发言。任何同样限制发布者的系统都可能获得类似收益。
- [首次记录](meeting-records/evidence/capacity.log.txt)曾有一次 49/50，未建连的是客户端 35。原压测端没有发送后续 ICE 候选。补齐首次 offer 的候选、读取接收端 RTP 并增加 gated 后重新测量。没有单因素实验能证明失败根因。[工具调整后的数据](meeting-records/evidence/capacity-v2.log.txt)与[最终路由版本数据](meeting-records/evidence/capacity-final.log.txt)分开保留。50 人用例仅验证一个人发音频。

## 早期转发验证　先听到发言，再看见共享

用 [浏览器脚本](../../frontend/test/browser/bench-share.cjs)和真实 Go SFU 通话。一个 Chrome 160 页面创建两个独立的生产 SFUClient，共用时钟。听众先以无麦模式加入，发布人持续发合成音调，收到首个音频包后开启共享。屏幕采集用固定画布替代，内容为 16 px 数字文本和移动色块。保留实际编码、转发、重协商、解码和显示。未经过控制面登录、真实桌面选择器、TURN 或公网。

[旧路由复测](meeting-records/evidence/share-old-confirm.log.txt)采用 Go overlay 仅替换路由文件。两轮发布端分别发送 112、339 帧，接收端 12 秒内都没解出首帧。发布端视频 MID 为 1，接收端的 1 已被音频使用，视频为 2。旧路径将入口连接的 RTP 扩展原样写到另一条连接。新路径在选定来源层后移除上游扩展，由下游协商过的 SSRC 标识媒体流。[回归测试](../../sfu/internal/router/continuity_test.go)还检查了序号、时间戳与载荷的保留。新路径没有把源端传输序号当作下游带宽反馈，弱网拥塞反馈仍需独立验证。

首帧时间从调用共享到接收视频首个浏览器呈现回调。首帧后预热 0.8 秒，6 秒内取解码帧差除以实际窗口。分辨率是窗口结束时视频元素的原生尺寸。maxFrameGapMs 是窗口内最长的两次视频回调间隔。两档共 12 轮最终测量，各 6 次。每轮共享前后发送端使用同一条连接，音频包持续到达。没有测主观听感。

| 流畅档降级偏好 | 重复次数 | 终点分辨率 | 解码帧率中位数 | 失败与取舍 |
| --- | ---: | --- | ---: | --- |
| [优先保帧率](meeting-records/evidence/share.log.txt) | 3 | 480 × 270 | 29.66 | 小字明显丢失 |
| [平衡](meeting-records/evidence/share-balanced.log.txt) | 3 | 480 × 270 | 14.98 | 同时牺牲了帧率与分辨率 |
| [保分辨率](meeting-records/evidence/share-resolution.log.txt)和[复测](meeting-records/evidence/share-confirm.log.txt) | 6 | 1920 × 1080 | 29.735 | 两次低于 10 fps，最低 7.83，最长帧间隔 1667 ms |

早期实验采用第三种，保留 motion 内容提示。此处都是旧版直接指定档位的画布实验，最新结果见会中切换测试。清晰档适合读字，6 轮末帧均为 2560 × 1440，解码帧率中位数约 10。流畅档仍会掉帧。画布上暗色文字像素的保留比例只用于诊断缩放，不能代表可读率。两档内容尺寸不同，码率不能直接拿来评价压缩算法。

## 复现和数据边界

先安装 frontend 及 frontend/test/e2e 的锁定依赖。运行环境需要 Go、Node、Chrome、基线提交与 Python 3。非默认浏览器路径可设置 CHROME_PATH。脚本仅使用本机测试服务。

```sh
cd sfu
go test -count=1 ./...
go test -run TestScreenContinuesWhenSpeakerChanges -count=3 -v ./test
for spec in 20-gated 20-mesh 50-hosted 20-mesh 50-hosted 20-gated 50-hosted 20-gated 20-mesh
do
  go run ./cmd/capacity -n "${spec%-*}" -mode "${spec#*-}" -dur 8s
done
cd ../frontend
FLOW_SHARE_TAB=1 FLOW_TAB_HEIGHT=1600 node test/browser/bench-share.cjs
FLOW_SHARE_TAB=1 FLOW_TAB_HEIGHT=1440 node test/browser/bench-share.cjs
FLOW_SHARE_TAB=1 FLOW_SHARE_LATENCY=1 FLOW_TAB_HEIGHT=1600 node test/browser/bench-share.cjs
FLOW_SHARE_TAB=1 FLOW_SHARE_CYCLES=1 FLOW_SHARE_RUNS=5 node test/browser/bench-share.cjs
cd ..
python3 output/flow-meeting/summarize.py
```

最后一个命令复算原画质与收包数据。转发对比及画面时间码另用 [relaybench 统计脚本](../../sfu/cmd/relaybench/README.md)复算。用 `node output/flow-meeting/render.cjs` 从投屏稿重新导出三张 PNG 和 PDF。重测时另存输出，保留原始失败。三款转发组件另有同机实测。各款完整客户端尚未做同网络实测。公网尚需对照入会至双方听懂、共享可读首帧、断网恢复、弱网下的冻结时间及接收端资源开销。

[SFU 测试与静态检查](meeting-records/evidence/relay-go.log.txt)通过。对最终版本重新编译后，又跑了[四种小规模收包检查](meeting-records/evidence/relay-smoke.jsonl)。

## 对照表的公开依据

- 腾讯会议的[免费版规模与时长](https://meeting.tencent.com/buy/?mid=web.p.ygw.gmzn)、[完整版本表](https://gome.meeting.tencent.com/buy/index.html)与[字幕权益](https://meeting.tencent.com/support/topic/1861/index.html)。免费版的字幕限时体验与持续权益分列。
- 飞书的[视频会议常见上限](https://www.feishu.cn/hc/zh-CN/articles/778360370936-视频会议常见上限)、[画质额度](https://www.feishu.cn/hc/zh-CN/articles/091508897053-视频会议付费权益说明)、[帧率与设备](https://www.feishu.cn/hc/zh-CN/articles/360049067949-实现高清流畅的音视频会议有哪些设备要求)及[会议设置](https://www.feishu.cn/hc/zh-CN/articles/360049067828-管理员进行视频会议设置)。采用国内基础免费版会议信息，以容量专页认证状态为准。
- Jitsi 的[共享帧率控制](https://github.com/jitsi/lib-jitsi-meet/blob/master/JitsiConference.ts)、[桌面共享配置](https://github.com/jitsi/jitsi-meet/blob/master/config.js)、[JVB](https://jitsi.org/jitsi-videobridge/)、[跨地域级联](https://jitsi.org/blog/bridge-cascading-is-back/)与[桥接转写](https://jitsi.github.io/handbook/docs/devops-guide/transcription/)。
- Nextcloud Talk 的[高性能后端](https://portal.nextcloud.com/article/Nextcloud-Talk/High-Performance-Backend/Requirements)、[共享连接](https://github.com/nextcloud/spreed/blob/main/src/utils/webrtc/webrtc.js)、[浏览器采集](https://github.com/nextcloud/spreed/blob/main/src/utils/webrtc/simplewebrtc/getscreenmedia.js)与[实时转录](https://docs.nextcloud.com/server/stable/admin_manual/ai/app_live_transcription.html)。
- Flow 自身的[共享档位和连接代码](../../frontend/src/utils/sfu-client.js)、[测试程序](../../sfu/cmd/capacity/main.go)及[字幕说明](../../frontend/scripts/CAPTIONS.md)。
