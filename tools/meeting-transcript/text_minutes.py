"""Generate minutes entirely from local text. Never load ASR or open an audio file."""

import argparse
import hashlib
import json
import os
import re
import secrets
from pathlib import Path

from local_notes import summarize
from model_pack import DEFAULT, verify_text
from select_minutes import revision_ids

MAX_TEXT = 8 * 1024 * 1024
TERMS = {
    "测式": "测试",
    "需球": "需求",
    "班本": "版本",
    "服物器": "服务器",
    "会意纪要": "会议纪要",
    "回归侧试": "回归测试",
}
UNCLEAR = re.compile(r"听不清|听不楚|缺字|未识别|\[UNK\]|…{2}|□|\ufffd|[？?]{2,}|\.{3,}")
TOPICS = re.compile("预算|费用|报价|金额|截止|上线|交付|发布|负责人|验收|采购|排期|合同|付款")


def punctuation(text):
    # Keep questions, decimals and names intact. Never infer negation from pauses.
    text = re.sub(r"([，。？！、；])\1+", r"\1", text)
    text = re.sub(r"[，、]+([。？！])", r"\1", text)
    return re.sub(r"(?<=[一-龥]),(?=[一-龥])", "，", text)


def prepare(rows):
    if not isinstance(rows, list) or not rows:
        raise ValueError("missing transcript")
    seen, result, last = set(), [], 0
    for i, r in enumerate(rows, 1):
        if not isinstance(r, dict):
            raise ValueError("invalid row")
        kind = r.get("kind", "segment")
        text = r.get("text")
        name = r.get("speaker", "")
        key = r.get("id", f"s{i}")
        if (
            kind not in ("gap", "segment")
            or not isinstance(text, str)
            or not text.strip()
            or len(text) > 4096
            or not isinstance(name, str)
            or len(name) > 160
            or not isinstance(key, str)
            or not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", key)
            or key in seen
        ):
            raise ValueError("invalid text or duplicate id")
        seen.add(key)
        row = dict(id=key, kind=kind, text=text, speaker=name)
        if "startMs" in r or "endMs" in r:
            a, b = r.get("startMs"), r.get("endMs")
            if (
                type(a) is not int
                or type(b) is not int
                or not 0 <= a <= b < 2**53
                or (a == b and kind != "gap")
                or a < last
            ):
                raise ValueError("invalid timeline")
            last = a
            row.update(startMs=a, endMs=b)
        for field in ("participantId", "floorGen", "firstFrame", "endFrame"):
            if field in r:
                if type(r[field]) is not int or not 0 <= r[field] < 2**53:
                    raise ValueError("invalid index")
                row[field] = r[field]
        for field in ("peerId", "trackId"):
            if field in r:
                if not isinstance(r[field], str) or len(r[field]) > 160:
                    raise ValueError("invalid identity")
                row[field] = r[field]
        if kind == "segment":
            if "correction" in r:
                correction = r["correction"]
                if not isinstance(correction, str) or not correction.strip() or len(correction) > 4096:
                    raise ValueError("invalid correction")
                row["correction"] = correction
            row["reading"] = punctuation(row.get("correction", text))
            if r.get("window") is True:
                row["window"] = True
            if r.get("boundary") is True:
                row["boundary"] = True
        result.append(row)
    return result


# A misheard correction can remove the only lexical cue. Different written
# amounts trigger a comparison, never an automatic numeric conversion.
MONEY_PREFIX = (
    r"(预算|报价|租金|合同金额|尾款|总价|采购价|费用|单价)"
    r"(?:暂定|预计|约为|确定|最终|上限|下限|为|是|人民币|大约|约|[ ：:]){0,5}"
)
MONEY_VALUE = (
    r"([0-9零〇一二两三四五六七八九十百千万亿]+(?:[.点][0-9零〇一二三四五六七八九]+)?(?:万|亿)?)"
)
AMOUNTS = re.compile(
    MONEY_PREFIX + MONEY_VALUE +
    r"(?:元|块钱|块|(?<=[万亿])(?=[，。！？；、\s]|$))"
)


MONEY_MENTION = re.compile(MONEY_PREFIX + MONEY_VALUE)


def amount_checks(rows):
    # Index once. Long meetings may have hundreds of mentions. Keep the
    # comparison bounded and link both ends rather than guessing a winner.
    by_topic = {}
    checks = {}
    for r in rows:
        if r["kind"] != "segment":
            continue
        for mention in MONEY_MENTION.finditer(r["reading"]):
            topic, value = mention.groups()
            if not AMOUNTS.match(r["reading"], mention.start()):
                checks[r["id"]] = f"{topic}的金额单位不清，请核对数字和单位"
                continue
            by_topic.setdefault(topic, []).append((r["id"], value))
    for topic, mentions in by_topic.items():
        first = mentions[0]
        other = next((item for item in reversed(mentions) if item[1] != first[1]), None)
        if other is None:
            continue
        for key, value in mentions:
            ref, amount = first if value != first[1] else other
            checks.setdefault(key, f"{topic}出现不同写法「{value}」和「{amount}」，请与 {ref} 对照")
    return checks


def proofread(rows):
    rows = prepare(rows)
    text = "\n".join(r["reading"] for r in rows if r["kind"] == "segment")
    conflicts = amount_checks(rows)
    alerts = []
    for r in rows:
        if r["kind"] != "segment":
            continue
        hints = []
        if r["id"] in conflicts:
            hints.append(conflicts[r["id"]])
        if UNCLEAR.search(r.get("correction", r["text"])):
            hints.append("疑似漏字或语气不明")
        if r.get("boundary"):
            hints.append("连续发言切分处，请核对衔接")
        for bad, good in TERMS.items():
            if bad in r["reading"] and good in text:
                candidate = r["reading"].replace(bad, good).strip("。，！？")
                hints.append(
                    f"全文另有「{candidate if candidate and candidate in text else good}」，请核对「{bad}」"
                )
        if hints:
            alerts.append(r["id"])
            r["check"] = "，".join(hints)
    return dict(rows=rows, highlights=[], summary="unavailable", checkIds=alerts)


def minutes(rows, qwen):
    reply = proofread(rows)
    rows, alerts = reply["rows"], reply["checkIds"]
    speech = [dict(r, text=r["reading"]) for r in rows if r["kind"] == "segment"]
    if not speech:
        return reply
    uncertain = set(alerts + revision_ids(speech))
    if uncertain:
        reply.update(summary="review", reviewIds=[r["id"] for r in speech if r["id"] in uncertain])
    else:
        summarize(speech, reply, qwen)
    # With at most three turns there is no need to drop context to fit
    # the three-quote limit. Never turn failed inference into a success.
    if len(speech) <= 3 and reply.get("summary") == "extractive" and reply["highlights"]:
        reply["highlights"] = [r["id"] for r in speech]
    # Preserve earlier statements along with a late correction, even across
    # blocks. Related passages are pointers, never inferred final decisions.
    if reply.get("reviewIds"):
        review = set(reply["reviewIds"])
        if len(speech) <= 3:
            review.update(r["id"] for r in speech)
        topics = set()
        context = set()
        for i, r in enumerate(speech):
            if r["id"] in review:
                topics.update(TOPICS.findall(r["text"]))
                context.update(p["id"] for p in speech[max(0, i - 1) : i + 2])
        reply["reviewIds"] = [
            r["id"]
            for r in speech
            if r["id"] in context or topics.intersection(TOPICS.findall(r["text"]))
        ]
    # Navigation only. Keep original sentences, including question marks,
    # denials and the distinction between speaker and named assignee.
    index = {"questions": [], "actions": [], "decisions": []}
    under_review = set(reply.get("reviewIds", []))
    for r in speech:
        sentence = r["text"]
        if re.search(r"[?？]|吗|能否|是否|待确认|待定|尚未|再议", sentence):
            index["questions"].append(r["id"])
        elif r["id"] not in uncertain:
            if re.search(r"负责|我来|跟进|待办|交给|提交|整理", sentence):
                index["actions"].append(r["id"])
            if (
                r["id"] not in under_review
                and re.search(r"确定|决定|通过|批准|定为|敲定|达成一致", sentence)
                and not re.search(r"不|未|没|假如|如果|除非|拟|希望|计划", sentence)
            ):
                index["decisions"].append(r["id"])
    reply["index"] = index
    if any(
        r["kind"] == "gap" and any(t in r["text"] for t in ("失败", "积压", "未能转写", "超时")) for r in rows
    ):
        reply.pop("draft", None)
        if reply["summary"] == "draft":
            reply["summary"] = "extractive"
    return reply


def archive_translation(item):
    if item == {"failed": True}:
        return item
    if (
        not isinstance(item, dict)
        or set(item) != {"target", "text", "alerts"}
        or item["target"] not in ("zh", "en")
        or not isinstance(item["text"], str)
        or not 1 <= len(item["text"]) <= 4096
        or not isinstance(item["alerts"], list)
        or any(not isinstance(a, str) or len(a) > 120 for a in item["alerts"])
    ):
        raise ValueError("invalid translation")
    return item


def from_request(body, qwen, folder):
    if len(body) > MAX_TEXT:
        raise ValueError("text too large")
    doc = json.loads(body)
    if (
        not isinstance(doc, dict)
        or set(doc) != {"saveLocal", "rows"}
        or type(doc.get("saveLocal")) is not bool
    ):
        raise ValueError("text request")
    reply = minutes(doc.get("rows"), qwen)
    reply["textSha256"] = hashlib.sha256(body).hexdigest()
    if doc["saveLocal"] and folder is not None:
        try:
            name = "Flow-" + secrets.token_hex(12) + ".json"
            # Only the archived copy includes translations. Keep them out
            # of the summarizer and bind them to the existing source ID.
            saved = []
            for original, row in zip(doc["rows"], reply["rows"], strict=True):
                copy = dict(row)
                if row["kind"] == "segment" and row["id"] == original.get("id"):
                    for field in ("translation", "correctedTranslation"):
                        if field in original and (field == "translation" or "correction" in row):
                            copy[field] = archive_translation(original[field])
                saved.append(copy)
            write_report(Path(folder) / name, dict(reply, rows=saved))
            reply["saved"] = name
        except OSError:
            reply["saved"] = None
    return reply


def write_report(path, reply):
    with open(path, "x", encoding="utf8", opener=lambda p, f: os.open(p, f, 0o600)) as f:
        json.dump(reply, f, ensure_ascii=False, indent=2)


def load(path):
    if path.stat().st_size > MAX_TEXT:
        raise ValueError("text too large")
    text = path.read_text(encoding="utf-8-sig")
    if path.suffix.lower() == ".txt":
        if text.startswith(("Flow · 本地 AI 摘录", "AI 概述（草稿", "有更正或")):
            # A previous draft is not meeting evidence.
            raise ValueError("请使用原始 JSON 或单独的逐字稿，不能把已生成的纪要作为原文")
        return [dict(text=line) for line in text.splitlines() if line.strip()]
    if path.suffix.lower() == ".jsonl":
        return [json.loads(line) for line in text.splitlines() if line.strip()]
    data = json.loads(text)
    return data["rows"] if isinstance(data, dict) else data


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("transcript", type=Path)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--qwen", type=Path)
    group.add_argument("--pack", type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    write_report(
        args.out, minutes(load(args.transcript), args.qwen or verify_text(args.pack or DEFAULT))
    )
