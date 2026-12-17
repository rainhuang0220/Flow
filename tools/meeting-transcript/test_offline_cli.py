"""Exercise file handoff with a tiny subprocess, without importing model code."""
import hashlib
import json
import sys
import tempfile
import unittest
import wave
from pathlib import Path

from cli import main


class OfflineTranscriptTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.audio = self.root / "audio.wav"
        with wave.open(str(self.audio), "wb") as wav:
            wav.setparams((1, 2, 16000, 0, "NONE", ""))
            wav.writeframes(bytes(32000))
        self.journal = self.root / "meeting.jsonl"
        self.result = self.root / "metrics.json"
        self.interpreter = self.root / "fixture"
        self.payload = json.dumps({"segments": [
            {"text": "周五再定", "speaker": "S01", "start": 0, "end": 1},
        ]})
        self.engine(f"out.write_text({self.payload!r})")

    def engine(self, body):
        self.interpreter.write_text(
            f"#!{sys.executable}\nfrom pathlib import Path\nimport sys\n"
            "out = Path(sys.argv[sys.argv.index('--result') + 1])\n" + body + "\n"
        )
        self.interpreter.chmod(0o700)

    def transcribe(self, *options):
        return main([
            "transcribe", "--journal", str(self.journal), "--source", "synthetic",
            "--actor", "tester", "--audio", str(self.audio), "--threads", "1",
            "--model-dir", str(self.root), "--python", str(self.interpreter),
            "--result", str(self.result), *options,
        ])

    def speaker_input(self):
        return {
            "source": "synthetic", "audioSha256": hashlib.sha256(self.audio.read_bytes()).hexdigest(),
            "turns": [
                dict(startMs=a, endMs=b, peerId=peer, participantId=pid, displayName="同名",
                     floorGen=g, floorParticipantId=pid)
                for a, b, peer, pid, g in [(0, 300, "p", 17, 0), (300, 700, "q", 23, 1),
                                           (700, 1000, "p2", 17, 2)]
            ],
        }

    def with_map(self, data):
        path = self.root / "speakers.json"
        path.write_text(json.dumps(data))
        return self.transcribe("--speaker-map", str(path))

    def test_speaker_map_does_not_trust_anonymous_clusters_or_names(self):
        data = self.speaker_input()
        payload = {"segments": [
            dict(text=word, speaker="S01", start=t["startMs"]/1000, end=t["endMs"]/1000)
            for t, word in zip(data["turns"], ["报价", "我负责", "好的"])]}
        self.engine(f"out.write_text({json.dumps(payload)!r})")
        self.assertEqual(self.with_map(data), 0)
        rows = [json.loads(line) for line in (self.root / "transcript.jsonl").read_text().splitlines()]
        self.assertEqual([r["speaker"] for r in rows], ["同名（#17）", "同名（#23）", "同名（#17）"])
        report = json.loads(self.result.read_text())["speakerAttribution"]
        self.assertEqual([r["modelSpeaker"] for r in report["segments"]], ["S01"]*3)
        self.assertEqual([r["peerId"] for r in report["segments"]], ["p", "q", "p2"])
        self.assertEqual(report["mapSha256"], hashlib.sha256((self.root/"speakers.json").read_bytes()).hexdigest())

    def test_speaker_crossing_keeps_the_entire_sentence_unassigned(self):
        self.assertEqual(self.with_map(self.speaker_input()), 0)
        row = json.loads((self.root / "transcript.jsonl").read_text())
        self.assertEqual((row["speaker"], row["text"]), ("未标注-asr-01", "周五再定"))
        self.assertNotIn("participantId", json.loads(self.result.read_text())["speakerAttribution"]["segments"][0])

    def test_speaker_late_audio_no_grant_and_gap(self):
        data = self.speaker_input()
        data["turns"][0]["floorParticipantId"] = 23
        data["turns"][1]["floorParticipantId"] = None
        data["turns"].pop()
        payload = {"segments": [dict(text="收到", speaker="S01", start=a, end=b)
                                for a, b in [(0, .3), (.3, .7), (.7, 1)]]}
        self.engine(f"out.write_text({json.dumps(payload)!r})")
        self.assertEqual(self.with_map(data), 0)
        report = json.loads(self.result.read_text())["speakerAttribution"]
        self.assertEqual([r["reason"] for r in report["segments"]], ["floor-mismatch", "no-holder", "no-window"])
        self.assertTrue(all("participantId" not in r for r in report["segments"]))

    def test_speaker_map_fails_closed_before_model(self):
        for changes in ({"source":"other"}, {"audioSha256":"0"*64}, {"turns":None},
                        {"startMs":299}, {"endMs":1001}, {"floorGen":0}, {"peerId":"p"},
                        {"participantId":True}, {"displayName":"x\ny"}, {"raisedHand":True}):
            with self.subTest(changes=changes):
                data = self.speaker_input()
                (data if changes.keys() & data.keys() else data["turns"][1]).update(changes)
                self.assertEqual(self.with_map(data), 1)
                self.assertFalse((self.root / "meeting.infer.stdout").exists())
                self.assertFalse(self.journal.exists())

    def test_speaker_submillisecond_crossing_cannot_round_into_a_match(self):
        payload = {"segments": [dict(text="交接", speaker="S01", start=.2999, end=.6),
                                dict(text="交接", speaker="S02", start=.5, end=.7001)]}
        self.engine(f"out.write_text({json.dumps(payload)!r})")
        self.assertEqual(self.with_map(self.speaker_input()), 0)
        report = json.loads(self.result.read_text())["speakerAttribution"]
        self.assertEqual([r["reason"] for r in report["segments"]], ["cross-boundary"]*2)

    def test_speaker_uses_exact_engine_literals_before_display_rounding(self):
        payload = ('{"segments":['
                   '{"text":"甲","start":0.29999999999999998,"end":0.45},'
                   '{"text":"乙","start":0.52,"end":0.700000000000000000000000000000001},'
                   '{"text":"丙","start":7e-1,"end":1}]}')
        self.engine(f"out.write_text({payload!r})")
        self.assertEqual(self.with_map(self.speaker_input()), 0)
        report = json.loads(self.result.read_text())["speakerAttribution"]
        self.assertEqual([r["reason"] for r in report["segments"]],
                         ["cross-boundary", "cross-boundary", "matched"])
        self.assertEqual(report["segments"][2]["participantId"], 17)

    def test_speaker_map_with_fresh_journal_directory(self):
        self.journal = self.root / "new" / "meeting.jsonl"
        self.assertEqual(self.with_map(self.speaker_input()), 0)
        self.assertTrue(self.journal.is_file())

    def test_fresh_journal_directory_independent_of_engine_logs(self):
        self.journal = self.root / "nested" / "meeting.jsonl"
        path = self.root / "speakers.json"
        path.write_text(json.dumps(self.speaker_input()))
        self.assertEqual(self.transcribe("--speaker-map", str(path),
                                         "--stdout-file", str(self.root / "child.stdout"),
                                         "--stderr-file", str(self.root / "child.stderr")), 0)
        self.assertTrue(self.journal.is_file())

    def test_speaker_recheck_before_publication(self):
        self.engine(f"out.write_text({self.payload!r})\nPath({str(self.audio)!r}).write_bytes(b'changed')")
        self.assertEqual(self.with_map(self.speaker_input()), 1)
        self.assertFalse(self.journal.exists())

    def test_unscored_audio_exports_text_without_claiming_accuracy(self):
        self.assertEqual(self.transcribe(), 0)
        self.assertIn("周五再定", (self.root / "export.txt").read_text())
        result = json.loads(self.result.read_text())
        self.assertIsNone(result["cer"])
        self.assertIsNone(result["distance"])
        self.assertEqual(result["evaluation"], "unscored")

    def test_reference_still_enforces_error_threshold(self):
        self.assertEqual(self.transcribe("--reference-text", "今天通过"), 5)
        self.assertEqual(json.loads(self.result.read_text())["cer"], 1.0)

    def test_a_successful_child_without_output_cannot_replay_another_meeting(self):
        stale = self.root / "meeting.infer.engine.json"
        stale.write_text(self.payload)
        self.engine("pass")
        self.assertNotEqual(self.transcribe("--reference-text", "周五再定"), 0)
        self.assertFalse(self.journal.exists())
        self.assertEqual(stale.read_text(), self.payload)

    def test_an_existing_journal_cannot_be_replaced_by_the_export(self):
        self.journal.write_bytes(b'{"kind":"header","version":1,"source":"other"}\n')
        before = self.journal.read_bytes()
        self.assertNotEqual(self.transcribe("--reference-text", "周五再定", "--transcript", str(self.journal)), 0)
        self.assertEqual(self.journal.read_bytes(), before)

    def test_cancel_at_child_exit_writes_no_transcript(self):
        cancel = self.root / "cancel"
        self.engine(f"out.write_text({self.payload!r})\nPath({str(cancel)!r}).touch()")
        self.assertEqual(self.transcribe("--reference-text", "周五再定", "--cancel-file", str(cancel)), 3)
        self.assertFalse(self.journal.exists())

    def test_inference_cannot_publish_over_a_future_suspension_marker(self):
        marker = Path(str(self.journal) + ".suspended")
        self.assertEqual(self.transcribe("--result", str(marker)), 1)
        self.assertFalse(marker.exists())
        self.assertFalse(self.journal.exists())
        self.assertFalse((self.root / "meeting.infer.stdout").exists())

    def test_export_rejects_a_hard_link_to_the_original(self):
        self.assertEqual(main(["init", "--journal", str(self.journal), "--source", "fixture"]), 0)
        before = self.journal.read_bytes()
        alias = self.root / "same-file"
        alias.hardlink_to(self.journal)
        self.assertNotEqual(main(["export", "--journal", str(self.journal),
                                  "--text", str(alias), "--transcript", str(self.root / "rows")]), 0)
        self.assertEqual(self.journal.read_bytes(), before)

    def test_two_different_meetings_must_not_share_a_journal(self):
        self.assertEqual(main(["init", "--journal", str(self.journal), "--source", "earlier"]), 0)
        before = self.journal.read_bytes()
        self.assertNotEqual(self.transcribe("--reference-text", "周五再定"), 0)
        self.assertEqual(self.journal.read_bytes(), before)

    def check_incomplete(self, payload):
        self.engine(f"out.write_text({json.dumps(payload)!r})")
        self.assertNotEqual(self.transcribe("--reference-text", "周五再定"), 0)
        self.assertFalse(self.journal.exists())
        self.assertTrue((self.root / "meeting.infer.engine.json").is_file())

    def test_dont_label_a_parse_error_as_full_duration_speech(self):
        self.check_incomplete({"parse_error": "bad timestamps", "text": "周五再定", "segments": []})

    def test_dont_drop_an_untimed_sentence_after_a_valid_segment(self):
        payload = json.loads(self.payload)
        payload["segments"].append({"text": "刚才那句话撤回"})
        self.check_incomplete(payload)

    def test_token_limit_does_not_certify_a_complete_record(self):
        self.check_incomplete(dict(json.loads(self.payload), generated_tokens=512, max_new_tokens=512))

    def test_timestamp_outside_audio_cannot_mask_missing_coverage(self):
        self.check_incomplete({"segments": [{"start": 0, "end": 10, "text": "周五再定"}]})

    def test_unaligned_edges_are_not_audio_loss(self):
        payload = {"segments": [{"start": 0.07, "end": 0.93, "text": "周五再定"}]}
        self.engine(f"out.write_text({json.dumps(payload)!r})")
        self.assertEqual(self.transcribe("--reference-text", "周五再定"), 0)
        result = json.loads(self.result.read_text())
        self.assertEqual(result["gap_count"], 2)
        self.assertEqual(result["unaligned_ms"], 140)
        self.assertEqual(result["cer"], 0)
        self.assertIn("未标注", (self.root / "export.txt").read_text().splitlines()[0])

    def test_cover_respects_prior_gap_text_and_revocation(self):
        from journal import RecordingRevoked, SegmentJournal
        from record import fill_coverage

        journal = SegmentJournal.create(self.journal, source="synthetic")
        journal.grant("tester")
        journal.mark_gap(id="gap-0-100", start_ms=0, end_ms=100, speaker="", text="[缺段]")
        original = self.journal.read_bytes()
        self.assertEqual(fill_coverage(journal, 100), ["exists"])
        self.assertEqual(self.journal.read_bytes(), original)
        journal.revoke("tester")
        with self.assertRaises(RecordingRevoked):
            fill_coverage(journal, 100)
