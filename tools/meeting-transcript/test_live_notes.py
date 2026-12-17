import hashlib
import http.client
import json
import threading
import unittest
from unittest.mock import Mock

from live_notes import (
    LiveSource,
    checked_translation,
    review,
    translate_request,
    translation_input,
    with_punctuation,
)
from serve_notes import Companion
from test_moss_interval import packet
from text_minutes import proofread


class LiveTest(unittest.TestCase):
    def setUp(self):
        self.engine = LiveSource.__new__(LiveSource)
        self.engine.recognize = Mock(return_value="hello there")

    def test_scope_receipt_and_window_survive_proofreading(self):
        body = packet(b"\x10\x01" * 16000)
        reply = self.engine(body)
        self.assertEqual(reply["captureSha256"], hashlib.sha256(body).hexdigest())
        (row,) = reply["rows"]
        self.assertEqual((row["participantId"], row["floorGen"]), (7, 1))
        self.assertTrue(row["window"])
        row["translation"] = {"text": "do not use in minutes"}
        (out,) = proofread([row])["rows"]
        self.assertEqual(out["text"], "hello there")
        self.assertTrue(out["window"])
        self.assertNotIn("translation", out)

    def test_invalid_capture_never_reaches_recognizer(self):
        body = packet(b"\x10\x01" * 16000)
        for bad in [body[:-1], body[:-1] + b"x", packet(b"\x01\x00" * (16000 * 14))]:
            with self.assertRaises(ValueError):
                self.engine(bad)
        for pcm in [bytes(32000), b"\x10\x01" * 100]:
            self.assertEqual(self.engine(packet(pcm))["rows"][0]["kind"], "gap")
        self.engine.recognize.assert_not_called()

    def test_empty_or_unprintable_text_is_not_promoted(self):
        for value in ["", "....", "a\x00b"]:
            self.engine.recognize.return_value = value
            self.assertEqual(
                self.engine(packet(b"\x10\x01" * 16000))["rows"][0]["kind"], "gap"
            )

    def test_only_safe_punctuation_is_imported(self):
        for original, candidate in [
            ("eight thousand dollars", "8,000"),
            ("budget 8000", "Budget $8,000."),
            ("test 1.5", "Test 15."),
            ("请勿签约", "请签约。"),
        ]:
            self.assertEqual(with_punctuation(original, candidate), original)
        self.assertEqual(with_punctuation("send it", "Send it."), "Send it.")
        self.assertIn(
            "请核对前提条件，勿将待批当作已批",
            review("等部门批复再开工", "It has been approved."),
        )

    def test_numeric_slots_do_not_lose_words_or_introduce_currency(self):
        self.assertEqual(
            with_punctuation("预付两千元剩余八千元", "预付2000元，剩余8000元。"),
            "预付两千元，剩余八千元。",
        )
        self.assertEqual(
            with_punctuation("一共八万周四发货", "一共8万，周四发货。"),
            "一共八万，周四发货。",
        )
        self.assertEqual(with_punctuation("yes please", "Yes, please."), "Yes, please.")
        self.assertIn(
            "请核对日期更改，原文未说明提前或推迟",
            review("改到周五", "Postponed to Friday."),
        )
        for source, candidate in [
            ("总价一万不含税", "总价1万元，不含税。"),
            ("总价一万不含税", "总价10000，含税。"),
            ("总价八万已结清", "总价80,000，已结清。"),
            ("a part", "Apart."),
        ]:
            self.assertEqual(with_punctuation(source, candidate), source)

    def test_separate_approval_from_amount_before_translation_only(self):
        self.assertEqual(
            translation_input("运费两千元等经理批准后付款"),
            "运费两千元，等经理批准后付款",
        )
        self.assertEqual(
            translation_input("按三万元通过验收时间推迟到月底"),
            "按三万元通过，验收时间推迟到月底",
        )
        for unchanged in [
            "每万元等于一百张百元钞票",
            "采购通过交付验收",
            "费用一万元，等我批准后开工",
        ]:
            self.assertEqual(translation_input(unchanged), unchanged)

    def test_auto_and_fixed_direction(self):
        for src, opt, expected, answer in [
            ("please stop", "auto", "zh", "请停下"),
            ("请停下", "auto", "en", "please stop"),
            ("请 review 一下", "auto", "en", "please review"),
            ("请 review 一下", "zh", "zh", "请复核"),
        ]:
            body = json.dumps({"id": "v1", "text": src, "target": opt}).encode()
            model = Mock(return_value=answer)
            result = translate_request(body, model)
            model.assert_called_once_with(src, expected)
            self.assertEqual((result["text"], result["target"]), (answer, expected))
            self.assertEqual(result["textSha256"], hashlib.sha256(body).hexdigest())
        model = Mock()
        out = translate_request(b'{"text":"hello","id":"a","target":"en"}', model)
        model.assert_not_called()
        self.assertEqual(out["text"], "hello")

    def test_review_preserves_contrast_and_dates(self):
        self.assertFalse(review("on tuesday not thursday", "星期二，不是星期四"))
        self.assertTrue(review("on tuesday not thursday", "星期四，不是星期二"))
        self.assertTrue(
            review("Friday was proposed, Monday was approved", "周五通过，周一提议")
        )
        self.assertIn("币种变化", review("预算八万", "Budget 80,000 yuan"))
        self.assertNotIn(
            "币种变化",
            review(
                "eight thousand dollars请确认", "Please confirm eight thousand dollars"
            ),
        )
        self.assertNotIn("币种变化", review("two elements", "两个元素"))
        self.assertIn(
            "请核对暂停或禁止指令", review("合同先别签", "Sign the contract.")
        )
        self.assertFalse(review("but most", "不过大多数人"))

    def test_wrong_language_and_malformed_input(self):
        for value in ["", "x\n", "x" * 1025, {}, 3, "hello"]:
            with self.assertRaises(ValueError):
                translate_request(
                    json.dumps({"id": "id", "text": value, "target": "zh"}).encode(),
                    lambda *_: "hello",
                )
        with self.assertRaises(ValueError):
            translate_request(
                b'{"text":"hello","id":"test","target":"fr"}', lambda *_: "test"
            )

    def test_language_and_currency_guard_uses_independent_retry(self):
        for wrong in ["The budget is 9000.", "预算是9000美元。", "", "  "]:
            call = Mock(side_effect=[wrong, "预算是9000。"])
            result = checked_translation(
                call, "The budget is 9000.", "zh", ("one", "two")
            )
            self.assertEqual(result, "预算是9000。")
            self.assertEqual(call.call_count, 2)
        one = Mock(return_value="I agree.")
        self.assertEqual(
            checked_translation(one, "我同意", "en", ("a", "b")), "I agree."
        )
        one.assert_called_once_with("a")

    def test_do_not_publish_unresolved_material_conflict(self):
        for original, bad, target in [
            ("The budget is 9000.", "预算是9000欧元。", "zh"),
            ("周三见", "See you on Monday.", "en"),
            ("等财务批复再签", "Finance approved it.", "en"),
            ("今天下午", "今天下午 OK", "en"),
        ]:
            with self.assertRaises(ValueError):
                checked_translation(
                    Mock(return_value=bad), original, target, ("a", "b")
                )

    def test_translation_prompt_keeps_distinct_payments_separate(self):
        self.assertEqual(
            translation_input("设备报价首付只有两千元"), "设备报价，首付只有两千元"
        )

    def test_auth_backpressure_and_independent_original(self):
        origin = "https://flow.example"
        model = Mock(return_value={"text": "ok"})
        with Companion(origin, None, transcribe=self.engine, translate=model) as server:
            thread = threading.Thread(target=server.serve_forever, args=(0.01,))
            thread.start()

            def send(path, body=b"12345", key=server.key, site=origin):
                conn = http.client.HTTPConnection(*server.server_address, timeout=3)
                try:
                    conn.request(
                        "POST",
                        path,
                        body,
                        headers={
                            "Origin": site,
                            "Content-Type": "application/octet-stream",
                            "X-Flow-Key": key,
                        },
                    )
                    resp = conn.getresponse()
                    return resp.status, resp.read()
                finally:
                    conn.close()

            try:
                ready = json.loads(send("/ready")[1])
                self.assertTrue(ready["live"])
                self.assertEqual(ready["format"], "flow-live-1")
                self.assertEqual(send("/translate", key="wrong")[0], 403)
                self.assertEqual(
                    send("/translate", site="https://other.example")[0], 403
                )
                self.assertEqual(send("/translate", b"x" * 16385)[0], 413)
                with server.translating:
                    self.assertEqual(send("/translate")[0], 409)
                    self.assertEqual(
                        send("/transcribe", packet(b"\x10\x01" * 16000))[0], 200
                    )
                model.assert_not_called()
                with server.busy:
                    self.assertEqual(send("/translate")[0], 200)
            finally:
                server.shutdown()
                thread.join()
