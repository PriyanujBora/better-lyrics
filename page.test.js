import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');

/** Every file the page asks for, starting from index.html. */
function needed() {
  const found = new Set(['index.html']);
  for (const name of found) { // Files found on the way are looked at as well.
    if (!/\.(html|js)$/.test(name)) continue;
    const text = read(name);
    for (const [, file] of text.matchAll(/(?:from |import\()'\.\/([\w.-]+)'/g)) found.add(file);
    if (name === 'index.html') for (const [, file] of text.matchAll(/(?:url\(|<(?:link|img)[^>]*(?:href|src)=")([\w-]+\.\w+)/g)) found.add(file);
  }
  return [...found];
}

// A file that's missing from one of these isn't noticed until someone opens that app.
test('everything the page needs is packed everywhere', () => {
  const files = needed();
  assert.ok(files.length >= 10, `only found ${files}`);
  for (const list of ['server.js', 'site.js', 'apps/windows/build.ps1', 'apps/mac/build.sh']) {
    for (const file of files) assert.ok(read(list).includes(file), `${list} leaves out ${file}`);
  }
  const types = new Set(files.map((file) => file.split('.').at(-1)));
  for (const app of ['server.js', 'apps/windows/Lyrics.cs', 'apps/mac/main.swift']) {
    for (const type of types) assert.match(read(app), new RegExp(`["'.]${type}["':]`), `${app} doesn't know .${type} files`);
  }
});
