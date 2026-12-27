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
  for (const list of ['server.js', 'site.js', 'apps/windows/build.ps1', 'apps/mac/build.sh', 'apps/mac/check-update.sh']) {
    for (const file of files) assert.ok(read(list).includes(file), `${list} leaves out ${file}`);
  }
  const types = new Set(files.map((file) => file.split('.').at(-1)));
  for (const app of ['server.js', 'apps/windows/Lyrics.cs', 'apps/mac/main.swift']) {
    for (const type of types) assert.match(read(app), new RegExp(`["'.]${type}["':]`), `${app} doesn't know .${type} files`);
  }
});

// A name that's used but never brought in only breaks once that line runs.
test('every module can be loaded and gets what it asks for', () => {
  const given = (name) => new Set([...read(name).matchAll(/^export (?:async )?(?:function|const|class) (\w+)/gm)].map((m) => m[1]));
  const files = needed().filter((name) => /\.(html|js)$/.test(name));
  const everything = new Map(files.filter((name) => name.endsWith('.js')).map((name) => [name, given(name)]));
  for (const name of files) {
    const text = read(name);
    const brought = [...text.matchAll(/^\s*import \{([^}]*)\} from '\.\/([\w.-]+)'/gm)];
    for (const [, names, from] of brought) for (const one of names.split(',').map((x) => x.trim().split(' as ')[0]).filter(Boolean)) assert.ok(everything.get(from).has(one), `${name} asks ${from} for ${one}`);
    const known = new Set([...(everything.get(name) ?? []), ...brought.flatMap(([, names]) => names.split(',').map((x) => x.trim().split(' as ').at(-1)))]);
    for (const [from, names] of everything) for (const one of names) {
      if (known.has(one) || new RegExp(`(?:function|const|let|var|class) ${one}\\b|[({,]\\s*${one}\\s*[,})]`).test(text)) continue;
      assert.ok(!new RegExp(`(?<![\\w.$'’])${one}\\(`).test(text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), `${name} uses ${one} from ${from} without importing it`);
    }
  }
});
