# 会议逐字段落盘

这是一个默认关闭的纯 Python 分段日志，供稍后的本地转写引擎在进程里调用。导入本包不会建文件、不会开始记录、也不会加载模型。它不接入现有会议页、Flask 或 Spring，也不替代逐字稿。

版本 `0.1.0`。运行时只用 Python 标准库。本目录随仓库使用根目录的 MIT License（Copyright (c) 2026 Flow），没有额外第三方依赖。

下面的样例来自 `fixtures/synthetic_zh_meeting.json`（`synthetic-zh-meeting-v1`）。发言人是合成角色。它不是真实会议，也不是模型输出。

## 调用

在仓库根目录执行。`PYTHONPATH` 只是为了找到这个目录，不需要安装。

```bash
PYTHONPATH=tools/meeting-transcript python3
```

```python
import json
from pathlib import Path
from journal import SegmentJournal

fixture = json.loads(
    Path("tools/meeting-transcript/journal/fixtures/synthetic_zh_meeting.json").read_text()
)
journal = SegmentJournal.create(Path("meeting.jsonl"), source=fixture["source"])
journal.grant(fixture["actor"])
for line in fixture["lines"]:
    kwargs = dict(
        id=line["id"],
        start_ms=line["startMs"],
        end_ms=line["endMs"],
        speaker=line["speaker"],
        text=line["text"],
    )
    if line["kind"] == "gap":
        journal.mark_gap(**kwargs)
    else:
        journal.append(**kwargs)
journal.revoke(fixture["actor"])
print(journal.export_text())
```

未调用 `grant` 时，`append` 和 `mark_gap` 抛出 `NotGranted`，文件保持只有文件头。`revoke` 之后再 `grant` 或 `append` 抛出 `RecordingRevoked`，重开这份文件也一样，不能在同一份日志里续记。

## 记录

文件是 UTF-8 JSON Lines，每条记录以 `\n` 结束，写完后 `fsync`。逐字行和时间轴行都有 `id`、`startMs`、`endMs`、`speaker`、`text`。`source` 在 `create` 时钉死，之后不能改。

这次样例落盘的原文是：

```json
{"kind":"header","version":1,"source":"synthetic-zh-meeting-v1"}
{"kind":"grant","actor":"主持人-林","source":"synthetic-zh-meeting-v1"}
{"kind":"segment","id":"seg-01","startMs":0,"endMs":3800,"speaker":"林澈","text":"今晚只对三件事。预算不是 12 万。","source":"synthetic-zh-meeting-v1"}
{"kind":"segment","id":"seg-02","startMs":3600,"endMs":7400,"speaker":"林澈","text":"更正，预算是 12.5 万，不是 12 万。","source":"synthetic-zh-meeting-v1"}
{"kind":"segment","id":"seg-03","startMs":7400,"endMs":10800,"speaker":"周宁","text":"我反对今晚把这件事定下来。","source":"synthetic-zh-meeting-v1"}
{"kind":"gap","id":"gap-01","startMs":10800,"endMs":14600,"speaker":"","text":"[缺段]","source":"synthetic-zh-meeting-v1"}
{"kind":"segment","id":"seg-04","startMs":14600,"endMs":18800,"speaker":"周宁","text":"负责人仍是周宁。时间是周五 18:00 前交修订。未决：报价是否含税。","source":"synthetic-zh-meeting-v1"}
{"kind":"segment","id":"seg-05","startMs":17600,"endMs":21400,"speaker":"林澈","text":"记下周五 18:00，未决项不要写成已经决定。","source":"synthetic-zh-meeting-v1"}
{"kind":"revoke","actor":"主持人-林","source":"synthetic-zh-meeting-v1"}
```

`header`、`grant`、`revoke` 是控制行，不进入逐字导出。`segment` 是一句原文。`gap` 是显式缺段，正文必须含有「缺段」。

`timeline()` 按 `startMs`、`endMs`、`id` 排序，重叠的句子都保留。`seg-01` 与 `seg-02` 交于 3600–3800 ms，`seg-04` 与 `seg-05` 交于 17600–18800 ms。`export_text()` 是同一顺序的制表符文本，字段依次为 id、startMs、endMs、speaker、text：

```text
seg-01	0	3800	林澈	今晚只对三件事。预算不是 12 万。
seg-02	3600	7400	林澈	更正，预算是 12.5 万，不是 12 万。
seg-03	7400	10800	周宁	我反对今晚把这件事定下来。
gap-01	10800	14600		[缺段]
seg-04	14600	18800	周宁	负责人仍是周宁。时间是周五 18:00 前交修订。未决：报价是否含税。
seg-05	17600	21400	林澈	记下周五 18:00，未决项不要写成已经决定。
```

## 接口

| 调用 | 结果 |
| --- | --- |
| `SegmentJournal.create(path, source=...)` | 新建日志。路径已存在则拒绝，避免盖掉旧文件 |
| `SegmentJournal.open(path)` | 读回已完成的行。末尾没有换行的半行不入库 |
| `grant(actor)` / `revoke(actor)` | 显式授权和撤回。撤回后本文件不再接受新段 |
| `append(id=, start_ms=, end_ms=, speaker=, text=)` | 追加一句。返回 `"written"` 或 `"exists"` |
| `mark_gap(id=, start_ms=, end_ms=, speaker="", text="[缺段]")` | 追加缺段 |
| `replay(events)` | 按顺序重放。相同序列再放一次，文件字节不变 |
| `timeline()` / `export_text()` | 时间轴和逐字文本。文本不是摘要 |

相同 `id` 且内容一致时，第二次 `append` 不写新行。相同 `id` 但正文、时间、说话人或来源不同，抛出 `SegmentConflict`，文件不变。重放事件若带有与创建时不同的 `source`，抛出 `InvalidSegment`。

`replay` 的事件是字典。`op` 取 `grant`、`revoke`、`append`、`gap`。逐字事件使用 `id`、`startMs`、`endMs`、`speaker`、`text`。

## 半行

日志以 LF 分隔。未写完的逐字行不进入导出，已提交的逐字行原样保留。完整前缀若有损坏，恢复会停止。工具保留整份 `.original` 和半行 `.partial`，若同名文件已有不同内容则使用摘要后缀。`partial_tail` 是本次隔离的原始字节。

若半行与本工具生成的当前授权人的撤回记录完全一致且只缺 LF，恢复会在一次原子替换中补齐撤回。其余断写若发生在已获授权的日志中，先持久化 `.suspended` 再截回完整前缀。`append`、`mark_gap` 和追加段落的 `replay` 将抛出 `NotGranted`。原授权人再次明确同意后调用 `grant` 会返回 `"resumed"`。也可以在暂停时直接撤回。

单进程、单写者。不要并发修改同一份日志。保管或迁移时请包含同目录的暂停标记和原始副本。打开的对象检测到文件已变更时，请重新打开。

## 测试

```bash
PYTHONPATH=tools/meeting-transcript python3 -m unittest journal.test_journal -v
```

测试用上面的合成稿，并检查断点前后的文本导出相同。通过这项测试只说明日志行为成立，不说明转写或摘要已经可用。

可选命令行在上一级目录，见 `tools/meeting-transcript/README.md`。导入本包仍然不会加载模型，也不会开始记录。
