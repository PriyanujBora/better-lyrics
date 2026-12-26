// Songs in more than one alphabet. Hindi, Punjabi and Urdu lyrics come in their own letters and in Latin ones, often from
// different people. Their words sound the same, so all versions can be compared, and one can lend another its times.

// Every Indian script has the same letters in the same order, 128 apart in Unicode. This is how the consonants sound, from
// "ka" to "ha". In Latin letters people write them in many ways ("dil", "dhil"), so what sounds nearly the same is the same.
const INDIAN = 'kkkknssssnttttnttttnnppppm-rrlll-sss-';
const SAME = { k: 'kgqخغقکكگ', s: 'sczjxثجچذزژسشصضظ', t: 'tdتٹدڈط', p: 'pbfبپف', n: 'nنںੰ', m: 'mم', r: 'rرڑੜৰ', l: 'lل' };
const SOUNDS = new Map(Object.entries(SAME).flatMap(([sound, letters]) => [...letters].map((letter) => [letter, sound])));

function soundOf(letter) {
  const code = letter.charCodeAt(0);
  if (SOUNDS.has(letter) || code < 0x900 || code > 0xd7f) return SOUNDS.get(letter) ?? '';
  const place = code % 128;
  if (place === 1 || place === 2) return 'n'; // The dot and the moon: "main" is written "me" with a dot.
  return place === 0x43 ? 'r' : (INDIAN[place - 0x15] ?? '').replace('-', '');
}

/** What a word sounds like: "msk" for "मुझको", "مجھکو" and "mujhko" alike. Vowels, h, v and y are written or left out as people like. */
export const sound = (word) => [...word.toLowerCase().replace(/c(?![ehiy])/g, 'k').normalize('NFKD')].map(soundOf).join('').replace(/(.)\1+/g, '$1').replace(/(?<=.)n$/, '');

const SCRIPTS = ['Deva', 'Beng', 'Guru', 'Gujr', 'Orya', 'Taml', 'Telu', 'Knda', 'Mlym', 'Arab'];

/** Finds the letters above that none of someone's languages are written in. */
function unknownTo(languages) {
  const known = languages.map((language) => {
    try {
      return new Intl.Locale(language).maximize().script;
    } catch {
      return ''; // Some systems report things that aren't languages.
    }
  });
  return new RegExp(`[${SCRIPTS.filter((script) => !known.includes(script)).map((script) => `\\p{Script=${script}}`).join('')}]`, 'gu');
}

let unknown = null;
/** Which languages the reader knows. The page asks the browser; tests say it themselves. */
export const reads = (languages) => { unknown = unknownTo(languages); };

/** How much of a text the reader can't read, from 0 to 1. Latin letters are for everyone, because the page is in English. */
export function strange(text) {
  if (!unknown) reads(globalThis.navigator?.languages ?? []);
  const some = text.slice(0, 1500);
  return (some.match(unknown)?.length ?? 0) / (some.match(/[\p{L}\p{M}]/gu)?.length || 1);
}

const WRITTEN = { hindi: 'Deva', marathi: 'Deva', nepali: 'Deva', bengali: 'Beng', assamese: 'Beng', punjabi: 'Guru', gujarati: 'Gujr', tamil: 'Taml', telugu: 'Telu', kannada: 'Knda', malayalam: 'Mlym' };

/** Whether a text can be in a language like "Hindi", going by its letters. Any of these can be written in Latin ones. */
export function canBe(text, language = '') {
  const script = WRITTEN[language.toLowerCase()];
  if (!script) return true;
  const some = text.slice(0, 1500);
  const count = (scripts) => some.match(new RegExp(`[${scripts.map((one) => `\\p{Script=${one}}`).join('')}]`, 'gu'))?.length ?? 0;
  return count(SCRIPTS) <= 2 * count([script]) + 20;
}

/** Whole words, from a list in which one can be in several pieces. */
function whole(pieces) {
  const words = [];
  let open = null;
  for (const { text, startMs, endMs } of pieces) {
    if (open) Object.assign(open, { text: open.text + text, endMs: Math.max(open.endMs, endMs) });
    else words.push(open = { text, startMs, endMs });
    if (/\s$/.test(text)) open = null;
  }
  return words.map((word) => ({ ...word, sound: sound(word.text) }));
}

const NEAR_MS = 2500; // A chorus comes back, so a word only counts for the one that's sung around then.
const SLOW_MS = 1500; // Few words take longer. A line before a break isn't sung at the end of it.

/** 3 for the same word, 1 for nearly, -1 for another one. */
function alike(a, b) {
  if (a === b) return a ? 3 : 1;
  if (!a || !b) return -1;
  return a.includes(b) || b.includes(a) || (a.length > 2 && a.slice(0, 2) === b.slice(0, 2)) ? 1 : -1;
}

/**
 * Which of the words in `sung` each one in `said` is, or -1. Both are in order, so this looks for the best way through.
 * When a line comes again and again and one has it more often, the ones that are closest in time belong together.
 */
function pair(sung, said) {
  const wide = said.length + 1;
  const score = new Int32Array((sung.length + 1) * wide);
  for (let j = 1; j < wide; j++) score[j] = -10 * j;
  const fits = (i, j) => {
    const { startMs } = sung[i - 1];
    const { from, to, sound: its } = said[j - 1];
    const off = Math.max(from - startMs, startMs - to, 0);
    return off > NEAR_MS ? -90 : 10 * alike(sung[i - 1].sound, its) - Math.round((10 * off) / NEAR_MS);
  };
  for (let i = 1; i <= sung.length; i++) {
    score[i * wide] = -10 * i;
    for (let j = 1; j < wide; j++) {
      const at = i * wide + j;
      score[at] = Math.max(score[at - wide - 1] + fits(i, j), score[at - wide] - 10, score[at - 1] - 10);
    }
  }
  const pairs = new Array(said.length).fill(-1);
  for (let i = sung.length, j = said.length; i > 0 && j > 0; ) {
    const at = i * wide + j;
    if (score[at] === score[at - wide - 1] + fits(i, j)) pairs[--j] = --i;
    else if (score[at] === score[at - 1] - 10) j--;
    else i--;
  }
  return pairs;
}

/** The words of a line with their times. If only the line has one, that's when its first word is sung, and the others follow somehow. */
const sungIn = ({ text, timeMs, words, back }) => (words
  ? [...whole(words), ...whole(back?.words ?? [])]
  : text.split(/\s+/).map((word, i) => ({ sound: sound(word), startMs: timeMs + i * 300, guessed: true, first: !i })));

/** What a whole line sounds like. */
const spoken = ({ text }) => text.split(/\s+/).map(sound).join(' ').trim();

/**
 * The lines of `text`, with the times that `timed` has for each word: "raatan" is sung when "ਰਾਤਾਂ" is. If that has none for
 * words, its lines lend theirs. A line that hardly matches keeps its own time. Null if that goes for much of the song.
 */
export function lend(timed, text) {
  const sung = timed.filter((line) => line.text).flatMap(sungIn);
  const lines = text.filter((line) => line.text);
  const said = lines.flatMap(({ text: all, timeMs }, i) => all.match(/\S+\s*/g).map((word, k) => ({ line: i, text: word, sound: sound(word), from: timeMs, to: Math.min(timeMs + k * SLOW_MS, lines[i + 1]?.timeMs ?? Infinity) })));
  if (!sung.length || !said.length) return null;
  const pairs = pair(sung, said);
  const matches = (j) => pairs[j] >= 0 && alike(sung[pairs[j]].sound, said[j].sound) > 0;
  if (said.filter((_, j) => matches(j)).length < said.length * 0.7) return null;

  let from = 0;
  const lent = lines.map((line, i) => {
    const to = said.findIndex((word, j) => j >= from && word.line !== i);
    const mine = said.slice(from, to < 0 ? said.length : to).map((word, k) => ({ ...word, at: pairs[from + k], fits: matches(from + k) }));
    from += mine.length;
    if (mine.filter((word) => word.fits).length < mine.length / 2) return { timeMs: line.timeMs, text: line.text };
    if (mine.some((word) => sung[word.at]?.guessed)) return { timeMs: mine[0].fits && sung[mine[0].at].first ? sung[mine[0].at].startMs : line.timeMs, text: line.text };
    // Words with no partner share the time of the one next to them: "mujh ko" is sung as "mujhko".
    const groups = [];
    for (const word of mine) {
      if (word.at >= 0 && groups.at(-1)?.at === undefined && groups.length) Object.assign(groups.at(-1), { at: word.at }).words.push(word);
      else if (word.at >= 0 || !groups.length) groups.push({ at: word.at >= 0 ? word.at : undefined, words: [word] });
      else groups.at(-1).words.push(word);
    }
    const words = groups.flatMap(({ at, words: some }) => {
      const { startMs, endMs } = sung[at];
      const weigh = (word) => Math.max(1, word.text.trim().length);
      const each = (endMs - startMs) / some.reduce((sum, word) => sum + weigh(word), 0);
      let now = startMs;
      return some.map((word) => {
        const start = Math.round(now);
        now += each * weigh(word);
        return { text: word.text, startMs: start, endMs: Math.round(now) };
      });
    });
    return { timeMs: words[0].startMs, endMs: Math.max(...words.map((word) => word.endMs)), text: line.text, words };
  });
  // Some move and some don't, but they stay in order.
  for (let i = 0; i + 1 < lent.length; ) {
    if (lent[i].timeMs <= lent[i + 1].timeMs) {
      i++;
      continue;
    }
    const moved = lent[i].timeMs === lines[i].timeMs ? i + 1 : i;
    lent[moved] = { timeMs: lines[moved].timeMs, text: lines[moved].text };
    i = Math.max(0, moved - 1);
  }
  // A video can have a line once more than the album. If it's one of these, it's clear how that's written.
  const written = new Map(lines.map((line) => [spoken(line), line.text]));
  const again = timed.filter((line) => line.text && written.has(spoken(line)) && !lent.some(({ timeMs, endMs = 0 }) => Math.abs(timeMs - line.timeMs) < NEAR_MS || (timeMs < line.timeMs && endMs > line.timeMs)))
    .map((line) => (line.words && lend([line], [{ timeMs: line.timeMs, text: written.get(spoken(line)) }])?.[0]) || { timeMs: line.timeMs, text: written.get(spoken(line)) });
  // Without times for words, an empty line is all that says where the singing stops.
  const rests = lent.some((line) => line.words) ? [] : text.filter((line) => !line.text);
  return [...lent, ...again, ...rests].sort((a, b) => a.timeMs - b.timeMs);
}
