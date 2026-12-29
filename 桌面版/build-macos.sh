#!/bin/bash
set -e
cd "$(dirname "$0")"
echo "=== Therapist Workstation - macOS build ==="
if ! command -v go >/dev/null 2>&1; then
  echo "[ERROR] Go is not installed yet. Install it once from https://go.dev/dl/ and run this script again."
  exit 1
fi
if ! command -v wails >/dev/null 2>&1; then
  echo "Installing the Wails build tool (first run only)..."
  go install github.com/wailsapp/wails/v2/cmd/wails@v2.17.2
  export PATH="$PATH:$HOME/go/bin"
fi
wails build
# V3.43.0: register the practicenotes:// URL scheme in the app bundle so
# deep links (practicenotes://client/<id>) open this app on macOS too.
APP="build/bin/Therapist Workstation.app"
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
cp -R "build/bin/Therapist Workstation.app" release/
echo "Done: release/Therapist Workstation.app"
