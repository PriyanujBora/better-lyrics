// Puts the website in dist, next to the downloads.
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';

await mkdir('dist', { recursive: true });
for (const name of ['index.html', 'engine.js', 'lib.js', 'letters.js', 'youtube.js', 'glass.js', 'ground.js', 'hold.js', 'front.js', 'held.woff2', 'icon.svg']) await copyFile(name, `dist/${name}`);
await writeFile('dist/_headers', `/*
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
/held.woff2
  Cache-Control: public, max-age=86400
`);
for (const name of ['Lyrics.exe', 'Lyrics.dmg']) {
  const found = await stat(`dist/download/${name}`).catch(() => null);
  console.log(found ? `${name}: ${(found.size / 1e6).toFixed(1)} MB` : `${name} is missing: build it first`);
  if (!found) process.exitCode = 1;
}
