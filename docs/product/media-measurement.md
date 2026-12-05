# 压测测量口径（`sfu/cmd/loadtest`）

本文记录负载测试工具如何统计投递率、它的内存代价与适用范围，以及哪些结论有实测支撑。
它只描述测量工具本身，不涉及转发策略。

## 1. 修的是什么

F7：`loadtest` 用 16 位 RTP 序号确定发送窗口并去重。16 位序号每 65536 个包重复一次，
窗口一旦跨过一个周期，一个全新包和「已经计过的包」在接收端就变得无法区分。

原始实现的行为（确定性复现，见 §6）：

| 场景 | 应得 | 修复前实际 |
| --- | --- | --- |
| 70,000 个无丢失顺序包 | 70,000 / 0 重复 / 100% | 65,536 / 4,464 重复 / **93.62%** |
| 200,000 个包（约 3 个周期） | 200,000 / 0 | 65,536 / 134,464 |
| 窗口前发出的包在窗口内到达 | 计入 pre-window | 被计成窗口内的重复包 |
| 70,000 个包、每 7 个丢 1 个 | 60,000 / 0 | 56,812 / 3,188 假重复 |

假丢包会让人去优化并不存在的转发问题，所以这属于测量工具的缺陷，不影响生产 RTP。

### 1.1 第二轮：初始乱序被误判为迟到

源码复核发现第二个边界：滑动位图第一次收到包时，把下界锚在**这个包本身**（`base = ext`）。
订阅者看到的第一个包不一定是它会收到的最小序号——先到 102、随后才到 100 和 101 时，
100 和 101 仍在 `dedupeSpan` 之内，却会被判成 `too late`，从而让一次本来干净的运行判 FAIL。

修法是把下界锚在首次观测值**下方整整一个 span**，并在 uint64 零点处截断，
避免 `ext - (span-1)` 下溢（见 §6.5）。

## 2. 方案：负载里的测量标签

每个合成 RTP 包的负载头部带一个 16 字节标签：

```
偏移  0..3   魔数 "FLTM"
偏移  4..7   发布者客户端序号（uint32，大端）
偏移  8..15  该发布者自启动以来的包序号（uint64，大端）
```

接收端只信任同时满足三条的标签：

1. 魔数正确；
2. 标签里的发布者就是这条 track 的发布者（否则计入 `rejected wrong pub`）；
3. 标签序号的低 16 位等于 RTP 头里的序号，并且不超过发布者当前已发的最大序号
   （否则计入 `rejected corrupt`）。

任何一条不满足都不进入投递率，并且**让本次运行判 FAIL**——测量工具宁可失败，也不给出一个
看起来正常但不可信的数字。

### 为什么不只用扩展序号（回绕计数器）

接收端自己维护回绕计数器（RFC 3550 A.1）需要一个锚点：接收端看到的第一个包，未必是发布者
发出的第一个包，两套坐标差一个未知常数。用发布者的计数器做锚点可以让它在 65536 个包以内
无歧义，但超过之后仍会**静默**选错周期——正好是这次要消灭的失败模式。

标签没有这个歧义：它是包自身携带的事实，可以三重校验。代价是依赖「SFU 原样转发 RTP 负载」。
这一点已核实：`internal/router/router.go` 的 `forwardLayerLoop` 整包转发，
pion 的 `TrackLocalStaticRTP.writeRTP` 只改写 SSRC 与 PayloadType，序号、时间戳和负载字节都不动。

如果将来 SFU 开始转码或重新分包，标签会失效，工具会报 `rejected corrupt` 并失败，
而不是悄悄算错。这是刻意的取舍。

### 标签负载不是音频

压测发的是 160 字节的 PCMU 静音帧，标签占用它的前 16 字节。这个负载**不是可解码的音频**，
接收端也从不解码它——`loadtest` 只统计 RTP 包有没有到达，不听声音。

因此本工具测量的是**合成 RTP 包的投递**，不是音频质量：它无法说明音质、延迟听感、回声、
抖动缓冲表现，或任何「听起来怎么样」的问题。要回答那些问题，需要真实音频源、真实编解码和
真实网络损伤，不在本工具的范围内。把它当成音频质量验收是误用。

## 3. 窗口口径：分子和分母同源

- 分母 `sent`：发布者在窗口内**成功写出**的包数。
- 分子 `inWindow`：收到的、序号落在窗口内、且只计一次的包数。
- 窗口 `[lo, hi]` 是 64 位包序号区间，由发布者在窗口内写出的第一个和最后一个包确定。

顺序上的三条保证：

1. **先登记再写包。** 发布者在 `WriteRTP` 之前把序号登记进窗口。进程内转发可能在
   `WriteRTP` 返回之前就把包送到接收端，否则接收端会看到一个还不在窗口里的包。
2. **窗口先冻结再排空。** 测量结束时先停发布（`hi` 从此不变），再排空 500 ms，
   然后才关测量开关。排空期间到达的包照常计入。
3. **关闭之后不再计数。** 排空 500 ms 之后仍在途中的包不会被计入——这只会让投递率偏低，
   不会让它偏高。
4. **窗口内发送失败即不可信。** 分母只数成功写出的包，而窗口区间登记的是「登记过」的序号：
   一次返回错误的 `WriteRTP`，它的序号仍在 `[lo, hi]` 内，却不在分母里，
   而且它可能已经到达了部分订阅者（pion 可能写成功一部分 binding 后再返回错误）。
   此时分子和分母不再描述同一批包，所以只要窗口内出现任何一次发送失败，
   工具就打印 `send failures` 并判 FAIL，明确声明这不是一个可读的投递率——不猜。

## 4. 内存与测量范围

去重不再用逐包 map，而是每个（订阅者, 发布者）一对一个**固定大小**的滑动位图，
覆盖最近 `dedupeSpan` 个包（`-dedupe`，默认 16384）。

| 项 | 值 |
| --- | --- |
| 每对内存 | 实际分配 `dedupeWords(span) × 8` 字节；默认 16384 → 2,048 字节 |
| 12 客户端（132 对） | 约 264 KiB |
| 20 客户端（380 对） | 约 760 KiB |
| 随测量时长增长 | **否** |
| 测量时长上限 | 无（包序号是 uint64） |

也就是说：**测量范围不受限，受限的是迟到容忍度。**

### 报告的容量必须等于实际分配

`-dedupe` 不是 64 的整数倍时，位图向上取整到整字。报告同时打印**请求值**和**实际分配值**：
`-dedupe 1000` 实际分配 1024 位、128 字节/对。修复前报告写的是 `span/8` = 125 字节/对，
比真实占用少报一个字（见 §6.6）。

### `-dedupe` 的取值范围

`-dedupe` 限制在 64 到 16,777,216（2^24）个包之间：

- 下限 64 保证位图至少一个字宽；
- 上限是因为 `dedupeWords` 在 2^64 附近会回绕成 0，那会分配一个**空位图**并在第一个包上
  越界 panic（见 §6.6）；同时 2^24 个包在 20 ms 间隔下已是约 3.9 天历史、每对 2 MiB，
  再大只是没有测量价值的内存。

## 5. 明确限制

- **迟到超过 `dedupeSpan` 个包的包无法归类。** 默认 16384 个包在 20 ms 间隔下约 328 秒。
  这类包计入 `excluded too late`，不进入分子，并且让运行判 FAIL——不猜。
- **排空 500 ms 之后才到的包不计入**（只会低估，不会高估）。
- **依赖 SFU 原样转发负载**（见 §2）。
- **窗口内任何一次发送失败都让运行判 FAIL**（见 §3）。
- **本工具不测量音频质量**（见 §2）：它只数合成 RTP 包有没有到达。
- **标签只对合成静音负载有意义。** 压测发的本来就是静音，标签不改变任何媒体行为。

## 6. 证据

全部在 `feat/loadtest-accuracy` 工作树内完成，工具链 go1.25.7 darwin/arm64。
第一轮用 `GOPROXY=off`（依赖已在本地缓存），第二轮用 `GOPROXY=https://goproxy.cn,direct`。

### 6.1 确定性单元测试（修复前失败）

命令：`go test -count=1 -run 'TestShortWindow|TestWindowSpanning|TestWindowLonger|TestReorder|TestPreWindow|TestDeterministic|TestPublishersWith|TestConcurrent' ./cmd/loadtest/`
退出码 **1**：

```
--- FAIL: TestWindowLongerThanOneSequenceCycle (0.00s)
    window_repro_test.go:108: 70k packets: inWindow=65536 dupes=4464 preWindow=0, want 70000/0/0
    window_repro_test.go:111: 70k packets rate = 93.62% ok=true, want 100%/true
--- FAIL: TestWindowSpanningManySequenceCycles (0.01s)
    window_repro_test.go:122: 200k packets: inWindow=65536 dupes=134464 preWindow=0, want 200000/0/0
--- FAIL: TestPreWindowPacketsAreNotCounted (0.00s)
    window_repro_test.go:169: pre-window: inWindow=5001 dupes=1 preWindow=1, want 5001/0/2
--- FAIL: TestDeterministicLossOverManyCycles (0.00s)
    window_repro_test.go:180: deterministic loss: inWindow=56812 dupes=3188 preWindow=0, want 60000/0/0
FAIL	github.com/txhy/sfu/cmd/loadtest	2.984s
```

短窗口、单次回绕、回绕附近乱序与重复、多发布者、并发收发这五个场景在修复前就通过，
它们是防止修复退化的护栏。

### 6.2 同一组测试（修复后通过）

命令：`go test -count=1 -v -race ./cmd/loadtest/`
退出码 **0**，14 个测试全部 PASS，无数据竞争报告。

### 6.3 真实 WebRTC 负载测试

进程内自举 SFU，真实 pion 客户端走完整信令与 RTP 转发。

| 运行 | 命令 | 退出码 | 结果 |
| --- | --- | --- | --- |
| 修复前（仅重构） | `go run ./cmd/loadtest -n 6 -dur 8` | 0 | 100.00%，pre-window 5 |
| 修复后 | `go run ./cmd/loadtest -n 6 -dur 8` | 0 | 100.00%，pre-window 0，corrupt 0，wrong pub 0，too late 0 |
| 修复后 + race | `go run -race ./cmd/loadtest -n 4 -dur 10` | 0 | 100.00%，无 `DATA RACE` 报告 |
| 修复后跨回绕 | `go run ./cmd/loadtest -n 3 -dur 1400` | 0 | 100.00%，见 §6.4 |
| 修复前跨回绕 | 同上，代码为 `4fdd8a6` | **1** | **93.62%**，见 §6.4 |

标签在真实 SFU 路径上原样到达（`rejected corrupt` 为 0）。

### 6.4 跨真实序号回绕的长时运行

这是唯一一组真实路径上的修复前后对照。两条命令相同，只是代码不同：

```
go run ./cmd/loadtest -n 3 -dur 1400
```

3 个客户端、1400 秒，每个发布者发出约 70,000 个包，**超过 65536**，因此窗口跨过了真实的
16 位序号回绕。两条运行先后执行，中途不启动其他负载，避免互相干扰。

| | 修复前（`4fdd8a6`） | 修复后（`b6b1905`） |
| --- | --- | --- |
| 退出码 | **1** | **0** |
| total sent | 209,998 | 209,994 |
| total expected | 419,996 | 419,988 |
| total recv | 393,216 | 419,988 |
| 投递率 | **93.62%** | **100.00%** |
| excluded duplicates | **26,780** | 0 |
| excluded too late | — | 0 |
| rejected corrupt / wrong pub | — | 0 / 0 |
| 去重内存 | 逐包 map，随包数增长 | 12,288 字节（6 对 × 2,048） |
| goroutine 稳态 → 结束 | 203 → 2 | 203 → 2 |
| result | FAIL | PASS |

修复前每个发布者只能计到 131,072 = 2 个订阅者 × 65,536 个不同序号，
多出来的 26,780 个包被记成重复包——这正是 F7 报告里的 93.62%。

内存不随测量时长变化：1400 秒的运行和 8 秒的运行，每对都是 2,048 字节。

### 6.5 第二轮 RED：初始乱序（修复前）

命令：`go test -count=1 -run 'TestBitmap|TestMeterCounts|TestPacketsBehind' -v ./cmd/loadtest/`
退出码 **1**：

```
--- FAIL: TestBitmapInitialOutOfOrder (0.00s)
    window_test.go:166: mark(100) = seen false late true, want a new index
    window_test.go:166: mark(101) = seen false late true, want a new index
--- FAIL: TestBitmapLowerBoundNearZero (0.00s)
    window_test.go:179: base = 5, want 0: the lower bound wrapped around
--- FAIL: TestBitmapLateBoundaryFromFirstObservation (0.00s)
    window_test.go:200: mark(745) = seen false late true, want a new index
--- FAIL: TestBitmapDuplicatesAfterInitialOutOfOrder (0.00s)
    window_test.go:214: mark(100) = seen false late true, want a duplicate
    window_test.go:214: mark(101) = seen false late true, want a duplicate
--- FAIL: TestBitmapSlidesAfterInitialOutOfOrder (0.00s)
    window_test.go:226: mark(100) = seen false late true, want a new index
--- FAIL: TestMeterCountsPacketsArrivingBeforeTheFirstObserved (0.00s)
    window_test.go:266: inWindow = 98, want 100
    window_test.go:269: tooLate = 2, want 0: an in-window packet was called too late
FAIL	github.com/txhy/sfu/cmd/loadtest	0.501s
```

`TestPacketsBehindTheSpanAreNotCounted` 在修复前就通过——它是防止修复把真迟到放宽的护栏。
另做过一次变异检查：去掉 `initialBase` 的零点截断后，`base` 变成 2^64−250，
`TestBitmapLowerBoundNearZero`、`TestBitmapInitialOutOfOrder`、
`TestBitmapDuplicatesAfterInitialOutOfOrder` 三个测试失败，说明截断是被测试钉住的。

### 6.6 第二轮 RED：容量报告与 span 上界（修复前）

命令：`go test -count=1 -run 'TestDedupe|TestHugeSpan' -v ./cmd/loadtest/`
退出码 **1**：

```
--- FAIL: TestDedupeCapacityMatchesAllocation (0.00s)
    span_test.go:14: span 100: 16 bytes allocated, the report quotes 12
    span_test.go:14: span 1000: 128 bytes allocated, the report quotes 125
    span_test.go:24: dedupeBytes(100) = 12, want 16: span/8 under-reports by a word
--- FAIL: TestHugeSpanWouldAllocateNothing (0.00s)
    span_test.go:33: a span that allocates nothing was accepted
--- FAIL: TestDedupeSpanBounds (0.00s)
    span_test.go:51: span 16777217 was accepted
    span_test.go:51: span 18446744073709551615 was accepted
FAIL	github.com/txhy/sfu/cmd/loadtest	0.501s
```

配套的一次性复现（已删除，不在提交里）展示了上界缺失的真实后果：
`-dedupe 18446744073709551615` 通过了当时的参数检查，分配 0 个字，
第一个包就 `index out of range [0] with length 0` panic。

修复后参数检查在启动时拦截：

```
$ go run ./cmd/loadtest -dedupe 18446744073709551615
-dedupe must be between 64 and 16777216 packets
（退出码 2）
```

### 6.7 第二轮 RED：发送失败仍被判可信（修复前）

命令：`go test -count=1 -run 'TestSendFailure|TestArmedButUnwritten' -v ./cmd/loadtest/`
退出码 **1**：

```
--- FAIL: TestSendFailureInvalidatesTheRun (0.00s)
    window_test.go:305: a run with a failed in-window write was called trustworthy
FAIL	github.com/txhy/sfu/cmd/loadtest	0.596s
```

`TestArmedButUnwrittenIndexStaysInsideTheWindow` 在修复前后都通过：它记录的是设计事实
（登记过但没写成功的序号仍在窗口内），用来说明为什么发送失败必须让运行判不可信。

### 6.8 第二轮 GREEN：全量 `-race`

命令：`go test -count=1 -race -v ./cmd/loadtest/`
退出码 **0**，26 个测试全部 PASS（0 个 FAIL），无 `DATA RACE` 报告。
第一轮的 14 个测试全部保留。

### 6.9 第二轮真实 WebRTC 回归

进程内自举 SFU，6 客户端、8 秒。没有重复第一轮那两条 1400 秒的实验。

| 运行 | 命令 | 退出码 | 结果 |
| --- | --- | --- | --- |
| 默认 span | `go run ./cmd/loadtest -n 6 -dur 8` | 0 | 100.00%，30/30 对，send failures 0，too late 0，corrupt 0，wrong pub 0 |
| 非 64 整数倍 span | `go run ./cmd/loadtest -n 6 -dur 8 -dedupe 1000` | 0 | 100.00%，报告 `1000 packets/pair requested, 1024 allocated … 128 bytes/pair` |

第二条运行确认报告的容量与实际分配一致（修复前同样参数会打印 125 字节/对）。

## 7. 未验证事项

- **没有做长时间会议验收。** §6.4 证明的是「测量本身跨过回绕仍然准确」，
  不是「长时间会议的资源会释放」。goroutine 203 → 2 是进程内自举在 23 分钟后的读数，
  23 分钟不等于一场长会议，也不代表生产拓扑。
- **没有弱网、丢包注入或跨网数据。** §6.1 的丢包是确定性模拟，不是网络损伤。
  「弱网下是否可懂」「音频是否被画面挤掉」仍然没有数据，
  仍以 `docs/product/media-engineering.md` 的边界为准。
- **未对外部 SFU 实例（`-port`）运行**，全部为进程内自举。
- **未在 Linux/amd64 上运行。**
- **未验证标签在转码/重新分包的 SFU 上的行为。** 本仓库的 SFU 原样转发负载（§2），
  但如果将来引入转码，标签会失效并让运行判 FAIL；这条路径没有实测。
- **未在真实路径上触发过窗口内发送失败。** §6.7 钉住的是判定逻辑和计数接线，
  `send failures` 计数器本身没有在真实运行中变成非零（§6.9 两条运行都是 0）。
- **未验证 `-dedupe` 超过 2^24 的行为**，该范围现在在启动时被拒绝（§6.6）。
