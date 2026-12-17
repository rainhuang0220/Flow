"""Install pinned local models once and run the loopback-only Flow companion."""

import argparse
import fcntl
import json
import os
import shutil
import ssl
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager
from pathlib import Path

from mac_models import MacSource, MacText
from model_pack import digest, verify_files
from serve_notes import Companion
from text_minutes import from_request

HOME = Path.home() / "Library/Application Support/Flow/Live"
ORIGIN = "https://flow.plainlist.space"
CHUNK = 16 * 1024 * 1024


def read_part(url, offset, length, size):
    import certifi

    headers = {"User-Agent": "Flow-Local/1"}
    if size != length:
        headers["Range"] = f"bytes={offset}-{offset + length - 1}"
    req = urllib.request.Request(url, headers=headers)
    context = ssl.create_default_context(cafile=certifi.where())
    with urllib.request.urlopen(req, timeout=90, context=context) as response:
        if not response.geturl().startswith("https://"):
            raise ValueError("下载地址无效")
        if size != length and (
            response.status != 206
            or response.headers.get("Content-Range")
            != f"bytes {offset}-{offset + length - 1}/{size}"
        ):
            raise ValueError("下载服务器未返回指定文件范围")
        data = response.read(length + 1)
        if len(data) != length:
            raise ValueError("下载长度不一致")
        return data


def download(url, dest, size, sha, staging):
    """Only publish a complete verified file. Resume disconnected downloads."""
    if dest.is_symlink() or (dest.exists() and not dest.is_file()):
        raise ValueError(f"无效模型路径 {dest.name}")
    if dest.exists() and dest.stat().st_size == size and digest(dest) == sha:
        return
    tmp = staging / (sha + ".part")
    done = staging / (sha + ".progress")
    if tmp.is_symlink() or done.is_symlink():
        raise ValueError("下载目录包含符号链接")
    offsets = range(0, size, CHUNK)
    complete = set()
    if tmp.is_file() and done.is_file():
        complete = {int(s) for s in done.read_text().splitlines() if s.isdecimal()}
    pending = [i for i in offsets if i not in complete]
    free = shutil.disk_usage(staging).free
    if free < sum(min(CHUNK, size - i) for i in pending):
        raise OSError("请先为本机模型腾出空间")

    def fetch(i):
        for attempt in range(5):
            try:
                return read_part(url, i, min(CHUNK, size - i), size)
            except (OSError, ValueError, EOFError):
                if attempt == 4:
                    raise
                time.sleep(2**attempt)

    with tmp.open("r+b" if tmp.exists() else "w+b") as file, done.open("a") as log:
        with ThreadPoolExecutor(max_workers=4) as pool:
            for start in range(0, len(pending), 4):
                batch = pending[start : start + 4]
                for i, data in zip(batch, pool.map(fetch, batch)):
                    file.seek(i)
                    file.write(data)
                    file.flush()
                    print(i, file=log, flush=True)
                    complete.add(i)
                if len(offsets) > 1:
                    print(
                        f"  {dest.parent.name}  {len(complete) * 100 // len(offsets)}%",
                        flush=True,
                    )
        file.truncate(size)
    done.unlink(missing_ok=True)
    if digest(tmp) != sha:
        tmp.unlink()
        raise ValueError(f"文件摘要不符，请重新启动以重试 {dest.name}")
    tmp.replace(dest)


def prepare(root):
    card = json.loads(Path(__file__).with_name("mac_files.json").read_text())
    manifest = {}
    staging = root / ".partial"
    for folder in (root, staging):
        if folder.is_symlink():
            raise ValueError("请使用本机独立模型目录")
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (root / ".install").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        for name, info in card.items():
            folder = root / name
            if folder.is_symlink():
                raise ValueError("请使用本机独立模型目录")
            folder.mkdir(mode=0o700, exist_ok=True)
            print(f"正在检查 {name}…", flush=True)
            manifest[name] = {}
            for filename, (size, sha) in info["files"].items():
                manifest[name][filename] = sha
                download(info["url"] + filename, folder / filename, size, sha, staging)
        verify_files(root, manifest)


@contextmanager
def running_assistant(home):
    # Multiple copies of a downloaded launcher share the same GPU and memory.
    # The descriptor, not the presence of a file, owns the lifetime lock.
    home.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (home / ".assistant").open("a") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit(
                "Flow 双语助手已在运行。请使用原窗口的配对码，或先在该窗口按 Control + C 退出。"
            ) from None
        yield


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("--pack", type=Path, default=HOME / "models-v1")
    parser.add_argument("--origin", default=ORIGIN)
    parser.add_argument("--prepare-only", action="store_true")
    args = parser.parse_args()
    print("Flow 双语会议 · 首次运行会下载约 4.8 GB 的模型，连接中断可重新启动续传。")
    if args.prepare_only:
        prepare(args.pack)
        return
    with running_assistant(HOME), ExitStack() as stack:
        prepare(args.pack)
        print("正在本机加载模型…", flush=True)
        source = MacSource(args.pack / "asr")
        stack.callback(source.close)
        translator = MacText(args.pack / "translation")
        stack.callback(translator.close)
        archive = HOME / "文字纪要"

        def summarize(body):
            archive.mkdir(parents=True, exist_ok=True, mode=0o700)
            return from_request(body, translator.minutes, archive)

        server = stack.enter_context(
            Companion(
                args.origin,
                summarize,
                archive=True,
                transcribe=source,
                translate=translator,
            )
        )
        print(f"仅允许 {args.origin} · 在主持会议中打开 CC 并粘贴本机配对码")
        print(f"\n  {server.server_port}.{server.key}\n", flush=True)
        print("请勿分享配对码。只在选择保存副本时写入文字纪要。")
        print(f"副本目录  {archive}")
        print("请保持窗口打开。会后保存文字，再按 Control + C 退出。", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("已停止，配对码已失效。")
    except (ValueError, OSError, ImportError, RuntimeError) as exc:
        raise SystemExit(
            f"启动失败，请检查磁盘空间、网络或安装包后重试。\n{exc}"
        ) from None
