"""In-process local ASR. No audio path, file or model network lookup."""

import hashlib
import math
import os
import re
from types import SimpleNamespace

from infer_moss import PROMPT
from local_notes import RATE, unpack


# MOSS sometimes emits [start]words[end] on an isolated track. The
# diarization parser correctly requires [Sxx] on multi-speaker recordings.
_UNLABELLED = re.compile(r"\[([0-9]+(?:\.[0-9]+)?)\]([^\[\]\r\n]+)\[([0-9]+(?:\.[0-9]+)?)\]")


def isolated_segments(raw, parse_transcript, frames):
    items = parse_transcript(raw)
    if items:
        return items
    match = _UNLABELLED.fullmatch(raw)
    if not match:
        return []
    start, text, end = match.groups()
    a, b = float(start), float(end)
    text = text.strip()
    if not text or not text.isprintable() or not (0 <= a < b <= frames / RATE):
        return []
    # No model speaker was supplied. Only __call__ can attach validated
    # track metadata after checking both sample bounds and actual audio.
    return [SimpleNamespace(start=a, end=b, text=text, speaker="")]


def speech_window(pcm):
    """Keep every nonzero sample, plus room for model onset/offset jitter."""
    frames = len(pcm) // 2
    if frames <= RATE * 8:
        return 0, frames
    raw = bytes(pcm)
    start = (len(raw) - len(raw.lstrip(b"\0"))) // 2
    stop = (len(raw.rstrip(b"\0")) + 1) // 2
    if start >= stop:
        return 0, 0
    padding = RATE // 4
    return max(0, start - padding), min(frames, stop + padding)


class MemoryASR:
    engine = "MOSS"

    def release(self):
        # Companion serializes inference. Do not retain ASR weights alongside
        # the minutes subprocess after the last submitted segment.
        if self.model is not None:
            import gc

            self.model = None
            self.processor = None
            gc.collect()

    def __init__(self, directory):
        self.path = directory
        self.model = None

    def recognize(self, pcm):
        os.environ.update(
            HF_HUB_OFFLINE="1",
            TRANSFORMERS_OFFLINE="1",
            HF_HUB_DISABLE_TELEMETRY="1",
            TOKENIZERS_PARALLELISM="false",
        )
        import numpy as np
        import torch
        from moss_transcribe_diarize import parse_transcript
        from moss_transcribe_diarize.inference_utils import build_transcription_messages
        from transformers import AutoModelForCausalLM, AutoProcessor

        if self.model is None:
            torch.set_num_threads(3)
            self.processor = AutoProcessor.from_pretrained(
                self.path, trust_remote_code=True, local_files_only=True
            )
            self.model = (
                AutoModelForCausalLM.from_pretrained(
                    self.path,
                    dtype=torch.float32,
                    attn_implementation="sdpa",
                    trust_remote_code=True,
                    local_files_only=True,
                )
                .to("cpu")
                .eval()
            )
        if self.processor.feature_extractor.sampling_rate != RATE:
            raise ValueError("MOSS sampling rate")
        audio = np.frombuffer(pcm, dtype="<i2").astype("float32") / 32768
        messages = build_transcription_messages("memory", prompt=PROMPT)
        text = self.processor.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
        inputs = self.processor(
            text=text, audio=[audio], max_length=131072, audio_kwargs={}, return_tensors="pt"
        )
        keys = (
            "input_ids",
            "attention_mask",
            "input_features",
            "audio_feature_lengths",
            "audio_chunk_mapping",
        )
        with torch.inference_mode():
            result = self.model.generate(
                **{k: inputs[k] for k in keys}, do_sample=False, max_new_tokens=512
            )
        tokens = result[0, inputs["input_ids"].shape[1] :]
        if len(tokens) >= 512:
            raise ValueError("truncated")
        raw = self.processor.tokenizer.decode(tokens, skip_special_tokens=True).strip()
        return isolated_segments(raw, parse_transcript, len(pcm) // 2)

    def __call__(self, body):
        header, pcm = unpack(body)
        frames = header["frames"]
        t = header["turns"][0]
        if len(header["turns"]) != 1 or t["first"] != 0 or t["end"] != frames or frames > RATE * 30:
            raise ValueError("expected one isolated turn")
        rows = []
        cursor = 0

        def gap(end, reason):
            if cursor < end:
                rows.append(dict(kind="gap", firstFrame=cursor, endFrame=end, speaker="", text=reason))

        if frames >= RATE // 4 and any(pcm):
            offset, limit = speech_window(pcm)
            for item in self.recognize(pcm[offset * 2 : limit * 2]):
                a, b = float(item.start) * RATE + offset, float(item.end) * RATE + offset
                # Check raw timestamps before sample rounding. Invalid output
                # may not claim another speaker or extend this turn.
                if not (
                    math.isfinite(a)
                    and math.isfinite(b)
                    and max(cursor, offset) <= a < b <= limit
                    and isinstance(item.text, str)
                    and item.text.strip()
                ):
                    continue
                first, end = round(a), round(b)
                if first >= end:
                    continue
                # A decoded repeat wholly inside digital silence has no
                # acoustic support. Do not deduplicate text or use a volume
                # threshold: even one non-zero sample preserves quiet speech.
                if not any(pcm[first * 2 : end * 2]):
                    gap(first, "时间戳未覆盖")
                    cursor = first
                    gap(end, "此段全为零采样，未采用识别内容")
                    cursor = end
                    continue
                gap(first, "时间戳未覆盖")
                rows.append(
                    dict(
                        kind="segment",
                        firstFrame=first,
                        endFrame=end,
                        text=item.text.strip(),
                        speaker=f"{t['displayName']}（#{t['participantId']}）",
                        **{k: t[k] for k in ("participantId", "floorGen", "peerId", "trackId")},
                    )
                )
                cursor = end
        gap(frames, "时间戳未覆盖" if rows else "片段过短、无信号或未能转写")
        return dict(captureSha256=hashlib.sha256(body).hexdigest(), rows=rows)
