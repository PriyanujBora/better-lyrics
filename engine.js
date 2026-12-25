// Turns what the player reports into what the page shows: the song, its position, cover and lyrics.
// Runs in the page, so the website and the apps all work the same way without a server.
import {
  PositionTracker, addBreaks, breathe, cleanTrack, guesses, inCollection, languageOf, parseLrc, parseTtml, parseWordSync, pickBest, pickSession,
  readCollection, shift, timeBetween,
} from './lib.js';

const LRCLIB = 'https://lrclib.net';
const SEARCH_LIMIT = 20;
const AMLL = 'https://raw.githubusercontent.com/amll-dev/amll-ttml-db/main'; // Public domain (CC0).
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Whatever `promise` gives, or `otherwise` if it takes too long. */
function within(ms, promise, otherwise) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, ms, otherwise); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** Keep only the newest entries, so a page left open for weeks doesn't grow. */
function remember(map, key, value, most, forget = () => {}) {
  if (map.has(key)) forget(map.get(key));
  map.delete(key);
  map.set(key, value);
  if (map.size <= most) return;
  const [oldest, gone] = map.entries().next().value;
  map.delete(oldest);
  forget(gone);
}

// ---------- lyrics ----------

let blockedUntil = 0;

async function lrclib(path, params) {
  if (Date.now() < blockedUntil) throw new Error('LRCLIB asked us to slow down, try again shortly');
  const query = new URLSearchParams(Object.entries(params).filter(([, v]) => v));
  const ask = () => fetch(`${LRCLIB}${path}?${query}`, { signal: AbortSignal.timeout(15000) });
  let res = await ask();
  if (res.status === 503) { // Busy for a moment; it asks for a second's patience.
    await wait(1200);
    res = await ask();
  }
  if (res.status === 404) return null;
  if (res.status === 429) blockedUntil = Date.now() + (Number(res.headers.get('retry-after')) || 30) * 1000;
  if (!res.ok) throw new Error(`LRCLIB returned ${res.status}`);
  return res.json();
}

/** Timed words beat timed lines. Some songs are wrongly filed as instrumental, so any lyrics beat that. */
const rank = ({ kind, byWord }) => (byWord ? 4 : { synced: 3, plain: 2, instrumental: 1 }[kind] ?? 0);

/** `found` hears about each improvement, so something can be shown while we keep looking. */
export async function findLyrics(track, found = () => {}) {
  let best = { kind: 'none' };
  let by = track;
  const consider = (result, guess) => {
    if (rank(result) <= rank(best)) return;
    [best, by] = [result, guess];
    if (result.lines) found(result);
  };
  for (const guess of guesses(track)) {
    if (rank(best) === 4) break;
    // With timed lines in hand, only the same song under its bare name can still do better.
    if (rank(best) === 3 && !guess.bare) continue;
    try {
      consider(await lookUp(guess), guess);
    } catch (error) {
      if (!best.lines) throw error;
      break; // Keep what we have.
    }
  }
  // Last try: search every field at once, which finds songs filed under the wrong artist.
  if (rank(best) < 3 && best.kind !== 'instrumental' && track.artist && track.durationMs > 0) {
    const rows = await lrclib('/api/search', { q: `${track.artist} ${track.title}` });
    consider(toLyrics(pickBest(rows ?? [], track)), track);
  }
  return addSingers(best, by);
}

async function lookUp(track) {
  const base = { track_name: track.title, artist_name: track.artist };
  const seconds = Math.round(track.durationMs / 1000);
  let hit = null;
  if (track.artist) {
    const duration = seconds >= 1 && seconds <= 3600 ? seconds : '';
    hit = await lrclib('/api/get', { ...base, album_name: track.album, duration });
  }
  if (hit?.hasWordSync || (hit?.instrumental && /instrumental|karaoke/i.test(track.title))) return toLyrics(hit);

  // A search stops at 20 results, which for popular songs can leave out the few with word timings.
  // Ask in other ways until one turns up.
  const searches = [base, track.artist && { q: `${track.artist} ${track.title}` }, track.album && { ...base, album_name: track.album }].filter(Boolean);
  const rows = hit ? [hit] : [];
  for (const query of searches) {
    let results;
    try {
      results = (await lrclib('/api/search', query)) ?? [];
    } catch (error) {
      if (!hit) throw error;
      break;
    }
    rows.push(...results);
    hit = pickBest(rows, track) ?? hit;
    if (hit?.hasWordSync || results.length < SEARCH_LIMIT) break;
  }
  return toLyrics(hit);
}

function toLyrics(hit) {
  if (!hit) return { kind: 'none' };
  const match = `${hit.trackName} · ${hit.artistName}`;
  if (hit.instrumental) return { kind: 'instrumental', match };
  const durationMs = hit.duration * 1000;
  const words = hit.hasWordSync ? parseWordSync(hit.lyricsfile) : null;
  const lines = words ?? (hit.syncedLyrics ? parseLrc(hit.syncedLyrics) : []);
  if (lines.some((l) => l.text)) {
    const lang = languageOf(lines, /^ +language: '?([\w-]+)/m.exec(hit.lyricsfile ?? '')?.[1]);
    return { kind: 'synced', match, byWord: Boolean(words), lang, durationMs, lines: addBreaks(lines, durationMs) };
  }
  if (hit.plainLyrics) {
    const plain = hit.plainLyrics.split(/\r?\n/).map((text) => ({ text }));
    return { kind: 'plain', match, lang: languageOf(plain), lines: plain };
  }
  return { kind: 'none' };
}

// LRCLIB doesn't say who sings a line, so duets can't be told apart. The AMLL collection does, and
// times background vocals separately, but has only a few thousand songs. Use it where it fits.
let collection = null;

function loadCollection() {
  collection ??= fetch(`${AMLL}/metadata/raw-lyrics-index.jsonl`, { signal: AbortSignal.timeout(30000) })
    .then((res) => (res.ok ? res.text() : Promise.reject(new Error(`${res.status}`))))
    .then(async (text) => {
      const rows = text.split('\n');
      const songs = new Map();
      for (let i = 0; i < rows.length; i += 200) { // Thousands of songs in one go would hold up a phone.
        readCollection(rows.slice(i, i + 200), songs);
        await breathe();
      }
      return songs;
    })
    .catch((error) => {
      console.warn(`No singer information for now: ${error.message}`);
      setTimeout(() => { collection = null; }, 600000); // Look again later.
      return new Map();
    });
  return collection;
}

/** The collection's version of these lyrics, if it's the same recording. Otherwise unchanged. */
async function addSingers(result, track) {
  if (result.kind !== 'synced') return result;
  try {
    const songs = await within(4000, loadCollection(), new Map());
    for (const name of inCollection(songs, track).slice(0, 3)) {
      const res = await fetch(`${AMLL}/raw-lyrics/${name}`, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) continue;
      const lines = parseTtml(await res.text());
      const late = timeBetween(lines, result.lines);
      if (late === null) continue;
      // Small differences are just two people's timing; big ones are a different lead-in.
      const placed = Math.abs(late) > 300 ? shift(lines, late) : lines;
      return { ...result, byWord: true, lines: addBreaks(placed, result.durationMs) };
    }
  } catch (error) {
    console.warn(`Couldn't add singers: ${error.message}`);
  }
  return result;
}

// ---------- the player ----------

const IMAGE_TYPES = [
  ['image/png', /^\x89PNG/],
  ['image/jpeg', /^\xff\xd8\xff/],
  ['image/webp', /^RIFF....WEBP/s],
  ['image/bmp', /^BM/],
  ['image/gif', /^GIF8/],
];

const coverKey = (s) => [s.app, s.title, s.artist].join('\n');

/**
 * Feed `read` with one of:
 *   { sessions: [{ app, playing, title, artist, album, positionMs, durationMs, updatedMs, rate, cover? }] }
 *   { cover: { app, title, artist, data } }   (data is base64; a session can also carry a cover address)
 *   { down: true }                            (the player can't be read for now)
 */
export function createEngine({ onState, onLyrics }) {
  const cache = new Map();
  const covers = new Map();
  const tracker = new PositionTracker();
  let state = null;
  let session = null;
  let currentKey = null;
  let seenAt = 0; // When something was last playing.
  let search = 0; // Counts lyrics searches, so an old one can't answer for a new song.

  /** Nothing moves while paused, so there's nothing to repeat. */
  function publish(next) {
    const { atMs: _, ...after } = next;
    const { atMs: __, ...before } = state ?? {};
    const same = !next.playing && JSON.stringify(after) === JSON.stringify(before);
    state = next;
    if (!same) onState(state);
  }

  async function loadLyrics(key, track) {
    const turn = ++search;
    let shown = null;
    const show = (result) => {
      if (turn !== search || result === shown) return; // The song changed while we were searching.
      shown = result;
      onLyrics({ key, ...result });
    };
    if (cache.has(key)) return show(cache.get(key));
    show({ kind: 'loading' });
    // Players update title, artist and length one at a time; wait for them to settle.
    await wait(700);
    for (let attempt = 1; turn === search; attempt++) {
      let soFar = null;
      let patient = true; // Wait a little for the best version before settling for less.
      const timer = setTimeout(() => {
        patient = false;
        if (soFar) show(soFar);
      }, 2000);
      try {
        const result = await findLyrics(track, (better) => {
          soFar = better;
          if (!patient) show(better);
        });
        remember(cache, key, result, 60);
        return show(result);
      } catch (error) {
        show({ kind: 'error', message: error.message });
        if (attempt === 5) return;
        await wait(Math.max(attempt * 10000, blockedUntil - Date.now())); // The connection may come back.
      } finally {
        clearTimeout(timer);
      }
    }
  }

  function readCover(cover) {
    const raw = atob(cover.data);
    const type = IMAGE_TYPES.find(([, magic]) => magic.test(raw.slice(0, 16)))?.[0];
    if (!type) return;
    const url = URL.createObjectURL(new Blob([Uint8Array.from(raw, (c) => c.charCodeAt(0))], { type }));
    // The page may still be fading the old picture out, so let go of it a little later.
    remember(covers, coverKey(cover), url, 30, (old) => setTimeout(() => URL.revokeObjectURL(old), 10000));
  }

  function read({ sessions, cover, down }) {
    if (cover) return readCover(cover);
    if (down) {
      session = null;
      return publish({ status: 'reader-down' });
    }
    const now = Date.now();
    const found = pickSession(sessions);
    if (found) seenAt = now;
    else if (now - seenAt < 2000) return; // Players vanish for a moment between songs.
    session = found;
    if (!session) {
      currentKey = null;
      search++;
      return publish({ status: 'idle' });
    }
    const track = cleanTrack(session);
    const { positionMs, rate } = tracker.update(session, now);
    publish({ status: 'ok', app: session.app, playing: session.playing, ...track, positionMs, rate, atMs: now, cover: session.cover ?? covers.get(coverKey(session)) ?? null });

    const key = [track.title, track.artist, track.album, Math.round(track.durationMs / 1000)].join('|');
    if (key === currentKey) return;
    currentKey = key;
    loadCollection();
    loadLyrics(key, track);
  }

  /** What to tell the player when a button is pressed, or null if there's nothing to control. */
  const order = (command, ms = 0) => session && { command, ms, app: session.app, title: session.title };

  return { read, order };
}
