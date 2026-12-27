// Checks the app's updates on this PC: test builds of it (build.ps1 -Test), a test key, and a newer version served from
// here. The test builds have their own name, so a Lyrics that's open keeps running untouched. Their windows show for a
// moment. node apps/windows/check-update.mjs
import { execFileSync, spawn } from 'node:child_process';
import { createHash, createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publicHalf } from '../update.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const work = join(here, 'build', 'update');
const app = join(work, 'app'), site = join(work, 'site');
const exe = join(app, 'Lyrics.exe');
mkdirSync(app, { recursive: true });
mkdirSync(join(site, 'download'), { recursive: true });
const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const ps = (command) => execFileSync('powershell', ['-NoProfile', '-Command', command], { encoding: 'utf8' }).trim();
const keyOf = (name) => {
  const file = join(work, `${name}.pem`);
  if (!existsSync(file)) writeFileSync(file, generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }));
  return createPrivateKey(readFileSync(file));
};
const [ours, theirs] = [keyOf('test-key'), keyOf('other-key')];

// The version people have, and a newer one.
for (const [version, name] of [['1.0.0', 'old.exe'], ['1.0.1', 'new.exe']]) {
  ps(`& '${join(here, 'build.ps1')}' -Test -Version ${version} | Out-Null`);
  copyFileSync(join(here, 'build', 'test', 'Lyrics.exe'), join(work, name));
}
copyFileSync(join(work, 'new.exe'), join(site, 'download', 'Lyrics.exe'));
const offer = (key) => {
  const download = join(site, 'download', 'Lyrics.exe');
  const signed = JSON.stringify({ version: '1.0.1', madeOf: 'test', windows: { file: 'download/Lyrics.exe', sha256: hash(download), size: statSync(download).size }, mac: { file: 'download/Lyrics.dmg', sha256: '0', size: 0, native: 'test' }, page: {} });
  writeFileSync(join(site, 'update.json'), JSON.stringify({ signed, signature: sign('sha256', Buffer.from(signed), { key, dsaEncoding: 'ieee-p1363' }).toString('base64') }));
};

const asked = [];
const server = await new Promise((done) => {
  const made = createServer((request, answer) => {
    asked.push(request.url);
    try { answer.writeHead(200).end(readFileSync(join(site, decodeURIComponent(new URL(request.url, 'http://x').pathname)))); } catch { answer.writeHead(404).end(); }
  }).listen(4499, '127.0.0.1', () => done(made));
});
const start = (more = {}) => spawn(exe, [], { detached: true, stdio: 'ignore', env: { ...process.env, LYRICS_UPDATE_URL: 'http://127.0.0.1:4499/update.json', LYRICS_UPDATE_PUBLIC: publicHalf(ours), ...more } }).pid;
const running = () => ps(`Get-CimInstance Win32_Process -Filter "Name='Lyrics.exe'" | Where-Object { $_.ExecutablePath -eq '${exe}' } | ForEach-Object { $_.ProcessId }`).split(/\s+/).filter(Boolean).map(Number);
const stop = async () => {
  for (const pid of running()) { try { process.kill(pid); } catch {} }
  for (let i = 0; i < 20 && running().length; i++) await wait(500);
};
const which = () => ({ [hash(join(work, 'old.exe'))]: 'the old version', [hash(join(work, 'new.exe'))]: 'the new version' })[existsSync(exe) ? hash(exe) : ''] ?? 'nothing';
const beside = () => ['new', 'old', 'part'].filter((end) => existsSync(`${exe}.${end}`)).map((end) => `Lyrics.exe.${end}`).join(', ') || 'nothing';
const fresh = async () => {
  await stop();
  for (const end of ['', '.new', '.old', '.part']) rmSync(exe + end, { force: true, maxRetries: 20, retryDelay: 250 }); // Windows lets go of a closed program's file a moment later.
  copyFileSync(join(work, 'old.exe'), exe);
  asked.length = 0;
};
let failed = false;
const check = (what, yes) => { if (!yes) failed = true; console.log(yes ? 'ok  ' : 'BAD ', what); };

await fresh();
offer(ours);
const first = start({ LYRICS_UPDATE_NOW: '1' });
for (let i = 0; i < 40 && !(which() === 'the new version' && running().some((pid) => pid !== first) && !existsSync(`${exe}.old`)); i++) await wait(500);
check(`pressing Update restarts into the new version (${which()} is there, ${beside()} beside it)`, which() === 'the new version' && running().length === 1 && !running().includes(first));

await fresh();
const pid = start();
for (let i = 0; i < 40 && !existsSync(`${exe}.new`); i++) await wait(500);
check('it fetches the new version beside itself', existsSync(`${exe}.new`) && hash(`${exe}.new`) === hash(join(work, 'new.exe')));
ps(`taskkill /PID ${pid} | Out-Null`); // As if its window were closed.
for (let i = 0; i < 20 && running().length; i++) await wait(500);
check(`closed, the new version takes its place (${which()}, ${beside()} beside it)`, which() === 'the new version' && existsSync(`${exe}.old`));
start();
await wait(4000);
check(`started again, what was left over is gone (${beside()} beside it)`, which() === 'the new version' && !existsSync(`${exe}.old`));

await fresh();
offer(theirs);
start();
await wait(8000);
check(`signed with another key, nothing is fetched (${asked.join(' ')})`, which() === 'the old version' && beside() === 'nothing' && !asked.some((url) => url.includes('download')));

await stop();
server.close();
process.exit(failed ? 1 : 0);
