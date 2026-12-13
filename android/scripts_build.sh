#!/usr/bin/env bash
# Build the APK without Gradle: aapt2 -> javac -> d8 -> zipalign -> apksigner.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
TOOLS="$ROOT/../tools-dl"
export PATH="$TOOLS/jdk/bin:$PATH"
BT="$TOOLS/android-14"
PLATFORM="$TOOLS/android-34-ext12/android.jar"
OUT="$ROOT/build"
# The signing key lives outside this repository, and so does its password. The
# build reads both from the environment or from the default private locations;
# nothing about the key is ever written into the tree.
KEYSTORE="${RANDVOICE_KEYSTORE:-$HOME/randvoice-keys/randomvoice.jks}"
PASSFILE="${RANDVOICE_KEYSTORE_PASS_FILE:-$HOME/randvoice-keys/keystore.pass}"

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
  --version-code 11 --version-name 1.10 \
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

if [ ! -f "$KEYSTORE" ] || [ ! -f "$PASSFILE" ]; then
  echo "no signing key at $KEYSTORE (password file $PASSFILE)" >&2
  echo "create one outside the repository, for example:" >&2
  echo "  keytool -genkeypair -keystore ~/randvoice-keys/randomvoice.jks -alias randomvoice \\" >&2
  echo "    -keyalg RSA -keysize 3072 -validity 10000" >&2
  exit 1
fi

KS_PASS="$(cat "$PASSFILE")"
"$BT/apksigner" sign --ks "$KEYSTORE" --ks-pass "pass:$KS_PASS" --key-pass "pass:$KS_PASS" \
  --out "$OUT/RandomVoice.apk" "$OUT/aligned.apk"
"$BT/apksigner" verify --print-certs "$OUT/RandomVoice.apk" | head -4
ls -la "$OUT/RandomVoice.apk"
