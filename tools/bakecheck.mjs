/* Pixel check for the bake: does a baked model look exactly like the one the
 * builder made?
 *
 *   node tools/bakecheck.mjs --url http://localhost:3105/ --gpu --out /tmp/bake
 *
 * The game builds every model the baker is allowed to touch, keeps an unbaked
 * clone of each, and shows either set on the same spot (window.__GH_DEBUG__
 * .lineup). With the simulation paused this script photographs each page of
 * the line-up three times - as built, baked, as built again - at rest and with
 * every joint turned, and counts the pixels that differ. The third shot is the
 * control: it must match the first exactly, or the comparison means nothing.
 *
 * Options: --url, --seed (4242), --gpu, --out <dir> (saves <page>-<pose>-raw.png
 * and -baked.png), --tol <n> channel difference that counts as changed (8).
 * Exits 1 when a page differs by more than a handful of edge pixels.
 */
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--gpu') opt.gpu = true;
  else if (a.startsWith('--')) opt[a.slice(2)] = args[++i];
}
const CHROME = process.env.CHROME_PATH ||
  (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : process.platform === 'win32' ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : '/usr/bin/google-chrome');
const base = opt.url || process.env.GAME_URL || 'http://localhost:3000/';
const url = base + (base.includes('?') ? '&' : '?') + 'seed=' + encodeURIComponent(opt.seed || '4242');
const tol = Number(opt.tol) || 8;
const gpuArgs = opt.gpu
  ? ['--headless=new', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=' + (process.platform === 'darwin' ? 'metal' : 'default')]
  : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'];
const D = '__GH_DEBUG__';

const browser = await chromium.launch({ executablePath: CHROME, headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required', ...gpuArgs] });
const errors = [];
let bad = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('Failed to load resource')) errors.push('console: ' + m.text()); });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#menu:not([hidden])', { timeout: 120000 });
  await page.click('#play');
  await page.waitForFunction(() => window.__GH_NET__?.state === 'play', null, { timeout: 30000 });
  await page.evaluate(`${D}.god(true);${D}.setDay(.2);${D}.setQuality(2,1)`);
  await page.waitForTimeout(600);
  await page.evaluate(`${D}.pause(true)`);
  const pages = await page.evaluate(`${D}.lineup('raw',false)`);
  if (opt.out) mkdirSync(opt.out, { recursive: true });
  /* let the frame after a change reach the screen before the camera clicks */
  const settle = async () => { await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))))); };
  const diff = (a, b) => page.evaluate(async ([x, y, t]) => {
    const load = (s) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = 'data:image/png;base64,' + s; });
    const [ia, ib] = await Promise.all([load(x), load(y)]);
    const px = (im) => { const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, 0); return g.getImageData(0, 0, im.width, im.height).data; };
    const pa = px(ia), pb = px(ib);
    let n = 0, max = 0, any = 0;
    for (let i = 0; i < pa.length; i += 4) {
      const d = Math.max(Math.abs(pa[i] - pb[i]), Math.abs(pa[i + 1] - pb[i + 1]), Math.abs(pa[i + 2] - pb[i + 2]));
      if (d) any++;
      if (d > t) n++;
      if (d > max) max = d;
    }
    return { changed: n, any, max, total: pa.length / 4 };
  }, [a.toString('base64'), b.toString('base64'), tol]);

  for (let p = 0; p < pages.length; p++) {
    const pg = pages[p];
    await page.evaluate(`${D}.teleport(${pg.x},${pg.z});${D}.look(${pg.yaw},${pg.pitch})`);
    await page.waitForTimeout(700);
    for (const pose of [false, true]) {
      const shot = async (mode) => { await page.evaluate(`${D}.lineup('${mode}',${pose})`); await settle(); return page.screenshot(); };
      const raw = await shot('raw');
      const baked = await shot('baked');
      const again = await shot('raw');
      const d = await diff(raw, baked), c = await diff(raw, again);
      const tag = 'page' + (p + 1) + (pose ? '-posed' : '-rest');
      if (opt.out) { writeFileSync(join(opt.out, tag + '-raw.png'), raw); writeFileSync(join(opt.out, tag + '-baked.png'), baked); }
      /* a few pixels on polygon edges may flip: merged vertices are rounded once, on the CPU */
      const ok = c.changed === 0 && d.changed <= 40;
      if (!ok) bad++;
      console.log(`${tag.padEnd(13)} ${ok ? 'ok  ' : 'DIFF'} baked vs raw: ${String(d.changed).padStart(5)} px over tol ${tol} (${d.any} differ at all, max ${d.max})` +
        `   control raw vs raw: ${c.changed} (${c.any}, max ${c.max})   ${pg.names.map((n, i) => n + ' ' + pg.meshes[i]).join(', ')}`);
    }
  }
  await page.evaluate(`${D}.lineup('off',false);${D}.pause(false)`);
} catch (e) {
  console.log('FATAL ' + e.message);
  bad++;
} finally {
  await browser.close();
}
if (errors.length) console.log('errors: ' + JSON.stringify(errors));
process.exit(bad || errors.length ? 1 : 0);
