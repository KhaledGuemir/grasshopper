/* Scripted game-feel check: drives the real game in headless Chrome and
 * measures what a headless browser can measure about how it feels.
 *
 *   node tools/feel-check.mjs --url http://localhost:3103/ --gpu --shots /tmp/shots
 *   node tools/feel-check.mjs --only move,cam          # a subset
 *
 * Sections (--only, comma separated; default all):
 *   move   acceleration / stop curves, top speeds, jump apex, tap jump
 *   cam    head bob, landing dip, sprint FOV, look 1:1, third-person arm, car
 *   hit    punch contact (marker, squash-and-pop, kick), recoil spring,
 *          view-model sway, low-health pulse
 *   fx     particle draw calls with 300 live specks, frame pacing, screenshots
 *   audio  graph state, mix levels (peak / RMS) per scene, voices, mute
 *   modes  swimming, riding, leaving a car, tower lifts, admin flight
 *   touch  a phone-sized touch page: stick, look drag, jump and punch buttons
 *   guest  a real two-page room: particles, punch and shot feedback on the guest
 *
 * Options: --url, --seed (4242), --gpu, --shots <dir> (screenshots are skipped
 * without it), --prefix <name> (default "feel-").
 * Prints one JSON report. Exits 1 on a page error or a failed expectation.
 */
import { chromium } from 'playwright-core';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--gpu') opt.gpu = true;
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
const url = base + (base.includes('?') ? '&' : '?') + 'seed=' + encodeURIComponent(opt.seed || '4242');
const only = opt.only ? opt.only.split(',') : ['move', 'cam', 'hit', 'fx', 'audio', 'modes', 'touch', 'guest'];
const prefix = opt.prefix || 'feel-';
const shotPath = (name) => (opt.shots ? path.join(opt.shots, prefix + name + '.png') : null);
const gpuArgs = opt.gpu
  ? ['--headless=new', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=' + (process.platform === 'darwin' ? 'metal' : 'default')]
  : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'];

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required', ...gpuArgs],
});
const errors = [];
const failed = [];
const report = { url, gpu: !!opt.gpu };
/* a dev server that hot-reloads the page mid-run would leave us waiting forever */
const watchdog = setTimeout(() => {
  console.log(JSON.stringify({ ...report, fatal: 'timed out after 20 minutes', failed, errors }, null, 1));
  process.exit(1);
}, 20 * 60 * 1000);
const expect = (ok, what) => {
  if (!ok) failed.push(what);
};
let exitCode = 0;

/* Helpers that live in the page for every scenario. */
function installHelpers() {
  const D = window.__GH_DEBUG__;
  let ts = 0;
  const H = (window.__FEEL__ = {
    D,
    key: (type, k) => window.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true })),
    frame: () => new Promise((r) => requestAnimationFrame((t) => { ts = t; r(t); })),
    frames: async (n) => { for (let i = 0; i < n; i++) await H.frame(); },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    release: () => ['w', 'a', 's', 'd', 'Shift', ' '].forEach((k) => H.key('keyup', k)),
    /* sample every frame for ms; each row is what fn(cam, feel, dtSeconds, t) returns */
    record: async (ms, fn) => {
      const rows = [];
      await H.frame();
      let prevT = ts;
      const t0 = ts;
      let prev = D.cam();
      while (ts - t0 < ms) {
        await H.frame();
        const c = D.cam();
        const dt = Math.min(0.05, (ts - prevT) / 1000);
        c.v = Math.hypot(c.px - prev.px, c.pz - prev.pz) / Math.max(dt, 1e-4);
        rows.push(fn(c, D.feel, dt, (ts - t0) / 1000));
        prev = c;
        prevT = ts;
      }
      return rows;
    },
    mark: (what) => console.log('[feel] ' + what + '  (heap ' + (performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : '?') + ' MB, geometries ' + D.render.geometries + ', frame ' + D.frame.avg + ' ms)'),
    round: (v, n) => +v.toFixed(n == null ? 3 : n),
    med: (a) => { const b = a.slice().sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : null; },
  });
}

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('pageerror', (e) => { errors.push('pageerror: ' + e.message); console.error('pageerror: ' + e.message); });
  const started = Date.now();
  page.on('crash', () => {
    console.error('page crashed after ' + ((Date.now() - started) / 1000).toFixed(1) + 's');
    console.log(JSON.stringify({ ...report, fatal: 'the page crashed', failed, errors }, null, 1));
    process.exit(1);
  });
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('Failed to load resource')) { errors.push('console: ' + m.text()); console.error('console: ' + m.text().slice(0, 300)); }
    /* progress marks from the page go to stderr, so a stall can be located */
    else if (m.text().startsWith('[feel]')) console.error(((Date.now() - started) / 1000).toFixed(1) + 's ' + m.text());
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#menu:not([hidden])', { timeout: 120000 });
  await page.click('#play');
  await page.waitForFunction(() => window.__GH_NET__?.state === 'play', null, { timeout: 30000 });
  await page.evaluate(() => window.__GH_DEBUG__.god(true));
  await page.evaluate(installHelpers);
  /* liveness: is the page still drawing frames and firing timers? */
  await page.evaluate(() => {
    const L = (window.__LIVE__ = { raf: performance.now(), to: performance.now(), rafN: 0, toN: 0 });
    const loop = () => { L.raf = performance.now(); L.rafN++; requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
    const to = () => { L.to = performance.now(); L.toN++; setTimeout(to, 200); };
    to();
  });
  const live = setInterval(async () => {
    const r = await Promise.race([
      page.evaluate(() => { const L = window.__LIVE__; const n = performance.now(); return { rafAge: Math.round(n - L.raf), timerAge: Math.round(n - L.to), vis: document.visibilityState, heap: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : 0 }; }).catch((e) => 'evaluate failed: ' + e.message),
      new Promise((res) => setTimeout(() => res('no answer from the page in 6 s (main thread blocked?)'), 6000)),
    ]);
    if (typeof r === 'string' || r.rafAge > 1500 || r.timerAge > 1500) console.error(((Date.now() - started) / 1000).toFixed(1) + 's liveness: ' + JSON.stringify(r));
  }, 7000);
  /* a storm rolls in 20 s into every new game: start and stop one now, which
     pushes the next one minutes away, so every section sees clear weather */
  const clearSky = () => page.evaluate(async () => { const D = window.__GH_DEBUG__; D.storm(true); D.storm(false); D.setDay(0.25); await window.__FEEL__.sleep(1200); });
  await clearSky();
  report.world = await page.evaluate(() => window.__GH_WORLD__ && window.__GH_WORLD__.checksum);
  const shoot = async (name) => {
    const p = shotPath(name);
    if (p) await page.screenshot({ path: p });
    return p;
  };

  /* ------------------------------------------------------------ move */
  if (only.includes('move')) {
    await page.evaluate(() => window.__FEEL__.mark('move'));
    report.move = await page.evaluate(async () => {
      const H = window.__FEEL__, D = H.D;
      D.setDay(0.25);
      D.teleport(-30, 40);
      D.look(0, -0.08);
      await H.frames(20);
      const row = (c, f, dt, t) => [H.round(t), H.round(c.v, 2), H.round(c.jy)];
      const out = {};
      const steady = (rows, from) => H.round(H.med(rows.filter((r) => r[0] > from).map((r) => r[1])), 2);
      const reach = (rows, v) => { const r = rows.find((q) => q[1] >= v); return r ? r[0] : null; };
      const stop = (rows) => { const r = rows.find((q) => q[1] < 0.05); return r ? r[0] : null; };
      H.key('keydown', 'w');
      let rows = await H.record(800, row);
      out.walkTop = steady(rows, 0.4);
      out.walkMax = Math.max(...rows.map((r) => r[1]));
      out.walkT90 = reach(rows, 5.8 * 0.9);
      out.walkTfull = reach(rows, 5.79);
      out.walkCurve = rows.slice(0, 14).map((r) => r[1]);
      H.key('keyup', 'w');
      rows = await H.record(400, row);
      out.walkStop = stop(rows);
      out.walkStopCurve = rows.slice(0, 10).map((r) => r[1]);
      H.key('keydown', 'Shift'); H.key('keydown', 'w');
      rows = await H.record(1200, row);
      out.sprintTop = steady(rows, 0.7);
      out.sprintMax = Math.max(...rows.map((r) => r[1]));
      out.sprintT90 = reach(rows, 9.5 * 0.9);
      out.sprintTfull = reach(rows, 9.49);
      out.sprintCurve = rows.slice(0, 22).map((r) => r[1]);
      H.key('keyup', 'w'); H.key('keyup', 'Shift');
      rows = await H.record(450, row);
      out.sprintStop = stop(rows);
      H.key('keydown', 's'); rows = await H.record(700, row); out.backTop = steady(rows, 0.4); H.key('keyup', 's'); await H.sleep(300);
      H.key('keydown', 'd'); rows = await H.record(700, row); out.strafeTop = steady(rows, 0.4); H.key('keyup', 'd'); await H.sleep(300);
      H.key('keydown', 'w'); H.key('keydown', 'd'); rows = await H.record(700, row); out.diagonalTop = steady(rows, 0.4); H.key('keyup', 'w'); H.key('keyup', 'd'); await H.sleep(300);
      /* jumps: hold for the whole rise, then a 50 ms tap */
      H.key('keydown', ' '); rows = await H.record(450, row); H.key('keyup', ' ');
      rows = rows.concat(await H.record(500, row));
      out.jumpApexHold = Math.max(...rows.map((r) => r[2]));
      H.key('keydown', ' '); await H.sleep(50); H.key('keyup', ' ');
      rows = await H.record(800, row);
      out.jumpApexTap = Math.max(...rows.map((r) => r[2]));
      /* running jump with the keys released in the air: momentum carries */
      H.key('keydown', 'w'); await H.sleep(500); H.key('keydown', ' '); await H.sleep(80); H.key('keyup', 'w');
      rows = await H.record(300, row); H.key('keyup', ' ');
      out.airCarry = rows.length ? rows[rows.length - 1][1] : null;
      await H.sleep(700);
      /* buffered jump: press 80 ms before landing, released again before touchdown */
      H.key('keydown', ' '); await H.sleep(60); H.key('keyup', ' ');
      let landings = 0, last = 0, pressed = false;
      rows = await H.record(1500, (c) => {
        if (c.jy <= 0 && last > 0) landings++;
        if (!pressed && c.jv < -4.2 && c.jy < 0.42 && c.jy > 0.05) { pressed = true; H.key('keydown', ' '); setTimeout(() => H.key('keyup', ' '), 30); }
        last = c.jy;
        return 0;
      });
      /* two landings: the tap, then the jump the buffered press started */
      out.bufferedJumps = landings;
      H.release();
      return out;
    });
    const m = report.move;
    expect(Math.abs(m.walkTop - 5.8) < 0.02 && m.walkMax < 5.85, 'walk top speed 5.8');
    expect(Math.abs(m.sprintTop - 9.5) < 0.02 && m.sprintMax < 9.56, 'sprint top speed 9.5');
    expect(m.walkTfull >= 0.12 && m.walkTfull <= 0.24, 'walk reaches full speed in 0.15-0.2 s');
    expect(m.walkStop >= 0.07 && m.walkStop <= 0.17, 'walk stops in about 0.12 s');
    expect(m.jumpApexHold > 1.13 && m.jumpApexHold < 1.24, 'jump apex about 1.2 m');
    expect(m.jumpApexTap < m.jumpApexHold - 0.3, 'tap jump is lower');
    expect(m.backTop < m.strafeTop && m.strafeTop < m.walkTop, 'backpedal < strafe < forward');
    expect(m.bufferedJumps === 2, 'buffered jump fires on landing');
  }

  /* ------------------------------------------------------------- cam */
  if (only.includes('cam')) {
    await clearSky();
    await page.evaluate(() => window.__FEEL__.mark('cam'));
    report.cam = await page.evaluate(async () => {
      const H = window.__FEEL__, D = H.D;
      const out = {};
      D.setDay(0.25);
      D.teleport(-30, 40);
      D.look(0, -0.08);
      await H.sleep(900);
      /* idle: only breathing moves the eye */
      let rows = await H.record(1500, (c) => [c.y - c.jy, c.pitch, c.yaw, c.fov]);
      out.idleEyeRange = H.round(Math.max(...rows.map((r) => r[0])) - Math.min(...rows.map((r) => r[0])), 4);
      out.idleFov = H.round(rows[rows.length - 1][3], 2);
      /* look is 1:1: the camera is at the commanded angles on the very next frame */
      let worst = 0;
      for (let i = 0; i < 12; i++) {
        const yaw = Math.sin(i * 1.7) * 1.3, pitch = Math.cos(i * 2.3) * 0.6;
        D.look(yaw, pitch);
        await H.frames(2);
        const c = D.cam();
        let dy = (c.yaw - yaw) % (Math.PI * 2);
        if (dy > Math.PI) dy -= Math.PI * 2;
        if (dy < -Math.PI) dy += Math.PI * 2;
        worst = Math.max(worst, Math.abs(dy), Math.abs(c.pitch - pitch));
      }
      out.lookErrorIdle = H.round(worst, 5);
      D.look(0, -0.08);
      /* walking: bob locked to the step cycle */
      H.key('keydown', 'w');
      await H.sleep(500);
      rows = await H.record(1600, (c, f) => [c.y - c.jy - 1.7, c.x - c.px, f.stride, c.yaw, c.pitch + 0.08, c.roll]);
      out.walkBobRange = H.round(Math.max(...rows.map((r) => r[0])) - Math.min(...rows.map((r) => r[0])), 4);
      out.walkSwayRange = H.round(Math.max(...rows.map((r) => r[1])) - Math.min(...rows.map((r) => r[1])), 4);
      /* the eye is lowest when a foot lands (sin(stride) = +-1) and highest between */
      const low = rows.filter((r) => Math.abs(Math.sin(r[2])) > 0.95).map((r) => r[0]);
      const high = rows.filter((r) => Math.abs(Math.sin(r[2])) < 0.3).map((r) => r[0]);
      out.bobAtFootfall = H.round(H.med(low), 4);
      out.bobMidStride = H.round(H.med(high), 4);
      out.stepsPerSecond = H.round((rows[rows.length - 1][2] - rows[0][2]) / Math.PI / 1.6, 2);
      out.walkYawError = H.round(Math.max(...rows.map((r) => Math.abs(r[3]))), 6);
      out.walkPitchWobble = H.round(Math.max(...rows.map((r) => Math.abs(r[4]))), 4);
      /* turning while walking: still exact */
      worst = 0;
      for (let i = 0; i < 10; i++) {
        const yaw = i * 0.3;
        D.look(yaw, -0.08);
        await H.frames(1);
        const c = D.cam();
        let dy = (c.yaw - yaw) % (Math.PI * 2);
        if (dy > Math.PI) dy -= Math.PI * 2;
        if (dy < -Math.PI) dy += Math.PI * 2;
        worst = Math.max(worst, Math.abs(dy));
      }
      out.lookErrorWalking = H.round(worst, 6);
      D.look(0, -0.08);
      /* sprint: FOV eases out, bob grows */
      H.key('keydown', 'Shift');
      rows = await H.record(1500, (c, f, dt, t) => [H.round(t, 2), H.round(c.fov, 2), c.y - c.jy - 1.7]);
      out.sprintFov = H.round(rows[rows.length - 1][1], 2);
      out.sprintFovCurve = rows.filter((r, i) => i % 6 === 0).slice(0, 10).map((r) => r[1]);
      const late = rows.slice(Math.floor(rows.length / 2));
      out.sprintBobRange = H.round(Math.max(...late.map((r) => r[2])) - Math.min(...late.map((r) => r[2])), 4);
      H.key('keyup', 'Shift'); H.key('keyup', 'w');
      rows = await H.record(900, (c) => [c.fov]);
      out.fovAfterSprint = H.round(rows[rows.length - 1][0], 2);
      /* strafe: lean into it */
      H.key('keydown', 'd');
      await H.sleep(500);
      rows = await H.record(500, (c) => [c.roll]);
      out.strafeRoll = H.round(H.med(rows.map((r) => r[0])), 4);
      H.key('keyup', 'd');
      await H.sleep(500);
      /* landing dip */
      H.key('keydown', ' '); await H.sleep(380); H.key('keyup', ' ');
      rows = await H.record(1200, (c, f) => [c.jy, c.y - c.jy - 1.7, f.dip]);
      const landed = rows.findIndex((r, i) => i > 3 && r[0] <= 0 && rows[i - 1][0] > 0);
      const after = rows.slice(Math.max(0, landed));
      out.landingDip = H.round(Math.min(...after.map((r) => r[2])), 4);
      out.landingRebound = H.round(Math.max(...after.map((r) => r[2])), 4);
      out.dipSettled = H.round(Math.abs(rows[rows.length - 1][2]), 4);
      /* damage kick and shake decay back to nothing */
      D.hurt(1);
      await H.frames(2);
      const tr0 = D.feel.trauma;
      rows = await H.record(1200, (c, f) => [f.trauma, c.roll]);
      out.hurtTrauma = H.round(tr0, 3);
      out.hurtRollPeak = H.round(Math.max(...rows.map((r) => Math.abs(r[1]))), 4);
      out.traumaAfter1s = H.round(rows[rows.length - 1][0], 4);
      D.setHp(10);
      /* a tornado nearby keeps the ground rumbling; it stops when the funnel is gone */
      await H.sleep(600);
      const here = D.cam();
      D.tornado(here.px, here.pz + 40);
      await H.sleep(700);
      rows = await H.record(500, (c, f) => [f.trauma]);
      out.tornadoRumble = H.round(H.med(rows.map((r) => r[0])), 3);
      D.tornado();
      await H.sleep(900);
      out.rumbleAfterTornado = H.round(D.feel.trauma, 4);
      H.release();
      return out;
    });
    const c = report.cam;
    expect(c.tornadoRumble > 0.12 && c.rumbleAfterTornado < 0.02, 'a tornado nearby shakes the view, and stops');
    expect(c.lookErrorIdle < 0.006, 'look is 1:1 when idle (only breathing on top)');
    expect(c.walkYawError < 1e-5 && c.lookErrorWalking < 1e-5, 'yaw is exact while walking and turning');
    expect(c.walkBobRange > 0.02 && c.walkBobRange < 0.09, 'walk bob 2-9 cm');
    expect(c.bobAtFootfall < c.bobMidStride, 'eye is lowest at the footfall');
    expect(c.sprintFov > 74.5 && c.sprintFov < 77.5, 'sprint FOV about 76');
    expect(Math.abs(c.fovAfterSprint - 70) < 0.3, 'FOV returns to 70');
    expect(c.landingDip < -0.05 && c.landingDip > -0.25, 'landing dip 5-25 cm');
    expect(c.traumaAfter1s < 0.02, 'shake decays');
    expect(Math.abs(c.strafeRoll) > 0.008, 'leans into a strafe');

    /* third person: the spring arm */
    await page.keyboard.press('F3');
    report.third = await page.evaluate(async () => {
      const H = window.__FEEL__, D = H.D;
      const out = {};
      D.teleport(-30, 40);
      D.look(0.6, -0.2);
      await H.sleep(700);
      const dist = (c) => Math.hypot(c.x - c.px, c.z - c.pz);
      let rows = await H.record(300, (c) => [dist(c)]);
      out.restDistance = H.round(H.med(rows.map((r) => r[0])), 3);
      H.key('keydown', 'Shift'); H.key('keydown', 'w');
      rows = await H.record(1500, (c, f, dt, t) => [H.round(t, 2), H.round(dist(c), 3)]);
      out.sprintDistance = H.round(rows[rows.length - 1][1], 3);
      out.maxDistance = Math.max(...rows.map((r) => r[1]));
      out.lagCurve = rows.filter((r, i) => i % 8 === 0).slice(0, 10).map((r) => r[1]);
      /* aim stays exact in third person too */
      let worst = 0;
      for (let i = 0; i < 8; i++) {
        const yaw = 0.6 + i * 0.25;
        D.look(yaw, -0.2);
        await H.frames(1);
        const c = D.cam();
        let dy = (c.yaw - yaw) % (Math.PI * 2);
        if (dy > Math.PI) dy -= Math.PI * 2;
        if (dy < -Math.PI) dy += Math.PI * 2;
        worst = Math.max(worst, Math.abs(dy));
      }
      out.lookError = H.round(worst, 6);
      H.release();
      rows = await H.record(1200, (c) => [dist(c)]);
      out.settledDistance = H.round(rows[rows.length - 1][0], 3);
      return out;
    });
    await page.evaluate(async () => { const H = window.__FEEL__; H.key('keydown', 'Shift'); H.key('keydown', 'w'); await H.sleep(700); });
    report.third.shot = await shoot('third-person');
    await page.evaluate(() => window.__FEEL__.release());
    await page.keyboard.press('F3');
    expect(report.third.maxDistance > report.third.restDistance + 0.25, 'third-person arm stretches when sprinting');
    expect(Math.abs(report.third.settledDistance - report.third.restDistance) < 0.05, 'arm settles back');
    expect(report.third.lookError < 1e-5, 'third-person yaw is exact');

    /* car: chase camera on springs, body roll and pitch */
    report.car = await page.evaluate(async () => {
      const H = window.__FEEL__, D = H.D;
      const out = {};
      const city = D.places.city;
      D.teleport(city.x, city.z);
      await H.sleep(300);
      const car = D.drive();
      if (!car) return { error: 'no car' };
      await H.sleep(600);
      const behind = (c, k) => Math.hypot(c.x - k.x, c.z - k.z);
      let c0 = D.cam();
      out.restBehind = H.round(behind(c0, D.car), 2);
      out.restFov = H.round(c0.fov, 2);
      H.key('keydown', 'w');
      let rows = await H.record(1500, (c, f, dt, t) => { const k = D.car; return [H.round(t, 2), H.round(k.speed, 2), H.round(behind(c, k), 2), H.round(c.fov, 2), H.round(k.pitch, 4), H.round(k.roll, 4)]; });
      out.speedReached = rows[rows.length - 1][1];
      out.maxBehind = Math.max(...rows.map((r) => r[2]));
      out.fovAtSpeed = rows[rows.length - 1][3];
      out.squatPitch = Math.min(...rows.map((r) => r[4]));
      /* steer: the body leans and the camera heading trails the car */
      H.key('keydown', 'd');
      rows = await H.record(600, (c) => { const k = D.car; const camH = Math.atan2(k.x - c.x, k.z - c.z); let d = (k.r - camH) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return [k.roll, d]; });
      out.leanRoll = H.round(rows.reduce((m, r) => (Math.abs(r[0]) > Math.abs(m) ? r[0] : m), 0), 4);
      out.headingLag = H.round(Math.max(...rows.map((r) => Math.abs(r[1]))), 3);
      out.speedInTurn = H.round(D.car.speed, 1);
      const au = await D.audio(300);
      out.engineLevel = H.round(au.ambience.engine, 4);
      return out;
    });
    report.car.shot = await shoot('car-camera');
    report.car.after = await page.evaluate(async () => {
      const H = window.__FEEL__, D = H.D;
      H.key('keyup', 'd'); H.key('keyup', 'w');
      H.key('keydown', ' ');
      const rows = await H.record(700, () => [D.car.pitch]);
      H.key('keyup', ' ');
      const dive = Math.max(...rows.map((r) => r[0]));
      const k = D.car;
      D.teleport(k.x + 6, k.z + 6);
      await H.sleep(400);
      return { brakeDive: H.round(dive, 4), fovOnFoot: H.round(D.cam().fov, 2), particles: D.feel.particles };
    });
    if (!report.car.error) {
      expect(report.car.maxBehind > report.car.restBehind + 0.4, 'chase camera falls back under acceleration');
      expect(report.car.fovAtSpeed > report.car.restFov + 3, 'car FOV opens with speed');
      expect(Math.abs(report.car.leanRoll) > 0.01, 'car body leans in a turn');
      expect(report.car.headingLag > 0.03, 'chase camera heading lags the car');
      expect(report.car.after.brakeDive > 0.008, 'car dives under braking');
      expect(report.car.engineLevel > 0.02, 'the engine is running while driving');
    }
  }

  /* ------------------------------------------------------------- hit */
  if (only.includes('hit')) {
    await clearSky();
    await page.evaluate(() => window.__FEEL__.mark('hit'));
    report.hit = await page.evaluate(async () => {
      const H = window.__FEEL__, D = H.D;
      const out = {};
      D.gear('none');
      D.fx.clear();
      D.teleport(-30, 40);
      D.look(0, -0.25);
      await H.sleep(500);
      /* a cow lands 5 m ahead; step up to it and swing in the same tick */
      D.spawn('cow', 1);
      D.teleport(-30, 40 - 3.4);
      D.look(0, -0.25);
      const before = D.feel.particles;
      H.key('keydown', 'e'); H.key('keyup', 'e');
      const mark = document.getElementById('hitmark');
      out.particlesBefore = before.chips + before.soft;
      out.particlesAfter = D.feel.particles.chips + D.feel.particles.soft;
      let rows = await H.record(700, (c, f) => [f.pops, f.popY, c.pitch + 0.25, f.trauma, mark ? +mark.style.opacity : 0]);
      out.markerOpacityPeak = Math.max(...rows.map((r) => r[4]));
      out.popActive = rows[0][0];
      out.popSquash = H.round(Math.min(...rows.map((r) => r[1])), 3);
      out.popOvershoot = H.round(Math.max(...rows.map((r) => r[1])), 3);
      out.popEnd = H.round(rows[rows.length - 1][1], 4);
      out.popsLeft = rows[rows.length - 1][0];
      out.kickPitch = H.round(rows.reduce((m, r) => (Math.abs(r[2]) > Math.abs(m) ? r[2] : m), 0), 4);
      out.markerEnd = rows[rows.length - 1][4];
      /* view-model sway: snap the view 0.3 rad, the rig trails and returns */
      await H.sleep(400);
      D.look(0.3, -0.25);
      rows = await H.record(900, (c) => { const v = D.vm; return [v.ry, v.x, c.yaw - 0.3]; });
      out.swayPeakYaw = H.round(Math.max(...rows.map((r) => Math.abs(r[0]))), 4);
      out.swaySettled = H.round(Math.abs(rows[rows.length - 1][0]), 5);
      out.cameraYawErrorDuringSway = H.round(Math.max(...rows.map((r) => Math.abs(r[2]))), 6);
      /* stride bob on the rig */
      H.key('keydown', 'w');
      await H.sleep(400);
      rows = await H.record(900, () => [D.vm.y, D.vm.x]);
      H.key('keyup', 'w');
      out.vmBobY = H.round(Math.max(...rows.map((r) => r[0])) - Math.min(...rows.map((r) => r[0])), 4);
      out.vmBobX = H.round(Math.max(...rows.map((r) => r[1])) - Math.min(...rows.map((r) => r[1])), 4);
      await H.sleep(500);
      /* gun: recoil on a spring */
      D.gear('gun');
      D.look(0.3, 0.3);
      await H.sleep(400);
      H.key('keydown', 'e'); H.key('keyup', 'e');
      rows = await H.record(700, (c, f, dt, t) => [H.round(t, 3), H.round(f.gunKick, 3), c.pitch - 0.3]);
      out.recoilPeak = Math.max(...rows.map((r) => r[1]));
      out.recoilPeakAt = rows.find((r) => r[1] === out.recoilPeak)[0];
      out.recoilUndershoot = Math.min(...rows.map((r) => r[1]));
      out.recoilEnd = rows[rows.length - 1][1];
      out.recoilCurve = rows.filter((r, i) => i % 3 === 0).slice(0, 12).map((r) => r[1]);
      out.recoilPitchKick = H.round(Math.max(...rows.map((r) => r[2])), 4);
      out.aimAfterRecoil = H.round(Math.abs(rows[rows.length - 1][2]), 5);
      return out;
    });
    await page.evaluate(() => { const H = window.__FEEL__; H.key('keydown', 'e'); H.key('keyup', 'e'); });
    await page.waitForTimeout(40);
    report.hit.recoilShot = await shoot('gun-recoil');
    /* and the punch again for a picture of the marker */
    await page.evaluate(async () => {
      const H = window.__FEEL__, D = H.D;
      D.gear('none');
      D.teleport(-30, 40);
      D.look(0, -0.25);
      await H.sleep(600);
      D.spawn('chicken', 1);
      D.teleport(-30, 40 - 2.6);
      D.look(0, -0.45);
      H.key('keydown', 'e'); H.key('keyup', 'e');
    });
    await page.waitForTimeout(30);
    report.hit.shot = await shoot('hit-marker');
    /* low health: the vignette breathes with a heartbeat */
    report.lowHealth = await page.evaluate(async () => {
      const H = window.__FEEL__, D = H.D;
      D.gear('none');
      /* a stretch of empty beach, so no animal stands in front of the camera */
      D.teleport(D.places.beach.x + 12, D.places.beach.z); D.look(2.4, -0.1);
      await H.sleep(600);
      D.setHp(2);
      const vig = document.getElementById('hurtVignette');
      const rows = await H.record(2500, (c, f) => [vig ? +vig.style.opacity : 0, f.voices, f.lowHealth]);
      const out = { opacityMin: Math.min(...rows.map((r) => r[0])), opacityMax: Math.max(...rows.map((r) => r[0])), lowK: H.round(rows[rows.length - 1][2], 2), heartbeatVoices: Math.max(...rows.map((r) => r[1])) };
      let beats = 0;
      for (let i = 1; i < rows.length; i++) if (rows[i][1] > rows[i - 1][1]) beats++;
      out.beats = beats;
      return out;
    });
    /* catch it on a beat */
    await page.waitForFunction(() => +document.getElementById('hurtVignette').style.opacity > 0.5, null, { timeout: 5000, polling: 'raf' }).catch(() => {});
    report.lowHealth.shot = await shoot('low-health');
    report.lowHealth.after = await page.evaluate(async () => {
      const H = window.__FEEL__, D = H.D;
      D.setHp(10);
      await H.sleep(700);
      const vig = document.getElementById('hurtVignette');
      return { opacity: vig ? +vig.style.opacity : null };
    });
    const h = report.hit;
    expect(h.markerOpacityPeak > 0.5 && h.markerEnd === 0, 'hit marker flashes and clears');
    expect(h.popActive === 1 && h.popSquash < 0.9 && h.popOvershoot > 1.02 && Math.abs(h.popEnd - 1) < 1e-3 && h.popsLeft === 0, 'struck creature squashes, pops and returns to its exact size');
    expect(h.particlesAfter > h.particlesBefore + 8, 'a hit throws feathers and chips');
    expect(Math.abs(h.kickPitch) > 0.008, 'camera punches on contact');
    expect(h.swayPeakYaw > 0.01 && h.swaySettled < 0.002, 'view model trails a turn and settles');
    expect(h.cameraYawErrorDuringSway < 1e-5, 'the camera itself never lags the look');
    expect(h.recoilPeak > 0.6 && h.recoilPeak < 1.45 && h.recoilUndershoot < 0 && Math.abs(h.recoilEnd) < 0.03, 'recoil springs back with a small overshoot');
    expect(h.aimAfterRecoil < 0.003, 'aim returns exactly after recoil');
    expect(report.lowHealth.opacityMax > 0.4 && report.lowHealth.opacityMin < report.lowHealth.opacityMax - 0.15 && report.lowHealth.beats >= 2, 'low health pulses with a heartbeat');
    expect(report.lowHealth.after.opacity === 0, 'vignette clears when healed');
  }

  /* -------------------------------------------------------------- fx */
  if (only.includes('fx')) {
    await clearSky();
    await page.evaluate(() => window.__FEEL__.mark('fx'));
    report.fx = await page.evaluate(async () => {
      const H = window.__FEEL__, D = H.D;
      const out = {};
      D.setDay(0.25);
      D.teleport(-30, 40);
      D.look(0, -0.3);
      await H.sleep(1200);
      const calls = async () => { await H.frames(2); return D.render.calls; };
      const spawn = () => {
        for (let i = 0; i < 10; i++) D.fx.burst(-30 + (i % 5) - 2, 1.2, 34 - Math.floor(i / 5) * 2, 0xffd76a, 20);
        D.fx.dust(-30, 0.4, 36, 0xe6d59a, 70, 2, 1, 0.8);
        for (let i = 0; i < 6; i++) D.fx.ripple(-30 + i - 3, 0.1, 37, 1.5);
        D.fx.feathers(-30, 1.5, 35, 0xffffff, 24);
      };
      /* draw calls: same view, with and without ~300 live particles */
      const a = [];
      const b = [];
      for (let k = 0; k < 7; k++) {
        D.fx.clear();
        a.push(await calls());
        spawn();
        b.push(await calls());
        if (k === 0) out.live = D.feel.particles;
      }
      out.callsWithout = a;
      out.callsWith = b;
      /* animals wander in and out of view between samples: take the median pair */
      out.extraCalls = H.med(b.map((v, i) => v - a[i]));
      /* frame pacing with a steady 300 alive against none */
      const pace = async (on) => {
        D.fx.clear();
        const dts = [];
        let last = null;
        const end = performance.now() + 2500;
        let n = 0;
        while (performance.now() < end) {
          const t = await H.frame();
          if (last != null) dts.push(t - last);
          last = t;
          if (on && n++ % 20 === 0) spawn();
        }
        dts.sort((x, y) => x - y);
        const avg = dts.reduce((s, v) => s + v, 0) / dts.length;
        return { avg: H.round(avg, 2), p95: H.round(dts[Math.floor(dts.length * 0.95)], 2), max: H.round(dts[dts.length - 1], 2) };
      };
      out.frameWithout = await pace(false);
      out.frameWith = await pace(true);
      out.liveDuringPace = D.feel.particles;
      D.fx.clear();
      /* CPU cost of the whole feel layer per frame, sprinting with ~300 specks alive */
      const api = D.feelApi;
      const cost = {};
      const wrap = (obj, name, key) => {
        const fn = obj[name];
        cost[key] = 0;
        obj[name] = function () { const t = performance.now(); const r = fn.apply(this, arguments); cost[key] += performance.now() - t; return r; };
        return () => { obj[name] = fn; };
      };
      const undo = [wrap(api, 'walk', 'walk'), wrap(api, 'walked', 'walked'), wrap(api, 'frame', 'frame'), wrap(api, 'viewUpdate', 'view'), wrap(api.fx, 'update', 'particles')];
      H.key('keydown', 'Shift'); H.key('keydown', 'w');
      let frames = 0;
      const end = performance.now() + 3000;
      while (performance.now() < end) { await H.frame(); frames++; if (frames % 20 === 0) spawn(); }
      H.release();
      undo.forEach((u) => u());
      out.cpuMsPerFrame = {};
      let total = 0;
      for (const k of Object.keys(cost)) { out.cpuMsPerFrame[k] = H.round(cost[k] / frames, 4); total += cost[k] / frames; }
      out.cpuMsPerFrame.total = H.round(total, 4);
      D.fx.clear();
      return out;
    });
    expect(report.fx.live.chips + report.fx.live.soft >= 290, 'about 300 live particles in the draw-call test');
    expect(report.fx.extraCalls <= 2, '300 particles cost at most 2 draw calls');
    expect(report.fx.cpuMsPerFrame.total < 1, 'the feel layer costs well under a millisecond a frame');

    /* screenshots: real dust from real movement */
    const scene = async (name, setup, hold, delay) => {
      await page.evaluate(setup);
      await page.waitForTimeout(350);
      await page.evaluate(hold);
      await page.waitForTimeout(delay);
      const p = await shoot(name);
      const st = await page.evaluate(() => { const H = window.__FEEL__; const r = { particles: H.D.feel.particles, ground: H.D.ground(), calls: H.D.render.calls }; H.release(); return r; });
      await page.waitForTimeout(300);
      return { shot: p, ...st };
    };
    const sprint = () => { const H = window.__FEEL__; H.key('keydown', 'Shift'); H.key('keydown', 'w'); };
    report.shots = {};
    await page.keyboard.press('F3');
    report.shots.dustSand = await scene('dust-sand', () => { const D = window.__GH_DEBUG__; const p = D.places.beach; D.setDay(0.25); D.teleport(p.x, p.z); D.look(2.2, -0.12); }, sprint, 1300);
    report.shots.dustSnow = await scene('dust-snow', () => { const D = window.__GH_DEBUG__; const p = D.places.snow; D.teleport(p.x, p.z); D.look(2.2, -0.12); }, sprint, 1300);
    report.shots.dustGrass = await scene('dust-grass', () => { const D = window.__GH_DEBUG__; D.teleport(-30, 40); D.look(2.2, -0.12); }, sprint, 1300);
    report.shots.dustSavanna = await scene('dust-savanna', () => { const D = window.__GH_DEBUG__; const p = D.places.savanna; D.teleport(p.x, p.z); D.look(2.2, -0.12); }, sprint, 1300);
    /* landing puff: jump on the beach and catch the frame after touchdown */
    await page.evaluate(() => { const D = window.__GH_DEBUG__; const p = D.places.beach; D.teleport(p.x, p.z + 20); D.look(2.4, -0.25); });
    await page.waitForTimeout(500);
    await page.evaluate(async () => {
      const H = window.__FEEL__;
      H.key('keydown', ' '); await H.sleep(300); H.key('keyup', ' ');
      for (let i = 0; i < 200; i++) { await H.frame(); const c = H.D.cam(); if (i > 5 && c.jy <= 0) break; }
      await H.sleep(140);
    });
    report.shots.landing = { shot: await shoot('landing-puff'), ...(await page.evaluate(() => ({ particles: window.__GH_DEBUG__.feel.particles }))) };
    /* water splash: run off the bank into the lake */
    await page.evaluate(() => { const D = window.__GH_DEBUG__; const L = D.places.lake; D.teleport(L.x, L.z + L.r + 2.2); D.look(0, -0.2); });
    await page.waitForTimeout(500);
    await page.evaluate(async () => {
      const H = window.__FEEL__;
      H.key('keydown', 'w');
      for (let i = 0; i < 240; i++) { await H.frame(); if (H.D.modes.inW) break; }
      await H.sleep(170);
    });
    report.shots.splash = { shot: await shoot('water-splash'), ...(await page.evaluate(() => ({ particles: window.__GH_DEBUG__.feel.particles }))) };
    await page.waitForTimeout(1500);
    report.shots.swim = { shot: await shoot('swim-ripples'), ...(await page.evaluate(() => { const H = window.__FEEL__; const r = { particles: H.D.feel.particles }; H.release(); return r; })) };
    await page.keyboard.press('F3');
    /* first person: the same splash from the eye */
    await page.evaluate(() => { const D = window.__GH_DEBUG__; const L = D.places.lake; D.teleport(L.x, L.z + L.r + 2.2); D.look(0, -0.5); });
    await page.waitForTimeout(500);
    await page.evaluate(async () => {
      const H = window.__FEEL__;
      H.key('keydown', 'w');
      for (let i = 0; i < 240; i++) { await H.frame(); if (H.D.modes.inW) break; }
      await H.sleep(120);
    });
    report.shots.splashFirst = { shot: await shoot('water-splash-first-person') };
    await page.evaluate(() => window.__FEEL__.release());
    /* everything at once, so each emitter can be judged side by side */
    await page.evaluate(() => {
      const D = window.__GH_DEBUG__;
      D.teleport(-30, 40); D.look(0, -0.42);
    });
    await page.waitForTimeout(600);
    await page.evaluate(async () => {
      const H = window.__FEEL__, fx = H.D.fx;
      await H.frames(2);
      const z = 40 - 5.5;
      fx.burst(-36, 1, z, 0xffd76a, 14);
      fx.landing(-33.5, 0.03, z, 'sand', 8);
      fx.landing(-31, 0.03, z, 'grass', 8);
      fx.landing(-28.5, 0.03, z, 'snow', 8);
      fx.splash(-26, 0.05, z, 1.2);
      fx.feathers(-24, 1.3, z, 0xf6f2e6, 14);
      fx.chips(-30, 1, z + 2, 0xcf4436, 10, 0, 0.5, 1, 4);
      await H.sleep(170);
    });
    report.shots.gallery = { shot: await shoot('particle-gallery'), ...(await page.evaluate(() => ({ particles: window.__GH_DEBUG__.feel.particles }))) };
    await page.waitForTimeout(1200);
  }

  /* ----------------------------------------------------------- audio */
  if (only.includes('audio')) {
    await clearSky();
    await page.evaluate(() => window.__FEEL__.mark('audio'));
    report.audio = await page.evaluate(async () => {
      const H = window.__FEEL__, D = H.D, api = D.feelApi;
      const out = {};
      const lv = (r) => ({ peak: r.peak, rms: r.rms, voices: r.voices });
      D.fx.clear();
      D.setDay(0.25);
      D.storm(false);
      D.teleport(-30, 40);
      await H.sleep(2500);
      H.mark('audio: day meadow');
      let r = await D.audio(1500);
      out.context = r.context;
      out.master = r.master;
      out.dayMeadow = Object.assign(lv(r), { layers: Object.assign({}, r.ambience) });
      /* footsteps on each surface */
      out.steps = {};
      const P = D.places;
      const spots = { grass: [-30, 40], sand: [P.beach.x, P.beach.z], snow: [P.snow.x, P.snow.z], savanna: [P.savanna.x, P.savanna.z], dirt: [P.city.x + 3, P.city.z + 3], wood: P.bridge ? [P.bridge.x, P.bridge.z] : null };
      for (const k of Object.keys(spots)) {
        if (!spots[k]) continue;
        H.mark('audio: steps on ' + k);
        D.teleport(spots[k][0], spots[k][1]);
        if (k === 'wood') D.look(P.bridge.yaw, -0.08); else D.look(0, -0.08);
        await H.sleep(300);
        const g = D.ground();
        H.key('keydown', 'w');
        await H.sleep(250);
        r = await D.audio(1300);
        H.key('keyup', 'w');
        out.steps[k] = Object.assign(lv(r), { ground: g });
        await H.sleep(300);
      }
      /* sprint + jump on grass: the busiest the body gets */
      D.teleport(-30, 40); D.look(0, -0.08);
      await H.sleep(300);
      H.key('keydown', 'Shift'); H.key('keydown', 'w'); H.key('keydown', ' ');
      let maxVoices = 0;
      const iv = setInterval(() => { maxVoices = Math.max(maxVoices, D.feel.voices); }, 30);
      r = await D.audio(1800);
      clearInterval(iv);
      H.release();
      out.sprintJump = Object.assign(lv(r), { maxVoices });
      await H.sleep(500);
      /* night: crickets; storm: wind and rain */
      H.mark('audio: night');
      D.setDay(0.75);
      await H.sleep(5000);
      r = await D.audio(1500);
      out.night = Object.assign(lv(r), { layers: Object.assign({}, r.ambience) });
      D.setDay(0.25);
      H.mark('audio: storm');
      D.storm(true);
      await H.sleep(7000);
      r = await D.audio(1500);
      out.storm = Object.assign(lv(r), { layers: Object.assign({}, r.ambience) });
      D.storm(false);
      /* the coast and the river */
      H.mark('audio: coast');
      D.teleport(P.beach.x, P.sea.z - 45);
      await H.sleep(4500);
      r = await D.audio(1500);
      out.coast = Object.assign(lv(r), { layers: Object.assign({}, r.ambience) });
      if (P.river) {
        D.teleport(P.river.x + P.river.w, P.river.z);
        await H.sleep(3500);
        r = await D.audio(1500);
        out.river = Object.assign(lv(r), { layers: Object.assign({}, r.ambience) });
      }
      D.teleport(-30, 40);
      await H.sleep(3500);
      /* one-shots, each on its own */
      out.oneShots = {};
      const fire = { punchWhoosh: () => api.foley.whoosh(1), swordWhoosh: () => api.foley.whoosh(1.5), impact: () => api.foley.impact(1, false), kill: () => api.foley.impact(1.3, true),
        hurt: () => api.foley.hurt(1), eat: () => api.foley.eat(), pickup: () => api.foley.pickup(), chest: () => api.foley.chest(), jump: () => api.foley.jump('grass'), land: () => api.foley.land('grass', 7),
        splash: () => api.foley.splash(1), swim: () => api.foley.swim(), heartbeat: () => api.foley.heartbeat(1), gun: () => api.foley.gun(1), bigGun: () => api.foley.gun(2), thunder: () => api.foley.thunder(1),
        horn: () => api.foley.horn(), ding: () => api.foley.ding(true), hoof: () => api.foley.hoof(1), skid: () => api.foley.skid(1), bump: () => api.foley.bump(1) };
      for (const k of Object.keys(fire)) {
        H.mark('audio: one-shot ' + k);
        fire[k]();
        r = await D.audio(k === 'thunder' ? 1800 : 650);
        out.oneShots[k] = [r.peak, r.rms];
        await H.sleep(k === 'thunder' ? 600 : 150);
      }
      /* the worst pile-up: everything loud at once, three times over */
      for (let i = 0; i < 3; i++) { api.foley.gun(2); api.foley.thunder(1); api.foley.bump(1.5); api.foley.hurt(2); api.foley.impact(2, true); api.foley.splash(2); api.foley.horn(); }
      r = await D.audio(900);
      out.pileUp = lv(r);
      H.mark('audio: mute');
      await H.sleep(2500);
      /* muted means silent */
      H.key('keydown', 'm'); H.key('keyup', 'm');
      H.mark('audio: mute pressed, state ' + JSON.stringify(D.state));
      await H.sleep(250);
      H.mark('audio: mute slept');
      api.foley.gun(2); api.foley.horn();
      H.key('keydown', 'w');
      H.mark('audio: mute probing');
      r = await D.audio(1200);
      H.mark('audio: mute probed');
      H.key('keyup', 'w');
      out.muted = { peak: r.peak, rms: r.rms, voices: r.voices, master: r.master, flag: r.muted };
      H.key('keydown', 'm'); H.key('keyup', 'm');
      await H.sleep(400);
      r = await D.audio(800);
      out.unmuted = { peak: r.peak, master: r.master, flag: r.muted };
      return out;
    });
    const a = report.audio;
    expect(a.context === 'running', 'audio context is running');
    expect(a.muted.peak === 0 && a.muted.voices === 0 && a.muted.master === 0, 'muted means silent');
    expect(a.unmuted.peak > 0 && Math.abs(a.unmuted.master - 0.6) < 1e-6, 'unmute restores the mix');
    expect(a.pileUp.peak < 0.99, 'the limiter keeps a pile-up from clipping');
    expect(a.dayMeadow.rms < 0.05, 'the ambient bed is quiet');
    expect(Object.values(a.steps).every((s) => s.peak > 0.004 && s.peak < 0.35), 'footsteps are audible but soft');
    expect(a.storm.layers.rain > 0.02 && a.storm.layers.wind > a.dayMeadow.layers.wind * 2, 'the storm brings rain and wind');
    expect(a.night.layers.crickets > 0 && a.dayMeadow.layers.crickets === 0, 'crickets only at night');
    expect(a.coast.layers.surf > 0.02 && a.dayMeadow.layers.surf < 0.005, 'surf only near the coast');
  }

  /* ----------------------------------------------------------- modes */
  if (only.includes('modes')) {
    await clearSky();
    await page.evaluate(() => window.__FEEL__.mark('modes'));
    report.modes = await page.evaluate(async () => {
      const H = window.__FEEL__, D = H.D, P = D.places;
      const out = {};
      const tap = (k) => { H.key('keydown', k); H.key('keyup', k); };
      const speeds = async (ms) => { const r = await H.record(ms, (c) => c.v); const late = r.slice(Math.floor(r.length / 2)); return { med: H.round(H.med(late), 2), max: H.round(Math.max(...late), 2) }; };
      /* swimming: slower, glides to a stop, the eye rides near the surface */
      D.teleport(P.sea.x, P.sea.z); D.look(Math.PI, -0.08);
      await H.sleep(1800);
      const wet = D.cam();
      H.key('keydown', 'Shift'); H.key('keydown', 'w');
      await H.sleep(500);
      out.swimSprint = await speeds(2000);
      H.key('keyup', 'Shift');
      await H.sleep(500);
      out.swim = await speeds(2000);
      H.key('keyup', 'w');
      const glide = await H.record(900, (c, f, dt, t) => [t, f.speed]);
      out.swimStop = H.round((glide.find((r) => r[1] < 0.05) || [null])[0]);
      out.swimEye = H.round(wet.y, 2);
      out.swimHop = 0;
      H.key('keydown', ' ');
      const hop = await H.record(500, (c) => c.jy);
      H.key('keyup', ' ');
      out.swimHop = H.round(Math.max(...hop), 2);
      /* riding */
      D.teleport(-30, 40); D.look(0, -0.25);
      await H.sleep(500);
      D.spawn('horse', 1);
      D.teleport(-30, 37); D.look(0, -0.25);
      tap('f');
      await H.frames(2);
      out.mounted = D.modes.ride;
      H.key('keydown', 'w');
      await H.sleep(300);
      out.ride = await speeds(1200);
      out.rideFov = H.round(D.cam().fov, 1);
      H.key('keyup', 'w');
      tap('f');
      await H.sleep(300);
      out.dismounted = D.modes.ride === null;
      H.key('keydown', 'w'); await H.sleep(300); out.walkAfterRide = await speeds(600); H.key('keyup', 'w');
      /* in and out of a car with the use key */
      const car = D.drive();
      await H.sleep(200);
      out.inCar = !!D.car;
      tap('f');
      await H.sleep(400);
      out.outOfCar = !D.car && !!car;
      out.fovAfterCar = H.round(D.cam().fov, 1);
      /* tower: up one floor, a jump under the ceiling, walls hold, down again */
      D.teleport(P.tower.x, P.tower.z); D.look(P.tower.yaw + Math.PI, -0.08);
      await H.sleep(500);
      tap('f');
      await H.frames(2);
      out.liftMoving = D.modes.lift;
      await H.sleep(2200);
      out.liftFloor = D.modes.floor; out.liftBaseY = H.round(D.modes.baseY, 2);
      H.key('keydown', ' ');
      const ind = await H.record(420, (c) => c.jy);
      H.key('keyup', ' ');
      out.indoorJump = H.round(Math.max(...ind), 3);
      await H.sleep(400);
      H.key('keydown', 'Shift'); H.key('keydown', 'w'); await H.sleep(2500); H.key('keyup', 'w'); H.key('keyup', 'Shift');
      const c = D.cam();
      out.fromPad = H.round(Math.hypot(c.px - P.tower.x, c.pz - P.tower.z), 1);
      out.stillUpstairs = D.modes.baseY > 0.2;
      out.speedAtWall = H.round(D.feel.speed, 2);
      D.stand(P.tower.x, P.tower.z);
      await H.sleep(200);
      tap('g');
      await H.sleep(2500);
      out.groundAgain = D.modes.baseY;
      /* admin flight */
      D.teleport(-30, 40); D.look(0, 0);
      D.fly(true);
      H.key('keydown', 'w'); await H.sleep(200); out.fly = await speeds(900);
      H.key('keydown', 'Shift'); out.flyFast = await speeds(900); H.key('keyup', 'Shift'); H.key('keyup', 'w');
      H.key('keydown', ' '); await H.sleep(700); H.key('keyup', ' ');
      out.flyHeight = H.round(D.cam().jy, 1);
      await H.sleep(300);
      out.flyHover = H.round(D.cam().jy, 1);
      D.fly(false);
      const fall = await H.record(2500, (q, f) => [q.jy, f.dip]);
      out.fellTo = fall[fall.length - 1][0];
      out.fallDip = H.round(Math.min(...fall.map((r) => r[1])), 3);
      H.release();
      return out;
    });
    const m = report.modes;
    expect(m.swim.max <= 5.8 * 0.55 + 0.05 && m.swim.med > 2.6, 'swimming at up to x0.55 walk');
    expect(m.swimSprint.max <= 9.5 * 0.55 + 0.05 && m.swimSprint.med > 4.3, 'fast swimming at up to x0.55 sprint');
    expect(m.mounted === 'horse' && Math.abs(m.ride.med - 11) < 0.1 && m.dismounted, 'ride a horse at 11 m/s and get off');
    expect(Math.abs(m.walkAfterRide.med - 5.8) < 0.05, 'walking works after a ride');
    expect(m.inCar && m.outOfCar && Math.abs(m.fovAfterCar - 70) < 1, 'in and out of a car');
    expect(m.liftMoving && m.liftFloor === 1 && m.liftBaseY > 1 && m.groundAgain === 0, 'the tower lift goes up and down');
    expect(m.indoorJump > 0.35 && m.indoorJump <= 1, 'indoor jumps stay under the ceiling');
    expect(m.stillUpstairs && m.speedAtWall < 0.1, 'upper floors hold the player in');
    expect(Math.abs(m.fly.med - 11) < 0.1 && Math.abs(m.flyFast.med - 20) < 0.2 && m.flyHeight > 5 && Math.abs(m.flyHover - m.flyHeight) < 0.6, 'admin flight speeds and hover');
    expect(m.fellTo === 0 && m.fallDip < -0.05, 'falling out of flight lands');
  }

  report.state = await page.evaluate(() => ({ render: window.__GH_DEBUG__.render, counts: window.__GH_DEBUG__.counts, checksum: window.__GH_WORLD__.checksum }));
  expect((opt.seed || '4242') !== '4242' || report.state.checksum === '307e0b94', 'world checksum unchanged');
  clearInterval(live);
  await page.close();

  const watch = (p, who) => {
    p.on('pageerror', (e) => errors.push(who + ' pageerror: ' + e.message));
    p.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('Failed to load resource')) errors.push(who + ' console: ' + m.text()); });
  };

  /* ----------------------------------------------------------- touch */
  if (only.includes('touch')) {
    const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
    const tp = await ctx.newPage();
    watch(tp, 'touch');
    await tp.goto(url, { waitUntil: 'domcontentloaded' });
    await tp.waitForSelector('#menu:not([hidden])', { timeout: 120000 });
    await tp.tap('#play');
    await tp.waitForFunction(() => window.__GH_NET__?.state === 'play', null, { timeout: 30000 });
    await tp.evaluate(() => { const D = window.__GH_DEBUG__; D.god(true); D.storm(true); D.storm(false); D.setDay(0.25); D.teleport(-30, 40); D.look(0, -0.08); });
    await tp.evaluate(installHelpers);
    await tp.waitForTimeout(800);
    /* Chrome 159 headless delivers DevTools touches with clientX/Y = 0, so the
       fingers are PointerEvents sent to the element under the point: the game's
       own handlers run, the browser's touch pipeline does not */
    const finger = (type, id, x, y, sel) => tp.evaluate((q) => {
      const el = q.sel ? document.querySelector(q.sel) : document.elementFromPoint(q.x, q.y);
      el.dispatchEvent(new PointerEvent(q.type, { pointerId: q.id, pointerType: 'touch', isPrimary: q.id === 11, clientX: q.x, clientY: q.y, bubbles: true, cancelable: true }));
    }, { type, id, x, y, sel });
    const mid = async (sel) => { const b = await tp.locator(sel).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
    const speed = (ms) => tp.evaluate(async (t) => { const H = window.__FEEL__; const r = await H.record(t, (c) => c.v); return H.round(H.med(r.slice(Math.floor(r.length / 2))), 2); }, ms);
    const st = await mid('#stick');
    const out = (report.touch = {});
    await finger('pointerdown', 11, st.x, st.y);
    await finger('pointermove', 11, st.x, st.y - 50, '#stick');
    await tp.waitForTimeout(400);
    out.stickFull = await speed(700);
    await finger('pointermove', 11, st.x, st.y - 25, '#stick');
    await tp.waitForTimeout(400);
    out.stickHalf = await speed(700);
    /* look with a second finger while the stick is held */
    const before = await tp.evaluate(() => window.__GH_DEBUG__.cam().yaw);
    await finger('pointerdown', 12, 420, 150);
    await finger('pointermove', 12, 480, 150);
    const look = await tp.evaluate(async () => { const H = window.__FEEL__, D = H.D; await H.frames(1); const a = D.cam().yaw, want = D.state.yaw; await H.frames(20); return { a, want, later: D.cam().yaw }; });
    out.lookTurned = +(look.a - before).toFixed(3);
    out.lookErrorNextFrame = +Math.abs(look.a - look.want).toFixed(4);
    out.lookDriftAfter = +Math.abs(look.later - look.a).toFixed(5);
    out.speedWhileLooking = await speed(300);
    await finger('pointerup', 12, 480, 150);
    await finger('pointerup', 11, st.x, st.y - 25, '#stick');
    await tp.waitForTimeout(400);
    out.stopped = await speed(300);
    const jb = await mid('#btnJump');
    await finger('pointerdown', 13, jb.x, jb.y);
    out.jumpApex = await tp.evaluate(async () => { const H = window.__FEEL__; const r = await H.record(480, (c) => c.jy); return H.round(Math.max(...r)); });
    await finger('pointerup', 13, jb.x, jb.y);
    await tp.waitForTimeout(700);
    await tp.evaluate(() => { const D = window.__GH_DEBUG__; D.gear('none'); D.teleport(-30, 40); D.look(0, -0.25); D.spawn('cow', 1); D.teleport(-30, 36.6); });
    const pb = await mid('#btnPunch');
    await finger('pointerdown', 14, pb.x, pb.y);
    out.punchMarker = await tp.evaluate(async () => { const H = window.__FEEL__; const m = document.getElementById('hitmark'); const r = await H.record(200, () => +m.style.opacity); return Math.max(...r); });
    await finger('pointerup', 14, pb.x, pb.y);
    out.shot = shotPath('touch');
    if (out.shot) await tp.screenshot({ path: out.shot });
    expect(Math.abs(out.stickFull - 5.8) < 0.05 && Math.abs(out.stickHalf - 2.9) < 0.1 && out.stopped < 0.05, 'the touch stick is analogue and stops');
    expect(Math.abs(out.lookTurned) > 0.05 && out.lookErrorNextFrame < 0.001 && out.lookDriftAfter < 1e-4, 'touch look is 1:1 and immediate');
    expect(out.jumpApex > 1.1 && out.jumpApex < 1.24, 'the jump button jumps full height');
    expect(out.punchMarker > 0.5, 'the punch button lands a hit');
    await ctx.close();
  }

  /* ----------------------------------------------------------- guest */
  if (only.includes('guest')) {
    const hc = await browser.newContext({ viewport: { width: 800, height: 500 } });
    const gc = await browser.newContext({ viewport: { width: 800, height: 500 } });
    const host = await hc.newPage();
    const guest = await gc.newPage();
    watch(host, 'host');
    watch(guest, 'guest');
    await host.goto(base, { waitUntil: 'domcontentloaded' });
    await host.waitForSelector('#menu:not([hidden])', { timeout: 120000 });
    await host.fill('#mpName', 'FeelHost');
    await Promise.all([host.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 60000 }), host.click('#mpHost')]);
    await host.waitForSelector('#hud:not([hidden])', { timeout: 120000 });
    await host.waitForFunction(() => window.__GH_NET__?.role === 'host' && !!window.__GH_NET__.room, null, { timeout: 30000 });
    const room = await host.evaluate(() => window.__GH_NET__.room);
    await guest.goto(base + (base.includes('?') ? '&' : '?') + 'join=' + room, { waitUntil: 'domcontentloaded' });
    await guest.waitForSelector('#menu:not([hidden])', { timeout: 120000 });
    await guest.waitForFunction((c) => document.getElementById('mpCode')?.value === c, room, { timeout: 10000 });
    await guest.fill('#mpName', 'FeelGuest');
    await guest.click('#mpJoin');
    await guest.waitForFunction(() => { const h = document.getElementById('hud'); return location.search.includes('mp=1') && h && !h.hidden && window.__GH_NET__?.role === 'client' && window.__GH_NET__.connected; }, null, { timeout: 120000 });
    await guest.evaluate(installHelpers);
    await host.evaluate(() => { const D = window.__GH_DEBUG__; D.god(true); D.storm(true); D.storm(false); D.setDay(0.25); D.teleport(0, 6); D.look(0, -0.2); D.spawn('cow', 1); });
    await guest.waitForTimeout(1500);
    report.guest = await guest.evaluate(async () => {
      const H = window.__FEEL__, D = H.D, N = window.__GH_NET__;
      const out = { role: N.role, connected: N.connected };
      D.fx.clear();
      D.fx.burst(D.state.x, 1.4, D.state.z - 4, 0xffd76a, 20);
      await H.frames(2);
      const mesh = D.fx.meshes[0], arr = mesh.instanceMatrix.array;
      const y0 = arr[13];
      out.burst = D.feel.particles.chips;
      await H.sleep(150);
      out.speckMoved = H.round(Math.abs(arr[13] - y0), 3);
      await H.sleep(1500);
      out.afterFade = D.feel.particles.chips;
      H.key('keydown', 'w');
      const r = await H.record(900, (c, f) => [c.v, f.particles.chips + f.particles.soft]);
      H.key('keyup', 'w');
      out.walk = H.round(H.med(r.slice(Math.floor(r.length / 2)).map((q) => q[0])), 2);
      out.walkDust = Math.max(...r.map((q) => q[1]));
      /* a swing at the air: the fist and the camera answer at once */
      D.gear('none');
      H.key('keydown', 'e'); H.key('keyup', 'e');
      out.punchT = D.modes.punchT;
      await H.sleep(500);
      /* the same punch at the cow the host spawned near the start */
      const cow = D.nearest('cow');
      out.cow = !!cow;
      if (cow) {
        D.teleport(cow.x, cow.z + 2.2); D.look(0, -0.3);
        await H.frames(2);
        H.key('keydown', 'e'); H.key('keyup', 'e');
        const m = document.getElementById('hitmark');
        const q = await H.record(400, (c, f) => [+m.style.opacity, f.popY, f.trauma]);
        out.marker = Math.max(...q.map((x) => x[0]));
        out.squash = H.round(Math.min(...q.map((x) => x[1])), 3);
      }
      D.gear('gun');
      await H.sleep(400);
      H.key('keydown', 'e'); H.key('keyup', 'e');
      const g = await H.record(400, (c, f) => f.gunKick);
      out.recoil = H.round(Math.max(...g));
      return out;
    });
    const g = report.guest;
    /* the host sees the guest walk with real keys, and its avatar moves its legs;
       the dev relay can lag seconds behind on a busy machine, so watch for a while */
    const eye = host.evaluate(async () => {
      const N = window.__GH_NET__, r = { speed: 0, leg: 0 };
      const a = N.remotes[0], x0 = a.x, z0 = a.z;
      const end = performance.now() + 7000;
      while (performance.now() < end) { await new Promise((q) => setTimeout(q, 40)); const b = N.remotes[0]; r.speed = Math.max(r.speed, b.netSpeed || 0); r.leg = Math.max(r.leg, Math.abs(b.legX || 0)); r.moved = Math.hypot(b.x - x0, b.z - z0); }
      return r;
    });
    await guest.evaluate(async () => { const H = window.__FEEL__; const p = H.D.cam(); H.D.look(p.yaw + Math.PI, -0.1); await H.sleep(300); H.key('keydown', 'w'); await H.sleep(1500); H.key('keyup', 'w'); });
    g.hostSees = await eye;
    expect(g.hostSees.moved > 2 && g.hostSees.leg > 0.05, 'the host sees the guest walk');
    expect(g.role === 'client' && g.burst >= 18 && g.speckMoved > 0.05 && g.afterFade === 0, 'particles fly and die on a guest');
    expect(Math.abs(g.walk - 5.8) < 0.1 && g.walkDust > 0, 'a guest walks at full speed and kicks up dust');
    expect(g.punchT > 0.2, 'a guest sees its own fist swing');
    expect(g.cow && g.marker > 0.5 && g.squash < 0.95, 'a guest gets hit feedback');
    expect(g.recoil > 0.5, 'a guest feels the recoil');
    await hc.close();
    await gc.close();
  }
} catch (e) {
  errors.push('fatal: ' + e.message);
} finally {
  /* closing Chrome sometimes never resolves on macOS: do not wait for it forever */
  await Promise.race([browser.close().catch(() => {}), new Promise((r) => setTimeout(r, 8000))]);
}
clearTimeout(watchdog);
report.failed = failed;
report.errors = errors;
console.log(JSON.stringify(report, null, 1));
if (errors.length || failed.length) exitCode = 1;
process.exit(exitCode);
