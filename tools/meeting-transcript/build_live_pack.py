"""Stage previously provisioned models without fetching or executing them."""

import argparse
import json
import shutil
import tempfile
from pathlib import Path

from model_pack import LOCK, verify_files


def build(source, out):
    if out.exists() or out.is_symlink():
        raise FileExistsError(out)
    files = json.loads(LOCK.with_name("live_files.json").read_text(encoding="utf8"))
    files["qwen"] = json.loads(LOCK.read_text(encoding="utf8"))["qwen"]
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as staging:
        root = Path(staging) / "models"
        for folder, names in files.items():
            (root / folder).mkdir(parents=True, mode=0o700)
            for name in names:
                shutil.copyfile(source / folder / name, root / folder / name)
        verify_files(root, files)
        root.rename(out)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    build(args.source, args.out)
    print("实时转录与翻译模型校验通过", args.out)
