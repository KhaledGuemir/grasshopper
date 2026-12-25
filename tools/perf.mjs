/* Scenario benchmark for the running game: fixed scripted scenes, CPU-time
 * split, hitch counts and an optional CPU profile.
 *
 *   node tools/perf.mjs --url http://localhost:3105/ --gpu
 *   node tools/perf.mjs --url http://localhost:3105/ --gpu --scenario walk,herd --uncapped
 *   node tools/perf.mjs --url http://localhost:3105/ --gpu --scenario spawn --profile /tmp/prof
 *
 * Options
 *   --url <url>        game URL (default GAME_URL or http://localhost:3000/)
 *   --seed <n>         world seed (default 4242)
 *   --scenario <list>  comma list of: spawn walk herd village savanna walk2 (default: the first five;
 *                      walk2 is the two-minute geometry-leak check)
 *   --gpu              real GPU (Metal on macOS); without it SwiftShader, counts only
 *   --uncapped         disable vsync and the frame-rate limit, so the frame time
 *                      is the true cost of a frame instead of 16.7 ms
 *   --profile <dir>    write <dir>/<scenario>.cpuprofile (Chrome DevTools format)
 *                      and print the functions with the most self time
 *   --top <n>          rows of the profile summary (default 25)
 *   --measure <ms>     sample time for the standing scenarios (default 6000)
 *   --json <file>      also write the full result as JSON
 *   --query <qs>       extra query string, e.g. "perf=1&q=0"
 *   --shot <dir>       save <dir>/<scenario>.png at the end of each scenario
 *   --spikes           print the five most expensive frames and what was new in them
 *   --auto             leave the quality governor on (default: pinned to full quality)
 *
 * Scenarios always run in a fresh browser, in god mode, at 1280x800.
 *
 * For a before/after pair on the same machine at the same moment, run it
 * twice: once as is, once with every optimisation switched off through the
 * game's ?perfoff= flag, e.g.
 *   --url "http://localhost:3105/?perfoff=bake,static,inst,matrix,grid,lod,warm,spawn,shadow,slice,pace,quality,compile"
 * Note that the "calls" three.js reports cover the main pass only; the shadow
 * pass draws on top of that.
 */
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--gpu' || a === '--uncapped' || a === '--spikes' || a === '--auto') opt[a.slice(2)] = true;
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
const url = base + (base.includes('?') ? '&' : '?') + 'seed=' + encodeURIComponent(seed) + (opt.query ? '&' + opt.query : '');
const measure = opt.measure == null ? 6000 : Number(opt.measure);
const top = Number(opt.top) || 25;

const sleep = (page, ms) => page.waitForTimeout(ms);
const D = '__GH_DEBUG__';

/* each scenario: setup(page) puts the player somewhere, run(page) is what is measured */
const SCENARIOS = {
  /* standing at the spawn point in daylight */
  spawn: { settle: 3000 },
  /* a straight 200 m sprint from the spawn point (9.5 m/s for 21 s) */
  walk: {
    settle: 2500,
    async run(page) {
      await page.evaluate(`${D}.look(2.2,-.08)`);
      await page.keyboard.down('Shift');
      await page.keyboard.down('w');
      await sleep(page, 21000);
      await page.keyboard.up('w');
      await page.keyboard.up('Shift');
    },
  },
  /* 60 animals in front of the player */
  herd: {
    settle: 3500,
    async setup(page) {
      await page.evaluate(`${D}.look(2.2,-.12);${D}.spawn('cow',10);${D}.spawn('sheep',10);${D}.spawn('horse',8);
        ${D}.spawn('deer',8);${D}.spawn('chicken',8);${D}.spawn('dog',6);${D}.spawn('hopper',10)`);
    },
  },
  /* the plaza of the biggest home-island city */
  village: {
    settle: 3500,
    async setup(page) {
      await page.evaluate(`${D}.teleport(-195,238);${D}.look(0,-.03)`);
    },
  },
  /* open savanna by the watering hole */
  savanna: {
    settle: 5000,
    async setup(page) {
      await page.evaluate(`${D}.teleport(-844,1440);${D}.look(-2.5,-.06)`);
    },
  },
  /* two minutes of sprinting up and down the same 190 m line, three laps.
     Scenery is uploaded on the first lap; after that the geometry count at
     each turn must stay level, however many animals came and went. */
  walk2: {
    settle: 2500,
    async run(page, log) {
      const t0 = Date.now();
      await page.keyboard.down('Shift');
      await page.keyboard.down('w');
      for (let leg = 0; leg < 6; leg++) {
        await page.evaluate(`${D}.look(${leg % 2 ? (2.2 - Math.PI).toFixed(4) : 2.2},-.08)`);
        await sleep(page, 20000);
        const r = await page.evaluate(`({g:${D}.render.geometries,c:${D}.render.calls,x:${D}.state.x,z:${D}.state.z,n:${D}.counts,b:${D}.bake||null})`);
        log.push({ t: Math.round((Date.now() - t0) / 1000), leg: leg + 1, end: leg % 2 ? 'near' : 'far', geometries: r.g, calls: r.c, x: r.x, z: r.z,
          animals: r.n.cows + r.n.bulls + r.n.hoppers + r.n.pets, small: r.n.bees + r.n.butterflies + r.n.birds + r.n.ants, persons: r.n.persons,
          disposed: r.b ? r.b.disposed : null, tracked: r.b ? r.b.tracked : null });
      }
      await page.keyboard.up('w');
      await page.keyboard.up('Shift');
    },
  },
};

function summariseProfile(profile, n) {
  const self = new Map();
  const dts = profile.timeDeltas || [];
  const byId = new Map(profile.nodes.map((nd) => [nd.id, nd]));
  let total = 0;
  for (let i = 0; i < profile.samples.length; i++) {
    const nd = byId.get(profile.samples[i]);
    const dt = (dts[i] || 0) / 1000;
    total += dt;
    const cf = nd.callFrame;
    const key = (cf.functionName || '(anonymous)') + (cf.url ? ' @' + cf.url.split('/').pop().split('?')[0].slice(-28) + ':' + cf.lineNumber : '');
    self.set(key, (self.get(key) || 0) + dt);
  }
  const rows = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
  return { totalMs: +total.toFixed(1), rows: rows.map(([k, v]) => ({ fn: k, ms: +v.toFixed(1), pct: +(v / total * 100).toFixed(1) })) };
}

async function runScenario(name) {
  const sc = SCENARIOS[name];
  if (!sc) throw new Error('unknown scenario ' + name);
  const gpuArgs = opt.gpu
    ? ['--headless=new', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=' + (process.platform === 'darwin' ? 'metal' : 'default')]
    : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'];
  const capArgs = opt.uncapped ? ['--disable-frame-rate-limit', '--disable-gpu-vsync'] : [];
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required', ...gpuArgs, ...capArgs],
  });
  const errors = [];
  const out = { scenario: name };
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('Failed to load resource')) errors.push('console: ' + m.text());
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#menu:not([hidden])', { timeout: 120000 });
    await page.click('#play');
    await page.waitForFunction(() => window.__GH_NET__?.state === 'play', null, { timeout: 30000 });
    await page.evaluate(`${D}.god(true)`);
    /* same resolution and detail for every run, unless the governor itself is under test */
    if (!opt.auto) await page.evaluate(`${D}.setQuality&&${D}.setQuality(2,1)`);
    if (sc.setup) await sc.setup(page);
    await sleep(page, sc.settle || 2500);
    const g0 = await page.evaluate(`${D}.render.geometries`);
    let cdp = null;
    if (opt.profile) {
      cdp = await page.context().newCDPSession(page);
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 150 });
      await cdp.send('Profiler.start');
    }
    const log = [];
    await page.evaluate(`${D}.record(true)`);
    if (sc.run) await sc.run(page, log);
    else await sleep(page, measure);
    const rec = await page.evaluate(`${D}.record(false)`);
    if (cdp) {
      const { profile } = await cdp.send('Profiler.stop');
      mkdirSync(opt.profile, { recursive: true });
      writeFileSync(join(opt.profile, name + '.cpuprofile'), JSON.stringify(profile));
      out.profile = summariseProfile(profile, top);
    }
    const end = await page.evaluate(`({render:${D}.render,counts:${D}.counts,state:${D}.state,quality:${D}.quality||null,
      spawnCost:${D}.spawnCost||null,bake:${D}.bake||null,world:window.__GH_WORLD__?window.__GH_WORLD__.checksum:null})`);
    if (opt.shot) {
      mkdirSync(opt.shot, { recursive: true });
      await page.screenshot({ path: join(opt.shot, name + '.png') });
    }
    Object.assign(out, { rec, geometriesStart: g0, ...end });
    if (log.length) out.log = log;
  } catch (e) {
    out.fatal = e.message;
  } finally {
    await browser.close();
  }
  out.errors = errors;
  return out;
}

const names = (opt.scenario || 'spawn,walk,herd,village,savanna').split(',').filter(Boolean);
const results = [];
for (const n of names) {
  const r = await runScenario(n);
  results.push(r);
  if (r.fatal || !r.rec) { console.log(n + ': FAILED ' + (r.fatal || 'no recording') + ' ' + JSON.stringify(r.errors)); continue; }
  const f = r.rec.frame, u = r.rec.update, re = r.rec.render, o = r.rec.other, h = r.rec.hitches;
  console.log(
    `${n.padEnd(8)} calls ${String(r.render.calls).padStart(5)}  tris ${String(Math.round(r.render.triangles / 1000)).padStart(4)}k  geo ${String(r.geometriesStart).padStart(5)}→${String(r.render.geometries).padEnd(5)}` +
    `  upd ${u.avg.toFixed(2)}/${u.p95.toFixed(2)}/${u.max.toFixed(1)}  ren ${re.avg.toFixed(2)}/${re.p95.toFixed(2)}/${re.max.toFixed(1)}  oth ${o.avg.toFixed(2)}/${o.max.toFixed(1)}` +
    `  frame ${f.avg.toFixed(2)}/${f.p95.toFixed(2)}/${f.max.toFixed(1)}  n=${r.rec.frames} >25ms:${h.over25} >33ms:${h.over33} >50ms:${h.over50}` +
    `  worst ${JSON.stringify(r.rec.worst)}  cksum ${r.world}  pr ${r.render.pixelRatio}` + (r.errors.length ? '  ERRORS ' + JSON.stringify(r.errors) : ''));
  if (opt.spikes && r.rec.spikes) console.log('   spikes ' + JSON.stringify(r.rec.spikes) + (r.spawnCost ? '\n   spawns ' + JSON.stringify(r.spawnCost) : ''));
  if (r.log) for (const l of r.log) console.log('   t=' + l.t + 's leg ' + l.leg + ' (' + l.end + ' end) geometries=' + l.geometries + ' calls=' + l.calls + ' animals=' + l.animals + ' small=' + l.small + ' persons=' + l.persons + ' disposed=' + l.disposed + ' tracked=' + l.tracked + ' at ' + l.x + ',' + l.z);
  if (r.profile) {
    console.log('   profile: ' + r.profile.totalMs + ' ms sampled');
    for (const row of r.profile.rows) console.log('   ' + String(row.ms).padStart(8) + ' ms ' + String(row.pct).padStart(5) + '%  ' + row.fn);
  }
}
if (opt.json) writeFileSync(opt.json, JSON.stringify(results, null, 2));
process.exit(results.some((r) => r.fatal || r.errors.length) ? 1 : 0);
