// The landing page's scene: a meadow at dusk, with panes of glass over it. The graphics card does nearly
// all of the work. Glass bends the pixels that were just drawn, so it's live in every browser.
//
// The world is in metres: x goes right, y up, z away from the eye. Spots on the ground are stored as
// (side, z), where side runs from -1 to 1 across the view, so any window shape is covered evenly.

import { BEND } from './glass.js';

const NEAR = 1.45, FAR = 70, EYE = 1.18, ZOOM = 1.65;

const WORLD = `
  uniform vec4 view;    // width / height, horizon in clip space, time, pixels per clip unit
  uniform vec4 touch;   // where the pointer is on the ground (x, z), and how fast it moves
  uniform vec4 rings[3]; // ripples: x, z, radius, strength
  float hill(vec2 g) {
    float far = smoothstep(5., 48., g.y);
    return far * (1.5 * sin(g.x * .055 + .9) + .9 * sin(g.x * .12 - g.y * .06 + 2.) - .4) + .05 * sin(g.x * .9 + g.y * .7);
  }
  vec2 ground(float side, float z) { return vec2(side * z * max(view.x, 1.) / ${ZOOM.toFixed(2)} * 1.12, z); }
  vec4 project(vec3 p) {
    float y = (p.y - ${EYE.toFixed(2)}) * ${ZOOM.toFixed(2)} / p.z + view.y;
    return vec4(p.x * ${ZOOM.toFixed(2)} / p.z / view.x, y, p.z / ${(FAR * 1.2).toFixed(1)} * 2. - 1., 1.);
  }
  // Gusts cross from left to right in long, uneven fronts, like loudness over a song.
  float gust(vec2 g) {
    float t = view.z, z = g.y * .32;
    float a = sin(g.x * .52 - t * 1.05 + 1.4 * sin(z + t * .17));
    float b = sin(g.x * .19 - t * .52 - z * .8 + 2.);
    float c = sin(g.x * 1.3 - t * 1.9 + z * 2.1);
    float w = .5 + .5 * a;
    return clamp(w * w * (.62 + .38 * b) + .1 * c, 0., 1.);
  }
  // Which way the wind, the pointer and the ripples push a plant whose foot is at g.
  vec2 push(vec2 g, float seed) {
    float t = view.z, w = gust(g);
    vec2 way = vec2(.1 + .62 * w + (.05 + .06 * w) * sin(t * (2.1 + seed * 1.7) + seed * 40.), .1 * sin(t * .8 + g.x + seed * 9.));
    vec2 d = g - touch.xy;
    float reach = .1 * touch.y + .16;
    way += (touch.zw + normalize(d + 1e-4) * .28 * step(.001, dot(touch.zw, touch.zw))) * exp(-dot(d, d) / (reach * reach));
    for (int i = 0; i < 3; i++) {
      vec2 r = g - rings[i].xy;
      float away = length(r * vec2(1., .55)), off = (away - rings[i].z) / (.24 + .1 * rings[i].z);
      way += r / (away + .05) * rings[i].w * exp(-off * off);
    }
    return way;
  }
  vec3 sunset(float side) { return mix(vec3(.50, .58, .49), vec3(1., .76, .46), exp(-pow((side - .42) * 1.25, 2.))); }
`;

const SKY = `#version 300 es
  precision highp float;
  uniform vec4 view; uniform vec2 size; out vec4 color;
  ${WORLD.slice(WORLD.indexOf('vec3 sunset'))}
  float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y);
  }
  float cloud(vec2 p) { float v = 0., a = .5; for (int i = 0; i < 5; i++) { v += a * noise(p); p = p * mat2(1.6, 1.2, -1.2, 1.6) + 7.; a *= .5; } return v; }
  float ridge(float x, float n) { return noise(vec2(x * n, n * 7.)) * .6 + noise(vec2(x * n * 2.7, n * 3.)) * .28 + noise(vec2(x * n * 9., n)) * .07; }
  void main() {
    vec2 c = gl_FragCoord.xy / size * 2. - 1.;
    float up = max(0., (c.y - view.y) / (1. - view.y)), side = c.x * min(1., view.x);
    vec3 warm = sunset(side);
    vec3 sky = mix(warm, vec3(.47, .57, .50), smoothstep(.08, .42, up));
    sky = mix(sky, vec3(.135, .315, .355), smoothstep(.24, .78, up));
    sky = mix(sky, vec3(.062, .185, .235), smoothstep(.55, 1.1, up));
    // Long thin clouds, lit from below where they are low.
    float x = c.x * view.x;
    vec2 at = vec2(x * 1.1 + view.z * .006, 1.1 / (up + .16));
    float wisps = smoothstep(.46, .86, cloud(vec2(at.x * at.y * .42, at.y * 2.3)));
    sky = mix(sky, mix(warm * vec3(1.02, .93, .92), vec3(.46, .60, .60), smoothstep(.05, .6, up)), wisps * .62 * smoothstep(.0, .1, up) * (1. - smoothstep(.55, 1., up) * .75));
    // Hills far away, each paler than the one in front of it.
    for (int i = 0; i < 3; i++) {
      float n = float(i), top = .21 - n * .055 + (ridge(x + n * 13., 1.1 + n * .8) - .5) * (.17 - n * .02);
      float edge = 2.2 / size.y / (1. - view.y);
      vec3 tone = mix(mix(vec3(.33, .47, .45), vec3(.105, .235, .225), n / 2.), warm, (.38 - n * .1) * exp(-up * 6.));
      tone = mix(tone, warm * vec3(.62, .68, .62), smoothstep(.0, .13, top - up) * .42); // Mist in the valleys.
      sky = mix(tone, sky, smoothstep(-edge, edge, up - top));
    }
    color = vec4(sky + (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) - .5) / 200., 1.);
  }`;

const GRASS_COLOURS = `
  // The meadow's own light: deep at the foot, lit from behind at the tip, brighter where wind lays it over.
  vec3 meadow(vec2 g, float t, float seed, float wind) {
    float patches = .5 + .5 * sin(g.x * .7 + 1.7 * sin(g.y * .45)) * sin(g.y * .6 + seed);
    vec3 low = mix(vec3(.010, .050, .052), vec3(.022, .078, .062), patches);
    vec3 mid = mix(vec3(.055, .205, .160), vec3(.165, .30, .150), patches * .6 + seed * .4);
    vec3 top = mix(vec3(.31, .50, .30), vec3(.67, .69, .36), seed * .55 + patches * .35);
    float sun = exp(-pow(g.x / g.y * 1.65 / max(view.x, 1.) - .42, 2.) * 3.2);
    top = mix(top, vec3(1., .80, .42), .12 + sun * .5);
    vec3 c = mix(low, mid, smoothstep(0., .6, t));
    c = mix(c, top, smoothstep(.4, 1.05, t) * (.34 + .95 * wind));
    float haze = 1. - exp(-max(0., g.y - 4.) / 34.);
    return mix(c, sunset(g.x / g.y * 1.65 / view.x * min(1., view.x)) * vec3(.62, .70, .64), haze * .8);
  }`;

const GROUND = `#version 300 es
  precision highp float;
  ${WORLD}${GRASS_COLOURS}
  layout(location=0) in vec2 at; out vec3 tone;
  void main() {
    vec2 g = ground(at.x, at.y);
    tone = meadow(g, mix(.12, .78, smoothstep(3., 34., g.y)), .5, gust(g));
    gl_Position = project(vec3(g.x, hill(g), g.y));
  }`;

const BLADE = `#version 300 es
  precision highp float;
  ${WORLD}${GRASS_COLOURS}
  layout(location=0) in vec2 strip;  // -1 or 1 across, 0 to 1 along
  layout(location=1) in vec4 plant;  // side, z, two random numbers
  out vec3 tone;
  void main() {
    vec2 g = ground(plant.x, plant.y);
    float t = strip.y, r = plant.z, q = plant.w, wind = gust(g);
    float tall = mix(.34, .82, r * r) * mix(1., .72, smoothstep(6., 40., g.y));
    vec2 lean = push(g, q) + vec2((q - .5) * .62, (r - .5) * .4);
    lean /= max(1., length(lean) / 1.15);
    float bow = t * t * (.72 + .28 * t);
    vec3 p = vec3(g.x + lean.x * bow * tall, hill(g) + tall * (t - .42 * dot(lean, lean) * bow * t), g.y + lean.y * bow * tall);
    // Far blades are drawn at least about a pixel wide, or they would glitter.
    float wide = max(mix(.0052, .0105, q), .62 * g.y / (view.w * ${ZOOM.toFixed(2)}));
    p.x += strip.x * wide * (1. - pow(t, 1.8)) * (1. - .25 * t);
    tone = meadow(g, t, q, wind) * (1. + strip.x * .13 * (q > .5 ? 1. : -1.));
    gl_Position = project(p);
  }`;

const PLAIN = `#version 300 es
  precision mediump float; in vec3 tone; out vec4 color; void main() { color = vec4(tone, 1.); }`;

const FLOWER = `#version 300 es
  precision highp float;
  ${WORLD}
  layout(location=0) in vec2 corner; layout(location=1) in vec4 plant; layout(location=2) in vec2 kind; // which picture, size
  out vec2 uv; out float haze; out vec3 far;
  void main() {
    vec2 g = ground(plant.x, plant.y), lean = push(g, plant.w) * .8 + vec2((plant.w - .5) * .3, 0.);
    float tall = mix(.6, .98, plant.z), turn = -lean.x * .75;
    vec3 p = vec3(g.x + lean.x * tall * .75, hill(g) + tall * (1. - .3 * dot(lean, lean)), g.y);
    vec2 c = corner * kind.y;
    p.xy += mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * c;
    uv = vec2((kind.x + corner.x * .5 + .5) / 5., .5 - corner.y * .5);
    haze = .72 * (1. - exp(-max(0., g.y - 4.) / 30.));
    far = sunset(g.x / g.y) * vec3(.66, .72, .66);
    gl_Position = project(p);
  }`;
const STEM = `#version 300 es
  precision highp float;
  ${WORLD}${GRASS_COLOURS}
  layout(location=0) in vec2 strip; layout(location=1) in vec4 plant; out vec3 tone;
  void main() {
    vec2 g = ground(plant.x, plant.y), lean = push(g, plant.w) * .8 + vec2((plant.w - .5) * .3, 0.);
    float tall = mix(.6, .98, plant.z), t = strip.y;
    vec3 p = vec3(g.x + lean.x * tall * .75 * t * t, hill(g) + tall * (t - .3 * dot(lean, lean) * t * t), g.y);
    p.x += strip.x * max(.0032, .5 * g.y / (view.w * ${ZOOM.toFixed(2)}));
    tone = meadow(g, .25 + t * .5, .3, .3) * (1. + strip.x * .2);
    gl_Position = project(p);
  }`;
const PICTURE = `#version 300 es
  precision mediump float; uniform sampler2D art; in vec2 uv; in float haze; in vec3 far; out vec4 color;
  void main() { vec4 c = texture(art, uv); color = vec4(mix(c.rgb, far * c.a, haze), c.a); }`;

// Seeds in the air. Each follows its own loop, so nothing has to be kept track of.
const SEED = `#version 300 es
  precision highp float;
  uniform vec4 view; layout(location=0) in vec2 corner; layout(location=1) in vec4 seed; out vec2 uv; out float haze; out vec3 far; out float dummy;
  void main() {
    float t = view.z * (.018 + .02 * seed.z) + seed.w, life = fract(t), n = floor(t);
    float size = mix(.010, .030, seed.z * seed.z);
    vec2 p = vec2(mix(-1.25, 1.25, fract(seed.x + n * .37)) + life * .8, view.y - .55 + life * (.9 + seed.y * .7));
    p += vec2(.05 * sin(t * 31. + seed.x * 9.), .035 * sin(t * 43. + seed.y * 9.));
    float turn = .5 * sin(t * 37. + seed.x * 7.);
    p += mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * corner * size / vec2(view.x, 1.);
    uv = vec2((3. + corner.x * .5 + .5) / 5., .5 - corner.y * .5);
    haze = 1. - smoothstep(0., .12, life) * (1. - smoothstep(.75, 1., life)) * .9; far = vec3(0.);
    gl_Position = vec4(p, 0., 1.);
  }`;
const SEED_PICTURE = PICTURE.replace(/color = .*?;/, 'color = c * (1. - haze);');

const PANE = `#version 300 es
  precision highp float;
  uniform sampler2D back; uniform vec2 size;
  uniform vec4 box;    // middle and half size, in pixels, y up
  uniform vec4 shape;  // corner radius, width of the curved rim, how far it throws light, pixels per CSS pixel
  uniform vec3 look;   // how much is showing, how dark, how frosted
  out vec4 color;
  float edge(vec2 p, float r) { vec2 q = abs(p) - box.zw + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
  ${BEND}
  vec3 seen(vec2 p) { return texture(back, clamp(p, vec2(1.), size - 1.) / size).rgb; }
  void main() {
    vec2 f = gl_FragCoord.xy, p = f - box.xy;
    float d = edge(p, shape.x), one = shape.w;
    if (d > 26. * one) discard;
    vec3 behind = texelFetch(back, ivec2(f), 0).rgb;
    float shade = .2 * exp(-max(edge(p + vec2(0., 5. * one), shape.x), 0.) / (8. * one));
    behind *= 1. - shade * look.x;
    if (d > 1.) { color = vec4(behind, 1.); return; }
    // The slope is taken from a rounder shape, so light swirls around the corners without a crease.
    float r = min(max(shape.x, shape.y * 1.2), min(box.z, box.w));
    vec2 n = vec2(edge(p + vec2(1, 0), r) - edge(p - vec2(1, 0), r), edge(p + vec2(0, 1), r) - edge(p - vec2(0, 1), r));
    n /= max(length(n), 1e-4);
    float x = clamp(-d / shape.y, 0., 1.), thrown = bend(x) * shape.z * look.x;
    // Twelve looks through the glass: spread along the rim for a trace of colour, and around for the frosting.
    vec3 sum = vec3(0.), weight = vec3(0.);
    float curve = pow(1. - x, 3.), frost = (look.z + 5. * curve) * one; // Squeezed thin blades would make rings.
    for (int i = 0; i < 12; i++) {
      float k = (float(i) + .5) / 12., a = float(i) * 2.39996;
      vec3 w = max(vec3(0.), 1. - abs(k - vec3(.83, .5, .17)) * vec3(2.6, 2.2, 2.6));
      sum += w * seen(f - n * thrown * (.86 + .28 * k) + vec2(cos(a), sin(a)) * sqrt(k) * frost);
      weight += w;
    }
    vec3 c = sum / weight;
    c = mix(c, vec3(dot(c, vec3(.3, .6, .1))), -.12) * (1. - look.y) + .035;
    // Light from the upper left: a gleam in the curve, and a hairline on the edge.
    float lit = dot(n, normalize(vec2(-.5, .86)));
    c += curve * (.15 * max(lit, 0.) + .07 * max(-lit, 0.));
    float line = 1. - smoothstep(.55 * one, 1.45 * one, -d);
    c = mix(c, vec3(1.), line * mix(.14, lit > 0. ? .74 : .42, lit * lit));
    color = vec4(mix(behind, c, look.x * (1. - smoothstep(-.5, .5, d))), 1.);
  }`;

const COPY = `#version 300 es
  precision mediump float; uniform sampler2D art; out vec4 color; void main() { color = vec4(texelFetch(art, ivec2(gl_FragCoord.xy), 0).rgb, 1.); }`;

const FULL = `#version 300 es
  layout(location=0) in vec2 at; void main() { gl_Position = vec4(at, 0., 1.); }`;

/** Same numbers every time, so the meadow always looks the way it was composed. */
function dice(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Three poppies, a dandelion seed and a daisy, painted side by side. */
function paintFlowers() {
  const S = 192;
  const canvas = Object.assign(document.createElement('canvas'), { width: S * 5, height: S });
  const g = canvas.getContext('2d');
  const roll = dice(11);
  const cell = (i, draw) => { g.save(); g.translate(S * i + S / 2, S / 2); draw(); g.restore(); };
  const petal = (turn, long, wide, from, to) => {
    g.save();
    g.rotate(turn);
    const fill = g.createLinearGradient(0, 0, 0, -long);
    fill.addColorStop(0, from);
    fill.addColorStop(.75, to);
    fill.addColorStop(1, '#ff9a72');
    g.fillStyle = fill;
    g.beginPath();
    g.moveTo(0, 6);
    g.bezierCurveTo(-wide * .7, -long * .2, -wide, -long * .85, -wide * .42, -long * .96);
    g.quadraticCurveTo(-wide * .1, -long * 1.05, wide * .12, -long * .95);
    g.bezierCurveTo(wide * .95, -long * .92, wide * .75, -long * .2, 0, 6);
    g.fill();
    g.strokeStyle = 'rgb(120 16 18 / .22)';
    g.lineWidth = 1.3;
    for (let i = -3; i <= 3; i++) {
      g.beginPath();
      g.moveTo(0, 0);
      g.quadraticCurveTo(i * wide * .13, -long * .5, i * wide * .16, -long * (.8 + roll() * .08));
      g.stroke();
    }
    g.restore();
  };
  // A poppy seen from the side, like a cup.
  cell(0, () => {
    g.translate(0, 40);
    petal(-.5, 92, 60, '#7d1518', '#cf3a2c');
    petal(.5, 92, 60, '#7d1518', '#cf3a2c');
    petal(-.13, 86, 72, '#a51f1f', '#ea5238');
    petal(.22, 78, 66, '#b32522', '#f2613f');
  });
  // One turned towards us.
  cell(1, () => {
    g.scale(1, .82);
    for (const turn of [.4, 1.97, 3.54, 5.11]) petal(turn, 84, 66, '#6e1014', '#dd4430');
    g.fillStyle = '#1d1a1c';
    g.beginPath(); g.arc(0, 0, 15, 0, 7); g.fill();
    g.fillStyle = '#7d8a5a';
    g.beginPath(); g.arc(0, -1, 8, 0, 7); g.fill();
    g.fillStyle = '#2a2224';
    for (let i = 0; i < 22; i++) { const a = i / 22 * 6.283; g.beginPath(); g.arc(Math.cos(a) * 21, Math.sin(a) * 21, 2.1, 0, 7); g.fill(); }
  });
  // A bud.
  cell(2, () => {
    petal(.06, 62, 26, '#a51f1f', '#e2492f');
    const fill = g.createLinearGradient(-20, 0, 20, 0);
    fill.addColorStop(0, '#2c5a3a');
    fill.addColorStop(1, '#8fae62');
    g.fillStyle = fill;
    g.beginPath(); g.ellipse(-3, 4, 17, 34, .08, 0, 7); g.fill();
  });
  // A dandelion seed: a tuft of light on a thread.
  cell(3, () => {
    const glow = g.createRadialGradient(0, -22, 0, 0, -22, 62);
    glow.addColorStop(0, 'rgb(255 248 225 / .5)');
    glow.addColorStop(1, 'rgb(255 248 225 / 0)');
    g.fillStyle = glow;
    g.fillRect(-96, -96, 192, 192);
    g.strokeStyle = 'rgb(255 250 236 / .85)';
    g.lineCap = 'round';
    g.lineWidth = 2;
    for (let i = 0; i < 21; i++) {
      const a = -Math.PI / 2 + (i / 20 - .5) * 2.7, long = 50 + roll() * 12;
      g.beginPath(); g.moveTo(0, 12); g.quadraticCurveTo(Math.cos(a) * long * .4, 12 + Math.sin(a) * long * .7, Math.cos(a) * long, 12 + Math.sin(a) * long); g.stroke();
    }
    g.lineWidth = 2.6;
    g.beginPath(); g.moveTo(0, 12); g.lineTo(2, 66); g.stroke();
  });
  // A daisy.
  cell(4, () => {
    g.scale(1, .7);
    for (let i = 0; i < 17; i++) {
      g.save();
      g.rotate(i / 17 * 6.283 + roll() * .12);
      g.fillStyle = i % 3 ? '#fbf4e4' : '#ddd9cb';
      g.beginPath(); g.ellipse(0, -48, 10, 34, 0, 0, 7); g.fill();
      g.restore();
    }
    g.fillStyle = '#e9ab37';
    g.beginPath(); g.arc(0, 0, 21, 0, 7); g.fill();
    g.fillStyle = '#c47d22';
    g.beginPath(); g.arc(3, 6, 14, 0, 7); g.fill();
    g.fillStyle = '#f0bb4b';
    g.beginPath(); g.arc(-2, -3, 14, 0, 7); g.fill();
  });
  return canvas;
}

/** A value that follows another like a weight on a spring. */
const spring = (value = 0) => ({ value, speed: 0 });
function pull(s, to, stiff, drag, dt) {
  for (let i = 0; i < 3; i++) {
    s.speed += ((to - s.value) * stiff - s.speed * drag) * dt / 3;
    s.value += s.speed * dt / 3;
  }
}

/**
 * Draw the meadow on `canvas`. Each pane is { el, shown, radius, rim, dark, frost }: glass appears behind `el`
 * while `shown()` is true. Returns null if this browser can't, or { ripple, refresh, stop }.
 */
export function createMeadow(canvas, panes) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: true, depth: true, powerPreference: 'low-power' });
  if (!gl) return null;

  function program(vertex, fragment, names) {
    const made = gl.createProgram();
    for (const [type, code] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) console.error(gl.getShaderInfoLog(shader));
      gl.attachShader(made, shader);
    }
    gl.linkProgram(made);
    return { made, at: Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(made, name)])) };
  }
  const world = ['view', 'touch', 'rings'];
  const sky = program(FULL, SKY, ['view', 'size']);
  const copy = program(FULL, COPY, []);
  const land = program(GROUND, PLAIN, world);
  const blade = program(BLADE, PLAIN, world);
  const stem = program(STEM, PLAIN, world);
  const flower = program(FLOWER, PICTURE, world);
  const seed = program(SEED, SEED_PICTURE, ['view']);
  const pane = program(FULL, PANE, ['size', 'box', 'shape', 'look']);
  if (![sky, copy, land, blade, stem, flower, seed, pane].every((p) => gl.getProgramParameter(p.made, gl.LINK_STATUS))) return null;

  // ---------- shapes ----------

  const fill = (data, kind = gl.ARRAY_BUFFER) => {
    const buffer = gl.createBuffer();
    gl.bindBuffer(kind, buffer);
    gl.bufferData(kind, data, gl.STATIC_DRAW);
    return buffer;
  };
  /** `inputs` are [buffer, numbers each, once per plant?]. */
  function shape(...inputs) {
    const made = gl.createVertexArray();
    gl.bindVertexArray(made);
    inputs.forEach(([buffer, each, perPlant], i) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, each, gl.FLOAT, false, 0, 0);
      if (perPlant) gl.vertexAttribDivisor(i, 1);
    });
    return made;
  }
  const strip = (steps) => new Float32Array(Array.from({ length: steps + 1 }, (_, i) => [-1, i / steps, 1, i / steps]).flat());

  const roll = dice(7);
  const deep = (u) => NEAR * (FAR / NEAR) ** u;
  /** Front to back, so what's hidden is never coloured in. */
  const scatter = (count, from, to) => Array.from({ length: count }, () => [roll() * 2 - 1, deep(from + (to - from) * roll() ** .82), roll(), roll()]).sort((a, b) => a[1] - b[1]);
  const flat = (rows) => new Float32Array(rows.flat());

  const NEAR_BLADES = 5600, FAR_BLADES = 24000;
  const full = shape([fill(new Float32Array([-1, -1, 3, -1, -1, 3])), 2]);
  const nearShape = shape([fill(strip(6)), 2], [fill(flat(scatter(NEAR_BLADES, 0, .42))), 4, true]);
  const farShape = shape([fill(strip(2)), 2], [fill(flat(scatter(FAR_BLADES, .4, 1))), 4, true]);

  const COLS = 48, ROWS = 40, soil = [];
  for (let j = 0; j < ROWS; j++) {
    for (let i = 0; i <= COLS; i++) for (const row of [j, j + 1]) soil.push(i / COLS * 2 - 1, deep(row / ROWS * 1.08 - .04));
    // Each row ends where the next begins, with corners of no size.
    soil.push(1, deep((j + 1) / ROWS * 1.08 - .04), -1, deep((j + 1) / ROWS * 1.08 - .04));
  }
  const landShape = shape([fill(new Float32Array(soil)), 2]);

  // Flowers grow in drifts. Back to front, because their soft edges blend with what's behind.
  const drifts = Array.from({ length: 15 }, () => [roll() * 2.2 - 1.1, .06 + roll() * .72, .1 + roll() * .16]);
  const blooms = Array.from({ length: 520 }, () => {
    const [x, u, wide] = drifts[Math.floor(roll() * drifts.length)];
    const near = (a) => (roll() + roll() + roll() - 1.5) * a;
    const daisy = roll() < .24, kind = daisy ? 4 : [0, 0, 1, 1, 2][Math.floor(roll() * 5)];
    return { plant: [x + near(wide * 1.6), deep(Math.max(.05, u + near(wide * .8))), roll() * (daisy ? .5 : 1), roll()], kind: [kind, (daisy ? .030 : kind === 2 ? .044 : .054) * (.8 + roll() * .4)] };
  }).sort((a, b) => b.plant[1] - a.plant[1]);
  const corners = fill(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
  const plants = fill(flat(blooms.map((b) => b.plant)));
  const flowerShape = shape([corners, 2], [plants, 4, true], [fill(flat(blooms.map((b) => b.kind))), 2, true]);
  const stemShape = shape([fill(strip(5)), 2], [plants, 4, true]);
  const SEEDS = 34;
  const seedShape = shape([corners, 2], [fill(flat(Array.from({ length: SEEDS }, () => [roll(), roll(), roll(), roll()]))), 4, true]);
  gl.bindVertexArray(null);

  // ---------- pictures ----------

  const picture = (each) => {
    const made = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, made);
    each();
    for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, name, gl.CLAMP_TO_EDGE);
    return made;
  };
  const art = picture(() => {
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, paintFlowers());
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  });
  let behind = null; // What's under the panes, copied before they're drawn.
  // The sky changes so slowly that one painting of it does for several frames.
  let air = null, skyAge = Infinity;
  const easel = gl.createFramebuffer();

  // ---------- size ----------

  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const SHARPEST = 1.5, MOST_PIXELS = 1.8e6;
  let limit = SHARPEST; // Lowered if this computer can't keep up.
  let sharp = 1, width = 0, height = 0, horizon = 0;

  function resize() {
    // Never zero, or places on the ground would come out as no number at all, and nothing would grow.
    width = Math.max(1, canvas.clientWidth);
    height = Math.max(1, canvas.clientHeight);
    sharp = Math.min(devicePixelRatio || 1, limit, Math.sqrt(MOST_PIXELS / (width * height)));
    canvas.width = Math.max(1, Math.round(width * sharp));
    canvas.height = Math.max(1, Math.round(height * sharp));
    horizon = 1 - 2 * (width < 760 ? .60 : .585);
    for (const old of [behind, air]) gl.deleteTexture(old);
    [behind, air] = [gl.RGB8, gl.RGBA8].map((kind) => picture(() => {
      gl.texStorage2D(gl.TEXTURE_2D, 1, kind, canvas.width, canvas.height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }));
    gl.bindFramebuffer(gl.FRAMEBUFFER, easel);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, air, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    skyAge = Infinity;
  }

  resize();

  // ---------- touch ----------

  /** The spot on the ground under a place in the window. */
  function spot(x, y) {
    const up = 1 - y / height * 2 - horizon;
    const z = Math.min(FAR, Math.max(NEAR, (EYE - .55) * ZOOM / Math.max(.01, -up)));
    return { x: (x / width * 2 - 1) * (width / height) * z / ZOOM, z, onGround: up < -.02 };
  }
  const touch = { x: 0, z: 5, fast: spring(), deep: spring() };
  let aimed = null;
  const rings = [];
  const ripple = (x, y, strength = .8) => {
    if (calm.matches) return;
    const at = spot(x, Math.max(y, height * .72));
    rings.unshift({ x: at.x, z: at.z, age: 0, strength });
    rings.length = Math.min(3, rings.length);
  };
  const onMove = (e) => { aimed = spot(e.clientX, e.clientY); };
  const onDown = (e) => { if (!e.target.closest('a, button, input, form, #apps') && spot(e.clientX, e.clientY).onGround) ripple(e.clientX, e.clientY); };
  addEventListener('pointermove', onMove, { passive: true });
  addEventListener('pointerdown', onDown, { passive: true });

  // ---------- drawing ----------

  const glass = panes.map((p) => ({ ...p, show: spring(), box: null }));
  const ringData = new Float32Array(12);
  let time = 40, last = 0, frame = 0, stopped = false;

  function follow(dt) {
    let vx = 0, vz = 0;
    if (aimed?.onGround) {
      vx = Math.max(-6, Math.min(6, (aimed.x - touch.x) / dt / Math.max(1, aimed.z * .5)));
      vz = Math.max(-6, Math.min(6, (aimed.z - touch.z) / dt / Math.max(1, aimed.z * .5)));
      touch.x = aimed.x;
      touch.z = aimed.z;
    }
    pull(touch.fast, vx * .22, 46, 7, dt);
    pull(touch.deep, vz * .12, 46, 9, dt);
    for (const ring of rings) ring.age += dt;
    while (rings.length && rings.at(-1).age > 3.2) rings.pop();
  }

  function draw() {
    const look = [width / height, horizon, time, canvas.height / 2];
    const use = (p) => {
      gl.useProgram(p.made);
      gl.uniform4fv(p.at.view, look);
      if (p.at.touch) gl.uniform4f(p.at.touch, touch.x, touch.z, touch.fast.value, touch.deep.value);
      if (p.at.rings) gl.uniform4fv(p.at.rings, ringData);
    };
    ringData.fill(0);
    rings.forEach((r, i) => ringData.set([r.x, r.z, r.age * (1.3 + r.z * .42), r.strength * Math.min(1, r.age * 8) * Math.exp(-r.age * 1.5)], i * 4));

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT);

    if (skyAge++ > 5) {
      skyAge = 0;
      gl.bindFramebuffer(gl.FRAMEBUFFER, easel);
      gl.disable(gl.DEPTH_TEST);
      use(sky);
      gl.uniform2f(sky.at.size, canvas.width, canvas.height);
      gl.bindVertexArray(full);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.enable(gl.DEPTH_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    use(blade);
    gl.bindVertexArray(nearShape);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 14, Math.round(NEAR_BLADES * Math.min(1, .35 + width / height * .4)));
    gl.bindVertexArray(farShape);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 6, FAR_BLADES);
    use(stem);
    gl.bindVertexArray(stemShape);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 12, blooms.length);
    use(land);
    gl.bindVertexArray(landShape);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, soil.length / 2);

    // The sky goes last, and only where nothing stands in front of it.
    gl.depthFunc(gl.LEQUAL);
    gl.depthRange(1, 1);
    gl.useProgram(copy.made);
    gl.bindTexture(gl.TEXTURE_2D, air);
    gl.bindVertexArray(full);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.depthRange(0, 1);
    gl.depthFunc(gl.LESS);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.bindTexture(gl.TEXTURE_2D, art);
    use(flower);
    gl.bindVertexArray(flowerShape);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, blooms.length);
    gl.disable(gl.DEPTH_TEST);
    use(seed);
    gl.bindVertexArray(seedShape);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, SEEDS);
    gl.disable(gl.BLEND);

    for (const g of glass) if (g.box && g.show.value > .004) drawPane(g);
  }

  function drawPane({ box, show, radius, rim, dark, frost }) {
    const size = .94 + .06 * show.value;
    const w = box.width * size / 2 * sharp, h = box.height * size / 2 * sharp;
    const x = (box.left + box.width / 2) * sharp, y = canvas.height - (box.top + box.height / 2) * sharp;
    // Copy only what's under this pane, and draw only there.
    const pad = 28 * sharp;
    const left = Math.max(0, Math.floor(x - w - pad)), low = Math.max(0, Math.floor(y - h - pad));
    const right = Math.min(canvas.width, Math.ceil(x + w + pad)), high = Math.min(canvas.height, Math.ceil(y + h + pad));
    if (right <= left || high <= low) return;
    gl.bindTexture(gl.TEXTURE_2D, behind);
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, left, low, left, low, right - left, high - low);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(left, low, right - left, high - low);
    gl.useProgram(pane.made);
    gl.uniform2f(pane.at.size, canvas.width, canvas.height);
    gl.uniform4f(pane.at.box, x, y, w, h);
    gl.uniform4f(pane.at.shape, Math.min(radius * sharp, h), rim * sharp, rim * 2.5 * sharp, sharp);
    gl.uniform3f(pane.at.look, Math.min(1, Math.max(0, show.value)), dark, frost);
    gl.bindVertexArray(full);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.SCISSOR_TEST);
  }

  /** Panes sit exactly behind their elements, wherever the page puts those. */
  function place(dt) {
    for (const g of glass) {
      const on = g.shown();
      if (calm.matches) g.show.value = on ? 1 : 0;
      else pull(g.show, on ? 1 : 0, on ? 260 : 520, on ? 26 : 46, dt);
      if (!on && g.show.value < .004) g.show.value = g.show.speed = 0;
      else if (on) g.box = g.el.getBoundingClientRect();
    }
  }

  // If frames take too long, draw fewer pixels. Better a little softer than a little jerky.
  let slow = 0, counted = 0;
  function judge(took) {
    if (took > 200) return;
    counted++;
    if (took > 21) slow++;
    if (counted < 90) return;
    if (slow > 40 && sharp > .75) {
      limit = Math.max(.75, sharp * .8);
      resize();
    }
    slow = counted = 0;
  }

  function step(now) {
    frame = 0;
    if (stopped || gl.isContextLost()) return;
    const took = now - last;
    const dt = Math.min(.04, Math.max(.001, took / 1000));
    last = now;
    if (!calm.matches) time += dt;
    follow(dt);
    place(dt);
    draw();
    if (calm.matches) return; // One picture is enough, until something changes.
    judge(took);
    frame = requestAnimationFrame(step);
  }
  const refresh = () => { if (!frame && !stopped) frame = requestAnimationFrame(step); };

  const sizes = new ResizeObserver(() => { resize(); draw(); refresh(); });
  sizes.observe(canvas);
  calm.addEventListener('change', refresh);

  return {
    ripple,
    refresh,
    stop() {
      if (stopped) return;
      stopped = true;
      cancelAnimationFrame(frame);
      sizes.disconnect();
      calm.removeEventListener('change', refresh);
      removeEventListener('pointermove', onMove);
      removeEventListener('pointerdown', onDown);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}
