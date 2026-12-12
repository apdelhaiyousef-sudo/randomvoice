#!/usr/bin/env bash
# Build the Windows folder for Random Voice.
#   scripts/build-windows.sh          -> electron/dist/Random Voice-win32-x64 + zip
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/electron"

rm -rf app dist "Random Voice-win32-x64"
mkdir -p app
for f in index.html style.css config.js app.js transports.js; do
  cp "../client/$f" "app/$f"
done
mkdir -p app/vendor
cp ../client/vendor/mqtt.min.js app/vendor/mqtt.min.js

npx @electron/packager . "Random Voice" \
  --platform=win32 --arch=x64 --out dist --overwrite \
  --app-version 1.0.0 \
  --win32metadata.CompanyName="Random Voice" \
  --win32metadata.FileDescription="Random Voice" \
  --ignore="^/dist" --ignore="^/app/vendor/.*\.map$" >/dev/null

mv "dist/Random Voice-win32-x64" "Random Voice-win32-x64"
(cd . && rm -f "Random Voice-win32-x64.zip" && zip -qr "Random Voice-win32-x64.zip" "Random Voice-win32-x64")
ls -la "Random Voice-win32-x64.zip" "Random Voice-win32-x64/Random Voice.exe"
