#!/bin/bash
# Build DeepSeeker.app without an Xcode project: swiftc produces the binary and
# the bundle is assembled by hand, which is all a single-window app needs.
set -euo pipefail

cd "$(dirname "$0")"

APP="build/DeepSeeker.app"
BIN="$APP/Contents/MacOS/DeepSeeker"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

swiftc -O \
  -target arm64-apple-macos13.0 \
  -framework Cocoa -framework WebKit -framework Carbon \
  Sources/main.swift \
  -o "$BIN"

cp Info.plist "$APP/Contents/Info.plist"

if [ -f AppIcon.icns ]; then
  cp AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
fi

# Sign with the stable identity created by setup-signing.sh. An ad-hoc signature
# has no certificate to pin, so macOS records each permission grant against the
# binary's cdhash — and every rebuild changes it, which brings the microphone
# and location prompts back. A certificate makes the designated requirement
# stable, so the grants survive rebuilds. Ad-hoc is kept as a fallback so the
# app still builds on a machine without the identity.
IDENTITY="DeepSeeker Dev"
SIGNING_DIR="$HOME/.config/deepseeker-signing"
SIGN_KEYCHAIN="$SIGNING_DIR/DeepSeeker.keychain-db"
if [ -f "$SIGN_KEYCHAIN" ] && [ -f "$SIGNING_DIR/keychain-password" ] &&
  security unlock-keychain -p "$(cat "$SIGNING_DIR/keychain-password")" "$SIGN_KEYCHAIN" 2>/dev/null &&
  security find-identity -v -p codesigning "$SIGN_KEYCHAIN" | grep -q "\"$IDENTITY\""; then
  codesign --force --deep --sign "$IDENTITY" --keychain "$SIGN_KEYCHAIN" "$APP" >/dev/null
  security lock-keychain "$SIGN_KEYCHAIN"
else
  echo "No stable signing identity found (run ./setup-signing.sh); signing ad-hoc."
  codesign --force --deep --sign - "$APP" >/dev/null 2>&1 || true
fi

echo "Built $APP"
