"""CLI 与分段策略测试。生产代码若继承上一段说话人、取消后仍落盘，或把半行当正文，这里会失败。"""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path

from journal import SegmentJournal
from record import (
    assign_mix_speakers,
    assign_track_speakers,
    cer,
    commit_hypothesis,
    fill_coverage,
    offline_child_env,
    transcript_rows,
    uncovered_ranges,
)
from cli import main

FIXTURE = Path(__file__).resolve().parent / "journal" / "fixtures" / "synthetic_zh_meeting.json"


class RecordTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.directory = Path(self._tmp.name)
        self.journal_path = self.directory / "meeting.jsonl"
        self.transcript_path = self.directory / "transcript.jsonl"
        self.text_path = self.directory / "export.txt"

    def test_sources_do_not_import_a_model_runtime(self) -> None:
        root = Path(__file__).resolve().parent
        for name in ("record.py", "cli.py"):
            source = (root / name).read_text(encoding="utf-8")
            for banned in ("import torch", "import transformers", "import whisper", "openai"):
                self.assertNotIn(banned, source)

    def test_mix_blank_speaker_is_not_the_previous_person(self) -> None:
        labeled = assign_mix_speakers(
            [
                {"id": "m1", "startMs": 0, "endMs": 1000, "speaker": "S01", "text": "甲"},
                {"id": "m2", "startMs": 1000, "endMs": 2000, "speaker": "", "text": "乙"},
                {"id": "m3", "startMs": 2000, "endMs": 3000, "text": "丙"},
            ]
        )
        self.assertEqual(labeled[0]["speaker"], "S01")
        self.assertEqual(labeled[1]["speaker"], "未标注-m2")
        self.assertEqual(labeled[2]["speaker"], "未标注-m3")
        self.assertNotEqual(labeled[1]["speaker"], "S01")
        self.assertNotEqual(labeled[2]["speaker"], labeled[1]["speaker"])

    def test_mix_keeps_explicit_repeated_speaker(self) -> None:
        labeled = assign_mix_speakers(
            [
                {"id": "m1", "startMs": 0, "endMs": 1000, "speaker": "S01", "text": "甲"},
                {"id": "m2", "startMs": 1000, "endMs": 2000, "speaker": "S01", "text": "乙"},
            ]
        )
        self.assertEqual([row["speaker"] for row in labeled], ["S01", "S01"])

    def test_tracks_use_explicit_labels(self) -> None:
        rows = assign_track_speakers(
            [
                {
                    "label": "林澈",
                    "segments": [{"id": "t1", "startMs": 0, "endMs": 1500, "text": "甲"}],
                },
                {
                    "label": "周宁",
                    "segments": [{"id": "t2", "startMs": 500, "endMs": 2000, "text": "乙"}],
                },
            ]
        )
        self.assertEqual([row["speaker"] for row in rows], ["林澈", "周宁"])
        overlap = min(rows[0]["endMs"], rows[1]["endMs"]) - max(rows[0]["startMs"], rows[1]["startMs"])
        self.assertGreater(overlap, 0)

    def test_coverage_fills_holes_without_editing_speech(self) -> None:
        journal = self._open_granted()
        journal.append(id="a", start_ms=0, end_ms=3000, speaker="林澈", text="甲")
        journal.append(id="b", start_ms=7000, end_ms=9000, speaker="周宁", text="乙")
        self.assertEqual(uncovered_ranges(10000, transcript_rows(self.journal_path)), [(3000, 7000), (9000, 10000)])
        first = fill_coverage(journal, 10000)
        self.assertEqual(first, ["written", "written"])
        self.assertEqual(uncovered_ranges(10000, transcript_rows(self.journal_path)), [])
        rows = {row["id"]: row for row in transcript_rows(self.journal_path)}
        self.assertEqual(rows["a"]["text"], "甲")
        self.assertEqual(rows["a"]["endMs"], 3000)
        self.assertIn("缺段", rows["gap-3000-7000"]["text"])
        self.assertEqual(rows["gap-3000-7000"]["kind"], "gap")
        self.assertEqual(fill_coverage(journal, 10000), ["exists", "exists"])
        self.assertEqual(self.journal_path.read_text(encoding="utf-8").count("gap-3000-7000"), 1)

    def test_overlap_does_not_invent_a_hole(self) -> None:
        rows = [
            {"startMs": 0, "endMs": 5000},
            {"startMs": 4000, "endMs": 8000},
        ]
        self.assertEqual(uncovered_ranges(8000, rows), [])

    def test_commit_cancel_and_invalid_batch_leave_bytes_unchanged(self) -> None:
        journal = self._open_granted()
        journal.append(id="a", start_ms=0, end_ms=1000, speaker="林澈", text="已提交。")
        before = self.journal_path.read_bytes()
        self.assertEqual(
            commit_hypothesis(
                journal,
                [{"id": "b", "startMs": 1000, "endMs": 2000, "speaker": "周宁", "text": "在途。"}],
                cancel=True,
            ),
            "cancelled",
        )
        self.assertEqual(self.journal_path.read_bytes(), before)
        with self.assertRaises(Exception):
            commit_hypothesis(
                journal,
                [
                    {"id": "c", "startMs": 1000, "endMs": 2000, "speaker": "周宁", "text": "丙"},
                    {"id": "d", "startMs": 2000, "endMs": 1500, "speaker": "周宁", "text": "丁"},
                ],
                cancel=False,
            )
        self.assertEqual(self.journal_path.read_bytes(), before)
        self.assertNotIn("丙", self.journal_path.read_text(encoding="utf-8"))

    def test_cer_known_vectors(self) -> None:
        self.assertEqual(cer("预算不是 12 万", "预算不是 12 万")["cer"], 0.0)
        edited = cer("甲乙丙丁", "甲乙丙戊")
        self.assertEqual(edited["distance"], 1)
        self.assertEqual(edited["cer"], 0.25)
        self.assertEqual(cer("甲乙", "")["cer"], 1.0)

    def test_child_env_limits_threads_without_changing_parent(self) -> None:
        previous = os.environ.get("OMP_NUM_THREADS")
        os.environ["OMP_NUM_THREADS"] = "8"
        self.addCleanup(self._restore_env, "OMP_NUM_THREADS", previous)
        child = offline_child_env(os.environ, 3)
        self.assertEqual(child["OMP_NUM_THREADS"], "3")
        self.assertEqual(child["HF_HUB_OFFLINE"], "1")
        self.assertEqual(child["TRANSFORMERS_OFFLINE"], "1")
        self.assertEqual(os.environ["OMP_NUM_THREADS"], "8")
        with self.assertRaises(Exception):
            offline_child_env(os.environ, 4)

    def test_cli_refuses_append_before_grant_and_keeps_file_order(self) -> None:
        self.assertEqual(main(["init", "--journal", str(self.journal_path), "--source", "synthetic-zh-meeting-v1"]), 0)
        refused = main(
            [
                "append",
                "--journal",
                str(self.journal_path),
                "--id",
                "seg-early",
                "--start-ms",
                "0",
                "--end-ms",
                "1000",
                "--speaker",
                "林澈",
                "--text",
                "还没同意。",
            ]
        )
        self.assertNotEqual(refused, 0)
        self.assertEqual(self.journal_path.read_text(encoding="utf-8").count("\n"), 1)
        self.assertEqual(main(["grant", "--journal", str(self.journal_path), "--actor", "主持人-林"]), 0)
        self.assertEqual(
            main(
                [
                    "append",
                    "--journal",
                    str(self.journal_path),
                    "--id",
                    "seg-b",
                    "--start-ms",
                    "5000",
                    "--end-ms",
                    "8000",
                    "--speaker",
                    "周宁",
                    "--text",
                    "后说的这句。",
                ]
            ),
            0,
        )
        self.assertEqual(
            main(
                [
                    "append",
                    "--journal",
                    str(self.journal_path),
                    "--id",
                    "seg-a",
                    "--start-ms",
                    "0",
                    "--end-ms",
                    "4000",
                    "--speaker",
                    "林澈",
                    "--text",
                    "先发生但后写入。",
                ]
            ),
            0,
        )
        before = self.journal_path.read_bytes()
        self.assertEqual(
            main(
                [
                    "append",
                    "--journal",
                    str(self.journal_path),
                    "--id",
                    "seg-a",
                    "--start-ms",
                    "0",
                    "--end-ms",
                    "4000",
                    "--speaker",
                    "林澈",
                    "--text",
                    "先发生但后写入。",
                ]
            ),
            0,
        )
        self.assertEqual(self.journal_path.read_bytes(), before)
        self.assertEqual(self.journal_path.read_text(encoding="utf-8").count('"id":"seg-a"'), 1)
        self.assertEqual(
            main(
                [
                    "export",
                    "--journal",
                    str(self.journal_path),
                    "--transcript",
                    str(self.transcript_path),
                    "--text",
                    str(self.text_path),
                ]
            ),
            0,
        )
        rows = transcript_rows(self.transcript_path)
        self.assertEqual([row["id"] for row in rows], ["seg-b", "seg-a"])
        for row in rows:
            self.assertEqual(set(row), {"id", "startMs", "endMs", "speaker", "text", "kind"})
        exported = self.text_path.read_text(encoding="utf-8")
        self.assertTrue(exported.startswith("seg-a\t0\t4000\t林澈\t"))
        self.assertIn("seg-b\t5000\t8000\t周宁\t后说的这句。\n", exported)
        self.assertEqual(main(["revoke", "--journal", str(self.journal_path), "--actor", "主持人-林"]), 0)
        reopened = SegmentJournal.open(self.journal_path)
        with self.assertRaises(Exception):
            reopened.append(id="seg-z", start_ms=9000, end_ms=9500, speaker="林澈", text="撤回后不写。")

    def test_cli_tracks_mix_cover_and_torn_export(self) -> None:
        self.assertEqual(main(["init", "--journal", str(self.journal_path), "--source", "unit-v1"]), 0)
        self.assertEqual(main(["grant", "--journal", str(self.journal_path), "--actor", "主持人-林"]), 0)
        tracks = self.directory / "tracks.json"
        tracks.write_text(
            json.dumps(
                {
                    "tracks": [
                        {"label": "林澈", "segments": [{"id": "t1", "startMs": 0, "endMs": 1500, "text": "甲"}]},
                        {"label": "周宁", "segments": [{"id": "t2", "startMs": 500, "endMs": 2000, "text": "乙"}]},
                    ]
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        self.assertEqual(main(["tracks", "--journal", str(self.journal_path), "--spec", str(tracks)]), 0)
        mix = self.directory / "mix.json"
        mix.write_text(
            json.dumps(
                {
                    "segments": [
                        {"id": "m1", "startMs": 2000, "endMs": 3000, "speaker": "S01", "text": "丙"},
                        {"id": "m2", "startMs": 3000, "endMs": 4000, "speaker": "", "text": "丁"},
                    ]
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        self.assertEqual(main(["mix", "--journal", str(self.journal_path), "--spec", str(mix)]), 0)
        self.assertEqual(main(["cover", "--journal", str(self.journal_path), "--duration-ms", "5000"]), 0)
        rows = {row["id"]: row for row in transcript_rows(self.journal_path)}
        self.assertEqual(rows["t1"]["speaker"], "林澈")
        self.assertEqual(rows["t2"]["speaker"], "周宁")
        self.assertEqual(rows["m2"]["speaker"], "未标注-m2")
        self.assertEqual(uncovered_ranges(5000, list(rows.values())), [])
        self.assertIn("缺段", rows["gap-4000-5000"]["text"])
        complete = self.journal_path.read_bytes()
        partial = '{"kind":"segment","id":"torn","startMs":1,"endMs":2,"speaker":"林澈","text":"半行","source":"unit-v1"}'.encode()
        self.journal_path.write_bytes(complete + partial)
        self.assertEqual(
            main(
                [
                    "export",
                    "--journal",
                    str(self.journal_path),
                    "--transcript",
                    str(self.transcript_path),
                    "--text",
                    str(self.text_path),
                ]
            ),
            0,
        )
        recovered = self.transcript_path.read_text(encoding="utf-8")
        self.assertNotIn("torn", recovered)
        self.assertIn("未标注-m2", recovered)
        self.assertEqual((self.directory / "meeting.jsonl.partial").read_bytes(), partial)

    def test_transcribe_cancel_file_does_not_create_a_journal(self) -> None:
        cancel = self.directory / "cancel"
        cancel.write_text("1", encoding="utf-8")
        code = main(
            [
                "transcribe",
                "--journal",
                str(self.journal_path),
                "--audio",
                str(self.directory / "missing.wav"),
                "--reference-text",
                "预算不是 12 万。",
                "--python",
                "python3",
                "--model-dir",
                str(self.directory),
                "--actor",
                "主持人-林",
                "--source",
                "unit-v1",
                "--threads",
                "3",
                "--cancel-file",
                str(cancel),
            ]
        )
        self.assertEqual(code, 3)
        self.assertFalse(self.journal_path.exists())

    def test_fixture_phrases_round_trip_through_export(self) -> None:
        fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
        self.assertEqual(main(["init", "--journal", str(self.journal_path), "--source", fixture["source"]]), 0)
        self.assertEqual(main(["grant", "--journal", str(self.journal_path), "--actor", fixture["actor"]]), 0)
        for line in fixture["lines"]:
            command = "gap" if line["kind"] == "gap" else "append"
            self.assertEqual(
                main(
                    [
                        command,
                        "--journal",
                        str(self.journal_path),
                        "--id",
                        line["id"],
                        "--start-ms",
                        str(line["startMs"]),
                        "--end-ms",
                        str(line["endMs"]),
                        "--speaker",
                        line["speaker"],
                        "--text",
                        line["text"],
                    ]
                ),
                0,
            )
        self.assertEqual(
            main(
                [
                    "export",
                    "--journal",
                    str(self.journal_path),
                    "--transcript",
                    str(self.transcript_path),
                    "--text",
                    str(self.text_path),
                ]
            ),
            0,
        )
        text = self.text_path.read_text(encoding="utf-8")
        for phrase in ("不是 12 万", "12.5 万", "更正", "我反对", "[缺段]", "周五 18:00", "负责人仍是周宁", "未决：报价是否含税"):
            self.assertIn(phrase, text)
        rows = transcript_rows(self.transcript_path)
        self.assertEqual([row["id"] for row in rows], [line["id"] for line in fixture["lines"]])

    def _open_granted(self) -> SegmentJournal:
        journal = SegmentJournal.create(self.journal_path, source="unit-v1")
        journal.grant("主持人-林")
        return journal

    def _restore_env(self, key: str, previous: str | None) -> None:
        if previous is None:
            os.environ.pop(key, None)
        else:
            os.environ[key] = previous


if __name__ == "__main__":
    unittest.main()
