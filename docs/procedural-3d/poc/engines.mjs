/* the same generators in Firefox and WebKit (Playwright builds already on this machine) */
import { createRequire } from 'node:module'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const require = createRequire(import.meta.url); const pw = require('playwright-core');
const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
const exe = { firefox: path.join(cache, 'firefox-1586/firefox/Nightly.app/Contents/MacOS/firefox'), webkit: path.join(cache, 'webkit-2405/pw_run.sh') };
for (const k of ['firefox', 'webkit']) { let b; try { b = await pw[k].launch({ headless: true, executablePath: exe[k] }); const p = await b.newPage(); await p.goto('http://localhost:3107/gen.html'); await p.waitForFunction(() => window.__RESULT__ !== undefined, null, { timeout: 240000 }); const r = await p.evaluate(() => window.__RESULT__); fs.writeFileSync('../data/gen-' + k + '.json', JSON.stringify({ version: b.version(), result: r }, null, 1)); console.log(k, b.version(), r.error || 'ok'); } catch (e) { console.log(k, 'FAILED', e.message.slice(0, 300)); } finally { if (b) await b.close(); } }
