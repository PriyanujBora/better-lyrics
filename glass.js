// Liquid glass. A pane is flat in the middle and rounds off at its rim, and the rim bends what's behind it
// the way real glass does (Snell's law, at 1.5 like window glass).

/** How far light is thrown sideways, `x` going from 0 at the edge to 1 where the pane is flat. */
function bend(x) {
  const i = 1 - Math.min(1, Math.max(0.012, x));
  const steep = Math.atan(i ** 3 / (1 - i ** 4) ** 0.75);
  return Math.sin(steep - Math.asin(Math.sin(steep) / 1.5));
}

/**
 * The way to bend whatever the page has behind an element, lyrics included. Only Chrome, Edge and the
 * Windows app can do it. Other browsers claim they can and then show nothing, so they are asked by name;
 * they keep the frosted look from the style sheet.
 */
const canBend = () => navigator.userAgentData?.brands.some(({ brand }) => brand === 'Chromium');

const SVG = 'http://www.w3.org/2000/svg';
const node = (tag, set) => {
  const made = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(set)) made.setAttribute(name, value);
  return made;
};

/**
 * A picture that says, for every point of the pane, where its light comes from: red for sideways, green for
 * up and down, half meaning "straight through". All four corners are alike, so only one is worked out.
 */
function drawMap(width, height, radius, rim, depth, most) {
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const g = canvas.getContext('2d');
  const map = g.createImageData(width, height);
  const halfW = width / 2, halfH = height / 2;
  const round = Math.min(Math.max(radius, rim * 1.2), halfW, halfH); // Rounder than the pane, so corners don't crease.
  const edge = (x, y, r) => {
    const qx = x - halfW + r, qy = y - halfH + r;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  };
  for (let row = 0; row < Math.ceil(halfH); row++) {
    for (let col = 0; col < Math.ceil(halfW); col++) {
      const x = halfW - col - 0.5, y = halfH - row - 0.5; // From the middle; both positive.
      const inside = -edge(x, y, Math.min(radius, halfH)) / rim;
      let sideways = 0, down = 0;
      if (inside < 1) {
        const nx = edge(x + 1, y, round) - edge(x - 1, y, round), ny = edge(x, y + 1, round) - edge(x, y - 1, round);
        const thrown = bend(inside) * depth / most / (Math.hypot(nx, ny) || 1);
        sideways = nx * thrown * 127;
        down = ny * thrown * 127;
      }
      // In the top left corner, inwards is right and down.
      for (const [px, sx] of [[col, 1], [width - 1 - col, -1]]) {
        for (const [py, sy] of [[row, 1], [height - 1 - row, -1]]) {
          map.data.set([128 + sideways * sx, 128 + down * sy, 128, 255], (py * width + px) * 4);
        }
      }
    }
  }
  g.putImageData(map, 0, 0);
  return canvas.toDataURL();
}

const SPLIT = 0.06; // Glass bends blue a little more than red, which gives its edge a thin rainbow.
const only = (row) => [0, 1, 2].map((i) => (i === row ? `${[0, 1, 2].map((j) => +(i === j)).join(' ')} 0 0` : '0 0 0 0 0')).join(' ') + ' 0 0 0 1 0';

let count = 0;

/**
 * Make `el` a pane of glass, now and at whatever size it becomes. `cut` gets its height and says how it's cut:
 * how round its corners are, how wide its rim is, how far that throws the light, and how frosted it is.
 */
export function liquid(el, cut) {
  if (!canBend()) return;
  el.classList.add('bent');
  const svg = node('svg', { width: 0, height: 0, 'aria-hidden': true, style: 'position:absolute' });
  el.append(svg);
  let shape = '';
  new ResizeObserver(() => {
    const width = el.offsetWidth, height = el.offsetHeight;
    if (!width || !height || shape === `${width} ${height}`) return;
    shape = `${width} ${height}`;
    const { radius, rim, depth, frost } = cut(height);
    const most = depth * 0.75; // The rim never throws light further than this.
    const all = { x: 0, y: 0, width, height };
    const id = `glass-${++count}`; // A new name, because browsers remember what a filter looked like.
    const filter = node('filter', { id, ...all, filterUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' });
    filter.append(
      node('feGaussianBlur', { in: 'SourceGraphic', stdDeviation: frost, result: 'soft' }),
      node('feImage', { ...all, href: drawMap(width, height, radius, rim, depth, most), preserveAspectRatio: 'none', result: 'map' }),
      ...['red', 'green', 'blue'].flatMap((colour, i) => [
        node('feDisplacementMap', { in: 'soft', in2: 'map', scale: most * 2 * (1 + SPLIT * (i - 1)), xChannelSelector: 'R', yChannelSelector: 'G' }),
        node('feColorMatrix', { values: only(i), result: colour }),
      ]),
      node('feBlend', { in: 'red', in2: 'green', mode: 'screen', result: 'both' }),
      node('feBlend', { in: 'both', in2: 'blue', mode: 'screen' }),
    );
    svg.replaceChildren(filter);
    el.style.backdropFilter = `url(#${id})`;
  }).observe(el);
}
