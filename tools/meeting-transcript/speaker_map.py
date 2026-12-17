"""Opt-in attribution from trusted single-source spans on the recorded PCM clock.

A grant alone does not identify the audio. A model cluster is never a roster ID.
The input producer must exclude mixes and uncertain boundaries from the spans.
"""
from __future__ import annotations

import hashlib
import json
import unicodedata
from bisect import bisect_right
from decimal import Decimal, InvalidOperation
from pathlib import Path

from record import wav_duration_ms


def _unique(pairs):
    data = dict(pairs)
    if len(data) != len(pairs):
        raise ValueError("duplicate speaker map key")
    return data


def _string(value):
    return (isinstance(value, str) and value and value == value.strip()
            and all(unicodedata.category(c)[0] != "C" and c not in "\u2028\u2029" for c in value))


def _integer(value, minimum=0):
    return type(value) is int and value >= minimum


def _seconds(ms: int) -> Decimal:
    # Compare in seconds so context precision never rounds engine timestamps.
    return Decimal(f"{ms}e-3")


def _audio_hash(audio: Path) -> str:
    digest = hashlib.sha256()
    with audio.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


class SpeakerMap:
    def __init__(self, path: Path, source: str, audio: Path):
        raw = path.read_bytes()
        self.digest = hashlib.sha256(raw).hexdigest()
        data = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique)
        if (not isinstance(data, dict) or set(data) != {"source", "audioSha256", "turns"}
                or not source.strip() or data["source"] != source or not isinstance(data["turns"], list)):
            raise ValueError("invalid speaker map or source")
        self.audio_hash = data["audioSha256"]
        self.verify_audio(audio)
        duration = wav_duration_ms(audio)
        self.turns = data["turns"]
        self.starts = []
        peers = {}
        end, generation, holder = 0, -1, None
        fields = {"startMs", "endMs", "peerId", "participantId", "displayName", "floorGen", "floorParticipantId"}
        for turn in self.turns:
            if not isinstance(turn, dict) or set(turn) != fields:
                raise ValueError("invalid source window")
            start, stop = turn["startMs"], turn["endMs"]
            peer, pid = turn["peerId"], turn["participantId"]
            gen, owner = turn["floorGen"], turn["floorParticipantId"]
            if not (_integer(start, end) and _integer(stop, start+1) and stop <= duration):
                raise ValueError("overlapping, unordered or out-of-range source window")
            if (not _string(peer) or not _integer(pid, 1) or not _string(turn["displayName"])
                    or turn["displayName"].startswith("未标注-") or peers.setdefault(peer, pid) != pid):
                raise ValueError("invalid or conflicting participant identity")
            if (not _integer(gen, max(0, generation))
                    or (owner is not None and not _integer(owner, 1))
                    or (gen == generation and holder != owner)):
                raise ValueError("stale or conflicting floor generation")
            self.starts.append(_seconds(start))
            end, generation, holder = stop, gen, owner

    def verify_audio(self, audio: Path) -> None:
        if _audio_hash(audio) != self.audio_hash:
            raise ValueError("speaker map audio mismatch")

    def attribute(self, segments: list[dict], raw_segments: list[dict], times: list[dict]) -> tuple[list[dict], dict]:
        rows, audit = [], []
        for row, raw, time in zip(segments, raw_segments, times, strict=True):
            # Rounding for display must never pull a straddling word into a grant.
            try:
                start, stop = Decimal(time["start"]), Decimal(time["end"])
            except InvalidOperation as exc:
                raise ValueError("unrepresentable engine timestamp") from exc
            entry = {"id": row["id"], "modelSpeaker": raw.get("speaker")}
            speaker = "未标注-" + row["id"]
            i = bisect_right(self.starts, start) - 1
            if i < 0 or _seconds(self.turns[i]["endMs"]) <= start:
                entry["reason"] = "no-window"
            elif stop > _seconds(self.turns[i]["endMs"]):
                entry["reason"] = "cross-boundary"
            else:
                turn = self.turns[i]
                entry.update(peerId=turn["peerId"], floorGen=turn["floorGen"])
                if turn["floorParticipantId"] is None:
                    entry["reason"] = "no-holder"
                elif turn["floorParticipantId"] != turn["participantId"]:
                    entry["reason"] = "floor-mismatch"
                else:
                    entry.update(reason="matched", participantId=turn["participantId"])
                    speaker = f"{turn['displayName']}（#{turn['participantId']}）"
            rows.append({**row, "speaker": speaker})
            audit.append(entry)
        return rows, {"mapSha256": self.digest, "audioSha256": self.audio_hash, "segments": audit}
