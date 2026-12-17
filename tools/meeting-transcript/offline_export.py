"""Read-only transcript export and a separate errata file.

Importing this module does not create a journal, grant recording, or load a model.
A torn journal is refused. This module does not quarantine it.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
from pathlib import Path

from journal import JournalError
from journal.journal import check_export_paths, read_timeline

__version__ = "0.2.0"
FORMAT_VERSION = 2

_ESCAPES = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\\": "&#92;",
    "*": "&#42;",
    "_": "&#95;",
    "`": "&#96;",
    "[": "&#91;",
    "]": "&#93;",
    "(": "&#40;",
    ")": "&#41;",
    "#": "&#35;",
    "!": "&#33;",
    "|": "&#124;",
    "~": "&#126;",
    "{": "&#123;",
    "}": "&#125;",
}
_ENTITIES = sorted(((entity, char) for char, entity in _ESCAPES.items()), key=lambda item: len(item[0]), reverse=True)
_EVIDENCE_CITE = re.compile(r"evidence:([^\s,.;!?，。；！？、）)】\]》”’\"']*)", re.IGNORECASE)
_SOURCE_CITE = re.compile(r"source:(\S+)")
_HEADER_KEYS = {"actor", "journalSha256", "kind", "source", "version"}
_ITEM_KEYS = {"actor", "evidence", "id", "kind", "note", "originalText"}
_ROW_KEYS = ("evidence", "kind", "id", "startMs", "endMs", "speaker", "text", "unknownSpeaker", "overlap", "note")


class OfflineExportError(JournalError):
    """The export or errata cannot be written without changing the journal."""


def escape_text(value: str) -> str:
    if not isinstance(value, str) or "\n" in value or "\r" in value:
        raise OfflineExportError("escape")
    return "".join(_ESCAPES.get(char, char) for char in value)


def unescape_text(value: str) -> str:
    if not isinstance(value, str) or "\n" in value or "\r" in value:
        raise OfflineExportError("escape")
    chars: list[str] = []
    index = 0
    while index < len(value):
        if value[index] != "&":
            chars.append(value[index])
            index += 1
            continue
        found = None
        for entity, char in _ENTITIES:
            if value.startswith(entity, index):
                found = (entity, char)
                break
        if found is None:
            raise OfflineExportError("escape")
        chars.append(found[1])
        index += len(found[0])
    text = "".join(chars)
    if escape_text(text) != value:
        raise OfflineExportError("escape")
    return text


def evidence_id(source: str, row: dict) -> str:
    payload = {
        "endMs": row["endMs"],
        "id": row["id"],
        "kind": row["kind"],
        "source": source,
        "speaker": row["speaker"],
        "startMs": row["startMs"],
        "text": row["text"],
    }
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _original(path: str | Path) -> dict:
    data = Path(path).read_bytes()
    if not data.endswith(b"\n"):
        raise OfflineExportError("unterminated")
    source, records = read_timeline(data)
    rows = []
    for record in records:
        rows.append(
            {
                "id": record["id"],
                "kind": record["kind"],
                "startMs": record["startMs"],
                "endMs": record["endMs"],
                "speaker": record["speaker"],
                "text": record["text"],
                "note": "",
            }
        )
    _annotate(source, rows)
    return {"role": "original", "source": source, "rows": rows,
            "journalSha256": hashlib.sha256(data).hexdigest(), "errataSha256": ""}


def _check_hashes(role: str, journal: str, errata: str) -> None:
    valid_errata = _hex64(errata) if role == "errata" else errata == ""
    if not _hex64(journal) or not valid_errata:
        raise OfflineExportError("revision")


def render_document(document: dict) -> str:
    role = document.get("role")
    if role not in ("original", "errata"):
        raise OfflineExportError("role")
    source = document.get("source")
    if not isinstance(source, str) or source == "":
        raise OfflineExportError("source")
    _check_hashes(role, document.get("journalSha256"), document.get("errataSha256"))
    incoming = document.get("rows")
    if not isinstance(incoming, list):
        raise OfflineExportError("export")
    rows = []
    for row in incoming:
        note = row.get("note") or ""
        if not isinstance(note, str):
            raise OfflineExportError("note")
        if role == "original" and note != "":
            raise OfflineExportError("role-note")
        kind = row["kind"]
        if kind not in ("segment", "gap"):
            raise OfflineExportError("kind")
        rows.append(
            {
                "id": row["id"],
                "kind": kind,
                "startMs": row["startMs"],
                "endMs": row["endMs"],
                "speaker": row["speaker"],
                "text": row["text"],
                "note": note,
            }
        )
    _annotate(source, rows)
    lines = [
        f"FLOW_OFFLINE_EXPORT {FORMAT_VERSION}",
        f"role={role}",
        f"source={escape_text(source)}",
        f"journalSha256={document['journalSha256']}",
        f"errataSha256={document['errataSha256']}",
        f"count={len(rows)}",
    ]
    for row in rows:
        lines.extend(
            [
                "row",
                f"evidence={row['evidence']}",
                f"kind={row['kind']}",
                f"id={escape_text(row['id'])}",
                f"startMs={row['startMs']}",
                f"endMs={row['endMs']}",
                f"speaker={escape_text(row['speaker'])}",
                f"text={escape_text(row['text'])}",
                f"unknownSpeaker={1 if row['unknownSpeaker'] else 0}",
                f"overlap={1 if row['overlap'] else 0}",
                f"note={escape_text(row['note'])}",
                "endrow",
            ]
        )
    return "\n".join(lines) + "\n"


def parse_export(text: str) -> dict:
    if not isinstance(text, str) or "\r" in text or text.startswith("\ufeff") or not text.endswith("\n"):
        raise OfflineExportError("export")
    lines = text[:-1].split("\n")
    if len(lines) < 6 or lines[0] != f"FLOW_OFFLINE_EXPORT {FORMAT_VERSION}":
        raise OfflineExportError("export")
    role = _field(lines[1], "role")
    if role not in ("original", "errata"):
        raise OfflineExportError("role")
    source = unescape_text(_field(lines[2], "source"))
    journal_hash = _field(lines[3], "journalSha256")
    errata_hash = _field(lines[4], "errataSha256")
    _check_hashes(role, journal_hash, errata_hash)
    count_raw = _field(lines[5], "count")
    if not count_raw.isdigit():
        raise OfflineExportError("count")
    count = int(count_raw)
    rows = []
    index = 6
    while index < len(lines):
        if lines[index] != "row" or index + 11 >= len(lines) or lines[index + 11] != "endrow":
            raise OfflineExportError("export")
        values = {}
        for offset, key in enumerate(_ROW_KEYS, start=1):
            values[key] = _field(lines[index + offset], key)
        index += 12
        if values["kind"] not in ("segment", "gap"):
            raise OfflineExportError("kind")
        try:
            start = int(values["startMs"])
            end = int(values["endMs"])
        except ValueError as exc:
            raise OfflineExportError("export") from exc
        if values["startMs"] != str(start) or values["endMs"] != str(end) or start < 0 or end < start:
            raise OfflineExportError("export")
        if values["unknownSpeaker"] not in ("0", "1") or values["overlap"] not in ("0", "1"):
            raise OfflineExportError("export")
        if not _hex64(values["evidence"]):
            raise OfflineExportError("evidence")
        rows.append(
            {
                "id": unescape_text(values["id"]),
                "kind": values["kind"],
                "startMs": start,
                "endMs": end,
                "speaker": unescape_text(values["speaker"]),
                "text": unescape_text(values["text"]),
                "note": unescape_text(values["note"]),
                "unknownSpeaker": values["unknownSpeaker"] == "1",
                "overlap": values["overlap"] == "1",
                "evidence": values["evidence"],
            }
        )
    if len(rows) != count:
        raise OfflineExportError("count")
    fresh_rows = [
        {
            "id": row["id"],
            "kind": row["kind"],
            "startMs": row["startMs"],
            "endMs": row["endMs"],
            "speaker": row["speaker"],
            "text": row["text"],
            "note": row["note"],
        }
        for row in rows
    ]
    _annotate(source, fresh_rows)
    for parsed, fresh in zip(rows, fresh_rows, strict=True):
        if role == "original" and parsed["note"] != "":
            raise OfflineExportError("role-note")
        if parsed["evidence"] != fresh["evidence"]:
            raise OfflineExportError("evidence")
        if parsed["unknownSpeaker"] != fresh["unknownSpeaker"] or parsed["overlap"] != fresh["overlap"]:
            raise OfflineExportError("export")
    return {"role": role, "source": source, "rows": rows,
            "journalSha256": journal_hash, "errataSha256": errata_hash}


def export_offline(journal_path: str | Path, out_path: str | Path) -> str:
    check_export_paths(Path(journal_path), Path(out_path))
    document = _original(journal_path)
    return _write_same(Path(out_path), render_document(document).encode("utf-8"))


def add_erratum(
    journal_path: str | Path,
    errata_path: str | Path,
    *,
    segment_id: str,
    note: str,
    actor: str,
) -> str:
    check_export_paths(Path(journal_path), Path(errata_path))
    document = _original(journal_path)
    actor = _plain(actor, "actor")
    note = _plain(note, "note")
    segment_id = _plain(segment_id, "id")
    rows = document["rows"]
    by_id = {row["id"]: row for row in rows}
    row = by_id.get(segment_id)
    if row is None:
        raise OfflineExportError("unknown-id")
    evidence_ids = {item["evidence"] for item in rows}
    _check_note(note, document["source"], evidence_ids)
    item = {
        "actor": actor,
        "evidence": row["evidence"],
        "id": segment_id,
        "kind": "erratum",
        "note": note,
        "originalText": row["text"],
    }
    errata_path = Path(errata_path)
    if not errata_path.exists():
        header = {
            "actor": actor,
            "journalSha256": document["journalSha256"],
            "kind": "header",
            "source": document["source"],
            "version": 1,
        }
        payload = (_line(header) + "\n" + _line(item) + "\n").encode("utf-8")
        _write_same(errata_path, payload)
        return "written"
    previous = errata_path.read_bytes()
    header, items = _parse_errata(previous)
    _bind(document, header, items)
    if actor != header["actor"]:
        raise OfflineExportError("conflict")
    for existing in items:
        if existing["id"] == segment_id:
            if existing == item:
                return "exists"
            raise OfflineExportError("conflict")
    _replace(errata_path, previous + (_line(item) + "\n").encode("utf-8"))
    return "written"


def _corrected(journal_path: str | Path, errata_path: str | Path) -> dict:
    document = _original(journal_path)
    data = Path(errata_path).read_bytes()
    header, items = _parse_errata(data)
    _bind(document, header, items)
    notes = {item["id"]: item["note"] for item in items}
    for row in document["rows"]:
        row["note"] = notes.get(row["id"], "")
    document.update(role="errata", errataSha256=hashlib.sha256(data).hexdigest())
    return document


def render_errata_view(journal_path: str | Path, errata_path: str | Path, out_path: str | Path) -> str:
    check_export_paths(Path(journal_path), Path(out_path))
    document = _corrected(journal_path, errata_path)
    return _write_same(Path(out_path), render_document(document).encode("utf-8"))


def verify_errata_view(journal_path: str | Path, errata_path: str | Path, view_path: str | Path) -> dict:
    """Recompute against caller-selected sources. Parsing a view alone cannot establish provenance."""
    expected = _corrected(journal_path, errata_path)
    if Path(view_path).read_bytes() != render_document(expected).encode("utf-8"):
        raise OfflineExportError("view-mismatch")
    return expected


def _parse_errata(data: bytes) -> tuple[dict, list[dict]]:
    text = data.decode("utf-8")
    if text == "" or not text.endswith("\n") or "\r" in text:
        raise OfflineExportError("errata")
    lines = text[:-1].split("\n")
    if len(lines) < 2:
        raise OfflineExportError("errata")
    try:
        header = json.loads(lines[0])
    except json.JSONDecodeError as exc:
        raise OfflineExportError("errata") from exc
    if not isinstance(header, dict) or set(header) != _HEADER_KEYS:
        raise OfflineExportError("errata")
    if header["kind"] != "header" or header["version"] != 1:
        raise OfflineExportError("errata")
    if not isinstance(header["source"], str) or header["source"] == "":
        raise OfflineExportError("errata")
    _plain(header["actor"], "errata")
    if not _hex64(header["journalSha256"]):
        raise OfflineExportError("errata")
    items = []
    seen: set[str] = set()
    for raw in lines[1:]:
        try:
            item = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise OfflineExportError("errata") from exc
        if not isinstance(item, dict) or set(item) != _ITEM_KEYS or item["kind"] != "erratum":
            raise OfflineExportError("errata")
        if not isinstance(item["id"], str) or item["id"] in seen:
            raise OfflineExportError("conflict")
        seen.add(item["id"])
        items.append(item)
    return header, items


def _annotate(source: str, rows: list[dict]) -> None:
    for row in rows:
        row["unknownSpeaker"] = row["speaker"] == "" or row["speaker"] == "未知" or row["speaker"].startswith("未标注-")
        row["evidence"] = evidence_id(source, row)
        row["overlap"] = False
    # At each start the longest-reaching earlier interval is enough. Any
    # other earlier interval still active already overlapped that one.
    farthest = None
    for row in sorted(rows, key=lambda r: r["startMs"]):
        if row["startMs"] >= row["endMs"]:
            continue
        if farthest is not None and row["startMs"] < farthest["endMs"]:
            farthest["overlap"] = row["overlap"] = True
        if farthest is None or row["endMs"] > farthest["endMs"]:
            farthest = row


def _bind(document: dict, header: dict, items: list[dict]) -> None:
    rows = document["rows"]
    if header["source"] != document["source"]:
        raise OfflineExportError("cross-meeting")
    if header["journalSha256"] != document["journalSha256"]:
        raise OfflineExportError("journal-changed")
    by_id = {row["id"]: row for row in rows}
    evidence_ids = {row["evidence"] for row in rows}
    for item in items:
        if item["actor"] != header["actor"]:
            raise OfflineExportError("conflict")
        row = by_id.get(item["id"])
        if row is None:
            raise OfflineExportError("unknown-id")
        if item["evidence"] != row["evidence"]:
            raise OfflineExportError("cross-meeting")
        if item["originalText"] != row["text"]:
            raise OfflineExportError("recognition-mismatch")
        _plain(item["note"], "note")
        _check_note(item["note"], document["source"], evidence_ids)


def _check_note(note: str, source: str, evidence_ids: set[str]) -> None:
    for cited in _EVIDENCE_CITE.findall(note):
        if cited not in evidence_ids:
            raise OfflineExportError("cross-meeting")
    for cited in _SOURCE_CITE.findall(note):
        if cited != source:
            raise OfflineExportError("cross-meeting")


def _plain(value: object, field: str) -> str:
    if not isinstance(value, str) or value == "" or "\n" in value or "\r" in value or "\t" in value:
        raise OfflineExportError(field)
    return value


def _hex64(value: object) -> bool:
    return isinstance(value, str) and len(value) == 64 and all(char in "0123456789abcdef" for char in value)


def _field(line: str, key: str) -> str:
    prefix = key + "="
    if not line.startswith(prefix):
        raise OfflineExportError("export")
    return line[len(prefix) :]


def _line(record: dict) -> str:
    return json.dumps(record, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def _write_all(fd: int, payload: bytes) -> None:
    view = memoryview(payload)
    while view:
        written = os.write(fd, view)
        if written <= 0:
            raise OSError("short write")
        view = view[written:]


def _write_same(path: Path, payload: bytes) -> str:
    if path.exists():
        if path.read_bytes() == payload:
            return "exists"
        raise OfflineExportError("dest-differs")
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        _write_all(fd, payload)
        os.fsync(fd)
    except Exception:
        os.close(fd)
        path.unlink(missing_ok=True)
        raise
    os.close(fd)
    return "written"


def _replace(path: Path, payload: bytes) -> None:
    temporary = Path(str(path) + ".writing")
    if temporary.exists():
        raise OfflineExportError("busy")
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        _write_all(fd, payload)
        os.fsync(fd)
    except Exception:
        os.close(fd)
        temporary.unlink(missing_ok=True)
        raise
    os.close(fd)
    os.replace(temporary, path)
