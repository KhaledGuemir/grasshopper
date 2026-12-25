/* Driver: opens harness pages in headless Chrome (real GPU, same flags as the
 * repo's tools/shot.mjs --gpu), waits for window.__RESULT__, saves a screenshot.
 *
 *   node run.mjs --page mixed.html?mode=correct --out ../shots/mixed.png [--w 1280 --h 800] [--sw] [--json out.json]
 *
 *   --sw    use SwiftShader (software GL) instead of the GPU
 *   --clip x,y,w,h   screenshot only this rectangle
 *   --timeout ms     default 180000
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');

const args = process.argv.slice(2), opt = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--sw') opt.sw = true;
  else if (a.startsWith('--')) opt[a.slice(2)] = args[++i];
}
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const base = process.env.HARNESS_URL || 'http://localhost:3107/';
const width = Number(opt.w) || 1280, height = Number(opt.h) || 800;
const gpuArgs = opt.sw
  ? ['--enable-unsafe-swiftshader', '--use-angle=swiftshader']
  : ['--headless=new', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=metal'];
if (opt.webgpu) gpuArgs.push('--enable-unsafe-webgpu');

/* background GPU load from other processes (Apple silicon: IOAccelerator statistics, no sudo needed) */
import { execSync } from 'node:child_process';
function gpuUtil() {
  try {
    const out = execSync("ioreg -r -d 1 -w 0 -c IOAccelerator", { encoding: 'utf8' });
    const m = out.match(/"Device Utilization %"=(\d+)/); return m ? Number(m[1]) : null;
  } catch (_) { return null; }
}
const utilBefore = [gpuUtil()];
await new Promise((r) => setTimeout(r, 400)); utilBefore.push(gpuUtil());

const browser = await chromium.launch({
  executablePath: CHROME, headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required', ...gpuArgs],
});
const errors = [];
let code = 0;
try {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: Number(opt.dpr) || 1 });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('Failed to load resource')) errors.push('console: ' + m.text());
    else if (opt.verbose) console.error('[page]', m.text());
  });
  await page.goto(base + opt.page, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__RESULT__ !== undefined, null, { timeout: Number(opt.timeout) || 180000 });
  const result = await page.evaluate(() => window.__RESULT__);
  if (opt.out) {
    const shot = { path: opt.out };
    if (opt.clip) { const [x, y, w, h] = opt.clip.split(',').map(Number); shot.clip = { x, y, width: w, height: h }; }
    await page.screenshot(shot);
  }
  const outObj = { page: opt.page, backend: opt.sw ? 'swiftshader' : 'metal', viewport: [width, height], gpuUtilOthersBefore: utilBefore, gpuUtilAtEnd: gpuUtil(), when: new Date().toISOString(), result, errors };
  if (opt.json) fs.writeFileSync(opt.json, JSON.stringify(outObj, null, 2));
  console.log(JSON.stringify(outObj, null, opt.compact ? 0 : 2));
  if (errors.length || (result && result.error)) code = 1;
} catch (e) {
  console.log(JSON.stringify({ page: opt.page, fatal: e.message, errors }, null, 2));
  code = 1;
} finally {
  await browser.close();
}
process.exit(code);
