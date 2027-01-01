#!/bin/bash
# Fetches mpv for both systems into vendor/, and builds a fast AV1 decoder for the Mac.
# The ready-made Mac package's own decoder lacks most of the Apple chip code and needs far more processor time.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d); mkdir -p vendor/mac vendor/windows
get () { curl -fsSL "$1" -o "$work/$2"; echo "$3  $work/$2" | shasum -a 256 -c - >/dev/null || { echo "$2 isn't the file it should be"; exit 1; }; }
get https://github.com/media-kit/libmpv-darwin-build/releases/download/v0.7.5/libmpv-libs_v0.7.5_macos-arm64-video-full.tar.gz mac.tar.gz bf407c668dc1ab76248ad4dfc6688a48390bd84d0b689a5b488c447fea89bbf7
get https://github.com/shinchiro/mpv-winbuild-cmake/releases/download/20261210/mpv-dev-x86_64-20261210-git-afd386480c.7z windows.7z 9f7cb0c52e4e1297aa5ab2e33fe59273b81646a8d93b9361042d8d4c875d3af5
tar xzf "$work/mac.tar.gz" -C "$work"; cp "$work"/libmpv-libs*/*.dylib vendor/mac/
bsdtar -xf "$work/windows.7z" -C vendor/windows libmpv-2.dll
python3 -m venv "$work/env"; "$work/env/bin/pip" -q install meson ninja 2>/dev/null
export PATH="$work/env/bin:$PATH" MACOSX_DEPLOYMENT_TARGET=11.0
git clone -q --depth 1 -b 1.2.1 https://code.videolan.org/videolan/dav1d.git "$work/dav1d" 2>/dev/null
[ "$(git -C "$work/dav1d" rev-parse HEAD)" = 8a6f054ef1e0f7886bc6e53e6be97c427154fe85 ] || { echo "dav1d has changed"; exit 1; }
meson setup "$work/out" "$work/dav1d" --buildtype release -Denable_tools=false -Denable_tests=false >/dev/null 2>&1; ninja -C "$work/out" >/dev/null
cp "$work/out/src/libdav1d.6.dylib" vendor/mac/libdav1d.dylib
strip -x vendor/mac/libdav1d.dylib; install_name_tool -id @rpath/libdav1d.dylib vendor/mac/libdav1d.dylib; codesign -f -s - vendor/mac/libdav1d.dylib
echo "Ready: $(du -sh vendor/mac | cut -f1) for Mac, $(du -sh vendor/windows | cut -f1) for Windows"
