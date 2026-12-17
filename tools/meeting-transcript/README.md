# 会议逐字稿与本地纪要

支持在主持会议中保留中英文原文并同步翻译，见[实时转录与中英翻译](LIVE.md)。下文的 MOSS 长分段参数仅适用于原有非实时模式。

## 先有逐字稿，后生成纪要

已有文字时，无需加入会议、启用麦克风或运行会议服务器。使用安装了 PyTorch 与 Transformers 的本地 Python 3.12 环境和已准备好的 Qwen 权重。以下命令在仓库根目录执行。

```bash
python tools/meeting-transcript/text_minutes.py 原始逐字稿.json --qwen /path/to/Qwen2.5-1.5B-Instruct --out 纪要.json
```

输入可为会议页保存的逐字稿 JSON、含原始 rows 的会议报告、每行一条转写记录的 JSONL 或每行一句的 UTF-8 TXT。请不要把含 AI 概述的合并 TXT 当作原文。输入上限 8 MiB，每条最多 4096 字符。使用新输出文件名。仅在授权范围内使用和保留文字。

输出的 text 是识别原文，correction 是用户输入的订正，reading 是整理标点后的阅读文本。highlights 和 index 是指向原句的编号。草稿仅供复核。缺字和容易误解的金额、姓名不能靠模型猜回。导入文本本身不能证明音轨身份。

## 主持式会议内试用

需要同版本 Spring、SFU、前端与本地程序。默认关闭。旧客户端无法同意，不能开启全员转写。普通会议不显示此入口。网页和原生安装包均没有内置权重。

1. 主持人的电脑使用已安装 Python 3.12、torch、transformers 及 moss-transcribe-diarize 的环境。实测版本分别为 2.15.0、5.27.0 及 0.1.0。MOSS 会执行模型附带代码。仅使用可信来源。
2. 用已经下载的模型构建本地模型目录。默认目录为用户主目录下的 .flow/models。工具按本仓库 model_files.json 检查每个文件，拒绝覆盖旧目录。指定 --pack 可改位置。校验说明和测试版本一致，不能证明上游来源。也可以在 serve_notes.py 显式传入 --moss 和 --qwen 使用其他已信任的目录，此模式不执行固定版本校验。
3. 将下方地址换成网页实际来源，使用 HTTPS 或本机开发地址。程序仅监听 127.0.0.1，配对码只在本轮启动有效。请勿转发。模型推理不依赖外部 API，实时通话仍使用原有服务。

```bash
python tools/meeting-transcript/model_pack.py --moss /path/to/MOSS-Transcribe-Diarize --qwen /path/to/Qwen2.5-1.5B-Instruct
python tools/meeting-transcript/serve_notes.py --origin http://127.0.0.1:3000
```

4. 事先说明用途、范围和保留期限。房主在会议设置的通用页配对并请求同意。其他人通过会中提示同意或拒绝。全体当前连接确认后才开始。参加者在转写结束前可以撤回，主持人可以取消。换连接、成员变化、离会或页面卸载均会使进行中的转写失效。网络异常时通知可能延迟，客户端检查授权心跳，服务器再次核对结束请求。撤回与停止同时发生时按 SFU 接收顺序判定。SFU 确认结束后无法远程撤销已授权文字。
5. 点击停止并校对逐字稿。可以单独下载 JSON 后离开。也可以修改错字，再点击用校对稿生成纪要。结果支持原文跳转与 TXT 下载。可选的自动存档需要启动时指定 --output-dir 指向已有私有目录且在页面勾选。只在选择生成纪要时提交存档，清空页面不删除已保存的文件。离开前请确认下载完成。

### 数据与限制

- 本机采用 AudioWorklet 和 16 kHz 单声道 PCM。按独立发言音轨在内存中短暂缓冲。达到 20 秒后优先在低电平间隔处切分，27 秒仍无间隔会强制分段并标记人工复核。每个片段单独发送给本机 /transcribe，复用本机识别器。此路径不写 WAV，不把录音或逐字稿交给会议服务器。常规通话媒体仍经 SFU 转发。
- 会议总时长及总段数不再受旧 10 分钟和 512 段限制。本机待处理音频最多 90 秒或 128 段，超出会留下显式缺段。单次解码达到生成上限或来源校验失败也标记缺段。系统休眠、断线、过载和真实噪声下完整性未获保证。已开始的本机计算可能在撤回后短暂继续，取消后不采用结果。不能保证操作系统交换文件或浏览器副本立即擦除。
- 使用参会记录、已生效的发言权与实际轨道进行核对。一个话筒旁的多个人不能由此区分。旧的文件工具和历史录音包检查继续保留原有限制。
- /proofread 和 /minutes 接收文字与来源信息。保留原文并规范部分标点，词表与全文同词只能提示部分疑点。长文按组提取并再次选取，发现更正或疑点时提供上下文，可能放弃整场概述。任务、决议和问句索引只用于查找原话。当前使用 Qwen 基座，experiment 中的微调权重不会自动生效。

## 独立命令行

`cli.py` 处理已有音频或文本，不会打开麦克风。下面的命令行日志、恢复与订正功能仅作用于独立文件，页面的 JSON 副本不是可续写的日志。

版本 `0.1.0`。日志和命令行只用 Python 标准库，随仓库 MIT License（Copyright (c) 2026 Flow）。

`transcribe` 是唯一会启动子进程的命令。调用方必须同时给出解释器、本地模型目录和同意记录的 actor。取消文件在启动时已经存在，则退出码为 3，不创建日志。子进程限制 1 到 3 个线程，驻留达到 8 GiB 时只终止这个子进程。可用磁盘少于 80 GiB 时不加载模型。

## 日志命令

在仓库根目录执行。脚本所在目录会进入 `sys.path`，不需要安装。

```bash
python3 tools/meeting-transcript/cli.py init --journal meeting.jsonl --source synthetic-zh-meeting-v1
python3 tools/meeting-transcript/cli.py grant --journal meeting.jsonl --actor 主持人-林
python3 tools/meeting-transcript/cli.py append --journal meeting.jsonl --id seg-01 --start-ms 0 --end-ms 3800 --speaker 林澈 --text "今晚只对三件事。预算不是 12 万。"
python3 tools/meeting-transcript/cli.py export --journal meeting.jsonl --transcript transcript.jsonl --text export.txt
```

`transcript.jsonl` 按写入顺序，每行有 `id`、`startMs`、`endMs`、`speaker`、`text`、`kind`。`kind` 为 `gap` 时正文含「缺段」。`export.txt` 是同一批行按时间排列的制表符文本，字段顺序与日志库一致。重叠的行都保留。相同 `id` 且内容相同不会再写一行。

分轨规格把每段说话人设成该轨的 `label`。混音规格里空的 `speaker` 写成 `未标注-{id}`，不沿用上一段的人。调用方显式写下的标签会原样保留。

```bash
python3 tools/meeting-transcript/cli.py tracks --journal meeting.jsonl --spec tracks.json
python3 tools/meeting-transcript/cli.py mix --journal meeting.jsonl --spec mix.json
python3 tools/meeting-transcript/cli.py cover --journal meeting.jsonl --duration-ms 10000
python3 tools/meeting-transcript/cli.py revoke --journal meeting.jsonl --actor 主持人-林
```

完整日志可继续追加。若最后一行断写，打开日志时保存整份原件 `meeting.jsonl.original` 和未完成的字节 `meeting.jsonl.partial`。导出仍能取回所有已提交的行。撤回记录若只缺最后的换行，工具直接封存日志，此后无法恢复记录。

若原来正在记录，且无法确认最后一行的含义，工具会先写入 `meeting.jsonl.suspended` 暂停记录。请重新确认同意，再由原授权人运行 `grant`。执行 `revoke` 可永久停止。请保留整个会议目录，避免单独移动或改名日志导致暂停标记丢失。工具仅适用于本地单写者，actor 只是记录的姓名，不能验证身份。

导出和转写输出不得占用本日志的 `.original`、`.partial`、带摘要的恢复副本或 `.suspended`，包括指向它们的链接。普通 `export` 先完成断写恢复，再检查两个输出目标。若目标冲突，恢复结果会保留，两个输出都不会写入。

未同意就 `append`，退出码为 1，文件保持原样。

## 离线转写

`infer_moss.py` 只在 `transcribe` 里由调用方指定的解释器执行。它需要本机已经安装的 PyTorch、Transformers，以及 Apache-2.0 的 `moss-transcribe-diarize`。权重用本地目录，`local_files_only`，不在这条命令里下载。MOSS-Transcribe-Diarize 权重的研究记录许可是 Apache-2.0。模型输出的说话人编号只对这一条音频有效。

每次转写使用一个新目录，避免覆盖另一场会议的文件。请只处理已获授权的音频。转写结果、推理输出和日志可能包含原话，请按会议记录保管。取消会阻止后续写入逐字稿，已经生成的模型文件会保留。

日常转写省略 `--reference-text`。输出中的 `evaluation` 为 `unscored`，字符错误率和编辑距离留空。只有拿到独立校对的参考文本才可评测。下面的评测示例保留原门槛，CER 大于 0.50、没有分段或模型进程失败时返回非零。逐字稿与摘要分别保存。

```bash
python3 tools/meeting-transcript/cli.py transcribe \
  --journal run-01/meeting.jsonl \
  --audio sample.wav \
  --reference-text "预算不是 12 万。" \
  --python /path/to/python \
  --model-dir /path/to/moss \
  --actor 主持人-林 \
  --source synthetic-t2-v1 \
  --threads 3 \
  --transcript run-01/transcript.jsonl \
  --text run-01/export.txt \
  --result run-01/result.json
```

模型输出解析失败、触达生成上限、某句话没有时间戳或时间超过录音长度时，保留原始模型输出供复查，不写正式逐字稿。自动标注的「转写缺段」只表示时间戳没有覆盖这段音频。它可能包含声音，不能据此判断静音或录音丢失。可查看 `unaligned_ms` 了解未标注时长。

进程跑起来之后如果 `--cancel-file` 出现，命令终止该子进程并不把在途假设写入日志。

## 测试

```bash
PYTHONPATH=tools/meeting-transcript python3 -m unittest test_offline_cli test_record journal.test_journal -v
```

`test_record` 不加载模型。模型是否可用要看一次真实的 `transcribe` 退出码、CER 和驻留，不能用这组单测代替。

## 核对逐字稿和勘误

录完并封存日志后，保留识别的原话，把订正写到单独的文件。下例延续前面的会议与段号。

```bash
python3 tools/meeting-transcript/cli.py offline-export --journal meeting.jsonl --out original.txt
python3 tools/meeting-transcript/cli.py errata-add --journal meeting.jsonl --errata notes.jsonl --id seg-01 --actor 周宁 --note "预算尚未确定，请勿作为决议。"
python3 tools/meeting-transcript/cli.py errata-view --journal meeting.jsonl --errata notes.jsonl --out reviewed.txt
python3 tools/meeting-transcript/cli.py errata-verify --journal meeting.jsonl --errata notes.jsonl --view reviewed.txt
```

原始导出只显示原话。勘误视图同时保留原话和订正。两种导出都只读日志，遇到断写会拒绝导出，不触发恢复。每份勘误文件限一位校对人，每段只允许一条不同的订正。改订时另存新版本，保留已有文件。

勘误视图使用 FLOW_OFFLINE_EXPORT 2，旧实验格式需从来源重新生成。引用段落时保存该段的 evidence、整份日志和勘误文件各自的 SHA-256。单看段号、原话或视图里的哈希无法确认版本。核对命令从指定的两份来源重建视图，逐字节一致才返回 0 并打印两个哈希。它不能识别签署人，也不能发现未提供的更新版本。日志变更后原勘误不能直接套用。请保留原始文件并重新校对。

## 主持模式的离线发言人归属实验

给现有的 `transcribe` 命令加上 `--speaker-map speakers.json`。省略时保留模型的匿名编号。该文件由可信的录音端提供，目前会议页没有生成它。示例中的哈希需替换为整份 WAV 的 SHA-256，`source` 必须和命令行的会议来源一致。

```json
{
  "source": "synthetic-zh-meeting-v1",
  "audioSha256": "<sha256>",
  "turns": [
    {"startMs":0,"endMs":3800,"peerId":"p1","participantId":17,"displayName":"林澈","floorGen":1,"floorParticipantId":17},
    {"startMs":4100,"endMs":7200,"peerId":"p2","participantId":23,"displayName":"周宁","floorGen":2,"floorParticipantId":23}
  ]
}
```

每段用录音文件的 PCM 时间，左闭右开，按顺序且不重叠。仅提交已确认来自单一麦克风轨的区间，剔除混音、共享音频和时钟误差区间。`peerId` 和 `participantId` 取自该轨在采集时的发布连接和参会身份。另行记录已生效的发言权代际与持有人，无人持权填 null。不能用举手、收到通知或音频包抵达的时刻推算采集时刻。只凭持权记录无法创建此文件。

整句落在同一来源区间且身份与授权一致才标为「林澈（#17）」。换人边界、空档和身份矛盾保留整句并标为未标注。非法映射、身份复用冲突和音频不符会拒绝生成日志。结果 JSON 的 `speakerAttribution` 保留匿名编号、逐段判定理由和两份输入的摘要。哈希只能检查文件对应关系。归属指参会者的麦克风，不能证明共用话筒的自然人身份，也不能验证提供者是否如实标记。发言权不能替代录音同意。

## 纯文字离线包与速度对照

只处理已有逐字稿时，可从可信本地权重单独构建文字包。无需录音、MOSS、通话服务或联网下载。仍需 Python、PyTorch 和 Transformers。目录校验通过后才写入目标位置，目标不得已存在。

```bash
python tools/meeting-transcript/model_pack.py --text-only --pack ./text-pack --qwen /path/to/Qwen2.5-1.5B-Instruct
python tools/meeting-transcript/model_pack.py --text-only --pack ./text-pack
python tools/meeting-transcript/text_minutes.py 逐字稿.txt --pack ./text-pack --out 复核.json
```

会议页会显示本机识别器、等待段数、音频时长及未转写估计。达到 60 秒或 96 段时预警。单次本机请求等待 90 秒会中止并标缺段。超时和队列上限互相独立。校对或生成纪要时释放本机语音模型引用。系统可能保留缓存。

中文速度实验可额外安装 funasr 并准备 seaco_files.json 中锁定的 seaco、fsmn-vad、ct-punc 三个子目录。该路径在合成通话中两次听错金额更正，禁止据此自动确认金额，正式试用继续默认 MOSS。

```bash
python tools/meeting-transcript/serve_notes.py --origin http://127.0.0.1:3000 --pack ./text-pack --seaco /path/to/weights
```

同类金额出现不同写法或单位可疑时保留原文供核对。不同项目同名、数字写法差异都可能多报。敏感草稿句增加原文比对，未能支持时退回摘录。规则只覆盖部分中文表达，不能据此认定全文无误。详见[范围与原因](../../docs/product/meeting-records-refactor-assessment.md)。
