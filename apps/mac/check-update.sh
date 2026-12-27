#!/bin/bash
# Checks the app's updates with a test build of it, a test key, and newer versions served from here. Run after build.sh.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
out="$here/build/update"
support="$HOME/Library/Application Support/Lyrics"
caches="$HOME/Library/Caches/app.lyrics.desktop"
pkill -x Lyrics; sleep 1
rm -rf "$out" "$support" "$caches"
mkdir -p "$out/site/download"

# The app as built, with the test version of its program: it asks for updates where LYRICS_UPDATE_URL says.
cp -R "$here/build/image/Lyrics.app" "$out/Lyrics.app"
swiftc -O -swift-version 5 -D UPDATE_TEST -target "$(uname -m)-apple-macos13.0" "$here/main.swift" -o "$out/Lyrics.app/Contents/MacOS/Lyrics" || exit 1
plutil -replace NSAppTransportSecurity -json '{"NSAllowsLocalNetworking": true}' "$out/Lyrics.app/Contents/Info.plist"
codesign --force --sign - "$out/Lyrics.app"
native="$(plutil -extract LyricsNative raw "$out/Lyrics.app/Contents/Info.plist")"
echo "version $(plutil -extract CFBundleShortVersionString raw "$out/Lyrics.app/Contents/Info.plist"), page for app $native"

# A newer page, marked so it shows in the pictures, and the app as a download.
for file in index.html engine.js lib.js letters.js youtube.js glass.js ground.js hold.js front.js held.woff2 icon.svg; do cp "$root/$file" "$out/site/"; done
sed -i '' 's#</head>#<style>body { outline: 14px solid lime; outline-offset: -14px; }</style></head>#' "$out/site/index.html"
cp "$root/dist/download/Lyrics.dmg" "$out/site/download/"

# Signs update.json for `version` and `native` with the key in `key`.pem, made if it isn't there, and says its public half.
sign() {
  node --input-type=module - "$out/site" "$1" "$2" "$out/$3.pem" <<'JS'
import { createHash, createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
const [site, version, native, keyFile] = process.argv.slice(-4);
if (!existsSync(keyFile)) writeFileSync(keyFile, generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }));
const key = createPrivateKey(readFileSync(keyFile));
const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const page = Object.fromEntries(readdirSync(site).filter((name) => /\.(html|js|svg|woff2)$/.test(name)).map((name) => [name, hash(`${site}/${name}`)]));
const dmg = `${site}/download/Lyrics.dmg`;
const signed = JSON.stringify({ version, madeOf: 'test', windows: { file: 'download/Lyrics.exe', sha256: '0', size: 0 }, mac: { file: 'download/Lyrics.dmg', sha256: hash(dmg), size: statSync(dmg).size, native }, page });
writeFileSync(`${site}/update.json`, JSON.stringify({ signed, signature: sign('sha256', Buffer.from(signed), { key, dsaEncoding: 'ieee-p1363' }).toString('base64') }));
const { x, y } = key.export({ format: 'jwk' });
console.log(Buffer.concat([Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]).toString('base64'));
JS
}

python3 -m http.server 8765 --bind 127.0.0.1 --directory "$out/site" > "$out/server.log" 2>&1 &
server=$!
sleep 1
start() { LYRICS_UPDATE_URL=http://127.0.0.1:8765/update.json LYRICS_UPDATE_PUBLIC="$1" LYRICS_UPDATE_NOW=1 "$out/Lyrics.app/Contents/MacOS/Lyrics" >> "$out/app.log" 2>&1 & app=$!; }
stop() { kill "$app" 2>/dev/null; wait "$app" 2>/dev/null; pkill -f mediaremote-adapter; }

echo "--- signed with another key"
good="$(sign 9.9.9 "$native" test-key)"
sign 9.9.9 "$native" other-key > /dev/null
start "$good"; sleep 8; stop
if [ -e "$support/current" ]; then echo "FAILED: it took a page signed with another key"; failed=1; else echo "ok: refused"; fi

echo "--- a newer page"
sign 9.9.9 "$native" test-key > /dev/null
start "$good"; sleep 10
screencapture -x "$out/1-newer-page.png"
stop
if [ "$(cat "$support/current" 2>/dev/null)" = 9.9.9 ] && grep -q lime "$support/page-9.9.9/index.html" && grep -q "page: .*page-9.9.9/index.html" "$out/app.log"; then
  echo "ok: fetched, checked and loaded"
else echo "FAILED: the newer page isn't used"; failed=1; fi
start "$good"; sleep 5             # Started again, it's still the newer page.
screencapture -x "$out/2-started-again.png"
stop
grep -c "page: .*page-9.9.9" "$out/app.log" | xargs echo "times the newer page was loaded:"

echo "--- the app itself changed"
rm -rf "$support"
sign 9.9.9 another-app test-key > /dev/null
start "$good"; sleep 12
screencapture -x "$out/3-new-app.png"
if kill -0 "$app" 2>/dev/null; then echo "FAILED: it didn't close for the new app"; failed=1; stop; else echo "ok: it closed"; fi
if cmp -s "$caches/Lyrics 9.9.9.dmg" "$out/site/download/Lyrics.dmg" && hdiutil info | grep -q "/Volumes/Lyrics"; then echo "ok: the new app was fetched and opened"
else echo "FAILED: the new app wasn't fetched and opened"; failed=1; fi
hdiutil info | grep -o "/Volumes/Lyrics.*" | while read -r volume; do hdiutil detach -quiet "$volume"; done

kill "$server"
echo "--- asked for"; cut -d'"' -f2 "$out/server.log" | sort | uniq -c
echo "--- app said"; cat "$out/app.log"
rm -rf "$support" "$caches"
exit "${failed:-0}"
