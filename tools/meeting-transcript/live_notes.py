"""Local bilingual captions. No stream history, network API or audio file."""

import hashlib
import json
import os
import re
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from local_notes import RATE, unpack
from model_pack import verify_files


def verify_live(pack):
    verify_files(
        pack, json.loads(Path(__file__).with_name("live_files.json").read_text())
    )


def with_punctuation(original, formatted):
    """Accept casing and phrase punctuation only, never normalize words or money."""

    def words(s):
        # Do not let punctuation or spaces join words or turn decimals into
        # integers. Only space between alphabetic words is significant.
        s = re.sub(r"[，。！？、；!?;]|(?<!\d)[.,]|[.,](?!\d)", "", s.casefold())
        return re.sub(r"(?<![a-z0-9])\s+|\s+(?![a-z0-9])", "", " ".join(s.split()))

    if words(original) == words(formatted):
        return formatted
    # SenseVoice also rewrites spoken Chinese amounts to digits. When the
    # remaining phrase matches, keep the spoken form at every numeric slot.
    # Never import digits, currencies or rewritten words from that pass.
    chinese = r"[零〇一二三四五六七八九十百千万亿两]+"
    amounts = [n for n in re.findall(chinese, original) if re.search(r"[百千万亿]", n)]
    numeric = r"[0-9]+[万亿]?"
    if (
        not amounts
        or re.search(r"[0-9]", original)
        or len(re.findall(numeric, formatted)) != len(amounts)
    ):
        return original
    it = iter(amounts)
    restored = re.sub(numeric, lambda _: next(it), formatted)
    return restored if words(original) == words(restored) else original


def translation_input(text):
    """Separate conditions for translation only. Never edit the transcript."""
    # In an unpunctuated amount + '等部门批准再…', 等 is a verb (wait),
    # easily confused with the end of a list (etc.).
    text = re.sub(
        r"(?<=[万亿元块])(?=等(?:待)?[^，。！？、；,!?;]{0,12}(?:批准|审批|批复|审核)(?:通过)?(?:后|再|才))",
        "，",
        text,
    )
    text = re.sub(
        r"(?<=报价)(?=(?:首付|预付|尾款|订金|定金|折扣|押金|税费)(?:仅|只|是|为|有))",
        "，",
        text,
    )
    return re.sub(
        r"(?<=[元万亿]通过)(?=(?:交付|交货|发货|验收|付款|上线|会议)(?:日期|时间)?(?:改|调整|提前|推迟|延期))",
        "，",
        text,
    )


class LiveSource:
    """One independently verified audio window, provisional or final.

    Times are the audio window, never invented word/phoneme alignments. The
    caller replaces previews and journals only the final copy of each window.
    """

    engine = "SenseVoice · 本地实时字幕"

    def __init__(self, root):
        import sherpa_onnx

        config = sherpa_onnx.VadModelConfig()
        config.silero_vad.model = str(root.parent / "vad" / "silero_vad.onnx")
        config.silero_vad.threshold = 0.35
        config.silero_vad.min_speech_duration = 0.1
        self.vad = sherpa_onnx.VoiceActivityDetector(config, buffer_size_in_seconds=16)

        self.load_source(root)

    def load_source(self, root):
        from funasr_onnx import SenseVoiceSmall

        self.model = SenseVoiceSmall(
            str(root), batch_size=1, quantize=True, intra_op_num_threads=3
        )

    def recognize(self, pcm, partial=False):
        import numpy as np

        data = np.frombuffer(pcm, dtype="<i2").astype("float32") / 32768
        # Codec comfort noise is not necessarily digital silence. Use VAD
        # only as evidence of speech, never trim soft words out of the window.
        try:
            self.vad.accept_waveform(np.pad(data, (0, 512)))
            self.vad.flush()
            if self.vad.empty():
                # A quiet distant speaker may sit below the detector's range.
                # Retry VAD only. Never amplify the meeting or change the source.
                peak = float(np.max(np.abs(data)))
                if not 0 < peak < 0.5:
                    return ""
                self.vad.reset()
                gain = min(16.0, 0.5 / peak)
                self.vad.accept_waveform(np.pad(data * gain, (0, 512)))
                self.vad.flush()
                if self.vad.empty():
                    return ""
        finally:
            self.vad.reset()

        return self.decode_speech(data, partial)

    def decode_speech(self, data, partial):
        # Inverse text normalization can lose spoken currency and switch
        # languages. Strip only the model's control tags, keep spoken words.
        def decode(normalization):
            raw = self.model(data, language=["auto"], textnorm=[normalization])[0]
            return re.sub(r"<\|[^|<>]*\|>", "", raw).strip()

        original = decode("woitn")
        if partial or not original:
            return original
        try:
            return with_punctuation(original, decode("withitn"))
        except (ValueError, RuntimeError, IndexError):
            return original

    def __call__(self, body):
        header, pcm = unpack(body)
        frames = header["frames"]
        t = header["turns"][0]
        if (
            len(header["turns"]) != 1
            or t["first"] != 0
            or t["end"] != frames
            or frames > RATE * 13
        ):
            raise ValueError("expected one live window")
        text = (
            self.recognize(pcm, t.get("partial") is True)
            if frames >= RATE // 5 and any(pcm)
            else ""
        )
        row = {
            "firstFrame": 0,
            "endFrame": frames,
            "speaker": "",
            "kind": "gap",
            "text": "片段过短、无信号或未能转写",
        }
        if (
            text
            and len(text) <= 4096
            and text.isprintable()
            and any(c.isalnum() for c in text)
        ):
            row.update(
                kind="segment",
                text=text,
                window=True,
                speaker=f"{t['displayName']}（#{t['participantId']}）",
                **{
                    key: t[key]
                    for key in ("participantId", "floorGen", "peerId", "trackId")
                },
            )
        return {"captureSha256": hashlib.sha256(body).hexdigest(), "rows": [row]}


CURRENCY = (
    r"\$|\busd\b|\bdollars?\b|美元|美金",
    r"€|\beur(?:os?)?\b|欧元",
    r"人民币|\brmb\b|\byuan\b|\bcny\b|(?<=[零〇一二三四五六七八九十百千万元亿两\d])元|¥",
    r"英镑|£|\bpounds?\b|\bgbp\b",
)
NEG = re.compile(
    r"不(?!过|错|仅|但)|(?<!特)(?<!区)(?<!分)别(?!人|的)|尚未|还没|并未|禁止|取消|暂停|暂缓|没有|"
    r"\b(?:not|no|never|nobody|none|without|cannot|cancelled|refrain|hold off)\b|n['’]t\b"
)
HOLD = re.compile(
    r"先别|不要|禁止|暂缓|暂停|不得|\b(?:hold off|do not|don't|must not|refrain from|wait before|not yet to)\b"
)
DAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")


def weekdays(s):
    hits = []
    for i, day in enumerate(DAYS):
        for m in re.finditer(day + "|(?:周|星期|礼拜)" + "一二三四五六日"[i], s):
            before = re.split(r"[,，。.!?;；]", s[: m.start()])[-1]
            hits.append((m.start(), i, bool(NEG.search(before))))
    return [(day, neg) for _, day, neg in sorted(hits)]


def review(source, target):
    """Advisory only. Preserve both strings even if facts need checking."""
    src, dst = [
        unicodedata.normalize("NFKC", s)
        .casefold()
        .replace("周天", "周日")
        .replace("星期天", "星期日")
        for s in (source, target)
    ]
    alerts = []
    if any(
        bool(re.search(c, src, re.ASCII)) != bool(re.search(c, dst, re.ASCII))
        for c in CURRENCY
    ):
        alerts.append("币种变化")
    a, b = weekdays(src), weekdays(dst)
    if a != b:
        alerts.append("日期或否定关系变化")
    elif len(a) > 1 and not any(neg for _, neg in a):
        alerts.append("请核对多个日期各自对应的事项")
    if (
        re.search(r"改到|改为|调整到|调整为", src)
        and re.search(r"postpon|delay|bring forward|moved up|advanced", dst)
        and not re.search(r"推迟|拖延|提前|延期|延后", src)
    ):
        alerts.append("请核对日期更改，原文未说明提前或推迟")
    if bool(NEG.search(src)) != bool(NEG.search(dst)):
        alerts.append("否定表达变化")
    if HOLD.search(src) and not HOLD.search(dst):
        alerts.append("请核对暂停或禁止指令")
    numbers = [
        re.findall(r"\d+(?:\.\d+)?", re.sub(r"(?<=\d),(?=\d{3}\b)", "", s))
        for s in (src, dst)
    ]
    if numbers[0] != numbers[1] or re.search(
        r"[一二三四五六七八九十百千万亿两\d][千万元亿]|\b(?:thousand|million|billion)\b",
        src,
    ):
        alerts.append("请核对数字和单位")
    if re.search(
        r"等.{0,12}(?:批准|审批|批复)|待批准|待审批|待确认|尚待", src
    ) and not re.search(
        r"pending|wait|until|once|when|after|subject to|before|await", dst
    ):
        alerts.append("请核对前提条件，勿将待批当作已批")
    if re.search(r"(?:批准|审批通过|[元万亿]通过)", src) and not re.search(
        r"批复|通过|approv|accept|agree|authori[sz]|cleared", dst
    ):
        alerts.append("请核对是否已批准")
    return alerts


def target_for(text):
    # Preserve the entire mixed-language utterance, including quoted words.
    return "en" if re.search(r"[\u3400-\u9fff]", text) else "zh"


def translate_request(body, translate):
    doc = json.loads(body)
    if not isinstance(doc, dict) or set(doc) != {"text", "id", "target"}:
        raise ValueError("invalid translation")
    text, key, target = doc["text"], doc["id"], doc["target"]
    if (
        not isinstance(key, str)
        or not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", key)
        or not isinstance(text, str)
        or not text.strip()
        or not text.isprintable()
        or len(text) > 1024
        or target not in ("auto", "zh", "en")
    ):
        raise ValueError("invalid text or direction")
    if target == "auto":
        target = target_for(text)
    mixed = re.search(r"[a-zA-Z]", text) and re.search(r"[\u3400-\u9fff]", text)
    if target == target_for(text) or mixed:
        result = translate(text, target)
        if (
            not result
            or len(result) > 4096
            or not result.isprintable()
            or not re.search(
                r"[\u3400-\u9fff]" if target == "zh" else r"[a-zA-Z]", result
            )
        ):
            raise ValueError("missing target language")
        alerts = review(text, result)
    else:
        result, alerts = text, []
    return {
        "textSha256": hashlib.sha256(body).hexdigest(),
        "target": target,
        "text": result,
        "alerts": alerts,
    }


def checked_translation(decode, source, target, prompts):
    """Try once more for wrong language or a material contradiction."""
    best = None
    for prompt in prompts:
        candidate = decode(prompt)
        if (
            not candidate
            or not candidate.isprintable()
            or not re.search(r"[一-鿿]" if target == "zh" else r"[a-zA-Z]", candidate)
        ):
            continue
        if target == "en" and len(re.findall(r"[一-鿿]", candidate)) > len(
            re.findall(r"[A-Za-z]", candidate)
        ):
            continue
        issues = review(source, candidate)
        critical = [
            s
            for s in issues
            if s
            in {
                "币种变化",
                "日期或否定关系变化",
                "否定表达变化",
                "请核对是否已批准",
                "请核对前提条件，勿将待批当作已批",
                "请核对日期更改，原文未说明提前或推迟",
            }
        ]
        if not critical:
            return candidate
        if best is None or len(critical) < len(best[0]):
            best = critical, candidate
    # A changed currency or reversed approval cannot be passed off as a
    # translation. The caller keeps the source and offers manual correction.
    if best and not set(best[0]).intersection(
        {
            "币种变化",
            "日期或否定关系变化",
            "请核对前提条件，勿将待批当作已批",
        }
    ):
        return best[1]
    raise ValueError("unresolved language or fact mismatch")


class LocalTranslation:
    """Keep MLX on one thread. The HTTP layer admits at most one translation."""

    def __init__(self, root):
        os.environ.update(
            HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1"
        )
        self.worker = ThreadPoolExecutor(max_workers=1)
        try:
            self.worker.submit(self.load, root).result()
        except Exception:
            self.close()
            raise

    def load(self, root):
        from mlx_lm import load

        self.model, self.tok = load(
            str(root.resolve()), tokenizer_config={"trust_remote_code": False}
        )
        self.generate("Hello.", "zh")

    def _decode(self, query):
        from mlx_lm import stream_generate

        prompt = self.tok.apply_chat_template(
            [{"role": "user", "content": query}],
            tokenize=False,
            add_generation_prompt=True,
        )
        tokens = self.tok.encode(prompt, add_special_tokens=False)
        parts = list(
            stream_generate(self.model, self.tok, prompt=tokens, max_tokens=192)
        )
        if not parts or parts[-1].finish_reason != "stop":
            return ""
        return " ".join("".join(p.text for p in parts).split())

    def generate(self, text, target):
        src = translation_input(text) if target == "en" else text
        language = "中文" if target == "zh" else "英文"
        direction = "English to Chinese" if target == "zh" else "Chinese to English"
        spaced = re.sub(r"(?<=[A-Za-z])(?=[一-鿿])|(?<=[一-鿿])(?=[A-Za-z])", " ", src)
        standard = f"将以下文本翻译为{language}，注意只需要输出翻译后的结果，不要额外解释：\n\n{src}"
        explicit = (
            f"Translate the following text from {direction}. Do not add currencies or extra facts. "
            f"Keep all conditions, dates and negation. Return only the translation.\n\n{spaced}"
        )
        # Many unpunctuated Chinese turns are paraphrased in the source
        # language without an assistant header. Retry in the other prompt
        # language when the result fails basic checks, without changing ASR.
        mixed = re.search(r"[A-Za-z]", src) and re.search(r"[一-鿿]", src)
        money = re.search(
            r"\d{3}|\b(?:spend|budget|million|thousand)\b", src, re.IGNORECASE
        )
        if target == "en" and re.search(r"[万亿元]通过", src):
            standard = standard.replace(
                "：\n\n",
                "。不要添加原文中没有的货币单位。保留否定表达、条件和审批状态：\n\n",
                1,
            )
        elif (
            target == "en"
            and re.search(r"[千万元亿]|\d{3}", src)
            and not any(
                re.search(pattern, src.casefold(), re.ASCII) for pattern in CURRENCY
            )
        ):
            standard = standard.replace(
                "：\n\n", "，不要擅自添加货币单位，注意否定和更正：\n\n", 1
            )
        if mixed or (target == "zh" and money):
            standard, explicit = explicit, standard
        return checked_translation(self._decode, text, target, (standard, explicit))

    def __call__(self, body):
        return self.worker.submit(translate_request, body, self.generate).result()

    def close(self):
        self.worker.shutdown(cancel_futures=True)
