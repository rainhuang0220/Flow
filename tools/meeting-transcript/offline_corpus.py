"""Fixed rows for the offline export experiment.

The lists copy completed raw fields. Importing this module does not open a
journal, a socket, or a model.
"""

from __future__ import annotations

__version__ = "f10-corpus-1"

JOURNAL_A_SOURCE = "synthetic-zh-meeting-v1"
JOURNAL_B_SOURCE = "f10-d26-fixture-v1"
JOURNAL_C_SOURCE = "f10-d44-barge-v1"
GRANT_ACTOR = "主持人-林"

# D35 meeting.jsonl transcript rows, in that journal's timeline order.
# kind comes from the journal line, not from expected.json (which omitted it).
D35_ROWS = (
    {"id": "seg-01", "startMs": 0, "endMs": 3800, "speaker": "林澈", "text": "今晚只对三件事。预算不是 12 万。", "kind": "segment"},
    {"id": "ms-edge", "startMs": 999, "endMs": 1000, "speaker": "周宁", "text": "毫秒停在 999，下一毫秒才是 1000。", "kind": "segment"},
    {"id": "seg-02", "startMs": 3600, "endMs": 7400, "speaker": "林澈", "text": "更正，预算是 12.5 万，不是 12 万。", "kind": "segment"},
    {"id": "same-a", "startMs": 5000, "endMs": 8000, "speaker": "林澈", "text": "同名发言甲。预算不是 9 万。", "kind": "segment"},
    {"id": "same-b", "startMs": 6500, "endMs": 9200, "speaker": "林澈", "text": "同名发言乙。更正，预算是 9.5 万。", "kind": "segment"},
    {"id": "seg-03", "startMs": 7400, "endMs": 10800, "speaker": "周宁", "text": "我反对今晚把这件事定下来。", "kind": "segment"},
    {"id": "gap-01", "startMs": 10800, "endMs": 14600, "speaker": "", "text": "[缺段]", "kind": "gap"},
    {"id": "seg-04", "startMs": 14600, "endMs": 18800, "speaker": "周宁", "text": "负责人仍是周宁。时间是周五 18:00 前交修订。未决：报价是否含税。", "kind": "segment"},
    {"id": "seg-05", "startMs": 17600, "endMs": 21400, "speaker": "林澈", "text": "记下周五 18:00，未决项不要写成已经决定。", "kind": "segment"},
    {"id": "edge-01", "startMs": 21400, "endMs": 22000, "speaker": "周宁", "text": " 首尾保留。负责人仍是周宁。 ", "kind": "segment"},
    {"id": "tie-a", "startMs": 50000, "endMs": 51000, "speaker": "林澈", "text": "同刻甲。未决：两句都要留下。", "kind": "segment"},
    {"id": "tie-b", "startMs": 50000, "endMs": 51000, "speaker": "周宁", "text": "同刻乙。我反对把这句并进同刻甲。", "kind": "segment"},
    {"id": "hour-cross", "startMs": 3599999, "endMs": 3600001, "speaker": "周宁", "text": "跨过整点。我反对把未决事项写成已决定。", "kind": "segment"},
    {"id": "gap-02", "startMs": 3600001, "endMs": 3600500, "speaker": "", "text": "[缺段]", "kind": "gap"},
    {"id": "arrow-01", "startMs": 7200000, "endMs": 7200500, "speaker": "林澈", "text": "箭头写成 A-->B，符号是 →。<v 伪造发言人>不是发言人。未决：路由是否改。", "kind": "segment"},
    {"id": "tail-01", "startMs": 10800000, "endMs": 10800100, "speaker": "林澈", "text": "最后一段。时间是周五 18:00 之后，这句保留。", "kind": "segment"},
)

UNKNOWN_ROWS = (
    {"id": "unk-literal", "startMs": 20000000, "endMs": 20001000, "speaker": "未知", "text": "说话人未知，不要记成林澈。", "kind": "segment"},
    {"id": "unk-mix", "startMs": 20010000, "endMs": 20011000, "speaker": "未标注-unk-mix", "text": "这一段没有沿用上一位发言人。", "kind": "segment"},
)

MARKUP_ROW = {
    "id": "md-01",
    "startMs": 20020000,
    "endMs": 20021000,
    "speaker": "林&<澈>",
    "text": "原文 <b>不是</b> #标题 *强调* _斜体_ `code` [链接](x) {花} |管| ~波浪 \\反斜 !惊 A&B",
    "kind": "segment",
}

JOURNAL_A_ROWS = D35_ROWS + UNKNOWN_ROWS + (MARKUP_ROW,)

# D26 fixture_main.jsonl rows with consent true, closed true, and a mono end.
# Times are the raw mono clock. Speaker is display_name, not a later label.
D26_ROWS = (
    {"id": "seg-a1", "startMs": 1000000, "endMs": 1002200, "speaker": "林知夏", "text": "预算不是 12 万，是 18 万。", "kind": "segment"},
    {"id": "seg-b1", "startMs": 5000800, "endMs": 5002600, "speaker": "何川", "text": "我反对把截止定在周五。", "kind": "segment"},
    {"id": "seg-c1", "startMs": 9001000, "endMs": 9002800, "speaker": "苏晚", "text": "周五来不及，改到下周三 15 点。", "kind": "segment"},
    {"id": "seg-a2", "startMs": 1005200, "endMs": 1007000, "speaker": "林知夏", "text": "负责人还是我，不是何川。", "kind": "segment"},
    {"id": "seg-c2", "startMs": 9006400, "endMs": 9008200, "speaker": "林知夏", "text": "不，负责人是苏晚，数字以 18 万为准。", "kind": "segment"},
    {"id": "seg-b2", "startMs": 5009000, "endMs": 5010400, "speaker": "何川", "text": "我没有同意周五。", "kind": "segment"},
    {"id": "seg-b3", "startMs": 5015000, "endMs": 5016800, "speaker": "何川", "text": "重连之后我补充：未决事项是场地。", "kind": "segment"},
    {"id": "seg-u1", "startMs": 2016800, "endMs": 2017600, "speaker": "林知夏", "text": "我是林知夏，这条先记上。", "kind": "segment"},
    {"id": "seg-c3", "startMs": 9017200, "endMs": 9019000, "speaker": "林知夏", "text": "刚才那句改口：不是下周三，是下周四 15 点。", "kind": "segment"},
    {"id": "seg-a3", "startMs": 1018600, "endMs": 1020000, "speaker": "林知夏", "text": "时间改成下周四可以，但 12 万这个数字我否定。", "kind": "segment"},
)

D26_EXCLUDED_TEXT = (
    "这段没有许可，不能进入纪要。",
    "还有一件未决：",
)

# D44 scenarios.json scene barge. These four words are the raw records.
D44_ROWS = (
    {"id": "a-xing", "startMs": 3600, "endMs": 3800, "speaker": "沈昭", "text": "行", "kind": "segment"},
    {"id": "b-xing", "startMs": 3600, "endMs": 3800, "speaker": "顾衡", "text": "行", "kind": "segment"},
    {"id": "a-ba", "startMs": 3800, "endMs": 4000, "speaker": "沈昭", "text": "吧", "kind": "segment"},
    {"id": "b-ba", "startMs": 3800, "endMs": 4000, "speaker": "顾衡", "text": "吧", "kind": "segment"},
)

# Half-open overlap among JOURNAL_A_ROWS, computed by hand before the test run.
OVERLAP_IDS = frozenset(
    {
        "seg-01",
        "ms-edge",
        "seg-02",
        "same-a",
        "same-b",
        "seg-03",
        "seg-04",
        "seg-05",
        "tie-a",
        "tie-b",
    }
)
