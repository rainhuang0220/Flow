# Flow 主持会议的实时转录与中英翻译

## 首次使用

主持人用 Apple 芯片 Mac 上的 Chrome 打开主持会议。点击 CC → 首次使用 → 下载 Flow 双语助手。解压后在该目录的终端执行 `/bin/zsh -f ./Flow.command`，保留终端窗口。首次联网获取运行环境和约 4.8 GB 模型。参会者无需下载。详情见[安装、配对和存储说明](MAC.md)。

助手使用 Qwen3-ASR-1.7B 的 MLX 8 位快照和 Qwen3-4B-Instruct-2507 的 MLX 4 位快照。语音输入同时提供中文与英文提示，不强制把混合语言改成一种。识别和翻译共用同一条发言记录。关闭翻译后只保留原文。模型和运行环境通过下载获得，仓库和站点不提供权重。

## 使用

主持人在桌面会议控制栏点击 CC，或进入「设置 → 通用 → 实时转录与翻译」。选「只转录原文」「原文 + 中英互译」「原文 + 中文」或「原文 + English」。自动互译把含汉字的句子译成英文，其他句子译成中文。中英混说按整句处理。想始终读中文可直接选中文。同语言的句子沿用原文。

在主持人的 Apple Silicon Mac 上运行本机程序，粘贴当次配对码。主持人勾选同意并请求全员确认。每位成员都能拒绝或撤回。旧版的普通转写同意无法用于翻译。主持人开启麦克风或授权成员发言后，本机显示临时字幕，停顿后定稿。姓名表示音轨所属参会者，共用麦克风时无法区分实际说话人。其他参会者看到的是授权提示，不接收字幕。普通自由发言会议尚不支持。

结束前点击「停止并校对逐字稿」。等 SFU 确认结束后，可直接保存原文 TXT、双语 TXT 或逐字稿 JSON。JSON 中 text 始终是原文，translation 是对应原文的机器翻译，correction 是人工修改。遇到未译出时，可以一键补译所有缺失的原文。中途停止仍保留已有结果。修改后可以点击「按校对稿重译」，原文与原译保留，校对稿译文单列为 correctedTranslation。再次编辑后旧重译自动失效。TXT 标出校对内容和未覆盖时间。纪要仅使用原文或校对稿。选择本机助手保存副本后，只有点击生成纪要才会写入文字文件，包含原文、已有译文、校对稿及重译。未选择时仅在页面中保留，需手动下载。断线、换人入会、撤回、取消会使尚未确认结束的内容失效。浏览器支持时，刷新或关闭页面前会提示确认。关闭或刷新页面不能恢复未保存的文字。

## 备用模型的手动配置

前端与 SFU 必须同时更新。会议服务可沿用原来的部署流程。本机程序不在会议服务器运行。需要 Python 3.12 和支持 Metal 的 Apple Silicon，其他平台尚未验证。开发者可另行选择以下已准备好的旧版模型，软件仓库不分发权重。使用或分发前应核对相应模型许可和适用地区，尤其是 [腾讯 HY 社区许可](https://huggingface.co/tencent/HY-MT1.5-1.8B/blob/main/License.txt)。

| 模型包子目录 | 依据 |
| --- | --- |
| sense | [iic/SenseVoiceSmall](https://modelscope.cn/models/iic/SenseVoiceSmall)，使用 FunASR ONNX 量化文件、特征配置和分词文件 |
| vad | [sherpa-onnx 提供的 Silero VAD](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx) |
| hy | [HY-MT1.5-1.8B MLX 4bit 固定快照](https://huggingface.co/mlx-community/HY-MT1.5-1.8B-4bit/tree/f6911967a04cfbeb2246a164fe1af5da2cc093ad) |
| qwen | [Qwen2.5-1.5B-Instruct](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct/tree/989aa7980e4cf806f80c7fef2b1adb7bc71aa306)，仅供文字纪要 |

在仓库根目录运行。将 models 下的四个同名目录指向本地可信快照。复制工具只取清单内的文件，建包和启动时分别核对 SHA-256。请保留已有模型包，使用新的输出目录。

```bash
python3.12 -m venv .venv-live
source .venv-live/bin/activate
pip install -r tools/meeting-transcript/requirements-live.txt
python tools/meeting-transcript/build_live_pack.py --source ./models --out "$HOME/.flow/live"
python tools/meeting-transcript/serve_notes.py --live --pack "$HOME/.flow/live" --origin http://127.0.0.1:3000
```

origin 必须与浏览器地址栏中的协议、主机和端口一致，线上站点使用 HTTPS。程序只监听 127.0.0.1 上的随机端口，配对码随进程失效。浏览器可能要求允许访问本机应用或本地网络。不要把配对码放在链接、日志或共享屏幕里。翻译模式不回退到外部 API。启动时若提示缺少模型文件或摘要不符，应更换为经过核对的完整快照。旧版 MOSS 模式继续使用原命令。

## 实现和验证

同一个已授权音轨只生成一份定稿。页面按 16 kHz 音频时钟处理，约 0.8 秒开始预览，每约 0.56 秒更新一次。两次预览中一致的前缀可先翻译，中文按字、英文按完整词比较。停顿约 0.72 秒切句，从第 5 秒起结合最近四秒的环境音量寻找短停顿，超过 9 秒放宽停顿要求，连续 12 秒强制切分并提示核对。时间戳对应音频窗口，不表示单词级对齐。临时字幕不会写入最终文本。

默认助手直接保留 Qwen3-ASR 的标点。备用 SenseVoice 模式会尝试从同一段声音的另一遍结果中取回标点。核对文字时保留口述数额和币种。翻译时对缺少停顿的金额、审批条件和变更时间补分隔符，处理仅作用于译文输入。自动提示涵盖部分数字、币种、否定、待批条件和日期关系。机器译文可能自行添加币种，或错误地把建议理解为决定。请结合原文核对。

弱音、重叠发言、专名、数字及前后条件仍可能识别或翻译错误。提示只作辅助。未检测到语音的窗口仍保留时间范围。原文和翻译使用独立的本机推理队列，临时结果可以合并，定稿按顺序提交。积压超过 90 秒或 128 个音频请求会标记缺段。点击停止后，若连续 12 秒没有完成一段语音或总计超过 90 秒，剩余音频会标明缺段。若上一次推理仍占用模型，页面在同一个请求期限内短暂等待。翻译预览最长 8 秒，定稿最长 16 秒。会议中超时的译文可排到队尾再尝试一次。最多暂存 24 个待译定稿，转写完成后，若连续 8 秒没有译出一段或累计等待 60 秒，则停止等待剩余翻译。过载或超时保留原文并标出未译出。授权撤销后抛弃缓存和迟到结果，已开始的模型计算可能短暂继续。没有持久录音或会后补录。

参考了 [Sokuji 分句处理](https://github.com/kizuna-ai-lab/sokuji/blob/720e0542bb5147ecfb0ad6ea4d6ee129f594ab0e/src/lib/segmentation/sentenceCut.ts)、[LiveSub 增量翻译](https://github.com/nexustar/livesub/blob/d87c102aff2e70da776b1fcb8f358fa3ebeb7002/src/pipeline.ts) 和 [realtime-translator 的离线字幕接口](https://github.com/baijunjie/realtime-translator/blob/fa2ab2de94145389448e729551a26dc866cf1282/apps/web/src/asr/web-asr.ts)。Flow 继续使用原有的逐人授权、音轨身份和发言权确认。

```bash
(cd frontend && node --test test/local-notes.test.mjs test/live-captions.test.mjs && npm run build)
(cd sfu && go test -race ./...)
(cd tools/meeting-transcript && python -m unittest discover)
```

回滚时先等正在使用的会议结束，恢复同一版本的前端、SFU 和本机程序。如果只希望关闭实时模式，主持人可使用原有的非 --live 启动方式和原文转写选项。无需变更会议数据库。


### 复测原文

在获得授权的测试会议中播放完整录音，停止后导出逐字稿 JSON。人工稿整理为 JSON 数组，每项包含以秒计的 start 和原话 text。按起始时间合并所有说话人，重叠发言仍计入参考。以下命令只读取识别原文，不读人工校对或机器译文。程序检查导出时间轴连续，按原稿计算编辑距离。英文使用 wer，中文使用 cer。长文件可选装 rapidfuzz 加速。

```sh
python3.12 tools/meeting-transcript/evaluate.py wer reference.json Flow-逐字稿.json
```

时间轴连续并不代表每个词都识别成功。未转写时长涵盖安静、未能确认音轨和识别失败的窗口，译文条数只表示覆盖，需另行核对语义。录音和原稿请保留在测试环境。

[查看整场会议与短句的对照结果](EVALUATION.md)
