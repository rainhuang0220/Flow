"""Single-writer tests for consent when the recovery itself is interrupted."""
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from journal import (
    CorruptJournal, InvalidSegment, NotGranted, RecordingRevoked, SegmentJournal,
)
from record import transcript_rows


class RecoveryTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "meeting.jsonl"
        self.writer = SegmentJournal.create(self.path, source="m")
        self.writer.grant("a")
        self.prefix = self.path.read_bytes()
        self.revoke = b'{"kind":"revoke","actor":"a","source":"m"}'

    def tear(self, tail):
        self.path.write_bytes(self.prefix + tail)

    def interrupt_recovery(self, tail):
        self.tear(tail)
        replace = os.replace

        def interrupt(old, new):
            replace(old, new)
            if Path(new).samefile(self.path):
                raise InterruptedError("after replace")

        with patch("os.replace", side_effect=interrupt):
            with self.assertRaises(InterruptedError):
                SegmentJournal.open(self.path)

    def test_lost_newline_on_revoke_is_terminal_even_after_second_crash(self):
        self.interrupt_recovery(self.revoke)
        journal = SegmentJournal.open(self.path)
        with self.assertRaises(RecordingRevoked):
            journal.mark_gap(id="late", start_ms=0, end_ms=10)
        with self.assertRaises(RecordingRevoked):
            journal.grant("a")
        self.assertEqual(self.path.read_bytes(), self.prefix + self.revoke + b"\n")

    def test_interrupted_repair_cannot_turn_a_partial_revoke_into_permission(self):
        self.interrupt_recovery(self.revoke[:11])
        for _ in range(2):
            journal = SegmentJournal.open(self.path)
            with self.assertRaises(NotGranted):
                journal.mark_gap(id="late", start_ms=0, end_ms=10)
            with self.assertRaises(InvalidSegment):
                journal.grant("wrong")
        with self.assertRaises(NotGranted):
            journal.replay([{"op": "grant", "actor": "a"},
                            {"op": "append", "id": "late", "speaker": "a",
                             "text": "x", "startMs": 0, "endMs": 1}])
        self.assertEqual(self.path.read_bytes(), self.prefix)
        self.assertEqual(journal.grant("a"), "resumed")
        self.assertEqual(self.path.read_bytes(), self.prefix)
        self.assertEqual(SegmentJournal.open(self.path).mark_gap(
            id="new", start_ms=0, end_ms=10), "written")

    def test_revoke_while_suspended_is_terminal(self):
        self.tear(b'{"kind":"segment"')
        journal = SegmentJournal.open(self.path)
        self.assertEqual(journal.revoke("a"), "written")
        with self.assertRaises(RecordingRevoked):
            SegmentJournal.open(self.path).grant("a")

    def test_old_handle_cannot_append_after_new_handle_revoked(self):
        SegmentJournal.open(self.path).revoke("a")
        sealed = self.path.read_bytes()
        with self.assertRaises(CorruptJournal):
            self.writer.grant("a")
        with self.assertRaises(CorruptJournal):
            self.writer.mark_gap(id="late", start_ms=0, end_ms=10)
        self.assertEqual(self.path.read_bytes(), sealed)

    def test_two_tears_keep_both_originals_and_partial_bytes_private(self):
        first, second = b'{"ki', b'{"kind":"revoke"'
        for tail in (first, second):
            self.tear(tail)
            journal = SegmentJournal.open(self.path)
            self.assertEqual(journal.partial_tail, tail)
            self.assertEqual(journal.grant("a"), "resumed")
        for suffix, prefix in (("original", self.prefix), ("partial", b"")):
            copies = list(self.path.parent.glob(f"*.{suffix}*"))
            self.assertCountEqual([p.read_bytes() for p in copies], [prefix + first, prefix + second])
            if os.name == "posix":
                self.assertTrue(all(p.stat().st_mode & 0o077 == 0 for p in copies))

    def test_unicode_line_separators_inside_speech_are_not_jsonl_delimiters(self):
        text = "第一项\u2028第二项\u0085第三项\u2029结束"
        self.writer.append(id="s", start_ms=0, end_ms=1, speaker="a", text=text)
        self.assertEqual(SegmentJournal.open(self.path).timeline()[0]["text"], text)
        self.assertEqual(transcript_rows(self.path)[0]["text"], text)
        self.assertEqual(json.loads(self.path.read_bytes().split(b"\n")[2])["text"], text)
