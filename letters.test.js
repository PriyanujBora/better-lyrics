import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { canBe, lend, reads, sound, strange } from './letters.js';

reads(['en-IN']);
afterEach(() => reads(['en-IN']));

// An invented song, the way two people could have written it down.
const HINDI = ['कागज़ की नाव चली', 'सुबह सीढ़ियाँ उतरी', 'किसी ने कुछ न कहा', 'केतली गाने लगी', 'हर दीये के नीचे रात', 'सर्दी ने कोट पहना', 'चिट्ठियाँ फ़र्श पर थीं', 'किसी ने बत्ती छोड़ी'];
const LATIN = ['Kaagaz ki naav chali', 'Subah seedhiyan utri', 'Kisi ne kuchh na kaha', 'Ketli gaane lagi', 'Har diye ke neeche raat', 'Sardi ne coat pehna', 'Chitthiyan farsh par thin', 'Kisi ne batti chhodi'];
const lines = (texts, late = 0) => texts.map((text, i) => ({ timeMs: 10000 + i * 4000 + late, text }));
const timed = (texts) => lines(texts).map((line) => ({ ...line, words: line.text.split(' ').map((word, i, all) => ({ text: i < all.length - 1 ? `${word} ` : word, startMs: line.timeMs + i * 500, endMs: line.timeMs + i * 500 + 400 })) }));

test('a word sounds the same in every alphabet', () => {
  for (const same of [['mujhko', 'मुझको', 'ਮੁਝਕੋ', 'مجھکو', 'মুঝকো', 'ముఝకో'], ['rang', 'रंग', 'ਰੰਗ', 'رنگ'], ['mein', 'main', 'में', 'ਮੇਂ', 'میں'], ['phir', 'fir', 'फिर'], ['coat', 'कोट'], ['nahi', 'nahin', 'नहीं'], ['raam', 'ৰাম', 'রাম']]) {
    assert.deepEqual([...new Set(same.map(sound))].length, 1, same.map((word) => `${word} ${sound(word)}`).join(', '));
  }
  assert.notEqual(sound('dil'), sound('din'));
  assert.equal(sound('夢'), ''); // Nothing to go by.
});

test('strange letters are the ones that no language of the reader has', () => {
  const some = HINDI.join(' ');
  assert.deepEqual([strange(some), strange(LATIN.join(' ')), strange('夢 봄 мир')], [1, 0, 0]);
  assert.ok(strange(`${some} ${LATIN.join(' ')}`) > 0.2);
  reads(['en', 'hi']);
  assert.deepEqual([strange(some), strange('ਕਾਗਜ਼ ਕੀ ਨਾਵ')], [0, 1]);
  reads(['en-US@posix', '']); // Not languages, but some systems say so.
  assert.equal(strange(some), 1);
});

test('letters can rule a language out', () => {
  assert.ok(canBe(HINDI.join(' '), 'Hindi') && canBe(LATIN.join(' '), 'Hindi') && canBe(HINDI.join(' ')) && canBe(HINDI.join(' '), 'Live'));
  assert.ok(!canBe(HINDI.join(' '), 'Telugu'));
});

test('words are lent their times across alphabets', () => {
  const lent = lend(timed(HINDI), lines(LATIN, 250));
  assert.deepEqual(lent.map((line) => line.text), LATIN);
  assert.deepEqual(lent[4].words.map(({ text, startMs, endMs }) => [text, startMs, endMs]), [['Har ', 26000, 26400], ['diye ', 26500, 26900], ['ke ', 27000, 27400], ['neeche ', 27500, 27900], ['raat', 28000, 28400]]);
  assert.deepEqual([lent[4].timeMs, lent[4].endMs], [26000, 28400]);
  // One word there can be two here, and the other way round.
  const split = lend(timed(HINDI.with(0, 'मुझको कागज़ की नाव')), lines(LATIN.with(0, 'Mujh ko kaagaz kinaav')));
  assert.deepEqual(split[0].words.map(({ text }) => text), ['Mujh ', 'ko ', 'kaagaz ', 'kinaav']);
  assert.deepEqual(split[0].words.slice(0, 3).map(({ startMs, endMs }) => [startMs, endMs]), [[10000, 10267], [10267, 10400], [10500, 10900]]);
  // Someone wrote a line that the other one doesn't have.
  const more = lend(timed(HINDI), lines(LATIN.with(2, 'Something else entirely, my friend')));
  assert.deepEqual([more[2].words, more[2].timeMs, more[3].words.length], [undefined, 18000, 3]);
  assert.equal(lend(timed(HINDI), lines(['Paper boats go down', 'Morning takes the stairs', 'Nobody said a word'])), null); // Another song.
  // A video can have a line once more than the album, or once less.
  assert.deepEqual(lend(timed([...HINDI, HINDI[0]]), lines(LATIN)).slice(-2).map((line) => [line.text, line.timeMs]), [[LATIN[7], 38000], [LATIN[0], 42000]]);
  assert.deepEqual(lend(timed(HINDI), lines([...LATIN, LATIN[7]], 200)).slice(-2).map((line) => line.timeMs), [38000, 42200]);
});

test('lines stay in order when only some of them are lent a time', () => {
  const later = timed(HINDI).map((line, i) => (i === 3 ? { ...line, timeMs: 24400, words: line.words.map((word) => ({ ...word, startMs: word.startMs + 2400, endMs: word.endMs + 2400 })) } : line));
  const text = lines(LATIN.with(4, 'Something else entirely, my friend')).map((line, i) => (i === 4 ? { ...line, timeMs: 24000 } : line));
  assert.deepEqual(lend(later, text).slice(2, 6).map((line) => line.timeMs), [18000, 22000, 24000, 30000]);
});

test('without times for words, lines lend theirs', () => {
  const lent = lend(lines(HINDI), [...lines(LATIN, 220), { timeMs: 60000, text: '' }]);
  assert.deepEqual(lent, [...lines(LATIN), { timeMs: 60000, text: '' }]);
  // Someone put two lines in one.
  const joined = [`${LATIN[0]} ${LATIN[1]}`, ...LATIN.slice(2)].map((text, i) => ({ timeMs: 10000 + (i ? i + 1 : 0) * 4000 + 220, text }));
  assert.deepEqual(lend(lines(HINDI), joined).map((line) => line.timeMs), [10000, 18000, 22000, 26000, 30000, 34000, 38000]);
  // Or one in two: the second half keeps its own time.
  const halves = [{ timeMs: 10220, text: 'Kaagaz ki' }, { timeMs: 11500, text: 'naav chali' }, ...lines(LATIN, 220).slice(1)];
  assert.deepEqual(lend(lines(HINDI), halves).slice(0, 3).map((line) => line.timeMs), [10000, 11500, 14000]);
});
