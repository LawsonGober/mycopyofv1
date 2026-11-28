// Standalone server: serves the built app from web/dist/ plus the local API, on localhost only.
//   npm start            build, then serve on http://127.0.0.1:4325 and open the browser
//   NO_OPEN=1 npm run serve   serve without opening a browser
//   PORT=5000 npm run serve
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sourceRoots } from './library.mjs';
import { apiMiddleware } from './index.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, '..', 'web', 'dist');
const port = Number(process.env.PORT || 4325);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };

if (!fs.existsSync(path.join(dist, 'index.html'))) {
  console.error('No build found. Run `npm start` (builds first) or `npm run build`.');
  process.exit(1);
}

const server = http.createServer((req, res) => {
  apiMiddleware(req, res, () => {
    const url = new URL(req.url || '/', 'http://localhost');
    let file = path.join(dist, decodeURIComponent(url.pathname));
    if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, 'index.html');
    res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
    fs.createReadStream(file).pipe(res);
  });
});

server.listen(port, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${port}`;
  console.log(`\n  Agent Trace Viz is running at ${url}\n`);
  console.log('  Logs are read in place from:');
  for (const r of sourceRoots()) console.log(`    ${r.label.padEnd(14)} ${r.dir}`);
  const example = process.platform === 'win32' ? '$env:ATV_LOGS="C:\\logs\\a;C:\\logs\\b"' : 'ATV_LOGS=/path/a:/path/b';
  console.log(`  Nothing is uploaded or copied. Add folders with ${example}\n`);
  if (!process.env.NO_OPEN) {
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
    try {
      spawn(opener, [url], { stdio: 'ignore', detached: true, shell: process.platform === 'win32' }).unref();
    } catch {}
  }
});
