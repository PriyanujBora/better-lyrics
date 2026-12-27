#!/bin/bash
# Builds dist/download/Lyrics.dmg for Intel and Apple silicon Macs. Needs Xcode's command line tools and cmake.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
build="$here/build"
app="$build/image/Lyrics.app"
adapter=ca788dc4375c50433e64c7891a8002eda2018a3d # mediaremote-adapter 0.9.1

version="$(node "$root/apps/update.mjs" version)" # From package.json.
native="$(node "$root/apps/update.mjs" native)"   # Which page this app can take (see apps/update.mjs).

rm -rf "$build"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources/page" "$app/Contents/Frameworks" "$root/dist/download"

git init -q "$build/adapter"
git -C "$build/adapter" fetch -q --depth 1 https://github.com/ungive/mediaremote-adapter.git "$adapter"
git -C "$build/adapter" checkout -q FETCH_HEAD
cmake -S "$build/adapter" -B "$build/adapter/out" -DCMAKE_BUILD_TYPE=Release -DCMAKE_OSX_DEPLOYMENT_TARGET=13.0 >/dev/null
cmake --build "$build/adapter/out" --target MediaRemoteAdapter >/dev/null
cp -R "$build/adapter/out/MediaRemoteAdapter.framework" "$app/Contents/Frameworks/"
cp "$build/adapter/bin/mediaremote-adapter.pl" "$app/Contents/Resources/"
cp "$build/adapter/LICENSE" "$app/Contents/Resources/mediaremote-adapter-license.txt"

for cpu in arm64 x86_64; do
  swiftc -O -swift-version 5 -target "$cpu-apple-macos13.0" "$here/main.swift" -o "$build/$cpu" &
done
wait
lipo -create "$build/arm64" "$build/x86_64" -output "$app/Contents/MacOS/Lyrics"
cp "$here/Info.plist" "$app/Contents/"
plutil -replace CFBundleShortVersionString -string "$version" "$app/Contents/Info.plist"
plutil -replace LyricsNative -string "$native" "$app/Contents/Info.plist"
cp "$here/app.icns" "$app/Contents/Resources/"
for file in index.html engine.js lib.js letters.js youtube.js glass.js ground.js hold.js front.js held.woff2 icon.svg; do cp "$root/$file" "$app/Contents/Resources/page/"; done

# Signed without a paid Apple account, so macOS asks before opening it the first time.
codesign --force --sign - "$app/Contents/Frameworks/MediaRemoteAdapter.framework"
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"

ln -s /Applications "$build/image/Applications"
hdiutil create -quiet -ov -volname Lyrics -srcfolder "$build/image" -format UDZO "$root/dist/download/Lyrics.dmg"
ls -l "$root/dist/download/Lyrics.dmg"
