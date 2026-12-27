// Puts the website in dist, next to the downloads, with update.json: what the apps update to (see apps/update.mjs).
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { address, keyFile, manifest, version } from './apps/update.mjs';

const page = ['index.html', 'engine.js', 'lib.js', 'letters.js', 'youtube.js', 'glass.js', 'ground.js', 'hold.js', 'front.js', 'held.woff2', 'icon.svg'];
await mkdir('dist', { recursive: true });
for (const name of page) await copyFile(name, `dist/${name}`);
await writeFile('dist/_headers', `/*
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
/held.woff2
  Cache-Control: public, max-age=86400
/update.json
  Cache-Control: no-cache
`);
for (const name of ['Lyrics.exe', 'Lyrics.dmg']) {
  const found = await stat(`dist/download/${name}`).catch(() => null);
  console.log(found ? `${name}: ${(found.size / 1e6).toFixed(1)} MB` : `${name} is missing: build it first`);
  if (!found) process.exit(1);
}

// The apps take only what our key signed, and only a version newer than their own.
const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};
const update = manifest(page);
for (const app of ['apps/windows/Lyrics.cs', 'apps/mac/main.swift']) {
  if (!(await readFile(app, 'utf8')).includes(update.key)) throw new Error(`${app} doesn't have the key in ${keyFile}, so it wouldn't take this update`);
}
const live = await fetch(address, { cache: 'no-store' }).then((r) => r.json()).then((x) => JSON.parse(x.signed)).catch(() => null);
const made = JSON.parse(update.signed).madeOf;
if (!live) console.log(`Couldn't read the live update.json: make sure ${version} is newer than the version people have.`);
else if (newer(live.version, version) || (live.version === version && live.madeOf !== made)) {
  throw new Error(`Raise the version in package.json: ${live.version} is out already, and the apps only take a newer one`);
}
await writeFile('dist/update.json', JSON.stringify({ signed: update.signed, signature: update.signature }));
console.log(`update.json: ${version}${live ? `, after ${live.version}` : ''}`);
