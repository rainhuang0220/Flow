#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
: "${ANDROID_HOME:?Set ANDROID_HOME}" "${FLOW_KEYSTORE:?Set FLOW_KEYSTORE}" "${FLOW_KS_PASS_FILE:?Set FLOW_KS_PASS_FILE}"
export PATH="${JAVA_HOME:+$JAVA_HOME/bin:}$ANDROID_HOME/build-tools/35.0.0:$PATH"
jar="$ANDROID_HOME/platforms/android-35/android.jar"
out=${1:?Specify output APK path}
mkdir -p "$(dirname "$out")"
dir=$(mktemp -d "${TMPDIR:-/tmp}/flow-apk.XXXXXXXX")
trap 'rm -r -- "$dir"' EXIT
mkdir -p "$dir"/{classes,res/drawable-nodpi,dex,web}
(cd frontend; VITE_PACKAGED=1 npm run build -- --outDir "$dir/web")
python3 frontend/scripts/build-captions.py --dist "$dir/web"
cp frontend/public/icons/icon-192.png "$dir/res/drawable-nodpi/flow.png"
cp android/AndroidManifest.xml "$dir/"
if [[ ${FLOW_DEBUG:-0} == 1 ]]; then
  sed 's/<application /<application android:debuggable="true" /' android/AndroidManifest.xml > "$dir/AndroidManifest.xml"
fi
aapt2 compile --dir "$dir/res" -o "$dir/res.zip"
aapt2 link -I "$jar" --manifest "$dir/AndroidManifest.xml" -o "$dir/base.apk" "$dir/res.zip"
javac -source 8 -target 8 -encoding UTF-8 -classpath "$jar" -d "$dir/classes" android/MainActivity.java
d8 --lib "$jar" --min-api 29 --output "$dir/dex" "$dir"/classes/space/plainlist/flow/*.class
python3 - "$dir" <<'PY'
from pathlib import Path
import sys, zipfile
root=Path(sys.argv[1])
web=root/'web'
with zipfile.ZipFile(root/'base.apk','a') as apk:
    apk.write(root/'dex/classes.dex','classes.dex')
    for file in sorted(web.rglob('*')):
        if file.is_file() and file.suffix != '.zip':
            apk.write(file,'assets/'+file.relative_to(web).as_posix())
PY
zipalign -p 4 "$dir/base.apk" "$dir/aligned.apk"
apksigner sign --ks "$FLOW_KEYSTORE" --ks-pass "file:$FLOW_KS_PASS_FILE" --out "$out" "$dir/aligned.apk"
apksigner verify --verbose "$out"
