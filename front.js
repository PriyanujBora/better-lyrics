// The website's start page: a headline that's sung like a line of a song, by the same code. Its long o is where the
// link goes. Behind it is a singing mouth, whole at first and pulled wide by that same o.
import { TONGUE } from './ground.js';
import { makeWord, measure, pull, sing } from './hold.js';

/** How long each word is sung. The o of "long" is held until its row is full. */
const SUNG = { Every: 330, word: 430, as: 200, long: 1600, 'it’s': 250, 'sung.': 560 };
const WIDE = [['Every', 'word'], ['as', 'long'], ['as', 'it’s', 'sung.']];
const NARROW = [['Every'], ['word', 'as'], ['long'], ['as', 'it’s'], ['sung.']];

const SLICES = 9;        // How far the mouth is pulled...
const REST = 0.36;       // ...and which part of it stays in view.
const EM_PER_SECOND = 1.6;
const FIELD = { left: 0.172, right: 0.137, top: 0.539, height: 0.335 }; // In the o, in ems. It lies a little way over the stroke.

export function startFront({ pitch, field, ground, calm }) {
  const body = document.body;
  const mouth = ground.mouth();
  const hint = field.querySelector('input').placeholder;
  const pen = document.createElement('canvas').getContext('2d');
  let rows = [];
  let shape = null;   // Which of the two layouts is on the page.
  let size = 0;
  let from = null;    // When the singing started; null before and after.
  let pressed = null; // The word someone is holding.
  let at = REST;
  let up = 0;
  let last = 0;
  let running = false;
  let left = false;
  let hinted = 0;     // How wide the field was when its hint was chosen.

  const look = (slices) => mouth.look(slices, at, up);
  const words = () => rows.flatMap((row) => row.parts);
  const long = () => words().find((part) => part.text === 'long');

  function build() {
    const wide = innerWidth > 700 && innerWidth > field.offsetParent.clientHeight * 0.95; // The window's may leave out what's under a keyboard.
    if (shape === wide) return;
    shape = wide;
    let ms = 0;
    rows = (wide ? WIDE : NARROW).map((texts) => {
      const el = Object.assign(document.createElement('span'), { className: 'row live', ariaHidden: 'true' });
      const row = { el };
      row.parts = texts.map((text, i) => {
        const part = Object.assign(makeWord({ text, startMs: ms, endMs: ms += SUNG[text], longer: 1 }), { text, row, back: 0, speed: 0, rest: 1 });
        el.append(...(i ? [' '] : []), part.el);
        return part;
      });
      return row;
    });
    pitch.replaceChildren(...rows.map((row) => row.el));
    pitch.classList.toggle('narrow', !wide);
  }

  /** Find the largest size that fits, and how much of its row is left for the o. */
  function fit() {
    build();
    for (const part of words()) pull(part, 0);
    pitch.style.removeProperty('--fit');
    const now = parseFloat(getComputedStyle(pitch).fontSize);
    pitch.style.setProperty('--fit', (Math.max(...rows.map((row) => row.el.offsetWidth)) / now + 0.02).toFixed(3));
    size = parseFloat(getComputedStyle(pitch).fontSize);
    words().forEach(measure);
    for (const row of rows) row.width = row.el.offsetWidth;
    const row = long().row;
    long().extra = Math.max(0, Math.floor((pitch.clientWidth - row.width) / size * 100) * size / 100);
    align();
  }

  /** The edge of the tongue shows through the field, below its words. */
  function align() {
    const o = long().vowel.getBoundingClientRect();
    const page = field.offsetParent.getBoundingClientRect();
    up = TONGUE - (o.top - page.top + (FIELD.top + FIELD.height * 0.74) * size) / page.height * 100;
  }

  const put = (sizes) => { for (const [name, px] of Object.entries(sizes)) field.style.setProperty(name, px === null ? '' : `${px.toFixed(1)}px`); };

  /** Keep the field inside the o, with a hint that fits. */
  function place() {
    const o = long().vowel.getBoundingClientRect();
    const page = field.offsetParent.getBoundingClientRect();
    if (o.width !== hinted) requestAnimationFrame(fitHint);
    hinted = o.width;
    put({
      left: o.left - page.left + FIELD.left * size,
      top: o.top - page.top + field.offsetParent.scrollTop + FIELD.top * size,
      width: Math.max(0, o.width - (FIELD.left + FIELD.right) * size),
      height: FIELD.height * size,
      '--o': FIELD.height * size,
    });
  }

  function fitHint() {
    if (left) return;
    const input = field.querySelector('input');
    pen.font = getComputedStyle(input).font;
    input.placeholder = pen.measureText(hint).width < input.clientWidth ? hint : 'YouTube link';
  }

  /** The end of the song: every word lit, the o full, the mouth pulled wide. */
  function finish() {
    from = null;
    for (const part of words()) {
      part.sung = undefined;
      sing(part, Infinity);
      pull(part, (part.extra + part.back) / size * 100);
    }
    look(SLICES);
    place();
    body.classList.add('sung');
  }

  function step(now) {
    if (left) return;
    const passed = Math.min(50, now - last);
    last = now;
    if (from !== null) {
      const ms = now - from;
      for (const part of words()) sing(part, ms);
      const o = long();
      look(SLICES ** (o.extra ? o.hold * size / 100 / o.extra : 1));
      if (ms > o.endMs && !body.classList.contains('sung')) { // Once: finding its place makes the page lay itself out.
        place();
        body.classList.add('sung');
      }
      if (ms > words().at(-1).endMs + 100) finish();
    }
    const loose = from === null && stretchBy(passed);
    running = from !== null || loose;
    if (running) requestAnimationFrame(step);
  }

  function run() {
    if (running) return;
    running = true;
    last = performance.now();
    requestAnimationFrame(step);
  }

  /**
   * A word that's pressed grows for as long as it's held, then springs back. The light waits at the end of the held
   * letter, as it does when it's sung, and goes over the rest of the word afterwards. Says whether anything still moves.
   */
  function stretchBy(passed) {
    const seconds = passed / 1000;
    let moving = false;
    for (const row of rows) {
      const before = row.parts.reduce((sum, part) => sum + part.back, 0);
      for (const part of row.parts) {
        if (part === pressed) {
          const room = innerWidth - pitch.getBoundingClientRect().left - 12 - (row === long().row && part !== long() ? row.width + size * 0.5 : row.width + part.extra + before - part.back);
          part.back = Math.min(Math.max(part.back, room), part.back + EM_PER_SECOND * size * seconds);
          part.speed = 0;
          part.rest = Math.max(0, part.rest - seconds / 0.08);
        } else if (part.back || part.speed || part.rest < 1) {
          part.rest = Math.min(1, part.rest + seconds / 0.24);
          part.speed += (-part.back * 260 - part.speed * 19) * seconds; // Lands softly, with one small bounce.
          part.back += part.speed * seconds;
          if (Math.abs(part.back) < 0.3 && Math.abs(part.speed) < 6) part.back = part.speed = 0;
        } else continue;
        moving = true;
      }
      if (!moving) continue;
      // Next to the o, a word can only grow by taking room from it.
      const others = row.parts.reduce((sum, part) => sum + (part === long() ? 0 : part.back), 0);
      for (const part of row.parts) {
        const longer = Math.max(0, part.extra + part.back - (part === long() ? others : 0));
        pull(part, longer / size * 100);
        part.el.style.setProperty('--x', `${(part.reach + longer + part.rest * (part.width - part.reach + size / 2)).toFixed(1)}px`);
      }
    }
    if (pressed) { // Time only passes while something is sung.
      at += seconds * 0.05;
      mouth.look(SLICES, 0.5 - 0.5 * Math.cos(Math.acos(1 - 2 * REST) + (at - REST) * Math.PI), up);
    }
    // The field is away while the o around it changes.
    const open = long().row.parts.every((part) => !part.back);
    if (open !== body.classList.contains('sung')) {
      if (open) place();
      body.classList.toggle('sung', open);
    }
    return moving || Boolean(pressed);
  }

  const press = (e) => {
    const part = words().find((p) => p.el === e.target.closest?.('.w'));
    if (!part || from !== null || calm.matches || e.button) return;
    e.preventDefault();
    pressed = part;
    run();
  };
  const release = () => { pressed = null; };
  const hurry = () => { if (from !== null) finish(); }; // Someone's in a hurry: it's all there with the first click or key.
  const resize = () => { fit(); if (from === null) finish(); };
  const below = new ResizeObserver(resize); // The text there changes when a link doesn't work, and then the headline moves.

  async function start() {
    const fonts = await document.fonts.load('700 40px Held').catch(() => []);
    if (left) return;
    if (!fonts.length) { // The o can't stretch, so the field stands on its own.
      build();
      for (const part of words()) part.el.parentNode.classList.replace('live', 'done');
      body.classList.add('plain');
      look(SLICES);
      return;
    }
    fit();
    addEventListener('resize', resize);
    for (const text of pitch.parentElement.querySelectorAll(':scope > p')) below.observe(text);
    pitch.addEventListener('pointerdown', press);
    addEventListener('pointerup', release);
    addEventListener('pointercancel', release);
    addEventListener('pointerdown', hurry);
    addEventListener('keydown', hurry);
    if (calm.matches) return finish();
    look(1);
    from = performance.now() + 400;
    run();
  }
  look(calm.matches ? SLICES : 1);
  start();

  /** Call when a song takes over. */
  return () => {
    left = true;
    below.disconnect();
    removeEventListener('resize', resize);
    removeEventListener('pointerup', release);
    removeEventListener('pointercancel', release);
    removeEventListener('pointerdown', hurry);
    removeEventListener('keydown', hurry);
    body.classList.remove('sung', 'plain');
    put({ left: null, top: null, width: null, height: null, '--o': null });
    field.querySelector('input').placeholder = hint;
    pitch.replaceChildren();
  };
}
