// Pure logic: no network, no Windows calls, so it can be tested on its own.
import { canBe, lend, sound, strange } from './letters.js';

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
const HELD_MS = 1000; // The longest a line's last word is guessed to be held.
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
    let next = words[i + 1]?.startMs;
    // Chinese and Japanese files can hold a whole phrase in one "word".
    const longest = isCjk(w.text) ? Math.max(LONGEST_WORD_MS, letters(w.text) * 700) : LONGEST_WORD_MS;
    if (!(w.endMs > w.startMs) && !isCjk(w.text)) {
      // Most files only say when a word starts. How long it's sung is guessed the way it comes out in files timed by hand:
      // a longer gap in a line is partly a breath, and a line's last word lasts about half the time until the next line,
      // a second at most. Before an ad-lib, it goes on until that starts.
      const gap = (next ?? nextLine) - w.startMs;
      if (next === undefined) next = lineEnd = w.startMs + Math.max(180, Math.min(gap * 0.55, HELD_MS));
      else if (!/^\s*[(（]/.test(words[i + 1].text)) next = w.startMs + Math.min(gap, Math.max(400, Math.min(gap * 0.7, 500 + gap * 0.5)));
    }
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
    // The line takes as long as its file says, whatever is guessed for its last word.
    const until = Math.min(end ?? next, words.at(-1).start_ms + LONGEST_WORD_MS);
    return splitAdlibs({ timeMs: line.start_ms, endMs: Math.max(timed.at(-1).endMs, until), text, words: timed });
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
export function addBreaks(all, durationMs) {
  const songEnd = durationMs > 0 ? durationMs : 0;
  // A video can end before the album does. What would come after that isn't sung.
  const heard = songEnd ? all.filter((line) => line.timeMs < songEnd - 300) : all;
  const lines = heard.some((line) => line.text) ? heard : all;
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
  const by = new Map(); // Which singer has a line; -1 for all of them.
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
    // A slip can put a word long before the one in front of it.
    const inOrder = (words) => words.map((word, i) => (i && word.startMs < words[i - 1].startMs && !(words[i + 1]?.startMs < words[i - 1].startMs) ? { ...word, startMs: words[i - 1].startMs } : word));
    const finish = (words) => timeWords(inOrder(words), words.at(-1).endMs, Infinity).flatMap(splitCharacters);
    const line = { timeMs: voice[0].startMs, text: textOf(voice), words: finish(voice) };
    if (main.length && back.length) line.back = { text: textOf(back), words: finish(back) };
    line.endMs = Math.max(line.words.at(-1).endMs, line.back?.words.at(-1).endMs ?? 0);
    by.set(line, singers.indexOf(singer));
    lines.push(line);
  }
  lines.sort((a, b) => a.timeMs - b.timeMs);
  // The one who's listed first is on the left. But when two share a song, that's whoever starts it.
  const starts = by.get(lines.find((line) => by.get(line) >= 0));
  const sung = lines.filter((line) => by.get(line) === starts).length;
  const left = sung >= lines.length * 0.4 ? starts % 2 : 0;
  for (const line of lines) if (by.get(line) >= 0 && by.get(line) % 2 !== left) line.right = true;
  return lines;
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

/** Rows of the collection's list of songs, one JSON object each, added to a Map of title -> [{ artists, albums, file }]. */
export function readCollection(rows, songs = new Map()) {
  for (const row of rows) {
    if (!row.trim()) continue;
    const { metadata, rawLyricFile } = JSON.parse(row);
    const about = Object.fromEntries(metadata);
    if (!/^[\w.-]+\.ttml$/.test(rawLyricFile)) continue;
    for (const title of new Set((about.musicName ?? []).map(norm))) {
      if (!title) continue;
      if (!songs.has(title)) songs.set(title, []);
      songs.get(title).unshift({ artists: about.artists ?? [], albums: about.album ?? [], file: rawLyricFile }); // Newest first.
    }
  }
  return songs;
}

/**
 * Files that may be a song with one of these names, the ones from the same album first: another release can start at
 * another moment. With `loosely`, titles are also tried without what's behind them, like "(From …)" or "- Remastered".
 */
export function inCollection(songs, names, loosely = true) {
  const found = names.flatMap(({ title, artist }) => {
    const shorter = loosely && !takes(norm(title)) ? [shorten(title), title.replace(/\s+[-–—]\s.*$/, '')] : []; // "Song (Live)" isn't "Song".
    return [...new Set([title, ...shorter].map(norm))].flatMap((name) => songs.get(name) ?? [])
      .filter((song) => song.artists.some((name) => isBy(name, artist)));
  });
  const album = norm(names[0].album ?? '');
  const isOn = (song) => album && song.albums.some((name) => norm(name) === album);
  return [...new Set([...found.filter(isOn), ...found].map((song) => song.file))];
}

const middle = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];

const known = new WeakMap();
/**
 * How each line begins, and when. The rest of it can be on the next line in another version. "Yeah" can be anywhere, so
 * that's left out. Chinese is written with either of two sets of characters, so few of those have to be the same.
 */
function beginnings(lines) {
  if (!known.has(lines)) {
    known.set(lines, lines.map(({ text, timeMs }) => {
      const sung = text.replace(/[(（][^)）]*[)）]/g, ' ');
      const words = norm(sung).split(' ');
      const all = words.join('');
      const sounds = sung.split(/\s+/).map(sound).join('');
      return {
        timeMs,
        words: isCjk(all) ? all.length > 3 && all.slice(0, 3) : words.length > 1 && words.slice(0, 3).join(' '),
        sounds: sounds.length > 3 && sounds.slice(0, 5),
      };
    }));
  }
  return known.get(lines);
}

/**
 * How two sets of lyrics for one song run next to each other: `late` is how much later the first is, `loose` how far
 * lines usually are from that, and `share` how much of the second has the same line there in the first. Null unless
 * enough lines agree, which rules out other versions of the song. In other letters or another spelling, words are the
 * same if they sound the same.
 */
export function alongside(lines, others) {
  const its = compared.get(lines) ?? compared.set(lines, new WeakMap()).get(lines);
  if (!its.has(others)) its.set(others, compare(lines, others, 'words') ?? compare(lines, others, 'sounds'));
  return its.get(others);
}

const compared = new WeakMap(); // A vote asks about the same two again and again.

function compare(lines, others, by) {
  // One can have twice as many lines, each half as long. Only the longer ones begin in both.
  const [mine, its] = [lines, others].map((list) => beginnings(list).filter((line) => line[by]));
  const [sung, more, sign] = its.length <= mine.length ? [its, mine, 1] : [mine, its, -1];
  const gaps = gapsBetween(sung, more, by).map((list) => list.map((gap) => -sign * gap));
  const { place } = densest(gaps.flat().sort((a, b) => a - b));
  const near = gaps.map((list) => list.filter((gap) => Math.abs(gap - place) <= PLACE_MS)).filter((list) => list.length).map(middle);
  const enough = Math.min(6, Math.max(3, more.length)); // Some songs have only a few lines. Then it takes all of them.
  if (near.length < enough || near.length < gaps.filter((list) => list.length).length * 0.7 || near.length < sung.length * 0.4) return null;
  const late = middle(near);
  const loose = middle(near.map((gap) => Math.abs(gap - late)));
  return loose <= 250 ? { late, loose, share: near.length / sung.length } : null;
}

const PLACE_MS = 500;

/** For each line, how much later it is than the ones that begin the same in the other version. A chorus has several. */
function gapsBetween(lines, others, by) {
  const starts = new Map();
  for (const line of others) if (line[by]) starts.set(line[by], [...(starts.get(line[by]) ?? []), line.timeMs]);
  return lines.map((line) => (starts.get(line[by]) ?? []).map((ms) => line.timeMs - ms));
}

/** A line that's sung again is also far from itself, so this looks for where most of them agree. The gaps come in order. */
function densest(gaps) {
  let count = 0;
  let place = 0;
  for (let to = 0, from = 0; to < gaps.length; to++) {
    while (gaps[to] - gaps[from] > PLACE_MS) from++;
    if (to - from < count) continue;
    count = to - from + 1;
    place = gaps[(from + to) >> 1];
  }
  return { place, count };
}

const STEP_MS = 3000; // How much closer lines have to be together before another step is worth it.
const PAUSE_MS = 1200; // The same between two versions that are known to be good, when the song just goes on later.

/**
 * Where the lines of a song are in a video that has something in between, or leaves something out: for each line how much
 * later it is than in `others`. That only changes in a few steps. `loose` is how far they usually are from that, `share`
 * how many follow it, and `everywhere` whether a single distance comes back in the beginning, the middle and the end.
 * `onward` is what a step costs that doesn't go back in the song.
 */
export function stepsBetween(lines, others, onward = STEP_MS) {
  const gaps = ['words', 'sounds'].map((by) => gapsBetween(beginnings(lines), beginnings(others), by))
    .reduce((a, b) => (b.filter((list) => list.length).length > a.filter((list) => list.length).length ? b : a));
  const known = gaps.filter((list) => list.length).length;
  if (known < 6) return null;
  const places = [];
  for (let rest = gaps.flat().sort((a, b) => a - b); places.length < 8; ) {
    const { place, count } = densest(rest);
    if (count < 4) break;
    places.push(place);
    rest = rest.filter((gap) => Math.abs(gap - place) > PLACE_MS);
  }
  if (!places.length) return { known: known / gaps.length, share: 0, everywhere: null };
  const nearest = (list, place) => list.reduce((a, b) => (Math.abs(b - place) < Math.abs(a - place) ? b : a), Infinity);
  const far = (list, place) => {
    const off = Math.abs(nearest(list, place) - place);
    return off <= PLACE_MS ? off / 2 : PLACE_MS;
  };

  // The cheapest way through, line by line: far from a place costs, and so does going to another one.
  let costs = places.map(() => 0);
  const ways = gaps.map((list, line) => {
    const passed = line && lines[line].timeMs - lines[line - 1].timeMs + PLACE_MS;
    const to = places.map((place, i) => places.map((from, k) => costs[k] + (k === i ? 0 : place - from < passed ? onward : STEP_MS)));
    const way = to.map((all) => all.indexOf(Math.min(...all)));
    costs = way.map((from, i) => to[i][from] + far(list, places[i]));
    return way;
  });
  let i = costs.indexOf(Math.min(...costs));
  const steps = [];
  for (let line = gaps.length - 1; line >= 0; line--) {
    steps[line] = i;
    i = ways[line][i];
  }
  const its = gaps.map((list, line) => nearest(list, places[steps[line]])).map((gap, line) => (Math.abs(gap - places[steps[line]]) <= PLACE_MS ? gap : null));
  const exact = places.map((_, step) => middle(its.filter((gap, line) => gap !== null && steps[line] === step)));
  const near = its.map((gap, line) => gap !== null && Math.abs(gap - exact[steps[line]]));

  const third = (list) => [0, 1, 2].map((n) => list.slice(Math.floor((n * list.length) / 3), Math.floor(((n + 1) * list.length) / 3)));
  const lasting = places.map((place) => {
    const hits = gaps.filter((list) => list.length).map((list) => far(list, place) < PLACE_MS);
    const [least, all] = [Math.min(...third(hits).map((part) => part.filter(Boolean).length / part.length)), hits.filter(Boolean).length / known];
    return { place, least, all };
  }).filter(({ least, all }) => least >= 0.2 && all >= 0.35).reduce((a, b) => (a && a.all >= b.all ? a : b), null);
  return {
    late: steps.map((step) => exact[step]),
    follows: near.map((gap) => gap !== false),
    loose: middle(near.filter((gap) => gap !== false)),
    share: near.filter((gap) => gap !== false).length / known,
    known: known / gaps.length,
    everywhere: lasting && middle(gaps.map((list) => nearest(list, lasting.place)).filter((gap) => Math.abs(gap - lasting.place) <= PLACE_MS)),
  };
}

/** Move lyrics earlier by `ms`. */
export function shift(lines, ms) {
  const move = (x) => Math.max(0, x - ms);
  const words = (list) => list.map((w) => ({ ...w, startMs: move(w.startMs), endMs: move(w.endMs) }));
  return lines.map((l) => ({
    ...l,
    timeMs: move(l.timeMs),
    ...(l.endMs !== undefined && { endMs: move(l.endMs) }),
    ...(l.words && { words: words(l.words) }),
    ...(l.back && { back: { ...l.back, words: words(l.back.words) } }),
  }));
}

// What's said about a video: "Official Music Video", "Full Song", "8K Video Song". One word like "Song" can be a song's name.
const REMARK = String.raw`(?:off?ici?[ae]l|full|title|song|clip|music|vertical|animated|remastered|lyric(?:s|al)?|letra|video|audio|visuali[sz]er|m\/?v|u?hd|hq|[248]k(?:\/[248]k)?)\b`;
const REMARKS = String.raw`(?:${REMARK}(?:\s+${REMARK})+|(?:lyric(?:s|al)?|letra|video|audio|visuali[sz]er|m\/?v|u?hd|hq|[248]k)\b)`;
const REMARKS_FIRST = new RegExp(String.raw`^\s*${REMARKS}\s*[:|]+\s*`, 'i');
const REMARKS_LAST = new RegExp(String.raw`(?:[\s.,:~]+${REMARK}(?:\s+${REMARK})+|\s*[-–—]\s*${REMARKS})(?=\s*(?:[|│:]|$))`, 'gi');

/** Tidy up what players report so it matches how lyrics databases name tracks. */
export function cleanTrack({ title, artist, album, durationMs }) {
  let t = title.trim();
  const topic = /\s+-\s+Topic$/i.test(artist.trim()); // YouTube's own upload of an album.
  let a = artist.trim().replace(/\s+-\s+Topic$|(?<=\S)\s+Official(\s+(Artist\s+)?Channel)?$/i, '');
  let al = album.trim();

  // Apple Music for Windows can put "Artist — Album" in the artist field.
  const dash = a.indexOf(' — ');
  if (dash > 0) {
    al ||= a.slice(dash + 3).trim();
    a = a.slice(0, dash).trim();
  }

  t = t
    // "Song (Official Video) Singer": what comes behind it is something else.
    .replace(/\s*[([][^)\]]*\b(?:official|lyrics?|audio|video|visuali[sz]er|hd|[48]k)\b[^)\]]*[)\]](?=\s*([\p{L}\p{N}]+)?)/giu, (all, next, at) => (at && next && !/^(ft|feat|featuring|by|with|x|prod)$/i.test(next) ? ' | ' : ''))
    .replace(/\s*[([](feat|ft|featuring)\b[^)\]]*[)\]]/gi, '')
    .trim();
  if (!al) { // Music apps have the right names already.
    t = t.replace(REMARKS_FIRST, '').replace(REMARKS_LAST, '').replace(/\s*(?:[|│]\s*)+$/, '').replace(/\s*[|│]\s*[|│]\s*/g, ' | ').replace(/\s+/g, ' ').trim();
  }

  // YouTube channels run the name together: "KendrickLamarVEVO", "EminemMusic". The title often spells it out.
  const together = /^(\S{3,}?)(VEVO|TV|Official|Music)$/.exec(a)?.[1];
  if (together) {
    a = together.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2');
    const [first] = t.split(/\s+[-–—]\s+/);
    if (first !== t && norm(first).replaceAll(' ', '') === norm(a).replaceAll(' ', '')) a = first;
  }

  // Ordinary YouTube uploads are often titled "Artist - Song".
  const prefix = `${a.toLowerCase()} - `;
  if (a && t.toLowerCase().startsWith(prefix)) t = t.slice(prefix.length).trim();

  return { title: t || title.trim(), artist: a, album: al, durationMs, ...(topic && { topic }) };
}

// Additions that don't change the recording. "Live", "Remix" or "Taylor's Version" do, so they stay.
const EXTRA = /^(with|w\/|from|prod|remaster|\d{4} remaster|radio edit|explicit|clean|bonus|deluxe|mono|stereo|single version|album version|original (mix|version|motion)|soundtrack|ost)\b|remaster(ed)?( \d{4})?$/i;

/** The song's bare title and first artist, or null if that's what it already has. */
function bare(track) {
  const [first] = track.title.split(/\s+[|｜]\s+/);
  const title = (norm(first) === norm(track.artist) ? track.title : first)
    .replace(/\s*[([]([^)\]]*)[)\]]/g, (all, inside) => (EXTRA.test(inside.trim()) ? '' : all))
    .replace(/\s+[-–—]\s+([^-–—]+)$/, (all, rest) => (EXTRA.test(rest.trim()) ? '' : all))
    .trim();
  const artist = track.artist.split(/\s*(?:,|;|\/|&|•|·|\s[x×]\s|\s(?:feat|ft)\.?\s)\s*/i)[0].trim();
  if (!title || !artist || (title === track.title && artist === track.artist)) return null;
  return { ...track, title, artist, album: '', bare: true };
}

// ---------- the titles of videos: "Artist - Song ft. Guest (Lyrics) 🎶", "ARTIST 'Song' Official MV", "Song | Artist | Film" ----------

const PICTURES = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}]+/gu;
const BESIDE = /\s*(?:[|│ǀㅣ।]+|\/\/)\s*|\s+(?:[•·~/]|ll)\s+|\/\s+/;
const DASH = /\s+[-–—‒―]+\s*|\s*[–—‒―]+\s+|-\s+/;
const QUOTED = /^(.*?)\s*(?:"([^"]+)"|“([^”]+)”|‘([^’]+)’|「([^」]+)」|『([^』]+)』|(?:^|\s)'([^']+)'(?![\p{L}\p{N}]))/u;
// In brackets, this means another recording. Anything else there is about the video.
const TAKE = /\b(live|remix|mix|acoustic|unplugged|cover|karaoke|instrumental|a ?cap+ell?a|slowed|sped|speed|reverb|nightcore|demo|reprise|edit|extended|version|ver|duet|part|pt)\b/i;
const ABOUT = new RegExp(String.raw`(?:^|[\s.,:~–—-]+)${REMARKS}[\s.,:~–—-]*$`, 'i');
const ABOUT_BETWEEN = new RegExp(String.raw`\s*[([{【](?:${REMARKS}|song)[)\]}】]\s*(?=[\p{L}\p{N}])(?!(?:ft|feat|featuring|by)\b)|\s+(?:${REMARK}(?:\s+${REMARK})+|lyrics)\s+(?!${REMARK})(?=[\p{L}\p{N}])`, 'giu');

/** A name without what's said about the video, who else sings, and #tags. */
function plainName(s) {
  let name = s.replace(/\s*[([{【〔<]([^)\]}】〕>]*)[)\]}】〕>]/g, (all, inside) => (TAKE.test(inside) && !/^\s*from\b/i.test(inside) ? all : ' ')).replace(/(^|\s)#\S+/g, ' ').replace(/(^|\s)(ft|feat|featuring)\b\.?\s.*?(?=\s[-–—‒―]|[–—‒―]\s|-\s|$)/i, ' '); // In "Artist ft. Guest - Song", only the guest.
  for (let about; (about = ABOUT.exec(name)) && letters(name.slice(0, about.index)); ) name = name.slice(0, about.index); // "Audio" can be a song's name.
  return name.replace(/\s+/g, ' ').replace(/^[\s.,:~@–—-]+|[\s,:~–—-]+$/g, '');
}

/** What the song and its artist may be called, likeliest first: [title, artist]. */
function readTitle(title, channel) {
  const text = title.normalize('NFKC').replace(PICTURES, ' ').replace(REMARKS_FIRST, '').replace(ABOUT_BETWEEN, ' | ');
  const parts = text.split(BESIDE).filter((part) => letters(part) && ABOUT.exec(plainName(part))?.index !== 0);
  const out = [];
  const add = (song, artist) => {
    const pair = [plainName(song ?? ''), plainName((artist ?? '').replace(/[([{【].*?[)\]}】]/g, ' '))];
    if (letters(pair[0]) && letters(pair[1])) out.push(pair);
  };
  const dashed = parts.map((part) => plainName(part)).findIndex((part) => DASH.test(part)); // The first part that isn't one name.
  if (dashed === 0 || dashed === 1) {
    const [first, second] = parts[dashed].trim().split(DASH);
    const quoted = QUOTED.exec(second);
    add(quoted && !quoted[1] ? quoted.slice(2).find(Boolean) : second, first);
    add(first, second);
  }
  for (const part of parts.slice(0, 2)) {
    const quoted = QUOTED.exec(part);
    if (quoted) add(quoted.slice(2).find(Boolean), quoted[1].split(DASH)[0] || part.slice(quoted[0].length));
  }
  // "Singer: Song", "Film: Song | Actors | Composer | Singer", "Song: Singer | Film"
  const [, before, sign, after] = /^(.+?)(:\s+|\s+by\s+)(.+)$/i.exec(parts[0] ?? '') ?? [];
  const songs = !sign ? [parts[0]] : sign.includes(':') ? [after, before] : [before];
  if (sign) add(songs[0], songs[0] === after ? before : after);
  if (songs[1]) add(before, after);
  if (!out.length || sign || dashed > 0) for (const other of parts.slice(1, 4)) { // Which one is the artist?
    add(songs[0], other);
    if (!sign && dashed <= 0) add(other, songs[0]);
  }
  if (!out.length) add(/(\S)-(\S)/.test(text) ? text.slice(text.indexOf('-') + 1) : '', text.slice(0, text.indexOf('-')));
  out.sort((a, b) => isBy(b[1], channel) - isBy(a[1], channel)); // On a singer's own channel it's clear which one that is.
  add(parts[0], channel);
  return out;
}

/** Searches to try, in order: the names as they are, without their additions, and what a video's title may mean. */
export function guesses(track) {
  const simpler = bare(track);
  const list = simpler ? [track, simpler] : [track];
  const known = new Set(list.map((g) => `${norm(g.title)}|${norm(g.artist)}`));
  for (const [title, artist] of readTitle(track.title, track.artist)) {
    const key = `${norm(title)}|${norm(artist)}`;
    if (known.has(key)) continue;
    known.add(key);
    list.push({ ...track, title, artist, album: '' });
  }
  return list;
}

/** A title up to the first bracket: "Song (No Rap Version)" may only be known as "Song". */
export const shorten = (title) => title.replace(/\s*[([].*$/, '');

const norm = (s) =>
  s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Whether these words are in the others, whole: "Band" isn't in "Husband". Chinese and Japanese don't put spaces between words. */
const inside = (a, b) => Boolean(a) && (isCjk(a) ? b.includes(a) : ` ${b} `.includes(` ${a} `));

const ARTISTS = /[,;/&•·+、]|\s(?:[x×]|feat|ft|featuring|with|and|vs)\b\.?\s/i;
export const firstArtist = (s) => s.split(ARTISTS).find((name) => norm(name))?.trim() ?? s;
const hasOneOf = (singers, text) => [singers, ...singers.split(ARTISTS)].some((name) => inside(norm(name), norm(text)));
/** Whether one of the singers in `a` is in `b`, or the other way round. */
const isBy = (a, b) => hasOneOf(a, b) || hasOneOf(b, a);

/**
 * Whether a row is a song that goes by one of these names. Many uploads are filed as "Artist - Song" under the uploader's
 * name. And a title can have everything a row says somewhere: "Film: Song | Actors | Composer | Singer".
 */
export function isSong(row, names) {
  const song = norm(plainName(row.trackName)) || norm(row.trackName);
  const all = `${norm(row.artistName)} ${norm(row.trackName)}`;
  const [said, album] = [norm(names[0].title), norm(plainName(row.albumName ?? ''))];
  if (inside(song, said) && (hasOneOf(row.artistName, said) || (album !== song && inside(album, said)))) return true;
  return names.some((name) => {
    const title = norm(name.title);
    if (!inside(title, song) && !inside(song, title)) return false;
    if (song !== title && !hasOneOf(name.artist, row.artistName) && hasOneOf(row.artistName, title)) return false; // "Singer - Song", read the wrong way round, fits all of their songs.
    return !name.artist || isBy(name.artist, all) || isBy(row.artistName, `${name.artist} ${title}`);
  });
}

const withoutBrackets = (title) => title.replace(/[([][^)\]]*([)\]]|$)/g, '');
const GUEST = /(?:^|[\s([])(?:ft|feat|featuring)\b\.?\s+([^()[\]|]+)/i;
const withoutGuests = (artist) => artist.replace(GUEST, ''); // Film songs can feature their actors.

/**
 * What a video's song is called and who sings it, once other versions say so too. Null if there's nothing to say: music
 * apps and albums have the right name already, and what's in brackets can matter.
 */
export function nameOf(rows, names) {
  const [track, ...others] = names;
  if (isAlbum(track, names)) return null;
  const known = [...rows].map((row) => ({ title: plainName(row.trackName), artist: row.artistName, row })).filter(({ title }) => norm(title));
  const most = (list, says) => list
    .map((name) => ({ ...name, by: known.filter((row) => says(name, row)).length }))
    .reduce((a, b) => (b.by > (a?.by ?? 0) ? b : a), null);

  // The way its title writes them. "Song - Singer" can be read the wrong way round too, and someone always has.
  const said = track.title.replace(PICTURES, ' ');
  const whole = [said, withoutBrackets(said)].map((title) => norm(plainName(title)));
  const read = most(others.filter((name) => !name.bare && !whole.includes(norm(name.title))),
    (name, row) => [name.title, shorten(name.title)].some((title) => norm(title) === norm(row.title)) && isBy(name.artist, firstArtist(withoutGuests(row.artist)))); // Who's named second only helped.
  // "Song - Film | Actors | Composer | Singer": the way most others write them. Not every title says who sings.
  const written = known.filter(({ title, row }) => !whole.includes(norm(title)) && inside(norm(title), norm(track.title)) && isSpoken(row, said));
  const alike = (name, row) => name.title === row.title && name.artist === row.artist;
  const filed = most(written.filter(({ artist }) => hasOneOf(withoutGuests(artist), track.title)), alike) ?? most(written.filter(({ row }) => isSong(row, names)), alike);
  if (read && read.by >= (filed?.by ?? 0)) {
    const guest = plainName(GUEST.exec(said)?.[1].split(DASH)[0] ?? '');
    return { title: read.title, artist: guest && !hasOneOf(guest, read.artist) ? `${read.artist}, ${guest}` : read.artist };
  }
  return filed && { title: filed.title, artist: filed.artist };
}

// These are other recordings, with other times.
const TAKES = {
  live: /\blive\b/, acoustic: /\b(acoustic|unplugged)\b/, slow: /\b(slowe?d|reverb)\b/, fast: /\b(sped|speed) up\b|\bnightcore\b/,
  other: /\b(demo|reprise|orchestral|piano|extended|lo ?fi|8d|commentary|interview|making of|behind the scenes|reaction|teaser|trailer|tutorial)\b/,
};
const takes = (title) => Object.keys(TAKES).filter((take) => TAKES[take].test(title)).join();
const LANGUAGE = /\b(english|japanese|korean|chinese|mandarin|spanish|french|german|italian|portuguese|hindi|tamil|telugu|malayalam|kannada|punjabi|bengali|arabic|turkish|russian|thai|indonesian)\b( ver)?/;

/** Whether a title says that nobody sings. Karaoke is for singing along, so that needs its lyrics. */
export const isInstrumental = (title) => /\binstrumental\b/i.test(title) && !/\bkaraoke\b/i.test(title);

/** Whether a row is in the language that a title names, if it does. Film songs come in many. */
function isSpoken(row, title) {
  // "Japanese version" is one of its own. In "Song (Hindi)" that may just be a remark.
  const [[, one, isOne], [, other, isOther]] = [row.trackName, title].map((s) => LANGUAGE.exec(norm(s)) ?? []);
  if (one && other ? one !== other : isOne || isOther) return false;
  const remarks = [...title.matchAll(/[-–—|([]\s*(\p{L}+)(?:\s+version)?\s*(?=[-–—|)\]]|$)/giu)];
  return remarks.every(([, remark]) => canBe(row.syncedLyrics ?? row.plainLyrics ?? '', remark));
}

/** Whether a row can be the recording that's playing, going by the titles. */
export function isTake(row, title, channel) {
  const [its, said] = [norm(row.trackName), norm(title)];
  if (takes(its) !== takes(said) || (/\bremix/.test(said) && !/\b(re)?mix|\bedit\b/.test(its)) || (isInstrumental(said) && !isInstrumental(its))) return false;
  if (!isSpoken(row, title)) return false;
  // Sped-up songs often get the original's lyrics with the original's times. Those go on after the end.
  if (TAKES.fast.test(said) && parseLrc(row.syncedLyrics ?? '').at(-1)?.timeMs > row.duration * 1000) return false;
  const [covers, wanted] = [its, said].map((s) => /\bcover\b/.test(s));
  return covers === wanted || (wanted && isBy(row.artistName, channel)); // Whoever covers a song files it under their own name.
}

const UNSAID = new Set('official officiel oficial music video videos audio lyric lyrics lyrical letra visualizer visualiser mv hd hq 4k 8k full song songs topic the a an and with x ft feat featuring prod by from vevo remaster remastered version'.split(' '));
const wordsOf = (s) => new Set(norm(s).split(' ').filter((word) => !UNSAID.has(word)));
const CHATTER = /\b(easy|color|colour|coded|english|eng|rom|han|translation|sub|subs|subtitles|new|latest)\b/g;
/** The words of a title that can be about the song: "BTS Butter Easy Lyrics" is known as "BTS Butter". */
export const gist = (title) => [...wordsOf(title)].join(' ').replace(CHATTER, '').replace(/\s+/g, ' ').trim();

const WORD_SYNC_GAP_MS = 1500;
const STRANGE_GAP_MS = 2000;
const UNREADABLE = 0.15; // Of the letters. A name or two is fine.
const MOST_GAP_MS = 4000;

/**
 * Choose the search result that is really this song: about as long, called the same, sung by the same people. Word
 * timings beat line timings, but only from a recording of nearly the same length: well-timed lines beat words from
 * another version.
 */
export function pickBest(rows, track, names = guesses(track)) {
  const title = track.said ?? track.title;
  const said = wordsOf(`${title} ${track.artist}`);
  const wanted = wordsOf(title);
  const gap = (r) => (track.durationMs > 0 ? Math.abs(r.duration * 1000 - track.durationMs) : 0);
  /** In milliseconds of length, so everything can be weighed together. */
  const off = (r) => {
    const its = wordsOf(`${r.trackName} ${r.artistName}`);
    const about = wordsOf(r.albumName ?? '');
    const odd = [...its].filter((word) => !said.has(word)).length + [...wanted].filter((word) => !its.has(word) && !about.has(word)).length;
    return gap(r) + odd * 500 + (r.hasWordSync ? 0 : r.syncedLyrics ? WORD_SYNC_GAP_MS : 1e6) + (strange(r.syncedLyrics ?? r.plainLyrics) > UNREADABLE ? STRANGE_GAP_MS : 0);
  };
  let best = null;
  let least = Infinity;
  for (const r of rows) {
    if (!(r.syncedLyrics || r.plainLyrics) || gap(r) > MOST_GAP_MS || !isTake(r, title, track.artist) || !isSong(r, names)) continue;
    const mine = off(r);
    if (mine >= least) continue;
    best = r;
    least = mine;
  }
  return best;
}

/** The words of a song when no version of it is about as long: without times, because they'd be wrong. */
export function pickText(rows, track, names = guesses(track)) {
  const titles = new Set(names.flatMap(({ title }) => [title, shorten(title), title.replace(/ song$/i, '')]).map(norm));
  const found = [...rows].filter((r) => r.plainLyrics && titles.has(norm(plainName(r.trackName))) && isSong(r, names));
  const row = found.find((r) => strange(r.plainLyrics) <= UNREADABLE) ?? found[0];
  return row ? { ...row, syncedLyrics: null, hasWordSync: false } : null;
}

const LOOSE_MS = 180; // Lines of two good versions are closer than this, once they start together.
const COPY_MS = 50; // And further apart than this. What's closer is the same file, with a few changes.
const CAMP_MS = 500; // Two people who time the same recording are closer than this. The rest is about another start of the song.
const OWN = 3; // How much more a version made for this very video says.
const MOST_VOTES = 8;

/** Every different timing in these rows. LRCLIB gives one file of word times to rows of several recordings, so a row's words can be off from its lines. */
async function timingsOf(rows) {
  const all = new Map();
  const add = async (row, text, read, byWord) => {
    if (!all.has(text)) {
      all.set(text, { lines: read(text), byWord, rows: [] });
      await breathe();
    }
    all.get(text).rows.push(row);
  };
  for (const row of rows) {
    if (row.syncedLyrics) await add(row, row.syncedLyrics, parseLrc, false);
    if (row.hasWordSync && row.lyricsfile) await add(row, row.lyricsfile.slice(row.lyricsfile.indexOf('\nlines:')), parseWordSync, true);
  }
  return [...all.values()].filter((timing) => timing.lines?.length);
}

/** Whether this is the album's own recording. YouTube has those too, under the bare name of the song. */
const isAlbum = (track, names) => Boolean(track.album || track.topic || (names.length === 1 && norm(track.said ?? '') === norm(track.title)));

/** Whether these lyrics end when the song does. An album's track can go on without singing; a video that does probably starts later too. */
export function isWhole(lines, track, names = guesses(track)) {
  const rest = track.durationMs - lines.at(-1).endMs;
  return !track.durationMs || (rest > -1000 && rest < (isAlbum(track, names) ? 60000 : 12000));
}

const SHOWS_WORDS = /\b(lyrics?|lyrical|letra|paroles|testo|audio|visuali[sz]er)\b|가사|歌詞|歌词/i;

/** How long most of these versions are, if at least two agree. */
function usualLength(rows) {
  const seconds = [...rows].filter((row) => row.syncedLyrics).map((row) => Math.round(row.duration));
  const count = (length) => seconds.filter((other) => Math.abs(other - length) <= 1).length;
  const usual = seconds.reduce((a, b) => (count(b) > count(a) ? b : a), 0);
  return count(usual) > 1 ? usual * 1000 : null;
}

/** Whether a video can have anything before the song. One that shows the lyrics plays the album's recording from the start. */
const isScene = (track, names) => !SHOWS_WORDS.test(track.said ?? track.title) && !isAlbum(track, names);

/** How long the song itself is, when nobody timed this very upload: what makes one with the lyrics longer comes after the song. */
export function songLength(rows, track, names = guesses(track)) {
  if (!track.durationMs || takes(norm(track.said ?? track.title)) || isScene(track, names)) return null;
  const usual = usualLength(rows);
  const more = track.durationMs - usual;
  return usual && more > -15000 && more < 60000 ? usual : null;
}

/**
 * SponsorBlock's marks of one video: the `parts` without music, in order, and how long the `credits` after them are. There
 * can be music while it says who made it, so that's only a part when it leads up to one.
 */
export function readMarks(marks) {
  const parts = [];
  let credits = 0;
  for (const { segment, category, votes } of [...marks].sort((a, b) => a.segment[0] - b.segment[0])) {
    const [from, to] = segment.map((s) => Math.round(s * 1000));
    const last = parts.at(-1);
    if (votes < 0) continue;
    if (category === 'outro') credits = Math.max(0, to - Math.max(from, last?.to ?? 0));
    else if (!last || from > last.to) parts.push({ from, to, votes, intro: category === 'intro' });
    else if (last.intro) Object.assign(last, { to: Math.max(last.to, to), votes, intro: category === 'intro' });
    else if (category !== 'intro') Object.assign(last, { to: Math.max(last.to, to), votes: Math.max(last.votes, votes) });
  }
  return { parts: parts.filter(({ intro }) => !intro).map(({ from, to, votes }) => ({ from, to, votes })), credits };
}

const isLong = (row, track) => Math.abs(row.duration * 1000 - track.durationMs) > MOST_GAP_MS; // Or short: anyway, not made for this video.

/** How long the song is in a video that has some `parts` without music, and `credits`. Null unless the rest of it is as long as the album's. */
export function songBetween(rows, track, parts, credits = 0) {
  const silent = parts.reduce((sum, { from, to }) => sum + to - from, 0);
  const album = usualLength(rows.filter((row) => isLong(row, track)));
  const room = Math.min(5000, silent / 2); // Someone may talk while it already plays.
  const left = track.durationMs - silent - album;
  if (!album || Math.min(Math.abs(left), Math.abs(left - credits)) > room || takes(norm(track.said ?? track.title))) return null; // It can go on during the credits, or not.
  // Most were made for a video of this length. Then a short silence can just as well be the album's own.
  return Math.abs(usualLength(rows) - track.durationMs) <= MOST_GAP_MS && !(parts[0].from < 1000 && parts[0].to > 5000) ? null : album;
}

const HEARD_MS = 150; // How much later than the song most people say that it starts.

/** Put lyrics around the parts of a video that have no music. */
export function spread(lines, parts) {
  let gone = 0;
  const stops = parts.map(({ from, to }) => {
    const stop = { at: from - gone, long: to - from - (from ? 0 : HEARD_MS) };
    gone += to - from;
    return stop;
  });
  const move = (ms, ends = 0) => stops.reduce((sum, { at, long }) => (ms >= at + ends ? sum + long : sum), ms);
  const words = (list) => list.map((word) => ({ ...word, startMs: move(word.startMs), endMs: move(word.endMs, 1) }));
  return lines.map((line) => ({
    ...line,
    timeMs: move(line.timeMs),
    ...(line.endMs !== undefined && { endMs: move(line.endMs, 1) }),
    ...(line.words && { words: words(line.words) }),
    ...(line.back && { back: { ...line.back, words: words(line.back.words) } }),
  }));
}

/** Whether one was made from the other: whoever times a song by themselves hardly ever hits the same moments. */
function isCopy(a, b) {
  const times = b.lines.map((line) => line.timeMs);
  let i = 0;
  const same = a.lines.filter(({ timeMs }) => {
    while (times[i] < timeMs - COPY_MS) i++;
    return Math.abs(times[i] - timeMs) <= COPY_MS;
  });
  return same.length > a.lines.length * 0.9;
}

/**
 * Which of the versions filed under a music video's length were made for it. A video can begin with a scene, and people
 * file the album's times there all the same. Nobody starts them half a minute later by accident, so whoever did that
 * listened to the video. Null if there's only the album's, for a video that's longer or much shorter: then they're hardly ever right.
 */
function madeFor(near, timings, rows, track, names) {
  const album = usualLength(rows.filter((row) => isLong(row, track)));
  const onlyEnds = track.durationMs < album && track.durationMs > album * 0.7; // Often the same until then. One that leaves out more starts elsewhere too.
  if (!album || !near.length || !isScene(track, names)) return near;
  if (Math.abs(usualLength(rows) - track.durationMs) <= MOST_GAP_MS) return near; // Most are of this length, so the others may be anything.
  const its = timings.filter((timing) => timing.rows.some((row) => Math.abs(row.duration * 1000 - album) <= 2000)).sort((a, b) => b.rows.length - a.rows.length);
  const others = timings.filter((timing) => its.includes(timing) || timing.rows.filter((row) => isLong(row, track)).length > 1);
  const late = new Map(near.map((timing) => {
    const all = its.filter((other) => other !== timing).slice(0, 5).map((other) => alongside(timing.lines, other.lines)?.late).filter((ms) => ms !== undefined);
    return [timing, all.length ? middle(all) : null];
  }));
  const isAlbums = (timing) => its.includes(timing) || timing.rows.filter((row) => isLong(row, track)).length > timing.rows.length / 2 || others.some((other) => other !== timing && isCopy(timing, other));
  const own = near.filter((timing) => Math.abs(late.get(timing) ?? 0) >= 1000 || !isAlbums(timing));
  if (onlyEnds) return own.some((timing) => Math.abs(late.get(timing) ?? 0) >= 1000) ? own : near; // Unless someone heard that it starts elsewhere.
  return own.length ? own : null;
}

/** Without the versions that sing where people heard no music: those were timed to something else. */
function withoutSilent(near, rows, track, parts) {
  const quiet = parts.filter(({ votes }) => votes > 0); // Someone else heard that too.
  const sings = ({ lines }) => lines.filter(({ text, timeMs }) => text && quiet.some(({ from, to }) => timeMs > from + 1000 && timeMs < to - 1500)).length > 1;
  const fine = near.filter((timing) => !sings(timing));
  return fine.length || Math.abs(usualLength(rows) - track.durationMs) > MOST_GAP_MS ? fine : near; // The whole song is there, so it's the part that's wrong.
}

/** The album's times, in a video that has some parts without music. They count as much as people agree on where it starts. */
async function inPieces(rows, track, names, byHand, { parts, credits }) {
  const song = { ...track, topic: true, durationMs: songBetween(rows, track, parts, credits) };
  const main = song.durationMs && pickBest(rows, song, names);
  const best = main?.syncedLyrics && await settle(main, rows, song, names, byHand);
  if (!best) return null;
  const { lines, row, ...kind } = best;
  const [{ from, to }] = parts;
  return { ...kind, lines: spread(lines, parts), rows: [row], near: true, meant: true, known: true, weight: from < 1000 && to > 1000 ? 1.5 : 0.3 };
}

/** Whether two people timed the same recording, each by themselves. */
function agree(a, b) {
  const its = a !== b && alongside(a.lines, b.lines);
  return Boolean(its) && its.loose >= COPY_MS && its.loose <= LOOSE_MS;
}

/** Whether at least this many of the others agree with one. */
async function isBacked(timing, others, enough) {
  let found = 0;
  for (const [i, other] of others.entries()) {
    if (agree(timing, other) && ++found === enough) return true;
    if (i % 5 === 4) await breathe();
  }
  return false;
}

/** Versions that are surely timed well, whatever their length: by hand, or the likeliest ones that two others agree with. */
async function wellTimed(everyone) {
  const found = [];
  for (const timing of [...everyone].sort((a, b) => Boolean(b.byHand) - Boolean(a.byHand) || b.byWord - a.byWord || b.rows.length - a.rows.length).slice(0, 12)) {
    if (timing.byHand || await isBacked(timing, everyone, 2)) found.push(timing);
    if (found.length === 3) break;
  }
  return found;
}

/** The lines of `good`, moved to where the lines of a video follow them. What's between two steps is left out, or `guessed` if there's only a pause. */
function along(good, lines, { late, follows }, durationMs, guessed) {
  const marks = lines.flatMap(({ timeMs }, i) => (follows[i] ? [{ at: timeMs - late[i], late: late[i] }] : [])).sort((a, b) => a.at - b.at);
  return good.flatMap((line) => {
    const after = marks.findIndex(({ at }) => at > line.timeMs + PLACE_MS);
    const [before, next] = [marks.at(after < 0 ? -1 : Math.max(0, after - 1)), marks.at(after)];
    const sure = line.timeMs - before.at <= PLACE_MS; // It's that very line.
    if (!sure && (before.late > next.late || (before.late < next.late && !guessed))) return [];
    const by = sure || line.timeMs - before.at <= next.at - line.timeMs ? before.late : next.late;
    return line.timeMs + by < 0 || line.timeMs + by > durationMs - 500 ? [] : shift([line], -by);
  });
}

/** The same, with the lines that only the video has. */
function follow(good, lines, steps, durationMs) {
  const { follows } = steps;
  const moved = along(good, lines, steps, durationMs);
  const alone = lines.filter(({ timeMs, text }, i) => text && !follows[i]
    && !moved.some((line) => line.timeMs > timeMs - PLACE_MS && line.timeMs < (lines[i + 1]?.timeMs ?? Infinity) - PLACE_MS)
    && !moved.some((line) => line.timeMs <= timeMs && line.endMs > timeMs + PLACE_MS));
  return [...moved, ...alone].sort((a, b) => a.timeMs - b.timeMs);
}

/**
 * What to show, from everything that was found. Copies of a song are timed differently and one alone is often wrong,
 * so they vote on where the words belong. Then the best version is moved there: one timed by hand if there is any,
 * or one with word times, even if it was made for a longer or shorter video, as long as its lines run alongside.
 * `byHand` has the collection's versions, `sure` if they're called exactly the same. `silent` has the `parts` of a video
 * without music, as { from, to, votes }, and how long its `credits` are. Null if nobody timed this video.
 */
export async function settle(main, rows, track, names = guesses(track), byHand = [], silent = { parts: [] }) {
  const gap = (row) => (track.durationMs > 0 ? Math.abs(row.duration * 1000 - track.durationMs) : 0);
  // What's filed under a video's own title or its uploader was timed to that very video.
  const [said, by] = [norm(track.said ?? track.title), norm(track.artist)];
  const isOwn = (row) => names[1] && !names[1].bare && (norm(row.trackName) === said || (!isBy(track.artist, names[1].artist) && [row.artistName, row.albumName ?? ''].some((name) => norm(name) === by)));
  const support = (votes) => votes.reduce((sum, vote) => sum + vote.weight, 0);
  const most = (camps) => camps.reduce((a, b) => (support(b.votes) > support(a.votes) ? b : a));
  const mean = (votes) => Math.round(votes.reduce((sum, vote) => sum + vote.late * vote.weight, 0) / support(votes));
  const next = (timings, base, loosest = LOOSE_MS) => timings.map((timing) => ({ ...timing, ...alongside(timing.lines, base.lines) })).filter((timing) => timing.late !== undefined && (timing.byHand || timing.loose <= loosest));

  const timings = (await timingsOf(rows)).map((timing) => {
    const gaps = timing.rows.map(gap);
    // Copies say little that's new, and another length may be another recording.
    const here = gaps.filter((far) => far <= 1500).length / gaps.length;
    const weight = timing.rows.length ** 0.25 * Math.exp(-Math.min(...gaps) / 1000) * (timing.rows.some(isOwn) ? 1 + (OWN - 1) * here : 1);
    return { ...timing, here, near: Math.min(...gaps) <= MOST_GAP_MS, meant: middle(gaps) < 15000 || gaps.filter((far) => far <= MOST_GAP_MS).length > gaps.length / 5, weight };
  });
  // Someone always files the album's version under the length of a video too. One copy of many wasn't made for it.
  const placed = silent.parts.length ? await inPieces(rows, track, names, byHand, silent) : null;
  const about = madeFor(withoutSilent(timings.filter((timing) => timing.near), rows, track, silent.parts), timings, rows, track, names) ?? [];
  const near = (about.some((timing) => timing.meant) ? about.filter((timing) => timing.meant) : about).sort((a, b) => b.weight - a.weight).slice(0, MOST_VOTES);
  if (placed) near.push(placed);
  if (!near.length) return null;
  const hands = placed ? [] : byHand.map(({ lines }) => ({ lines, byWord: true, byHand: true, weight: 1, rows: [main] })); // That has them already.

  // Whoever timed a song badly is alone with that, however often it was copied. Two who agree about its rhythm are right.
  const others = timings.filter((timing) => !near.includes(timing));
  const everyone = [...near, ...hands, ...others];
  for (const timing of near) timing.known ??= await isBacked(timing, everyone, 1);
  const models = near.every((timing) => timing.known) ? [] : await wellTimed(everyone);
  for (const timing of models.length ? near.filter((one) => !one.known) : []) {
    const fits = ({ known, share, loose }) => known * share - loose / 1000;
    for (const model of models) {
      const steps = { model, known: 0, share: 0, loose: 0, ...stepsBetween(timing.lines, model.lines) };
      if (!timing.steps || fits(steps) > fits(timing.steps)) timing.steps = steps;
      await breathe();
    }
    const { known, share, loose } = timing.steps;
    if (known > 0.6 && share > 0.7 && loose < 150) timing.known = true; // Another cut of the song, and timed well.
    else if (known > 0.4 && share < 0.3) Object.assign(timing, { weight: timing.weight * 0.02, stray: timing.here < 0.5 }); // It can be of a slower one, if it's filed as that.
    else timing.weight *= 0.25;
  }

  // Measure from the one that has the most company. One that drifts away from the song has none.
  const camps = [];
  for (const timing of near) {
    camps.push({ base: timing, votes: next([...near, ...hands], timing) });
    await breathe();
  }
  let { base, votes } = most(camps);
  if (!votes.length) return { lines: base.lines, byWord: base.byWord, row: base.rows[0] };
  // Even a badly timed version keeps coming back to where the song is in this video. A good one goes there.
  const onAlbum = isAlbum(track, names);
  const start = base.known || (onAlbum && byHand.length) ? null : votes.map(({ steps }) => steps).filter((steps) => typeof steps?.everywhere === 'number').reduce((a, b) => (a && a.share >= b.share ? a : b), null);
  if (base.stray && !start) return null;
  if (start) {
    base = start.model;
    votes = next(hands, base);
  }
  const around = (late, reach = CAMP_MS) => votes.filter((vote) => Math.abs(vote.late - late) <= reach);
  // People are early as often as late, so the middle of the biggest camp is closer than each of them.
  const camp = votes.length ? around(mean(most(votes.map((vote) => ({ votes: around(vote.late, 300) }))).votes)) : [];
  const place = start?.everywhere ?? (camp.length ? mean(camp) : 0);
  // Nobody sings before the video begins, so whoever says that was too early. Or the video leaves out the beginning.
  const there = ({ lines, late }) => {
    const [by, before] = [late - place, late - place - lines.find((line) => line.text).timeMs];
    return Math.abs(by) < 30 || (before > 0 && before < PAUSE_MS) ? lines : shift(lines.filter((line) => line.timeMs >= by), by);
  };
  // The same recording can be in pieces: a video stops in between, or leaves something out. Moving all of it by as much is wrong then.
  const fitted = async (timing) => {
    if (!base.known) return there(timing);
    const its = there({ ...base, late: 0 });
    const steps = stepsBetween(its, timing.lines, PAUSE_MS);
    await breathe();
    const astray = steps?.share > 0.65 ? steps.late.filter((ms, i) => steps.follows[i] && Math.abs(ms + timing.late - place) > PAUSE_MS).length : 0;
    return astray > 3 ? follow(timing.lines, its, steps, track.durationMs || Infinity) : there(timing);
  };

  // The collection's times are the best there are, and made for the album. They only move when several others agree that
  // the song starts at another moment: a video has something before it, or this is another release.
  const off = (vote) => Math.abs(vote.late - place);
  const hand = votes.filter((vote) => vote.byHand).reduce((a, b) => (a && off(b) > off(a) - 300 ? a : b), null); // The first is the likeliest.
  if (hand) {
    // One is enough if it can't be a mistake: nobody starts a good one seconds later by accident.
    const elsewhere = !onAlbum && base.known && off(hand) > 1500;
    const stays = !hand.near && !start && !elsewhere && (camp.length < 2 || off(hand) <= (onAlbum ? 1500 : CAMP_MS) || support(around(hand.late)) >= support(camp));
    return { lines: stays ? hand.lines : await fitted(hand), byWord: true, byHand: true, row: main };
  }
  const last = (lines) => lines.findLast((line) => line.text).timeMs;
  const same = onAlbum && camp.length < 3 && byHand.find(({ lines, sure }) => sure && isWhole(lines, track, names) && Math.abs(last(lines) - last(base.lines)) < 12000);
  if (same) return { lines: same.lines, byWord: true, byHand: true, row: main };
  // Other letters can be more or fewer, words can't. What's sung in the background isn't always there.
  const size = (lines) => lines.map(({ text }) => text.replace(/\([^)]*\)/g, ' ').trim()).reduce((sum, text) => sum + (isCjk(text) ? letters(text) : text.split(/\s+/).length), 0);
  const good = ({ near, late, weight, share, loose }) => (near ? 1000 - Math.abs(late - place) + weight : 100 * share - loose);
  const pick = (some, loosest) => next(some, base, loosest)
    .filter(({ lines }) => Math.abs(size(lines) / size(base.lines) - 1) < 0.25)
    .reduce((a, b) => (a && good(a) >= good(b) ? a : b), null);
  const chosen = pick([...near, ...others].filter((timing) => timing.byWord)) ?? { ...base, late: 0 };
  let best = { lines: await fitted(chosen), byWord: chosen.byWord, row: chosen.rows[0] };
  // Nobody timed the words of this video, but maybe of the album. It's the same recording, in pieces.
  let followed = null;
  if (!best.byWord && (base.known || start)) {
    let most = 0.65;
    for (const timing of [...hands, ...timings.filter((timing) => timing.byWord)].slice(0, 6)) {
      const steps = stepsBetween(best.lines, timing.lines);
      await breathe();
      if (!steps || steps.known <= 0.7 || steps.share <= most || steps.loose > 250) continue;
      const lines = follow(timing.lines, best.lines, steps, track.durationMs || Infinity);
      if (size(lines) < size(best.lines) * 0.8) continue;
      followed = { lines, byWord: true, row: timing.rows[0] };
      most = steps.share;
      if (timing.byHand) break;
    }
    best = followed ?? best;
  }
  const odd = ({ lines }) => strange(lines.map((line) => line.text).join(' '));
  // Letters the reader doesn't know are no use to them. If someone wrote it in others, take those, with the best times there are.
  const clear = odd(best) > UNREADABLE ? pick(timings.filter((timing) => odd(timing) <= UNREADABLE), 250) : null;
  if (!clear) return best;
  const steps = stepsBetween(best.lines, clear.lines, PAUSE_MS);
  const its = steps?.share > 0.65 && new Set(steps.late).size > 1 ? along(clear.lines, best.lines, steps, track.durationMs || Infinity, true) : there(clear);
  const lent = clear.byWord ? null : lend(best.lines, its)?.map((line) => (line.words ? splitAdlibs(line) : line));
  return { lines: lent ?? its, byWord: clear.byWord || (lent?.some((line) => line.words) ?? false), row: clear.rows[0] };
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
