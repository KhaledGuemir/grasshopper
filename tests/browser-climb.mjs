/* Two players on the mountains and in a cave, over real WebRTC.
 *
 *   npx next dev -p 3115 &   GAME_URL=http://localhost:3115/ node tests/browser-climb.mjs
 *
 * The guest climbs a trail, jumps off, walks through a cave; the host climbs
 * while the guest watches. Each side must draw the other on the ground, the
 * host must not correct honest falls and slides, and must still catch a
 * teleport. Needs a GPU: both tabs have to run at a real frame rate.
 */
import { chromium } from 'playwright-core';

const CHROME = process.env.CHROME_PATH || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome');
const URL = process.env.GAME_URL || 'http://localhost:3000/', OUT = process.env.SHOT_DIR || '';
const log = (...a) => console.log('[climb]', ...a), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, what) => { if (!ok) throw new Error(what); log('ok:', what); };

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--headless=new', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=' + (process.platform === 'darwin' ? 'metal' : 'default')] });
let code = 0;
try {
  const context = await browser.newContext({ viewport: { width: 1000, height: 640 } });
  await context.addInitScript(() => {
    /* both tabs meet on loopback, see tests/browser.mjs */
    const set = RTCPeerConnection.prototype.setRemoteDescription;
    RTCPeerConnection.prototype.setRemoteDescription = function (d) {
      if (!d || !d.sdp) return set.call(this, d);
      return set.call(this, { type: d.type, sdp: d.sdp.replace(/(a=candidate:\S+ \d+ udp \d+ )\S+( \d+ typ host)/gi, '$1127.0.0.1$2') });
    };
    const key = (k, on) => window.dispatchEvent(new KeyboardEvent(on ? 'keydown' : 'keyup', { key: k, bubbles: true }));
    window.key = key;
    window.land = () => window.__GH_DEBUG__.mountains.land;
    window.mouth = (c, q, a) => { const m = window.land().caves[c].mouths[q]; return [m.x + m.ux * a, m.z + m.uz * a]; };
    window.follow = (pts, ms, o = {}) => new Promise((res) => {
      const N = window.__GH_NET__, D = window.__GH_DEBUG__, t0 = performance.now(); let i = 0; key('w', true); if (o.sprint) key('Shift', true);
      const f = () => {
        const p = N.player; if (Math.hypot(pts[i][0] - p.x, pts[i][1] - p.z) < (o.near || 1.1)) i++;
        if (i >= pts.length || performance.now() - t0 > ms) { key('w', false); key('Shift', false); res({ i, of: pts.length, p: N.player }); return; }
        D.look(Math.atan2(-(pts[i][0] - p.x), -(pts[i][1] - p.z)), -0.1); requestAnimationFrame(f);
      };
      f();
    });
    /* how the other player is drawn here, frame by frame, against the ground here */
    window.watch = (ms) => new Promise((res) => {
      const N = window.__GH_NET__, L = window.land(), t0 = performance.now(), o = { n: 0, off: 0, worst: 0, jump: 0, top: -9, low: 99, cave: 0, moved: 0 }; let l = null;
      const f = () => {
        const r = N.remotes[0];
        if (r) {
          const h = L.heightAt(r.rx, r.rz), inside = L.caveDepth(r.rx, r.rz) > 0 && r.ry < 4, g = inside ? 0.05 : h, e = r.ry - g; o.n++;
          if (inside) o.cave++; if (e < -0.6) o.off++; o.worst = Math.min(o.worst, e); o.top = Math.max(o.top, r.ry); o.low = Math.min(o.low, r.ry);
          if (l) { o.jump = Math.max(o.jump, Math.abs(r.ry - l[1])); o.moved += Math.hypot(r.rx - l[0], r.rz - l[2]); } l = [r.rx, r.ry, r.rz];
        }
        if (performance.now() - t0 < ms) requestAnimationFrame(f); else res(o);
      };
      f();
    });
  });
  const errors = [], host = await context.newPage(), guest = await context.newPage();
  for (const [n, p] of [['host', host], ['guest', guest]]) { p.on('pageerror', (e) => errors.push(n + ': ' + e.message)); p.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('Failed to load resource')) errors.push(n + ': ' + m.text()); }); }

  await host.goto(URL, { waitUntil: 'domcontentloaded' }); await host.waitForSelector('#menu:not([hidden])', { timeout: 60000 });
  await host.fill('#mpName', 'Host');
  await Promise.all([host.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 60000 }), host.click('#mpHost')]);
  await host.waitForSelector('#hud:not([hidden])', { timeout: 120000 });
  await host.waitForFunction(() => window.__GH_NET__?.role === 'host' && !!window.__GH_NET__.room);
  const room = await host.evaluate(() => window.__GH_NET__.room);
  await guest.bringToFront(); await guest.goto(URL, { waitUntil: 'domcontentloaded' }); await guest.waitForSelector('#menu:not([hidden])', { timeout: 60000 });
  await guest.evaluate((code) => { const v = (id, x) => { const el = document.getElementById(id); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, x); el.dispatchEvent(new Event('input', { bubbles: true })); }; v('mpName', 'Guest'); v('mpCode', code); }, room);
  await sleep(200); await guest.evaluate(() => document.getElementById('mpJoin').click());
  await guest.waitForURL(/\?mp=1/, { timeout: 120000, waitUntil: 'domcontentloaded' }); await host.bringToFront();
  for (const p of [host, guest]) await p.waitForFunction(() => window.__GH_NET__?.connected && window.__GH_NET__.remoteCount >= 1 && window.__GH_NET__.state === 'play', null, { timeout: 120000 });
  const peer = () => host.evaluate(() => window.__GH_NET__.debug.peers[0]);
  check(!(await peer()).relay, 'connected over WebRTC');
  const sum = (p) => p.evaluate(() => window.__GH_DEBUG__.mountains.land.stats.hash + window.__GH_DEBUG__.mountains.land.stats.caveHash);
  check((await sum(host)) === (await sum(guest)), 'both built the same mountains and caves');
  for (const p of [host, guest]) await p.evaluate(() => { window.__GH_DEBUG__.god(true); window.__GH_DEBUG__.setDay(0.2); });
  const self = await guest.evaluate(() => window.__GH_NET__.self);
  const send = async (page, xz) => {
    await page.evaluate((q) => window.__GH_DEBUG__.teleport(q[0], q[1]), xz);
    /* a permitted jump covers one position report: grant it after the move, or an
       ordinary report on its way uses it up and the host walks the guest there */
    if (page === guest) for (let i = 0; i < 20; i++) {
      await host.evaluate((id) => window.__GH_NET__.allowJump(id, 3000), self); await sleep(200);
      const at = await host.evaluate(() => window.__GH_NET__.remotes[0]); if (Math.hypot(at.x - xz[0], at.z - xz[1]) < 12) break;
    }
    await sleep(1200);
  };
  const same = async (what) => {
    /* wait until the guest has come to rest: somebody still sliding is two places in two tabs */
    await guest.evaluate(() => new Promise((res) => { const N = window.__GH_NET__, t0 = performance.now(); let l = N.player, still = 0; const f = () => { const p = N.player; still = Math.abs(p.x - l.x) + Math.abs(p.y - l.y) + Math.abs(p.z - l.z) < 0.002 ? still + 1 : 0; l = p; if (still > 20 || performance.now() - t0 > 20000) res(); else requestAnimationFrame(f); }; f(); }));
    await sleep(700); const g = await guest.evaluate(() => window.__GH_NET__.player), h = await host.evaluate(() => window.__GH_NET__.remotes[0]);
    const e = Math.hypot(g.x - h.x, g.z - h.z), y = Math.abs(g.y - h.y); check(e < 0.3 && y < 0.3, `${what}: host has the guest within ${e.toFixed(2)} m, height within ${y.toFixed(2)} m (y ${g.y.toFixed(1)})`); return { g, h };
  };
  const trail = (n) => guest.evaluate((n) => { const r = window.land().massifs[0].routes[0].slice().reverse(), dx = r[0][0] - r[4][0], dz = r[0][1] - r[4][1], l = Math.hypot(dx, dz); return [[r[0][0] + dx / l * 8, r[0][1] + dz / l * 8], ...r.slice(0, n)].map((p) => [p[0], p[1]]); }, n);

  /* ---- the guest climbs ---- */
  const up = await trail(75); await send(guest, up[0]); let fix = (await peer()).corrections;
  let [walk, seen] = await Promise.all([guest.evaluate((q) => window.follow(q, 40000, { sprint: true }), up), host.evaluate(() => window.watch(24000))]);
  log('climb', JSON.stringify(walk), JSON.stringify(seen)); check(walk.i === walk.of && walk.p.y > 50, 'the guest climbed to ' + walk.p.y.toFixed(1) + ' m');
  check(seen.top > 45 && seen.off === 0 && seen.jump < 1.2, 'the host draws the climber on the slope, without jumps');
  await same('on the trail'); check((await peer()).corrections === fix, 'no corrections while climbing');
  if (OUT) { await host.evaluate(() => { const r = window.__GH_NET__.remotes[0], L = window.land(), rt = L.massifs[0].routes[0], q = rt.reduce((a, b) => (Math.abs(Math.hypot(b[0] - r.x, b[1] - r.z) - 9) < Math.abs(Math.hypot(a[0] - r.x, a[1] - r.z) - 9) ? b : a)); window.__GH_DEBUG__.teleport(q[0], q[1]); window.__GH_DEBUG__.look(Math.atan2(-(r.x - q[0]), -(r.z - q[1])), Math.atan2(r.y - q[2], 9) - 0.1); }); await sleep(2500); await host.screenshot({ path: OUT + 'climb-net-host-sees-climber.png' }); }

  /* ---- and leaves the mountain by the short way ---- */

  fix = (await peer()).corrections; await guest.evaluate(() => window.__GH_DEBUG__.look(Math.atan2(-(window.__GH_NET__.player.x - window.land().massifs[0].x), -(window.__GH_NET__.player.z - window.land().massifs[0].z)), -0.2));
  [, seen] = await Promise.all([guest.evaluate(async () => { window.key('w', true); await new Promise((r) => setTimeout(r, 11000)); window.key('w', false); }), host.evaluate(() => window.watch(12000))]);
  log('fall', JSON.stringify(seen)); check(seen.top - seen.low > 20, 'the guest came down ' + (seen.top - seen.low).toFixed(0) + ' m');
  /* now off a real cliff: the highest edge there is within a few metres of a trail */
  const edge = await guest.evaluate(() => {
    const L = window.land(); let best = null;
    for (const m of L.massifs) for (const r of m.routes) for (const q of r) for (let k = 0; k < 16; k++) {
      const u = Math.cos(k / 16 * 6.283), v = Math.sin(k / 16 * 6.283); let low = 1e9, run = 0;
      for (let s = 0.5; s < 5.5; s += 0.25) { const h = L.heightAt(q[0] + u * s, q[1] + v * s); if (s < 2 && (h > q[2] + 0.6 || h < q[2] - 1.2)) { run = -99; } low = Math.min(low, h); }
      const d = q[2] - low; if (run === 0 && (!best || d > best.d)) best = { d, x: q[0], z: q[1], yaw: Math.atan2(-u, -v) };
    }
    return best;
  });
  await same('after running down'); check((await peer()).corrections === fix, 'running, sliding and falling down caused no corrections');
  await send(guest, [edge.x, edge.z]); const f0 = await peer();
  const [drop, view] = await Promise.all([guest.evaluate((e) => new Promise((res) => {
    window.__GH_DEBUG__.look(e.yaw, -0.2); window.key('w', true); window.key('Shift', true); const N = window.__GH_NET__, t0 = performance.now(), o = { air: 0, y0: N.player.y };
    const f = () => { o.air = Math.max(o.air, N.player.jy); if (performance.now() - t0 < 6000) requestAnimationFrame(f); else { window.key('w', false); window.key('Shift', false); o.y1 = N.player.y; res(o); } }; f();
  }), edge), host.evaluate(() => window.watch(6500))]);
  log('cliff', JSON.stringify({ edge, drop, view })); check(drop.air > 3, 'the guest was ' + drop.air.toFixed(1) + ' m off the ground'); check(view.jump < 2.5, 'and was drawn falling, ' + view.jump.toFixed(2) + ' m at most in a frame');
  await same('after the fall'); const f1 = await peer(); log('host', JSON.stringify([f0.corrections, f0.clamps, f1.corrections, f1.clamps, f1.worst])); check(f1.corrections === f0.corrections && f1.clamps === f0.clamps, 'the cliff caused no corrections'); check(seen.jump < 2.5, 'the fall is drawn smoothly: ' + seen.jump.toFixed(2) + ' m in a frame');

  /* ---- the guest walks a cave from mouth to mouth ---- */
  const c = await guest.evaluate(() => { const C = window.land().caves[0]; return { start: window.mouth(0, 0, -9), pts: [window.mouth(0, 0, 6), ...C.pieces.slice(2).map((P) => [P[4], P[5]]), window.mouth(0, C.mouths.length - 1, -9)] }; });
  await send(guest, c.start); fix = (await peer()).corrections;
  let stop; [walk, seen] = await Promise.all([guest.evaluate((q) => window.follow(q, 9000, { near: 2.7 }), c.pts), host.evaluate(() => window.watch(9500))]);
  stop = await same('in the cave'); check(stop.g.cave && stop.h.cave && stop.h.y < 0.4, 'the host knows the guest is in the cave, not on the slope above'); check(seen.cave > 100 && seen.top < 1.5, 'and draws it on the cave floor');
  if (OUT) { await host.evaluate(() => window.__GH_DEBUG__.teleport(...window.mouth(0, 0, -7))); await host.evaluate((q) => window.follow(q, 8000, { near: 2.7 }), c.pts.slice(0, 2)); await host.evaluate(() => { const r = window.__GH_NET__.remotes[0], p = window.__GH_NET__.player; window.__GH_DEBUG__.look(Math.atan2(-(r.x - p.x), -(r.z - p.z)), 0); }); await sleep(600); await host.screenshot({ path: OUT + 'climb-net-host-sees-cave-guest.png' }); await host.evaluate(() => window.__GH_DEBUG__.teleport(0, 6)); }
  /* the host comes in, picks the guest up and puts it down against the walls: it stays in the cave */
  await host.evaluate(() => window.__GH_DEBUG__.teleport(...window.mouth(0, 0, -7)));
  await host.evaluate((q) => window.follow(q, 9000, { near: 1.6 }), [...c.pts.slice(0, walk.i), [stop.g.x, stop.g.z]]);
  const gid = await host.evaluate(() => window.__GH_NET__.actors[0].id);
  for (const turn of [0, 1, 2, 3]) {
    await host.evaluate((i) => window.__GH_NET__.act('lift', 'player:' + i), gid); await sleep(500);
    check(await guest.evaluate(() => !!window.__GH_NET__.me.heldBy), 'the host lifts the guest in the cave');
    await host.evaluate((k) => { window.__GH_DEBUG__.look(k * Math.PI / 2, 0); }, turn); await sleep(150);
    await host.evaluate(() => window.__GH_NET__.press('release')); await sleep(900);
    const q = await guest.evaluate(() => { const r = window.__GH_NET__.player; return { x: r.x, y: r.y, z: r.z, depth: window.land().caveDepth(r.x, r.z) }; });
    check(q.y < 0.5 && q.depth > 0, 'and puts it down on the cave floor', q);
  }
  await host.evaluate(() => window.__GH_DEBUG__.teleport(0, 6));
  const left = c.pts.slice(walk.i); walk = await guest.evaluate((q) => window.follow(q, 26000, { near: 2.7 }), left); stop = await same('out of the cave'); check(walk.i === walk.of && !stop.h.cave, 'the guest came out of the other mouth'); check((await peer()).corrections === fix, 'no corrections for the cave');

  /* ---- the host climbs, the guest watches ---- */
  await send(host, up[0]); [walk, seen] = await Promise.all([host.evaluate((q) => window.follow(q, 13000, { sprint: true }), up), guest.evaluate(() => window.watch(13500))]);
  log('host climb', JSON.stringify(walk), JSON.stringify(seen)); check(seen.top > 25 && seen.off === 0 && seen.jump < 1.2, 'the guest draws the host on the slope');

  /* ---- a cheat is still a cheat ---- */
  const b = await peer(), at = await host.evaluate(() => window.__GH_NET__.remotes[0]); await guest.evaluate(() => { const t = window.land().massifs[1].tops[0]; window.__GH_DEBUG__.teleport(t.x, t.z); }); await sleep(700);
  const a = await peer(), now = await host.evaluate(() => window.__GH_NET__.remotes[0]); check(a.clamps > b.clamps && Math.hypot(now.x - at.x, now.z - at.z) < 40, `a teleport is refused (${a.clamps - b.clamps} clamps, moved ${Math.hypot(now.x - at.x, now.z - at.z).toFixed(0)} m)`);
  check(errors.length === 0, 'no page errors ' + errors.join(' | '));
  log('PASS');
} catch (e) { code = 1; console.error('[climb] FAIL', e.message); }
finally { await Promise.race([browser.close(), sleep(4000)]); }
process.exit(code);
