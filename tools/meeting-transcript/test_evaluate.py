from unittest import TestCase

from evaluate import evaluate, units


class ReferenceTest(TestCase):
    def test_reorder_speakers_never_replace_recognition_with_corrections(self):
        ref = [{"start": 2, "text": "三四"}, {"start": 0, "text": "一二"}]
        rows = [
            {"firstFrame": 0, "endFrame": 16, "kind": "gap", "text": "not speech"},
            {
                "firstFrame": 16,
                "endFrame": 48,
                "kind": "segment",
                "text": "一二、三",
                "correction": "一二三四",
                "translation": {"text": "one two three"},
            },
        ]
        score = evaluate(ref, rows, "cer")
        self.assertEqual(score["cer"], 0.25)
        self.assertEqual(score["untranscribedSecondsIncludingSilence"], 0.001)
        self.assertEqual(score["translatedSegments"], 1)
        rows[1]["firstFrame"] = 15
        with self.assertRaises(ValueError):
            evaluate(ref, rows, "cer")

    def test_case_apostrophes_and_digits(self):
        self.assertEqual(units("Don’t, don't. １２!", "wer"), ["dont", "dont", "12"])
