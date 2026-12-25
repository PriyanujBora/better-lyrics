// Pure logic: no network, no Windows calls, so it can be tested on its own.

/** "[01:02.50] text" -> [{ timeMs: 62500, text }], sorted. Handles repeated stamps and [offset:]. */
export function parseLrc(lrc) {
  const offset = Number(/\[offset:\s*([+-]?\d+)\s*\]/i.exec(lrc)?.[1] ?? 0);
  const lines = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const head = /^\s*((?:\[\d+:\d+(?:[.:]\d+)?\]\s*)+)(.*)$/.exec(raw);
    if (!head) continue;
    const text = head[2].replace(/<\d+:\d+(?:[.:]\d+)?>/g, '').trim();
    for (const [, m, s, f = '0'] of head[1].matchAll(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g)) {
      const ms = Number(m) * 60000 + Number(s) * 1000 + Number(`0.${f}`) * 1000;
      lines.push({ timeMs: Math.max(0, Math.round(ms - offset)), text });
    }
  }
  return lines.sort((a, b) => a.timeMs - b.timeMs);
}

const scalar = (v = '') => {
  if (v.startsWith('"')) return JSON.parse(v);
  if (v.startsWith("'")) return v.slice(1, -1).replaceAll("''", "'");
  return v;
};

/** The `lines:` part of a Lyricsfile. It's YAML, but only this fixed shape is understood. */
function readLines(yaml) {
  const rows = yaml.split(/\r?\n/);
  const start = rows.findIndex((r) => /^lines:\s*$/.test(r));
  if (start < 0) return null;
  const lines = [];
  let lineIndent = null;
  let section = '';
  let word = {};
  for (const row of rows.slice(start + 1)) {
    if (!row.trim()) continue;
    const m = /^( *)(- )?(\w+):(?: (.*))?$/.exec(row);
    if (!m) return null;
    const [, { length: indent }, dash, key, value] = m;
    if (!dash && indent === 0) break; // The next top-level section.
    lineIndent ??= indent;
    let target;
    if (dash && indent === lineIndent) {
      lines.push((target = { words: [] }));
      section = '';
    } else if (dash) {
      word = {};
      if (section === 'words') lines.at(-1).words.push(word);
      target = word;
    } else if (indent === lineIndent + 2) {
      target = lines.at(-1);
      if (value === undefined) section = key;
    } else {
      target = word;
    }
    if (key === 'text') target.text = scalar(value);
    if (key === 'start_ms' || key === 'end_ms') target[key] = Number(scalar(value));
  }
  return lines;
}

const LONGEST_WORD_MS = 3000;
const SHORTEST_WORD_MS = 80;
const BREAK_MS = 5000;

const clamp = (low, x, high) => Math.min(high, Math.max(low, x));
const letters = (s) => s.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
const CJK = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}`;
const isCjk = (s) => new RegExp(`[${CJK}]`, 'u').test(s);

/**
 * Give every word an end. Most files only say when words start. The last word of a line often has
 * no length at all, which would make it flash on, so it gets a natural length in the space it has.
 */
function timeWords(words, lineEnd, nextLine) {
  return words.map((w, i) => {
    const next = words[i + 1]?.startMs;
    // Chinese and Japanese files can hold a whole phrase in one "word".
    const longest = isCjk(w.text) ? Math.max(LONGEST_WORD_MS, letters(w.text) * 700) : LONGEST_WORD_MS;
    const end = Math.min(w.endMs > w.startMs ? w.endMs : (next ?? lineEnd), w.startMs + longest);
    if (next !== undefined || end - w.startMs >= 150) return { ...w, endMs: Math.max(end, w.startMs + SHORTEST_WORD_MS) };
    const natural = w.startMs + clamp(250, letters(w.text) * 70, 850);
    return { ...w, endMs: Math.max(Math.min(natural, nextLine), w.startMs + 180) };
  });
}

// One character, with the small kana and punctuation that belong to it.
const CHARACTERS = new RegExp(`[「『（(【《〈]*[${CJK}][ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮーｰ々、。，．！？!?,.」』）)】》〉…・\\s]*|[^${CJK}「『（【《〈]+|.`, 'gu');

/** Chinese and Japanese files often time a whole phrase as one word. Share its time out evenly. */
function splitCharacters(word) {
  const pieces = word.text.match(CHARACTERS) ?? [];
  if (pieces.length < 2 || !isCjk(word.text)) return [word];
  const weigh = (piece) => Math.max(1, letters(piece));
  const each = (word.endMs - word.startMs) / pieces.reduce((sum, piece) => sum + weigh(piece), 0);
  let at = word.startMs;
  return pieces.map((text) => {
    const startMs = Math.round(at);
    at += each * weigh(text);
    return { text, startMs, endMs: Math.round(at) };
  });
}

const textOf = (words) => words.map((w) => w.text).join('').trim();

/**
 * Ad-libs come in brackets. Ones that end a line become background vocals with their own timing;
 * ones in the middle stay where they are. A line that is nothing but an ad-lib stays a line.
 */
export function splitAdlibs(line) {
  let depth = 0;
  let from = line.words.length;
  line.words.forEach(({ text }, i) => {
    const inside = depth > 0 || /^\s*[(（]/.test(text);
    depth = Math.max(0, depth + (text.match(/[(（]/g)?.length ?? 0) - (text.match(/[)）]/g)?.length ?? 0));
    if (!inside) from = line.words.length;
    else if (from === line.words.length) from = i;
  });
  const main = line.words.slice(0, from);
  const back = line.words.slice(from);
  // "drop-(drop)" is one word in two pieces: leave it whole.
  if (!back.length || !letters(textOf(main)) || !/\s$/.test(main.at(-1).text)) return line;
  return { ...line, text: textOf(main), words: main, back: { text: textOf(back), words: back } };
}

/**
 * Lyricsfile -> [{ timeMs, endMs, text, words: [{ text, startMs, endMs }], back }], or null if it
 * has no usable word timings. A line whose words don't add up to its text keeps only its line timing.
 */
export function parseWordSync(yaml) {
  let lines;
  try {
    lines = readLines(yaml);
  } catch {
    return null;
  }
  if (!lines?.length || lines.some((l) => !Number.isFinite(l.start_ms))) return null;
  lines.sort((a, b) => a.start_ms - b.start_ms);

  const squash = (s) => s.replace(/\s+/g, '');
  const out = lines.map((line, i) => {
    const text = (line.text ?? '').trim();
    const next = lines[i + 1]?.start_ms ?? Infinity;
    const end = line.end_ms > line.start_ms ? line.end_ms : undefined;
    const { words } = line;
    const usable =
      words.length > 0 &&
      squash(words.map((w) => w.text ?? '').join('')) === squash(text) &&
      words.every((w, j) => Number.isFinite(w.start_ms) && (j === 0 || w.start_ms >= words[j - 1].start_ms));
    if (!usable) return { timeMs: line.start_ms, ...(end && { endMs: end }), text };
    // Some files leave the spaces out of the words themselves.
    const spaced = words.some((w) => /\s/.test(w.text)) || !/\s/.test(text);
    const timed = timeWords(
      words.map((w, j) => ({ text: spaced || j === words.length - 1 ? w.text : `${w.text} `, startMs: w.start_ms, endMs: w.end_ms })),
      end ?? next,
      next,
    ).flatMap(splitCharacters);
    return splitAdlibs({ timeMs: line.start_ms, endMs: timed.at(-1).endMs, text, words: timed });
  });
  return out.some((l) => l.words) ? out : null;
}

const SILENT_GAP_MS = 15000;
const LONGEST_LINE_MS = 8500;
const ONLY_NOTES = /^[\s♩♪♫♬🎵🎶*~.·-]*$/u;

/**
 * Mark the music parts. Word timings say when the singing stops. Line timings don't, but a gap of
 * 15 seconds always has music in it, and a line is hardly ever sung for longer than 8.5 seconds.
 */
export function addBreaks(lines, durationMs) {
  const songEnd = durationMs > 0 ? durationMs : 0;
  const out = [];
  let sungUntil = 0; // Lines can overlap, so the latest one to start isn't always the last to end.
  lines.forEach((line, i) => {
    const next = lines[i + 1]?.timeMs ?? songEnd;
    if (ONLY_NOTES.test(line.text)) {
      const from = Math.max(line.timeMs, sungUntil);
      const room = i === lines.length - 1 || from < next; // Someone may sing right through it.
      if (room && out.at(-1)?.text !== '') out.push({ timeMs: from, text: '' });
      return;
    }
    out.push(line);
    sungUntil = Math.max(sungUntil, line.endMs ?? line.timeMs);
    if (line.endMs) {
      if (next - sungUntil > BREAK_MS) out.push({ timeMs: sungUntil, text: '' });
    } else if (next - line.timeMs >= SILENT_GAP_MS) {
      out.push({ timeMs: line.timeMs + LONGEST_LINE_MS, text: '' });
    }
  });
  const last = out.at(-1);
  if (last?.text === '' && songEnd > last.timeMs) last.endMs = songEnd;
  return out;
}

/** The language decides which font draws Chinese and Japanese characters. */
export function languageOf(lines, named) {
  const text = lines.map((l) => l.text).join(' ');
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return 'ja';
  if (/\p{Script=Hangul}/u.test(text)) return 'ko';
  if (/\p{Script=Han}/u.test(text)) return /^zh/.test(named ?? '') ? named : 'zh';
  return /^[a-z]{2,3}(-\w+)*$/i.test(named ?? '') ? named : '';
}

// ---------- the AMLL collection: lyrics that also say who sings what ----------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (s) =>
  s.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : (ENTITIES[name] ?? all));

/** "1:02:03.5", "02:03.5" or "123.5s" -> milliseconds. */
const readTime = (s) => Math.round(s.replace(/s$/, '').split(':').reduce((sum, part) => sum * 60 + Number(part), 0) * 1000);

const attribute = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

/** Apple-style TTML -> the same lines as above, plus `right` on lines by the second singer. */
export function parseTtml(xml) {
  const agents = [...xml.matchAll(/<ttm:agent\b[^>]*>/g)].map(([tag]) => [attribute(tag, 'xml:id'), attribute(tag, 'type')]);
  const groups = new Set(agents.filter(([, type]) => type === 'group').map(([id]) => id));
  const singers = agents.map(([id]) => id).filter((id) => !groups.has(id));
  const lines = [];
  for (const [, tag, body] of xml.matchAll(/<p\b([^>]*)>([\s\S]*?)<\/p>/g)) {
    const main = [];
    const back = [];
    const open = [];
    for (const [, closes, span, text] of body.matchAll(/<(\/?)span\b([^>]*)>|([^<]+)/g)) {
      if (text === undefined) {
        if (closes) open.pop();
        else open.push(` ${span}`);
        continue;
      }
      const roles = open.map((o) => attribute(o, 'ttm:role'));
      if (roles.some((role) => role && role !== 'x-bg')) continue; // Translations and pronunciation.
      const into = roles.includes('x-bg') ? back : main;
      const begin = attribute(open.at(-1) ?? '', 'begin');
      if (begin && text.trim()) into.push({ text: unescape(text), startMs: readTime(begin), endMs: readTime(attribute(open.at(-1), 'end') ?? begin) });
      else if (into.length && !/\s$/.test(into.at(-1).text)) into.at(-1).text += ' ';
    }
    const voice = main.length ? main : back; // A line can be all background.
    if (!voice.length) continue;
    const singer = attribute(tag, 'ttm:agent');
    if (singer && !groups.has(singer) && !singers.includes(singer)) singers.push(singer);
    const finish = (words) => timeWords(words, words.at(-1).endMs, Infinity).flatMap(splitCharacters);
    const line = { timeMs: voice[0].startMs, text: textOf(voice), words: finish(voice) };
    if (main.length && back.length) line.back = { text: textOf(back), words: finish(back) };
    line.endMs = Math.max(line.words.at(-1).endMs, line.back?.words.at(-1).endMs ?? 0);
    if (singers.indexOf(singer) % 2 === 1) line.right = true;
    lines.push(line);
  }
  return lines.sort((a, b) => a.timeMs - b.timeMs);
}

/** Let the page draw in between, so nothing that's moving stops for long work. Timers would be too slow behind a floating window. */
export const breathe = () => new Promise((done) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {
    port1.close();
    done();
  };
  port2.postMessage(0);
});

/** Rows of the collection's list of songs, one JSON object each, added to a Map of title -> [{ artists, file }]. */
export function readCollection(rows, songs = new Map()) {
  for (const row of rows) {
    if (!row.trim()) continue;
    const { metadata, rawLyricFile } = JSON.parse(row);
    const about = Object.fromEntries(metadata);
    if (!/^[\w.-]+\.ttml$/.test(rawLyricFile)) continue;
    for (const title of new Set((about.musicName ?? []).map(norm))) {
      if (!title) continue;
      if (!songs.has(title)) songs.set(title, []);
      songs.get(title).unshift({ artists: about.artists ?? [], file: rawLyricFile }); // Newest first.
    }
  }
  return songs;
}

/** Files that may be this song. Titles are also tried without "(From …)" or "- Remastered". */
export function inCollection(songs, { title, artist }) {
  const names = new Set([title, title.replace(/\s*[([].*$/, ''), title.replace(/\s+[-–—]\s.*$/, '')].map(norm));
  const found = [...names].flatMap((name) => songs.get(name) ?? []);
  return [...new Set(found.filter((song) => song.artists.some((name) => overlaps(name, artist))).map((song) => song.file))];
}

/**
 * Two sets of lyrics for what should be one song: how much later is the first than the second?
 * Returns null unless enough lines agree, which rules out other versions of the song.
 */
export function timeBetween(lines, others) {
  const key = (text) => norm(text.replace(/[(（][^)）]*[)）]/g, ' '));
  const sung = others.filter((l) => key(l.text).includes(' '));
  const gaps = [];
  for (const other of sung) {
    const same = lines.filter((l) => key(l.text) === key(other.text)).map((l) => l.timeMs - other.timeMs);
    if (same.length) gaps.push(same.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a)));
  }
  const middle = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
  if (gaps.length < 6 || gaps.length < sung.length * 0.4) return null;
  const gap = middle(gaps);
  return Math.abs(gap) <= 3000 && middle(gaps.map((g) => Math.abs(g - gap))) <= 250 ? gap : null;
}

/** Move lyrics earlier by `ms`. */
export function shift(lines, ms) {
  const move = (x) => Math.max(0, x - ms);
  const words = (list) => list.map((w) => ({ ...w, startMs: move(w.startMs), endMs: move(w.endMs) }));
  return lines.map((l) => ({
    ...l,
    timeMs: move(l.timeMs),
    endMs: move(l.endMs),
    words: words(l.words),
    ...(l.back && { back: { ...l.back, words: words(l.back.words) } }),
  }));
}

/** Tidy up what players report so it matches how lyrics databases name tracks. */
export function cleanTrack({ title, artist, album, durationMs }) {
  let t = title.trim();
  let a = artist.trim().replace(/\s+-\s+Topic$/i, '');
  let al = album.trim();

  // Apple Music for Windows can put "Artist — Album" in the artist field.
  const dash = a.indexOf(' — ');
  if (dash > 0) {
    al ||= a.slice(dash + 3).trim();
    a = a.slice(0, dash).trim();
  }

  t = t
    .replace(/\s*[([][^)\]]*\b(official|lyrics?|audio|video|visuali[sz]er|hd|4k)\b[^)\]]*[)\]]/gi, '')
    .replace(/\s*[([](feat|ft|featuring)\b[^)\]]*[)\]]/gi, '')
    .trim();

  // Labels' YouTube channels run the name together: "KendrickLamarVEVO". The title often spells it out.
  if (/\wVEVO$/.test(a)) {
    a = a.slice(0, -4);
    const [first] = t.split(/\s+[-–—]\s+/);
    if (first !== t && norm(first).replaceAll(' ', '') === norm(a).replaceAll(' ', '')) a = first;
  }

  // Ordinary YouTube uploads are often titled "Artist - Song".
  const prefix = `${a.toLowerCase()} - `;
  if (a && t.toLowerCase().startsWith(prefix)) t = t.slice(prefix.length).trim();

  return { title: t || title.trim(), artist: a, album: al, durationMs };
}

// Additions that don't change the recording. "Live", "Remix" or "Taylor's Version" do, so they stay.
const EXTRA = /^(with|w\/|from|prod|remaster|\d{4} remaster|radio edit|explicit|clean|bonus|deluxe|mono|stereo|single version|album version|original (mix|version|motion)|soundtrack|ost)\b|remaster(ed)?( \d{4})?$/i;

/** The song's bare title and first artist, or null if that's what it already has. */
function bare(track) {
  const title = track.title
    .split(/\s+[|｜]\s+/)[0]
    .replace(/\s*[([]([^)\]]*)[)\]]/g, (all, inside) => (EXTRA.test(inside.trim()) ? '' : all))
    .replace(/\s+[-–—]\s+([^-–—]+)$/, (all, rest) => (EXTRA.test(rest.trim()) ? '' : all))
    .trim();
  const artist = track.artist.split(/\s*(?:,|;|\/|&|•|·|\s[x×]\s|\s(?:feat|ft)\.?\s)\s*/i)[0].trim();
  if (!title || !artist || (title === track.title && artist === track.artist)) return null;
  return { ...track, title, artist, album: '', bare: true };
}

/**
 * Searches to try, in order. On ordinary YouTube videos the channel isn't always the artist,
 * so a title like "Artist - Song | Film" is also tried split up, both ways round.
 */
export function guesses(track) {
  const simpler = bare(track);
  const list = simpler ? [track, simpler] : [track];
  const [head] = track.title.split(/\s+[|｜]\s+/);
  const parts = head.split(/\s+[-–—]\s+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const [first, second] = parts;
    list.push({ ...track, artist: first, title: second, album: '' }, { ...track, artist: second, title: first, album: '' });
  } else if (head !== track.title && !simpler) {
    list.push({ ...track, title: head });
  }
  return list;
}

const norm = (s) =>
  s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const overlaps = (a, b) => {
  const [x, y] = [norm(a), norm(b)];
  return Boolean(x && y) && (x.includes(y) || y.includes(x));
};

/** Some uploads are filed as "Artist - Song (Official Video)" under the uploader's name. */
const namesArtist = (r, artist) =>
  overlaps(r.artistName, artist) || ` ${norm(r.trackName)} `.includes(` ${norm(artist)} `);

const WORD_SYNC_GAP_MS = 1500;

/**
 * Choose the search result that is really this song. Word timings beat line timings, but only
 * from a recording of nearly the same length: well-timed lines beat words from another version.
 */
export function pickBest(results, track) {
  const gap = (r) => (track.durationMs > 0 ? Math.abs(r.duration * 1000 - track.durationMs) : 0);
  const tier = (r) => (r.hasWordSync && gap(r) <= WORD_SYNC_GAP_MS ? 2 : r.syncedLyrics ? 1 : 0);
  return (
    results
      .filter((r) => r.syncedLyrics || r.plainLyrics)
      .filter((r) => overlaps(r.trackName, track.title))
      .filter((r) => !track.artist || namesArtist(r, track.artist))
      .filter((r) => gap(r) <= 4000)
      .sort((x, y) => tier(y) - tier(x) || gap(x) - gap(y))[0] ?? null
  );
}

/** Anything playing beats anything paused; then music apps, then browsers, then everything else. */
export function pickSession(sessions) {
  const score = ({ app, playing }) =>
    (playing ? 4 : 0) +
    (/spotify|apple.?music|youtube.?music/i.test(app) ? 2 : /chrome|edge|firefox|brave|opera|vivaldi/i.test(app) ? 1 : 0);
  return sessions.filter((s) => s.title).sort((a, b) => score(b) - score(a))[0] ?? null;
}

const YEAR_2000 = 946684800000;

/**
 * Apps only report their position now and then, so we run our own clock in between.
 * Each new report is compared with that clock: the difference is how far the lyrics had drifted.
 */
export class PositionTracker {
  #key = null;
  #raw = null;
  #anchor = null;

  update(s, now) {
    const key = [s.app, s.title, s.artist].join('\n');
    const raw = [s.positionMs, s.updatedMs, s.playing, s.rate].join();
    let driftMs = null;

    if (key !== this.#key || raw !== this.#raw?.id) {
      const stampOk = s.updatedMs > YEAR_2000 && s.updatedMs <= now + 1000;
      const anchor = {
        positionMs: s.positionMs,
        atMs: s.playing && stampOk ? Math.min(s.updatedMs, now) : now,
        rate: s.playing ? s.rate : 0,
      };
      const sameSong = key === this.#key;
      const steady = sameSong && s.playing && this.#raw.playing;
      const newReport = sameSong && (s.positionMs !== this.#raw.positionMs || s.updatedMs !== this.#raw.updatedMs);
      if (steady && newReport) driftMs = Math.round(at(anchor, now) - at(this.#anchor, now));
      this.#anchor = anchor;
      this.#key = key;
      this.#raw = { id: raw, playing: s.playing, positionMs: s.positionMs, updatedMs: s.updatedMs };
    }

    const end = s.durationMs > 0 ? s.durationMs : Infinity;
    return { positionMs: Math.min(end, Math.max(0, at(this.#anchor, now))), rate: this.#anchor.rate, driftMs };
  }
}

const at = (anchor, now) => anchor.positionMs + (now - anchor.atMs) * anchor.rate;

/** A YouTube or YouTube Music link -> { video, list }, or null if it isn't one. */
export function parseLink(text) {
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(text.trim()) ? text.trim() : `https://${text.trim()}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m|music)\./, '');
  if (!['youtube.com', 'youtu.be', 'youtube-nocookie.com'].includes(host)) return null;
  const path = url.pathname.split('/').filter(Boolean);
  const video = host === 'youtu.be' ? path[0] : /^(shorts|embed|live|v)$/.test(path[0]) ? path[1] : url.searchParams.get('v');
  const list = url.searchParams.get('list');
  const link = {
    ...(/^[\w-]{11}$/.test(video ?? '') && { video }),
    // "Radio" mixes (RD…) and private lists (WL, LM, LL) don't work outside YouTube.
    ...(/^(PL|OL|UU|FL)[\w-]+$/.test(list ?? '') && { list }),
  };
  return link.video || link.list ? link : null;
}
