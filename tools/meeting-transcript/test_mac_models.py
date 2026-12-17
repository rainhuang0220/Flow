"""CPU-only regression tests for the downloadable companion."""

import hashlib
import json
import tempfile
from pathlib import Path
from unittest import TestCase, mock

from mac_app import download, running_assistant
from mac_models import MacSource, clean_asr, translation_prompts
from text_minutes import from_request


class DownloadTests(TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.dest = self.root / "model"
        self.data = b"hello world"
        self.sha = hashlib.sha256(self.data).hexdigest()

    def fetch(self):
        download(
            "https://example.org/model", self.dest, len(self.data), self.sha, self.root
        )

    @mock.patch("mac_app.CHUNK", 4)
    def test_resume_verify_and_reuse(self):
        (self.root / (self.sha + ".part")).write_bytes(b"hell")
        (self.root / (self.sha + ".progress")).write_text("0\n")
        with mock.patch(
            "mac_app.read_part", side_effect=lambda u, i, n, s: self.data[i : i + n]
        ) as get:
            self.fetch()
            self.assertEqual({c.args[1] for c in get.call_args_list}, {4, 8})
            get.reset_mock()
            self.fetch()
            get.assert_not_called()
        self.assertEqual(self.dest.read_bytes(), self.data)

    def test_corrupt_download_never_replaces_previous_file(self):
        self.dest.write_bytes(b"old")
        with (
            mock.patch("mac_app.read_part", return_value=b"x" * len(self.data)),
            self.assertRaises(ValueError),
        ):
            self.fetch()
        self.assertEqual(self.dest.read_bytes(), b"old")
        self.assertEqual(list(self.root.iterdir()), [self.dest])

    def test_duplicate_launcher_refuses_second_model_and_recovers_after_exit(self):
        with running_assistant(self.root):
            with self.assertRaisesRegex(SystemExit, "已在运行"):
                with running_assistant(self.root):
                    self.fail("second model should not load")
        with running_assistant(self.root):
            pass

    def test_refuse_model_symlink(self):
        self.dest.symlink_to(self.root / "other")
        with self.assertRaises(ValueError):
            self.fetch()


class BilingualTests(TestCase):
    def test_automatic_mode_does_not_force_translation_of_code_switches(self):
        engine = object.__new__(MacSource)
        engine.model = mock.Mock()
        engine.model.generate.return_value = mock.Mock(
            text="请检查 the microphone。", generation_tokens=9
        )
        self.assertEqual(engine._listen([0] * 16000), "请检查 the microphone。")
        options = engine.model.generate.call_args.kwargs
        self.assertNotIn("language", options)
        self.assertIn("中文", options["system_prompt"])
        self.assertIn("English", options["system_prompt"])
        for _, source in translation_prompts("请检查 the microphone。", "en"):
            self.assertEqual(source, "请检查 the microphone。")

    def test_reject_cutoff_or_hallucinated_loop(self):
        for text, count in [("yes yes yes yes yes yes ", 12), ("truncated", 48)]:
            with self.assertRaises(ValueError):
                clean_asr(text, count, 48)

    def test_archive_contains_both_translations_without_influencing_minutes(self):
        row = {
            "id": "s1",
            "text": "Try again.",
            "correction": "Please try again.",
            "translation": {"text": "再试。", "target": "zh", "alerts": []},
            "correctedTranslation": {
                "text": "请再试一次。",
                "target": "zh",
                "alerts": [],
            },
        }
        raw = json.dumps({"saveLocal": True, "rows": [row]}).encode()
        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch("text_minutes.summarize") as model:
                reply = from_request(raw, None, tmp)
            model.assert_called_once()
            self.assertNotIn("translation", model.call_args.args[0][0])
            self.assertNotIn("correctedTranslation", model.call_args.args[0][0])
            self.assertNotIn("translation", reply["rows"][0])
            path = Path(tmp) / reply["saved"]
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            archived = json.loads(path.read_text())["rows"][0]
            for k, v in row.items():
                self.assertEqual(archived[k], v)
