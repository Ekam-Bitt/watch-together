#!/bin/bash
# Builds "Watch Together 2.app" into dist/. Extra arguments go to cargo (test/ uses --features testing).
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH" MACOSX_DEPLOYMENT_TARGET=12.0
target="${TARGET_DIR:-native/target}"
(cd native && cargo build --release --target-dir "../$target" "$@")
version=$(sed -n 's/^version = "\(.*\)"/\1/p' native/Cargo.toml | head -1)
app="dist/$version/Watch Together 2.app"; [ -n "${APP_NAME:-}" ] && app="dist/$APP_NAME.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$app/Contents/Frameworks"
cp "$target/release/watch-together" "$app/Contents/MacOS/Watch Together 2"
cp build/icon.icns "$app/Contents/Resources/icon.icns"
cp vendor/mac/*.dylib "$app/Contents/Frameworks/"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Watch Together 2</string>
<key>CFBundleDisplayName</key><string>Watch Together 2</string>
<key>CFBundleIdentifier</key><string>${APP_ID:-io.github.ekam-bitt.watch-together-2}</string>
<key>CFBundleExecutable</key><string>Watch Together 2</string>
<key>CFBundleIconFile</key><string>icon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundleVersion</key><string>$version</string>
<key>LSMinimumSystemVersion</key><string>12.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSMicrophoneUsageDescription</key><string>So your friends can hear you.</string>
<key>NSCameraUsageDescription</key><string>So your friends can see you.</string>
</dict></plist>
PLIST
codesign --force --deep --sign - "$app" 2>/dev/null
du -sh "$app"
# The download: the app beside a shortcut to Applications.
if [ -z "${APP_NAME:-}" ]; then
  dmg="dist/Watch-Together-$version-Mac.dmg"; box=$(mktemp -d)
  cp -R "$app" "$box/"; ln -s /Applications "$box/Applications"; mkdir "$box/Licenses"; cp LICENSE THIRD-PARTY.md build/GPL-3.0.txt "$box/Licenses/"
  hdiutil create -quiet -ov -volname "Watch Together 2" -srcfolder "$box" -format ULMO "$dmg"
  ls -lh "$dmg" | awk '{print $5, $9}'
fi
