#!/bin/sh
# Component: finish an Exact 3 Mac build: app icon and a stable signature
# Documentation: documentation/frontend/exact3-data.md
#
# usage: scripts/package-mac.sh <Notient.app> [signing identity]
# `exact build macos` takes no icon and signs ad hoc, which makes every rebuild a new app to the Keychain.
set -eu
app=$1
identity=${2:-$(security find-identity -v -p codesigning | awk '/Apple Development/ {print $2; exit}')}
here=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
xcrun actool "$here/assets/ios-mac.icon" --compile "$tmp" --app-icon ios-mac --platform macosx \
  --minimum-deployment-target 14.0 --output-partial-info-plist "$tmp/icon.plist" --output-format human-readable-text >"$tmp/log" 2>&1 || { cat "$tmp/log"; exit 1; }
cp "$tmp/Assets.car" "$app/Contents/Resources/"
[ -f "$tmp/ios-mac.icns" ] && cp "$tmp/ios-mac.icns" "$app/Contents/Resources/"
plist="$app/Contents/Info.plist"
for key in CFBundleIconName CFBundleIconFile; do
  plutil -replace "$key" -string ios-mac "$plist"
done
codesign --force --deep --sign "${identity:--}" --preserve-metadata=entitlements,flags "$app" 2>/dev/null
codesign -v "$app"
echo "packaged $app"
