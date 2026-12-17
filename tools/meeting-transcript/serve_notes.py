"""Opt-in local companion. No public listener or network model lookup."""

import argparse
import hashlib
import json
import secrets
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from local_notes import MAX_BODY
from memory_asr import MemoryASR
from model_pack import DEFAULT, verify, verify_seaco, verify_text
from text_minutes import MAX_TEXT, from_request, proofread


class Companion(ThreadingHTTPServer):
    # Finish active inference and remove temporary files on a normal shutdown.
    daemon_threads = False

    def __init__(self, origin, run, archive=False, transcribe=None, translate=None):
        self.transcribe = transcribe
        self.translate = translate
        self.translating = threading.Lock()
        self.archive = archive
        url = urlsplit(origin)
        if (
            not url.hostname
            or url.username is not None
            or url.password is not None
            or origin != f"{url.scheme}://{url.netloc}"
            or not (
                url.scheme == "https"
                or url.scheme == "http"
                and url.hostname in ("127.0.0.1", "localhost")
            )
        ):
            raise ValueError("Specify an exact HTTPS origin or a localhost development origin")
        self.origin = origin
        self.run = run
        self.key = secrets.token_urlsafe(24)
        self.busy = threading.Lock()
        super().__init__(("127.0.0.1", 0), Handler)


class Handler(BaseHTTPRequestHandler):
    timeout = 15

    def log_message(self, *args):
        pass

    def allowed(self):
        return (
            self.headers.get("Host") == f"127.0.0.1:{self.server.server_port}"
            and self.headers.get("Origin") == self.server.origin
            and (
                self.path in ("/ready", "/minutes")
                or (self.path == "/translate" and self.server.translate is not None)
                or (self.path in ("/transcribe", "/proofread") and self.server.transcribe is not None)
            )
        )

    def reply(self, code, data=None):
        payload = json.dumps(data).encode() if data is not None else b""
        self.send_response(code)
        if self.allowed():
            self.send_header("Access-Control-Allow-Origin", self.server.origin)
            self.send_header("Access-Control-Allow-Methods", "POST")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Flow-Key")
            self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_OPTIONS(self):
        self.reply(204 if self.allowed() else 403)

    def do_POST(self):
        if not self.allowed() or not secrets.compare_digest(
            self.headers.get("X-Flow-Key", "").encode(), self.server.key.encode()
        ):
            return self.reply(403)
        if self.path == "/ready":
            version = "flow-text-2" if self.server.transcribe else "flow-hosted-1"
            if self.server.translate is not None:
                # Older pages buffer up to 27 seconds and cannot feed this engine.
                version = "flow-live-1"
            return self.reply(
                200,
                {
                    "format": version,
                    "live": self.server.translate is not None,
                    "archive": self.server.archive,
                    "engine": getattr(self.server.transcribe, "engine", None),
                },
            )
        size = self.headers.get("Content-Length", "")
        if (
            self.headers.get("Content-Type") != "application/octet-stream"
            or not size.isascii()
            or not size.isdigit()
            or len(size) > 9
            or not 4 < int(size) <= MAX_BODY
        ):
            return self.reply(400)
        if self.server.transcribe and int(size) > (1200000 if self.path == "/transcribe" else MAX_TEXT):
            return self.reply(413)
        if self.path == "/translate" and int(size) > 16384:
            return self.reply(413)
        lock = self.server.translating if self.path == "/translate" else self.server.busy
        if not lock.acquire(blocking=False):
            return self.reply(409)
        try:
            body = self.rfile.read(int(size))
            if len(body) != int(size):
                return self.reply(400)
            run = self.server.transcribe if self.path == "/transcribe" else self.server.run
            if self.path == "/translate":
                run = self.server.translate
            if self.path in ("/proofread", "/minutes") and isinstance(
                self.server.transcribe, MemoryASR
            ):
                self.server.transcribe.release()
            if self.path == "/proofread":
                result = proofread(json.loads(body))
                result["textSha256"] = hashlib.sha256(body).hexdigest()
            else:
                result = run(body)
        except (ValueError, UnicodeError, RecursionError):
            return self.reply(422)
        except Exception:  # noqa: BLE001 - never expose local model or input details to the page
            return self.reply(500)
        finally:
            lock.release()
        self.reply(200, result)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--origin", required=True)
    parser.add_argument("--pack", type=Path)
    parser.add_argument("--moss", type=Path)
    parser.add_argument("--live", action="store_true", help="Verified SenseVoice and HY-MT pack (Apple Silicon)")
    parser.add_argument(
        "--seaco", type=Path, help="Experimental local SeACo, FSMN and punctuation model directory"
    )
    parser.add_argument("--qwen", type=Path)
    parser.add_argument(
        "--output-dir", type=Path, help="Existing private directory for opt-in text reports"
    )
    args = parser.parse_args()
    if args.output_dir is not None and not args.output_dir.is_dir():
        parser.error("Provide an existing private directory")
    translator = None
    if args.live:
        if args.moss or args.qwen or args.seaco:
            parser.error("Use --live with --pack")
        from live_notes import LiveSource, LocalTranslation, verify_live

        root = args.pack or DEFAULT
        verify_live(root)
        args.qwen = verify_text(root)
        engine = LiveSource(root / "sense")
        translator = LocalTranslation(root / "hy")
    elif args.seaco:
        if args.moss or args.qwen:
            parser.error("Use --seaco with --pack containing verified qwen weights")
        from seaco_asr import SeacoASR

        args.qwen = verify_text(args.pack or DEFAULT)
        engine = SeacoASR(verify_seaco(args.seaco))
    else:
        if args.moss is None and args.qwen is None:
            args.moss, args.qwen = verify(args.pack or DEFAULT)
        elif args.pack or not (args.moss and args.qwen):
            parser.error("Use --pack or specify both trusted --moss and --qwen directories")
        if not all((p / "config.json").is_file() for p in (args.moss, args.qwen)):
            parser.error("Both local model directories are required")
        engine = MemoryASR(args.moss)
    with Companion(
        args.origin,
        lambda b: from_request(b, args.qwen, args.output_dir),
        transcribe=engine,
        translate=translator,
        archive=args.output_dir is not None,
    ) as server:
        print(f"Flow 本地纪要 · 仅允许 {args.origin} · 关闭程序后配对失效", flush=True)
        print(f"{server.server_port}.{server.key}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            if translator is not None:
                translator.close()
