import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PositionTracker, addBreaks, alongside, cleanTrack, gist, guesses, inCollection, isInstrumental, isWhole, languageOf, nameOf, parseLink, parseLrc, parseTtml, parseWordSync, pickBest,
  pickSession, pickText, readCollection, readMarks, settle, shift, songLength, splitAdlibs, spread, stepsBetween,
} from './lib.js';
import { reads } from './letters.js';

reads(['en-IN']); // Whatever this computer is set to.

test('parseLrc reads stamps, repeats, offset and skips tags', () => {
  assert.deepEqual(parseLrc('[ar:Someone]\n[00:10.50] two\n[00:01.5][01:00.123]one\nno stamp'), [
    { timeMs: 1500, text: 'one' },
    { timeMs: 10500, text: 'two' },
    { timeMs: 60123, text: 'one' },
  ]);
  assert.equal(parseLrc('[offset:+500]\n[00:02.00]x')[0].timeMs, 1500);
  assert.equal(parseLrc('[00:02.00]<00:02.00>a <00:02.50>b')[0].text, 'a b');
});

const lyricsfile = (lines) => `version: '1.0'\nmetadata:\n  title: T\nlines:\n${lines.join('\n')}\nplain: |-\n  anything`;
/** "word@start-end" or "word@start" -> a word of a Lyricsfile. */
const words = (...list) => list.flatMap((w) => {
  const [, text, start, end] = /^(.*)@(\d+)(?:-(\d+))?$/.exec(w);
  return [`  - text: '${text}'`, `    start_ms: ${start}`, ...(end ? [`    end_ms: ${end}`] : [])];
});
const brief = (list) => list.map((w) => `${w.text}@${w.startMs}-${w.endMs}`).join('|');

test('parseWordSync reads words, quoting and missing spaces', () => {
  const out = parseWordSync(lyricsfile([
    "- text: 'Don''t go'", '  start_ms: 1000', '  end_ms: 3000', '  words:', ...words("Don''t @1000", 'go@1800'),
    '- text: "Say \\"hi\\" now"', '  start_ms: 9000', '  end_ms: 20000', '  words:', ...words('Say@9000', '"hi"@9500', 'now@9900'),
    '- text: no words', '  start_ms: 20000',
  ]));
  assert.deepEqual(out.map((l) => [l.timeMs, l.endMs, l.text]), [[1000, 3000, "Don't go"], [9000, 12900, 'Say "hi" now'], [20000, undefined, 'no words']]); // A line takes as long as its file says.
  assert.equal(brief(out[0].words), "Don't @1000-1560|go@1800-2800");
  assert.equal(brief(out[1].words), 'Say @9000-9400|"hi" @9500-9900|now@9900-10900');
});

test('a word with no end is sung as long as words timed by hand usually are', () => {
  const last = (nextLine) => parseWordSync(lyricsfile([
    '- text: oh yeah', '  start_ms: 1000', '  end_ms: 1500', '  words:', ...words('oh @1000', 'yeah@1500'),
    '- text: x', `  start_ms: ${nextLine}`,
  ]))[0].words[1].endMs;
  assert.equal(last(5000), 2500); // The last of a line: about half the time until the next one, a second at most.
  assert.equal(last(1700), 1680);
  assert.equal(last(1510), 1680); // Never so short that it flashes.
  // In a line, a longer gap is partly a breath. Before an ad-lib, the word goes on until it.
  const [line] = parseWordSync(lyricsfile(['- text: a b c (d)', '  start_ms: 0', '  words:', ...words('a @0', 'b @300', 'c @1300', '(d)@2300'), '- text: x', '  start_ms: 9000']));
  assert.deepEqual([...line.words, ...line.back.words].map((w) => w.endMs - w.startMs), [300, 700, 1000, 1000]);
});

test('Chinese and Japanese phrases are timed character by character', () => {
  const [line] = parseWordSync(lyricsfile(['- text: 夢ならば、', '  start_ms: 0', '  end_ms: 2800', '  words:', ...words('夢ならば、@0')]));
  assert.equal(brief(line.words), '夢@0-700|な@700-1400|ら@1400-2100|ば、@2100-2800');
  const [small] = parseWordSync(lyricsfile(['- text: ちょっと', '  start_ms: 0', '  end_ms: 2000', '  words:', ...words('ちょっと@0')]));
  assert.deepEqual(small.words.map((w) => w.text), ['ちょっ', 'と']);
});

test('ad-libs at the end of a line become background vocals', () => {
  const split = (...list) => {
    const { text, back } = splitAdlibs({ words: list.map((t) => ({ text: t })), text: list.join('') });
    return [text, back?.text];
  };
  assert.deepEqual(split('Go ', '(yeah)'), ['Go', '(yeah)']);
  assert.deepEqual(split('Go ', '(oh ', 'yeah) ', '(hey),'), ['Go', '(oh yeah) (hey),']);
  assert.deepEqual(split('Rain ', '(drip), ', 'drop ', '(top)'), ['Rain (drip), drop', '(top)']);
  assert.deepEqual(split('Rain ', '(drip) ', 'drop'), ['Rain (drip) drop', undefined]); // In the middle: stays there.
  assert.deepEqual(split('(only ', 'this)'), ['(only this)', undefined]);
  assert.deepEqual(split('drop-', '(drop)'), ['drop-(drop)', undefined]); // Half a word.
});

test('parseWordSync gives up cleanly on anything unexpected', () => {
  assert.equal(parseWordSync("version: '1.0'"), null);
  assert.equal(parseWordSync('lines:\n- {text: hi, start_ms: 1}'), null);
  assert.equal(parseWordSync('lines:\n- text: hi\n  start_ms: 1'), null);
  assert.equal(parseWordSync('lines:\n- text: hi\n  start_ms: 1\n  words:\n  - text: other\n    start_ms: 1'), null);
});

test('nameOf says what a song is called the way its title does, once that is known to be right', () => {
  const of = (title, rows, artist = 'Uploader', more = {}) => {
    const name = nameOf(rows.map(([trackName, artistName]) => ({ trackName, artistName })), guesses({ title, artist, album: '', durationMs: 1, ...more }));
    return name && `${name.title} / ${name.artist}`;
  };
  assert.equal(of('The BAND, Guest - Song (Lyrics)', [['Song', 'The Band feat. Guest']]), 'Song / The BAND, Guest');
  assert.equal(of('Song - Band [4K]', [['SONG', 'Band']]), 'Song / Band'); // The other way round.
  assert.equal(of('Band - Song (Lyrics)', [['Band - Song (Lyrics)', 'Uploader'], ['Song', 'Band']]), 'Song / Band');
  assert.equal(of('Band - Song (Lyrics)', [['Something', 'Else']]), null); // Nobody knows it, so it could be anything.
  assert.equal(of('Song', [['Song', 'Band']], 'Band'), null); // That's what it says already.
  assert.equal(of('Song (with Guest)', [['Song', 'Band']], 'Band'), null);
  assert.equal(of('Song (Japanese)', [['Song', 'Band']], 'Band'), null); // What's in brackets can matter.
  assert.equal(of('Song - Remark', [['Song', 'Band']], 'Band', { album: 'Record' }), null); // A music app knows best.
  assert.equal(of('Song - Band (Lyrics)', [['Band', 'Song'], ['Song', 'Band'], ['Song', 'Band']]), 'Song / Band'); // Someone always has it the wrong way round.
  assert.equal(of('Band - Song ft. Guest (Lyrics) 🎶', [['Song', 'Band']]), 'Song / Band, Guest');
  assert.equal(of('Band & Guest - Song ft. Guest', [['Song', 'Band']]), 'Song / Band & Guest');
  assert.equal(of('Band - Song (Short Version)', [['Song', 'Band']]), 'Song (Short Version) / Band');
  assert.equal(of('Song - Film | Actor, Actress | Composer | Singer', [['Song', 'Composer, Singer'], ['Song', 'Composer, Singer'], ['Film', 'Composer']], 'Label'), 'Song / Composer, Singer');
  assert.equal(of('Song - Video | Singer | Producer', [['Song', 'Singer'], ['Song', 'Singer & Producer'], ['Song', 'Singer, Producer']], 'Singer'), 'Song / Singer');
  assert.equal(of('Song - Film | Actor | Singer', [['Song', 'Someone feat. Actor'], ['Song', 'Someone feat. Actor'], ['Song', 'Singer']], 'Label'), 'Song / Singer'); // Who dances to it isn't who sings it.
});

test('pickBest takes word timings only from a close enough recording', () => {
  const track = { title: 'Song', artist: 'Band', durationMs: 200000 };
  const row = (id, duration, hasWordSync) => ({ id, trackName: 'Song', artistName: 'Band', duration, syncedLyrics: 'x', hasWordSync });
  assert.equal(pickBest([row(1, 200, false), row(2, 201, true)], track).id, 2);
  assert.equal(pickBest([row(1, 200, false), row(2, 203, true)], track).id, 1);
});

test('cleanTrack fixes player quirks', () => {
  const clean = (title, artist, album = '') => cleanTrack({ title, artist, album, durationMs: 1 });
  assert.deepEqual(clean('Song', 'Band — Record'), { title: 'Song', artist: 'Band', album: 'Record', durationMs: 1 });
  assert.equal(clean('Band - Song (Official Video)', 'Band').title, 'Song');
  assert.equal(clean('Song (feat. Guest)', 'Band - Topic').artist, 'Band');
  assert.equal(clean('Song (feat. Guest)', 'Band').title, 'Song');
  assert.equal(clean('Song (Live)', 'Band').title, 'Song (Live)');
  assert.equal(clean('Song', 'Band - Topic').topic, true); // The album's own recording, on YouTube.
  assert.equal(clean('Song', 'Band Official').artist, 'Band');
  assert.equal(clean('Song', 'TheBandMusic').artist, 'The Band');
});

test('guesses splits YouTube-style titles but leaves normal ones alone', () => {
  const names = (title, artist) => guesses({ title, artist, album: '', durationMs: 1 }).map((g) => `${g.title} / ${g.artist}`);
  assert.deepEqual(names('Song', 'Band'), ['Song / Band']);
  assert.deepEqual(names('Band - Song', 'BandVEVO'), ['Band - Song / BandVEVO', 'Song / Band', 'Band / Song']);
  assert.deepEqual(names('Song | Film | Star', 'Label').slice(0, 3), ['Song | Film | Star / Label', 'Song / Label', 'Song / Film']);
  assert.ok(names('Song | Film | Star', 'Label').includes('Song / Star'));
});

test('guesses reads the titles people give their uploads', () => {
  for (const title of [
    'Band - Song ft. Guest (Lyrics) 🎶', 'Song - Band [Official Video] 4K', "BAND 'Song' Official MV", 'Band "Song" M/V', 'Song by Band (Lyric Video)', 'Band – Song | Official Audio', 'Band: Song',
    'Band-Song', 'Song // Band', '【Band】Band - Song', 'Song | Band | New Film #shorts', 'Band ft. Guest - Song', 'Song । Band',
  ]) assert.ok(guesses({ title, artist: 'Uploader', album: '', durationMs: 1 }).some((g) => /^song$/i.test(g.title) && /^band$/i.test(g.artist)), title);
  const live = guesses({ title: 'Band - Song (Live) [HD]', artist: 'Uploader', album: '', durationMs: 1 });
  assert.equal(live[1].title, 'Song (Live)'); // Another recording, so that stays.
  assert.equal(gist('Band Paper Boats (Official Video) Easy Lyrics'), 'band paper boats');
});

test('guesses also tries the bare title and first artist, but keeps real variants', () => {
  const second = (title, artist = 'Band') => {
    const g = guesses({ title, artist, album: 'x', durationMs: 1 }).find((x) => x.bare);
    return g && `${g.title} / ${g.artist}`;
  };
  assert.equal(second('Song (with Guest)'), 'Song / Band');
  assert.equal(second('Song - Remastered 2011'), 'Song / Band');
  assert.equal(second('Song (2009 Remaster) [Radio Edit]'), 'Song / Band');
  assert.equal(second('Song (From "Film")', 'One, Two & Three'), 'Song / One');
  assert.equal(second('Song | Show Season 1', 'One x Two'), 'Song / One');
  for (const title of ['Song', 'Song (Live)', "Song (Taylor's Version)", 'Song - Remix', 'Song (Part 2)', 'Fromage (Within)']) assert.equal(second(title), undefined);
});

test('pickBest prefers synced, rejects wrong artist and wrong length', () => {
  const row = (id, artistName, duration, syncedLyrics) => ({ id, trackName: 'Song', artistName, duration, syncedLyrics, plainLyrics: 'x' });
  const track = { title: 'Song', artist: 'Band', durationMs: 200000 };
  const rows = [row(1, 'Band', 200, null), row(2, 'Other', 200, 'x'), row(3, 'Band', 260, 'x'), row(4, 'Band', 202, 'x')];
  assert.equal(pickBest(rows, track).id, 4);
  assert.equal(pickBest([rows[1], rows[2]], track), null);
});

test('pickBest accepts songs filed under the uploader, if title and length agree', () => {
  const track = { title: 'Song', artist: 'Band', durationMs: 200000 };
  const row = (trackName, duration) => ({ trackName, artistName: 'Uploader', duration, syncedLyrics: 'x' });
  assert.ok(pickBest([row('Band - Song (Official Video)', 200)], track));
  assert.equal(pickBest([row('Band - Song (Official Video)', 230)], track), null);
  assert.equal(pickBest([row('Other - Song', 200)], track), null);
  assert.equal(pickBest([row('Husband - Song', 200)], track), null);
});

test('pickBest keeps recordings apart', () => {
  const pick = (title, trackName, artist = 'Band', channel = 'Band') => Boolean(pickBest([{ trackName, artistName: artist, duration: 200, syncedLyrics: 'x' }], { title, artist: channel, durationMs: 200000 }));
  assert.ok(pick('Song (Live)', 'Song - Live at Home'));
  for (const other of ['Song (Live)', 'Song (Acoustic)', 'Song (slowed + reverb)', 'Song (Sped Up)', 'Song (Japanese Version)', 'Song (Cover)', 'Song (Commentary)', 'The Making of Song']) {
    assert.ok(!pick('Song', other), other);
    assert.ok(!pick(other, 'Song', 'Band', 'Uploader'), other);
  }
  assert.ok(!pick('Song (Japanese)', 'Song (English)'));
  assert.ok(pick('Song (English Subtitles)', 'Song'));
  // A faster one, with the times of the song as it was: they go on after its end.
  const fast = (at) => pickBest([{ trackName: 'Song (Sped Up)', artistName: 'Band', duration: 150, syncedLyrics: `[00:10.00]x\n[${at}]y` }], { title: 'Song (Sped Up)', artist: 'Band', durationMs: 150000 });
  assert.ok(fast('02:20.00') && !fast('02:50.00'));
  assert.ok(pick('Song (Cover)', 'Song', 'Singer', 'Singer')); // Whoever covers a song files it under their own name.
  assert.ok(!pick('Song (DJ Remix)', 'Song'));
  assert.ok(pick('Song', 'Song (Remix)')); // The hit can be the remix, and then everyone just calls it by its name.
  assert.ok(!pick('Song (Instrumental)', 'Song'));
  assert.ok(pick('Song (Karaoke Version)', 'Song'));
  assert.deepEqual(['Song (Instrumental)', 'Song (Karaoke Instrumental)', 'Song'].map(isInstrumental), [true, false, false]);
});

test('pickText finds the words when no version is as long, without times', () => {
  const rows = [{ trackName: 'Song', artistName: 'Band', duration: 200, syncedLyrics: 'x', plainLyrics: 'words' }];
  const track = { title: 'Song (No Rap Version)', artist: 'Band', durationMs: 150000 };
  assert.equal(pickBest(rows, track), null);
  assert.deepEqual([pickText(rows, track).plainLyrics, pickText(rows, track).syncedLyrics], ['words', null]);
  assert.equal(pickText(rows, { ...track, artist: 'Someone' }), null);
});

test('pickSession prefers playing, then music apps', () => {
  const s = (app, playing) => ({ app, playing, title: 't' });
  assert.equal(pickSession([s('chrome', true), s('Spotify.exe', false)]).app, 'chrome');
  assert.equal(pickSession([s('chrome', true), s('Spotify.exe', true)]).app, 'Spotify.exe');
  assert.equal(pickSession([s('Claude_x!Claude', true), s('Chrome', true)]).app, 'Chrome');
  assert.equal(pickSession([]), null);
});

test('PositionTracker runs between reports and measures drift', () => {
  const t0 = 1.7e12;
  const s = { app: 'a', title: 't', artist: 'b', playing: true, rate: 1, positionMs: 1000, updatedMs: t0, durationMs: 60000 };
  const tracker = new PositionTracker();
  assert.equal(tracker.update(s, t0 + 500).positionMs, 1500);
  assert.equal(tracker.update(s, t0 + 2000).positionMs, 3000);
  const corrected = tracker.update({ ...s, positionMs: 5200, updatedMs: t0 + 4000 }, t0 + 4000);
  assert.equal(corrected.positionMs, 5200);
  assert.equal(corrected.driftMs, 200);
  const paused = { ...s, playing: false, positionMs: 6000, updatedMs: t0 + 5000 };
  assert.equal(tracker.update(paused, t0 + 9000).positionMs, 6000);
  assert.equal(tracker.update(paused, t0 + 20000).positionMs, 6000);
});

test('PositionTracker copes with apps that never set a timestamp', () => {
  const s = { app: 'a', title: 't', artist: 'b', playing: true, rate: 1, positionMs: 0, updatedMs: -11644473600000, durationMs: 0 };
  const tracker = new PositionTracker();
  assert.equal(tracker.update(s, 1.7e12).positionMs, 0);
  assert.equal(tracker.update(s, 1.7e12 + 3000).positionMs, 3000);
});

test('marks long gaps and the end of a song as music', () => {
  const lines = [{ timeMs: 0, text: 'a' }, { timeMs: 10000, text: 'b' }, { timeMs: 40000, text: 'c' }];
  assert.deepEqual(addBreaks(lines, 60000), [
    lines[0], lines[1], { timeMs: 18500, text: '' }, lines[2], { timeMs: 48500, text: '', endMs: 60000 },
  ]);
  assert.deepEqual(addBreaks(lines, 45000).at(-1), lines[2]); // Too short to be sure.
  assert.deepEqual(addBreaks(lines, NaN).at(-1), lines[2]);
  assert.deepEqual(addBreaks(lines, 30000).filter((line) => line.text), lines.slice(0, 2)); // A video that ends before the song does.
  assert.deepEqual(addBreaks([...lines, { timeMs: 43000, text: '' }], 60000).at(-1), { timeMs: 43000, text: '', endMs: 60000 });
});

test('known endings mark shorter gaps, even when lines overlap', () => {
  const times = (lines, end) => addBreaks(lines, end).map((l) => (l.text ? l.text : `music ${l.timeMs}`));
  assert.deepEqual(times([{ timeMs: 0, endMs: 2000, text: 'a' }, { timeMs: 9000, endMs: 11000, text: 'b' }], 12000), ['a', 'music 2000', 'b']);
  // "a" is still going after "b" ends.
  assert.deepEqual(times([{ timeMs: 0, endMs: 8000, text: 'a' }, { timeMs: 1000, endMs: 2000, text: 'b' }, { timeMs: 9000, endMs: 9500, text: 'c' }], 10000), ['a', 'b', 'c']);
  // A break can't start after the next line has.
  assert.deepEqual(times([{ timeMs: 0, endMs: 9000, text: 'a' }, { timeMs: 2000, text: '' }, { timeMs: 8000, endMs: 9500, text: 'b' }], 10000), ['a', 'b']);
  // Several blank or note-only lines in a row are one break.
  assert.deepEqual(times([{ timeMs: 0, text: 'a' }, { timeMs: 3000, text: '♪' }, { timeMs: 5000, text: '' }, { timeMs: 12000, text: 'b' }], 13000), ['a', 'music 3000', 'b']);
});

test('parseTtml reads singers, background vocals and spacing', () => {
  const span = (text, begin, end) => `<span begin="${begin}" end="${end}">${text}</span>`;
  const p = (agent, body) => `<p begin="0" end="9" ttm:agent="${agent}">${body}</p>`;
  const out = parseTtml(`<tt><head><ttm:agent type="person" xml:id="v1"/><ttm:agent type="person" xml:id="v2"/><ttm:agent type="group" xml:id="v3"/></head><body><div>
    ${p('v2', `${span('Rock', '00:01.000', '00:01.500')} ${span('&amp;', '1.5s', '2s')} ${span('ro', '2s', '2.5s')}${span('ll', '2.5s', '3s')}<span ttm:role="x-bg" begin="3s" end="4s">${span('(hey)', '3s', '4s')}</span><span ttm:role="x-translation">no</span>`)}
    ${p('v1', span('Solo', '1:00:05.5', '1:00:06'))}${p('v3', span('All', '10s', '11s'))}</div></body></tt>`);
  assert.deepEqual(out.map((l) => [l.text, l.timeMs, l.endMs, Boolean(l.right), l.back?.text]), [
    ['Rock & roll', 1000, 4000, true, '(hey)'], ['All', 10000, 11000, false, undefined], ['Solo', 3605500, 3606000, false, undefined],
  ]);
  const [slip] = parseTtml(`<tt>${p('v1', `${span('One', '4s', '4.5s')} ${span('two', '1s', '5s')} ${span('three', '5s', '5.5s')}`)}</tt>`);
  assert.deepEqual(slip.words.map((word) => word.startMs), [4000, 4000, 5000]); // No word comes before the one in front of it.
});

test('whoever starts a song they share is on the left', () => {
  const p = (agent, at) => `<p begin="0" end="9" ttm:agent="${agent}"><span begin="${at}s" end="${at + 1}s">line ${at}</span></p>`;
  const sides = (...singers) => parseTtml(`<tt><ttm:agent type="person" xml:id="v1"/><ttm:agent type="person" xml:id="v2"/>${singers.map((singer, i) => p(singer, i * 2 + 1)).join('')}</tt>`).map((l) => (l.right ? 'right' : 'left'));
  assert.deepEqual(sides('v2', 'v1', 'v2', 'v1'), ['left', 'right', 'left', 'right']);
  assert.deepEqual(sides('v1', 'v2', 'v1', 'v2'), ['left', 'right', 'left', 'right']);
  assert.deepEqual(sides('v2', 'v1', 'v1', 'v1', 'v1'), ['right', 'left', 'left', 'left', 'left']); // Just a guest who opens it.
});

// An invented song. Every line begins differently, so versions of it can be laid next to each other.
const SUNG = ['Paper boats go down', 'Morning takes the stairs', 'Nobody said a word', 'Kettles start to sing', 'Under every lamp', 'Winter keeps its coat', 'Letters on the floor', 'Someone left the light', 'Slowly turn the page', 'All of it was ours'];
const twice = (texts) => [...texts, ...texts.map((text) => text.split(' ').reverse().join(' '))]; // With a second verse.
const LONG = twice(SUNG);
/** The song as a file of lines, or as a hand-timed version, `late` ms later. */
const sung = (late = 0, { uneven = 0, every = 4000, texts = SUNG } = {}) => texts.map((text, i) => {
  const startMs = 10000 + i * every + late + (i % 2 ? uneven : -uneven);
  return { timeMs: startMs, endMs: startMs + 1500, text, words: text.split(' ').map((word, j) => ({ text: j < 3 ? `${word} ` : word, startMs: startMs + j * 300, endMs: startMs + j * 300 + 300 })) };
});
const stamp = (ms) => `[${String(Math.floor(ms / 60000)).padStart(2, '0')}:${((ms % 60000) / 1000).toFixed(3).padStart(6, '0')}]`;
let rowId = 0;
const aRow = (lines, { duration = 200, byWord = false, trackName = 'Song', artistName = 'Band' } = {}) => ({
  id: ++rowId, trackName, artistName, duration, hasWordSync: byWord, syncedLyrics: lines.map((l) => `${stamp(l.timeMs)}${l.text}`).join('\n'),
  ...(byWord && { lyricsfile: lyricsfile(lines.flatMap((l) => [`- text: ${l.text}`, `  start_ms: ${l.timeMs}`, `  end_ms: ${l.endMs}`, '  words:', ...words(...l.words.map((w) => `${w.text}@${w.startMs}-${w.endMs}`))])) }),
});
const from = async (rows, track, byHand = [], silent = undefined) => {
  const result = await settle(rows[0], rows, { title: 'Song', artist: 'Band', album: '', durationMs: 200000, ...track }, undefined, byHand, silent);
  return result && [result.lines[0].timeMs, result.byWord];
};
/** The song from some line on, `ms` later. */
const pause = (lines, at, ms) => lines.map((line, i) => (i < at ? line : shift([line], -ms)[0]));
/** Three people who timed the album, each by themselves: never the same moments, but close. */
const people = (more = {}, late = 0) => [40, -40, 100].map((uneven) => aRow(sung(late, { uneven, texts: LONG }), more));

test('alongside lines up two versions, or refuses', () => {
  assert.deepEqual(alongside(sung(700), sung()), { late: 700, loose: 0, share: 1 });
  assert.equal(alongside(sung(-20000), sung()).late, -20000);
  assert.equal(alongside(sung(0, { every: 5000 }), sung()), null); // Another tempo.
  assert.equal(alongside(sung().slice(0, 3), sung()), null); // Too little to go on.
  assert.equal(alongside(sung(700).slice(0, 4), sung().slice(0, 4)).late, 700); // A song with four lines.
  // One has every line in three pieces.
  const pieces = sung(300).flatMap((l) => [{ ...l, text: l.text.split(' ').slice(0, 3).join(' ') }, { ...l, timeMs: l.timeMs + 900, text: `${l.text} and more` }, { ...l, timeMs: l.timeMs + 1800, text: `and then ${l.text}` }].map((x, i) => (i ? { ...x, text: `${x.text.split(' ').reverse().join(' ')}` } : x)));
  assert.equal(alongside(pieces, sung()).late, 300);
  assert.equal(alongside(sung(), pieces).late, -300);
  // No spaces between words, or some, and the other set of characters behind the first few.
  const cjk = (late, end) => ['春天来到这里', '我们走过大街', '他说没有关系', '灯火亮了一夜', '风吹过那条河', '你听见了没有', '明天再来看看'].map((text, i) => ({ timeMs: i * 4000 + late, text: end ? `${text.slice(0, 3)} ${end}${text.slice(4)}` : text }));
  assert.equal(alongside(cjk(250, '說'), cjk(0)).late, 250);
});

// The same invented song in Hindi, by two people.
const HINDI = ['कागज़ की नाव चली', 'सुबह सीढ़ियाँ उतरी', 'किसी ने कुछ न कहा', 'केतली गाने लगी', 'हर दीये के नीचे रात', 'सर्दी ने कोट पहना', 'चिट्ठियाँ फ़र्श पर थीं', 'किसी ने बत्ती छोड़ी', 'धीरे से पन्ना पलटो', 'सब कुछ हमारा था'];
const LATIN = ['Kaagaz ki naav chali', 'Subah seedhiyan utri', 'Kisi ne kuchh na kaha', 'Ketli gaane lagi', 'Har diye ke neeche raat', 'Sardi ne coat pehna', 'Chitthiyan farsh par thin', 'Kisi ne batti chhodi', 'Dheere se panna palto', 'Sab kuchh hamara tha'];
const written = (texts, late = 0, uneven = 0) => sung(late, { uneven, texts }).map((line, i) => ({ ...line, text: texts[i], words: texts[i].split(' ').map((word, j, all) => ({ text: j < all.length - 1 ? `${word} ` : word, startMs: line.timeMs + j * 300, endMs: line.timeMs + j * 300 + 300 })) }));

test('versions in other letters vote together, and the reader gets the ones they know', async () => {
  assert.deepEqual(alongside(written(LATIN, 400), written(HINDI)), { late: 400, loose: 0, share: 1 });
  const show = async (...rows) => {
    const { lines, byWord } = await settle(rows[0], rows, { title: 'Song', artist: 'Band', album: '', durationMs: 200000 });
    return [lines[0].text, lines[0].timeMs, byWord, lines[0].words?.[1].startMs];
  };
  const hindi = [0, 30, -30].map((late) => aRow(written(HINDI, late)));
  const early = aRow(written(LATIN, -900));
  assert.deepEqual(await show(...hindi, early), [LATIN[0], 10000, false, undefined]); // Moved to where most have it.
  const words = aRow(written(HINDI), { byWord: true, duration: 201 });
  assert.deepEqual(await show(...hindi, early, words), [LATIN[0], 10000, true, 10300]); // Hindi lends its times.
  assert.deepEqual(await show(...hindi, words), [HINDI[0], 10000, true, 10300]); // Nobody wrote it in others.
  reads(['hi-IN', 'en']);
  assert.deepEqual(await show(...hindi, early, words), [HINDI[0], 10000, true, 10300]);
  reads(['en-IN']);
});

test('letters count when a version is chosen without a vote', () => {
  const track = { title: 'Song', artist: 'Band', album: '', durationMs: 200000 };
  const [strange, clear] = [aRow(written(HINDI), { byWord: true }), aRow(written(LATIN))];
  assert.equal(pickBest([strange, clear], track), clear);
  const plain = (row) => ({ ...row, plainLyrics: row.syncedLyrics.replace(/^\[.*?\]/gm, '') });
  assert.equal(pickText([plain(strange), plain(clear)], track).id, clear.id);
  // The title says which of its languages a film song is in.
  const dubbed = { title: 'Film: Song - Lyrical (Telugu) | Actor | Band', artist: 'Label', album: '', durationMs: 200000 };
  assert.equal(pickBest([strange], dubbed), null);
  assert.equal(pickBest([strange], { ...dubbed, title: dubbed.title.replace('Telugu', 'Hindi') }), strange);
  assert.equal(pickBest([strange], { ...dubbed, title: 'Song (Full Video) (Telugu) | Band' }), null);
});

test('lyrics in letters the reader knows follow a pause that only others timed', async () => {
  const hindi = [40, -40, 100].map((uneven) => aRow(pause(written(twice(HINDI), 0, uneven), 14, 3000)));
  const { lines } = await settle(hindi[0], [...hindi, aRow(written(twice(LATIN), 60), { duration: 197 })], { title: 'Song', artist: 'Band', album: '', durationMs: 200000 });
  assert.deepEqual([lines[0].text, lines[13].text, lines[14].text], [LATIN[0], twice(LATIN)[13], twice(LATIN)[14]]);
  for (const [i, at] of [[0, 10000], [13, 62000], [14, 69000]]) assert.ok(Math.abs(lines[i].timeMs - at) < 150, `${i}: ${lines[i].timeMs}`);
});

test('stepsBetween follows a video that stops in between', () => {
  const song = sung(0, { texts: LONG });
  const steps = stepsBetween(pause(song, 10, 9000), song);
  assert.deepEqual([steps.late.slice(8, 12), steps.share, steps.known, steps.everywhere], [[0, 0, 9000, 9000], 1, 1, null]);
  // Every other line of a rough one is anywhere, but the rest keeps coming back to where the song is.
  const rough = sung(6000).map((line, i) => (i % 2 ? shift([line], -700 - i * 400)[0] : line));
  assert.equal(stepsBetween(rough, sung()).everywhere, 6000);
  // A short pause is only worth a step between two good versions.
  const short = pause(sung(), 6, 700);
  assert.deepEqual([stepsBetween(short, sung()).late.at(-1), stepsBetween(short, sung(), 1200).late.at(-1)], [0, 700]);
  assert.equal(stepsBetween(sung(), written(LATIN)), null); // Another song.
});

test('shift moves everything, whatever a line has', () => {
  assert.deepEqual(shift(sung(), 500)[1].words[0], { text: 'Morning ', startMs: 13500, endMs: 13800 });
  assert.deepEqual(shift([{ timeMs: 1000, text: 'a' }], 1500), [{ timeMs: 0, text: 'a' }]);
});

test('versions of a song vote on where its words are', async () => {
  // The one that fits best by its length is alone in its opinion.
  const [near, others] = [aRow(sung(900)), [0, 40, -30].map((late) => aRow(sung(late), { duration: 200.5 }))];
  const [at] = await from([near, ...others]);
  assert.ok(Math.abs(at - 10000) < 60, `${at}`);
  // Words from another length are moved to that place. Ones that run apart from the song are not used.
  assert.deepEqual(await from([aRow(sung()), aRow(sung(5000), { duration: 212, byWord: true })]), [10000, true]);
  assert.deepEqual(await from([aRow(sung()), aRow(sung(0, { every: 4400 }), { duration: 212, byWord: true })]), [10000, false]);
  // One whose lines come early and late in turns has no company, so it doesn't lead.
  const [tight] = await from([aRow(sung(400, { uneven: 105 })), ...[0, 20].map((late) => aRow(sung(late), { duration: 200.5 }))]);
  assert.ok(Math.abs(tight - 10000) < 30, `${tight}`);
  // What's filed under a video's own title was timed to that video.
  const own = aRow(sung(1500), { trackName: 'Band - Song (Lyrics)', artistName: 'Uploader' });
  const [mine] = await from([own, aRow(sung()), aRow(sung(20))], { title: 'Band - Song (Lyrics)', artist: 'Uploader' });
  assert.equal(mine, 11500);
});

test('people who agree about a song are right, not the version with the most copies', async () => {
  const close = async (at, ...rest) => {
    const [first] = await from(...rest);
    assert.ok(Math.abs(first - at) < 120, `${first}, not ${at}`);
  };
  const wrong = Array.from({ length: 12 }, (_, i) => aRow(sung(2000, { uneven: 600 + (i % 4), texts: LONG }))); // One file, with a few changes each time.
  await close(10000, [...wrong, ...people()]);
  // Only a rough version was made for this video. But it knows where the song starts, and others know the rest.
  const rough = aRow(sung(6000).map((line, i) => (i % 2 ? shift([line], -700 - i * 400)[0] : line)));
  await close(16000, [rough, ...people({ duration: 215 })]);
});

const VIDEO = { title: 'Band - Song (Official Video)', artist: 'Uploader', durationMs: 230000 };

test('a music video needs times that were made for it', async () => {
  const copies = [...people(), ...people()].map((row, i) => (i > 3 ? { ...row, duration: 230 } : row)); // Someone files the album's under every length.
  assert.equal(await from(copies, VIDEO), null);
  const own = [230, 270, 290].map((duration) => aRow(sung(25000, { texts: LONG }), { duration }));
  assert.deepEqual(await from([...copies, ...own], VIDEO), [35000, false]); // Nobody starts 25 seconds later by accident, wherever it's filed.
  assert.deepEqual(await from([...copies, aRow(sung(0, { uneven: 160, texts: LONG }), { duration: 230 })], VIDEO), [9840, false]); // By themselves, though it starts at the same moment.
  assert.ok(await from(copies, { ...VIDEO, title: 'Band - Song (Lyrics)' })); // That's the album's recording, and something after it.
  assert.ok(await from([...copies, ...people({ duration: 231 })], VIDEO)); // Most are of this length, so this is the song.
  const cut = (seconds) => from(copies.map((row) => ({ ...row, duration: row.duration === 200 ? seconds : 230 })), VIDEO);
  assert.ok(await cut(260)); // It only ends earlier.
  assert.equal(await cut(400), null); // It leaves out so much that it starts elsewhere too.
  // Shorter, because it leaves out the beginning: the album's copies filed under its length are wrong, whoever heard it is right.
  const skips = [...copies.map((row) => ({ ...row, duration: row.duration === 200 ? 250 : 230 })), aRow(sung(-6000, { texts: LONG }).filter((line) => line.timeMs > 0), { duration: 230 })];
  assert.deepEqual(await from(skips, VIDEO), [4000, false]);
  // Its words come from the album, in pieces.
  const song = sung(0, { texts: LONG });
  const stops = aRow(pause(song, 10, 20000), { duration: 230 });
  const result = await settle(stops, [stops, ...people(), aRow(song, { byWord: true })], VIDEO);
  assert.deepEqual([result.byWord, result.lines.length, result.lines.slice(8, 12).map((line) => line.words[1].startMs)], [true, 20, [42300, 46300, 70300, 74300]]);
});

test('words follow a video in pieces, also when most of them fit as a whole', async () => {
  const song = sung(0, { texts: LONG });
  const own = [0, 60].map((uneven) => aRow(pause(sung(14000, { uneven, texts: LONG }), 5, 6000), { duration: 230 }));
  const starts = (lines) => [0, 4, 5, 19].map((i) => Math.round(lines[i].timeMs / 100) / 10);
  const its = [24, 40, 50, 106];
  assert.deepEqual(starts((await settle(own[0], [...own, ...people(), aRow(song, { byWord: true })], VIDEO)).lines), its);
  assert.deepEqual(starts((await settle(own[0], [...own, ...people()], VIDEO, undefined, [{ lines: song, sure: true }])).lines), its);
  // What only this version has is there too, without words.
  const more = own.map((row) => ({ ...row, syncedLyrics: `[00:02.00]Guess who is singing now\n${row.syncedLyrics}` }));
  const { lines } = await settle(more[0], [...more, ...people()], VIDEO, undefined, [{ lines: song, sure: true }]);
  assert.deepEqual([lines.length, lines[0].timeMs, lines[0].words, lines[1].timeMs], [21, 2000, undefined, 24000]);
});

test('nobody sings before a video begins', async () => {
  const early = [40, -40, 100].map((uneven) => aRow(sung(-10200, { uneven }).map((line) => ({ ...line, timeMs: Math.max(0, line.timeMs) }))));
  const late = aRow(sung(-9900), { byWord: true });
  const { lines } = await settle(late, [late, ...early], { title: 'Song', artist: 'Band', album: '', durationMs: 200000 });
  assert.deepEqual([lines.length, lines[0].timeMs], [10, 100]);
});

test('a copy says less about a video when it was mostly filed elsewhere, whoever did that', async () => {
  const track = { title: 'Band - Song (Lyrics)', artist: 'Uploader', durationMs: 230000 };
  const copy = [230, 200, 200, 200].map((duration) => aRow(sung(800), { duration, trackName: track.title, artistName: 'Uploader' }));
  const [first] = await from([...copy, ...people({ duration: 230 })], track);
  assert.ok(Math.abs(first - 10000) < 120, `${first}`);
});

test('what is sung in the background may be missing', async () => {
  const [lines, byWord] = [people(), aRow(sung(0, { texts: LONG }), { byWord: true })];
  const more = lines.map((row) => ({ ...row, syncedLyrics: row.syncedLyrics.replace(/$/gm, ' (over and over)') }));
  assert.equal((await from([...more, byWord], {}))[1], true);
});

test('a version with another rhythm than the good ones is only right if it was made for this length', async () => {
  const track = { title: 'Band - Song (Lyrics)', durationMs: 230000 };
  const slower = aRow(sung(0, { every: 4700, texts: LONG }), { duration: 230 });
  assert.deepEqual(await from([slower, ...people()], track), [10000, false]);
  assert.equal(await from([slower, ...[190, 200, 210].map((duration) => ({ ...slower, duration })), ...people()], track), null);
});

test('an upload that shows the lyrics can go on after the song', () => {
  const rows = [199.6, 200, 200.4, 251].map((duration) => aRow(sung(), { duration }));
  const long = (title, seconds, some = rows) => songLength(some, { title, artist: 'Uploader', album: '', durationMs: seconds * 1000 });
  assert.deepEqual([long('Band - Song (Lyrics)', 240), long('Band - Song (Lyrics)', 190)], [200000, 200000]);
  for (const none of [long('Band - Song (Official Video)', 240), long('Band - Song (Slowed) Lyrics', 240), long('Band - Song (Lyrics)', 300), long('Band - Song (Lyrics)', 240, rows.slice(2))]) assert.equal(none, null);
});

const mark = (from, to, category = 'music_offtopic', votes = 1) => ({ segment: [from, to], category, votes });

test('readMarks reads where a video has no music', () => {
  const { parts, credits } = readMarks([mark(100, 110), mark(0, 30.5, 'music_offtopic', 3), mark(0, 5, 'intro'), mark(50, 60, 'music_offtopic', -1), mark(105, 112), mark(190, 200, 'outro')]);
  assert.deepEqual([parts, credits], [[{ from: 0, to: 30500, votes: 3 }, { from: 100000, to: 112000, votes: 1 }], 10000]);
  assert.deepEqual(readMarks([mark(0, 4.2, 'intro'), mark(4.1, 47.6)]).parts, [{ from: 0, to: 47600, votes: 1 }]);
  assert.deepEqual(readMarks([mark(0, 4.2, 'intro')]).parts, []); // There can be music while it says who made it.
});

test('spread puts a song around the parts without music', () => {
  const [lines, [first, , , , fifth, sixth]] = [sung(), spread(sung(), [{ from: 0, to: 30000 }, { from: 60000, to: 70000 }])];
  assert.deepEqual([first.timeMs, fifth.timeMs, sixth.timeMs, sixth.endMs, sixth.words[1].startMs], [39850, 55850, 69850, 71350, 70150]);
  const [held] = spread([{ ...lines[0], endMs: 11200, back: { text: 'x', words: lines[0].words } }], [{ from: 11200, to: 20000 }]);
  assert.deepEqual([held.endMs, held.words[3].endMs, held.back.words[3].endMs], [11200, 11200, 11200]); // What ends there isn't held until the music is back.
});

test('parts without music say where the song is in a video', async () => {
  const video = (seconds) => ({ ...VIDEO, durationMs: seconds * 1000 });
  const silent = (credits, ...marks) => ({ parts: marks.map(([from, to, votes = 1]) => ({ from, to, votes })), credits });
  const song = (late) => sung(late, { texts: LONG });
  const album = [...people(), aRow(song(0), { duration: 240 })];
  const starts = async (at, ...rest) => {
    const [first] = await from(...rest);
    assert.ok(Math.abs(first - at) < 100, `${first}, not ${at}`);
  };
  await starts(49850, album, video(240), [], silent(0, [0, 40000])); // The rest of it is exactly as long as the album.
  await starts(49850, album, video(259), [], silent(19000, [0, 40000])); // Without the credits.
  assert.deepEqual(await from(album, video(240), [{ lines: song(200), sure: true }], silent(0, [0, 40000])), [50050, true]); // By hand, if there is any.
  // It doesn't add up, but nobody sings in there. So that version isn't for this video, and this one is.
  assert.equal(await from(album, video(240), [], silent(0, [0, 25000])), null);
  assert.deepEqual(await from([...album, aRow(song(18000), { duration: 240 })], video(240), [], silent(0, [0, 25000])), [28000, false]);
  // One line can be in there. And a mark that nobody else agreed with proves nothing.
  const its = aRow(song(5000), { duration: 240 });
  assert.deepEqual(await from([...album, its], video(240), [], silent(0, [0, 18000])), [15000, false]);
  assert.deepEqual(await from([...album, its], video(240), [], silent(0, [0, 25000, 0])), [15000, false]);
  // The album's times are filed under this length more often than under its own, and still there's nothing to hear until then.
  await starts(49850, [...people(), ...Array(4).fill(aRow(song(0), { duration: 240 }))], video(240), [], silent(0, [0, 40000]));
  // The whole song is there, so it's the mark that's wrong.
  assert.ok(await from(people(), video(200), [], silent(0, [0, 25000])));
});

test('words timed by hand are right for the album, and move for a video that starts at another moment', async () => {
  const byHand = [{ lines: sung(0), sure: true }];
  const crowd = (late) => [0, 30, -30].map((more) => aRow(sung(late + more), { byWord: true }));
  const album = { topic: true };
  assert.deepEqual(await from(crowd(300), {}, byHand), [10000, true]);
  assert.deepEqual(await from(crowd(1000), album, byHand), [10000, true]); // Copies are often off, all in the same way.
  assert.deepEqual(await from(crowd(1000), { said: 'Song (Official Video)' }, byHand), [11000, true]);
  assert.deepEqual(await from(crowd(4000), album, byHand), [14000, true]); // Another release.
  assert.deepEqual(await from(Array.from({ length: 20 }, () => aRow(sung(4000))), album, byHand), [10000, true]); // One alone proves nothing, however often it's copied.
  const alone = aRow(sung(4000, { uneven: 60 }));
  assert.deepEqual(await from([alone, aRow(sung())], { said: 'Song (Official Video)', durationMs: 200000 }, byHand), [10000, true]);
  assert.deepEqual(await from([alone, aRow(sung(), { duration: 180 })], { said: 'Song (Official Video)' }, byHand), [13940, true]); // But a good one made for this very video does.
  // A release that leaves out the beginning doesn't have all of it at once there.
  const later = crowd(0).map((row) => aRow(sung(-14000).filter((line) => line.timeMs >= 0), { byWord: true }));
  const { lines } = await settle(later[0], later, { title: 'Song', artist: 'Band', album: '', topic: true, durationMs: 200000 }, undefined, byHand);
  assert.deepEqual([lines.length, lines[0].timeMs], [9, 0]);
  // Of two releases, the one that starts where the others say.
  assert.deepEqual(await from(crowd(2000), album, [...byHand, { lines: sung(1900), sure: true }]), [11900, true]);
  // Nothing runs alongside, but it has the same name and ends when the song does.
  const track = { ...album, durationMs: 52000 };
  const loose = aRow(sung(0, { uneven: 900 }), { duration: 52 });
  assert.deepEqual(await from([loose], track, byHand), [10000, true]);
  assert.deepEqual(await from([loose], track, [{ ...byHand[0], sure: false }]), [9100, false]);
});

test('a hand-timed version has to end when the song does', () => {
  const [lines, long] = [sung(), 47500];
  assert.ok(isWhole(lines, { title: 'Song', artist: 'Band', durationMs: long + 5000 }));
  assert.ok(!isWhole(lines, { title: 'Band - Song', artist: 'Uploader', durationMs: long + 30000 }));
  assert.ok(isWhole(lines, { title: 'Song', artist: 'Band', album: 'Record', durationMs: long + 30000 })); // Music at the end.
  assert.ok(!isWhole(lines, { title: 'Song', artist: 'Band', album: 'Record', durationMs: long - 5000 }));
});

test('the collection is searched by title and artist, the same album first', () => {
  const row = (title, artists, rawLyricFile, album) => JSON.stringify({ metadata: [['musicName', [title]], ['artists', artists], ...(album ? [['album', [album]]] : [])], rawLyricFile });
  const songs = readCollection([
    row('Sunflower', ['Post Malone', 'Swae Lee'], 'a.ttml'), row('Sunflower', ['Someone'], 'b.ttml'), row('Evil', ['x'], '../../etc.ttml'), '',
    row('Twice', ['Band'], 'old.ttml', 'First Record'), row('Twice', ['Band'], 'new.ttml', 'Best Of'),
  ]);
  const find = (title, artist, { album, loosely } = {}) => inCollection(songs, [{ title, artist, album }], loosely);
  assert.deepEqual(find('Sunflower - Spider-Man: Into the Spider-Verse', 'Post Malone & Swae Lee'), ['a.ttml']);
  assert.deepEqual(find('Sunflower - Spider-Man: Into the Spider-Verse', 'Post Malone & Swae Lee', { loosely: false }), []);
  assert.deepEqual(find('Sunflower (Remix)', 'Nobody'), []);
  assert.deepEqual(find('Sunflower (Live)', 'Post Malone'), []); // Another recording.
  assert.deepEqual(find('Evil', 'x'), []); // Not a plain file name.
  assert.deepEqual(find('Twice', 'Band'), ['new.ttml', 'old.ttml']); // Newest first.
  assert.deepEqual(find('Twice', 'Band', { album: 'First record' }), ['old.ttml', 'new.ttml']);
});

test('languageOf names the language only where it matters or is known', () => {
  const of = (text, named) => languageOf([{ text }], named);
  assert.equal(of('夢ならば'), 'ja');
  assert.equal(of('晴朗'), 'zh');
  assert.equal(of('hello', 'en'), 'en');
  assert.equal(of('hello', 'nonsense value'), '');
});

test('parseLink reads the usual YouTube links and nothing else', () => {
  const video = 'xpVfcZ0ZcFM';
  for (const link of [
    `https://www.youtube.com/watch?v=${video}&t=10s`, `https://youtu.be/${video}?si=abc`, `music.youtube.com/watch?v=${video}`,
    `https://m.youtube.com/shorts/${video}`, `  https://youtube.com/embed/${video}  `, `https://music.youtube.com/watch?v=${video}&list=RDAMVM${video}`,
  ]) assert.deepEqual(parseLink(link), { video }, link);
  assert.deepEqual(parseLink('https://music.youtube.com/playlist?list=OLAK5uy_abc-1'), { list: 'OLAK5uy_abc-1' });
  assert.deepEqual(parseLink(`https://www.youtube.com/watch?v=${video}&list=PLabc123`), { video, list: 'PLabc123' });
  for (const text of ['', 'hello', 'https://open.spotify.com/track/1', `https://notyoutube.com/watch?v=${video}`, 'https://youtube.com/', 'javascript:alert(1)']) assert.equal(parseLink(text), null, text);
});

test('cleanTrack reads the artist from a VEVO channel', () => {
  const clean = (title, artist) => { const t = cleanTrack({ title, artist, album: '', durationMs: 1 }); return [t.artist, t.title]; };
  assert.deepEqual(clean("Drake - God's Plan (Official Music Video)", 'DrakeVEVO'), ['Drake', "God's Plan"]);
  assert.deepEqual(clean('Kendrick Lamar - HUMBLE.', 'KendrickLamarVEVO'), ['Kendrick Lamar', 'HUMBLE.']);
  assert.deepEqual(clean('Hello', 'AdeleVEVO'), ['Adele', 'Hello']);
});
