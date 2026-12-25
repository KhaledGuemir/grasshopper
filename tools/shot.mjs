/* Headless screenshot + perf probe for the running game.
 *
 *   node tools/shot.mjs --out /tmp/shot.png
 *   node tools/shot.mjs --url http://localhost:3101/ --seed 4242 --out a.png \
 *        --eval "__GH_DEBUG__.setDay(.75); __GH_DEBUG__.spawn('bee',5)" --wait 3000
 *
 * Options
 *   --url <url>      game URL (default GAME_URL or http://localhost:3000/)
 *   --seed <n>       world seed, so two runs look at the same world (default 4242)
 *   --out <png>      screenshot path (omit to skip the screenshot)
 *   --eval <js>      JavaScript run in the page once play has started; repeatable.
 *                    The value of the last expression is printed.
 *   --wait <ms>      settle time after the evals, before measuring (default 2500)
 *   --measure <ms>   how long to sample frame times (default 3000)
 *   --w/--h <px>     viewport (default 1280x800)
 *   --gpu            use the real GPU instead of SwiftShader (frame times are
 *                    only meaningful with --gpu; draw calls are valid either way)
 *   --menu           stay on the start menu instead of pressing Play
 *   --third          switch to the third-person camera (F3)
 *   --auto-quality   leave the quality governor running (default: pinned to
 *                    full quality, so screenshots never depend on machine load)
 *
 * Prints one JSON object: render stats, frame pacing, CPU ms per frame (update /
 * render), quality level, entity counts, page errors. For scripted scenarios,
 * hitch counts and CPU profiles see tools/perf.mjs.
 * Exits 1 when the page threw or logged an error.
 */
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const opt = { evals: [] };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--gpu') opt.gpu = true;
  else if (a === '--menu') opt.menu = true;
  else if (a === '--third') opt.third = true;
  else if (a === '--auto-quality') opt.autoQuality = true;
  else if (a === '--eval') opt.evals.push(args[++i]);
  else if (a.startsWith('--')) opt[a.slice(2)] = args[++i];
}

const CHROME =
  process.env.CHROME_PATH ||
  (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : process.platform === 'win32'
      ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
      : '/usr/bin/google-chrome');
const base = opt.url || process.env.GAME_URL || 'http://localhost:3000/';
const seed = opt.seed || '4242';
const url = base + (base.includes('?') ? '&' : '?') + 'seed=' + encodeURIComponent(seed);
const width = Number(opt.w) || 1280;
const height = Number(opt.h) || 800;
const wait = opt.wait == null ? 2500 : Number(opt.wait);
const measure = opt.measure == null ? 3000 : Number(opt.measure);

const gpuArgs = opt.gpu
  ? ['--headless=new', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=' + (process.platform === 'darwin' ? 'metal' : 'default')]
  : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'];

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required', ...gpuArgs],
});
const errors = [];
let exitCode = 0;
try {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('Failed to load resource')) errors.push('console: ' + m.text());
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#menu:not([hidden])', { timeout: 120000 });
  if (!opt.menu) {
    await page.click('#play');
    await page.waitForFunction(() => window.__GH_NET__?.state === 'play', null, { timeout: 30000 });
    await page.evaluate(() => window.__GH_DEBUG__.god(true));
    /* full quality for every screenshot, however busy the machine is (the
       governor would otherwise lower the resolution; --auto-quality leaves it on) */
    if (!opt.autoQuality) await page.evaluate(() => window.__GH_DEBUG__.setQuality && window.__GH_DEBUG__.setQuality(2, 1));
    if (opt.third) await page.keyboard.press('F3');
  }
  const evalResults = [];
  for (const code of opt.evals) {
    try {
      // eslint-disable-next-line no-eval
      evalResults.push(await page.evaluate((src) => (0, eval)(src), code));
    } catch (e) {
      errors.push('eval: ' + e.message);
      evalResults.push(null);
    }
  }
  await page.waitForTimeout(wait);
  await page.evaluate(() => window.__GH_DEBUG__.resetFrames());
  await page.waitForTimeout(measure);
  const report = await page.evaluate(() => ({
    render: window.__GH_DEBUG__.render,
    frame: window.__GH_DEBUG__.frame,
    cpu: window.__GH_DEBUG__.cpu || null,
    quality: window.__GH_DEBUG__.quality || null,
    counts: window.__GH_DEBUG__.counts,
    state: window.__GH_DEBUG__.state,
    world: window.__GH_WORLD__ ? { seed: window.__GH_WORLD__.seed, checksum: window.__GH_WORLD__.checksum } : null,
  }));
  if (opt.out) await page.screenshot({ path: opt.out });
  console.log(JSON.stringify({ url, gpu: !!opt.gpu, ...report, evalResults, out: opt.out || null, errors }, null, 2));
  if (errors.length) exitCode = 1;
} catch (e) {
  console.log(JSON.stringify({ url, fatal: e.message, errors }, null, 2));
  exitCode = 1;
} finally {
  await browser.close();
}
process.exit(exitCode);
