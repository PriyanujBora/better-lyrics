// The parts of the design language that a machine can check. The rest, and the reasons, are in
// .claude/skills/lyrics-design/SKILL.md. If a rule is in the way, change it there first.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
const page = read('index.html');
const styles = /<style>([\s\S]*?)<\/style>/.exec(page)[1];
const scripts = [page.replace(styles, ''), ...['front.js', 'glass.js', 'ground.js', 'hold.js', 'youtube.js'].map(read)].join('\n');

// Our own mouth's wine colours, for before a cover is known, and selected text without one.
const OWN = ['35 4 15', '71 10 30', '24 3 11', '213 217 230', '20 22 29'];

/** Every colour in some CSS as "r g b". */
function colours(css) {
  const hex = [...css.matchAll(/#([\da-f]{3,8})\b(?![^{};]*\{)/gi)].map(([, h]) => (h.length < 6 ? [...h].map((c) => c + c).join('') : h).match(/../g).slice(0, 3).map((c) => parseInt(c, 16)).join(' '));
  const rgb = [...css.matchAll(/rgba?\((\d+)[ ,]+(\d+)[ ,]+(\d+)/g)].map((m) => m.slice(1).join(' '));
  return [...hex, ...rgb];
}
const plain = (colour) => new Set(colour.split(' ')).size === 1; // White, black and what's between.

/** What breaks the rules, in words. */
function broken(css, js) {
  const wrong = [];
  const no = (bad, why) => { if (bad) wrong.push(`${why}: ${String(bad).trim().slice(0, 90)}`); };
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, name, body]) => ({ name: name.trim(), body }));

  for (const { name, body } of rules) {
    const glass = /^\.glass\b/.test(name);
    no(/font(-family)?:(?!.*(\bHeld\b|inherit))[^;]*(serif|mono|system-ui|"|')/.test(body) && name, 'There is one typeface, Held');
    no(!glass && /\bblur\(/.test(body) && name, 'Only glass blurs. A blurred cover is what every player has');
    no(!glass && /box-shadow:(?!\s*none)|text-shadow|drop-shadow/.test(body) && name, 'Only glass has a shadow. Nothing else floats');
    no(/\bborder(-(top|right|bottom|left|inline|block)[\w-]*)?:\s*(?!0)[\d.]+(px|em)/.test(body) && name, 'No borders: words need no boxes');
    no(/gradient\(/.test(body) && colours(body).find((c) => !plain(c)) && name, 'Gradients are light or a fade, never colour');
    no(/\d[dsl]?vh\b/.test(body) && !/^(:root|body|main::after|\.web\.on main:not\(\.still\)::after)$/.test(name) && name, "Heights go by --vh: in some apps' browsers a keyboard makes the page shorter");
    no(/\.(sign|cut|bar|stem|ring|slash)\b/.test(name) && /\b(opacity|visibility|display:\s*none)/.test(body) && name, 'A sign slides into the other one, solid all the way');
    no(/(^|[\s,>])(main|p|h1|i|\.w|\.row|#pitch)\b[^,>]*$/.test(name) && /\bscale[XY]?\(|\bscale:/.test(body) && name, 'Letters are held, never scaled');
  }
  for (const colour of colours(css)) no(!plain(colour) && !OWN.includes(colour) && colour, 'Colour comes from the cover');

  const moves = /translate|transform|scale/;
  for (const [, name, steps] of css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)/g)) no(/opacity/.test(steps) && moves.test(steps) && name, 'Nothing fades in while it moves. Things open sideways');
  for (const [, steps] of js.matchAll(/\.animate\(\s*(\[[^\]]*\]|\{[^}]*\})/g)) no(/opacity/.test(steps) && moves.test(steps) && steps, 'Nothing fades in while it moves. Things open sideways');
  no(/\bcssText\b/.exec(js), "This wipes the glass's filter. Set one style at a time");
  no(/filter\s*[=:]\s*[`'"]?\s*blur\(/.exec(js), 'Only glass blurs');
  return wrong;
}

test('the page keeps to its design language', () => assert.deepEqual(broken(styles, scripts), []));

test('what holds the lens has no size, or it would catch clicks', () => assert.match(read('glass.js'), /node\('svg', \{[^}]*width:0;height:0/));

test('glass has its light whether it is round or long: glass.js gives it only one of the two', () => assert.match(styles, /\.glass::before \{[^}]*border-image: var\(--round, var\(--light\)\)/));

test('a music break begins at the left, whoever sings next', () => assert.doesNotMatch(page, /'rest'.*'right'|\.rest\.right|\.right\.rest/));

test('the design check notices what it should', () => {
  const css = ['h2 { font-family: Inter, sans-serif; }', '#bg { filter: blur(40px); }', '.card { box-shadow: 0 2px 8px #000; }', '.card { border: 1px solid #fff; }', '#bg { background: linear-gradient(#470a1e, #23040f); }', '.w { transform: scaleX(2); }', 'a { color: #6366f1; }', '#pitch { font-size: 14vh; }', '.playing .bar { opacity: 0; }', '@keyframes rise { from { opacity: 0; translate: 0 20px; } }'];
  for (const bad of css) assert.equal(broken(bad, '').length, 1, bad);
  for (const bad of ["el.animate([{ opacity: 0, transform: 'translateY(9px)' }, {}])", "pane.style.cssText = ''", "el.style.filter = 'blur(9px)'"]) assert.equal(broken('', bad).length, 1, bad);
});
