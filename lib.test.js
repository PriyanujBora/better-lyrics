import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PositionTracker, addBreaks, cleanTrack, guesses, inCollection, languageOf, parseLink, parseLrc, parseTtml, parseWordSync, pickBest, pickSession, readCollection, shift, splitAdlibs, timeBetween,
} from './lib.js';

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
  assert.deepEqual(out.map((l) => [l.timeMs, l.endMs, l.text]), [[1000, 3000, "Don't go"], [9000, 12900, 'Say "hi" now'], [20000, undefined, 'no words']]);
  assert.equal(brief(out[0].words), "Don't @1000-1800|go@1800-3000");
  assert.equal(brief(out[1].words), 'Say @9000-9500|"hi" @9500-9900|now@9900-12900');
});

test('a last word with no length gets a natural one, if there is room', () => {
  const last = (nextLine) => parseWordSync(lyricsfile([
    '- text: oh yeah', '  start_ms: 1000', '  end_ms: 1500', '  words:', ...words('oh @1000', 'yeah@1500'),
    '- text: x', `  start_ms: ${nextLine}`,
  ]))[0].words[1].endMs;
  assert.equal(last(5000), 1780);
  assert.equal(last(1700), 1700);
  assert.equal(last(1510), 1680); // Never so short that it flashes.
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
});

test('guesses splits YouTube-style titles but leaves normal ones alone', () => {
  const names = (title, artist) => guesses({ title, artist, album: '', durationMs: 1 }).map((g) => `${g.title} / ${g.artist}`);
  assert.deepEqual(names('Song', 'Band'), ['Song / Band']);
  assert.deepEqual(names('Band - Song', 'BandVEVO'), ['Band - Song / BandVEVO', 'Song / Band', 'Band / Song']);
  assert.deepEqual(names('Song | Film | Star', 'Label'), ['Song | Film | Star / Label', 'Song / Label']);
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
});

test('timeBetween lines up two versions, or refuses', () => {
  const song = ['one two', 'three four', 'five six', 'seven eight', 'nine ten', 'eleven twelve', 'one more time'].map((text, i) => ({ timeMs: i * 4000, endMs: i * 4000 + 900, text, words: [{ text, startMs: i * 4000, endMs: i * 4000 + 900 }] }));
  const later = song.map((l, i) => ({ ...l, timeMs: l.timeMs + 700 + (i % 2) * 40 }));
  assert.equal(timeBetween(later, song), 700);
  assert.equal(timeBetween(song.map((l, i) => ({ ...l, timeMs: i * 5000 })), song), null); // Another tempo.
  assert.equal(timeBetween(song.slice(0, 3), song), null); // Too little to go on.
  assert.deepEqual(shift(song, 500)[1].words[0], { text: 'three four', startMs: 3500, endMs: 4400 });
});

test('the collection is searched by title and artist', () => {
  const row = (title, artists, rawLyricFile) => JSON.stringify({ metadata: [['musicName', [title]], ['artists', artists]], rawLyricFile });
  const songs = readCollection([row('Sunflower', ['Post Malone', 'Swae Lee'], 'a.ttml'), row('Sunflower', ['Someone'], 'b.ttml'), row('Evil', ['x'], '../../etc.ttml'), ''].join('\n'));
  assert.deepEqual(inCollection(songs, { title: 'Sunflower - Spider-Man: Into the Spider-Verse', artist: 'Post Malone & Swae Lee' }), ['a.ttml']);
  assert.deepEqual(inCollection(songs, { title: 'Sunflower (Remix)', artist: 'Nobody' }), []);
  assert.deepEqual(inCollection(songs, { title: 'Evil', artist: 'x' }), []); // Not a plain file name.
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
