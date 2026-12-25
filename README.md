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
| `glass.js` | The liquid glass: how it bends light, and the player's pane |
| `meadow.js` | The scene on the website's start page |
| `youtube.js` | The website's player |
| `apps/windows` | The Windows app |
| `apps/mac` | The Mac app |
| `server.js`, `reader.ps1` | Run the page on a Windows PC without building the app |

## Commands

- `npm start`: run it at http://localhost:4455 (Windows)
- `npm test`: run the tests
- `npm run windows`: build `dist/download/Lyrics.exe` (needs the Windows SDK)
- `npm run mac`: build `dist/download/Lyrics.dmg` (needs a Mac; GitHub Actions does this too)
- `npm run site`: put the website in `dist`, next to the downloads

## Thanks

- Lyrics: [LRCLIB](https://lrclib.net), and the [AMLL TTML database](https://github.com/amll-dev/amll-ttml-db) for singers and background vocals
- Reading the song on a Mac: [mediaremote-adapter](https://github.com/ungive/mediaremote-adapter) (BSD 3-Clause)
- The Windows app's window: Microsoft Edge WebView2
