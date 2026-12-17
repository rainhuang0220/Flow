import hashlib
import json
from unittest import TestCase

from memory_asr import MemoryASR
from test_local_notes import capture, source


def packet(pcm):
    frames = len(pcm) // 2
    h = capture()
    h.update(
        frames=frames,
        turns=[dict(source(7, 1, 0), end=frames)],
        pcmSha256=hashlib.sha256(pcm).hexdigest(),
    )
    header = json.dumps(h).encode()
    return len(header).to_bytes(4, "little") + header + pcm


class MossInterval(TestCase):
    def decode(self, raw):
        from memory_asr import isolated_segments

        return isolated_segments(raw, lambda text: [], 48000)

    def test_unlabelled_single_interval_keeps_only_track_identity(self):
        raw = "[0.00]please send the revised budget by friday[2.62]"
        items = self.decode(raw)
        self.assertEqual(items[0].speaker, "")
        engine = MemoryASR(None)
        engine.recognize = lambda pcm: items
        rows = engine(packet(b"\x01\x00" * 48000))["rows"]
        self.assertEqual([r["kind"] for r in rows], ["segment", "gap"])
        self.assertEqual(rows[0]["participantId"], 7)
        self.assertEqual(rows[0]["text"], "please send the revised budget by friday")
        self.assertEqual(rows[1]["firstFrame"], 41920)

    def test_no_repair_for_ambiguous_or_invalid_output(self):
        for raw in (
            "[0]a[1][1]b[2]",
            "[0][Sxx]hello[1]",
            "[0] [1]",
            "[0]a[3.0001]",
            "[1]a[1]",
            "[2]a[1]",
            "[0]a[inf]",
            "[0]a",
            "[-1]a[1]",
            "[0]a\nb[1]",
            "unparsed [0]a[1]",
            "[0]a[1] trailing",
        ):
            with self.subTest(raw=raw):
                self.assertEqual(self.decode(raw), [])

    def test_preserve_normal_diarized_result(self):
        from memory_asr import isolated_segments

        output = [object()]
        self.assertIs(
            isolated_segments("[0][S01]abc[1]", lambda text: output, 16000), output
        )
