// How the apps keep up to date. `npm run site` writes dist/update.json: the newest version and how to get it, signed
// with a key that stays on the computer that makes the website. The apps believe only what that key signed.
//
//   node apps/update.mjs key      makes the key once, and says the public half to put in both apps
//   node apps/update.mjs native   says which Mac app this page needs (see native())
//   node apps/update.mjs version  says the version, from package.json
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = new URL('..', import.meta.url);
const read = (name) => readFileSync(new URL(name, root));
/** A text file as git keeps it. Windows checks files out with other line endings, and the Mac app is built from git's. */
const text = (name) => read(name).toString('utf8').replace(/\r\n/g, '\n');
export const version = JSON.parse(read('package.json')).version;
export const keyFile = process.env.LYRICS_UPDATE_KEY_FILE ?? join(homedir(), '.better-lyrics', 'update-key.pem');
export const address = 'https://better-lyrics-1x4.pages.dev/update.json';

/** The public half of a key, the way the apps have it: the point's x and y, in base64. */
export function publicHalf(key) {
  const { x, y } = createPublicKey(key).export({ format: 'jwk' });
  return Buffer.concat([Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]).toString('base64');
}

/**
 * The Mac app can't replace itself, so it takes the newer page instead, which is almost every update. A page works with
 * the app it was made with, though. This names that app, and when it changes, Mac users are given the new app to install.
 */
export const native = () => createHash('sha256').update(text('apps/mac/main.swift')).update(text('apps/mac/Info.plist')).digest('hex').slice(0, 16);

const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

/** Everything a version is made of, so a version that's out already can't be sent again with something else in it. */
export const madeOf = (files) => createHash('sha256').update([
  ...files, 'apps/windows/Lyrics.cs', 'apps/windows/app.manifest', 'apps/windows/build.ps1', 'apps/mac/main.swift', 'apps/mac/Info.plist', 'apps/mac/build.sh',
].map((name) => `${name}\n${createHash('sha256').update(/\.woff2$/.test(name) ? read(name) : text(name)).digest('hex')}`).join('\n')).digest('hex').slice(0, 16);

/** The signed text of dist/update.json, for the page's `files` and both downloads in `dir`. */
export function manifest(files, dir = 'dist') {
  const download = (name) => {
    const path = join(dir, 'download', name);
    return { file: `download/${name}`, sha256: hash(path), size: statSync(path).size };
  };
  const signed = JSON.stringify({
    version,
    madeOf: madeOf(files),
    windows: download('Lyrics.exe'),
    mac: { ...download('Lyrics.dmg'), native: native() },
    page: Object.fromEntries(files.map((name) => [name, hash(join(dir, name))])),
  });
  const key = createPrivateKey(readFileSync(keyFile));
  return { signed, signature: sign('sha256', Buffer.from(signed), { key, dsaEncoding: 'ieee-p1363' }).toString('base64'), key: publicHalf(key) };
}

const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
if (process.argv[1] && same(pathToFileURL(process.argv[1]).href, import.meta.url)) {
  const [what] = process.argv.slice(2);
  if (what === 'native') console.log(native());
  else if (what === 'version') console.log(version);
  else if (what === 'key') {
    if (!existsSync(keyFile)) {
      mkdirSync(dirname(keyFile), { recursive: true });
      const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
      console.log(`Made ${keyFile}. Keep a copy somewhere safe: without it, the apps people have can't be updated.`);
    }
    console.log(publicHalf(createPrivateKey(readFileSync(keyFile))));
  } else console.log('node apps/update.mjs key|native|version');
}
