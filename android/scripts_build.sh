#!/usr/bin/env bash
# Build the APK without Gradle: aapt2 -> javac -> d8 -> zipalign -> apksigner.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
TOOLS="$ROOT/../tools-dl"
export PATH="$TOOLS/jdk/bin:$PATH"
BT="$TOOLS/android-14"
PLATFORM="$TOOLS/android-34-ext12/android.jar"
OUT="$ROOT/build"
KEYSTORE="$ROOT/randomvoice.keystore"

rm -rf "$OUT"
mkdir -p "$OUT/gen" "$OUT/classes" "$OUT/dex" "$ROOT/assets/www"

for f in index.html style.css config.js app.js transports.js; do
  cp "../client/$f" "$ROOT/assets/www/$f"
done
mkdir -p "$ROOT/assets/www/vendor"
cp ../client/vendor/mqtt.min.js "$ROOT/assets/www/vendor/mqtt.min.js"

"$BT/aapt2" link \
  -o "$OUT/base.apk" \
  -I "$PLATFORM" \
  --manifest "$ROOT/AndroidManifest.xml" \
  -A "$ROOT/assets" \
  --min-sdk-version 24 --target-sdk-version 34 \
  --version-code 7 --version-name 1.6 \
  --java "$OUT/gen" \
  --auto-add-overlay

javac -source 11 -target 11 -nowarn \
  -classpath "$PLATFORM" \
  -d "$OUT/classes" \
  $(find "$ROOT/src" -name '*.java') \
  $(find "$OUT/gen" -name '*.java')

"$BT/d8" --lib "$PLATFORM" --min-api 24 --output "$OUT/dex" $(find "$OUT/classes" -name '*.class')

(cd "$OUT/dex" && zip -q "$OUT/base.apk" classes.dex)

"$BT/zipalign" -f 4 "$OUT/base.apk" "$OUT/aligned.apk"

if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -keystore "$KEYSTORE" -alias randomvoice -keyalg RSA -keysize 2048 \
    -validity 10000 -storepass randomvoice -keypass randomvoice \
    -dname "CN=Random Voice, O=Random Voice, C=EG" >/dev/null 2>&1
fi

"$BT/apksigner" sign --ks "$KEYSTORE" --ks-pass pass:randomvoice --key-pass pass:randomvoice \
  --out "$OUT/RandomVoice.apk" "$OUT/aligned.apk"
"$BT/apksigner" verify --print-certs "$OUT/RandomVoice.apk" | head -4
ls -la "$OUT/RandomVoice.apk"
