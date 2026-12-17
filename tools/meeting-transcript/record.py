"""Segment policies for an optional transcript CLI.

Importing this module does not create a file, grant recording, or load a model.
The character-error normalization follows the offline research definition:
NFKC, casefold, then drop whitespace and punctuation. This file does not
import that research tree.
"""

from __future__ import annotations

import json
import math
import unicodedata
import wave
from pathlib import Path

from journal import InvalidSegment, SegmentJournal

__version__ = "0.1.0"

_PUNCT_EXTRA = set("¥$€£·•…—–~`@#%^&*_+=|\\/<>")
_THREAD_KEYS = (
    "OMP_NUM_THREADS",
    "MKL_NUM_THREADS",
    "OPENBLAS_NUM_THREADS",
    "VECLIB_MAXIMUM_THREADS",
    "NUMEXPR_NUM_THREADS",
)
_PROXY_KEYS = (
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
)


def assign_mix_speakers(segments: list[dict]) -> list[dict]:
    """Keep each mix segment's own speaker.

    A blank or missing speaker becomes ``未标注-{id}``. The previous segment's
    speaker is never copied forward. An explicit speaker is kept, even when
    two segments name the same label on purpose.
    """

    labeled = []
    for segment in segments:
        if not isinstance(segment, dict):
            raise InvalidSegment("segment")
        speaker = segment.get("speaker")
        if not isinstance(speaker, str) or speaker.strip() == "":
            segment_id = segment.get("id")
            if not isinstance(segment_id, str) or segment_id.strip() == "":
                raise InvalidSegment("id")
            speaker = f"未标注-{segment_id}"
        labeled.append({**segment, "speaker": speaker})
    return labeled


def assign_track_speakers(tracks: list[dict]) -> list[dict]:
    """Label every segment with its track's explicit participant label."""

    rows = []
    for track in tracks:
        if not isinstance(track, dict):
            raise InvalidSegment("track")
        label = track.get("label")
        if not isinstance(label, str) or label.strip() == "":
            raise InvalidSegment("label")
        segments = track.get("segments")
        if not isinstance(segments, list):
            raise InvalidSegment("segments")
        for segment in segments:
            if not isinstance(segment, dict):
                raise InvalidSegment("segment")
            rows.append({**segment, "speaker": label})
    return rows


def uncovered_ranges(duration_ms: int, rows: list[dict]) -> list[tuple[int, int]]:
    """Return holes inside ``[0, duration_ms)`` after merging overlaps."""

    if isinstance(duration_ms, bool) or not isinstance(duration_ms, int) or duration_ms < 0:
        raise InvalidSegment("duration")
    clipped: list[tuple[int, int]] = []
    for row in rows:
        start = int(row["startMs"])
        end = int(row["endMs"])
        start = max(0, min(duration_ms, start))
        end = max(0, min(duration_ms, end))
        if end > start:
            clipped.append((start, end))
    clipped.sort()
    merged: list[list[int]] = []
    for start, end in clipped:
        if not merged or start > merged[-1][1]:
            merged.append([start, end])
        else:
            merged[-1][1] = max(merged[-1][1], end)
    gaps: list[tuple[int, int]] = []
    cursor = 0
    for start, end in merged:
        if start > cursor:
            gaps.append((cursor, start))
        cursor = end
    if cursor < duration_ms:
        gaps.append((cursor, duration_ms))
    return gaps


def transcript_rows(path: str | Path) -> list[dict]:
    """Read segment and gap rows in file order."""

    text = Path(path).read_text(encoding="utf-8")
    if text == "":
        return []
    rows = []
    for raw in text.split("\n"):
        if raw == "":
            continue
        record = json.loads(raw)
        if not isinstance(record, dict) or record.get("kind") not in ("segment", "gap"):
            continue
        rows.append(
            {
                "id": record["id"],
                "startMs": record["startMs"],
                "endMs": record["endMs"],
                "speaker": record["speaker"],
                "text": record["text"],
                "kind": record["kind"],
            }
        )
    return rows


def write_transcript(path: str | Path, rows: list[dict]) -> None:
    payload = "".join(
        json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n" for row in rows
    )
    Path(path).write_text(payload, encoding="utf-8")


def fill_coverage(journal: SegmentJournal, duration_ms: int) -> list[str]:
    """Mark speech holes as gaps. Existing speech rows are not rewritten."""

    rows = transcript_rows(journal.path)
    speech = [row for row in rows if row["kind"] == "segment"]
    existing = {r["id"]: r["text"] for r in rows if r["kind"] == "gap"}
    results = []
    for start, end in uncovered_ranges(duration_ms, speech):
        # Prior versions called the same unaligned interval simply [缺段].
        # Leave those immutable records untouched on a second cover pass.
        gap_id = f"gap-{start}-{end}"
        results.append(
            journal.mark_gap(
                id=gap_id,
                start_ms=start,
                end_ms=end,
                speaker="",
                text=existing.get(gap_id, "[转写缺段 · 此时段未标注]"),
            )
        )
    return results


def commit_hypothesis(journal: SegmentJournal, segments: list[dict], *, cancel: bool) -> str:
    """Append a batch, or append nothing when cancelled or the batch is invalid."""

    if cancel:
        return "cancelled"
    prepared = []
    for segment in assign_mix_speakers(segments):
        start = segment.get("startMs")
        end = segment.get("endMs")
        text = segment.get("text")
        speaker = segment.get("speaker")
        segment_id = segment.get("id")
        if isinstance(start, bool) or not isinstance(start, int):
            raise InvalidSegment("startMs")
        if isinstance(end, bool) or not isinstance(end, int) or end < start:
            raise InvalidSegment("range")
        if not isinstance(text, str) or text == "":
            raise InvalidSegment("text")
        if not isinstance(speaker, str) or speaker == "":
            raise InvalidSegment("speaker")
        if not isinstance(segment_id, str) or segment_id == "":
            raise InvalidSegment("id")
        prepared.append(segment)
    for segment in prepared:
        journal.append(
            id=segment["id"],
            start_ms=segment["startMs"],
            end_ms=segment["endMs"],
            speaker=segment["speaker"],
            text=segment["text"],
        )
    return "written"


def normalize(text: str) -> str:
    value = unicodedata.normalize("NFKC", text or "").casefold()
    kept = []
    for char in value:
        if char.isspace():
            continue
        if unicodedata.category(char).startswith("P") or char in _PUNCT_EXTRA:
            continue
        kept.append(char)
    return "".join(kept)


def levenshtein(left: str, right: str) -> int:
    if left == right:
        return 0
    if not left:
        return len(right)
    if not right:
        return len(left)
    previous = list(range(len(right) + 1))
    for i, left_char in enumerate(left, 1):
        current = [i]
        for j, right_char in enumerate(right, 1):
            current.append(
                min(
                    current[j - 1] + 1,
                    previous[j] + 1,
                    previous[j - 1] + (left_char != right_char),
                )
            )
        previous = current
    return previous[-1]


def cer(reference: str, hypothesis: str) -> dict:
    ref = normalize(reference)
    hyp = normalize(hypothesis)
    distance = levenshtein(ref, hyp)
    score = (distance / len(ref)) if ref else (0.0 if not hyp else None)
    return {
        "cer": score,
        "distance": distance,
        "ref_chars": len(ref),
        "hyp_chars": len(hyp),
    }


def offline_child_env(base: dict, threads: int) -> dict:
    """Copy an environment for one offline child. The parent mapping is not edited."""

    if isinstance(threads, bool) or not isinstance(threads, int) or not 1 <= threads <= 3:
        raise InvalidSegment("threads")
    child = dict(base)
    for key in _PROXY_KEYS:
        child.pop(key, None)
    child["HF_HUB_OFFLINE"] = "1"
    child["TRANSFORMERS_OFFLINE"] = "1"
    child["HF_HUB_DISABLE_TELEMETRY"] = "1"
    child["CUDA_VISIBLE_DEVICES"] = ""
    child["TOKENIZERS_PARALLELISM"] = "false"
    for key in _THREAD_KEYS:
        child[key] = str(threads)
    return child


def wav_duration_ms(path: str | Path) -> int:
    with wave.open(str(path)) as handle:
        rate = handle.getframerate()
        frames = handle.getnframes()
    if rate <= 0:
        raise InvalidSegment("rate")
    return int(round(frames * 1000 / rate))


def segments_from_engine(payload: dict, duration_ms: int) -> list[dict]:
    """Turn one engine payload into mix-labeled segments.

    Empty speaker fields stay empty here so :func:`assign_mix_speakers` can
    give each of them its own ``未标注-{id}``. A timestamp-free text blob
    becomes one segment labeled ``未标注-整段``, covering the file.
    """

    rows = []
    for index, segment in enumerate(payload.get("segments") or [], start=1):
        if not isinstance(segment, dict) or not isinstance(segment.get("text"), str):
            raise InvalidSegment("segment")
        text = segment["text"].strip()
        if not text:
            raise InvalidSegment("text")
        for key in ("start", "end"):
            value = segment.get(key)
            if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
                raise InvalidSegment(key)
        start_ms = round(segment["start"] * 1000)
        end_ms = round(segment["end"] * 1000)
        if end_ms <= start_ms or end_ms > duration_ms:
            raise InvalidSegment("range")
        speaker = segment.get("speaker")
        rows.append(
            {
                "id": f"asr-{index:02d}",
                "startMs": start_ms,
                "endMs": end_ms,
                "speaker": "" if speaker in (None, "") else str(speaker),
                "text": text,
            }
        )
    if rows:
        return assign_mix_speakers(rows)
    text = str(payload.get("text") or "").strip()
    if text == "":
        return []
    end_ms = duration_ms if duration_ms > 0 else 1
    return [
        {
            "id": "asr-01",
            "startMs": 0,
            "endMs": end_ms,
            "speaker": "未标注-整段",
            "text": text,
        }
    ]


def hypothesis_text(rows: list[dict]) -> str:
    return "".join(row["text"] for row in rows if row.get("kind", "segment") == "segment")
