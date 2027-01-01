#!/bin/bash
# Builds the Windows version on a Mac, inside Docker: a zip and an installer in dist/.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(sed -n 's/^version = "\(.*\)"/\1/p' native/Cargo.toml | head -1)
name="Watch Together"; folder="dist/windows/$name"
docker run --rm --cpus 6 -v "$PWD":/io -v wt2-cargo:/usr/local/cargo/registry -v wt2-rustup:/usr/local/rustup -v wt2-xwin:/root/.cache -v wt2-target:/target -w /io/native messense/cargo-xwin bash -c '
  rustup toolchain install stable --profile minimal -t x86_64-pc-windows-msvc >/dev/null 2>&1
  RUSTUP_TOOLCHAIN=stable cargo xwin build --release --target x86_64-pc-windows-msvc --target-dir /target && mkdir -p /io/dist/windows && cp /target/x86_64-pc-windows-msvc/release/watch-together.exe /io/dist/windows/'
rm -rf "$folder"; mkdir -p "$folder/Licenses"
mv dist/windows/watch-together.exe "$folder/$name.exe"; cp vendor/windows/libmpv-2.dll "$folder/"
cp LICENSE THIRD-PARTY.md build/GPL-3.0.txt "$folder/Licenses/"; cp build/friends.txt "$folder/READ ME FIRST.txt"
zip="dist/Watch-Together-$version-Windows.zip"; rm -f "$zip"; ditto -c -k --keepParent --norsrc --noextattr "$folder" "$zip"
docker run --rm -v "$PWD":/io -w /io/build messense/cargo-xwin bash -c "
  (apt-get update && apt-get install -y nsis) >/dev/null 2>&1
  makensis -V2 -DVERSION=$version -DNUMBERS=${version%%-*}.0 '-DSOURCE=/io/$folder' -DOUTPUT=/io/dist/Watch-Together-$version-Windows-Setup.exe installer.nsi"
ls -lh dist/*Windows* | awk '{print $5, $9}'
