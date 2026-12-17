"""A recoverable recording must retain its recovery files across every export."""
import tempfile
import unittest
from pathlib import Path

from cli import main
from journal import SegmentJournal


class ExportPathTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.log = self.root / "call.jsonl"
        journal = SegmentJournal.create(self.log, source="panel")
        journal.grant("周")
        journal.append(id="s", speaker="周", start_ms=0, end_ms=900, text="继续讨论。")
        self.prefix = self.log.read_bytes()
        self.tail = b'{"kind":"rev'
        self.torn = self.prefix + self.tail
        self.rows = self.root / "rows.jsonl"

    def export(self, dest):
        return main(["export", "--journal", str(self.log), "--transcript", str(self.rows), "--text", str(dest)])

    def test_hardlink_to_inode_before_recovery(self):
        self.log.write_bytes(self.torn)
        old = self.root / "old"
        old.hardlink_to(self.log)
        self.assertEqual(self.export(old), 1)
        self.assertEqual(old.read_bytes(), self.torn)
        self.assertEqual(self.log.read_bytes(), self.prefix)
        self.assertFalse(self.rows.exists())

    def test_protect_recovery_and_numbered_copies_through_aliases(self):
        self.log.write_bytes(self.torn)
        Path(str(self.log) + ".original").write_bytes(b"earlier")
        SegmentJournal.open(self.log)
        copies = list(self.root.glob("call.jsonl.*"))
        self.assertEqual(len(copies), 4)
        for copy in copies:
            for kind in ("direct", "symlink", "hardlink"):
                with self.subTest(copy=copy.name, kind=kind):
                    output = self.root / (copy.name + "." + kind)
                    if kind == "symlink":
                        output.symlink_to(copy.name)
                    elif kind == "hardlink":
                        output.hardlink_to(copy)
                    else:
                        output = copy
                    before = copy.read_bytes()
                    self.assertEqual(self.export(output), 1)
                    self.assertEqual(before, copy.read_bytes())
                    self.assertFalse(self.rows.exists())

    def test_uncreated_names_stay_available_for_recovery(self):
        for suffix in (".suspended", ".original", ".partial", ".partial-abcdef123456"):
            with self.subTest(suffix=suffix):
                output = Path(str(self.log) + suffix)
                self.assertEqual(self.export(output), 1)
                self.assertEqual(main(["offline-export", "--journal", str(self.log), "--out", str(output)]), 1)
                self.assertEqual(main(["errata-add", "--journal", str(self.log), "--errata", str(output),
                                       "--id", "s", "--note", "待核对", "--actor", "周"]), 1)
                self.assertFalse(output.exists())
                self.assertFalse(self.rows.exists())

    def test_errata_view_and_dangling_link_cannot_create_a_marker(self):
        notes = self.root / "errata"
        marker = Path(str(self.log) + ".suspended")
        alias = self.root / "alias"
        alias.symlink_to(marker)
        self.assertEqual(self.export(alias), 1)
        self.assertEqual(main(["errata-add", "--journal", str(self.log), "--errata", str(notes),
                               "--id", "s", "--note", "待核对", "--actor", "周"]), 0)
        self.assertEqual(main(["errata-view", "--journal", str(self.log),
                               "--errata", str(notes), "--out", str(marker)]), 1)
        self.assertFalse(marker.exists())
        self.assertFalse(self.rows.exists())

    def test_ordinary_names_and_repeat_exports_still_work(self):
        output = self.root / "call.jsonl.original.txt"
        self.assertEqual(self.export(output), 0)
        self.assertEqual(self.export(output), 0)
        self.assertIn("继续讨论。", output.read_text(encoding="utf-8"))
