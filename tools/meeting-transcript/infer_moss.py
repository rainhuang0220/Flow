"""One offline MOSS-Transcribe-Diarize pass. Run only from the transcript CLI.

This process loads a local weight directory. It does not open a port, a
microphone, or a speaker. Thread counts are capped before torch is imported.
"""

from __future__ import annotations

import argparse
import json
import os
import resource
import sys
from pathlib import Path

PROMPT = (
    "请将音频转写为文本，每一段需以起始时间戳和说话人编号"
    "（[S01]、[S02]、[S03]…）开头，正文为对应的语音内容，"
    "并在段末标注结束时间戳，以清晰标明该段语音范围。"
)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--audio", required=True)
    parser.add_argument("--model-dir", required=True)
    parser.add_argument("--threads", required=True, type=int)
    parser.add_argument("--result", required=True)
    args = parser.parse_args()
    os.environ["MOSS_RESULT_PATH"] = args.result
    if not 1 <= args.threads <= 3:
        _emit({"engine": "moss-transcribe-diarize", "error": "threads", "segments": []})
        return 2
    for key in (
        "OMP_NUM_THREADS",
        "MKL_NUM_THREADS",
        "OPENBLAS_NUM_THREADS",
        "VECLIB_MAXIMUM_THREADS",
        "NUMEXPR_NUM_THREADS",
    ):
        os.environ[key] = str(args.threads)
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    os.environ["CUDA_VISIBLE_DEVICES"] = ""
    os.environ["TOKENIZERS_PARALLELISM"] = "false"
    model_dir = Path(args.model_dir)
    if not model_dir.is_dir():
        _emit({"engine": "moss-transcribe-diarize", "error": "model dir", "segments": []})
        return 2
    try:
        import torch
        from transformers import AutoModelForCausalLM, AutoProcessor
        from moss_transcribe_diarize import parse_transcript
        from moss_transcribe_diarize.inference_utils import (
            build_transcription_messages,
            generate_transcription,
        )
        import moss_transcribe_diarize
    except Exception as exc:
        _emit(
            {
                "engine": "moss-transcribe-diarize",
                "error": f"{type(exc).__name__}: {exc}",
                "segments": [],
            }
        )
        return 1
    torch.set_num_threads(args.threads)
    threads = int(torch.get_num_threads())
    if threads > 3:
        _emit({"engine": "moss-transcribe-diarize", "error": f"threads={threads}", "segments": []})
        return 2
    device = torch.device("cpu")
    dtype = torch.float32
    try:
        model = AutoModelForCausalLM.from_pretrained(
            model_dir,
            dtype=dtype,
            attn_implementation="sdpa",
            trust_remote_code=True,
            local_files_only=True,
        ).to(device).eval()
        processor = AutoProcessor.from_pretrained(
            model_dir,
            trust_remote_code=True,
            local_files_only=True,
        )
        messages = build_transcription_messages(args.audio, prompt=PROMPT)
        generated = generate_transcription(
            model,
            processor,
            messages,
            max_new_tokens=512,
            do_sample=False,
            device=device,
            dtype=dtype,
        )
    except Exception as exc:
        _emit(
            {
                "engine": "moss-transcribe-diarize",
                "error": f"{type(exc).__name__}: {exc}",
                "segments": [],
                "threads": threads,
                "peak_rss_bytes": _peak_rss_bytes(),
            }
        )
        return 1
    text = (generated.get("text") or "").strip()
    segments = []
    try:
        parsed = parse_transcript(text)
    except Exception as exc:
        parsed = []
        parse_error = f"{type(exc).__name__}: {exc}"
    else:
        parse_error = None
    for segment in parsed:
        segments.append(
            {
                "start": float(segment.start),
                "end": float(segment.end),
                "text": segment.text,
                "speaker": str(segment.speaker),
            }
        )
    _emit(
        {
            "engine": "moss-transcribe-diarize",
            "model_dir_name": model_dir.name,
            "package": getattr(moss_transcribe_diarize, "__version__", "moss-transcribe-diarize"),
            "device": "cpu",
            "dtype": "float32",
            "attn_implementation": "sdpa",
            "do_sample": False,
            "max_new_tokens": 512,
            "threads": threads,
            "text": text,
            "segments": segments,
            "parse_error": parse_error,
            "generated_tokens": generated.get("generated_tokens"),
            "peak_rss_bytes": _peak_rss_bytes(),
        }
    )
    return 0


def _peak_rss_bytes() -> int:
    value = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    if sys.platform == "darwin":
        return int(value)
    return int(value) * 1024


def _emit(payload: dict) -> None:
    encoded = json.dumps(payload, ensure_ascii=False)
    result = os.environ.get("MOSS_RESULT_PATH")
    if result:
        Path(result).write_text(encoded + "\n", encoding="utf-8")
    sys.stdout.write(encoded + "\n")
    sys.stdout.flush()


if __name__ == "__main__":
    sys.exit(main())
