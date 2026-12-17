"""A transcript citation must be reproducible from the selected journal and corrections."""
import hashlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import offline_export as views
from journal import SegmentJournal


class BindingTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.log = self.root / "journal"
        self.notes = self.root / "corrections"
        self.view = self.root / "view"
        journal = SegmentJournal.create(self.log, source="design")
        journal.grant("林")
        journal.append(id="s1", speaker="林", start_ms=0, end_ms=2500, text="预算十二万。")
        journal.append(id="s2", speaker="周", start_ms=2300, end_ms=3000, text="还没定。")

    def add(self, text, key="s1"):
        views.add_erratum(self.log, self.notes, segment_id=key, note=text, actor="周")

    def render(self):
        views.render_errata_view(self.log, self.notes, self.view)
        return views.parse_export(self.view.read_text(encoding="utf-8"))

    def test_unicode_json_lines_roundtrip(self):
        note = "审议中\u0085尚未通过\u2028金额\u2029未定"
        self.add(note)
        row = self.render()["rows"][0]
        self.assertEqual(row["note"], note)
        self.assertEqual(row["text"], "预算十二万。")

    def test_snapshot_hashes_are_exact(self):
        self.add("未通过")
        doc = self.render()
        for path, field in [(self.log, "journalSha256"), (self.notes, "errataSha256")]:
            self.assertEqual(doc[field], hashlib.sha256(path.read_bytes()).hexdigest())
        self.assertEqual(views.verify_errata_view(self.log, self.notes, self.view), doc)

    def test_cannot_remove_a_note_or_substitute_original(self):
        self.add("未通过")
        self.render()
        self.view.write_bytes(self.view.read_bytes().replace("未通过".encode(), b""))
        with self.assertRaises(views.OfflineExportError):
            views.verify_errata_view(self.log, self.notes, self.view)
        original = self.root / "original"
        views.export_offline(self.log, original)
        with self.assertRaises(views.OfflineExportError):
            views.verify_errata_view(self.log, self.notes, original)

    def test_later_revision_and_another_journal(self):
        self.add("未通过")
        self.render()
        self.add("待周一讨论", "s2")
        with self.assertRaises(views.OfflineExportError):
            views.verify_errata_view(self.log, self.notes, self.view)
        fresh = self.root / "fresh"
        views.render_errata_view(self.log, self.notes, fresh)
        SegmentJournal.open(self.log).revoke("林")
        with self.assertRaises(views.OfflineExportError):
            views.verify_errata_view(self.log, self.notes, fresh)

    def test_export_must_never_enter_writable_recovery(self):
        with patch.object(SegmentJournal, "open", side_effect=AssertionError("writable open")):
            self.add("未通过")
            self.render()
            views.verify_errata_view(self.log, self.notes, self.view)

    def test_no_empty_correction_set_or_crlf_normalization(self):
        self.add("未通过")
        original = self.notes.read_bytes()
        for invalid in [original.split(b"\n", 1)[0] + b"\n", original.replace(b"\n", b"\r\n")]:
            self.notes.write_bytes(invalid)
            with self.assertRaises(views.OfflineExportError):
                self.render()
            self.assertFalse(self.view.exists())

    def test_external_note_cannot_insert_view_fields(self):
        self.add("未通过")
        self.notes.write_bytes(self.notes.read_bytes().replace("未通过".encode(), b"ok\\nendrow"))
        with self.assertRaises(views.OfflineExportError):
            self.render()
        self.assertFalse(self.view.exists())
