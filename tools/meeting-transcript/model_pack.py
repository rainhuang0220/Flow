"""Build a portable local directory from trusted, already provisioned weights."""

import argparse
import hashlib
import json
import os
import shutil
import tempfile
from pathlib import Path

DEFAULT = Path.home() / ".flow" / "models"
LOCK = Path(__file__).with_name("model_files.json")


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def verify_files(pack, manifest):
    if not pack.is_dir():
        raise ValueError("找不到离线模型目录")
    for model, files in manifest.items():
        root = pack / model
        if (
            root.is_symlink()
            or not root.is_dir()
            or {p.name for p in root.iterdir() if p.name != ".DS_Store"} != set(files)
        ):
            raise ValueError(f"{model} 文件清单不一致")
        for name, expected in files.items():
            p = root / name
            if p.is_symlink() or not p.is_file() or digest(p) != expected:
                raise ValueError(f"模型校验失败 {name}")


def verify(pack):
    verify_files(pack, json.loads(LOCK.read_text(encoding="utf8")))
    return pack / "moss", pack / "qwen"


def verify_text(pack):
    manifest = json.loads(LOCK.read_text(encoding="utf8"))
    verify_files(pack, {"qwen": manifest["qwen"]})
    return pack / "qwen"


def verify_seaco(root):
    verify_files(root, json.loads(LOCK.with_name("seaco_files.json").read_text(encoding="utf8")))
    return root


def build(moss, qwen, dest):
    if dest.exists() or dest.is_symlink():
        raise FileExistsError(dest)
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        pack = Path(tmp) / "verified"
        manifest = json.loads(LOCK.read_text(encoding="utf8"))
        sources = [("qwen", qwen)] if moss is None else [("moss", moss), ("qwen", qwen)]
        for model, root in sources:
            (pack / model).mkdir(parents=True)
            for name in manifest[model]:
                shutil.copyfile(root / name, pack / model / name)
        (verify_text if moss is None else verify)(pack)
        pack.rename(dest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--pack", type=Path, default=DEFAULT)
    parser.add_argument("--moss", type=Path)
    parser.add_argument("--qwen", type=Path)
    parser.add_argument("--text-only", action="store_true", help="Build or check just Qwen")
    args = parser.parse_args()
    if args.text_only:
        if args.moss:
            parser.error("--text-only cannot include --moss")
        if args.qwen:
            build(None, args.qwen, args.pack)
        else:
            verify_text(args.pack)
        print("离线文字模型已通过文件校验", args.pack)
        raise SystemExit(0)
    if args.moss and args.qwen:
        build(args.moss, args.qwen, args.pack)
    elif args.moss or args.qwen:
        parser.error("Provide both local directories to build a new pack")
    else:
        verify(args.pack)
    print("两项离线模型均已通过文件校验", args.pack)
