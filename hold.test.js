import assert from 'node:assert/strict';
import { test } from 'node:test';
import { breakRows, heldLetter, stretch } from './hold.js';

/** "love" -> "lo~ve": a mark after the letter that's held. */
const sung = (text, lang) => text.split(' ').map((word) => {
  const at = heldLetter(word, lang);
  return [...word].map((c, i) => (i === at ? `${c}~` : c)).join('');
}).join(' ');

test('English words are held on the vowel people repeat when they write them', () => {
  assert.equal(sung('love you time baby say night away alone world'), 'lo~ve you~ ti~me baby~ sa~y ni~ght awa~y alo~ne wo~rld');
  assert.equal(sung('please dream heart yeah road voice they rain feel moon'), 'plea~se drea~m hea~rt yea~h ro~ad vo~ice the~y ra~in fee~l moo~n');
  assert.equal(sung('your around house me the she be people'), 'yo~ur aro~und ho~use me~ the~ she~ be~ pe~ople');
  assert.equal(sung('lie cried believe friend skies piece'), 'li~e cri~ed belie~ve frie~nd ski~es pie~ce');
  assert.equal(sung('eyes goodbye my fly rhythm yes buy'), 'ey~es goodby~e my~ fly~ rhy~thm ye~s buy~');
});

test('an e nobody sings is passed over', () => {
  assert.equal(sung('loved times wishes waited kisses here one'), 'lo~ved ti~mes wishe~s waite~d kisse~s he~re o~ne');
  assert.equal(sung('danse', 'fr'), 'da~nse');
  assert.equal(sung('amore', 'it'), 'amore~');
});

test('apostrophes, punctuation, capitals and brackets', () => {
  assert.equal(sung('I I’m don’t you’re ’cause (ooh) Oh, stay! "go"'), 'I~ I~’m do~n’t you~’re ’ca~use (oo~h) O~h, sta~y! "go~"');
  assert.equal(heldLetter('...'), -1);
  assert.equal(heldLetter('1999'), -1);
});

test('hums and shushes have no vowel to hold', () => {
  assert.equal(sung('mmm shh hmm'), 'mmm~ shh~ hmm~');
});

test('accents say which vowel is held; other alphabets work or are left alone', () => {
  assert.equal(sung('corazón mañana', 'es'), 'corazó~n mañana~');
  assert.equal(sung('небо', 'ru'), 'небо~');
  assert.equal(heldLetter('사랑', 'ko'), -1);
  assert.equal(heldLetter('夢', 'ja'), -1);
});

test('only what is really held gets longer, at the same rate in every song', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
  near(stretch(300, 4), 0);
  near(stretch(640, 4), 0);
  near(stretch(420, 1), 0);
  near(stretch(1640, 4), 1.6);
  near(stretch(3000, 3) - stretch(2000, 3), 1.6);
});

test('words go on as few rows as fit, and those are even', () => {
  const rows = (wide, room, gap = 10) => breakRows(wide, wide.map(() => gap), room).map((row) => row.map((i) => wide[i]));
  assert.deepEqual(rows([40, 30, 50], 140), [[40, 30, 50]]); // Fits exactly.
  assert.deepEqual(rows([40, 30, 50], 139), [[40, 30], [50]]);
  assert.deepEqual(rows([30, 30, 30, 30, 30], 180), [[30, 30, 30], [30, 30]]); // Not four and one.
  assert.deepEqual(rows([300, 40, 40], 200), [[300], [40, 40]]); // Longer than a row: alone on its own.
  assert.deepEqual(rows([50, 50, 50, 50], 100, 0), [[50, 50], [50, 50]]); // Without spaces, like Japanese.
  assert.deepEqual(rows([80], 100), [[80]]);
  assert.deepEqual(rows([], 100), []);
});
