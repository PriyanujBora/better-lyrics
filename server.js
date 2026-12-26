// Runs the page on this PC without building the app: `npm start`.
// It only passes on what Windows says is playing; the page does the rest.
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT ?? 4455);
const PAGES = { '/': 'index.html', '/engine.js': 'engine.js', '/lib.js': 'lib.js', '/letters.js': 'letters.js', '/youtube.js': 'youtube.js', '/glass.js': 'glass.js', '/hold.js': 'hold.js', '/ground.js': 'ground.js', '/front.js': 'front.js', '/held.woff2': 'held.woff2', '/icon.svg': 'icon.svg' };
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', svg: 'image/svg+xml', woff2: 'font/woff2' };
const file = (name) => fileURLToPath(new URL(name, import.meta.url));

const clients = new Set();
const covers = new Map(); // Each song's cover is only read once, so keep it for pages opened later.
let latest = null;
let reader = null;

const broadcast = (line) => {
  for (const res of clients) {
    // A frozen tab stops reading. Drop it instead of piling up messages; it reconnects by itself.
    if (res.writableLength > 5_000_000) res.destroy();
    else res.write(`data: ${line}\n\n`);
  }
};

function onLine(line) {
  const { cover } = JSON.parse(line);
  if (cover) {
    const key = [cover.app, cover.title, cover.artist].join('\n');
    covers.delete(key);
    covers.set(key, line);
    if (covers.size > 10) covers.delete(covers.keys().next().value);
  } else latest = line;
  broadcast(line);
}

function startReader() {
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file('reader.ps1'), '-ParentPid', String(process.pid)];
  const child = spawn('powershell.exe', args, { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  child.stdin.on('error', () => {}); // It may close while a button press is being sent.
  reader = child;
  createInterface({ input: child.stdout }).on('line', (line) => {
    try {
      onLine(line);
    } catch (error) {
      console.error('Bad reading:', error.message);
    }
  });
  let over = false;
  const restart = (why) => {
    if (over) return;
    over = true;
    console.error(`Media reader stopped (${why}), restarting in 2 s`);
    latest = '{"down":true}';
    broadcast(latest);
    setTimeout(startReader, 2000);
  };
  child.on('exit', (code) => restart(`code ${code}`));
  child.on('error', (error) => restart(error.message));
}

async function readBody(req, most) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > most) throw new Error('Too long');
  }
  return JSON.parse(body);
}

createServer(async (req, res) => {
  res.on('error', () => {});
  // Only answer to our own address, so other websites can't read what you're playing.
  if (![`localhost:${PORT}`, `127.0.0.1:${PORT}`].includes(req.headers.host)) return res.writeHead(403).end();
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    clients.add(res);
    req.on('close', () => clients.delete(res));
    for (const line of [...covers.values(), latest].filter(Boolean)) res.write(`data: ${line}\n\n`);
  } else if (req.method === 'POST' && pathname === '/control') {
    // Other websites can send requests here too, but they can't fake where they come from.
    if (req.headers.origin !== `http://${req.headers.host}`) return res.writeHead(403).end();
    const { command, app, title, ms } = await readBody(req, 5000).catch(() => ({}));
    if (!/^(toggle|next|previous|seek)$/.test(command) || typeof app !== 'string' || typeof title !== 'string' || !Number.isInteger(ms)) return res.writeHead(400).end();
    reader.stdin.write(`${JSON.stringify({ command, app, title, ms })}\n`);
    res.writeHead(204).end();
  } else if (Object.hasOwn(PAGES, pathname)) {
    const name = PAGES[pathname];
    const page = await readFile(file(name)).catch(() => null);
    if (!page) return res.writeHead(500).end(`${name} is missing`);
    res.writeHead(200, { 'Content-Type': TYPES[name.split('.').pop()], 'Cache-Control': 'no-cache' }).end(page);
  } else {
    res.writeHead(404).end();
  }
}).on('error', (error) => {
  console.error(error.code === 'EADDRINUSE' ? `Already running at http://localhost:${PORT}` : error.message);
  process.exit(1);
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Open http://localhost:${PORT}`);
  startReader();
});
