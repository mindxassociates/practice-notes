#!/bin/bash
# Practice Notes — macOS build.
# Produces release/PracticeNotes-V<version>-macOS.zip, the exact asset the
# in-app updater looks for on macOS (assetNameFor in internal/bridge/update.go),
# so a Mac install on V3.44.0+ can update itself in place afterwards.
set -e
cd "$(dirname "$0")"
echo "=== Practice Notes - macOS build ==="
if ! command -v go >/dev/null 2>&1; then
  echo "[ERROR] Go is not installed yet. Install it once from https://go.dev/dl/ and run this script again."
  exit 1
fi
if ! command -v wails >/dev/null 2>&1; then
  echo "Installing the Wails build tool (first run only)..."
  go install github.com/wailsapp/wails/v2/cmd/wails@v2.17.2
  export PATH="$PATH:$HOME/go/bin"
fi
VERSION="$(sed -n 's/.*"productVersion"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' wails.json | head -1)"
if [ -z "$VERSION" ]; then
  echo "[ERROR] Could not read productVersion from wails.json"
  exit 1
fi
echo "Version: $VERSION"
# Universal binary (Apple Silicon + Intel) so one zip serves every Mac;
# fall back to a native build if the universal toolchain is unavailable.
wails build -platform darwin/universal || wails build
APP="build/bin/Therapist Workstation.app"
if [ ! -d "$APP" ]; then
  echo "[ERROR] Build output not found: $APP"
  exit 1
fi
# Register the practicenotes:// URL scheme in the app bundle so deep links
# (practicenotes://client/<id>) open this app on macOS too.
PLIST="$APP/Contents/Info.plist"
if [ -f "$PLIST" ] && ! /usr/libexec/PlistBuddy -c "Print :CFBundleURLTypes" "$PLIST" >/dev/null 2>&1; then
  /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes array" "$PLIST" || true
  /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0 dict" "$PLIST" || true
  /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLName string mindx.practicenotes" "$PLIST" || true
  /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes array" "$PLIST" || true
  /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string practicenotes" "$PLIST" || true
  echo "Registered practicenotes:// scheme in Info.plist"
fi
mkdir -p release
ZIP="release/PracticeNotes-V${VERSION}-macOS.zip"
rm -f "$ZIP"
# ditto is the macOS-native way to zip an .app bundle (keeps the bundle
# layout and unix permissions intact for the updater's extractor).
ditto -c -k --sequesterRsrc --keepParent "$APP" "$ZIP"
cp -R "$APP" release/ 2>/dev/null || true
echo "Done: $ZIP"
ls -lh "$ZIP"
shasum -a 256 "$ZIP" || true
echo "Send this zip file back — it gets attached to the GitHub release,"
echo "and its SHA-256 line goes into the release's SHA256SUMS.txt."
