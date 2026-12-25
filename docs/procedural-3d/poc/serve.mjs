/* Static server for the research harness. Read-only.
 *
 *   node serve.mjs            -> http://localhost:3107/
 *
 *   /            -> this folder (poc/)
 *   /three/...   -> <repo>/node_modules/three/...   (the game's exact three 0.128.0)
 *   /repo/lib/.. -> <repo>/lib/...                  (to import the game's own fx modules, GET only)
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = process.env.REPO || path.resolve(HERE, '../../..');
const PORT = Number(process.env.PORT) || 3107;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm', '.css': 'text/css',
};
const ROOTS = [
  ['/three/', path.join(REPO, 'node_modules/three/')],
  ['/repo/lib/', path.join(REPO, 'lib/')],
  ['/', HERE + '/'],
];

http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
  let url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (url.endsWith('/')) url += 'index.html';
  for (const [prefix, root] of ROOTS) {
    if (!url.startsWith(prefix)) continue;
    const file = path.normalize(path.join(root, url.slice(prefix.length)));
    if (!file.startsWith(root)) break;
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404); res.end('not found: ' + url); return; }
      res.writeHead(200, {
        'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
        'cache-control': 'no-store',
        /* cross-origin isolation: finer performance.now() and SharedArrayBuffer */
        'cross-origin-opener-policy': 'same-origin',
        'cross-origin-embedder-policy': 'require-corp',
        'cross-origin-resource-policy': 'same-origin',
      });
      res.end(buf);
    });
    return;
  }
  res.writeHead(404); res.end('not found');
}).listen(PORT, '127.0.0.1', () => console.log('research harness on http://localhost:' + PORT + '/  pid ' + process.pid));
