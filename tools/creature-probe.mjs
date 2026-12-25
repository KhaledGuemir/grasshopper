/* Headless probe for creature motion and behaviour.
 *
 * tools/shot.mjs takes one picture; judging a gait needs several frames a
 * fraction of a second apart, and behaviour (herding, fleeing, sleeping) needs
 * entity state logged over time. This drives the same page and does both.
 *
 *   node tools/creature-probe.mjs --url http://localhost:3104/ --gpu --third \
 *     --eval "__GH_DEBUG__.spawn('horse',3)" --wait 1500 \
 *     --frames 4 --gap 140 --out /tmp/horse \
 *     --sample "__GH_DEBUG__.creatures('horse')" --every 500 --for 4000 \
 *     --post "__GH_DEBUG__.creatureCpu"
 *
 * Options
 *   --url <url>      game URL (default http://localhost:3000/)
 *   --seed <n>       world seed (default 4242)
 *   --gpu            real GPU instead of SwiftShader
 *   --third          third-person camera (F3)
 *   --eval <js>      run once play has started; repeatable
 *   --wait <ms>      settle time after the evals (default 1500)
 *   --frames <n>     screenshots to take (default 1; 0 for none)
 *   --gap <ms>       time between screenshots (default 150)
 *   --out <prefix>   screenshots are written to <prefix>-<i>.png
 *   --clip x,y,w,h   crop every screenshot to this viewport rectangle
 *   --sample <js>    expression logged every --every ms for --for ms
 *   --every <ms>     sampling period (default 500)
 *   --for <ms>       sampling duration (default 0 = no sampling)
 *   --measure <ms>   frame-time window measured after sampling (default 0)
 *   --post <js>      evaluated at the very end; repeatable
 *   --w/--h <px>     viewport (default 1280x800)
 *
 * Prints one JSON object. Exits 1 when the page threw or logged an error.
 */
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const opt = { evals: [], posts: [] };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--gpu') opt.gpu = true;
  else if (a === '--third') opt.third = true;
  else if (a === '--eval') opt.evals.push(args[++i]);
  else if (a === '--post') opt.posts.push(args[++i]);
  else if (a.startsWith('--')) opt[a.slice(2)] = args[++i];
}
const num = (v, d) => (v == null ? d : Number(v));
const CHROME =
  process.env.CHROME_PATH ||
  (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : process.platform === 'win32'
      ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
      : '/usr/bin/google-chrome');
const base = opt.url || process.env.GAME_URL || 'http://localhost:3000/';
const url = base + (base.includes('?') ? '&' : '?') + 'seed=' + encodeURIComponent(opt.seed || '4242');
const width = num(opt.w, 1280);
const height = num(opt.h, 800);
const frames = num(opt.frames, 1);
const gap = num(opt.gap, 150);
const clip = opt.clip ? opt.clip.split(',').map(Number) : null;

const gpuArgs = opt.gpu
  ? ['--headless=new', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=' + (process.platform === 'darwin' ? 'metal' : 'default')]
  : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'];

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required', ...gpuArgs],
});
const errors = [];
const out = { url, gpu: !!opt.gpu };
let exitCode = 0;
try {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('Failed to load resource')) errors.push('console: ' + m.text());
  });
  const run = async (code) => {
    try {
      // eslint-disable-next-line no-eval
      return await page.evaluate((src) => (0, eval)(src), code);
    } catch (e) {
      errors.push('eval: ' + e.message);
      return null;
    }
  };
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#menu:not([hidden])', { timeout: 180000 });
  await page.click('#play');
  await page.waitForFunction(() => window.__GH_NET__?.state === 'play', null, { timeout: 30000 });
  await page.evaluate(() => window.__GH_DEBUG__.god(true));
  if (opt.third) await page.keyboard.press('F3');
  out.evalResults = [];
  for (const code of opt.evals) out.evalResults.push(await run(code));
  await page.waitForTimeout(num(opt.wait, 1500));
  out.shots = [];
  for (let i = 0; i < frames; i++) {
    if (opt.out) {
      const path = opt.out + '-' + i + '.png';
      await page.screenshot(clip ? { path, clip: { x: clip[0], y: clip[1], width: clip[2], height: clip[3] } } : { path });
      out.shots.push(path);
    }
    if (i < frames - 1) await page.waitForTimeout(gap);
  }
  const dur = num(opt.for, 0);
  if (opt.sample && dur > 0) {
    out.samples = [];
    const every = num(opt.every, 500);
    for (let el = 0; el <= dur; el += every) {
      out.samples.push({ t: el, v: await run(opt.sample) });
      await page.waitForTimeout(every);
    }
  }
  const measure = num(opt.measure, 0);
  if (measure > 0) {
    await page.evaluate(() => window.__GH_DEBUG__.resetFrames());
    await page.waitForTimeout(measure);
    out.measured = await page.evaluate(() => ({
      render: window.__GH_DEBUG__.render,
      frame: window.__GH_DEBUG__.frame,
      creatureCpu: window.__GH_DEBUG__.creatureCpu,
      counts: window.__GH_DEBUG__.counts,
    }));
  }
  out.postResults = [];
  for (const code of opt.posts) out.postResults.push(await run(code));
  out.world = await page.evaluate(() => (window.__GH_WORLD__ ? { seed: window.__GH_WORLD__.seed, checksum: window.__GH_WORLD__.checksum } : null));
  out.errors = errors;
  if (errors.length) exitCode = 1;
} catch (e) {
  out.fatal = e.message;
  out.errors = errors;
  exitCode = 1;
} finally {
  await browser.close();
}
console.log(JSON.stringify(out, null, 1));
process.exit(exitCode);
