"""Compare a saved original transcript against time-ordered human references.

The reference is a JSON array of {start, text} and the candidate is the
meeting page's JSON export. Neither audio nor transcript text is printed.
"""

import argparse
import json
import math
import re
import unicodedata
from pathlib import Path


def units(text, mode):
    text = (
        unicodedata.normalize("NFKC", text).casefold().replace("'", "").replace("’", "")
    )
    if mode == "cer":
        return [c for c in text if c.isalnum()]
    return re.findall(r"[a-z]+|[0-9]+|[^\W_]", text)


def distance(reference, candidate):
    try:
        from rapidfuzz.distance import Levenshtein
    except ImportError:
        pass
    else:
        return Levenshtein.distance(reference, candidate)
    costs = list(range(len(candidate) + 1))
    for i, ref in enumerate(reference, 1):
        prev, costs = costs, [i]
        for j, token in enumerate(candidate, 1):
            costs.append(min(costs[-1] + 1, prev[j] + 1, prev[j - 1] + (ref != token)))
    return costs[-1]


def evaluate(reference, rows, mode):
    if not isinstance(reference, list) or not isinstance(rows, list):
        raise TypeError("expected a reference list and a transcript row list")
    if not all(math.isfinite(r["start"]) and r["start"] >= 0 for r in reference):
        raise ValueError("invalid reference time")
    ordered = sorted(reference, key=lambda r: r["start"])
    words = units(" ".join(r["text"] for r in ordered), mode)
    if not words or not rows:
        raise ValueError("empty reference or candidate")
    cursor = gaps = translated = 0
    speech = []
    for row in rows:
        if row["firstFrame"] != cursor or row["endFrame"] <= cursor:
            raise ValueError("non-contiguous output, missing or repeated frames")
        cursor = row["endFrame"]
        if row["kind"] == "gap":
            gaps += cursor - row["firstFrame"]
        elif row["kind"] == "segment":
            speech.append(row["text"])
            translated += bool(row.get("translation", {}).get("text"))
        else:
            raise ValueError("unexpected row kind")
    candidate = units(" ".join(speech), mode)
    errors = distance(words, candidate)
    return {
        "audioSeconds": cursor / 16000,
        "untranscribedSecondsIncludingSilence": gaps / 16000,
        "sourceSegments": len(speech),
        "translatedSegments": translated,
        "referenceUnits": len(words),
        "hypothesisUnits": len(candidate),
        "edits": errors,
        mode: errors / len(words),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("cer", "wer"))
    parser.add_argument("reference", type=Path)
    parser.add_argument("export", type=Path)
    args = parser.parse_args()
    result = evaluate(
        json.loads(args.reference.read_text(encoding="utf8")),
        json.loads(args.export.read_text(encoding="utf8"))["rows"],
        args.mode,
    )
    print(json.dumps(result, indent=2))
