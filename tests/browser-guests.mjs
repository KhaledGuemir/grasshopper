/* Browser test: a guest is a full player. Two real tabs, one WebRTC link.
 *
 *   GAME_URL=http://localhost:3114/ node tests/browser-guests.mjs            all scenarios
 *   GAME_URL=http://localhost:3114/ node tests/browser-guests.mjs ride leave   only these
 *
 * Scenarios: chest eat carry friends ride attack tornado weapon cheat car stall slope leave
 * Each takes well under a minute after the set-up (about 20 s on a GPU).
 *
 *   GAME_GPU=1 / 0       real GPU / SwiftShader (default: GPU on macOS). The
 *                        scenarios follow live physics: use a GPU.
 *   GAME_ALLOW_RELAY=1   accept the HTTP relay instead of failing without WebRTC
 *   GAME_LAG=150         delay every packet by that many ms each way; the state
 *                        channel also gets +/- 40 % jitter, so packets overtake
 *   GAME_SHOTS=<dir>     write guests-*.png of what the other player sees
 */
import { chromium } from 'playwright-core';

const CHROME =
  process.env.CHROME_PATH ||
  (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : process.platform === 'win32'
      ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
      : '/usr/bin/google-chrome');
const URL = process.env.GAME_URL || 'http://localhost:3000/';
const GPU = process.env.GAME_GPU ? process.env.GAME_GPU === '1' : process.platform === 'darwin';
const SHOTS = process.env.GAME_SHOTS || '';
const LAG = Number(process.env.GAME_LAG) || 0;
const T0 = Date.now();
const log = (...a) => console.log(`[guests ${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
let host;
let guest;
let guestId;
const errors = [];

function check(ok, what, detail) {
  if (!ok) throw new Error(what + (detail === undefined ? '' : ': ' + JSON.stringify(detail)));
  log('  ok', what);
}
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

/* wait until fn(arg) is truthy in the page and return its value */
async function until(page, fn, arg, what, timeout = 10000) {
  const end = Date.now() + timeout;
  let v;
  for (;;) {
    v = await page.evaluate(fn, arg);
    if (v) return v;
    if (Date.now() > end) {
      const [g, h] = await Promise.all([
        guest.evaluate(() => ({ snap: window.__GH_NET__.debug.snap, me: window.__GH_NET__.me, actors: window.__GH_NET__.actors })),
        host.evaluate(() => ({ me: window.__GH_NET__.me, actors: window.__GH_NET__.actors, peer: window.__GH_NET__.debug.peers[0] })),
      ]).catch(() => []);
      throw new Error(`timed out waiting for: ${what}\n  guest ${JSON.stringify(g)}\n  host ${JSON.stringify(h)}`);
    }
    await sleep(60);
  }
}
const me = (page) => page.evaluate(() => window.__GH_NET__.me);
const actor = () => host.evaluate(() => window.__GH_NET__.actors[0]);
const act = (page, what, id) => page.evaluate(([w, i]) => window.__GH_NET__.act(w, i), [what, id]);
const cmd = (type, extra) => guest.evaluate(([t, x]) => window.__GH_NET__.cmd(t, x), [type, extra]);
const press = (page, what) => page.evaluate((w) => window.__GH_NET__.press(w), what);
const has = (page, id) => page.evaluate((i) => window.__GH_NET__.has(i), id);
const info = (page, k, id) => page.evaluate(([kind, i]) => window.__GH_NET__.find(kind).find((e) => e.id === i) || null, [k, id]);

async function shot(page, name) {
  if (!SHOTS) return;
  await page.bringToFront();
  await page.screenshot({ path: `${SHOTS}/guests-${name}.png` });
  log('  screenshot', `${SHOTS}/guests-${name}.png`);
}

/* the host clears the stage and both players stand on it, 6 m apart */
const STAGE = { x: 0, z: 14 };
async function stage(opts = {}) {
  for (const p of [guest, host]) {
    await p.evaluate(() => {
      const N = window.__GH_NET__;
      if (N.state === 'dead') N.press('respawn');
      if (N.me.holding) N.press('release');
      if (N.me.ride) N.press('dismount');
    });
  }
  await host.evaluate((o) => {
    const D = window.__GH_DEBUG__;
    D.remove('*');
    const N = window.__GH_NET__;
    for (const c of N.find('chest', 80)) N.put(c.id, 300, c.z);
    for (const m of N.find('meat', 80)) N.put(m.id, 300, m.z);
    for (const h of N.find('hopper')) N.put(h.id, 2000, 2000);
    D.god(o.god !== false);
    D.freezeAI(!!o.frozen);
    D.setDay(o.day == null ? 0.25 : o.day);
  }, opts);
  /* removals must reach the guest first, or it is pushed off its mark by a ghost;
   * and no butterfly may sit under the crosshair instead of the sheep */
  await sleep(100 + LAG * 2);
  await guest.evaluate(() => {
    const N = window.__GH_NET__;
    window.__GH_DEBUG__.insects.clear();
    for (const b of N.find('bird')) N.put(b.id, 2000, 2000);
  });
  await move(host, STAGE.x + (opts.hostX == null ? 6 : opts.hostX), STAGE.z);
  await move(guest, STAGE.x, STAGE.z);
  await until(host, (s) => {
    const a = window.__GH_NET__.actors[0];
    return a && !a.dead && !a.mount && !a.holding && Math.hypot(a.x - s.x, a.z - s.z) < 0.6;
  }, STAGE, 'the host has the guest on the stage', 25000);
}
async function move(page, x, z) {
  await page.evaluate(([a, b]) => window.__GH_DEBUG__.teleport(a, b), [x, z]);
  if (page !== guest) return;
  /* a scripted teleport is no player's move: have the host allow it. The grant
   * is for one report, and with latency older ones are still under way. */
  await until(host, ([a, b]) => {
    const N = window.__GH_NET__, q = N.actors[0];
    if (Math.hypot(q.x - a, q.z - b) < 0.8 || q.tornado) return true;
    N.allowJump(q.id, 5000);
    return false;
  }, [x, z], 'the host lets the test teleport the guest');
}
const lookAt = (page, x, z, pitch = -0.35) => page.evaluate(([a, b, p]) => {
  const q = window.__GH_NET__.me;
  window.__GH_DEBUG__.look(Math.atan2(-(a - q.x), -(b - q.z)), p);
}, [x, z, pitch]);

/* the host spawns one `kind` at (x, z); resolves when the guest sees it there */
async function spawn(kind, x, z, find = kind) {
  const id = await host.evaluate(([k, f, a, b]) => {
    const N = window.__GH_NET__;
    const before = new Set(N.entityIds);
    window.__GH_DEBUG__.spawn(k, 1);
    const e = N.find(f).find((o) => !before.has(o.id));
    if (!e) return null;
    N.put(e.id, a, b);
    return e.id;
  }, [kind, find, x, z]);
  if (!id) throw new Error('could not spawn ' + kind);
  await until(guest, ([i, f, a, b]) => {
    const e = window.__GH_NET__.find(f).find((o) => o.id === i);
    return e && Math.hypot(e.x - a, e.z - b) < 1.5;
  }, [id, find, x, z], `the guest sees the ${kind}`);
  return id;
}

/* ------------------------------------------------------------------ */
async function setup() {
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required',
      ...(GPU
        ? ['--headless=new', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=' + (process.platform === 'darwin' ? 'metal' : 'default')]
        : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'])],
  });
  const context = await browser.newContext({ viewport: { width: 1100, height: 700 } });
  /* both tabs meet on loopback: see tests/browser.mjs */
  await context.addInitScript((lag) => {
    /* window.__HIDDEN__ = true: no animation frames, as in a tab in the background */
    const raf = window.requestAnimationFrame.bind(window);
    const wait = [];
    window.requestAnimationFrame = (f) => raf(function run(t) { if (window.__HIDDEN__) wait.push(f); else f(t); });
    window.__show = () => { window.__HIDDEN__ = false; for (const f of wait.splice(0)) raf(f); };
    if (typeof RTCDataChannel === 'undefined') return;
    if (lag) {
      const send = RTCDataChannel.prototype.send;
      RTCDataChannel.prototype.send = function (data) {
        const ms = this.label === 'state' ? lag * (0.6 + 0.8 * Math.random()) : lag;
        setTimeout(() => { if (this.readyState === 'open') send.call(this, data); }, ms);
      };
    }
    const setRemote = RTCPeerConnection.prototype.setRemoteDescription;
    RTCPeerConnection.prototype.setRemoteDescription = function (d) {
      if (!d || !d.sdp) return setRemote.call(this, d);
      const sdp = d.sdp.replace(/(a=candidate:\S+ \d+ udp \d+ )\S+( \d+ typ host)/gi, '$1127.0.0.1$2');
      return setRemote.call(this, { type: d.type, sdp });
    };
  }, LAG);
  const open = async (name) => {
    const page = await context.newPage();
    page.on('pageerror', (e) => { errors.push(`${name}: ${e.message}`); log(name, 'pageerror', e.message); });
    page.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('Failed to load resource')) {
        errors.push(`${name}: ${m.text()}`);
        log(name, 'console error', m.text());
      }
    });
    await page.goto(URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#menu:not([hidden])', { timeout: 120000 });
    return page;
  };
  host = await open('host');
  await host.fill('#mpName', 'Hanna');
  await host.click('#mpHost');
  await host.waitForFunction(() => window.__GH_NET__?.role === 'host' && window.__GH_NET__.state === 'play', null, { timeout: 120000 });
  const room = await host.evaluate(() => window.__GH_NET__.room);
  guest = await open('guest');
  await guest.evaluate((code) => {
    const set = (id, v) => {
      const el = document.getElementById(id);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    set('mpName', 'Gus');
    set('mpCode', code);
  }, room);
  await sleep(200);
  await guest.evaluate(() => document.getElementById('mpJoin').click());
  await guest.waitForURL(/\?mp=1/, { timeout: 120000, waitUntil: 'domcontentloaded' });
  await joined();
  /* nobody has moved yet: the guest stands next to the host, not inside it */
  await checkApart('the guest starts');
  if (SHOTS) { await sleep(1200); await shot(guest, 'joined'); }
  const via = await host.evaluate(() => window.__GH_NET__.debug.peers[0]);
  log('room', room, 'transport', via.relay ? 'relay' : `webrtc ${via.pc}, ${via.state}`);
  if (via.relay && process.env.GAME_ALLOW_RELAY !== '1') throw new Error('the peers fell back to the HTTP relay; WebRTC was not tested');
}
/* both on the usual spot's few metres, clear of each other, and both sides agree */
async function checkApart(what) {
  const g = await me(guest), h = await me(host);
  const d = Math.hypot(g.x - h.x, g.z - h.z);
  check(d >= 1.5 && Math.hypot(g.x, g.z - 6) <= 3, `${what} beside the host (${d.toFixed(1)} m)`);
  await until(host, ([x, z]) => { const a = window.__GH_NET__.actors[0]; return Math.hypot(a.x - x, a.z - z) < 0.5; }, [g.x, g.z], 'and the host has it there');
}
async function joined() {
  await guest.waitForFunction(() => window.__GH_NET__?.state === 'play' && window.__GH_NET__.connected && window.__GH_NET__.remoteCount > 0, null, { timeout: 120000, polling: 100 });
  await host.waitForFunction(() => window.__GH_NET__.debug.peers[0]?.reported, null, { timeout: 30000, polling: 100 });
  guestId = await guest.evaluate(() => window.__GH_NET__.self);
  await guest.bringToFront();
}

/* ------------------------------------------------------------------ */
const SCENARIOS = {
  async chest() {
    await stage({ frozen: true });
    await press(host, 'noRestock'); /* the villagers would reroll it every seven seconds */
    const before = await me(host);
    const id = await host.evaluate(() => window.__GH_NET__.find('chest')[0].id);
    /* use a real village chest, moved to the stage, with known contents */
    await host.evaluate(([i, x, z]) => { window.__GH_NET__.put(i, x, z); window.__GH_NET__.set(i, { loot: 'biggame', opened: false }); }, [id, STAGE.x, STAGE.z - 2.4]);
    await until(guest, ([i, z]) => { const e = window.__GH_NET__.find('chest').find((o) => o.id === i); return e && Math.abs(e.z - z) < 0.5; }, [id, STAGE.z - 2.4], 'the guest sees the chest');
    await host.evaluate((i) => window.__GH_NET__.set(i, { loot: 'biggame', opened: false }), id);
    await lookAt(guest, STAGE.x, STAGE.z - 2.4);
    await guest.keyboard.press('f');
    const g = await until(guest, () => { const m = window.__GH_NET__.me; return m.guns[4] === 2 && m; }, null, 'F gives the guest the Big Game Rifle');
    check(g.armed && g.weapon === 4, 'the guest holds what the chest held');
    const h = await me(host);
    check(JSON.stringify(h.guns) === JSON.stringify(before.guns), 'the host got nothing');
    check((await actor()).gear.g[4] === 2, 'the host wrote it down');
    await until(guest, (i) => window.__GH_NET__.find('chest').find((o) => o.id === i).opened, id, 'the guest sees the chest open');
    /* both at once: one roll, one winner */
    await move(host, STAGE.x + 1.5, STAGE.z);
    await host.evaluate((i) => window.__GH_NET__.set(i, { loot: 'ak47', opened: false }), id);
    await until(guest, (i) => !window.__GH_NET__.find('chest').find((o) => o.id === i).opened, id, 'the chest is closed again');
    await Promise.all([act(guest, 'use', id), act(host, 'use', id), cmd('use', { target: id })]);
    await sleep(900);
    const [g2, h2] = [await me(guest), await me(host)];
    check((g2.guns[3] >= 0) !== (h2.guns[3] >= 0), 'two openers, exactly one AK-47', { guest: g2.guns, host: h2.guns });
    /* the others: food feeds the opener and drops meat for everybody */
    await host.evaluate((i) => window.__GH_NET__.set(i, { loot: 'armor', opened: false }), id);
    await until(guest, (i) => !window.__GH_NET__.find('chest').find((o) => o.id === i).opened, id, 'the chest is closed again');
    await act(guest, 'use', id);
    await until(guest, () => window.__GH_NET__.me.armor > 0, null, 'armour reaches the guest');
    check((await actor()).gear.a === (await me(guest)).armor, 'and the ledger that damage is worked out with');
  },

  async eat() {
    await stage({ frozen: true });
    const meat = await spawn('meat', STAGE.x, STAGE.z - 1.8);
    /* a full stomach refuses, as in solo; wait until there is room */
    await guest.evaluate(() => { window.__GH_NET__.hunger(4); });
    const h0 = await me(host);
    await lookAt(guest, STAGE.x, STAGE.z - 1.8, -0.6);
    await guest.keyboard.press('f');
    const g = await until(guest, () => { const m = window.__GH_NET__.me; return m.hunger > 6.5 && m; }, null, 'the guest is fed');
    check(g.hunger <= 7.1, 'by three points', g.hunger);
    check((await me(host)).hunger <= h0.hunger, 'the host is not');
    check(!(await has(host, meat)), 'the meat is gone at the host');
    await until(guest, (i) => !window.__GH_NET__.has(i), meat, 'and at the guest');
    /* both at once */
    const one = await spawn('meat', STAGE.x + 1.5, STAGE.z);
    await move(host, STAGE.x + 3, STAGE.z);
    await host.evaluate(() => { window.__GH_DEBUG__.god(false); window.__GH_NET__.hunger(4); });
    await guest.evaluate(() => window.__GH_NET__.hunger(4));
    await sleep(200);
    await Promise.all([act(guest, 'eat', one), act(host, 'eat', one), cmd('eat', { target: one })]);
    await sleep(600);
    const fed = [(await me(guest)).hunger > 6, (await me(host)).hunger > 6];
    check(fed[0] !== fed[1], 'two eaters, exactly one is fed', fed);
    await host.evaluate(() => window.__GH_DEBUG__.god(true));
    /* fruit: the same berry disappears everywhere, the heart comes from the host */
    const f = await host.evaluate(() => window.__GH_NET__.find('fruit').find((o) => o.kind === 'strawberry' || o.kind === 'berry'));
    await move(guest, f.x + 1.6, f.z);
    await move(host, f.x + 8, f.z);
    await until(host, (b) => { const a = window.__GH_NET__.actors[0]; return Math.hypot(a.x - b.x, a.z - b.z) < 3; }, f, 'the guest is at the bush');
    await guest.evaluate(() => window.__GH_NET__.hunger(4));
    const ripe = [(await info(host, 'fruit', f.id)).ripe, (await info(guest, 'fruit', f.id)).ripe];
    await act(guest, 'fruit', f.id);
    await until(guest, () => window.__GH_NET__.me.hunger > 4.5, null, 'a berry feeds the guest');
    check((await info(host, 'fruit', f.id)).ripe === ripe[0] - 1 && (await info(guest, 'fruit', f.id)).ripe === ripe[1] - 1, 'one berry less on both screens');
    /* a fish the guest caught exists for everybody */
    await host.evaluate((i) => window.__GH_NET__.gear(i, { k: 'rod' }), guestId);
    await until(guest, () => window.__GH_NET__.me.rod, null, 'the guest has a rod');
    const w = await host.evaluate(() => { const R = window.__GH_NET__.world.rivers[0].pts; return { x: R[1][0], z: R[1][1] }; });
    await move(host, w.x + 14, w.z);
    await move(guest, w.x + 12, w.z);
    await until(host, (b) => { const a = window.__GH_NET__.actors[0]; return Math.hypot(a.x - b.x - 12, a.z - b.z) < 2; }, w, 'the guest is by the river');
    await press(guest, 'catch');
    const fish = await until(host, () => window.__GH_NET__.find('fishItem')[0], null, 'the catch lies on the bank at the host');
    await until(guest, (i) => window.__GH_NET__.find('fishItem').some((o) => o.id === i), fish.id, 'and at the guest, as a fish');
    await guest.evaluate(() => window.__GH_NET__.hunger(4));
    await act(guest, 'eat', fish.id);
    await until(guest, () => window.__GH_NET__.me.hunger > 6.5, null, 'the guest eats it');
    check(!(await has(host, fish.id)), 'and it is gone');
  },

  async carry() {
    await stage({ frozen: true });
    const sheep = await spawn('sheep', STAGE.x, STAGE.z - 2.2);
    await lookAt(guest, STAGE.x, STAGE.z - 2.2, -0.45);
    /* every room is another world: with a ripe bush at hand, F eats first */
    for (let i = 0; i < 4; i++) {
      await guest.keyboard.press('f');
      await sleep(500);
      if ((await me(guest)).holding || !/^Ate |in your bag/.test((await me(guest)).toast)) break;
    }
    await until(guest, (i) => window.__GH_NET__.me.holding === i, sheep, 'F lifts the sheep');
    await move(guest, STAGE.x - 4, STAGE.z);
    await guest.evaluate(() => window.__GH_DEBUG__.look(0.6, -0.1));
    const near = await until(host, (i) => {
      const N = window.__GH_NET__, e = N.find('sheep').find((o) => o.id === i), a = N.actors[0];
      const d = Math.hypot(e.x - a.avatar.x, e.z - a.avatar.z);
      return e.holder === a.id && a.avatar.x < -3 && d < 2 && e.y > 0 && { d, y: e.y };
    }, sheep, 'the host sees the sheep in the guest\'s arms');
    log('  held at', JSON.stringify(near));
    if (SHOTS) {
      await move(host, STAGE.x - 4 + 3.4, STAGE.z - 3.4);
      await lookAt(host, STAGE.x - 4, STAGE.z, -0.12);
      await sleep(500);
      await shot(host, 'carry-seen-by-host');
      await guest.bringToFront();
    }
    await lookAt(host, STAGE.x - 4, STAGE.z, -0.2);
    await press(host, 'use');
    check((await me(host)).holding !== sheep && (await me(guest)).holding === sheep, 'the host cannot take it out of them');
    if ((await me(host)).holding) await press(host, 'release'); /* a butterfly, perhaps */
    await guest.keyboard.press('f');
    await until(host, (i) => { const e = window.__GH_NET__.find('sheep').find((o) => o.id === i); return !e.held && e.y < 0.3; }, sheep, 'F puts it down');
    await until(guest, (i) => { const e = window.__GH_NET__.find('sheep').find((o) => o.id === i); return e && !e.held && e.inScene; }, sheep, 'on both screens');
    const [a, b] = [await info(host, 'sheep', sheep), await info(guest, 'sheep', sheep)];
    check(dist(a, b) < 1, 'in the same place', dist(a, b));

    /* both grab at once */
    await stage({ frozen: true, hostX: 2 });
    const dog = await spawn('dog', STAGE.x + 1, STAGE.z - 1.5);
    await Promise.all([cmd('lift', { target: dog }), act(host, 'lift', dog)]);
    await sleep(600);
    const who = [(await me(guest)).holding === dog, (await me(host)).holding === dog];
    check(who[0] !== who[1], 'two grabs, exactly one has the dog', who);

    /* what the host carries stays visible to the guest */
    if (who[0]) {
      await press(guest, 'release');
      await until(host, (i) => !window.__GH_NET__.find('dog').find((o) => o.id === i).held, dog, 'the dog is down');
      await act(host, 'lift', dog);
    }
    await move(host, STAGE.x + 9, STAGE.z);
    await sleep(5000);
    const seen = await guest.evaluate((i) => {
      const N = window.__GH_NET__, e = N.find('dog').find((o) => o.id === i), h = N.actors[0];
      return e && { holder: e.holder, inScene: e.inScene, d: Math.hypot(e.x - h.avatar.x, e.z - h.avatar.z) };
    }, dog);
    check(seen && seen.inScene && seen.d < 2, 'five seconds later the guest still sees the dog, with the host', seen);
    await press(host, 'release');
    await until(guest, (i) => !window.__GH_NET__.find('dog').find((o) => o.id === i).held, dog, 'and sees it put down');

    /* props */
    const barrel = await host.evaluate(() => window.__GH_NET__.find('barrel')[0].id);
    await host.evaluate(([i, x, z]) => window.__GH_NET__.put(i, x, z), [barrel, STAGE.x, STAGE.z - 2.5]);
    await sleep(700);
    await act(guest, 'lift', barrel);
    await until(guest, (i) => window.__GH_NET__.me.holding === i, barrel, 'the guest lifts a barrel');
    await press(guest, 'release');
    await until(host, (i) => !window.__GH_NET__.find('barrel').find((o) => o.id === i).held, barrel, 'and puts it down');

    /* a person can always be carried */
    const villager = await spawn('human', STAGE.x + 1, STAGE.z - 1.5, 'person');
    await act(guest, 'lift', villager);
    await until(guest, (i) => window.__GH_NET__.me.holding === i, villager, 'the guest picks up a villager');
    check((await info(host, 'person', villager)).holder === guestId, 'and the host agrees');
    if (SHOTS) { await sleep(300); await host.screenshot({ path: SHOTS + '/guest-carries-villager.png' }); }
    await press(guest, 'release');
    await until(host, (i) => !window.__GH_NET__.find('person').find((o) => o.id === i).held, villager, 'and puts the villager down');
    await sleep(250);

    /* cow, meat: only while the host has "lift everything" on, as in solo */
    const cow = await spawn('cow', STAGE.x, STAGE.z - 3);
    await act(guest, 'lift', cow);
    await sleep(400);
    check((await me(guest)).holding === null, 'a cow is too heavy');
    await host.evaluate(() => window.__GH_NET__.liftAll(true));
    await until(guest, () => window.__GH_NET__.me.liftAll, null, 'the host\'s "lift everything" reaches the guest');
    const meat = await spawn('meat', STAGE.x + 1, STAGE.z - 1);
    for (const [k, id] of [['cow', cow], ['meat', meat]]) {
      await act(guest, 'lift', id);
      await until(guest, (i) => window.__GH_NET__.me.holding === i, id, `now the guest lifts a ${k}`);
      check((await info(host, k, id)).holder === guestId, 'the host agrees');
      await press(guest, 'release');
      await until(host, ([kk, i]) => !window.__GH_NET__.find(kk).find((o) => o.id === i).held, [k, id], 'released');
      await sleep(250);
    }
    await host.evaluate(() => window.__GH_NET__.liftAll(false));

    /* a fish out of the lake, fed to a cat */
    const cat = await spawn('cat', STAGE.x + 0.5, STAGE.z - 1.6);
    const fish = await host.evaluate(() => { const f = window.__GH_NET__.find('fish').find((o) => o.id.startsWith('fish_')); return f; });
    await move(guest, fish.x, fish.z);
    await until(host, (b) => { const a = window.__GH_NET__.actors[0]; return Math.hypot(a.x - b.x, a.z - b.z) < 4; }, fish, 'the guest is at the water');
    await act(guest, 'lift', fish.id);
    await until(guest, (i) => window.__GH_NET__.me.holding === i, fish.id, 'the guest has a fish');
    check((await info(host, 'fish', fish.id)).holder === guestId, 'the same fish at the host');
    await move(guest, STAGE.x, STAGE.z);
    await until(host, (s) => { const a = window.__GH_NET__.actors[0]; return Math.hypot(a.x - s.x, a.z - s.z) < 1; }, STAGE, 'the guest walks back to the cat');
    await until(guest, (i) => window.__GH_NET__.has(i), cat, 'the cat comes back into view');
    await lookAt(guest, STAGE.x + 0.5, STAGE.z - 1.6);
    await guest.keyboard.press('f');
    await until(guest, (i) => window.__GH_NET__.me.holding === null && !window.__GH_NET__.has(i), fish.id, 'F feeds it to the cat');
    check(!(await has(host, fish.id)), 'the fish is eaten on both screens');
    await until(guest, (i) => window.__GH_NET__.find('cat').find((o) => o.id === i)?.state !== undefined, cat, 'the cat is still there');

    /* the carrier dies */
    const bunny = await spawn('bunny', STAGE.x, STAGE.z - 1.5);
    await act(guest, 'lift', bunny);
    await until(guest, (i) => window.__GH_NET__.me.holding === i, bunny, 'the guest lifts a bunny');
    await host.evaluate((i) => window.__GH_NET__.harm(i, 99), guestId);
    await until(host, (i) => { const N = window.__GH_NET__; return N.actors[0].dead && !N.find('bunny').find((o) => o.id === i).held; }, bunny, 'a dead carrier drops it');
    await until(guest, () => window.__GH_NET__.state === 'dead' && !window.__GH_NET__.me.holding, null, 'the guest knows');
    await move(host, 0, 6);
    await until(guest, () => { const a = window.__GH_NET__.actors[0]; return Math.hypot(a.x, a.z - 6) < 0.3; }, null, 'the host stands where players respawn');
    await press(guest, 'respawn');
    await until(host, () => !window.__GH_NET__.actors[0].dead && window.__GH_NET__.actors[0].hp === 10, null, 'and respawns');
    await checkApart('the guest respawns');
  },

  /* players pick each other up */
  async friends() {
    await stage({ frozen: true, hostX: 2 });
    const hostId = await guest.evaluate(() => window.__GH_NET__.hostPeer);
    const free = async (what) => {
      await until(host, () => { const N = window.__GH_NET__; return !N.me.heldBy && !N.actors[0].heldBy && !N.me.holding && !N.actors[0].holding; }, null, what + ' (host)');
      await until(guest, () => { const N = window.__GH_NET__; return !N.me.heldBy && !N.actors[0].heldBy && !N.me.holding && !N.actors[0].holding; }, null, what + ' (guest)');
    };
    /* the guest lifts the host, with F */
    await lookAt(guest, STAGE.x + 2, STAGE.z, -0.05);
    await sleep(300);
    const prompt = await guest.evaluate(() => document.getElementById('prompt').innerText);
    check(/F Lift Hanna/.test(prompt), 'the prompt names the friend', prompt);
    await guest.bringToFront();
    await guest.keyboard.press('f');
    await until(guest, (i) => window.__GH_NET__.me.holding === 'player:' + i, hostId, 'the guest holds the host');
    await until(host, (i) => window.__GH_NET__.me.heldBy === i, guestId, 'and the host knows');
    /* walks off with it */
    await host.bringToFront();
    await guest.evaluate(() => window.__GH_DEBUG__.look(0, -0.1));
    await guest.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w' })));
    await sleep(1500);
    await guest.evaluate(() => window.dispatchEvent(new KeyboardEvent('keyup', { key: 'w' })));
    await sleep(500);
    const [h, g] = [await me(host), await me(guest)];
    check(Math.hypot(g.x - STAGE.x, g.z - STAGE.z) > 3 && dist(h, g) < 0.8, 'the host goes where the guest walks', { h: [h.x, h.z], g: [g.x, g.z] });
    const gb = await guest.evaluate((i) => window.__GH_NET__.body(i), hostId);
    check(gb && gb.in && gb.visible && gb.y > 1, 'the guest has the host in its arms', gb);
    if (SHOTS) { await shot(host, 'friend-view-from-the-arms'); await shot(guest, 'friend-carrying'); await host.keyboard.press('F3'); await host.bringToFront(); await sleep(500); await shot(host, 'friend-third-person'); await host.keyboard.press('F3'); }
    check(await host.evaluate(() => { const N = window.__GH_NET__; N.press('punch'); N.press('use'); return true; }), 'the host tries to jump off');
    await free('the host is on its feet again');
    await sleep(400);
    const down = await me(host);
    check(dist(down, await guest.evaluate(() => window.__GH_NET__.actors[0])) < 0.8, 'in the same place on both screens');
    check(dist(down, await me(guest)) > 1 && /jumped off/.test(down.toast), 'in front of its carrier, not inside', { d: dist(down, await me(guest)), toast: down.toast });
    await act(guest, 'lift', 'player:' + hostId);
    await sleep(400);
    check(!(await me(guest)).holding, 'and cannot be grabbed again at once');

    /* the host lifts the guest, who drops what it carries */
    await stage({ frozen: true, hostX: 2 });
    const sheep = await spawn('sheep', STAGE.x, STAGE.z - 2.2);
    await act(guest, 'lift', sheep);
    await until(guest, (i) => window.__GH_NET__.me.holding === i, sheep, 'the guest has a sheep');
    await act(host, 'lift', 'player:' + guestId);
    await until(guest, (i) => window.__GH_NET__.me.heldBy === i, hostId, 'the host picks up the guest');
    await until(host, (i) => !window.__GH_NET__.find('sheep').find((o) => o.id === i).held, sheep, 'the sheep is down');
    check((await me(host)).holding === 'player:' + guestId && !(await me(guest)).holding, 'one in the other\'s arms');
    await cmd('punch', { target: hostId, w: -1 });
    await cmd('lift', { target: sheep });
    await sleep(400);
    check(!(await actor()).holding && (await me(host)).hp === 10, 'with its hands tied');
    await move(host, STAGE.x + 14, STAGE.z);
    await until(guest, (x) => Math.abs(window.__GH_NET__.me.x - x) < 1, STAGE.x + 14, 'the guest is carried along');
    await press(host, 'release');
    await free('put down');
    await sleep(500 + LAG * 2);
    const [p, q] = [await me(guest), await actor()];
    check(dist(p, q) < 0.8 && Math.abs(p.x - STAGE.x - 14) < 3, 'beside the host, on both screens', { p: [p.x, p.z], q: [q.x, q.z] });
    await guest.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 's' })));
    await sleep(900);
    await guest.evaluate(() => window.dispatchEvent(new KeyboardEvent('keyup', { key: 's' })));
    await sleep(400 + LAG * 2);
    const [p2, q2] = [await me(guest), await actor()];
    check(dist(p, p2) > 2 && dist(p2, q2) < 0.8, 'and walks away by itself', { p2: [p2.x, p2.z], q2: [q2.x, q2.z] });

    /* Space gets out; a bite and death do, too */
    await stage({ frozen: true, hostX: 2 });
    await act(host, 'lift', 'player:' + guestId);
    await until(guest, (i) => window.__GH_NET__.me.heldBy === i, hostId, 'held again');
    await sleep(700);
    await guest.evaluate(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' })); setTimeout(() => window.dispatchEvent(new KeyboardEvent('keyup', { key: ' ' })), 120); });
    await free('Space jumps off');
    await sleep(2700);
    await stage({ frozen: true, hostX: 2 });
    await act(host, 'lift', 'player:' + guestId);
    await until(guest, (i) => window.__GH_NET__.me.heldBy === i, hostId, 'and again');
    await guest.evaluate(() => window.__GH_NET__.die && window.__GH_NET__.die());
    if ((await me(guest)).state !== 'dead') await press(host, 'release');
    await free('nobody is left in anybody\'s arms');
  },

  async ride() {
    await stage();
    const horse = await spawn('horse', STAGE.x, STAGE.z - 2.6);
    await host.evaluate(([i, x, z]) => window.__GH_NET__.put(i, x, z), [horse, STAGE.x, STAGE.z - 2.6]);
    await sleep(300);
    await act(guest, 'mount', horse);
    await until(guest, (i) => window.__GH_NET__.me.ride === i, horse, 'the guest is on the horse');
    /* the other player cannot take it */
    check(!(await act(host, 'mount', horse)), 'the saddle is taken');
    const start = await actor();
    await guest.bringToFront();
    await guest.keyboard.down('w');
    let worst = 0;
    let far = 0;
    for (let i = 0; i < 20; i++) {
      await sleep(100);
      const s = await host.evaluate((id) => {
        const N = window.__GH_NET__, e = N.find('horse').find((o) => o.id === id), a = N.actors[0];
        return { gap: Math.hypot(e.x - a.avatar.x, e.z - a.avatar.z), up: a.avatar.y - e.y, x: a.x, z: a.z, rb: e.rb };
      }, horse);
      worst = Math.max(worst, s.gap);
      far = Math.max(far, dist(s, start));
      if (i === 10) check(s.up > 0.5 && s.rb === guestId, 'the rider sits in the saddle', s);
    }
    await guest.keyboard.up('w');
    check(worst < 0.05, 'rider and horse are one picture at the host', worst);
    check(far > 12, 'at riding speed', far);
    await sleep(500);
    const [g, h] = [await me(guest), await actor()];
    check(dist(g, h) < 1, 'and both agree where that is', dist(g, h));
    check((await host.evaluate(() => window.__GH_NET__.debug.peers[0].mount)) === horse, 'mounted according to the host');
    if (SHOTS) {
      await move(host, h.x + 5, h.z + 3);
      await lookAt(host, h.x, h.z, -0.08);
      await sleep(600);
      await shot(host, 'ride-seen-by-host');
      await guest.bringToFront();
    }
    await guest.keyboard.press('f');
    await until(host, (i) => { const e = window.__GH_NET__.find('horse').find((o) => o.id === i); return !e.ridden && !window.__GH_NET__.actors[0].mount; }, horse, 'F gets off');

    /* the host rides, the guest watches */
    await stage();
    const camel = await spawn('camel', STAGE.x + 6, STAGE.z - 2);
    await act(host, 'mount', camel);
    const seat = await until(guest, (i) => {
      const N = window.__GH_NET__, e = N.find('camel').find((o) => o.id === i), a = N.actors[0];
      return e && e.rb && a.avatar.y - e.y > 0.9 && { gap: Math.hypot(e.x - a.avatar.x, e.z - a.avatar.z) };
    }, camel, 'the guest sees the host on the camel');
    check(seat.gap < 0.05, 'in the saddle', seat);
    await press(host, 'dismount');

    /* a bull: it goes where it likes, and throws its rider after ten seconds */
    await stage();
    const bull = await spawn('bull', STAGE.x, STAGE.z - 3);
    await host.evaluate(([i, x, z]) => { window.__GH_NET__.put(i, x, z); window.__GH_NET__.set(i, { cd: 60 }); }, [bull, STAGE.x, STAGE.z - 3]);
    await sleep(250);
    await act(guest, 'mount', bull);
    await until(guest, (i) => window.__GH_NET__.me.ride === i, bull, 'the guest is on the bull');
    const t0 = Date.now();
    let apart = 0;
    for (let i = 0; i < 25; i++) {
      await sleep(200);
      apart = Math.max(apart, ...(await Promise.all([
        host.evaluate((id) => { const N = window.__GH_NET__, e = N.find('bull').find((o) => o.id === id), a = N.actors[0]; return Math.hypot(e.x - a.avatar.x, e.z - a.avatar.z); }, bull),
        guest.evaluate((id) => { const N = window.__GH_NET__, e = N.find('bull').find((o) => o.id === id), m = N.me; return Math.hypot(e.x - m.x, e.z - m.z); }, bull),
      ])));
    }
    check(apart < 0.6, 'the rider stays on the bull on both screens', apart);
    await until(guest, () => /bucked off/.test(window.__GH_NET__.me.toast), null, 'the bull throws the guest', 9000);
    const lasted = (Date.now() - t0) / 1000;
    check(lasted > 8.5 && lasted < 12, 'after ten seconds', lasted);
    await until(guest, () => window.__GH_NET__.me.y > 2, null, 'high into the air', 2000);
    await sleep(3000);
    const after = await host.evaluate(() => window.__GH_NET__.debug.peers[0]);
    check(dist(await me(guest), await actor()) < 1 && !after.mount, 'and the host followed the flight', { clamps: after.clamps });

    /* death in the saddle */
    await stage();
    const h2 = await spawn('horse', STAGE.x, STAGE.z - 2.6);
    await act(guest, 'mount', h2);
    await until(guest, (i) => window.__GH_NET__.me.ride === i, h2, 'mounted again');
    await host.evaluate((i) => window.__GH_NET__.harm(i, 99), guestId);
    await until(host, (i) => !window.__GH_NET__.find('horse').find((o) => o.id === i).ridden, h2, 'death empties the saddle');
    await until(guest, () => window.__GH_NET__.state === 'dead' && !window.__GH_NET__.me.ride, null, 'for the guest too');
    await press(guest, 'respawn');
  },

  async attack() {
    /* [kind, damage in solo, hour, set-up of the brain, what the guest reads] */
    const armor = (await me(guest)).armor || 0;
    const snow = await host.evaluate(() => window.__GH_NET__.world.biomes.snow);
    const table = [
      ['snake', 1, 0.25, {}, /snake bites/],
      ['cobra', 2, 0.25, {}, /cobra strikes/],
      ['wolf', 3, 0.75, { bcd: 0 }, /wolf bites/],
      ['bear', 5, 0.75, { bcd: 0 }, /Mauled by a bear/],
      ['snowbear', 5, 0.25, { bcd: 0, bmode: 'chase', bt: null }, /Mauled by a bear/],
      ['lion', 4, 0.25, { bcd: 0 }, /lion swipes/],
      ['tiger', 5, 0.25, { bcd: 0 }, /tiger bites/],
      ['bull', 7, 0.25, { cd: 0, target: null }, /Flung by a bull/],
    ];
    for (const [kind, dmg, day, o, text] of table) {
      /* polar bears give up away from their island */
      STAGE.x = kind === 'snowbear' ? snow.x + snow.r * 0.5 : 0;
      STAGE.z = kind === 'snowbear' ? snow.z : 14;
      await stage({ day, hostX: 45, god: false });
      await until(guest, () => window.__GH_NET__.me.hp > 0, null, 'the guest is alive');
      await host.evaluate((i) => window.__GH_NET__.heal(i), guestId);
      await until(guest, () => window.__GH_NET__.me.hp === 10, null, 'and in full health');
      const start = await me(guest);
      const id = await host.evaluate(([k, x, z]) => {
        const N = window.__GH_NET__, before = new Set(N.entityIds);
        window.__GH_DEBUG__.spawn(k, 1);
        const e = N.find(k).find((q) => !before.has(q.id));
        N.put(e.id, x, z);
        return e.id;
      }, [kind, STAGE.x, STAGE.z - (kind === 'cobra' ? 3 : 6)]); /* a cobra waits for you to come */
      if (kind === 'wolf') {
        /* a wolf appears somewhere in the dark first; then it is brought here */
        await sleep(150);
        await host.evaluate(([i, x, z]) => window.__GH_NET__.put(i, x, z), [id, STAGE.x, STAGE.z - 6]);
      }
      await host.evaluate(([i, q]) => window.__GH_NET__.set(i, q), [id, o]);
      const hit = await until(guest, (h0) => { const m = window.__GH_NET__.me; return m.hp < h0 && { hp: m.hp, toast: m.toast }; }, start.hp, `the ${kind} gets the guest`, 14000);
      const want = 10 - dmg * (1 - armor);
      check(Math.abs(hit.hp - want) < 0.11, `for ${dmg}, as in solo`, hit);
      await until(guest, (src) => new RegExp(src).test(window.__GH_NET__.me.toast), text.source, 'and says so', 1500);
      check((await me(host)).hp === 10, 'the host, 45 m away, is unhurt');
      if (kind === 'bear' || kind === 'bull') {
        await host.evaluate(() => window.__GH_DEBUG__.freezeAI(true));
        await sleep(2600);
        const [g, h] = [await me(guest), await actor()];
        check(dist(g, start) > 3, 'the guest was thrown', dist(g, start));
        check(dist(g, h) < 1, 'and the host let it land there', dist(g, h));
      }
    }

    /* and the nearer player is the one they go for */
    await stage({ hostX: 45, god: false });
    await host.evaluate((i) => window.__GH_NET__.heal(i), guestId);
    await host.evaluate(([x, z]) => {
      const N = window.__GH_NET__, before = new Set(N.entityIds);
      window.__GH_DEBUG__.spawn('lion', 1);
      N.put(N.find('lion').find((q) => !before.has(q.id)).id, x, z);
    }, [STAGE.x + 45, STAGE.z - 6]);
    await until(host, () => window.__GH_NET__.me.hp < 10, null, 'a lion by the host goes for the host', 14000);
    check((await me(guest)).hp === 10, 'and leaves the guest alone');

    /* a crocodile, in the river */
    await stage({ hostX: 45, god: false });
    await host.evaluate((i) => window.__GH_NET__.heal(i), guestId);
    const w = await host.evaluate(() => {
      const N = window.__GH_NET__;
      for (const R of N.world.rivers) for (let i = 1; i < R.pts.length - 1; i++) {
        const [x, z] = R.pts[i];
        if (!R.biome && N.probeBridge(x, z).water) return { x, z };
      }
      return null;
    });
    await move(host, w.x + 45, w.z);
    await move(guest, w.x, w.z);
    await sleep(700);
    await host.evaluate(([x, z]) => {
      const N = window.__GH_NET__, before = new Set(N.entityIds);
      window.__GH_DEBUG__.spawn('crocodile', 1);
      N.put(N.find('crocodile').find((q) => !before.has(q.id)).id, x + 5, z);
    }, [w.x, w.z]);
    await until(guest, () => window.__GH_NET__.me.hp < 10 && /crocodile snaps/.test(window.__GH_NET__.me.toast), null, 'the crocodile gets the guest', 15000);
    check(Math.abs((await me(guest)).hp - (10 - 4 * (1 - armor))) < 0.11, 'for 4');

    /* death and respawn */
    await stage({ hostX: 45, god: false });
    await host.evaluate((i) => { window.__GH_NET__.heal(i); window.__GH_NET__.harm(i, 9 / (1 - window.__GH_NET__.actors[0].gear.a)); }, guestId);
    await until(guest, () => window.__GH_NET__.me.hp <= 1.1, null, 'one heart left');
    await host.evaluate(([x, z]) => {
      const N = window.__GH_NET__, before = new Set(N.entityIds);
      window.__GH_DEBUG__.spawn('tiger', 1);
      const e = N.find('tiger').find((q) => !before.has(q.id));
      N.put(e.id, x, z);
    }, [STAGE.x, STAGE.z - 5]);
    await until(guest, () => window.__GH_NET__.state === 'dead', null, 'the tiger kills the guest', 12000);
    check((await actor()).dead, 'dead at the host too');
    check(await guest.evaluate(() => !document.getElementById('deathMenu').hidden), 'the guest sees the death screen');
    await sleep(700);
    check((await actor()).dead, 'and stays dead until it respawns');
    await host.evaluate(() => window.__GH_DEBUG__.remove('*'));
    await guest.click('#respawnBtn');
    await until(host, () => { const a = window.__GH_NET__.actors[0]; return !a.dead && a.hp === 10 && Math.hypot(a.x, a.z - 6) < 4; }, null, 'back at the spawn point with ten hearts');

    /* shy animals run from a guest */
    await stage({ hostX: 60 });
    const deer = await spawn('deer', STAGE.x, STAGE.z - 5);
    await until(host, ([i, s]) => { const e = window.__GH_NET__.find('deer').find((o) => o.id === i); return e.state === 'flee' && Math.hypot(e.x - s.x, e.z - s.z) > 7; }, [deer, STAGE], 'a deer flees from the guest', 9000);
  },

  async tornado() {
    await stage({ frozen: true, hostX: 60, god: true });
    const id = await host.evaluate(([x, z]) => window.__GH_NET__.tornadoAt(x, z), [STAGE.x + 34, STAGE.z]);
    const seen = await until(guest, (i) => window.__GH_NET__.tornadoes.find((t) => t.id === i), id, 'the guest sees the tornado');
    await sleep(1500);
    const [a, b] = await Promise.all([host, guest].map((p) => p.evaluate((i) => window.__GH_NET__.tornadoes.find((t) => t.id === i), id))); /* a storm may have brought one of its own */
    check(dist(a, b) < 2.5 && Math.abs(a.age - b.age) < 0.6, 'where and when the host has it', { gap: dist(a, b), a, b });
    void seen;
    if (SHOTS) {
      await move(guest, a.x - 27, a.z);
      await move(host, a.x - 36, a.z + 1.5);
      await sleep(700);
      await lookAt(host, a.x - 24, a.z, 0.12);
      await shot(host, 'tornado-near-seen-by-host');
      await move(host, STAGE.x + 60, STAGE.z);
      await guest.bringToFront();
    }
    await move(guest, a.x - 14, a.z);
    await until(guest, () => window.__GH_NET__.me.tornado, null, 'it takes the guest', 5000);
    await until(guest, () => window.__GH_NET__.me.y > 6, null, 'and lifts it');
    const high = await until(host, () => { const q = window.__GH_NET__.actors[0]; return q.tornado && q.avatar.y > 5 && q; }, null, 'the host sees the guest up in the funnel', 3000);
    log('  at the host', JSON.stringify({ y: high.avatar.y, twist: high.twist }));
    if (SHOTS) {
      await move(host, high.x + 21, high.z + 25);
      await host.bringToFront();
      await host.evaluate(() => window.__GH_DEBUG__.fov(26));
      const q = await actor();
      await lookAt(host, q.avatar.x, q.avatar.z, Math.atan2(q.avatar.y - 0.8, dist(q.avatar, await me(host))));
      await shot(host, 'tornado-seen-by-host');
      await host.evaluate(() => window.__GH_DEBUG__.fov(70));
      await guest.bringToFront();
    }
    await until(guest, () => window.__GH_NET__.state === 'dead', null, 'the ride ends at the top, as in solo', 8000);
    check((await actor()).dead, 'by the host\'s word');
    check(/tornado/.test(await guest.evaluate(() => document.getElementById('deathMsg').textContent)), 'the death screen names the tornado');
    await press(guest, 'respawn');
    await host.evaluate(() => window.__GH_NET__.stopTornado());
    await until(guest, () => window.__GH_NET__.tornadoes.length === 0, null, 'it breaks up on the guest\'s screen', 6000);

    /* escape: it breaks up before the top */
    await stage({ frozen: true, hostX: 60, god: true });
    await sleep(2200);
    await host.evaluate(([x, z]) => window.__GH_NET__.tornadoAt(x, z), [STAGE.x + 12, STAGE.z]);
    await until(guest, () => window.__GH_NET__.me.tornado && window.__GH_NET__.me.y > 3, null, 'a second one takes the guest', 6000);
    await host.evaluate(() => window.__GH_NET__.stopTornado());
    await until(guest, () => !window.__GH_NET__.me.tornado, null, 'it lets go', 2000);
    await sleep(2500);
    const g = await me(guest);
    check(g.state === 'play' && g.hp > 0 && g.y < 0.1, 'the guest lands alive', g);
    check(dist(g, await actor()) < 1, 'where the host has it', dist(g, await actor()));
  },

  async weapon() {
    await stage({ frozen: true });
    const bear = await spawn('bear', STAGE.x, STAGE.z - 3);
    const hp = async () => (await info(host, 'bear', bear)).hp ?? 50;
    await press(guest, 'holster');
    await lookAt(guest, STAGE.x, STAGE.z - 3, 0);
    /* the look and sound of it: once per blow, and none for a blow that is too early */
    await guest.evaluate(() => {
      const f = window.__GH_NET__.feel;
      window.__calls = { swing: 0, struck: 0, shot: 0, shotHit: 0 };
      for (const k of Object.keys(window.__calls)) { const old = f[k]; f[k] = (...a) => { window.__calls[k]++; return old(...a); }; }
    });
    const calls = () => guest.evaluate(() => { const c = window.__calls; window.__calls = { swing: 0, struck: 0, shot: 0, shotHit: 0 }; return c; });
    await guest.keyboard.press('e');
    await guest.keyboard.press('e');
    await sleep(800);
    const c1 = await calls();
    check(c1.swing === 1 && c1.struck === 1 && c1.shot === 0, 'one swing and one impact for two quick presses', c1);
    const bare = (await me(guest)).swords.length ? null : await hp();
    if (bare !== null) check(bare === 49, 'a fist does 1', bare);
    await host.evaluate((i) => window.__GH_NET__.gear(i, { k: 'sword', i: 0 }), guestId);
    const dmg = await until(guest, () => window.__GH_NET__.me.swords.length && window.__GH_NET__.swordDmg, null, 'a sword');
    const armed = (await me(guest)).armed;
    if (!armed) {
      const h1 = await hp();
      await guest.keyboard.press('e');
      await sleep(800);
      check(h1 - (await hp()) === dmg, `the sword does ${dmg}`, h1 - (await hp()));
    }
    await host.evaluate(([i, b]) => { window.__GH_NET__.gear(i, { k: 'gun', i: 4 }); window.__GH_NET__.set(b, { hp: 50 }); }, [guestId, bear]);
    await until(guest, () => window.__GH_NET__.me.guns[4] === 2, null, 'the Big Game Rifle');
    if (!(await me(guest)).armed) await guest.keyboard.press('v');
    if ((await me(guest)).weapon !== 4) await guest.keyboard.press('5');
    await sleep(300);
    await lookAt(guest, STAGE.x, STAGE.z - 3, -0.12);
    const p0 = await info(host, 'bear', bear);
    await calls();
    await guest.keyboard.press('e');
    await guest.keyboard.press('e');
    await sleep(600);
    const c2 = await calls();
    check(c2.shot === 1 && c2.shotHit === 1 && c2.swing === 0, 'one shot is seen and heard once', c2);
    check((await me(guest)).guns[4] === 1, 'and costs one cartridge');
    check((await hp()) === 15, 'one shot does 35', await hp());
    check(dist(p0, await info(host, 'bear', bear)) > 0.05, 'and pushes it back');
    check((await actor()).gear.g[4] === 1, 'the host counts the cartridge');
    await sleep(900);
    await guest.keyboard.press('e');
    await until(host, (i) => !window.__GH_NET__.has(i), bear, 'the second one fells it');
    await until(guest, (i) => !window.__GH_NET__.has(i), bear, 'on both screens at once', 1500);
    const meat = await until(guest, () => window.__GH_NET__.find('meat').length >= 3, null, 'three pieces of meat');
    void meat;
    check(/You shot the bear/.test((await me(guest)).toast), 'the guest is told what it shot', (await me(guest)).toast);
  },

  async cheat() {
    await stage({ frozen: true });
    const cow = await spawn('cow', STAGE.x, STAGE.z - 3);
    const far = await spawn('horse', STAGE.x + 30, STAGE.z);
    const quiet = async (what, fn) => { await fn(); await sleep(350); log('  tried', what); };
    const g0 = (await actor()).gear;
    await quiet('a gun it does not have', () => cmd('shoot', { w: 7, h: [[cow, 1]], dmg: 9999, target: cow }));
    await quiet('a sword it does not have', () => cmd('punch', { target: cow, w: 5, dmg: 9999 }));
    const c = await info(host, 'cow', cow);
    check(c && c.hp === 2, 'the cow only felt a fist', c);
    await quiet('to mount a horse 30 m away', () => cmd('mount', { target: far }));
    check(!(await actor()).mount, 'no mount');
    await quiet('to lift it', () => cmd('lift', { target: far }));
    await quiet('to lift a cow', () => cmd('lift', { target: cow }));
    await quiet('to lift itself', () => cmd('lift', { target: guestId }));
    check(!(await actor()).holding, 'nothing in its hands');
    const chest = await host.evaluate(() => window.__GH_NET__.find('chest').at(-1));
    await quiet('a chest across the island', () => cmd('use', { target: chest.id }));
    await quiet('nonsense', async () => {
      await cmd('constructor', { target: cow });
      await cmd('__proto__', {});
      await cmd('eat', { target: { a: 1 } });
      await cmd('fruit', { target: cow });
      await cmd('catch', {});
    });
    check(JSON.stringify((await actor()).gear) === JSON.stringify(g0), 'no loot');
    /* riding speed without a mount: the guest claims rd and mt and runs at 13 m/s */
    const before = await host.evaluate(() => window.__GH_NET__.debug.peers[0].clamps);
    const from = await actor();
    await guest.evaluate((horse) => new Promise((done) => {
      const N = window.__GH_NET__, m = N.me, t0 = performance.now();
      N.setAutoInput(false);
      const iv = setInterval(() => {
        const s = (performance.now() - t0) / 1000;
        N.sendRaw({ rd: 1, mt: { i: horse, r: 0, s: 11 }, px: m.x - 13 * s, pz: m.z, py: 0.8, jy: 0, btn: 0 });
        if (s > 3) { clearInterval(iv); N.setAutoInput(true); done(); }
      }, 50);
    }), far);
    const to = await actor();
    const after = await host.evaluate(() => window.__GH_NET__.debug.peers[0].clamps);
    check(!to.mount && !to.ride, 'claiming to ride is not riding');
    check(after > before && dist(from, to) < 3 * 5.8 * 1.12 + 5, 'it is held to walking speed', { metres: dist(from, to), clamps: after - before });
    /* healing itself */
    await host.evaluate((i) => window.__GH_NET__.harm(i, 5), guestId);
    await until(guest, () => window.__GH_NET__.me.hp < 9, null, 'hurt');
    const hurt = (await actor()).hp;
    await guest.evaluate(() => window.__GH_NET__.setHp(10));
    await sleep(500);
    check((await actor()).hp === hurt, 'it cannot heal itself', { host: (await actor()).hp, hurt });
    await cmd('respawn');
    await until(guest, (h) => Math.abs(window.__GH_NET__.me.hp - h) < 0.11, hurt, 'a respawn while alive changes nothing');
    /* spam */
    await host.evaluate((i) => window.__GH_NET__.set(i, { hp: 1000 }), cow);
    await move(guest, STAGE.x, STAGE.z);
    await sleep(600);
    await guest.evaluate((i) => new Promise((done) => {
      let n = 0;
      const iv = setInterval(() => { for (let k = 0; k < 10; k++) window.__GH_NET__.cmd('punch', { target: i, w: -1 }); if (++n > 100) { clearInterval(iv); done(); } }, 10);
    }), cow);
    await sleep(500);
    const hits = 1000 - (await info(host, 'cow', cow)).hp;
    check(hits > 0 && hits < 14, 'a thousand punches in a second or two are a handful', hits);
  },

  async car() {
    await stage({ frozen: true });
    const id = await host.evaluate(([x, z]) => {
      const N = window.__GH_NET__, c = N.find('car').sort((a, b) => a.d - b.d)[0];
      return N.put(c.id, x, z) && c.id;
    }, [STAGE.x, STAGE.z - 2.5]);
    const at = (page) => info(page, 'car', id);
    /* cars far away are not reported until they are near: put it there for both */
    await until(guest, ([i, z]) => { const e = window.__GH_NET__.find('car').find((o) => o.id === i); return e && Math.abs(e.z - z) < 0.5; }, [id, STAGE.z - 2.5], 'the guest sees the car');
    const enter = (page) => page.evaluate((i) => window.__GH_NET__.enterCar(i), id);
    check(await enter(guest), 'the guest gets in');
    await until(host, (i) => window.__GH_NET__.debug.peers[0].car === i, id, 'the host knows');
    await move(host, STAGE.x + 3, STAGE.z - 2.5);
    check(!(await enter(host)), 'the host cannot get into the same car');
    /* rolling exit */
    await guest.bringToFront();
    await guest.keyboard.down('w');
    await sleep(1600);
    await guest.keyboard.up('w');
    await guest.evaluate(() => window.__GH_NET__.exitCar());
    const left = await at(guest);
    let back = 0;
    for (let i = 0; i < 20; i++) { await sleep(60); back = Math.max(back, dist(left, await at(guest))); }
    check(dist(left, await at(host)) < 0.3, 'the car stands where the guest left it', dist(left, await at(host)));
    check(back < 0.3, 'and never jumps back on its screen', back);
    /* the other way round, and a guest who was not told in time */
    await move(host, left.x + 2, left.z);
    check(await enter(host), 'now the host takes it');
    await until(guest, (i) => window.__GH_NET__.find('car').find((o) => o.id === i).driver, id, 'the guest sees that it is taken');
    check(!(await enter(guest)), 'and cannot get in');
    await guest.evaluate((i) => { window.__GH_NET__.set(i, { netDriver: null }); window.__GH_NET__.enterCar(i); }, id);
    await until(guest, () => !window.__GH_NET__.car, null, 'one who got in at the same moment is put out', 4000);
    await host.evaluate(() => window.__GH_NET__.exitCar());
    await until(guest, (i) => !window.__GH_NET__.find('car').find((o) => o.id === i).driver, id, 'the car is free again');
  },

  async stall() {
    await stage({ frozen: true });
    const horse = await spawn('horse', STAGE.x + 3, STAGE.z - 5);
    await sleep(6000); /* until what stage() sent away is forgotten */
    const count = () => guest.evaluate(() => { const N = window.__GH_NET__; return N.entityIds.filter((i) => N.entity(i)?.seen).length; });
    const ids = () => guest.evaluate(() => window.__GH_NET__.entityIds.filter((i) => window.__GH_NET__.entity(i)?.seen).sort().join());
    await host.evaluate(() => { window.__HIDDEN__ = true; });
    await sleep(300 + LAG * 2); /* the last snapshots are still under way */
    const n = await count();
    const before = await ids();
    check(n > 8, 'the guest has a world around it', n);
    await sleep(7000);
    check((await count()) === n, 'seven seconds without the host change nothing', [n, await count()]);
    await host.evaluate(() => window.__show());
    let least = n;
    for (let i = 0; i < 25; i++) { await sleep(100); least = Math.min(least, await count()); }
    check(least >= n - 1, 'nor does its return', [n, least]);
    const kept = before.split(',').filter((i) => i);
    const now = new Set((await ids()).split(','));
    check(kept.filter((i) => !now.has(i)).length <= 1, 'the same animals, not new ones');
    /* what really goes away still does */
    await host.evaluate((i) => window.__GH_NET__.put(i, 2000, 2000), horse);
    await until(guest, (i) => !window.__GH_NET__.has(i), horse, 'an animal that leaves is forgotten', 9000);
    /* the guest's own tab in the background */
    await guest.evaluate(() => { window.__HIDDEN__ = true; });
    await until(host, () => window.__GH_NET__.remoteCount === 0, null, 'a silent guest is taken off the stage', 14000);
    await guest.evaluate(() => window.__show());
    const name = await until(host, (i) => window.__GH_NET__.name(i), guestId, 'it comes back');
    check(name === 'Gus', 'under its own name', name);
  },

  async slope() {
    /* a trail on a mountain, 20 to 70 m up, and its neighbours a few metres along it */
    const T = await host.evaluate(() => {
      const L = window.__GH_DEBUG__.mountains.land, D = L.massifs[0].routes[0];
      let best = null;
      for (let i = 8; i < D.length - 8; i++) {
        const y = L.heightAt(D[i][0], D[i][1]);
        if (y < 20 || y > 70) continue;
        let g = 0;
        for (let k = -4; k < 4; k++) g = Math.max(g, Math.abs(L.heightAt(D[i + k + 1][0], D[i + k + 1][1]) - L.heightAt(D[i + k][0], D[i + k][1])));
        if (!best || g < best.g) best = { g, i };
      }
      const at = (i) => ({ x: D[i][0], z: D[i][1], y: L.heightAt(D[i][0], D[i][1]) });
      /* the point of the trail nearest to `d` metres from the middle one, on one side */
      const o = at(best.i), step = (d, s) => { let i = best.i; while (i > 0 && i < D.length - 1 && Math.hypot(at(i).x - o.x, at(i).z - o.z) < d) i += s; return at(i); };
      return { o, near: step(2.2, 1), next: step(5, 1), back: step(7, -1) };
    });
    log('  on the trail at', JSON.stringify(T));
    const ground = (page, x, z) => page.evaluate(([a, b]) => window.__GH_DEBUG__.mountains.land.heightAt(a, b), [x, z]);
    /* a thing lies on the ground, in the same place, on both screens */
    const lies = async (kind, id, what) => {
      await sleep(900 + LAG * 2);
      for (const [n, page] of [['host', host], ['guest', guest]]) {
        const e = await info(page, kind, id);
        check(e && e.inScene && !e.held && Math.abs(e.y - await ground(page, e.x, e.z)) < 0.45 && e.y > 10, `${what} on the slope (${n})`, e && { y: e.y, ground: await ground(page, e.x, e.z) });
      }
      const [a, b] = [await info(host, kind, id), await info(guest, kind, id)];
      check(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 0.6, 'in one place');
    };
    const agree = async (what) => {
      /* somebody still sliding is in two places in two tabs */
      let d = 9, up = 9;
      for (let i = 0; i < 60 && (d > 0.5 || up > 0.5); i++) {
        await sleep(200);
        const [g, h] = await Promise.all([guest.evaluate(() => window.__GH_NET__.player), host.evaluate(() => window.__GH_NET__.remotes[0])]);
        d = Math.hypot(g.x - h.x, g.z - h.z); up = Math.abs(g.y - h.y);
      }
      check(d <= 0.5 && up <= 0.5, `${what}: both have the guest in one place`, { d, up });
    };
    const settle = async (o = {}) => {
      STAGE.x = T.o.x; STAGE.z = T.o.z;
      await stage({ hostX: 45, ...o });
      if (o.hostNear) await move(host, T.back.x, T.back.z);
      await agree('standing on the trail');
    };
    const put = (id, p) => host.evaluate(([i, x, z]) => window.__GH_NET__.put(i, x, z), [id, p.x, p.z]);
    try {
      /* carry, put down */
      await settle({ frozen: true, hostNear: true });
      const sheep = await spawn('sheep', T.near.x, T.near.z);
      await lies('sheep', sheep, 'a sheep stands');
      await act(guest, 'lift', sheep);
      await until(guest, (i) => window.__GH_NET__.me.holding === i, sheep, 'the guest lifts it');
      await until(host, (i) => window.__GH_NET__.find('sheep').find((o) => o.id === i).holder, sheep, 'the host sees it lifted');
      await sleep(150); /* it is put into the arms by the next frame */
      const arms = await host.evaluate((i) => {
        const N = window.__GH_NET__, e = N.find('sheep').find((o) => o.id === i), a = N.actors[0];
        return { d: Math.hypot(e.x - a.avatar.x, e.z - a.avatar.z), up: e.y - a.avatar.y };
      }, sheep);
      check(arms.d < 2 && arms.up > 0.5 && arms.up < 3, 'over the head of its carrier', arms);
      if (SHOTS) {
        await lookAt(host, T.o.x, T.o.z, Math.atan2(T.o.y - T.back.y, 7));
        await sleep(600);
        await shot(host, 'slope-carry-seen-by-host');
        await guest.bringToFront();
      }
      await press(guest, 'release');
      await until(host, (i) => !window.__GH_NET__.find('sheep').find((o) => o.id === i).held, sheep, 'and puts it down');
      await lies('sheep', sheep, 'it stands');
      /* meat: dropped by a kill, carried, eaten */
      await host.evaluate((i) => window.__GH_NET__.set(i, { hp: 1 }), sheep);
      await cmd('punch', { target: sheep, w: -1 });
      const meat = await until(host, () => window.__GH_NET__.find('meat', 80)[0], null, 'the guest fells the sheep');
      await until(guest, (i) => window.__GH_NET__.has(i), meat.id, 'and sees its meat');
      await lies('meat', meat.id, 'the meat lies');
      await guest.evaluate(() => window.__GH_NET__.hunger(4));
      await act(guest, 'eat', meat.id);
      await until(guest, () => window.__GH_NET__.me.hunger > 6, null, 'the guest eats it');
      check(!(await has(host, meat.id)), 'it is gone');

      /* mount, ride along the trail, dismount */
      await settle();
      const horse = await spawn('horse', T.near.x, T.near.z);
      await act(guest, 'mount', horse);
      await until(guest, (i) => window.__GH_NET__.me.ride === i, horse, 'the guest mounts on the trail');
      await guest.evaluate(([p, q, i]) => {
        const N = window.__GH_NET__;
        N.setYaw(i, Math.atan2(q.x - p.x, q.z - p.z));
      }, [T.near, T.next, horse]);
      const from = await actor();
      await guest.keyboard.down('w');
      let worst = 0; let sunk = 0;
      for (let k = 0; k < 6; k++) {
        await sleep(100);
        const v = await host.evaluate((i) => {
          const N = window.__GH_NET__, e = N.find('horse').find((o) => o.id === i), a = N.actors[0], L = window.__GH_DEBUG__.mountains.land;
          return { gap: Math.hypot(e.x - a.avatar.x, e.z - a.avatar.z), off: Math.abs(e.y - L.heightAt(e.x, e.z)) };
        }, horse);
        worst = Math.max(worst, v.gap); sunk = Math.max(sunk, v.off);
      }
      await guest.keyboard.up('w');
      check(dist(from, await actor()) > 2, 'and rides along it', dist(from, await actor()));
      check(worst < 0.05 && sunk < 0.9, 'rider and horse together, on the ground, at the host', { worst, sunk });
      await press(guest, 'dismount');
      await until(host, (i) => !window.__GH_NET__.find('horse').find((o) => o.id === i).ridden, horse, 'gets off');
      await host.evaluate(() => window.__GH_DEBUG__.freezeAI(true));
      await lies('horse', horse, 'the horse stays');
      await agree('after dismounting');

      /* an attack */
      await settle({ god: false });
      await host.evaluate((i) => window.__GH_NET__.heal(i), guestId);
      await until(guest, () => window.__GH_NET__.me.hp === 10, null, 'the guest is well');
      const armor = (await me(guest)).armor || 0;
      const tiger = await host.evaluate(() => {
        const N = window.__GH_NET__, before = new Set(N.entityIds);
        window.__GH_DEBUG__.spawn('tiger', 1);
        return N.find('tiger').find((q) => !before.has(q.id)).id;
      });
      await put(tiger, T.next);
      const hp = await until(guest, () => { const m = window.__GH_NET__.me; return m.hp < 10 && m.hp; }, null, 'a tiger gets the guest on the slope', 14000);
      check(Math.abs(hp - (10 - 5 * (1 - armor))) < 0.11, 'for 5', hp);
      await host.evaluate(() => window.__GH_DEBUG__.remove('*'));
      const bear = await host.evaluate(() => {
        const N = window.__GH_NET__, before = new Set(N.entityIds);
        window.__GH_DEBUG__.setDay(0.75);
        window.__GH_DEBUG__.spawn('bear', 1);
        return N.find('bear').find((q) => !before.has(q.id)).id;
      });
      await put(bear, T.next);
      /* judged by the damage: the message can be replaced at once by the one that announces the night */
      const seen = [];
      const watch = setInterval(() => {
        Promise.all([
          host.evaluate((i) => { const e = window.__GH_DEBUG__.creatures('bear').find((o) => o.id === i); return e && { state: e.state, x: e.x, y: e.y, z: e.z, spd: e.spd }; }, bear),
          guest.evaluate(() => { const m = window.__GH_NET__.me; return { hp: m.hp, toast: m.toast }; }), actor(),
        ]).then(([e, m, g]) => seen.push({ bear: e, me: m, at: g && [g.x, g.y, g.z].map((v) => +v.toFixed(1)) })).catch(() => {});
      }, 1000);
      try {
        await until(guest, (was) => window.__GH_NET__.me.hp < was - 0.5, hp, 'a bear throws the guest', 14000);
      } catch (e) {
        log('the bear never got there', JSON.stringify(seen));
        throw e;
      } finally { clearInterval(watch); }
      await host.evaluate(() => window.__GH_DEBUG__.freezeAI(true));
      await sleep(2500);
      await agree('where the guest came down');

      /* a tornado at the mountain */
      await settle({ frozen: true, hostX: 70 });
      await host.evaluate((i) => window.__GH_NET__.heal(i), guestId);
      const id = await host.evaluate(([x, z]) => window.__GH_NET__.tornadoAt(x, z), [T.next.x, T.next.z]);
      const up = await until(host, () => { const q = window.__GH_NET__.actors[0]; return q.tornado && q.twist > 9 && q; }, null, 'a tornado on the mountain takes the guest', 9000);
      const [a, b] = await Promise.all([host, guest].map((p) => p.evaluate((i) => window.__GH_NET__.tornadoes.find((t) => t.id === i), id)));
      check(a && b && dist(a, b) < 2.5 && Math.abs(a.y - b.y) < 2.5, 'it stands in one place, on the slope, on both screens', { a, b });
      /* height over the land right below, frame by frame while it spins them round: at
         15 m/s beside a cliff, a position and a height from two moments do not compare */
      const clear = (page, who) => page.evaluate(async (host) => {
        const N = window.__GH_NET__, L = window.__GH_DEBUG__.mountains.land, out = [];
        for (let i = 0; i < 40; i++) {
          await new Promise(requestAnimationFrame);
          const a = N.actors[0], q = host ? a && a.tornado && a.avatar : N.player;
          if (q) out.push(q.y - L.heightAt(q.x, q.z));
        }
        return { frames: out.length, lowest: Math.min(...out), highest: Math.max(...out) };
      }, who === 'host');
      const [overHost, overGuest] = await Promise.all([clear(host, 'host'), clear(guest, 'guest')]);
      check(overHost.frames > 5 && overHost.lowest > 1, 'the host sees the guest above the slope all the way round', overHost);
      check(overGuest.lowest > 1, 'and so does the guest', overGuest);
      await host.evaluate(() => window.__GH_NET__.stopTornado());
      await until(guest, () => !window.__GH_NET__.me.tornado, null, 'it lets go', 4000);
      await sleep(4000);
      check(((await me(guest)).state === 'dead') === (await actor()).dead, 'both agree on how that ended');
      if ((await me(guest)).state === 'play') await agree('after the landing');
    } finally {
      STAGE.x = 0; STAGE.z = 14;
      await guest.keyboard.up('w').catch(() => {});
    }
  },

  async leave() {
    await stage({ frozen: true });
    const sheep = await spawn('sheep', STAGE.x, STAGE.z - 2);
    await act(guest, 'lift', sheep);
    await until(guest, (i) => window.__GH_NET__.me.holding === i, sheep, 'the guest carries a sheep');
    await host.evaluate((i) => { window.__GH_NET__.gear(i, { k: 'rod' }); window.__GH_NET__.harm(i, 2); }, guestId);
    await sleep(300);
    const hp = (await actor()).hp;
    log('  reloading the guest');
    await guest.reload({ waitUntil: 'domcontentloaded' });
    await until(host, (i) => { const e = window.__GH_NET__.find('sheep').find((o) => o.id === i); return e && !e.held && e.inScene; }, sheep, 'a lost connection drops the sheep', 30000).catch(async (e) => {
      /* the guest page is reloading: the diagnostics above need it */
      throw e;
    });
    await joined();
    await until(guest, () => window.__GH_NET__.me.rod, null, 'back in the room, the guest has its rod again');
    check(Math.abs((await me(guest)).hp - hp) < 0.11, 'and its wounds', { was: hp, now: (await me(guest)).hp });
    await until(guest, (i) => { const e = window.__GH_NET__.find('sheep').find((o) => o.id === i); return e && !e.held; }, sheep, 'the sheep stands there for both');
    await move(host, STAGE.x + 6, STAGE.z);
    await move(guest, STAGE.x, STAGE.z);
    const horse = await spawn('horse', STAGE.x, STAGE.z - 2.5);
    await act(guest, 'mount', horse);
    await until(guest, (i) => window.__GH_NET__.me.ride === i, horse, 'the guest rides');
    await host.bringToFront();
    await guest.close();
    const t = Date.now();
    const end = t + 20000;
    let free = false;
    while (!free && Date.now() < end) {
      await sleep(150);
      free = await host.evaluate((i) => { const N = window.__GH_NET__, e = N.find('horse').find((o) => o.id === i); return e && !e.ridden && !e.rb; }, horse);
    }
    check(free, `the horse is free ${((Date.now() - t) / 1000).toFixed(1)} s after the guest is gone`);
    await act(host, 'mount', horse);
    check((await me(host)).ride === horse, 'and the host can ride it');
  },
};

async function main() {
  const names = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  const run = names.length ? names : Object.keys(SCENARIOS);
  for (const n of run) if (!SCENARIOS[n]) throw new Error(`unknown scenario ${n}; there are: ${Object.keys(SCENARIOS).join(' ')}`);
  let failed = 0;
  try {
    await setup();
    for (const n of run) {
      const t = Date.now();
      log('---', n);
      const e0 = errors.length;
      try {
        await SCENARIOS[n]();
        if (errors.length > e0) throw new Error('page errors: ' + errors.slice(e0).join(' | '));
        log('PASS', n, `(${((Date.now() - t) / 1000).toFixed(1)} s)`);
      } catch (err) {
        failed++;
        log('FAIL', n, err.message);
        process.exitCode = 1;
        for (const k of ['w', 'a', 's', 'd']) await guest.keyboard.up(k).catch(() => {});
        for (const pg of [host, guest]) await pg.evaluate(() => window.__show()).catch(() => {});
        await host.evaluate(() => window.__GH_NET__.stopTornado()).catch(() => {});
        await host.evaluate(() => window.__GH_NET__.liftAll(false)).catch(() => {});
      }
    }
  } finally {
    if (browser) await Promise.race([browser.close().catch(() => {}), sleep(8000)]);
  }
  log(failed ? `${failed} of ${run.length} scenarios failed` : `all ${run.length} scenarios passed`);
}
main()
  .catch((err) => { console.error('[guests] FAIL', err && err.stack ? err.stack : err); process.exitCode = 1; })
  .finally(() => process.exit(process.exitCode || 0));
