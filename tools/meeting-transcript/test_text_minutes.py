import hashlib
import json
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase, mock

from memory_asr import MemoryASR
from test_local_notes import capture, source
from text_minutes import from_request, load, minutes, prepare


class TextMinutes(TestCase):
    def test_global_correction_keeps_both_quotes(self):
        rows = (
            [dict(text="预算十二万。")] + [dict(text="下一项")] * 540 + [dict(text="更正，预算八万。")]
        )
        with mock.patch("subprocess.run") as model:
            r = minutes(rows, None)
            model.assert_not_called()
        self.assertIn("s1", r["reviewIds"])
        self.assertIn("s542", r["reviewIds"])
        self.assertNotIn("draft", r)
        self.assertEqual(r["highlights"], [])

    def test_preserve_uncertain_names_and_money(self):
        r = minutes(
            [dict(text="回归测式，，。"), dict(text="回归测试。"), dict(text="预算是……万。")], None
        )
        self.assertEqual(r["checkIds"], ["s1", "s3"])
        self.assertEqual(r["rows"][0]["text"], "回归测式，，。")
        self.assertEqual(r["rows"][0]["reading"], "回归测式。")
        self.assertIn("回归测试", r["rows"][0]["check"])
        self.assertEqual(r["rows"][2]["reading"], "预算是……万。")

    def test_corrupt_and_duplicate_rows(self):
        for rows in (
            [],
            [dict(text="a", id="s2"), dict(text="b")],
            [dict(text="a", startMs=1, endMs=0)],
        ):
            with self.assertRaises(ValueError):
                prepare(rows)

    def test_text_export_is_explicit(self):
        with tempfile.TemporaryDirectory() as d:
            body = json.dumps(dict(rows=[dict(text="请撤回")], saveLocal=True)).encode()
            reply = from_request(body, None, d)
            file = Path(d) / reply["saved"]
            self.assertEqual(file.stat().st_mode & 0o777, 0o600)
            self.assertEqual(load(file), reply["rows"])
            self.assertEqual(reply["textSha256"], hashlib.sha256(body).hexdigest())

    def test_memory_asr_cannot_cross_a_turn(self):
        h = capture()
        pcm = b"\x01\x00" * 8000
        h.update(frames=8000, turns=[source(7, 1, 0)], pcmSha256=hashlib.sha256(pcm).hexdigest())
        header = json.dumps(h).encode()
        body = len(header).to_bytes(4, "little") + header + pcm
        engine = MemoryASR(None)
        engine.recognize = lambda _: [
            SimpleNamespace(start=0, end=0.500001, text="越界"),
            SimpleNamespace(start=0.01, end=0.4, text="通过"),
        ]
        r = engine(body)["rows"]
        self.assertEqual([x["kind"] for x in r], ["gap", "segment", "gap"])
        self.assertEqual(r[1]["text"], "通过")
        self.assertEqual(r[1]["participantId"], 7)
        self.assertEqual(sum(x["endFrame"] - x["firstFrame"] for x in r), 8000)

    def test_no_claim_over_zero_samples_but_preserve_true_repetition(self):
        h = capture()
        h.update(frames=32000, turns=[dict(source(7, 1, 0), end=32000)])
        engine = MemoryASR(None)
        engine.recognize = lambda _: [
            SimpleNamespace(start=0, end=0.5, text="重复"),
            SimpleNamespace(start=1, end=1.5, text="重复"),
        ]
        for amp, expected in [(0, 1), (1, 2)]:
            pcm = b"\x04\x00" * 16000 + bytes([amp, 0]) * 16000
            header = json.dumps(dict(h, pcmSha256=hashlib.sha256(pcm).hexdigest())).encode()
            body = len(header).to_bytes(4, "little") + header + pcm
            rows = engine(body)["rows"]
            self.assertEqual(sum(r["kind"] == "segment" for r in rows), expected)

    def test_long_silence_preserves_byte_alignment_and_absolute_clock(self):
        from memory_asr import speech_window

        for sample in (b"\x00\x01", b"\x01\x00", b"\xff\xff"):
            pcm = b"\x00\x00" * 72000 + sample * 16000 + b"\x00\x00" * 232000
            self.assertEqual(speech_window(pcm), (68000, 92000))
            h = capture()
            h.update(
                frames=320000,
                turns=[dict(source(7, 1, 0), end=320000)],
                pcmSha256=hashlib.sha256(pcm).hexdigest(),
            )
            header = json.dumps(h).encode()
            body = len(header).to_bytes(4, "little") + header + pcm
            engine = MemoryASR(None)
            engine.recognize = lambda _: [SimpleNamespace(start=0.25, end=1.25, text="测试")]
            rows = engine(body)["rows"]
            self.assertEqual((rows[1]["firstFrame"], rows[1]["endFrame"]), (72000, 88000))

    def test_typo_cannot_hide_a_distant_correction(self):
        r = minutes(
            [
                dict(text="预算十二万"),
                dict(text="测式"),
                dict(text="测试"),
                dict(text="我来整理清单"),
                dict(text="真的通过了吗？"),
                dict(text="更正预算八万"),
            ],
            None,
        )
        self.assertEqual(r["index"]["questions"], ["s5"])
        self.assertEqual(r["index"]["actions"], ["s4"])
        self.assertEqual(r["index"]["decisions"], [])
        self.assertIn("s1", r["reviewIds"])
        self.assertIn("s6", r["reviewIds"])
        self.assertNotIn("draft", r)

    def test_never_reuse_downloaded_summary_as_evidence(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "combined.txt"
            path.write_text("AI 概述（草稿，请核对）\n错误\n逐字稿\n原文")
            with self.assertRaises(ValueError):
                load(path)
            with self.assertRaises(ValueError):
                from_request(b'{"saveLocal":true,"rows":[],"pcm":"x"}', None, None)

    def test_human_correction_keeps_source_and_original_id(self):
        r = minutes([dict(id="line1", text="预算十万", correction="预算尚未确定")], None)
        self.assertEqual(r["rows"][0]["reading"], "预算尚未确定")
        self.assertEqual(r["rows"][0]["text"], "预算十万")
        self.assertEqual(r["reviewIds"], ["line1"])
        self.assertEqual(r["index"]["decisions"], [])
        with self.assertRaises(ValueError):
            prepare([dict(text="原文", correction="")])

    def test_distant_conflict_survives_a_misheard_correction(self):
        for latter in ("耕整预算是八万。", "预算八万元。", "本次预算为80000元。"):
            with self.subTest(latter=latter), mock.patch("subprocess.run") as run:
                r = minutes(
                    [dict(text="预算暂定十二万。")]
                    + [dict(text="会议纪要由我整理")] * 180
                    + [dict(text=latter)],
                    None,
                )
                self.assertEqual(r["summary"], "review")
                self.assertEqual(r["checkIds"], ["s1", "s182"])
                self.assertFalse(r["highlights"])
                self.assertIn("十二万", r["rows"][0]["check"])
                self.assertIn("s182", r["rows"][0]["check"])
                run.assert_not_called()

    def test_amounts_are_compared_within_a_topic_and_use_the_corrected_reading(self):
        from text_minutes import proofread

        for last in [
            dict(text="报价为十四万。"),
            dict(text="预算十二万元。"),
            dict(text="预算八万。", correction="预算十二万。"),
        ]:
            with self.subTest(last=last):
                r = proofread([dict(text="预算暂定十二万。"), last])
                self.assertEqual(r["checkIds"], [])

    def test_old_proposals_cannot_reappear_as_decisions_in_the_index(self):
        r = minutes([dict(text="决定周五上线。"), dict(text="更正，上线时间待定。")], None)
        self.assertEqual(r["index"]["decisions"], [])
        self.assertEqual(r["reviewIds"], ["s1", "s2"])

    def test_text_only_pack_does_not_require_audio_models(self):
        import model_pack
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root/"qwen").mkdir()
            weight = root/"qwen"/"sample"
            weight.write_bytes(b"test")
            manifest = root/"lock.json"
            manifest.write_text(json.dumps({"qwen":{"sample":model_pack.digest(weight)}, "moss":{}}))
            with mock.patch.object(model_pack, "LOCK", manifest):
                self.assertEqual(model_pack.verify_text(root), root/"qwen")
                with self.assertRaises(ValueError):
                    model_pack.verify(root)
                dest = root / "text-pack"
                model_pack.build(None, root / "qwen", dest)
                self.assertEqual(model_pack.verify_text(dest), dest / "qwen")
                self.assertFalse((dest / "moss").exists())
                with self.assertRaises(FileExistsError):
                    model_pack.build(None, root / "qwen", dest)
                weight.write_bytes(b"tampered")
                with self.assertRaises(ValueError):
                    model_pack.build(None, root / "qwen", root / "bad")
                self.assertFalse((root / "bad").exists())
                with self.assertRaises(ValueError):
                    model_pack.verify_text(root)

    def test_seaco_times_are_milliseconds_and_model_can_be_released(self):
        from seaco_asr import SeacoASR
        engine=SeacoASR(None)
        engine.model=mock.Mock()
        engine.model.generate.return_value=[dict(sentence_info=[dict(start=12,end=320,text="校对")])]
        with mock.patch.dict("sys.modules", {"numpy":mock.MagicMock()}):
            item=engine.recognize(b"unused")[0]
        self.assertEqual((item.start,item.end),(.012,.32))
        engine.release()
        engine.release()
        self.assertIsNone(engine.model)

    def test_unrecognized_currency_unit_never_becomes_a_highlight(self):
        for bad in ("耕整预算是八碗。", "报价为四千园。", "租金暂定7仟。", "单价是三百。"):
            with self.subTest(bad=bad), mock.patch("text_minutes.summarize") as rank:
                r = minutes([dict(text="预算暂定十二万。")] + [dict(text="讨论")] * 120 + [dict(text=bad)], None)
                rank.assert_not_called()
                self.assertEqual(r["checkIds"], ["s122"])
                if "预算" in bad:
                    self.assertIn("s1", r["reviewIds"])
                self.assertEqual(r["rows"][-1]["reading"], bad)
                self.assertEqual(r["highlights"], [])

    def test_review_unit_uses_corrected_text_and_keeps_original(self):
        from text_minutes import proofread
        for good in ("预算是八万元。", "预算是8.5万。", "单价是五块钱。", "八碗面。", "预算约为四百元。"):
            r = proofread([dict(text="预算是八碗。", correction=good)])
            self.assertEqual(r["checkIds"], [])
            self.assertEqual(r["rows"][0]["text"], "预算是八碗。")

    def test_late_reassignment_and_rejected_proposal_cannot_stand_as_highlights(self):
        for first, later in [
            ("小张负责联系酒店。", "改由小林接手。"),
            ("小赵负责审稿。", "负责人换成小陈，其他照旧。"),
            ("小徐建议明天发货。", "这只是一个提议，不能算决定。"),
            ("约了周二交付。", "日期到下次会再定。"),
            ("小王说周四方便。", "不改，照最初说的办。"),
            ("先定下周。", "具体日期还没有定。"),
        ]:
            with self.subTest(later=later), mock.patch("text_minutes.summarize") as generate:
                reply = minutes([dict(text=first), dict(text="还有一件事。"), dict(text=later)], None)
                generate.assert_not_called()
                self.assertEqual(reply["reviewIds"], ["s1","s2","s3"])
                self.assertEqual(reply["highlights"], [])

    def test_short_selection_keeps_a_final_assignment_without_inventing_it(self):
        rows = [dict(text=text) for text in ("确认了费用。", "还得准备海报。", "小张负责执行。")]
        with mock.patch("subprocess.run") as run:
            run.return_value.returncode = 0
            run.return_value.stdout = json.dumps(dict(selected=["s1","s2"]))
            reply = minutes(rows, None)
        self.assertEqual(reply["highlights"], ["s1","s2","s3"])
        self.assertNotIn("draft",reply)
