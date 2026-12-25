#!/bin/bash
# Opens the built app next to a pretend player, clicks around, and leaves pictures and logs in build/check.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$here/build/check"
mkdir -p "$out/Player.app/Contents/MacOS"
sw_vers
cat > "$out/Player.app/Contents/Info.plist" <<'P'
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>Player</string><key>CFBundleIdentifier</key><string>app.lyrics.check</string><key>CFBundleName</key><string>Player</string><key>LSUIElement</key><true/></dict></plist>
P
swiftc -swift-version 5 "$here/check-player.swift" -o "$out/Player.app/Contents/MacOS/Player" &
cat > "$out/click.swift" <<'S'
import Cocoa
// Clicks at a place in the Lyrics window, counted from its top left corner (negative: from the other side).
let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]
let found = all.filter { $0["kCGWindowOwnerName"] as? String == "Lyrics" && $0["kCGWindowLayer"] as? Int ?? 99 < 10 }
guard let box = found.first?["kCGWindowBounds"] as? [String: Double] else { print("no window", found); exit(1) }
print("window", box, "layer", found.first!["kCGWindowLayer"]!)
guard CommandLine.arguments.count > 2, let x = Double(CommandLine.arguments[1]), let y = Double(CommandLine.arguments[2]) else { exit(0) }
let at = CGPoint(x: box["X"]! + (x < 0 ? box["Width"]! + x : x), y: box["Y"]! + (y < 0 ? box["Height"]! + y : y))
for kind in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
    CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
    usleep(120000)
}
S
swiftc "$out/click.swift" -o "$out/click" &
wait

"$out/Player.app/Contents/MacOS/Player" > "$out/player.log" 2>&1 &
player=$!
sleep 2
# GitHub's Macs reduce motion, and then words have their full length from the start. Most people don't have that on.
echo "reduce motion was: $(defaults read com.apple.universalaccess reduceMotion 2>&1 | tail -1)"
defaults write com.apple.universalaccess reduceMotion -bool false
echo "reduce motion is: $(defaults read com.apple.universalaccess reduceMotion 2>&1 | tail -1)"
# Open it the way a download is opened: from the disk image, marked as coming from the internet.
app="$out/Lyrics.app"
rm -rf "$app"
hdiutil attach -quiet -nobrowse -mountpoint "$out/image" "$here/../../dist/download/Lyrics.dmg"
cp -R "$out/image/Lyrics.app" "$app"
hdiutil detach -quiet "$out/image"
echo "adapter: $(/usr/bin/perl "$app/Contents/Resources/mediaremote-adapter.pl" "$app/Contents/Frameworks/MediaRemoteAdapter.framework" get --no-artwork --micros)"
"$app/Contents/MacOS/Lyrics" > "$out/app.log" 2>&1 &
sleep 12
screencapture -x "$out/1-playing.png"
"$out/click" 200 435; sleep 3          # A line of the lyrics.
screencapture -x "$out/1b-jumped.png"
"$out/click" 350 -51; sleep 2          # The progress line.
echo "--- progress line clicked" >> "$out/player.log"
"$out/click" -139 -51; sleep 2          # Pause.
screencapture -x "$out/2-paused.png"
"$out/click" -139 -51; sleep 1          # Play.
"$out/click" -262 -51; sleep 2          # Float on top.
screencapture -x "$out/3-floating.png"
"$out/click" -160 -29; sleep 3          # And back.
screencapture -x "$out/3b-back.png"
"$out/click"
echo "--- player heard"; cat "$out/player.log"
echo "--- app said"; head -20 "$out/app.log"
ps axo rss,%cpu,command | grep -E "[L]yrics.app|[m]ediaremote-adapter" | cut -c1-120
osascript -e 'tell application "Lyrics" to quit' 2>/dev/null || pkill -x Lyrics
sleep 2
echo "--- left running after quitting: $(pgrep -f mediaremote-adapter | wc -l)"
echo "--- marked as downloaded"
spctl --status
xattr -rw com.apple.quarantine "0083;$(printf %x "$(date +%s)");Safari;$(uuidgen)" "$app"
/usr/bin/perl "$app/Contents/Resources/mediaremote-adapter.pl" "$app/Contents/Frameworks/MediaRemoteAdapter.framework" get --no-artwork 2>&1 | cut -c1-200
kill $player
open "$app" & # What someone sees the first time.
sleep 6
screencapture -x "$out/4-first-time.png"
for button in seek toggle; do
  grep -q "^$button" "$out/player.log" || { echo "The player never heard: $button"; failed=1; }
done
exit "${failed:-0}"
