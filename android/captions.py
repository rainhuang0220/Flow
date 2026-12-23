"""Create only native ORT weights and compact binary vocabularies for Android."""
import gzip
import hashlib
import json
import os
import runpy
import shutil
import struct
import sys
from pathlib import Path

frontend = Path(__file__).resolve().parent.parent / "frontend"
script = frontend / "scripts"
registry = runpy.run_path(str(script / "build-captions.py"))
source, digest, sources = (registry[n] for n in ("source", "digest", "SOURCES"))
web = frontend / "public/captions-v1"
cache = Path(os.environ.get("FLOW_MODEL_CACHE", Path.home() / ".cache/flow-models"))
cache.mkdir(exist_ok=True, parents=True)
dest = Path(sys.argv[1]) / "captions"
dest.mkdir(exist_ok=True, parents=True)
manifest = json.loads((web / "manifest.json").read_text()) if (web / "manifest.json").exists() else {}


def copy_weight(name, filename):
    key = sources[name]["sha256"]
    out = dest / (filename + "-" + key[:16] + ".onnx")
    if name in manifest and not (cache / key).is_file():
        # Support an existing offline build without downloading registry blobs.
        with out.open("wb") as f:
            for part, _ in manifest[name]["parts"]:
                if not (web / (part + ".bin")).is_file():
                    break
                data = gzip.decompress((web / (part + ".bin")).read_bytes())
                if hashlib.sha256(data).hexdigest() != part:
                    raise ValueError("Corrupt cached model " + name)
                f.write(data)
            else:
                if digest(out) != key:
                    raise ValueError("Unexpected model " + name)
                return out
    shutil.copyfile(source(name, cache), out)
    return out


def write_string(out, word):
    data = word.encode("utf8")
    out.write(struct.pack(">H", len(data)))
    out.write(data)


def metadata(out, path):
    write_string(out, path.name)
    out.write(struct.pack(">I", path.stat().st_size))


with (dest / "speech.bin").open("wb") as out:
    metadata(out, copy_weight("voice.onnx", "speech"))
    config = json.loads((script / "sensevoice-tokens.json").read_text())
    out.write(struct.pack(">1120f", *(config["mean"] + config["scale"])))
    assert len(config["tokens"]) == 25055
    for token in config["tokens"]:
        write_string(out, token)

for direction in ("en-zh", "zh-en"):
    base = "Xenova/opus-mt-" + direction + "/"
    with (dest / (direction + ".bin")).open("wb") as out:
        metadata(out, copy_weight(base + "onnx/encoder_model_quantized.onnx", direction + "-encoder"))
        metadata(out, copy_weight(base + "onnx/decoder_model_merged_quantized.onnx", direction + "-decoder"))
        tokenizer = copy_weight(base + "tokenizer.json", direction + "-tokenizer")
        model = json.loads(tokenizer.read_text())["model"]
        tokenizer.unlink()
        assert model["type"] == "Unigram" and len(model["vocab"]) == 65001
        for token, score in model["vocab"]:
            write_string(out, token)
            out.write(struct.pack(">f", score))

notice = (script / "caption-credits.txt").read_text().split("Transformers.js")[0]
notice = notice.replace("浏览器", "Android ").replace("分块压缩", "随应用打包")
notice += "ONNX Runtime Android 1.22.0, Microsoft (MIT).\n"
if (web / "credits.txt").exists() and digest(web / "credits.txt") == "c5b08820b20a7760279fa5e111abdbd8b305c3223d206c132b49e3d704c82c53":
    notice += (web / "credits.txt").read_text().split("static servers.")[-1]
else:
    for name in ("sense-license", "ort-license", "apache-license"):
        notice += "\n\n" + source(name, cache).read_text()
(dest / "credits.txt").write_text(notice)
