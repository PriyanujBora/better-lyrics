// A word is as long as it's sung. Singers hold vowels, so that's the part that stretches: "looove".
// This decides which letter it is and how much longer it gets. The typeface (font/hold.py) does the stretching.

const LETTER_MS = 130; // About what a letter takes when nobody is holding it...
const SHORT_MS = 420;  // ...and no word this short is held.
const EM_PER_SECOND = 1.6;

/** How many ems longer a word of `letters` letters gets when it's sung for `ms`. */
export const stretch = (ms, letters) => Math.max(0, (ms - Math.max(SHORT_MS, letters * LETTER_MS + 120)) / 1000) * EM_PER_SECOND;

// Every letter here can be held in the typeface. A y at the start of a word isn't a vowel.
const VOWEL = /[aeiouyàáâãäåāăąæèéêëēĕėęěìíîïĩīĭįıòóôõöøōŏőœơùúûüũūŭůűųưýÿŷạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹаеёоыэюяї]/u;
const STRESSED = /[áéíóúàèìòù]/u; // Spanish, Italian and Portuguese write down which vowel is sung longest.
const HUM = /[mnhsr]/; // "Mmm" and "shh" have no vowel to hold.

const lastIndex = (letters, test) => letters.findLastIndex((c) => test.test(c));

/** Which letter of a word a singer holds, or -1. `lang` is a language code; English unless it's known. */
export function heldLetter(word, lang) {
  // Leave out what follows an apostrophe ("don't", "you're"), unless the word has only just started ("'cause", "l'amour").
  const all = [...word.toLowerCase()];
  const cut = all.findIndex((c, i) => /['’]/.test(c) && all.slice(0, i).some((v) => VOWEL.test(v)));
  const letters = cut < 0 ? all : all.slice(0, cut);
  while (letters.length && !/\p{L}/u.test(letters.at(-1))) letters.pop();
  const starts = letters.findIndex((c) => /\p{L}/u.test(c));
  if (starts < 0) return -1;

  const stressed = lastIndex(letters, STRESSED);
  if (stressed >= 0) return stressed;
  const isVowel = (i) => i >= starts && VOWEL.test(letters[i]) && !(letters[i] === 'y' && i === starts && letters.length > starts + 1);
  const lastVowel = (before) => { let i = before - 1; while (i >= starts && !isVowel(i)) i--; return i < starts ? -1 : i; };
  const groupStart = (i) => { while (isVowel(i - 1)) i--; return i; };

  let last = lastVowel(letters.length);
  if (last < 0) return lastIndex(letters, HUM);
  let first = groupStart(last);
  let after = letters.slice(last + 1).join('');
  const english = /^en|^$/.test(lang ?? '');

  // The e in "time", "times" and "loved" isn't sung.
  const before = letters[last - 1];
  const silent = letters[last] === 'e' && first === last && (after === '' || (english && ((after === 'd' && !/[td]/.test(before)) || (after === 's' && !/[sxzcgh]/.test(before)))));
  if (silent && (english || /^fr/.test(lang)) && lastVowel(last) >= 0) {
    last = lastVowel(last);
    first = groupStart(last);
    after = letters.slice(last + 1).join('');
  }
  if (!english || first === last) return last;

  // Two vowels together: hold the one people repeat when they write it out ("niiight", "pleaaase", "yooour").
  const pair = letters.slice(first, last + 1).join('');
  if (/ye$/.test(pair)) return last - 1; // "goodbyyye"
  if (pair === 'ou') return after ? first : last;
  if (pair === 'ie') return /^[drs]?$/.test(after) ? first : last;
  if (/^(ai|ay|au|ey|eo|oa|oe|oi|oy|ue|ui)$/.test(pair)) return first;
  if (pair.length > 2 && pair.endsWith('y')) return last - 1;
  return last;
}

/**
 * Split words that are `wide` pixels long, each with `gaps` before it, into as few rows as fit in `room`, and make those
 * as even as they can be. Browsers do this too (text-wrap: balance), but Safari goes by how long words were before they
 * grew, and then the last one falls off its row.
 */
export function breakRows(wide, gaps, room) {
  const fill = (most) => {
    const rows = [];
    let used = Infinity;
    wide.forEach((w, i) => {
      used += gaps[i] + w;
      if (used > most) {
        rows.push([]);
        used = w;
      }
      rows.at(-1).push(i);
    });
    return rows;
  };
  const fewest = fill(room).length;
  let low = 0, high = room;
  while (high - low > 1) {
    const middle = (low + high) / 2;
    if (fill(middle).length > fewest) low = middle;
    else high = middle;
  }
  return fill(high);
}

// ---------- on the page ----------

const make = (tag, className, text) => Object.assign(document.createElement(tag), { className, textContent: text });
const between = (x) => Math.min(1, Math.max(0, x));

/**
 * A word as an element. If it's held, the letter that stretches gets an <i> of its own. `longer` says by how
 * many ems, for words that should stretch by something else than how long they're sung.
 */
export function makeWord({ text, startMs, endMs, longer }, { lang, echo } = {}) {
  const word = text.trim().normalize('NFC');
  const letters = [...word];
  longer ??= stretch(endMs - startMs, letters.length);
  const at = longer > 0.1 ? heldLetter(word, lang) : -1;
  const el = make('span', `w${echo ? ' echo' : ''}`, at < 0 ? word : '');
  if (at < 0) return { el, startMs, endMs, longer: 0 };
  const vowel = make('i', '', letters[at]);
  el.append(letters.slice(0, at).join(''), vowel, letters.slice(at + 1).join(''));
  return { el, vowel, startMs, endMs, longer };
}

/** Stretch a word's vowel, in hundredths of an em. Whole ones are enough: at any size on a screen that's under a pixel. */
export function pull(part, amount) {
  const hold = Math.round(amount);
  if (part.hold !== hold) part.vowel.style.setProperty('--h', part.hold = hold);
}

/** How big a word is as it's written. Measure many words in one go: each reading after a change lays the page out again. */
export function measure(part) {
  const box = part.el.getBoundingClientRect();
  part.size = parseFloat(getComputedStyle(part.el).fontSize);
  part.width = box.width;
  part.reach = part.vowel ? part.vowel.getBoundingClientRect().right - box.left : 0; // Where the held letter ends.
  part.extra = 0;
  part.sung = undefined;
}

/** Runs evenly, but gets going and stops softly. `soft` is how much of it that takes at each end. */
function steady(x, soft) {
  const speed = 1 / (1 - soft);
  if (x < soft) return speed * x * x / (2 * soft);
  if (x > 1 - soft) return 1 - speed * (1 - x) ** 2 / (2 * soft);
  return speed * (x - soft / 2);
}

/**
 * Draw a word the way it is at `ms`. One edge of light crosses it at an even pace. When it gets to the end of the
 * held letter, it pushes that end along until the singer lets go. `still`: the word has its full length already.
 */
export function sing(part, ms, still) {
  const sung = between((ms - part.startMs) / Math.max(1, part.endMs - part.startMs));
  if (part.sung === sung) return;
  part.sung = sung;
  const { size, width, reach, extra } = part;
  const soft = size / 2; // How wide the edge is.
  const whole = width + extra + soft;
  let edge = sung * whole;
  let behind = soft; // While a letter is pulled, it's bright to its very end and the edge runs ahead of it.
  if (extra && !still) {
    const from = reach / whole, to = (reach + extra) / whole;
    const held = (part.endMs - part.startMs) * (to - from);
    const grown = extra * steady(between((sung - from) / (to - from)), Math.min(0.3, 160 / held));
    if (sung > from && sung < to) edge = reach + grown;
    behind = soft * (1 - Math.min(1, grown / soft));
    pull(part, grown / size * 100);
  }
  part.el.style.setProperty('--x', `${(edge - behind).toFixed(1)}px`);
}
