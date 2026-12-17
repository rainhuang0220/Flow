"""Append-only transcript journal.

Importing this module does not create a file, grant recording, or load a model.
A journal records only after ``create`` and ``grant``. ``revoke`` is terminal.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
import unicodedata
from pathlib import Path

__version__ = "0.1.0"


class JournalError(Exception):
    """Base error for a journal that cannot safely continue."""


class NotGranted(JournalError):
    """Recording was attempted before an explicit grant."""


class RecordingRevoked(JournalError):
    """The journal was revoked and must not accept more transcript lines."""


class SegmentConflict(JournalError):
    """The same segment id was reused with different content."""


class InvalidSegment(JournalError):
    """A field or event cannot be stored without changing its meaning."""


class CorruptJournal(JournalError):
    """A complete line is not a journal record. The file is left untouched."""


_TRANSCRIPT_KINDS = ("segment", "gap")


def _token(value: object, field: str) -> str:
    if not isinstance(value, str) or "\n" in value or "\r" in value or "\t" in value:
        raise InvalidSegment(field)
    return value


def _millis(value: object, field: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise InvalidSegment(field)
    return value


def _dump(record: dict) -> bytes:
    return (
        json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n"
    ).encode("utf-8")


def _write_all(fd: int, payload: bytes) -> None:
    view = memoryview(payload)
    while view:
        written = os.write(fd, view)
        if written <= 0:
            raise OSError("short write")
        view = view[written:]


def _fsync_directory(directory: Path) -> None:
    fd = os.open(directory, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _create_file(path: Path, payload: bytes) -> None:
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        _write_all(fd, payload)
        os.fsync(fd)
    finally:
        os.close(fd)
    _fsync_directory(path.parent)


def _overwrite(path: Path, payload: bytes) -> None:
    fd, name = tempfile.mkstemp(dir=path.parent, prefix=".recover-")
    try:
        try:
            _write_all(fd, payload)
            os.fsync(fd)
        finally:
            os.close(fd)
        os.replace(name, path)
        _fsync_directory(path.parent)
    finally:
        Path(name).unlink(missing_ok=True)


def _content(record: dict) -> tuple:
    return (
        record["kind"],
        record["id"],
        record["startMs"],
        record["endMs"],
        record["speaker"],
        record["text"],
        record["source"],
    )


def _transcript_record(
    *,
    kind: str,
    segment_id: object,
    start_ms: object,
    end_ms: object,
    speaker: object,
    text: object,
    source: str,
) -> dict:
    if kind not in _TRANSCRIPT_KINDS:
        raise InvalidSegment("kind")
    segment_id = _token(segment_id, "id")
    speaker = _token(speaker, "speaker")
    text = _token(text, "text")
    start = _millis(start_ms, "startMs")
    end = _millis(end_ms, "endMs")
    if segment_id == "" or end < start:
        raise InvalidSegment("range")
    if kind == "segment" and (speaker == "" or text == ""):
        raise InvalidSegment("segment")
    if kind == "gap" and "缺段" not in text:
        raise InvalidSegment("gap")
    return {
        "kind": kind,
        "id": segment_id,
        "startMs": start,
        "endMs": end,
        "speaker": speaker,
        "text": text,
        "source": source,
    }


def _effect(record: dict) -> tuple:
    kind = record["kind"]
    if kind == "grant":
        return ("grant", record["actor"], record["source"])
    if kind == "revoke":
        return ("revoke", record["actor"], record["source"])
    return _content(record)


def _parse(path: Path) -> tuple[str, list[dict]]:
    try:
        text = path.read_text(encoding="utf-8")
    except UnicodeDecodeError as exc:
        raise CorruptJournal("encoding") from exc
    return _parse_text(text)


def _parse_text(text: str) -> tuple[str, list[dict]]:
    if text == "" or not text.endswith("\n"):
        raise CorruptJournal("unterminated")
    raw_lines = text[:-1].split("\n")
    try:
        header = json.loads(raw_lines[0])
    except json.JSONDecodeError as exc:
        raise CorruptJournal("header") from exc
    if (
        not isinstance(header, dict)
        or header.get("kind") != "header"
        or header.get("version") != 1
        or not isinstance(header.get("source"), str)
        or header["source"] == ""
    ):
        raise CorruptJournal("header")
    source = header["source"]
    records = []
    seen: set[str] = set()
    for raw in raw_lines[1:]:
        try:
            record = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise CorruptJournal("line") from exc
        if not isinstance(record, dict):
            raise CorruptJournal("line")
        kind = record.get("kind")
        if kind in ("grant", "revoke"):
            if record.get("source") != source or not isinstance(record.get("actor"), str):
                raise CorruptJournal(kind)
            if record["actor"] == "":
                raise CorruptJournal(kind)
        elif kind in _TRANSCRIPT_KINDS:
            try:
                checked = _transcript_record(
                    kind=kind,
                    segment_id=record.get("id"),
                    start_ms=record.get("startMs"),
                    end_ms=record.get("endMs"),
                    speaker=record.get("speaker"),
                    text=record.get("text"),
                    source=source,
                )
            except InvalidSegment as exc:
                raise CorruptJournal(str(exc)) from exc
            if record != checked:
                raise CorruptJournal("fields")
            if checked["id"] in seen:
                raise CorruptJournal("duplicate")
            seen.add(checked["id"])
            record = checked
        else:
            raise CorruptJournal("kind")
        records.append(record)
    _state_of(records)
    return source, records


def _state_of(records: list[dict]) -> tuple[str, str | None]:
    state = "closed"
    actor = None
    for record in records:
        kind = record["kind"]
        if kind == "grant":
            if state != "closed":
                raise CorruptJournal("grant")
            state = "open"
            actor = record["actor"]
        elif kind == "revoke":
            if state != "open" or record["actor"] != actor:
                raise CorruptJournal("revoke")
            state = "revoked"
        elif state != "open":
            raise CorruptJournal("transcript")
    return state, actor


def _preserve(path: Path, suffix: str, data: bytes) -> None:
    copy = Path(f"{path}.{suffix}")
    if copy.exists() and copy.read_bytes() != data:
        copy = Path(f"{copy}-{hashlib.sha256(data).hexdigest()[:12]}")
    if not copy.exists():
        _create_file(copy, data)
    elif copy.read_bytes() != data:
        raise CorruptJournal(suffix)


def _suspension(path: Path) -> Path:
    return Path(f"{path}.suspended")


def check_export_paths(journal: Path, *outputs: Path, prior: os.stat_result | None = None) -> None:
    """Protect recovery names and files, including the inode replaced by recovery."""
    journal = journal.resolve()

    def key(name: str) -> str:
        return unicodedata.normalize("NFC", name).casefold()

    reserved = re.compile(re.escape(key(journal.name)) +
                          r"(?:\.(?:suspended|(?:original|partial)(?:-[0-9a-f]{12})?))?")
    for output in outputs:
        # Check both the directory entry and its target, even before the
        # first interruption creates a backup or suspension marker.
        for path in (output.parent.resolve() / output.name, output.resolve()):
            if path.is_relative_to(journal.parent):
                parts = path.relative_to(journal.parent).parts
                if parts and reserved.fullmatch(key(parts[0])):
                    raise JournalError(f"reserved journal path: {output}")

    existing = [path.stat() for path in outputs if path.exists()]
    if not existing:
        return
    if prior is not None and any(os.path.samestat(prior, info) for info in existing):
        raise JournalError("output aliases the pre-recovery journal")
    # A hard link can be in any other directory. Include the digest-suffixed
    # copies made when a previous recovery was itself interrupted.
    if not journal.parent.exists():
        return  # No recovery copy can exist yet in a fresh output directory.
    for entry in journal.parent.iterdir():
        if reserved.fullmatch(key(entry.name)) and entry.exists():
            protected = entry.stat()
            if any(os.path.samestat(protected, info) for info in existing):
                raise JournalError(f"output aliases {entry}")


def _quarantine_partial(path: Path) -> bytes:
    data = path.read_bytes()
    if data.endswith(b"\n") or data == b"":
        return b""
    newline = data.rfind(b"\n")
    if newline == -1:
        raise CorruptJournal("no complete line")
    complete, partial = data[: newline + 1], data[newline + 1 :]
    try:
        source, records = _parse_text(complete.decode("utf-8"))
    except UnicodeDecodeError as exc:
        raise CorruptJournal("encoding") from exc

    state, actor = _state_of(records)
    _preserve(path, "original", data)
    _preserve(path, "partial", partial)
    if state == "open":
        revoke = _dump({"kind": "revoke", "actor": actor, "source": source})
        if partial == revoke[:-1]:
            # Publish a sealed journal in one replacement. Never expose an
            # open prefix while repairing a revoke missing just its newline.
            complete += revoke
        elif not _suspension(path).exists():
            # Commit the hold before removing evidence of the interrupted
            # write. A crash at either boundary must still require consent.
            _create_file(_suspension(path), b"suspended\n")
    _overwrite(path, complete)
    return partial


def _timeline(records: list[dict]) -> list[dict]:
    rows = [dict(record) for record in records if record["kind"] in _TRANSCRIPT_KINDS]
    rows.sort(key=lambda row: (row["startMs"], row["endMs"], row["id"]))
    return rows


def read_timeline(data: bytes) -> tuple[str, list[dict]]:
    """Decode one complete snapshot without running recovery or acquiring a writer."""
    try:
        source, records = _parse_text(data.decode("utf-8"))
    except UnicodeDecodeError as exc:
        raise CorruptJournal("encoding") from exc
    return source, _timeline(records)


class SegmentJournal:
    """One meeting's segment log. The caller chooses the path; nothing starts itself."""

    def __init__(self, path: Path, source: str, records: list[dict], partial_tail: bytes):
        self.path = path
        self.source = source
        self.partial_tail = partial_tail
        self._records = records
        self._state, self._actor = _state_of(records)
        self._snapshot = path.stat()

    @classmethod
    def create(cls, path: str | Path, *, source: str) -> SegmentJournal:
        path = Path(path)
        source = _token(source, "source")
        if source == "":
            raise InvalidSegment("source")
        if path.exists():
            raise InvalidSegment("path")
        _create_file(path, _dump({"kind": "header", "version": 1, "source": source}))
        return cls(path, source, [], b"")

    @classmethod
    def open(cls, path: str | Path) -> SegmentJournal:
        path = Path(path).resolve(strict=True)
        partial = _quarantine_partial(path)
        source, records = _parse(path)
        return cls(path, source, records, partial)

    def grant(self, actor: str) -> str:
        actor = _token(actor, "actor")
        if actor == "":
            raise InvalidSegment("actor")
        if self._state == "revoked":
            raise RecordingRevoked("revoked")
        if self._state == "open":
            if self._actor != actor:
                raise InvalidSegment("actor")
            self._check_snapshot(self.path.stat())
            if _suspension(self.path).exists():
                _suspension(self.path).unlink()
                _fsync_directory(self.path.parent)
                return "resumed"
            return "exists"
        self._append({"kind": "grant", "actor": actor, "source": self.source})
        self._state = "open"
        self._actor = actor
        return "written"

    def revoke(self, actor: str) -> str:
        actor = _token(actor, "actor")
        if actor == "":
            raise InvalidSegment("actor")
        if self._state == "closed":
            raise NotGranted("closed")
        if self._state == "revoked":
            if self._actor != actor:
                raise InvalidSegment("actor")
            return "exists"
        if self._actor != actor:
            raise InvalidSegment("actor")
        self._append({"kind": "revoke", "actor": actor, "source": self.source})
        self._state = "revoked"
        if _suspension(self.path).exists():
            _suspension(self.path).unlink()
            _fsync_directory(self.path.parent)
        return "written"

    def append(
        self,
        *,
        id: str,
        start_ms: int,
        end_ms: int,
        speaker: str,
        text: str,
    ) -> str:
        return self._write(
            "segment",
            segment_id=id,
            start_ms=start_ms,
            end_ms=end_ms,
            speaker=speaker,
            text=text,
        )

    def mark_gap(
        self,
        *,
        id: str,
        start_ms: int,
        end_ms: int,
        speaker: str = "",
        text: str = "[缺段]",
    ) -> str:
        return self._write(
            "gap",
            segment_id=id,
            start_ms=start_ms,
            end_ms=end_ms,
            speaker=speaker,
            text=text,
        )

    def replay(self, events: list[dict]) -> None:
        if not isinstance(events, list):
            raise InvalidSegment("events")
        collapsed = _collapse([self._normalize(event) for event in events])
        stored = [_effect(record) for record in self._records]
        if len(stored) > len(collapsed):
            if stored[: len(collapsed)] != collapsed:
                raise SegmentConflict("replay")
            return
        if stored != collapsed[: len(stored)]:
            raise SegmentConflict("replay")
        for effect in collapsed[len(stored) :]:
            self._apply(effect)

    def timeline(self) -> list[dict]:
        return _timeline(self._records)

    def export_text(self) -> str:
        return "".join(
            f"{row['id']}\t{row['startMs']}\t{row['endMs']}\t{row['speaker']}\t{row['text']}\n"
            for row in self.timeline()
        )

    def _write(
        self,
        kind: str,
        *,
        segment_id: str,
        start_ms: int,
        end_ms: int,
        speaker: str,
        text: str,
    ) -> str:
        if self._state == "closed":
            raise NotGranted("closed")
        if self._state == "revoked":
            raise RecordingRevoked("revoked")
        if _suspension(self.path).exists():
            raise NotGranted("suspended")
        record = _transcript_record(
            kind=kind,
            segment_id=segment_id,
            start_ms=start_ms,
            end_ms=end_ms,
            speaker=speaker,
            text=text,
            source=self.source,
        )
        existing = self._find(record["id"])
        if existing is not None:
            if _content(existing) == _content(record):
                return "exists"
            raise SegmentConflict(record["id"])
        self._append(record)
        return "written"

    def _find(self, segment_id: str) -> dict | None:
        for record in self._records:
            if record.get("id") == segment_id:
                return record
        return None

    def _normalize(self, event: dict) -> tuple:
        if not isinstance(event, dict):
            raise InvalidSegment("event")
        if "source" in event and event["source"] != self.source:
            raise InvalidSegment("source")
        op = event.get("op")
        if op == "grant":
            actor = _token(event.get("actor"), "actor")
            if actor == "":
                raise InvalidSegment("actor")
            return ("grant", actor, self.source)
        if op == "revoke":
            actor = _token(event.get("actor"), "actor")
            if actor == "":
                raise InvalidSegment("actor")
            return ("revoke", actor, self.source)
        if op not in ("append", "gap"):
            raise InvalidSegment("op")
        record = _transcript_record(
            kind="gap" if op == "gap" else "segment",
            segment_id=event.get("id"),
            start_ms=event.get("startMs"),
            end_ms=event.get("endMs"),
            speaker=event.get("speaker"),
            text=event.get("text"),
            source=self.source,
        )
        return _effect(record)

    def _apply(self, effect: tuple) -> None:
        kind = effect[0]
        if kind == "grant":
            self.grant(effect[1])
        elif kind == "revoke":
            self.revoke(effect[1])
        elif kind == "segment":
            self.append(
                id=effect[1],
                start_ms=effect[2],
                end_ms=effect[3],
                speaker=effect[4],
                text=effect[5],
            )
        else:
            self.mark_gap(
                id=effect[1],
                start_ms=effect[2],
                end_ms=effect[3],
                speaker=effect[4],
                text=effect[5],
            )

    def _check_snapshot(self, current: os.stat_result) -> None:
        previous = self._snapshot
        if (
            not os.path.samestat(previous, current)
            or previous.st_size != current.st_size
            or previous.st_mtime_ns != current.st_mtime_ns
        ):
            raise CorruptJournal("journal changed; reopen it")

    def _append(self, record: dict) -> None:
        self._require_terminated()
        payload = _dump(record)
        fd = os.open(self.path, os.O_WRONLY | os.O_APPEND)
        try:
            self._check_snapshot(os.fstat(fd))
            _write_all(fd, payload)
            os.fsync(fd)
            self._snapshot = os.fstat(fd)
        finally:
            os.close(fd)
        self._records.append(record)

    def _require_terminated(self) -> None:
        with self.path.open("rb") as handle:
            handle.seek(0, os.SEEK_END)
            if handle.tell() == 0:
                raise CorruptJournal("empty")
            handle.seek(-1, os.SEEK_END)
            if handle.read(1) != b"\n":
                raise CorruptJournal("torn")


def _collapse(effects: list[tuple]) -> list[tuple]:
    collapsed = []
    seen: dict[str, tuple] = {}
    state = "closed"
    actor = None
    for effect in effects:
        kind = effect[0]
        if kind == "grant":
            if state == "revoked":
                raise RecordingRevoked("revoked")
            if state == "open":
                if effect[1] != actor:
                    raise InvalidSegment("actor")
                continue
            state = "open"
            actor = effect[1]
            collapsed.append(effect)
            continue
        if kind == "revoke":
            if state == "closed":
                raise NotGranted("closed")
            if state == "revoked":
                if effect[1] != actor:
                    raise InvalidSegment("actor")
                continue
            if effect[1] != actor:
                raise InvalidSegment("actor")
            state = "revoked"
            collapsed.append(effect)
            continue
        if state == "closed":
            raise NotGranted("closed")
        if state == "revoked":
            raise RecordingRevoked("revoked")
        previous = seen.get(effect[1])
        if previous is not None:
            if previous != effect:
                raise SegmentConflict(effect[1])
            continue
        seen[effect[1]] = effect
        collapsed.append(effect)
    return collapsed
