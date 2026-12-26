// Turns what the player reports into what the page shows: the song, its position, cover and lyrics.
// Runs in the page, so the website and the apps all work the same way without a server.
import {
  PositionTracker, addBreaks, breathe, cleanTrack, firstArtist, gist, guesses, inCollection, isInstrumental, isSong, isTake, isWhole, languageOf, nameOf, parseLrc, parseTtml,
  parseWordSync, pickBest, pickSession, pickText, readCollection, readMarks, settle, shorten, songLength,
} from './lib.js';

const LRCLIB = 'https://lrclib.net';
const SEARCH_LIMIT = 20;
const AMLL = 'https://raw.githubusercontent.com/amll-dev/amll-ttml-db/main'; // Public domain (CC0).
const SPONSORBLOCK = 'https://sponsor.ajay.app/api/skipSegments'; // CC BY-NC-SA 4.0: free to use, but not to sell.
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

const AT_ONCE = 4; // Questions. LRCLIB turns us away for half a minute if there are many more.
const MOST_QUESTIONS = 16; // On top of the first few, as long as nothing was found.

/** `found` hears about each improvement, so something can be shown while we keep looking. `name` is what the song is called, if that isn't what the player says. */
export async function findLyrics(track, found = () => {}) {
  const names = guesses(track);
  const rows = new Map(); // Everything LRCLIB gave.
  const named = (result) => ({ ...result, name: nameOf(rows.values(), names) });
  const silent = track.video && withoutMusic(track.video);
  const result = named(await look(track, names, rows, silent, (better) => found(named(better))));
  // Without SponsorBlock's marks a music video's times can be off. Next time they may be there.
  return silent && !(await within(0, silent)) ? { ...result, again: true } : result;
}

async function look(track, names, rows, silent, found) {
  const main = names[1] ?? track; // A video's title says who sings; its channel often doesn't.
  const asked = new Set();
  let hit = null;
  let trouble = null;
  let full = false; // A search gave all it can, so there may be more.
  const byHand = findByHand(names);

  const ask = (questions) => Promise.all(questions.filter(Boolean).map(async ([path, params]) => {
    const key = path + (params.q ? [...new Set(params.q.toLowerCase().split(/\s+/))].sort() : Object.values(params)).join(' ');
    if (asked.has(key)) return;
    asked.add(key);
    try {
      const answer = [(await lrclib(path, params)) ?? []].flat();
      full ||= answer.length === SEARCH_LIMIT;
      for (const row of answer) rows.set(row.id, row);
    } catch (error) {
      trouble = error;
      return;
    }
    const best = pickBest(rows.values(), track, names);
    if (best === hit) return;
    hit = best;
    found(toLyrics(hit));
  }));
  const seconds = Math.round(track.durationMs / 1000);
  const exactly = ({ title, artist, album }) => artist && ['/api/get', { track_name: title, artist_name: artist, album_name: album, duration: seconds >= 1 && seconds <= 3600 ? seconds : '' }];
  const words = ({ title, artist }, more = '') => ['/api/search', { q: `${title} ${firstArtist(artist)} ${more}`.trim() }];
  const alone = ({ title }) => ['/api/search', { q: title.replace(/(?<=\S\s+\S+)\s+song$/i, '') }]; // "Naatu Naatu Song | …" is filed without the last word.
  const fields = { track_name: main.title, artist_name: firstArtist(main.artist) };

  await ask([
    exactly(main), // A search gives 20 at most. This is the one that finds the right length among many.
    main.artist && ['/api/search', fields],
    words(main),
    main === track ? null : main.bare ? exactly(track) : words(main, track.artist), // What's filed under the uploader's name was timed to this very video.
  ]);
  const read = names.slice(2);
  const others = [alone(main), ...read.map((name) => words(name)), words({ ...main, title: shorten(main.title) }), ...read.map(alone)].slice(0, MOST_QUESTIONS);
  others.push(alone({ title: gist(track.title) }));
  while (!hit?.syncedLyrics && others.length) await ask(others.splice(0, AT_ONCE));
  if (full && !hit?.hasWordSync && track.album) await ask([['/api/search', { ...fields, album_name: track.album }]]);

  const said = track.said ?? track.title;
  const same = [...rows.values()].filter((row) => isSong(row, names) && isTake(row, said, track.artist));
  const versions = await within(5000, byHand, []);
  const durationMs = track.durationMs > 0 ? track.durationMs : hit?.duration * 1000;
  const best = await settle(hit, same, track, names, versions, (await within(3000, silent)) || undefined);
  if (best) return timed(best.lines, { row: best.row, byWord: best.byWord, durationMs });
  if (hit?.syncedLyrics) return toLyrics(pickText(rows.values(), track, names) ?? { ...hit, syncedLyrics: null, hasWordSync: false }); // The times are the album's, and wrong here.
  const sure = versions.filter((version) => version.sure).map((version) => version.lines);
  const whole = sure.find((lines) => isWhole(lines, track, names));
  if (whole) return timed(whole, { row: hit, byWord: true, durationMs });
  const song = { ...track, durationMs: songLength(same, track, names) };
  const its = song.durationMs && pickBest(same, song, names);
  const album = its?.syncedLyrics && await settle(its, same, song, names, versions);
  if (album) return timed(album.lines, { row: album.row, byWord: album.byWord, durationMs });
  if (trouble && !hit) throw trouble;
  if (hit) return toLyrics(hit);
  if (isInstrumental(said)) return { kind: 'instrumental' };
  const text = pickText(rows.values(), track, names);
  if (text) return toLyrics(text);
  if (sure.length) return { kind: 'plain', lang: languageOf(sure[0]), lines: sure[0].map(({ text }) => ({ text })) };
  return { kind: [...rows.values()].some((row) => row.instrumental && isSong(row, names)) ? 'instrumental' : 'none' };
}

const timed = (lines, { row, byWord, durationMs }) => ({
  kind: 'synced',
  byWord,
  lang: languageOf(lines, /^ +language: '?([\w-]+)/m.exec(row?.lyricsfile ?? '')?.[1]),
  durationMs,
  lines: addBreaks(lines, durationMs),
});

function toLyrics(hit) {
  if (!hit) return { kind: 'none' };
  const words = hit.hasWordSync ? parseWordSync(hit.lyricsfile) : null;
  const lines = words ?? (hit.syncedLyrics ? parseLrc(hit.syncedLyrics) : []);
  if (lines.some((l) => l.text)) return timed(lines, { row: hit, byWord: Boolean(words), durationMs: hit.duration * 1000 });
  if (!hit.plainLyrics) return { kind: 'none' };
  const plain = hit.plainLyrics.split(/\r?\n/).map((text) => ({ text }));
  return { kind: 'plain', lang: languageOf(plain), lines: plain };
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

/** The collection's versions of a song: usually one or none. `sure` if they're called exactly the same. */
async function findByHand(names) {
  try {
    const songs = await within(4000, loadCollection(), new Map());
    const sure = new Set(inCollection(songs, names, false));
    return (await Promise.all(inCollection(songs, names).slice(0, 4).map(async (name) => {
      const res = await fetch(`${AMLL}/raw-lyrics/${name}`, { signal: AbortSignal.timeout(6000) });
      return { sure: sure.has(name), lines: res.ok ? parseTtml(await res.text()) : [] };
    }))).filter(({ lines }) => lines.length);
  } catch (error) {
    console.warn(`Nothing timed by hand for now: ${error.message}`);
    return [];
  }
}

/**
 * The `parts` of a YouTube video without music, in order, and how long its `credits` are. SponsorBlock's volunteers mark
 * those. It only gets the first letters of a hash, and answers for every video that has the same ones, so it never learns
 * which one it is.
 */
async function withoutMusic(video) {
  try {
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(video)));
    const hash = [...bytes.slice(0, 2)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const res = await fetch(`${SPONSORBLOCK}/${hash}?categories=["music_offtopic","intro","outro"]`, { signal: AbortSignal.timeout(6000) });
    const marks = res.ok ? ((await res.json()).find((one) => one.videoID === video)?.segments ?? []) : [];
    return readMarks(marks);
  } catch (error) {
    console.warn(`Nothing about parts without music for now: ${error.message}`);
    return undefined;
  }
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
 *   { sessions: [{ app, playing, title, artist, album, positionMs, durationMs, updatedMs, rate, cover?, video? }] }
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
        if (!result.again) remember(cache, key, result, 60);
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
    const track = { ...cleanTrack(session), said: session.title, video: session.video };
    const { positionMs, rate } = tracker.update(session, now);
    publish({ status: 'ok', app: session.app, playing: session.playing, ...track, positionMs, rate, atMs: now, cover: session.cover ?? covers.get(coverKey(session)) ?? null });

    const key = [track.title, track.artist, track.album, Math.round(track.durationMs / 1000), track.video].join('|');
    if (key === currentKey) return;
    currentKey = key;
    loadCollection();
    loadLyrics(key, track);
  }

  /** What to tell the player when a button is pressed, or null if there's nothing to control. */
  const order = (command) => session && { command, ms: 0, app: session.app, title: session.title };

  return { read, order };
}
