// The apps' updates (apps/update.mjs): they believe only what our key signed, so the key and the signature have to be
// written exactly the way both apps read them.
import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { madeOf, native, publicHalf, version } from './apps/update.mjs';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
const windows = /const string Key = "([^"]+)"/.exec(read('apps/windows/Lyrics.cs'))?.[1];
const mac = /private static let key = "([^"]+)"/.exec(read('apps/mac/main.swift'))?.[1];

test('both apps believe the same key: the x and y of a P-256 point', () => {
  assert.ok(windows, 'Lyrics.cs has no key');
  assert.equal(mac, windows);
  assert.equal(Buffer.from(windows, 'base64').length, 64);
});

test('a signature made the way update.mjs makes it checks out against the key the way the apps have it', () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const raw = Buffer.from(publicHalf(privateKey), 'base64');
  const half = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(0, 32).toString('base64url'), y: raw.subarray(32).toString('base64url') }, format: 'jwk' });
  const text = Buffer.from(JSON.stringify({ version: '9.9.9' }));
  const signature = sign('sha256', text, { key: privateKey, dsaEncoding: 'ieee-p1363' });
  assert.equal(signature.length, 64, 'r and s, 32 bytes each, as both apps read it');
  assert.ok(verify('sha256', text, { key: half, dsaEncoding: 'ieee-p1363' }, signature));
  assert.ok(!verify('sha256', Buffer.from(JSON.stringify({ version: '9.9.8' })), { key: half, dsaEncoding: 'ieee-p1363' }, signature));
});

test('which Mac app a page needs is the same whatever line endings the files were checked out with', () => {
  const lf = (name) => readFileSync(new URL(name, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(native(), createHash('sha256').update(lf('apps/mac/main.swift')).update(lf('apps/mac/Info.plist')).digest('hex').slice(0, 16));
});

test('a version is numbers, and what it was made of is named', () => {
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.match(native(), /^[\da-f]{16}$/);
  assert.match(madeOf(['index.html']), /^[\da-f]{16}$/);
  assert.notEqual(madeOf(['index.html']), madeOf(['index.html', 'lib.js']));
});

test('the page hears the apps say an update is ready, and the button tells them', () => {
  const page = read('index.html');
  assert.match(page, /message\.update \? offer\(message\.update\)/);
  assert.match(page, /tell\(\{ command: 'update' \}\)/);
  assert.match(read('apps/windows/Lyrics.cs'), /command == "update"\) updater\.Now\(this\)/);
  assert.match(read('apps/mac/main.swift'), /case "update": updater\.now\(\)/);
});
