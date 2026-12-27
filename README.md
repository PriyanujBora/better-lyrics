# Better Lyrics

Synced, word-by-word lyrics for the music you're playing.

- **Website**: paste a YouTube link and the lyrics follow along. No server, just files.
- **Windows and Mac apps**: follow whatever is already playing (Spotify, Apple Music, a browser tab).

All three show the same page. What differs is where the song and its position come from.

| File | What it does |
| --- | --- |
| `index.html` | The page: layout, animation, controls |
| `engine.js` | Finds the lyrics and keeps track of the song |
| `lib.js` | The logic behind that, with tests in `lib.test.js` |
| `letters.js` | Songs that are written in several alphabets: which one you can read, and the best times for it (tests in `letters.test.js`) |
| `hold.js` | Makes a word as long as it's sung: which letter is held, and by how much (tests in `hold.test.js`) |
| `ground.js` | What's behind the words: the cover, cut into flat shapes, sliding sideways as the song goes on |
| `glass.js` | The liquid glass: how it bends light |
| `front.js` | The website's start page |
| `held.woff2`, `font` | The typeface, and the script that makes it |
| `.claude/skills/lyrics-design` | How it should look and why. `design.test.js` checks what it can |
| `youtube.js` | The website's player |
| `apps/windows` | The Windows app |
| `apps/mac` | The Mac app |
| `apps/update.mjs` | How the apps keep up to date: what goes in the signed `update.json` (tests in `update.test.js`) |
| `server.js`, `reader.ps1` | Run the page on a Windows PC without building the app |

## How the timing is chosen

People time the same song differently, and one version alone is often wrong.

1. All of LRCLIB's versions are asked for. Other recordings are left out: live, sped up, a cover, another length.
2. They vote on where the words belong in this very upload. A closer length counts for more. A version whose rhythm nobody shares hardly counts, however often it was copied.
3. A music video can start with a scene, or stop in between. People file the album's times there all the same, so only versions made for the video count. SponsorBlock's marks help: they say which parts have no music, and the album's times go around those.
4. The best version is moved there, in pieces if the video is: one timed by hand to the album (AMLL) if there is any, or else one with a time for every word.
5. If the words are in letters you don't read and someone also wrote them in yours, you get those, with the times of the best version.
6. Most files only say when each word starts. How long it's sung, and so whether it's held, is guessed the way it comes out in songs timed by hand.

If nobody timed a video, its lyrics come without times. Wrong ones are worse than none.

What it can't know: something in front of the song in an upload that nobody has timed or marked. And people are a little early or late themselves: about 0.15 seconds, usually.

## Updates

People who have the app don't come back to the website for a new one, so the apps ask it: when they start, and every six hours after. `npm run site` writes what they ask for, `update.json`: the newest version and how to get it, signed with a key that stays on the computer that makes the website. The apps believe only what that key signed, and only take a version newer than their own.

- **Windows** fetches the new app next to itself and checks it. An Update button shows at the right of the title, and pressing it restarts into the new version. Otherwise the new version takes its place when the app closes. Where the app can't write, the button opens the website.
- **Mac**: macOS doesn't let an app without a paid Apple developer account replace itself. So the Mac app takes the newer page instead, which is almost every update, and uses it from the next time the page loads, or right away with Update. When the Mac app itself changed, Update opens the new one, to drag into Applications.

To put out a new version: raise `version` in `package.json`, build both apps, then `npm run site`. It refuses a version that's out already with something else in it. The key is in `~/.better-lyrics/update-key.pem` (`node apps/update.mjs key` makes it). Keep a copy somewhere safe: without it, the apps people already have can't be updated.

`node apps/windows/check-update.mjs` checks the Windows app's updates on this PC, with test builds and a test key. `apps/mac/check-update.sh` does the same on a Mac, and GitHub runs it with every Mac build.

## Commands

- `npm start`: run it at http://localhost:4455 (Windows)
- `npm test`: run the tests
- `npm run windows`: build `dist/download/Lyrics.exe` (needs the Windows SDK)
- `npm run mac`: build `dist/download/Lyrics.dmg` (needs a Mac; GitHub Actions does this too)
- `npm run site`: put the website in `dist`, next to the downloads, with `update.json` for the apps

## Thanks

- Lyrics: [LRCLIB](https://lrclib.net), and the [AMLL TTML database](https://github.com/amll-dev/amll-ttml-db) for singers and background vocals
- Which parts of a video have no music: uses SponsorBlock data licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) from https://sponsor.ajay.app/
- Reading the song on a Mac: [mediaremote-adapter](https://github.com/ungive/mediaremote-adapter) (BSD 3-Clause)
- The Windows app's window: Microsoft Edge WebView2
