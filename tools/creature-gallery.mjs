/* One page load, many close-ups: runs a list of cases against the running game
 * and writes a few frames for each, so every species can be looked at without
 * paying for a fresh world each time.
 *
 *   node tools/creature-gallery.mjs --url http://localhost:3104/ --gpu \
 *        --cases cases.json --out /tmp/shots/creatures
 *
 * cases.json is an array of
 *   { "name": "horse-walk", "kind": "horse", "n": 2, "dist": 11, "gap": 5,
 *     "face": 1.57, "drive": [1.4, 0], "state": null, "follow": [0, 11],
 *     "freeze": true, "pre": "js run before the shots", "wait": 1200,
 *     "frames": 4, "every": 160, "fov": 38, "day": 0.3, "third": false,
 *     "sample": "js logged with every frame", "clip": [0, 150, 1280, 420],
 *     "at": [0, 30], "look": [0, -0.06], "keep": false,
 *     "script": [{ "eval": "js", "press": "f", "down": "w", "up": "w", "wait": 500, "sample": "js", "shot": "a" }] }
 * With "script" the frames/sample loop is replaced by the listed steps.
 * Frames go to <out>-<name>-<i>.png. Prints one JSON object.
 */
import fs from 'node:fs';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const opt = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--gpu') opt.gpu = true;
  else if (a.startsWith('--')) opt[a.slice(2)] = args[++i];
}
const cases = JSON.parse(fs.readFileSync(opt.cases, 'utf8'));
const CHROME =
  process.env.CHROME_PATH ||
  (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : process.platform === 'win32'
      ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
      : '/usr/bin/google-chrome');
const base = opt.url || process.env.GAME_URL || 'http://localhost:3000/';
const url = base + (base.includes('?') ? '&' : '?') + 'seed=' + encodeURIComponent(opt.seed || '4242');
const gpuArgs = opt.gpu
  ? ['--headless=new', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=' + (process.platform === 'darwin' ? 'metal' : 'default')]
  : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'];
const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required', ...gpuArgs],
});
const errors = [];
const out = { url, cases: [] };
let exitCode = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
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
  let third = false;
  for (const c of cases) {
    const D = '__GH_DEBUG__';
    if (!!c.third !== third) { await page.keyboard.press('F3'); third = !!c.third; }
    const at = c.at || [0, 30], look = c.look || [0, -0.06];
    const kinds = Array.isArray(c.kind) ? c.kind : [c.kind];
    let js = `${D}.drive(null);${D}.follow(null);${D}.freezeAI(false);${c.keep ? '' : D + ".remove('*');"}`;
    js += `${D}.setDay(${c.day == null ? 0.3 : c.day});${D}.storm(${c.storm ? 'true' : 'false'});`;
    js += `${D}.teleport(${at[0]},${at[1]});${D}.look(${look[0]},${look[1]});${D}.fov(${c.fov || 38});`;
    kinds.forEach((k, i) => {
      if (!k) return;
      js += `${D}.spawn('${k}',${c.n || 1});${D}.arrange('${k}',${(c.dist || 10) + i * (c.row || 4)},${c.gap || 4},${c.face == null ? 1.57 : c.face});`;
    });
    js += `${D}.freezeAI(${c.freeze === false ? 'false' : 'true'});`;
    if (c.state) kinds.forEach((k) => { js += `${D}.setState('${k}','${c.state}');`; });
    if (c.drive) kinds.forEach((k) => { js += `${D}.drive('${kinds.length > 1 ? '*' : k}',${c.drive[0]},${c.drive[1]}${c.state ? ",'" + c.state + "'" : ''});`; });
    if (c.follow) js += `${D}.follow('${kinds[0]}',${c.follow[0]},${c.follow[1]});`;
    await run(js);
    if (c.pre) await run(c.pre);
    await page.waitForTimeout(c.wait == null ? 1200 : c.wait);
    const rec = { name: c.name, shots: [], samples: [] };
    /* a scripted scenario: [{ eval, wait, sample, shot }] run in order, each sample recorded */
    if (c.script) {
      for (const st of c.script) {
        if (st.eval) await run(st.eval);
        /* real key presses, for things only the player can do (mount, ride, shoot) */
        if (st.press) await page.keyboard.press(st.press);
        if (st.down) await page.keyboard.down(st.down);
        if (st.up) await page.keyboard.up(st.up);
        await page.waitForTimeout(st.wait == null ? 500 : st.wait);
        const smp = st.sample || c.sample;
        if (smp) rec.samples.push(await run(smp));
        if (st.shot) {
          const path = `${opt.out}-${c.name}-${st.shot}.png`;
          const cl = st.clip || c.clip;
          await page.screenshot(cl ? { path, clip: { x: cl[0], y: cl[1], width: cl[2], height: cl[3] } } : { path });
          rec.shots.push(path);
        }
      }
      out.cases.push(rec);
      continue;
    }
    const n = c.frames == null ? 3 : c.frames;
    for (let i = 0; i < n; i++) {
      const path = `${opt.out}-${c.name}-${i}.png`;
      const cl = c.clip;
      await page.screenshot(cl ? { path, clip: { x: cl[0], y: cl[1], width: cl[2], height: cl[3] } } : { path });
      rec.shots.push(path);
      if (c.sample) rec.samples.push(await run(c.sample));
      if (i < n - 1) await page.waitForTimeout(c.every == null ? 160 : c.every);
    }
    if (c.post) rec.post = await run(c.post);
    out.cases.push(rec);
  }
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
