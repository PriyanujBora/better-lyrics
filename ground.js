// What's behind the words: the song's cover, cut into a few flat shapes and then held. It's treated the way a sung
// vowel is: a thin slice of it is pulled sideways until it fills the window. Which slice depends on how far the song
// has got.

import { breathe } from './lib.js';

const SLICES = 16;           // How many times wider than the window a held cover is.
const WIDE = 48, HIGH = 160; // A cover is cut on a grid of this size...
const FINE = 64, TALL = 8;   // ...and printed this many times finer. It's pulled wide, so it needs the most in that direction.
const COLOURS = 6;
const PULL_MS = 1500;

// ---------- colour (OKLab, where equal steps look equal) ----------

const lit = (c) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const shown = (c) => Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));

function toLab(r, g, b) {
  [r, g, b] = [lit(r), lit(g), lit(b)];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

function toRgb(L, a, b) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
    .map((c) => shown(Math.min(1, Math.max(0, c))));
}

/**
 * The inks to print a cover with. They're dark enough for white words to be easy to read, but what was lighter
 * stays lighter. Even words that aren't sung yet, at 46% white, get three to one or better. Strong colours are
 * calmed the most, so none shouts.
 */
function toInks(colours, shares) {
  const middle = colours.reduce((sum, [L], i) => sum + L * shares[i], 0);
  return colours.map(([L, a, b], i) => {
    const strong = Math.hypot(a, b) * 1.15;
    const calm = 1.15 / Math.hypot(1, strong / 0.085);
    const light = Math.min(0.42, Math.max(0.12, 0.3 + (L - middle) * 0.45));
    return { rgb: toRgb(light, a * calm, b * calm), chroma: strong * calm / 1.15, hue: Math.atan2(b, a) * 180 / Math.PI, share: shares[i] };
  });
}

// ---------- cutting ----------

/** The few colours that sum a picture up, and which of them each point is closest to. `lab` has three numbers a point. */
function sumUp(lab) {
  const points = lab.length / 3;
  const colours = new Float64Array(COLOURS * 3);
  const apart = (i, c) => {
    const L = lab[i * 3] - colours[c * 3], a = lab[i * 3 + 1] - colours[c * 3 + 1], b = lab[i * 3 + 2] - colours[c * 3 + 2];
    return L * L + 2 * (a * a + b * b);
  };

  // Start with colours that are far from each other...
  const far = new Float64Array(points).fill(Infinity);
  for (let c = 0, at = 0; c < COLOURS; c++) {
    for (let k = 0; k < 3; k++) colours[c * 3 + k] = lab[at * 3 + k];
    let left = 0;
    for (let i = 0; i < points; i += 3) left += far[i] = Math.min(far[i], apart(i, c));
    left /= 2;
    for (at = 0; at < points - 3 && (left -= far[at]) > 0;) at += 3;
  }
  // ...then move each to the middle of what's closest to it, a few times.
  const which = new Uint8Array(points);
  const sums = new Float64Array(COLOURS * 4);
  for (let turn = 0; turn < 8; turn++) {
    sums.fill(0);
    for (let i = 0; i < points; i += turn < 7 ? 2 : 1) {
      let best = 0, least = Infinity;
      for (let c = 0; c < COLOURS; c++) {
        const d = apart(i, c);
        if (d < least) {
          least = d;
          best = c;
        }
      }
      which[i] = best;
      for (let k = 0; k < 3; k++) sums[best * 4 + k] += lab[i * 3 + k];
      sums[best * 4 + 3]++;
    }
    for (let c = 0; c < COLOURS; c++) for (let k = 0; k < 3; k++) if (sums[c * 4 + 3]) colours[c * 3 + k] = sums[c * 4 + k] / sums[c * 4 + 3];
  }
  const each = Array.from({ length: COLOURS }, (_, c) => c);
  return { colours: each.map((c) => [...colours.subarray(c * 3, c * 3 + 3)]), shares: each.map((c) => sums[c * 4 + 3] / points), which };
}

/** Bits and pieces go: every point takes the most common colour around it, looking further up and down than sideways. */
function tidy(which, reach) {
  const out = new Uint8Array(which.length);
  const count = new Uint16Array(COLOURS);
  for (let x = 0; x < WIDE; x++) {
    count.fill(0);
    const row = (y, sign) => {
      if (y < 0 || y >= HIGH) return;
      for (let near = Math.max(0, x - 1); near <= Math.min(WIDE - 1, x + 1); near++) count[which[y * WIDE + near]] += sign;
    };
    for (let y = 0; y < reach; y++) row(y, 1);
    for (let y = 0; y < HIGH; y++) {
      row(y + reach, 1);
      row(y - reach - 1, -1);
      let best = which[y * WIDE + x];
      for (let c = 0; c < COLOURS; c++) if (count[c] > count[best]) best = c;
      out[y * WIDE + x] = best;
    }
  }
  return out;
}

const FAR = 24;

/** Every point becomes the middle of what's up to `reach` before and after it. `step` is 1 along the rows, WIDE down the columns. */
function even(field, step, reach) {
  const length = step === 1 ? WIDE : HIGH;
  const line = new Float32Array(length);
  for (let first = 0; first < field.length / length; first++) {
    const from = step === 1 ? first * WIDE : first;
    for (let n = 0; n < length; n++) line[n] = field[from + n * step];
    const at = (n) => line[Math.min(length - 1, Math.max(0, n))];
    let sum = 0;
    for (let n = -reach; n <= reach; n++) sum += at(n);
    for (let n = 0; n < length; n++) {
      field[from + n * step] = sum / (2 * reach + 1);
      sum += at(n + reach + 1) - at(n - reach);
    }
  }
}

/** How deep every point is inside the shapes of one colour, counted up and down; below zero is how far outside. */
function depth(which, colour) {
  const deep = new Float32Array(which.length);
  for (let x = 0; x < WIDE; x++) {
    for (const step of [1, -1]) {
      let run = 0;
      for (let n = 0, y = step > 0 ? 0 : HIGH - 1; n < HIGH; n++, y += step) {
        const i = y * WIDE + x;
        const inside = which[i] === colour;
        if (!n) run = inside ? FAR : -FAR; // What touches the edge of the picture goes on outside it.
        else if (inside) run = run > 0 ? Math.min(FAR, run + 1) : 0.5;
        else run = run < 0 ? Math.max(-FAR, run - 1) : -0.5;
        deep[i] = step > 0 ? run : inside ? Math.min(deep[i], run) : Math.max(deep[i], run);
      }
    }
  }
  // So edges run in long, clean lines, level ones as well as upright ones.
  even(deep, 1, 2);
  even(deep, WIDE, 4);
  even(deep, WIDE, 4);
  return deep;
}

/** What's left of a flat piece where one ink is at least as deep as another. A piece is a list of corners: x, y and the depth of every ink. */
function trim(piece, mine, other) {
  let deeper = 0;
  for (const p of piece) if (p[mine] >= p[other]) deeper++;
  if (deeper === piece.length) return piece;
  const left = [];
  if (deeper) {
    piece.forEach((p, n) => {
      const q = piece[(n + 1) % piece.length], a = p[mine] - p[other], b = q[mine] - q[other];
      if (a >= 0) left.push(p);
      if (a >= 0 !== b >= 0) left.push(p.map((v, k) => v + (q[k] - v) * a / (a - b)));
    });
  }
  return left;
}

/** Print the shapes, each in its ink. The deepest ink at a place wins, and depth runs straight from point to point. `best` is which one that is. */
function print(which, inks) {
  const depths = inks.map((_, ink) => depth(which, ink));
  const best = new Uint8Array(which.length);
  for (let ink = 1; ink < COLOURS; ink++) for (let i = 0; i < best.length; i++) if (depths[ink][i] > depths[best[i]][i]) best[i] = ink;
  const shapes = inks.map(() => new Path2D());
  const corner = (x, y) => [x * FINE, y * TALL, ...depths.map((deep) => deep[y * WIDE + x])];
  for (let x = 0; x < WIDE - 1; x++) {
    let since = 0;
    for (let y = 0; y < HIGH - 1; y++) {
      const i = y * WIDE + x, ink = best[i];
      const whole = best[i + 1] === ink && best[i + WIDE] === ink && best[i + WIDE + 1] === ink;
      if (whole) {
        // Squares of one ink go together in a tall one.
        if (y < HIGH - 2 && best[i + 2 * WIDE] === ink && best[i + 2 * WIDE + 1] === ink) continue;
        shapes[ink].rect(x * FINE, since * TALL, FINE, (y + 1 - since) * TALL);
      } else {
        const [a, b, c, d] = [corner(x, y), corner(x + 1, y), corner(x, y + 1), corner(x + 1, y + 1)];
        for (const half of [[a, b, c], [b, d, c]]) {
          for (let mine = 2; mine < 2 + COLOURS; mine++) {
            let piece = half;
            for (let other = 2; other < 2 + COLOURS && piece.length; other++) if (other !== mine) piece = trim(piece, mine, other);
            piece.forEach(([px, py], n) => (n ? shapes[mine - 2].lineTo(px, py) : shapes[mine - 2].moveTo(px, py)));
          }
        }
      }
      since = y + 1;
    }
  }
  const canvas = Object.assign(document.createElement('canvas'), { width: (WIDE - 1) * FINE, height: (HIGH - 1) * TALL });
  const g = canvas.getContext('2d', { alpha: false });
  g.globalCompositeOperation = 'lighter'; // A point on an edge gets a share of both inks, so no dark seam shows.
  inks.forEach(({ rgb }, ink) => {
    g.fillStyle = `rgb(${rgb})`;
    g.fill(shapes[ink]);
  });
  g.globalCompositeOperation = 'source-over';
  return { canvas, best };
}

/** Where the picture is in a video's still, as [x, y, width, height]. Next to it there can be black bars, which would leave the ground plain. */
function withoutBars(picture) {
  const SIZE = 96;
  const { naturalWidth: wide, naturalHeight: high } = picture;
  const small = Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE }).getContext('2d', { willReadFrequently: true });
  small.drawImage(picture, 0, 0, SIZE, SIZE);
  const { data } = small.getImageData(0, 0, SIZE, SIZE);
  /** How many rows (`step` 1) or columns (`step` SIZE) are black, counted from one side. */
  const bar = (step, back) => {
    const across = SIZE + 1 - step;
    for (let n = 0; n < SIZE; n++) for (let k = 0; k < SIZE; k++) {
      const i = ((back ? SIZE - 1 - n : n) * across + k * step) * 4;
      if (Math.max(data[i], data[i + 1], data[i + 2]) > 22) return n && n + 1; // Its edge is half black.
    }
    return SIZE;
  };
  const [top, bottom, left, right] = [bar(1), bar(1, true), bar(SIZE), bar(SIZE, true)].map((n) => n / SIZE);
  if (1 - left - right < 0.25 || 1 - top - bottom < 0.25) return [0, 0, wide, high]; // It's just dark.
  return [left * wide, top * high, (1 - left - right) * wide, (1 - top - bottom) * high];
}

/** A cover, or our own when there's none, ready to be held. */
async function hold(picture) {
  const grid = Object.assign(document.createElement('canvas'), { width: WIDE, height: HIGH });
  const g = grid.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  if (picture) g.drawImage(picture, ...withoutBars(picture), 0, 0, WIDE, HIGH);
  else {
    g.scale(WIDE / 100, HIGH / 100);
    for (const [shape, colour] of MOUTH) {
      g.fillStyle = colour;
      g.fill(new Path2D(shape), 'evenodd');
    }
  }
  const { data } = g.getImageData(0, 0, WIDE, HIGH);
  const lab = new Float32Array(WIDE * HIGH * 3);
  for (let i = 0; i < WIDE * HIGH; i++) lab.set(toLab(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]), i * 3);
  await breathe();
  const { colours, which, shares } = sumUp(lab);
  const inks = toInks(colours, shares);
  const tidied = tidy(tidy(tidy(which, 5), 6), 6);
  await breathe();
  const { canvas, best } = print(tidied, inks);
  return {
    el: canvas,
    look: (slices, at) => { canvas.style.transform = `translateX(${(-(slices - 1) * at * 100).toFixed(3)}%) scaleX(${slices.toFixed(4)})`; },
    // The ink that says most about the cover: colourful, and plenty of it.
    main: inks.reduce((a, b) => (b.chroma * b.share ** 0.5 > a.chroma * a.share ** 0.5 ? b : a)),
    // The ones along the top and the bottom of what's shown when the song is at `at`.
    ends: (at) => [0, HIGH - 1].map((row) => inks[best[row * WIDE + Math.round(((SLICES - 1) * at + 0.5) / SLICES * (WIDE - 1))]]),
  };
}

// ---------- our own cover, for when there isn't one: a mouth, singing ----------

/**
 * Shapes in a square of 100 by 100, back to front. The lips lie over the tongue, with a hole for the opening.
 * The start page moves the picture up or down a little, so it goes on above and below the square.
 */
const LIPS = 'M2 50C16 30 32 15 42 16C46 16 48 19 50 19C52 19 54 16 58 16C68 15 84 30 98 50C86 76 68 89 50 89C32 89 14 76 2 50Z';
const MOUTH = [
  ['M0-40H100V140H0Z', '#470a1e'],
  ['M-20 19C16 1 84 1 120 19V92C84 110 16 110-20 92Z', '#6d1230'],
  [LIPS, '#23040f'],
  ['M17 68C20 55 28 48.2 38 48.2C45 48.2 48.5 48.6 50 51C51.5 48.6 55 48.2 62 48.2C72 48.2 80 55 83 68C74 80 62 84 50 84C38 84 26 80 17 68Z', '#d9566a'],
  [`${LIPS}M12 50C24 37 36 30 50 30C64 30 76 37 88 50C80 68 66 77 50 77C34 77 20 68 12 50Z`, '#c02746'],
];
export const TONGUE = 48.2; // Where the edge of the tongue is, where it's level.

/** At full colour and with sharp edges at any size, for the start page. `up` is in hundredths of the height. */
function mouth() {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  el.setAttribute('preserveAspectRatio', 'none');
  el.innerHTML = MOUTH.map(([shape, colour]) => `<path d="${shape}" fill="${colour}" fill-rule="evenodd"/>`).join('');
  return { el, look: (slices, at, up = 0) => el.setAttribute('viewBox', `${((100 - 100 / slices) * at).toFixed(3)} ${up.toFixed(2)} ${(100 / slices).toFixed(3)} 100`) };
}

// ---------- on the page ----------

const settled = (x) => 1 - (1 - x) ** 4;

/** `onEnds` hears which colours are along the top and the bottom edge whenever one changes, for what's above and below the page. */
export function createGround(holder, calm, onEnds) {
  let at = 0.5;
  let scene = null;
  let asked = 0;
  let ends = [];

  function lookUp() {
    const inks = scene.ends?.(at);
    if (!inks || inks.every((ink, i) => ink === ends[i])) return;
    ends = inks;
    onEnds(...inks.map((ink) => ink.rgb));
  }

  /** Put a scene over the one before it. It starts nearly whole and is pulled wide. */
  function show(next) {
    const old = [...holder.children];
    scene = next;
    holder.append(next.el);
    if (!old.length || calm.matches) next.slices = SLICES;
    else {
      const start = performance.now();
      next.slices = 1.3;
      const pull = () => {
        const done = Math.min(1, (performance.now() - start) / PULL_MS);
        next.slices = 1.3 * (SLICES / 1.3) ** settled(done); // Each moment as many times wider as the last.
        next.look(next.slices, at);
        if (done < 1 && next.el.isConnected) next.el.ownerDocument.defaultView.requestAnimationFrame(pull);
      };
      pull();
    }
    next.look(next.slices, at);
    lookUp();
    if (!old.length) return;
    next.el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: calm.matches ? 700 : 260, easing: 'ease-out' });
    setTimeout(() => old.forEach((el) => el.remove()), 800);
  }

  return {
    /** A cover, or null for our own. Gives back its main ink, or nothing if another cover was asked for since. */
    async cover(picture) {
      const mine = ++asked;
      const next = await hold(picture);
      if (mine !== asked) return null;
      show(next);
      return next.main;
    },
    /** The start page moves this one itself, with look(). */
    mouth() {
      scene = mouth();
      holder.replaceChildren(scene.el);
      return scene;
    },
    /** How far the song has got, from 0 to 1. */
    place(x) {
      if (x === at || !scene?.slices) return;
      at = x;
      scene.look(scene.slices, at);
      lookUp();
    },
    /** Call after moving to another window: a canvas isn't shown there until it's drawn on again. One point is enough. */
    moved() {
      const canvas = scene?.el;
      canvas?.getContext?.('2d').drawImage(canvas, 0, 0, 1, 1, 0, 0, 1, 1);
    },
  };
}
