"""Directed checks for a read-only export and a separate errata file.

The corpus is fixed in offline_corpus.py. This module does not load a model.
"""

from __future__ import annotations

import hashlib
import io
import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

from cli import main
from journal import SegmentJournal
from offline_corpus import (
    D26_EXCLUDED_TEXT,
    D26_ROWS,
    D35_ROWS,
    D44_ROWS,
    GRANT_ACTOR,
    JOURNAL_A_ROWS,
    JOURNAL_A_SOURCE,
    JOURNAL_B_SOURCE,
    JOURNAL_C_SOURCE,
    MARKUP_ROW,
    OVERLAP_IDS,
)
from offline_export import (
    FORMAT_VERSION,
    OfflineExportError,
    __version__,
    _annotate,
    add_erratum,
    evidence_id,
    export_offline,
    parse_export,
    render_document,
    render_errata_view,
    verify_errata_view,
)

ERRATA_ACTOR = "校对-周"
NOTE_SEG_01 = "原句里的 12 万保留。勘误只写在旁边：数字仍未决。"
NOTE_SEG_03 = "source:synthetic-zh-meeting-v1 仍是本会。"
ESCAPES = (
    ("&", "&amp;"),
    ("<", "&lt;"),
    (">", "&gt;"),
    ("\\", "&#92;"),
    ("*", "&#42;"),
    ("_", "&#95;"),
    ("`", "&#96;"),
    ("[", "&#91;"),
    ("]", "&#93;"),
    ("(", "&#40;"),
    (")", "&#41;"),
    ("#", "&#35;"),
    ("!", "&#33;"),
    ("|", "&#124;"),
    ("~", "&#126;"),
    ("{", "&#123;"),
    ("}", "&#125;"),
)
RAW_MARKUP = (
    "<b>",
    "</b>",
    "*强调*",
    "_斜体_",
    "`code`",
    "[链接](x)",
    "{花}",
    "|管|",
    "#标题",
    "!惊",
    "A&B",
    "林&<澈>",
    "<v 伪造发言人>",
    "A-->B",
)


def expected_escape(value: str) -> str:
    table = dict(ESCAPES)
    return "".join(table.get(char, char) for char in value)


def expected_evidence(source: str, row: dict) -> str:
    payload = {
        "endMs": row["endMs"],
        "id": row["id"],
        "kind": row["kind"],
        "source": source,
        "speaker": row["speaker"],
        "startMs": row["startMs"],
        "text": row["text"],
    }
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def overlap_length(left: dict, right: dict) -> int:
    if left["startMs"] < right["endMs"] and right["startMs"] < left["endMs"]:
        return min(left["endMs"], right["endMs"]) - max(left["startMs"], right["startMs"])
    return 0


def build_journal(directory: Path, name: str, source: str, rows: tuple[dict, ...] | list[dict]) -> Path:
    path = directory / name
    journal = SegmentJournal.create(path, source=source)
    journal.grant(GRANT_ACTOR)
    for row in rows:
        if row["kind"] == "gap":
            journal.mark_gap(
                id=row["id"],
                start_ms=row["startMs"],
                end_ms=row["endMs"],
                speaker=row["speaker"],
                text=row["text"],
            )
        else:
            journal.append(
                id=row["id"],
                start_ms=row["startMs"],
                end_ms=row["endMs"],
                speaker=row["speaker"],
                text=row["text"],
            )
    return path


class OfflineExportTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.journal = build_journal(self.root, "meeting-a.jsonl", JOURNAL_A_SOURCE, JOURNAL_A_ROWS)
        self.export_path = self.root / "original.txt"

    def export(self) -> dict:
        status = export_offline(self.journal, self.export_path)
        self.assertIn(status, ("written", "exists"))
        return parse_export(self.export_path.read_text(encoding="utf-8"))

    def test_versions_and_corpus_size(self) -> None:
        self.assertEqual(__version__, "0.2.0")
        self.assertEqual(FORMAT_VERSION, 2)
        self.assertEqual(len(D35_ROWS), 16)
        self.assertEqual(len(JOURNAL_A_ROWS), 19)
        self.assertEqual(len(D26_ROWS), 10)
        self.assertEqual(len(D44_ROWS), 4)
        self.assertEqual(len(OVERLAP_IDS), 10)

    def test_a_fields_follow_the_timeline(self) -> None:
        document = self.export()
        self.assertEqual(document["role"], "original")
        self.assertEqual(document["source"], JOURNAL_A_SOURCE)
        self.assertEqual(len(document["rows"]), 19)
        for copied, parsed in zip(JOURNAL_A_ROWS, document["rows"], strict=True):
            for key in ("id", "kind", "startMs", "endMs", "speaker", "text"):
                self.assertEqual(parsed[key], copied[key])
            self.assertEqual(parsed["note"], "")
        self.assertEqual([row["id"] for row in document["rows"][:2]], ["seg-01", "ms-edge"])
        self.assertEqual(document["rows"][-1]["id"], "md-01")
        ids = [row["id"] for row in document["rows"]]
        self.assertLess(ids.index("tie-a"), ids.index("tie-b"))
        edge = next(row for row in document["rows"] if row["id"] == "edge-01")
        self.assertEqual(edge["text"], " 首尾保留。负责人仍是周宁。 ")
        arrow = next(row for row in document["rows"] if row["id"] == "arrow-01")
        self.assertIn("→", arrow["text"])

    def test_b_markup_round_trip(self) -> None:
        export_offline(self.journal, self.export_path)
        text = self.export_path.read_text(encoding="utf-8")
        self.assertIn("speaker=" + expected_escape(MARKUP_ROW["speaker"]), text)
        self.assertIn("text=" + expected_escape(MARKUP_ROW["text"]), text)
        for raw in RAW_MARKUP:
            self.assertNotIn(raw, text)
        parsed = parse_export(text)
        markup = next(row for row in parsed["rows"] if row["id"] == "md-01")
        self.assertEqual(markup["speaker"], MARKUP_ROW["speaker"])
        self.assertEqual(markup["text"], MARKUP_ROW["text"])
        tampered = text.replace("林澈", "林澈&foo;", 1)
        with self.assertRaises(OfflineExportError) as caught:
            parse_export(tampered)
        self.assertEqual(str(caught.exception), "escape")

    def test_c_unknown_speakers_are_not_filled_in(self) -> None:
        rows = {row["id"]: row for row in self.export()["rows"]}
        self.assertEqual(rows["gap-01"]["speaker"], "")
        self.assertEqual(rows["gap-02"]["speaker"], "")
        self.assertEqual(rows["unk-literal"]["speaker"], "未知")
        self.assertEqual(rows["unk-mix"]["speaker"], "未标注-unk-mix")
        for segment_id in ("gap-01", "gap-02", "unk-literal", "unk-mix"):
            self.assertTrue(rows[segment_id]["unknownSpeaker"])
        self.assertFalse(rows["md-01"]["unknownSpeaker"])
        self.assertNotEqual(rows["unk-mix"]["speaker"], rows["unk-literal"]["speaker"])
        for row in rows.values():
            self.assertNotEqual(row["speaker"], GRANT_ACTOR)

    def test_d_overlap_flags_match_half_open_intervals(self) -> None:
        rows = self.export()["rows"]
        by_id = {row["id"]: row for row in rows}
        flagged = set()
        for row in rows:
            others = [other for other in rows if other["id"] != row["id"]]
            geometric = any(overlap_length(row, other) > 0 for other in others)
            self.assertEqual(row["overlap"], geometric)
            if geometric:
                flagged.add(row["id"])
        self.assertEqual(flagged, set(OVERLAP_IDS))
        self.assertEqual(overlap_length(by_id["seg-01"], by_id["seg-02"]), 200)
        self.assertEqual(overlap_length(by_id["seg-01"], by_id["ms-edge"]), 1)
        self.assertEqual(overlap_length(by_id["same-a"], by_id["same-b"]), 1500)
        self.assertEqual(overlap_length(by_id["seg-04"], by_id["seg-05"]), 1200)
        self.assertEqual(overlap_length(by_id["tie-a"], by_id["tie-b"]), 1000)
        self.assertEqual(overlap_length(by_id["same-a"], by_id["seg-03"]), 600)
        self.assertEqual(overlap_length(by_id["hour-cross"], by_id["gap-02"]), 0)

    def test_e_gaps_stay_gaps(self) -> None:
        rows = self.export()["rows"]
        gaps = [row for row in rows if row["kind"] == "gap"]
        self.assertEqual([row["id"] for row in gaps], ["gap-01", "gap-02"])
        for row in gaps:
            self.assertEqual(row["text"], "[缺段]")
        self.assertEqual(len(rows), len(JOURNAL_A_ROWS))
        for source, sample in (
            (JOURNAL_B_SOURCE, D26_ROWS),
            (JOURNAL_C_SOURCE, D44_ROWS),
        ):
            path = build_journal(self.root, source + ".jsonl", source, sample)
            export_offline(path, self.root / (source + ".txt"))
            parsed = parse_export((self.root / (source + ".txt")).read_text(encoding="utf-8"))
            self.assertEqual([row for row in parsed["rows"] if row["kind"] == "gap"], [])

    def test_f_evidence_is_bound_to_the_source(self) -> None:
        rows = self.export()["rows"]
        for copied, parsed in zip(JOURNAL_A_ROWS, rows, strict=True):
            digest = expected_evidence(JOURNAL_A_SOURCE, copied)
            self.assertEqual(parsed["evidence"], digest)
            self.assertEqual(len(digest), 64)
            self.assertNotEqual(digest, expected_evidence(JOURNAL_B_SOURCE, copied))
            self.assertEqual(evidence_id(JOURNAL_A_SOURCE, copied), digest)
        again = self.root / "second.txt"
        export_offline(self.journal, again)
        second = parse_export(again.read_text(encoding="utf-8"))
        self.assertEqual([row["evidence"] for row in rows], [row["evidence"] for row in second["rows"]])

    def test_g_export_is_idempotent(self) -> None:
        self.assertEqual(export_offline(self.journal, self.export_path), "written")
        first = self.export_path.read_bytes()
        self.assertEqual(export_offline(self.journal, self.export_path), "exists")
        self.assertEqual(self.export_path.read_bytes(), first)
        text = first.decode("utf-8")
        self.assertEqual(render_document(parse_export(text)), text)
        self.assertFalse(first.startswith(b"\xef\xbb\xbf"))
        self.assertNotIn(b"\r", first)
        self.assertTrue(first.endswith(b"\n"))

    def test_h_export_does_not_change_a_journal(self) -> None:
        before = self.journal.read_bytes()
        names = {path.name for path in self.root.iterdir()}
        export_offline(self.journal, self.export_path)
        self.assertEqual(self.journal.read_bytes(), before)
        created = {path.name for path in self.root.iterdir()} - names
        self.assertEqual(created, {"original.txt"})
        torn_path = self.root / "torn.jsonl"
        torn = before[:-1]
        self.assertFalse(torn.endswith(b"\n"))
        torn_path.write_bytes(torn)
        out = self.root / "torn-out.txt"
        with self.assertRaises(OfflineExportError) as caught:
            export_offline(torn_path, out)
        self.assertEqual(str(caught.exception), "unterminated")
        self.assertEqual(torn_path.read_bytes(), torn)
        self.assertFalse(out.exists())
        for suffix in (".original", ".partial", ".suspended", ".truncating"):
            self.assertFalse(Path(str(torn_path) + suffix).exists())

    def _errata(self) -> Path:
        path = self.root / "errata.jsonl"
        rows = {row["id"]: row for row in JOURNAL_A_ROWS}
        note_seg_05 = "evidence:" + expected_evidence(JOURNAL_A_SOURCE, rows["seg-05"])
        self.assertEqual(add_erratum(self.journal, path, segment_id="seg-01", note=NOTE_SEG_01, actor=ERRATA_ACTOR), "written")
        self.assertEqual(add_erratum(self.journal, path, segment_id="seg-03", note=NOTE_SEG_03, actor=ERRATA_ACTOR), "written")
        self.assertEqual(add_erratum(self.journal, path, segment_id="seg-05", note=note_seg_05, actor=ERRATA_ACTOR), "written")
        return path

    def test_i_errata_keeps_the_recognition(self) -> None:
        before_journal = self.journal.read_bytes()
        self.assertEqual(export_offline(self.journal, self.export_path), "written")
        before_export = self.export_path.read_bytes()
        errata = self._errata()
        self.assertEqual(self.journal.read_bytes(), before_journal)
        self.assertEqual(self.export_path.read_bytes(), before_export)
        lines = errata.read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(lines), 4)
        for line in lines:
            self.assertEqual(
                line,
                json.dumps(json.loads(line), ensure_ascii=False, separators=(",", ":"), sort_keys=True),
            )
        header = json.loads(lines[0])
        self.assertEqual(header["kind"], "header")
        self.assertEqual(header["version"], 1)
        self.assertEqual(header["source"], JOURNAL_A_SOURCE)
        self.assertEqual(header["actor"], ERRATA_ACTOR)
        self.assertEqual(header["journalSha256"], hashlib.sha256(before_journal).hexdigest())
        first = json.loads(lines[1])
        self.assertEqual(first["originalText"], "今晚只对三件事。预算不是 12 万。")
        self.assertEqual(first["note"], NOTE_SEG_01)
        self.assertEqual(first["evidence"], expected_evidence(JOURNAL_A_SOURCE, JOURNAL_A_ROWS[0]))
        view = self.root / "errata-view.txt"
        self.assertEqual(render_errata_view(self.journal, errata, view), "written")
        view_text = view.read_text(encoding="utf-8")
        self.assertEqual(render_document(parse_export(view_text)), view_text)
        parsed = parse_export(view_text)
        self.assertEqual(parsed["role"], "errata")
        by_id = {row["id"]: row for row in parsed["rows"]}
        self.assertEqual(by_id["seg-01"]["text"], "今晚只对三件事。预算不是 12 万。")
        self.assertEqual(by_id["seg-01"]["note"], NOTE_SEG_01)
        self.assertEqual(by_id["seg-02"]["note"], "")
        self.assertEqual(by_id["seg-03"]["note"], NOTE_SEG_03)
        self.assertTrue(by_id["seg-05"]["note"].startswith("evidence:"))
        self.assertEqual(len(by_id["seg-05"]["note"]), len("evidence:") + 64)

    def test_j_same_erratum_is_not_appended_twice(self) -> None:
        errata = self._errata()
        before = errata.read_bytes()
        self.assertEqual(
            add_erratum(self.journal, errata, segment_id="seg-01", note=NOTE_SEG_01, actor=ERRATA_ACTOR),
            "exists",
        )
        self.assertEqual(errata.read_bytes(), before)

    def test_k_conflict_keeps_the_errata_file(self) -> None:
        errata = self._errata()
        before = errata.read_bytes()
        for note, actor in (
            ("另一条勘误。", ERRATA_ACTOR),
            (NOTE_SEG_01, "校对-林"),
        ):
            with self.assertRaises(OfflineExportError) as caught:
                add_erratum(self.journal, errata, segment_id="seg-01", note=note, actor=actor)
            self.assertEqual(str(caught.exception), "conflict")
            self.assertEqual(errata.read_bytes(), before)

    def test_citations_match_whole_digest_tokens_before_writing(self) -> None:
        local = expected_evidence(JOURNAL_A_SOURCE, JOURNAL_A_ROWS[0])
        foreign = expected_evidence(JOURNAL_B_SOURCE, D26_ROWS[0])
        for n, digest in enumerate([local + "a", foreign.upper(), "\u200b" + foreign, "", local[:-1], local + "z"]):
            path = self.root / f"reject-{n}.jsonl"
            with self.subTest(digest=digest):
                with self.assertRaisesRegex(OfflineExportError, "cross-meeting"):
                    add_erratum(self.journal, path, segment_id="seg-04", note=f"见 evidence:{local}，另见 evidence:{digest}。",
                                actor=ERRATA_ACTOR)
                self.assertFalse(path.exists())
        add_erratum(self.journal, self.root / "valid.jsonl", segment_id="seg-04",
                    note=f"见“evidence:{local}”及（evidence:{local}）。", actor=ERRATA_ACTOR)

    def test_l_cross_meeting_and_other_rejections(self) -> None:
        journal_before = self.journal.read_bytes()
        errata = self._errata()
        before = errata.read_bytes()
        journal_b = build_journal(self.root, "meeting-b.jsonl", JOURNAL_B_SOURCE, D26_ROWS)
        foreign = expected_evidence(JOURNAL_B_SOURCE, D26_ROWS[0])
        self.assertEqual(D26_ROWS[0]["id"], "seg-a1")
        export_offline(journal_b, self.root / "b.txt")
        parsed_b = parse_export((self.root / "b.txt").read_text(encoding="utf-8"))
        self.assertEqual(parsed_b["rows"][0]["evidence"], foreign)

        header_path = self.root / "header-foreign.jsonl"
        lines = errata.read_text(encoding="utf-8").splitlines()
        header = json.loads(lines[0])
        header["source"] = JOURNAL_B_SOURCE
        lines[0] = json.dumps(header, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        header_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        view = self.root / "rejected-view.txt"
        with self.assertRaises(OfflineExportError) as caught:
            render_errata_view(self.journal, header_path, view)
        self.assertEqual(str(caught.exception), "cross-meeting")
        self.assertFalse(view.exists())

        with self.assertRaises(OfflineExportError) as caught:
            add_erratum(
                self.journal,
                errata,
                segment_id="seg-04",
                note="见 evidence:" + foreign,
                actor=ERRATA_ACTOR,
            )
        self.assertEqual(str(caught.exception), "cross-meeting")
        self.assertEqual(errata.read_bytes(), before)

        with self.assertRaises(OfflineExportError) as caught:
            add_erratum(
                self.journal,
                errata,
                segment_id="seg-04",
                note="见 source:f10-d26-fixture-v1",
                actor=ERRATA_ACTOR,
            )
        self.assertEqual(str(caught.exception), "cross-meeting")
        self.assertEqual(errata.read_bytes(), before)

        swapped = self.root / "swapped.jsonl"
        body = errata.read_text(encoding="utf-8").splitlines()
        item = json.loads(body[1])
        item["evidence"] = foreign
        body[1] = json.dumps(item, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        swapped.write_text("\n".join(body) + "\n", encoding="utf-8")
        with self.assertRaises(OfflineExportError) as caught:
            render_errata_view(self.journal, swapped, view)
        self.assertEqual(str(caught.exception), "cross-meeting")
        self.assertFalse(view.exists())
        self.assertEqual(errata.read_bytes(), before)
        self.assertEqual(self.journal.read_bytes(), journal_before)

        changed = json.loads(body[1])
        changed["evidence"] = expected_evidence(JOURNAL_A_SOURCE, JOURNAL_A_ROWS[0])
        changed["originalText"] = "今晚只对两件事。"
        body[1] = json.dumps(changed, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        recog = self.root / "recog.jsonl"
        recog.write_text("\n".join(body) + "\n", encoding="utf-8")
        with self.assertRaises(OfflineExportError) as caught:
            render_errata_view(self.journal, recog, view)
        self.assertEqual(str(caught.exception), "recognition-mismatch")
        self.assertFalse(view.exists())

        fresh = self.root / "missing.jsonl"
        with self.assertRaises(OfflineExportError) as caught:
            add_erratum(self.journal, fresh, segment_id="missing-seg", note="不存在的段。", actor=ERRATA_ACTOR)
        self.assertEqual(str(caught.exception), "unknown-id")
        self.assertFalse(fresh.exists())
        with self.assertRaises(OfflineExportError) as caught:
            add_erratum(self.journal, errata, segment_id="missing-seg", note="不存在的段。", actor=ERRATA_ACTOR)
        self.assertEqual(str(caught.exception), "unknown-id")
        self.assertEqual(errata.read_bytes(), before)

    def test_m_d26_uses_the_mono_clock_and_display_name(self) -> None:
        path = build_journal(self.root, "d26.jsonl", JOURNAL_B_SOURCE, D26_ROWS)
        export_offline(path, self.root / "d26.txt")
        rows = parse_export((self.root / "d26.txt").read_text(encoding="utf-8"))["rows"]
        self.assertEqual(
            [row["id"] for row in rows],
            ["seg-a1", "seg-a2", "seg-a3", "seg-u1", "seg-b1", "seg-b2", "seg-b3", "seg-c1", "seg-c2", "seg-c3"],
        )
        self.assertTrue(all(row["overlap"] is False for row in rows))
        by_id = {row["id"]: row for row in rows}
        self.assertEqual(by_id["seg-c2"]["speaker"], "林知夏")
        self.assertIn("苏晚", by_id["seg-c2"]["text"])
        self.assertEqual(by_id["seg-u1"]["speaker"], "林知夏")
        self.assertFalse(by_id["seg-u1"]["unknownSpeaker"])
        blob = "\n".join(row["text"] for row in rows)
        for text in D26_EXCLUDED_TEXT:
            self.assertNotIn(text, blob)

    def test_n_d44_keeps_both_overlapping_words(self) -> None:
        path = build_journal(self.root, "d44.jsonl", JOURNAL_C_SOURCE, D44_ROWS)
        export_offline(path, self.root / "d44.txt")
        rows = parse_export((self.root / "d44.txt").read_text(encoding="utf-8"))["rows"]
        self.assertEqual([row["id"] for row in rows], ["a-xing", "b-xing", "a-ba", "b-ba"])
        self.assertEqual([row["text"] for row in rows], ["行", "行", "吧", "吧"])
        self.assertEqual([row["speaker"] for row in rows], ["沈昭", "顾衡", "沈昭", "顾衡"])
        by_id = {row["id"]: row for row in rows}
        self.assertEqual(overlap_length(by_id["a-xing"], by_id["b-xing"]), 200)
        self.assertEqual(overlap_length(by_id["a-ba"], by_id["b-ba"]), 200)
        self.assertEqual(overlap_length(by_id["a-xing"], by_id["a-ba"]), 0)
        self.assertEqual(overlap_length(by_id["b-xing"], by_id["b-ba"]), 0)
        self.assertTrue(all(row["overlap"] is True for row in rows))

    def test_o_export_module_has_no_network_or_model_imports(self) -> None:
        source = Path(__file__).resolve().parent.joinpath("offline_export.py").read_text(encoding="utf-8")
        for banned in (
            "urllib",
            "socket",
            "torch",
            "whisper",
            "openai",
            "transformers",
            "fill_coverage",
            "subprocess",
        ):
            self.assertNotIn(banned, source)

    def test_p_cli_writes_export_and_rejects_a_foreign_source(self) -> None:
        before = self.journal.read_bytes()
        out = io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(main(["offline-export", "--journal", str(self.journal), "--out", str(self.export_path)]), 0)
        self.assertEqual(out.getvalue().strip(), "written")
        out = io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(main(["offline-export", "--journal", str(self.journal), "--out", str(self.export_path)]), 0)
        self.assertEqual(out.getvalue().strip(), "exists")
        errata = self.root / "cli-errata.jsonl"
        view = self.root / "cli-view.txt"
        self.assertEqual(
            main(
                [
                    "errata-add",
                    "--journal",
                    str(self.journal),
                    "--errata",
                    str(errata),
                    "--id",
                    "seg-01",
                    "--note",
                    NOTE_SEG_01,
                    "--actor",
                    ERRATA_ACTOR,
                ]
            ),
            0,
        )
        self.assertEqual(
            main(
                [
                    "errata-view",
                    "--journal",
                    str(self.journal),
                    "--errata",
                    str(errata),
                    "--out",
                    str(view),
                ]
            ),
            0,
        )
        parsed = parse_export(view.read_text(encoding="utf-8"))
        self.assertEqual(parsed["rows"][0]["text"], "今晚只对三件事。预算不是 12 万。")
        self.assertEqual(parsed["rows"][0]["note"], NOTE_SEG_01)
        rejected = self.root / "cli-foreign.jsonl"
        error = io.StringIO()
        with redirect_stderr(error):
            code = main(
                [
                    "errata-add",
                    "--journal",
                    str(self.journal),
                    "--errata",
                    str(rejected),
                    "--id",
                    "seg-04",
                    "--note",
                    "见 source:f10-d26-fixture-v1",
                    "--actor",
                    ERRATA_ACTOR,
                ]
            )
        self.assertEqual(code, 1)
        self.assertIn("cross-meeting", error.getvalue())
        self.assertFalse(rejected.exists())
        self.assertEqual(self.journal.read_bytes(), before)

    def test_q_errata_is_bound_to_the_journal_hash(self) -> None:
        errata = self._errata()
        before = errata.read_bytes()
        journal = SegmentJournal.open(self.journal)
        journal.append(id="after-errata", start_ms=30000000, end_ms=30001000, speaker="周宁", text="这行发生在勘误之后。")
        with self.assertRaises(OfflineExportError) as caught:
            add_erratum(self.journal, errata, segment_id="seg-04", note="日志已经变了。", actor=ERRATA_ACTOR)
        self.assertEqual(str(caught.exception), "journal-changed")
        self.assertEqual(errata.read_bytes(), before)

    def test_r_a_different_destination_is_left_alone(self) -> None:
        export_offline(self.journal, self.export_path)
        original = bytearray(self.export_path.read_bytes())
        original[20] = original[20] ^ 1
        self.export_path.write_bytes(original)
        with self.assertRaises(OfflineExportError) as caught:
            export_offline(self.journal, self.export_path)
        self.assertEqual(str(caught.exception), "dest-differs")
        self.assertEqual(self.export_path.read_bytes(), bytes(original))

    def test_s_zero_length_point_inside_a_segment_is_not_overlap(self) -> None:
        rows = (
            {"id": "long", "kind": "segment", "startMs": 0, "endMs": 5000, "speaker": "甲", "text": "长段"},
            {"id": "point", "kind": "segment", "startMs": 2500, "endMs": 2500, "speaker": "乙", "text": "内点"},
            {"id": "next", "kind": "segment", "startMs": 5000, "endMs": 6000, "speaker": "丙", "text": "相接"},
        )
        path = build_journal(self.root, "zero.jsonl", "k8-zero-unit", rows)
        export_offline(path, self.root / "zero.txt")
        parsed = parse_export((self.root / "zero.txt").read_text(encoding="utf-8"))
        by_id = {row["id"]: row for row in parsed["rows"]}
        self.assertEqual([row["id"] for row in parsed["rows"]], ["long", "point", "next"])
        self.assertEqual(overlap_length(by_id["long"], by_id["point"]), 0)
        self.assertFalse(by_id["point"]["overlap"])
        self.assertFalse(by_id["long"]["overlap"])
        self.assertFalse(by_id["next"]["overlap"])
        for row in rows:
            self.assertEqual(by_id[row["id"]]["evidence"], expected_evidence("k8-zero-unit", row))
            self.assertFalse(by_id[row["id"]]["unknownSpeaker"])
            self.assertEqual(by_id[row["id"]]["text"], row["text"])

        nested_rows = (
            {"id": "outer", "kind": "segment", "startMs": 0, "endMs": 10000, "speaker": "甲", "text": "外"},
            {"id": "inner", "kind": "segment", "startMs": 1000, "endMs": 2000, "speaker": "甲", "text": "内"},
            {"id": "pin", "kind": "segment", "startMs": 1500, "endMs": 1500, "speaker": "未知", "text": "点"},
            {"id": "edge", "kind": "segment", "startMs": 10000, "endMs": 10000, "speaker": "未标注-边", "text": "端点"},
        )
        nested_path = build_journal(self.root, "nested.jsonl", "k8-nest-unit", nested_rows)
        export_offline(nested_path, self.root / "nested.txt")
        nested = {row["id"]: row for row in parse_export((self.root / "nested.txt").read_text(encoding="utf-8"))["rows"]}
        self.assertTrue(nested["outer"]["overlap"])
        self.assertTrue(nested["inner"]["overlap"])
        self.assertFalse(nested["pin"]["overlap"])
        self.assertFalse(nested["edge"]["overlap"])
        self.assertTrue(nested["pin"]["unknownSpeaker"])
        self.assertTrue(nested["edge"]["unknownSpeaker"])
        self.assertEqual(overlap_length(nested["outer"], nested["inner"]), 1000)

        shuffled = [
            {"id": "c", "kind": "segment", "startMs": 4000, "endMs": 7000, "speaker": "丙", "text": "丙", "note": ""},
            {"id": "a", "kind": "segment", "startMs": 0, "endMs": 3000, "speaker": "甲", "text": "甲", "note": ""},
            {"id": "pin", "kind": "segment", "startMs": 1000, "endMs": 1000, "speaker": "乙", "text": "点", "note": ""},
            {"id": "b", "kind": "segment", "startMs": 2000, "endMs": 5000, "speaker": "乙", "text": "乙", "note": ""},
            {"id": "gap", "kind": "gap", "startMs": 7000, "endMs": 8000, "speaker": "", "text": "[缺段]", "note": ""},
        ]
        order = [row["id"] for row in shuffled]
        texts = [row["text"] for row in shuffled]
        _annotate("k8-shuffle", shuffled)
        self.assertEqual([row["id"] for row in shuffled], order)
        self.assertEqual([row["text"] for row in shuffled], texts)
        self.assertEqual(
            {row["id"]: row["overlap"] for row in shuffled},
            {"c": True, "a": True, "pin": False, "b": True, "gap": False},
        )
        gap = next(row for row in shuffled if row["id"] == "gap")
        self.assertTrue(gap["unknownSpeaker"])
        self.assertFalse(next(row for row in shuffled if row["id"] == "a")["unknownSpeaker"])
        for row in shuffled:
            self.assertEqual(row["evidence"], expected_evidence("k8-shuffle", row))

        errata = self.root / "zero-errata.jsonl"
        view = self.root / "zero-view.txt"
        self.assertEqual(add_erratum(path, errata, segment_id="long", note="原句保留。", actor=ERRATA_ACTOR), "written")
        self.assertEqual(render_errata_view(path, errata, view), "written")
        verified = verify_errata_view(path, errata, view)
        self.assertEqual(verified["role"], "errata")
        self.assertEqual(FORMAT_VERSION, 2)
        view_rows = {row["id"]: row for row in parse_export(view.read_text(encoding="utf-8"))["rows"]}
        self.assertFalse(view_rows["point"]["overlap"])
        self.assertEqual(view_rows["long"]["text"], "长段")
        self.assertEqual(view_rows["long"]["note"], "原句保留。")
        out = io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(
                main(["errata-verify", "--journal", str(path), "--errata", str(errata), "--view", str(view)]),
                0,
            )
        self.assertIn("journalSha256", out.getvalue())


if __name__ == "__main__":
    unittest.main()
