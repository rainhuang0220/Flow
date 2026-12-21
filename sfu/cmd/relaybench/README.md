# relaybench

在本机比较三种 SFU 转发同一段 Opus 的耗时，再用 Flow 对照语音与画面共用连接或分开传输的开销。程序只使用合成音视频，不需要会议账号。

在 Apple Silicon 或 Linux arm64 上安装 Docker、Go 1.24+、带 libopus 和 libvpx 的 FFmpeg、curl、shasum 和 Python 3。从仓库根目录运行下面的命令。

```sh
sh sfu/cmd/relaybench/run.sh
```

脚本打印本轮的独立工作目录和镜像标签。构建和下载需要联网，JVB 包在解包前校验 SHA-256。正式运行时每个样本启动一个独立容器，测试进程以普通用户身份运行，仅读取工作目录，不发布端口。Go 测试端和被测服务在同一个容器内通过 WebRTC 通信。Flow 使用 `capacity -server` 提供的测试准入和内存校验器，禁止将测试接口用于实际会议。JVB 使用 [Colibri 2](https://github.com/jitsi/jitsi-videobridge/blob/master/doc/rest-colibri2.md)，Janus 使用 [VideoRoom](https://janus.conf.meetecho.com/docs/videoroom.html)。

- `trials.sh` 依次运行 6 组音频横测和 5 对单、双连接测试。任一轮失败就停止。检查工作目录里的部分日志，重跑时另存整组，避免挑选最快的一轮。
- `probe` 使用同一单调时钟匹配发送前和接收后的 Opus 载荷。每包唯一，按每个听众第一次收到的有效包计时。音频实收低于 99%、有听众一直没收到包、10 秒窗口超时 5% 或视频结束标记偏离 300 超过 3 个时退出失败。
- CPU 取 Linux 的进程用户态与内核态时钟增量。100% 代表占满一个逻辑核。单、双连接对照使用同一服务进程，双连接使用两个独立房间，同时改变了房间数量。
- 结果保存在工作目录的 `audio.jsonl` 与 `screen.jsonl`。单独重测可在此目录运行 `sh trials.sh 工作目录 镜像标签 audio` 或 `sh trials.sh 工作目录 镜像标签 screen` 并把标准输出另存。

已有数据可以直接复算，最后一项是独立运行的 Chrome 画面时延测试。

```sh
logs=output/flow-meeting/evidence
python3 sfu/cmd/relaybench/summarize.py "$logs/relay-audio.jsonl" "$logs/relay-screen.jsonl" "$logs/tab-latency.log"
```

[测试条件、样本和结果](../../../docs/product/meeting-benchmarks.md)
