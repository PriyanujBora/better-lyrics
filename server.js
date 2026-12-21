import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  PositionTracker, addBreaks, cleanTrack, guesses, inCollection, languageOf, parseLrc, parseTtml, parseWordSync, pickBest, pickSession,
  readCollection, shift, timeBetween,
} from './lib.js';

const PORT = Number(process.env.PORT ?? 4455);
const LRCLIB = 'https://lrclib.net';
const SEARCH_LIMIT = 20;
const AMLL = 'https://raw.githubusercontent.com/amll-dev/amll-ttml-db/main'; // Public domain (CC0).
const AGENT = { 'User-Agent': 'lyrics-sync-test/0.1' };
const file = (name) => fileURLToPath(new URL(name, import.meta.url));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const clients = new Set();
const cache = new Map();
const covers = new Map();
const tracker = new PositionTracker();
let state = { status: 'starting' };
let lyrics = { key: null, kind: 'none' };
let currentKey = null;
let blockedUntil = 0;
let reader = null;
let session = null;
let seenAt = 0; // When something was last playing.
let search = 0; // Counts lyrics searches, so an old one can't answer for a new song.

const send = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
const broadcast = (event, data) => {
  for (const res of clients) {
    // A frozen tab stops reading. Drop it instead of piling up messages; it reconnects by itself.
    if (res.writableLength > 1_000_000) res.destroy();
    else send(res, event, data);
  }
};

/** Keep only the newest entries, so a server left running for weeks doesn't grow. */
function remember(map, key, value, most) {
  map.delete(key);
  map.set(key, value);
  if (map.size > most) map.delete(map.keys().next().value);
}

// ---------- lyrics ----------

async function lrclib(path, params) {
  if (Date.now() < blockedUntil) throw new Error('LRCLIB asked us to slow down, try again shortly');
  const query = new URLSearchParams(Object.entries(params).filter(([, v]) => v));
  const ask = () => fetch(`${LRCLIB}${path}?${query}`, { headers: AGENT, signal: AbortSignal.timeout(15000) });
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
async function findLyrics(track, found = () => {}) {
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
  collection ??= fetch(`${AMLL}/metadata/raw-lyrics-index.jsonl`, { headers: AGENT, signal: AbortSignal.timeout(30000) })
    .then((res) => (res.ok ? res.text() : Promise.reject(new Error(`${res.status}`))))
    .then(readCollection)
    .catch((error) => {
      console.error(`No singer information for now: ${error.message}`);
      setTimeout(() => { collection = null; }, 600000).unref(); // Look again later.
      return new Map();
    });
  return collection;
}

/** The collection's version of these lyrics, if it's the same recording. Otherwise unchanged. */
async function addSingers(result, track) {
  if (result.kind !== 'synced') return result;
  try {
    const songs = await Promise.race([loadCollection(), new Promise((resolve) => setTimeout(resolve, 4000, new Map()).unref())]);
    for (const name of inCollection(songs, track).slice(0, 3)) {
      const res = await fetch(`${AMLL}/raw-lyrics/${name}`, { headers: AGENT, signal: AbortSignal.timeout(6000) });
      if (!res.ok) continue;
      const lines = parseTtml(await res.text());
      const late = timeBetween(lines, result.lines);
      if (late === null) continue;
      // Small differences are just two people's timing; big ones are a different lead-in.
      const placed = Math.abs(late) > 300 ? shift(lines, late) : lines;
      return { ...result, byWord: true, lines: addBreaks(placed, result.durationMs) };
    }
  } catch (error) {
    console.error(`Couldn't add singers: ${error.message}`);
  }
  return result;
}

async function loadLyrics(key, track) {
  const turn = ++search;
  let shown = null;
  const publish = (result) => {
    if (turn !== search || result === shown) return; // The song changed while we were searching.
    shown = result;
    lyrics = { key, ...result };
    broadcast('lyrics', lyrics);
  };
  if (cache.has(key)) return publish(cache.get(key));
  publish({ kind: 'loading' });
  // Players update title, artist and length one at a time; wait for them to settle.
  await wait(700);
  for (let attempt = 1; turn === search; attempt++) {
    let soFar = null;
    let patient = true; // Wait a little for the best version before settling for less.
    const timer = setTimeout(() => {
      patient = false;
      if (soFar) publish(soFar);
    }, 2000);
    try {
      const result = await findLyrics(track, (better) => {
        soFar = better;
        if (!patient) publish(better);
      });
      remember(cache, key, result, 60);
      return publish(result);
    } catch (error) {
      publish({ kind: 'error', message: error.message });
      if (attempt === 5) return;
      await wait(Math.max(attempt * 10000, blockedUntil - Date.now())); // The connection may come back.
    } finally {
      clearTimeout(timer);
    }
  }
}

// ---------- what Windows says is playing ----------

const coverKey = (s) => [s.app, s.title, s.artist].join('\n');

const IMAGE_TYPES = [
  ['image/png', /^\x89PNG/],
  ['image/jpeg', /^\xff\xd8\xff/],
  ['image/webp', /^RIFF....WEBP/s],
  ['image/bmp', /^BM/],
  ['image/gif', /^GIF8/],
];

function onCover(cover) {
  const body = Buffer.from(cover.data, 'base64');
  const type = IMAGE_TYPES.find(([, magic]) => magic.test(body.toString('latin1', 0, 16)))?.[0];
  if (!type) return;
  remember(covers, coverKey(cover), { id: createHash('sha1').update(body).digest('hex'), type, body }, 30);
}

function onReading({ sessions, cover }) {
  if (cover) return onCover(cover);
  const now = Date.now();
  const found = pickSession(sessions);
  if (found) seenAt = now;
  else if (now - seenAt < 2000) return; // Players vanish for a moment between songs.
  session = found;
  if (!session) {
    currentKey = null;
    search++;
    return publishState({ status: 'idle' });
  }
  const track = cleanTrack(session);
  const { positionMs, rate, driftMs } = tracker.update(session, now);
  if (Math.abs(driftMs) >= 250) console.log(`[drift] ${session.app}: ${driftMs} ms`);
  publishState({ status: 'ok', app: session.app, playing: session.playing, ...track, positionMs, rate, atMs: now, cover: covers.get(coverKey(session))?.id ?? null });

  const key = [track.title, track.artist, track.album, Math.round(track.durationMs / 1000)].join('|');
  if (key === currentKey) return;
  currentKey = key;
  loadLyrics(key, track);
}

/** Nothing moves while paused, so there's nothing to repeat. */
function publishState(next) {
  const { atMs: _, ...after } = next;
  const { atMs: __, ...before } = state;
  const same = !next.playing && JSON.stringify(after) === JSON.stringify(before);
  state = next;
  if (!same) broadcast('state', state);
}

function startReader() {
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file('reader.ps1'), '-ParentPid', String(process.pid)];
  const child = spawn('powershell.exe', args, { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  child.stdin.on('error', () => {}); // It may close while a button press is being sent.
  reader = child;
  createInterface({ input: child.stdout }).on('line', (line) => {
    try {
      onReading(JSON.parse(line));
    } catch (error) {
      console.error('Bad reading:', error.message);
    }
  });
  let over = false;
  const restart = (why) => {
    if (over) return;
    over = true;
    console.error(`Media reader stopped (${why}), restarting in 2 s`);
    session = null;
    publishState({ status: 'reader-down' });
    setTimeout(startReader, 2000);
  };
  child.on('exit', (code) => restart(`code ${code}`));
  child.on('error', (error) => restart(error.message));
}

// ---------- page ----------

createServer(async (req, res) => {
  res.on('error', () => {});
  // Only answer to our own address, so other websites can't read what you're playing.
  if (![`localhost:${PORT}`, `127.0.0.1:${PORT}`].includes(req.headers.host)) return res.writeHead(403).end();
  if (req.url === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    clients.add(res);
    req.on('close', () => clients.delete(res));
    send(res, 'state', state);
    if (lyrics.key) send(res, 'lyrics', lyrics);
  } else if (req.url.startsWith('/cover/')) {
    const cover = [...covers.values()].find((c) => c.id === req.url.slice('/cover/'.length));
    if (!cover) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': cover.type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'max-age=86400' }).end(cover.body);
  } else if (req.method === 'POST' && req.url.startsWith('/control/')) {
    // Other websites can send requests here too, but they can't fake where they come from.
    if (req.headers.origin !== `http://${req.headers.host}`) return res.writeHead(403).end();
    const [, command, ms] = /^\/control\/(?:(toggle|next|previous)|seek\/(\d{1,9}))$/.exec(req.url) ?? [];
    if (!(command || ms) || !session) return res.writeHead(400).end();
    const request = { command: command ?? 'seek', ms: Number(ms ?? 0), app: session.app, title: session.title };
    reader.stdin.write(`${JSON.stringify(request)}\n`);
    res.writeHead(204).end();
  } else if (req.url === '/') {
    const page = await readFile(file('index.html')).catch(() => null);
    if (!page) return res.writeHead(500).end('index.html is missing');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }).end(page);
  } else {
    res.writeHead(404).end();
  }
}).on('error', (error) => {
  console.error(error.code === 'EADDRINUSE' ? `Already running at http://localhost:${PORT}` : error.message);
  process.exit(1);
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Open http://localhost:${PORT}`);
  startReader();
  loadCollection();
});
