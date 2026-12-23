#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
: "${ANDROID_HOME:?Set ANDROID_HOME}" "${FLOW_KEYSTORE:?Set FLOW_KEYSTORE}" "${FLOW_KS_PASS_FILE:?Set FLOW_KS_PASS_FILE}"
export PATH="${JAVA_HOME:+$JAVA_HOME/bin:}$ANDROID_HOME/build-tools/35.0.0:$PATH"
jar="$ANDROID_HOME/platforms/android-35/android.jar"
out=${1:?Specify output APK path}
cache="${FLOW_ANDROID_CACHE:-$HOME/.cache/flow-android}"
mkdir -p "$(dirname "$out")" "$cache"
dir=$(mktemp -d "${TMPDIR:-/tmp}/flow-apk.XXXXXXXX")
trap 'rm -r -- "$dir"' EXIT
mkdir -p "$dir"/{classes,dex,assets}
fetch() {
  local dest="$cache/${1##*/}"
  if [[ ! -f "$dest" ]]; then
    curl -fLsS --retry 3 "https://repo.maven.apache.org/maven2/$1" -o "$dir/download"
    echo "$2  $dir/download" | shasum -a 256 -c -
    mv "$dir/download" "$dest"
  fi
  echo "$2  $dest" | shasum -a 256 -c -
}
fetch io/github/webrtc-sdk/android/144.7559.15/android-144.7559.15.aar fc7c8d027eb33860ccbb7847988f7f942d44a92d1f575348bba6c0250cde4071
fetch com/squareup/okhttp3/okhttp/3.14.9/okhttp-3.14.9.jar 2570fab55515cbf881d7a4ceef49fc515490bc027057e666776a2832465aeca0
fetch com/squareup/okio/okio/1.17.2/okio-1.17.2.jar f80ce42d2ffac47ad4c47e1d6f980d604d247ceb1a886705cf4581ab0c9fe2b8
fetch com/microsoft/onnxruntime/onnxruntime-android/1.22.0/onnxruntime-android-1.22.0.aar 04a4617a9c797cf49225595e45b5546081cb34c86ac817581141577d3b7dbfe2
for dep in android-144.7559.15 onnxruntime-android-1.22.0; do
  unzip -q "$cache/$dep.aar" classes.jar 'jni/*' -d "$dir/$dep"
done
cp android/AndroidManifest.xml "$dir/"
sources=(android/*.java)
if [[ ${FLOW_DEBUG:-0} == 1 ]]; then
  sed 's/<application /<application android:debuggable="true" /' android/AndroidManifest.xml > "$dir/AndroidManifest.xml"
  for f in android/tests/*.java; do if [[ -f "$f" ]]; then sources+=("$f"); fi; done
fi
aapt2 compile --dir android/res -o "$dir/res.zip"
aapt2 link -I "$jar" --java "$dir" --manifest "$dir/AndroidManifest.xml" -o "$dir/base.apk" "$dir/res.zip"
libs=("$dir"/*/classes.jar "$cache/okhttp-3.14.9.jar" "$cache/okio-1.17.2.jar")
cp=$(IFS=:; echo "${libs[*]}")
javac -source 8 -target 8 -encoding UTF-8 -classpath "$jar:$cp" -d "$dir/classes" "$dir/space/plainlist/flow/R.java" "${sources[@]}"
d8 --lib "$jar" --min-api 29 --output "$dir/dex" "$dir"/classes/space/plainlist/flow/*.class "${libs[@]}"
if [[ ${FLOW_DEBUG:-0} != 1 || ${FLOW_SKIP_MODELS:-0} != 1 ]]; then
  python3 android/captions.py "$dir/assets"
fi
python3 - "$dir" <<'PY'
from pathlib import Path
import sys, zipfile
root = Path(sys.argv[1])
with zipfile.ZipFile(root/'base.apk', 'a', zipfile.ZIP_DEFLATED, compresslevel=3) as apk:
    for dex in (root/'dex').glob('*.dex'):
        apk.write(dex, dex.name)
    for lib in root.glob('*/jni/*/*.so'):
        apk.write(lib, 'lib/'+lib.parent.name+'/'+lib.name)
    for file in (root/'assets').rglob('*'):
        if file.is_file():
            apk.write(file, file.relative_to(root).as_posix())
PY
zipalign -P 16 4 "$dir/base.apk" "$dir/aligned.apk"
apksigner sign --ks "$FLOW_KEYSTORE" --ks-pass "file:$FLOW_KS_PASS_FILE" --out "$out" "$dir/aligned.apk"
apksigner verify --verbose --print-certs "$out"
