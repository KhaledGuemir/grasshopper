/* A/B screenshot diff: the same seeded scene from two URLs, paused at the
 * same moment, compared pixel by pixel.
 *
 *   node tools/abdiff.mjs --gpu --a "http://localhost:3105/?perfoff=bake,static" \
 *        --b http://localhost:3105/ --out /tmp/ab \
 *        --view "village:-195,238,0,-.03" --view "farm:-180,-150,3.1,-.05"
 *
 * Each --view is name:x,z,yaw,pitch[,dayT]. The simulation is paused as soon as
 * play starts, so the only things that can differ are what the two builds draw
 * differently (plus animals that took a step before the pause).
 * Prints, per view, the share of pixels that differ by more than --tol (8).
 */
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = { views: [] };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--gpu' || a === '--third') opt[a.slice(2)] = true;
  else if (a === '--view') opt.views.push(args[++i]);
  else if (a.startsWith('--')) opt[a.slice(2)] = args[++i];
}
const CHROME = process.env.CHROME_PATH ||
  (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : process.platform === 'win32' ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : '/usr/bin/google-chrome');
const seed = opt.seed || '4242';
const tol = Number(opt.tol) || 8;
const withSeed = (u) => u + (u.includes('?') ? '&' : '?') + 'seed=' + encodeURIComponent(seed);
const gpuArgs = opt.gpu
  ? ['--headless=new', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=' + (process.platform === 'darwin' ? 'metal' : 'default')]
  : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'];
const D = '__GH_DEBUG__';
const views = opt.views.map((v) => { const [name, rest] = v.split(':'); const n = rest.split(',').map(Number); return { name, x: n[0], z: n[1], yaw: n[2] || 0, pitch: n[3] || 0, day: n[4] }; });
if (!opt.a || !opt.b || !views.length) { console.log('usage: abdiff.mjs --a <url> --b <url> --view name:x,z,yaw,pitch [--out dir] [--gpu]'); process.exit(2); }

const browser = await chromium.launch({ executablePath: CHROME, headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required', ...gpuArgs] });
const errors = [];
async function shoot(url) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await page.goto(withSeed(url), { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#menu:not([hidden])', { timeout: 120000 });
  await page.click('#play');
  await page.waitForFunction(() => window.__GH_NET__?.state === 'play', null, { timeout: 30000 });
  await page.evaluate(`${D}.god(true);${D}.pause(true);${D}.setQuality&&${D}.setQuality(2,1)`);
  if (opt.third) await page.keyboard.press('F3');
  const out = [];
  for (const v of views) {
    await page.evaluate(`${D}.pause(false);${D}.setDay(${v.day == null ? 0.2 : v.day});${D}.teleport(${v.x},${v.z});${D}.look(${v.yaw},${v.pitch})`);
    /* two frames of simulation so the sky and the camera pick up the new place, then freeze */
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.evaluate(`${D}.pause(true)`);
    await page.waitForTimeout(900);
    out.push({ png: await page.screenshot(), calls: await page.evaluate(`${D}.render.calls`) });
  }
  return { page, out };
}
try {
  const A = await shoot(opt.a), B = await shoot(opt.b);
  if (opt.out) mkdirSync(opt.out, { recursive: true });
  for (let i = 0; i < views.length; i++) {
    const d = await B.page.evaluate(async ([x, y, t]) => {
      const load = (s) => new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = 'data:image/png;base64,' + s; });
      const [ia, ib] = await Promise.all([load(x), load(y)]);
      const px = (im) => { const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, 0); return g.getImageData(0, 0, im.width, im.height).data; };
      const pa = px(ia), pb = px(ib);
      let n = 0, max = 0;
      for (let k = 0; k < pa.length; k += 4) {
        const dd = Math.max(Math.abs(pa[k] - pb[k]), Math.abs(pa[k + 1] - pb[k + 1]), Math.abs(pa[k + 2] - pb[k + 2]));
        if (dd > t) n++;
        if (dd > max) max = dd;
      }
      return { changed: n, max, total: pa.length / 4 };
    }, [A.out[i].png.toString('base64'), B.out[i].png.toString('base64'), tol]);
    if (opt.out) { writeFileSync(join(opt.out, views[i].name + '-a.png'), A.out[i].png); writeFileSync(join(opt.out, views[i].name + '-b.png'), B.out[i].png); }
    console.log(`${views[i].name.padEnd(12)} calls ${String(A.out[i].calls).padStart(5)} -> ${String(B.out[i].calls).padStart(5)}   ${d.changed} of ${d.total} px differ by more than ${tol} (${(d.changed / d.total * 100).toFixed(3)}%), max ${d.max}`);
  }
} catch (e) {
  console.log('FATAL ' + e.message);
  errors.push(e.message);
} finally {
  await browser.close();
}
if (errors.length) console.log('errors: ' + JSON.stringify(errors));
process.exit(errors.length ? 1 : 0);
