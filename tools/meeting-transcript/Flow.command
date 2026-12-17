#!/bin/zsh -f
set -eu
umask 077
cd "${0:A:h}"
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
if [[ "$(uname -m)" != arm64 ]] || (( $(sw_vers -productVersion | cut -d. -f1) < 14 )); then
  echo '本机模型需要 Apple 芯片和 macOS 14 或更高版本。'
  exit 1
fi
home="$HOME/Library/Application Support/Flow/Live"
mkdir -p "$home"
lock=$(shasum -a 256 requirements-mac.lock | cut -d' ' -f1)
envdir="$home/env-$lock"
if [[ ! -x "$envdir/bin/python" || ! -f "$envdir/.installed" ]]; then
  echo '正在为 Flow 安装独立运行环境，请保持联网…'
  uv="$home/uv-0.10.0"
  verify() { [[ -f "$1" && "$(shasum -a 256 "$1" | cut -d' ' -f1)" == "$2" ]]; }
  binhash=03d95102c0a52872ba6404c51613b732a366279e7c4d6472a59f66b1005b8295
  if ! verify "$uv" "$binhash"; then
    tmp=$(mktemp -d "$home/.install.XXXXXXXX")
    trap 'rm -f "$tmp/uv" "$tmp/uv.tgz"; rmdir "$tmp"' EXIT
    curl -q --proto '=https' --proto-redir '=https' -fL --retry 4 --connect-timeout 20 \
      https://github.com/astral-sh/uv/releases/download/0.10.0/uv-aarch64-apple-darwin.tar.gz -o "$tmp/uv.tgz"
    verify "$tmp/uv.tgz" 82d4b99dc6ea686695b5ee142ceba03dd3e3eda2b414e94215ab7bce94972fbb || { echo '安装包校验失败'; exit 1; }
    tar -xzf "$tmp/uv.tgz" -C "$tmp" --strip-components 1 uv-aarch64-apple-darwin/uv
    verify "$tmp/uv" "$binhash" || { echo '运行工具校验失败'; exit 1; }
    mv "$tmp/uv" "$uv"
    rm -f "$tmp/uv.tgz"
    rmdir "$tmp"
    trap - EXIT
  fi
  export UV_PYTHON_INSTALL_DIR="$home/python" UV_CACHE_DIR="$home/cache" UV_HTTP_TIMEOUT=300
  "$uv" --no-config venv --managed-python --python 3.12 --allow-existing "$envdir"
  "$uv" --no-config pip sync --python "$envdir/bin/python" --require-hashes --only-binary :all: requirements-mac.lock
  touch "$envdir/.installed"
fi
exec "$envdir/bin/python" -Esu mac_app.py "$@"
