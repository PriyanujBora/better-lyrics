// Liquid glass. Every pane is a round o, or an o that's held: its two ends are always the same, and only what's between
// them gets longer. So the lens and the light on it are worked out once, for one o. They fit every pane at any length,
// even while it's being pulled.

const HIGH = 128; // The o is drawn this many points high.
const R = HIGH / 2;
const EDGE = 1.3; // At its rim, glass throws light this far towards its middle, in radii...
const RIM = 12; // ...and it falls off this steeply, so the middle is flat and clear. A rounder lens makes blobs of letters.
const GAIN = 1.25; // Glass gathers light.
const SPLIT = 0.06; // It bends blue a little more than red, which gives its edge a thin rainbow.

/** A picture whose points are worked out one by one, each as a single number: this runs before the page can show anything. */
function draw(width, height, point) {
  const picture = new ImageData(width, height);
  const points = new Uint32Array(picture.data.buffer);
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++) points[i++] = point(x + 0.5, y + 0.5);
  return picture;
}
const colour = (red, green, blue, alpha) => Math.round(red) | Math.round(green) << 8 | blue << 16 | Math.round(alpha) << 24;

/** The address of a picture, or of the part of it that starts at `from`. */
function address(picture, from = 0, width = picture.width) {
  const canvas = Object.assign(document.createElement('canvas'), { width, height: picture.height });
  canvas.getContext('2d', { willReadFrequently: true }).putImageData(picture, -from, 0); // Off the graphics card, or getting it back takes longer than drawing it.
  return canvas.toDataURL();
}

/**
 * Where the light at every point of an o comes from: red for sideways, green for up and down, half for straight through.
 * In three pieces: its first end, a slice from its middle to pull long, and its last end. The fourth is a whole one, for
 * panes that are round: with one picture instead of three there's a sixth less to do for every frame.
 */
function drawLens() {
  const point = (x, y) => {
    const r = Math.max(1e-6, Math.hypot(x, y));
    const thrown = Math.min(1, r) ** RIM / r * -127;
    return colour(128 + x * thrown, 128 + y * thrown, 128, 255);
  };
  const whole = draw(HIGH, HIGH, (x, y) => point(x / R - 1, y / R - 1));
  return [address(whole, 0, R), address(draw(2, HIGH, (x, y) => point(0, y / R - 1))), address(whole, R, R), address(whole)];
}

const LAMP = [-0.71, -0.71]; // Up and to the left.
const FADE = 0.7; // Along a held o, light gets this much weaker on its way from the end it falls on.

/**
 * The light on an o, the way it falls on a drop of glass: a thin bright line where its rim faces the lamp, and a weaker
 * one where that light comes out again on the other side. In between, the rim has none: a line all the way round looked
 * like a white border. Under each line a soft glow, a faint one all round where the rim curves away, and a little shade
 * inside the side away from the lamp, which makes the glass look thick. `middle` is how much of the picture there is to
 * pull wide.
 */
function drawLight(middle = R) {
  const near = (d, wide) => Math.exp(-d / wide);
  return draw(HIGH + middle, HIGH + 2, (px, py) => {
    const x = px < R ? px / R - 1 : px > R + middle ? (px - middle) / R - 1 : 0;
    const y = py < R ? py / R - 1 : py > R + 2 ? (py - 2) / R - 1 : 0;
    const r = Math.max(1e-6, Math.hypot(x, y));
    const inside = Math.min(1, Math.max(0, (1 - r) * R + 0.5));
    if (!inside) return 0;
    const deep = Math.max(0, 1 - r);
    const facing = (x * LAMP[0] + y * LAMP[1]) / r;
    const along = middle > 2 ? Math.min(1, Math.max(0, (px - R) / middle)) * FADE : 0;
    const lit = Math.max(0, facing) ** 5 * (1 - along);
    const out = Math.max(0, -facing) ** 6 * (middle > 2 ? 1 - FADE + along : 1);
    const line = Math.exp(-(((deep - 0.024) / 0.022) ** 2));
    const white = Math.min(1, line * (lit + 0.55 * out) + near(deep, 0.12) * 0.3 * lit + near(deep, 0.25) * 0.14 * out + near(deep, 0.08) * 0.04);
    const all = white + near(deep, 0.1) * 0.1 * Math.max(0, -facing) * (1 - white); // Light over shade.
    return all && colour(255 * white / all, 255 * white / all, Math.round(255 * white / all), 255 * inside * all);
  });
}

/**
 * The way to bend whatever the page has behind an element, lyrics included. Only Chrome, Edge and the
 * Windows app can do it. Other browsers claim they can and then show nothing, so they are asked by name;
 * they keep the frosted look from the style sheet.
 */
const canBend = navigator.userAgentData?.brands.some(({ brand }) => brand === 'Chromium');
const small = matchMedia('(pointer: coarse)'); // A phone does this for every frame, and bending once is a third of the work.

const SVG = 'http://www.w3.org/2000/svg';
const node = (tag, set, children = []) => {
  const made = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(set)) made.setAttribute(name, value);
  made.append(...children);
  return made;
};
/** Colours with only some of red, green and blue left, and brighter by `gain`. */
const only = (keep, gain = GAIN) => `${keep.map((on, i) => `${[0, 1, 2].map((j) => (i === j ? on * gain : 0)).join(' ')} 0 0`).join(' ')} 0 0 0 1 0`;

let lens, lights;
let count = 0;
const panes = new Set(); // What each pane does to catch up with its --glass.

/** Panes whose --glass changed all at once, without a transition, bend as much as it says. */
export function gather() {
  for (const follow of panes) follow();
}

/**
 * Make `el` a pane of glass, now and whenever its size changes. Its style sheet says how high its o is, in --o.
 * `frost` is how rough the glass is, in pixels. `round`: it's an o, so it needs the light for that.
 * `slot`: what it slides out of when it's pulled. That gets both lights, and the last end of each once more.
 * Without the `lens` it only gets the light, which also fits something taller than its o.
 */
export function liquid(el, { frost = 2, round = false, slot = null, lens: bent = true } = {}) {
  lights ??= [['--light', drawLight()], ['--round', drawLight(2)]].flatMap(([name, all]) => [[name, address(all)], [`${name}-end`, address(all, all.width - R, R)]]);
  for (const [name, url] of lights) if (slot || name === (round ? '--round' : '--light')) (slot ?? el).style.setProperty(name, `url(${url})`);
  if (!canBend || !bent) return;
  const id = `glass-${++count}`;
  const pieces = (lens ??= drawLens()).map((href, i) => node('feImage', { href, preserveAspectRatio: 'none', x: 0, y: 0, result: i === 3 ? 'lens' : `piece${i}` }));
  const three = [...pieces.slice(0, 3), node('feMerge', { result: 'lens' }, [1, 0, 2].map((i) => node('feMergeNode', { in: `piece${i}` })))];
  const shift = (more) => ({ in: 'SourceGraphic', in2: 'lens', xChannelSelector: 'R', yChannelSelector: 'G', 'data-more': more });
  const bends = (small.matches ? [0] : [-SPLIT, 0, SPLIT]).map((more) => node('feDisplacementMap', shift(1 + more)));
  const tints = [];
  const tint = (keep, set) => {
    const matrix = node('feColorMatrix', { values: only(keep), ...set });
    tints.push([matrix, keep]);
    return matrix;
  };
  const rough = node('feGaussianBlur', { stdDeviation: frost }); // Last, so it also smooths what bending leaves ragged.
  const filter = node('filter', { id, x: 0, y: 0, filterUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' }, [
    ...three,
    ...(bends.length === 1 ? [bends[0], tint([1, 1, 1])] : [
      ...bends.flatMap((pass, i) => [pass, tint([0, 1, 2].map((j) => +(i === j)), { result: `colour${i}` })]),
      node('feBlend', { in: 'colour0', in2: 'colour1', mode: 'screen', result: 'both' }),
      node('feBlend', { in: 'both', in2: 'colour2', mode: 'screen' }),
    ]),
    rough,
  ]);
  el.append(node('svg', { 'aria-hidden': true, style: 'position:absolute;width:0;height:0' }, [filter])); // Any larger and it would catch clicks.
  el.style.backdropFilter = `url(#${id})`;

  // A pane that gathers or lets go (--glass) bends, frosts and brightens what's behind it by that much. Every frame of
  // its transition, in its own window: the floating one keeps going while the page that opened it is hidden.
  let high = 0;
  let much = 1;
  const bend = () => {
    for (const pass of bends) pass.setAttribute('scale', EDGE * high * pass.dataset.more * much);
    rough.setAttribute('stdDeviation', frost * much);
    for (const [matrix, keep] of tints) matrix.setAttribute('values', only(keep, 1 + (GAIN - 1) * much));
  };
  const follow = () => {
    const now = parseFloat(el.ownerDocument.defaultView.getComputedStyle(el).getPropertyValue('--glass'));
    const next = Number.isFinite(now) ? now : 1;
    if (next === much) return;
    much = next;
    bend();
  };
  panes.add(follow);
  let moving = 0;
  const frame = () => {
    follow();
    if (moving) el.ownerDocument.defaultView.requestAnimationFrame(frame);
  };
  const mine = (e) => e.target === el && e.propertyName === '--glass';
  el.addEventListener('transitionrun', (e) => { if (mine(e) && !moving++) frame(); });
  for (const name of ['transitionend', 'transitioncancel']) {
    el.addEventListener(name, (e) => {
      if (!mine(e)) return;
      moving = Math.max(0, moving - 1);
      follow();
    });
  }

  const put = (what, set) => { for (const [name, value] of Object.entries(set)) what.setAttribute(name, value); };
  new ResizeObserver(([{ borderBoxSize: [{ inlineSize: width, blockSize: height }] }]) => {
    if (!width || !height) return;
    const end = height / 2;
    if (width - height < 0.5) {
      if (!pieces[3].isConnected) {
        three.forEach((part) => part.remove());
        filter.prepend(pieces[3]);
      }
    } else if (pieces[3].isConnected) {
      pieces[3].remove();
      filter.prepend(...three);
    }
    put(filter, { width, height });
    // The middle goes a little under both ends, so there's no seam.
    [[0, end], [end - 1, Math.max(0, width - height) + 2], [width - end, end], [0, width]].forEach(([x, wide], i) => put(pieces[i], { x, width: wide, height }));
    high = height;
    follow();
    bend();
  }).observe(el, { box: 'border-box' });
}
