"""行为测试。生产代码若丢掉重叠、把半行当提交、或在撤回后续记，这里会失败。"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from journal import (
    InvalidSegment,
    NotGranted,
    RecordingRevoked,
    SegmentConflict,
    SegmentJournal,
)

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "synthetic_zh_meeting.json"
REQUIRED_PHRASES = (
    "不是 12 万",
    "12.5 万",
    "更正",
    "我反对",
    "[缺段]",
    "周五 18:00",
    "负责人仍是周宁",
    "未决：报价是否含税",
    "不要写成已经决定",
)


def load_fixture() -> dict:
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


def expected_export(lines: list[dict]) -> str:
    ordered = sorted(lines, key=lambda row: (row["startMs"], row["endMs"], row["id"]))
    return "".join(
        f"{row['id']}\t{row['startMs']}\t{row['endMs']}\t{row['speaker']}\t{row['text']}\n"
        for row in ordered
    )


def events_for(fixture: dict) -> list[dict]:
    events = [{"op": "grant", "actor": fixture["actor"]}]
    for line in fixture["lines"]:
        events.append(
            {
                "op": "gap" if line["kind"] == "gap" else "append",
                "id": line["id"],
                "startMs": line["startMs"],
                "endMs": line["endMs"],
                "speaker": line["speaker"],
                "text": line["text"],
                "source": fixture["source"],
            }
        )
    events.append({"op": "revoke", "actor": fixture["actor"]})
    return events


class JournalTests(unittest.TestCase):
    def setUp(self) -> None:
        self.fixture = load_fixture()
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.directory = Path(self._tmp.name)
        self.path = self.directory / "meeting.jsonl"
        self.journal = SegmentJournal.create(self.path, source=self.fixture["source"])

    def test_module_does_not_reference_a_model_runtime(self) -> None:
        source = Path(__file__).with_name("journal.py").read_text(encoding="utf-8")
        for banned in ("torch", "whisper", "openai", "transformers", "urllib.request"):
            self.assertNotIn(f"import {banned}", source)

    def test_refuses_append_before_grant(self) -> None:
        before = self.path.read_bytes()
        line = self.fixture["lines"][0]
        with self.assertRaises(NotGranted):
            self.journal.append(
                id=line["id"],
                start_ms=line["startMs"],
                end_ms=line["endMs"],
                speaker=line["speaker"],
                text=line["text"],
            )
        self.assertEqual(self.path.read_bytes(), before)
        self.assertEqual(self.journal.export_text(), "")

    def test_revoke_is_terminal_across_reopen(self) -> None:
        line = self.fixture["lines"][0]
        actor = self.fixture["actor"]
        self.journal.grant(actor)
        self.journal.append(
            id=line["id"],
            start_ms=line["startMs"],
            end_ms=line["endMs"],
            speaker=line["speaker"],
            text=line["text"],
        )
        kept = self.journal.export_text()
        self.journal.revoke(actor)
        before = self.path.read_bytes()
        with self.assertRaises(RecordingRevoked):
            self.journal.append(
                id="seg-after",
                start_ms=3800,
                end_ms=4000,
                speaker="林澈",
                text="这句话不该在撤回后续上。",
            )
        with self.assertRaises(RecordingRevoked):
            self.journal.grant(actor)
        self.assertEqual(self.path.read_bytes(), before)
        reopened = SegmentJournal.open(self.path)
        with self.assertRaises(RecordingRevoked):
            reopened.append(
                id="seg-after",
                start_ms=3800,
                end_ms=4000,
                speaker="林澈",
                text="重开后也不续记。",
            )
        self.assertEqual(reopened.export_text(), kept)
        self.assertIn("seg-01\t0\t3800\t", kept)

    def test_keeps_overlapping_segments_and_stable_source(self) -> None:
        self._record_fixture()
        rows = self.journal.timeline()
        by_id = {row["id"]: row for row in rows}
        self.assertEqual(set(by_id), {line["id"] for line in self.fixture["lines"]})
        for left, right in (("seg-01", "seg-02"), ("seg-04", "seg-05")):
            overlap = min(by_id[left]["endMs"], by_id[right]["endMs"]) - max(
                by_id[left]["startMs"], by_id[right]["startMs"]
            )
            self.assertGreater(overlap, 0)
        self.assertEqual({row["source"] for row in rows}, {self.fixture["source"]})
        before = self.path.read_bytes()
        with self.assertRaises(InvalidSegment):
            self.journal.replay(
                [
                    {"op": "grant", "actor": self.fixture["actor"]},
                    {
                        "op": "append",
                        "id": "seg-foreign",
                        "startMs": 21400,
                        "endMs": 22000,
                        "speaker": "林澈",
                        "text": "来源不能中途换掉。",
                        "source": "some-other-source",
                    },
                ]
            )
        self.assertEqual(self.path.read_bytes(), before)

    def test_explicit_gap_stays_in_text_export(self) -> None:
        self._record_fixture()
        text = self.journal.export_text()
        self.assertIn("gap-01\t10800\t14600\t\t[缺段]\n", text)
        self.assertEqual(text, expected_export(self.fixture["lines"]))

    def test_same_id_and_same_content_appends_once(self) -> None:
        line = self.fixture["lines"][0]
        self.journal.grant(self.fixture["actor"])
        first = self.journal.append(
            id=line["id"],
            start_ms=line["startMs"],
            end_ms=line["endMs"],
            speaker=line["speaker"],
            text=line["text"],
        )
        before = self.path.read_bytes()
        second = self.journal.append(
            id=line["id"],
            start_ms=line["startMs"],
            end_ms=line["endMs"],
            speaker=line["speaker"],
            text=line["text"],
        )
        self.assertEqual(first, "written")
        self.assertEqual(second, "exists")
        self.assertEqual(self.path.read_bytes(), before)
        self.assertEqual(self.journal.export_text().count("seg-01\t"), 1)

    def test_same_id_and_different_content_is_rejected(self) -> None:
        line = self.fixture["lines"][0]
        self.journal.grant(self.fixture["actor"])
        self.journal.append(
            id=line["id"],
            start_ms=line["startMs"],
            end_ms=line["endMs"],
            speaker=line["speaker"],
            text=line["text"],
        )
        before = self.path.read_bytes()
        with self.assertRaises(SegmentConflict):
            self.journal.append(
                id=line["id"],
                start_ms=line["startMs"],
                end_ms=line["endMs"],
                speaker=line["speaker"],
                text="预算改成另一句，不能覆盖原文。",
            )
        self.assertEqual(self.path.read_bytes(), before)
        self.assertIn(line["text"], self.journal.export_text())
        self.assertNotIn("另一句", self.journal.export_text())

    def test_replaying_the_same_sequence_twice_is_byte_identical(self) -> None:
        events = events_for(self.fixture)
        self.journal.replay(events)
        once = self.path.read_bytes()
        export_once = self.journal.export_text()
        self.journal.replay(events)
        self.assertEqual(self.path.read_bytes(), once)
        self.assertEqual(self.journal.export_text(), export_once)
        other = self.directory / "replayed.jsonl"
        replayed = SegmentJournal.create(other, source=self.fixture["source"])
        replayed.replay(events)
        replayed.replay(events)
        self.assertEqual(other.read_bytes(), once)
        self.assertEqual(replayed.export_text(), expected_export(self.fixture["lines"]))

    def test_torn_last_line_keeps_the_same_export(self) -> None:
        self.journal.grant(self.fixture["actor"])
        self._append_lines(self.fixture["lines"])
        before_export = self.journal.export_text()
        before_bytes = self.path.read_bytes()
        self.assertTrue(before_bytes.endswith(b"\n"))
        partial = json.dumps(
            {
                "kind": "segment",
                "id": "seg-99",
                "startMs": 21400,
                "endMs": 23000,
                "speaker": "林澈",
                "text": "半行里的话还没提交。",
                "source": self.fixture["source"],
            },
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
        self.assertFalse(partial.endswith(b"\n"))
        self.path.write_bytes(before_bytes + partial)
        recovered = SegmentJournal.open(self.path)
        self.assertEqual(recovered.export_text(), before_export)
        self.assertEqual(recovered.partial_tail, partial)
        quarantine = Path(str(self.path) + ".partial")
        self.assertEqual(quarantine.read_bytes(), partial)
        self.assertNotIn(b"seg-99", self.path.read_bytes())
        for phrase in REQUIRED_PHRASES:
            self.assertIn(phrase, recovered.export_text())
        timeline = {row["id"]: row for row in recovered.timeline()}
        for line in self.fixture["lines"]:
            self.assertEqual(timeline[line["id"]]["startMs"], line["startMs"])
            self.assertEqual(timeline[line["id"]]["endMs"], line["endMs"])
            self.assertEqual(timeline[line["id"]]["text"], line["text"])
        with self.assertRaises(NotGranted):
            recovered.mark_gap(id="blocked", start_ms=21400, end_ms=23600)
        self.assertEqual(recovered.grant(self.fixture["actor"]), "resumed")
        recovered.append(
            id="seg-06",
            start_ms=21400,
            end_ms=23600,
            speaker="周宁",
            text="补上的这句在恢复之后才算提交。",
        )
        self.assertEqual(recovered.export_text().count("seg-06\t"), 1)
        self.assertNotIn("seg-99", recovered.export_text())
        reopened = SegmentJournal.open(self.path)
        self.assertEqual(reopened.export_text(), recovered.export_text())
        self.assertEqual(quarantine.read_bytes(), partial)

    def test_synthetic_verbatim_matches_ids_and_times(self) -> None:
        self._record_fixture()
        text = self.journal.export_text()
        self.assertEqual(text, expected_export(self.fixture["lines"]))
        for phrase in REQUIRED_PHRASES:
            self.assertIn(phrase, text)
        rows = self.journal.timeline()
        self.assertEqual(
            [(row["id"], row["startMs"], row["endMs"], row["text"]) for row in rows],
            [
                (line["id"], line["startMs"], line["endMs"], line["text"])
                for line in sorted(
                    self.fixture["lines"],
                    key=lambda row: (row["startMs"], row["endMs"], row["id"]),
                )
            ],
        )

    def _record_fixture(self) -> None:
        self.journal.grant(self.fixture["actor"])
        self._append_lines(self.fixture["lines"])

    def _append_lines(self, lines: list[dict]) -> None:
        for line in lines:
            if line["kind"] == "gap":
                self.journal.mark_gap(
                    id=line["id"],
                    start_ms=line["startMs"],
                    end_ms=line["endMs"],
                    speaker=line["speaker"],
                    text=line["text"],
                )
            else:
                self.journal.append(
                    id=line["id"],
                    start_ms=line["startMs"],
                    end_ms=line["endMs"],
                    speaker=line["speaker"],
                    text=line["text"],
                )


if __name__ == "__main__":
    unittest.main()
