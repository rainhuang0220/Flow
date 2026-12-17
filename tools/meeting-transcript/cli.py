"""Optional transcript CLI. Importing it does not record or load a model.

``transcribe`` is the only command that can start a local model process, and
only after the caller names an interpreter, a model directory, and an actor.
A cancel file present at startup skips that process.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

from journal import JournalError, SegmentJournal
from journal.journal import check_export_paths
from offline_export import add_erratum, export_offline, render_errata_view, verify_errata_view
from speaker_map import SpeakerMap
from record import (
    assign_track_speakers,
    cer,
    commit_hypothesis,
    fill_coverage,
    hypothesis_text,
    normalize,
    offline_child_env,
    segments_from_engine,
    transcript_rows,
    wav_duration_ms,
    write_transcript,
)

__version__ = "0.1.0"

MEMORY_LIMIT_BYTES = 8 * 1024 * 1024 * 1024
DISK_LIMIT_BYTES = 80 * 1024 * 1024 * 1024
CER_LIMIT = 0.50


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="meeting-transcript")
    parser.add_argument("--version", action="version", version=__version__)
    commands = parser.add_subparsers(dest="command", required=True)

    init = commands.add_parser("init")
    _journal_arg(init)
    init.add_argument("--source", required=True)

    grant = commands.add_parser("grant")
    _journal_arg(grant)
    grant.add_argument("--actor", required=True)

    revoke = commands.add_parser("revoke")
    _journal_arg(revoke)
    revoke.add_argument("--actor", required=True)

    for name in ("append", "gap"):
        command = commands.add_parser(name)
        _journal_arg(command)
        command.add_argument("--id", required=True)
        command.add_argument("--start-ms", required=True, type=int)
        command.add_argument("--end-ms", required=True, type=int)
        command.add_argument("--speaker", default="")
        command.add_argument("--text", required=True)

    export = commands.add_parser("export")
    _journal_arg(export)
    export.add_argument("--transcript", required=True)
    export.add_argument("--text", required=True)

    offline = commands.add_parser("offline-export")
    _journal_arg(offline)
    offline.add_argument("--out", required=True)

    errata_add = commands.add_parser("errata-add")
    _journal_arg(errata_add)
    errata_add.add_argument("--errata", required=True)
    errata_add.add_argument("--id", required=True)
    errata_add.add_argument("--note", required=True)
    errata_add.add_argument("--actor", required=True)

    errata_view = commands.add_parser("errata-view")
    _journal_arg(errata_view)
    errata_view.add_argument("--errata", required=True)
    errata_view.add_argument("--out", required=True)

    verify = commands.add_parser("errata-verify")
    _journal_arg(verify)
    verify.add_argument("--errata", required=True)
    verify.add_argument("--view", required=True)

    tracks = commands.add_parser("tracks")
    _journal_arg(tracks)
    tracks.add_argument("--spec", required=True)

    mix = commands.add_parser("mix")
    _journal_arg(mix)
    mix.add_argument("--spec", required=True)

    cover = commands.add_parser("cover")
    _journal_arg(cover)
    cover.add_argument("--duration-ms", required=True, type=int)

    transcribe = commands.add_parser("transcribe")
    _journal_arg(transcribe)
    transcribe.add_argument("--audio", required=True)
    transcribe.add_argument("--speaker-map", help="Trusted hosted-mode source windows on this WAV's clock.")
    transcribe.add_argument("--reference-text", help="Evaluation only. Omit for unscored transcription.")
    transcribe.add_argument("--python", required=True)
    transcribe.add_argument("--model-dir", required=True)
    transcribe.add_argument("--actor", required=True)
    transcribe.add_argument("--source", required=True)
    transcribe.add_argument("--threads", required=True, type=int)
    transcribe.add_argument("--cancel-file")
    transcribe.add_argument("--transcript")
    transcribe.add_argument("--text")
    transcribe.add_argument("--result")
    transcribe.add_argument("--stdout-file")
    transcribe.add_argument("--stderr-file")

    args = parser.parse_args(argv)
    try:
        if args.command == "transcribe":
            return _transcribe(args)
        if args.command == "init":
            SegmentJournal.create(args.journal, source=args.source)
            return 0
        if args.command == "grant":
            print(SegmentJournal.open(args.journal).grant(args.actor))
            return 0
        if args.command == "revoke":
            print(SegmentJournal.open(args.journal).revoke(args.actor))
            return 0
        if args.command == "append":
            journal = SegmentJournal.open(args.journal)
            print(
                journal.append(
                    id=args.id,
                    start_ms=args.start_ms,
                    end_ms=args.end_ms,
                    speaker=args.speaker,
                    text=args.text,
                )
            )
            return 0
        if args.command == "gap":
            journal = SegmentJournal.open(args.journal)
            print(
                journal.mark_gap(
                    id=args.id,
                    start_ms=args.start_ms,
                    end_ms=args.end_ms,
                    speaker=args.speaker,
                    text=args.text,
                )
            )
            return 0
        if args.command == "export":
            prior = Path(args.journal).stat()
            journal = SegmentJournal.open(args.journal)
            _export(journal, args.transcript, args.text, prior=prior)
            return 0
        if args.command == "offline-export":
            print(export_offline(args.journal, args.out))
            return 0
        if args.command == "errata-add":
            print(
                add_erratum(
                    args.journal,
                    args.errata,
                    segment_id=args.id,
                    note=args.note,
                    actor=args.actor,
                )
            )
            return 0
        if args.command == "errata-view":
            print(render_errata_view(args.journal, args.errata, args.out))
            return 0
        if args.command == "errata-verify":
            verified = verify_errata_view(args.journal, args.errata, args.view)
            print(json.dumps({key: verified[key] for key in ("journalSha256", "errataSha256")}))
            return 0
        if args.command == "tracks":
            spec = json.loads(Path(args.spec).read_text(encoding="utf-8"))
            journal = SegmentJournal.open(args.journal)
            print(commit_hypothesis(journal, assign_track_speakers(spec["tracks"]), cancel=False))
            return 0
        if args.command == "mix":
            spec = json.loads(Path(args.spec).read_text(encoding="utf-8"))
            journal = SegmentJournal.open(args.journal)
            print(commit_hypothesis(journal, spec["segments"], cancel=False))
            return 0
        if args.command == "cover":
            journal = SegmentJournal.open(args.journal)
            print(json.dumps(fill_coverage(journal, args.duration_ms), ensure_ascii=False))
            return 0
    except (JournalError, OSError, ValueError, KeyError, TypeError) as exc:
        print(f"{type(exc).__name__}: {exc}", file=sys.stderr)
        return 1
    print(f"unknown command: {args.command}", file=sys.stderr)
    return 1


def _journal_arg(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--journal", required=True)


def _distinct_files(*paths: Path) -> None:
    # Symlinks and hard links can give the original journal multiple names.
    names = set()
    existing = set()
    for path in paths:
        resolved = path.resolve()
        if resolved in names:
            raise ValueError(f"input and output paths must be distinct: {path}")
        names.add(resolved)
        if path.exists():
            stat = path.stat()
            identity = (stat.st_dev, stat.st_ino)
            if identity in existing:
                raise ValueError(f"paths refer to the same file: {path}")
            existing.add(identity)


def _export(journal: SegmentJournal, transcript: str, text: str, *, prior: os.stat_result | None = None) -> None:
    check_export_paths(journal.path, Path(transcript), Path(text), prior=prior)
    _distinct_files(journal.path, Path(transcript), Path(text))
    write_transcript(transcript, transcript_rows(journal.path))
    Path(text).write_text(journal.export_text(), encoding="utf-8")


def _transcribe(args: argparse.Namespace) -> int:
    cancel = Path(args.cancel_file) if args.cancel_file else None
    if cancel is not None and cancel.is_file():
        print("cancelled", file=sys.stderr)
        return 3
    if args.threads < 1 or args.threads > 3:
        print("threads must be 1..3", file=sys.stderr)
        return 1
    journal_path = Path(args.journal)
    free = shutil.disk_usage(journal_path.parent if journal_path.parent.exists() else Path("/")).free
    if free < DISK_LIMIT_BYTES:
        print(f"disk free {free} bytes is below 80 GiB", file=sys.stderr)
        return 6
    audio = Path(args.audio)
    model_dir = Path(args.model_dir)
    if not audio.is_file():
        print(f"audio not found: {audio}", file=sys.stderr)
        return 2
    if not model_dir.is_dir():
        print(f"model dir not found: {model_dir}", file=sys.stderr)
        return 2
    infer = Path(__file__).resolve().parent / "infer_moss.py"
    stdout_path = Path(args.stdout_file) if args.stdout_file else journal_path.with_suffix(".infer.stdout")
    stderr_path = Path(args.stderr_file) if args.stderr_file else journal_path.with_suffix(".infer.stderr")
    engine_result = stdout_path.with_suffix(".engine.json")
    transcript = Path(args.transcript) if args.transcript else journal_path.with_name("transcript.jsonl")
    text = Path(args.text) if args.text else journal_path.with_name("export.txt")
    outputs = [journal_path, stdout_path, stderr_path, engine_result, transcript, text]
    if args.result:
        outputs.append(Path(args.result))
    check_export_paths(journal_path, *outputs[1:])
    map_path = Path(args.speaker_map) if args.speaker_map is not None else None
    if map_path is not None:
        check_export_paths(journal_path, map_path)
    inputs = [path for path in (cancel, map_path) if path is not None]
    _distinct_files(audio, *outputs, *inputs)
    speaker_map = SpeakerMap(map_path, args.source, audio) if map_path is not None else None
    # Each model run owns a fresh set of artifacts. Never append an ASR
    # result to a different meeting or read a previous child's output.
    for path in outputs:
        if path.exists() or path.is_symlink():
            raise FileExistsError(f"use a new output path for transcription: {path}")
    # Logs may be redirected independently of the new journal.
    journal_path.parent.mkdir(parents=True, exist_ok=True)
    stdout_path.parent.mkdir(parents=True, exist_ok=True)
    env = offline_child_env(os.environ, args.threads)
    peak = 0
    proc = None
    with stdout_path.open("x", encoding="utf-8") as stdout, stderr_path.open("x", encoding="utf-8") as stderr:
        proc = subprocess.Popen(
            [
                args.python,
                str(infer),
                "--audio",
                str(audio),
                "--model-dir",
                str(model_dir),
                "--threads",
                str(args.threads),
                "--result",
                str(engine_result),
            ],
            env=env,
            stdout=stdout,
            stderr=stderr,
        )
        try:
            while proc.poll() is None:
                if cancel is not None and cancel.is_file():
                    _stop(proc)
                    print("cancelled", file=sys.stderr)
                    return 3
                peak = max(peak, _rss_bytes(proc.pid))
                if peak >= MEMORY_LIMIT_BYTES:
                    _stop(proc)
                    print(f"memory limit rss={peak}", file=sys.stderr)
                    return 4
                time.sleep(0.2)
        finally:
            if proc is not None and proc.poll() is None:
                _stop(proc)
    # The child can complete between the last poll and cancellation.
    if cancel is not None and cancel.is_file():
        print("cancelled", file=sys.stderr)
        return 3
    if proc.returncode != 0:
        print(f"inference exit {proc.returncode}", file=sys.stderr)
        return 2
    try:
        engine_json = engine_result.read_text(encoding="utf-8")
        payload = json.loads(engine_json)
    except (OSError, json.JSONDecodeError) as exc:
        print(f"inference output: {exc}", file=sys.stderr)
        return 2
    # MOSS emits timed segments. Raw generation is retained as diagnostic
    # evidence, never silently promoted to a transcript spanning the WAV.
    if not isinstance(payload, dict) or payload.get("parse_error") or not payload.get("segments"):
        print("no reliable timed segments; inspect the engine output", file=sys.stderr)
        return 2
    limit = payload.get("max_new_tokens")
    if limit is not None and payload.get("generated_tokens", 0) >= limit:
        print("generation limit reached; transcript may be truncated", file=sys.stderr)
        return 2
    child_peak = int(payload.get("peak_rss_bytes") or 0)
    peak = max(peak, child_peak)
    if peak >= MEMORY_LIMIT_BYTES:
        print(f"memory limit rss={peak}", file=sys.stderr)
        return 4
    if payload.get("threads", args.threads) > 3:
        print("model reported more than 3 threads", file=sys.stderr)
        return 2
    if speaker_map is not None:
        speaker_map.verify_audio(audio)
    duration_ms = wav_duration_ms(audio)
    segments = segments_from_engine(payload, duration_ms)
    if speaker_map is not None:
        # Reuse the same bytes. Keep original decimal literals for attribution
        # while preserving the existing numeric validation and export formats.
        times = json.loads(engine_json, parse_float=str)["segments"]
        segments, attribution = speaker_map.attribute(segments, payload["segments"], times)
    if cancel is not None and cancel.is_file():
        print("cancelled", file=sys.stderr)
        return 3
    journal = SegmentJournal.create(journal_path, source=args.source)
    journal.grant(args.actor)
    commit_hypothesis(journal, segments, cancel=False)
    fill_coverage(journal, duration_ms)
    _export(journal, str(transcript), str(text))
    rows = transcript_rows(transcript)
    hypothesis = hypothesis_text(rows)
    scored = args.reference_text is not None
    score = cer(args.reference_text, hypothesis) if scored else None
    result = {
        "evaluation": "scored" if scored else "unscored",
        "cer": score["cer"] if scored else None,
        "distance": score["distance"] if scored else None,
        "ref_chars": score["ref_chars"] if scored else None,
        "hyp_chars": len(normalize(hypothesis)),
        "peak_rss_bytes": peak,
        "threads": payload.get("threads"),
        "engine": payload.get("engine"),
        "model_dir_name": model_dir.name,
        "duration_ms": duration_ms,
        "segment_count": sum(1 for row in rows if row["kind"] == "segment"),
        "gap_count": sum(1 for row in rows if row["kind"] == "gap"),
        "unaligned_ms": sum(row["endMs"] - row["startMs"] for row in rows if row["kind"] == "gap"),
        "parse_error": payload.get("parse_error"),
        "generated_tokens": payload.get("generated_tokens"),
    }
    if speaker_map is not None:
        result["speakerAttribution"] = attribution
    encoded = json.dumps(result, ensure_ascii=False)
    print(encoded)
    if args.result:
        Path(args.result).write_text(encoded + "\n", encoding="utf-8")
    if result["segment_count"] < 1 or (scored and (score["cer"] is None or score["cer"] > CER_LIMIT)):
        return 5
    return 0


def _rss_bytes(pid: int) -> int:
    completed = subprocess.run(
        ["ps", "-o", "rss=", "-p", str(pid)],
        check=False,
        capture_output=True,
        text=True,
    )
    text = completed.stdout.strip()
    if not text:
        return 0
    try:
        return int(text.split()[0]) * 1024
    except ValueError:
        return 0


def _stop(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    proc.terminate()
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=5)


if __name__ == "__main__":
    sys.exit(main())
