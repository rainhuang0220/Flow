"""Prepare same-origin browser models independently from the meeting build.

Run after vite build. Only the builder needs network access to the model
registries. Set FLOW_MODEL_CACHE to a directory of verified SHA-256 blobs
for repeat builds. Never extract paths supplied by tar archives.
"""
import argparse
import gzip
import hashlib
import json
import os
import subprocess
import tarfile
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SOURCES = json.loads((HERE / "caption-sources.json").read_text())
CHUNK = 4 * 1024 * 1024


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for part in iter(lambda: f.read(1024 * 1024), b""):
            h.update(part)
    return h.hexdigest()


def source(name, cache):
    info = SOURCES[name]
    path = cache / info["sha256"]
    if path.is_file() and digest(path) == path.name:
        return path
    with tempfile.NamedTemporaryFile(dir=cache) as tmp:
        subprocess.run(["curl", "-q", "--proto", "=https", "--proto-redir", "=https",
                        "--connect-timeout", "20", "--retry", "4", "-fsSL",
                        info["url"], "-o", tmp.name], check=True)
        if digest(Path(tmp.name)) != path.name:
            raise ValueError("Model checksum failed: " + name)
        os.link(tmp.name, path)
    return path


def build(dest, cache):
    dest.mkdir(parents=True, exist_ok=True)
    cache.mkdir(parents=True, exist_ok=True)
    inputs = {name: source(name, cache) for name in SOURCES}
    with tarfile.open(inputs["ort.tgz"]) as archive:
        for name in ["ort.wasm.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]:
            data = archive.extractfile("package/dist/" + name).read()
            if name.endswith(".mjs"):
                data = data.replace(b"ort-wasm-simd-threaded.mjs", b"ort-wasm-simd-threaded.js")
            (dest / name.replace(".mjs", ".js")).write_bytes(data)
    with tarfile.open(inputs["transformers.tgz"]) as archive:
        code = archive.extractfile("package/dist/transformers.web.min.js").read()
        for specifier in [b'"onnxruntime-common"', b'"onnxruntime-web"']:
            assert specifier in code
            code = code.replace(specifier, b'"./ort.wasm.min.js"')
        (dest / "transformers.js").write_bytes(code)
    notice = (HERE / "caption-credits.txt").read_text()
    for name in ["sense-license", "ort-license", "apache-license"]:
        notice += "\n\n" + inputs[name].read_text()
    (dest / "credits.txt").write_text(notice)
    inputs["voice.json"] = HERE / "sensevoice-tokens.json"
    manifest = {}
    for name, path in inputs.items():
        if not name.endswith((".json", ".onnx")):
            continue
        parts = []
        with path.open("rb") as src:
            while chunk := src.read(CHUNK):
                key = hashlib.sha256(chunk).hexdigest()
                packed = dest / (key + ".bin")
                packed.write_bytes(gzip.compress(chunk, compresslevel=4, mtime=0))
                parts.append([key, packed.stat().st_size])
        manifest[name] = {"size": path.stat().st_size, "parts": parts}
    (dest / "manifest.json").write_text(json.dumps(manifest, separators=(",", ":")))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dist", type=Path, default=HERE.parent / "dist")
    opts = parser.parse_args()
    build(opts.dist / "captions-v1", Path(os.environ.get("FLOW_MODEL_CACHE", Path.home()/".cache/flow-models")))
