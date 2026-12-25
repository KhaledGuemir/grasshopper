/* Browser integration test for the co-op vertical slice.
 *
 * Uses the installed Chrome (playwright-core, no bundled browser) against the
 * local Next dev server. Run with:
 *   node tests/browser.mjs
 * while `npm run dev` is running on :3000.
 *
 *   GAME_URL=http://localhost:3106/   another server
 *   GAME_GPU=1 / GAME_GPU=0           real GPU / SwiftShader. The GPU is the
 *                                     default on macOS: both tabs then run at
 *                                     the display rate, which the smoothness
 *                                     section needs. Two SwiftShader tabs get
 *                                     about one frame a second; that section
 *                                     is then skipped, and says so.
 *   GAME_ALLOW_RELAY=1                accept the HTTP relay fallback instead of
 *                                     failing when WebRTC does not connect
 *   GAME_RAW_SNAPSHOTS=1              negative control: the guest draws
 *                                     snapshots raw, as it did before
 *                                     interpolation. On the GPU the
 *                                     smoothness section must then FAIL.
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
const ALLOW_RELAY = process.env.GAME_ALLOW_RELAY === '1';
const RAW = process.env.GAME_RAW_SNAPSHOTS === '1';

function log(...args) {
  console.log('[browser]', ...args);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* Record, once per animation frame of `page`, where every snapshot animal and
 * the first remote avatar are DRAWN (the scene-graph position after the game's
 * own frame), plus the mode of their interpolation track. */
async function sampleMotion(page, ms, types = ['cow', 'bull', 'pet', 'person']) {
  return page.evaluate(({ ms, types }) => new Promise((resolve) => {
    const N = window.__GH_NET__;
    const rows = new Map();
    const pick = () => N.entityIds.filter((id) => {
      const e = N.entity(id);
      return e && types.includes(e.type);
    });
    let ids = pick();
    const t0 = performance.now();
    let last = t0;
    let rescan = t0;
    const frames = [];
    const avatar = [];
    function tick(now) {
      frames.push(now - last);
      last = now;
      if (now - rescan > 1000) {
        rescan = now;
        ids = pick();
      }
      for (const id of ids) {
        const e = N.entity(id);
        if (!e) continue;
        let r = rows.get(id);
        if (!r) rows.set(id, (r = { id, type: e.type, kind: e.kind, s: [] }));
        r.s.push([now, e.x, e.y, e.z, e.legX, e.mode]);
      }
      const rm = N.remotes[0];
      if (rm) avatar.push([now, rm.rx, rm.ry, rm.rz, rm.legX, rm.mode]);
      if (now - t0 < ms) requestAnimationFrame(tick);
      else resolve({ frames, rows: Array.from(rows.values()), avatar });
    }
    requestAnimationFrame(tick);
  }), { ms, types });
}

/* Judge the shape of one recorded path. Only frames in the middle of a move
 * count (it was moving for 150 ms before and after), so a cow that stops to
 * graze is not mistaken for a stutter.
 *   plateau  frames in which the thing did not move at all
 *   big      frames in which it moved more than twice its own speed x frame time
 *   fed*     the same, restricted to frames in which the guest had a snapshot
 *            on either side of what it was drawing (track mode INTERP) */
function judgeMotion(s, minSpeed = 0.3, half = 150) {
  const out = { moving: 0, plateau: 0, big: 0, fed: 0, fedPlateau: 0, fedBig: 0, longestPlateauMs: 0, legSwing: 0 };
  const step = (k) => Math.hypot(s[k][1] - s[k - 1][1], s[k][3] - s[k - 1][3]);
  let run = 0;
  let legMin = Infinity;
  let legMax = -Infinity;
  for (let i = 1; i < s.length; i++) {
    const dt = (s[i][0] - s[i - 1][0]) / 1000;
    if (!(dt > 0)) continue;
    let a = i;
    let b = i;
    while (a > 0 && s[i][0] - s[a][0] < half) a--;
    while (b < s.length - 1 && s[b][0] - s[i][0] < half) b++;
    if (s[i][0] - s[a][0] < half || s[b][0] - s[i][0] < half) continue;
    let before = 0;
    let after = 0;
    for (let k = a + 1; k <= i; k++) before += step(k);
    for (let k = i + 1; k <= b; k++) after += step(k);
    const vBefore = before / ((s[i][0] - s[a][0]) / 1000);
    const vAfter = after / ((s[b][0] - s[i][0]) / 1000);
    if (vBefore < minSpeed || vAfter < minSpeed) {
      run = 0;
      continue;
    }
    const v = (before + after) / ((s[b][0] - s[a][0]) / 1000);
    const d = step(i);
    const still = d < 1e-6;
    const jump = d > v * dt * 2 && d > 0.01;
    out.moving++;
    if (s[i][4] != null) {
      legMin = Math.min(legMin, s[i][4]);
      legMax = Math.max(legMax, s[i][4]);
    }
    if (still) {
      out.plateau++;
      run += dt * 1000;
      out.longestPlateauMs = Math.max(out.longestPlateauMs, run);
    } else run = 0;
    if (jump) out.big++;
    if (s[i][5] === 1 && s[i - 1][5] === 1) {
      out.fed++;
      if (still) out.fedPlateau++;
      if (jump) out.fedBig++;
    }
  }
  if (Number.isFinite(legMin)) out.legSwing = legMax - legMin;
  return out;
}

function frameStats(frames) {
  const a = frames.slice(1).sort((x, y) => x - y);
  if (!a.length) return { n: 0, avg: 0, p95: 0 };
  return {
    n: a.length,
    avg: +(a.reduce((p, c) => p + c, 0) / a.length).toFixed(1),
    p95: +a[Math.floor(a.length * 0.95)].toFixed(1),
  };
}

async function waitForNet(page, predicate, timeout = 30000) {
  await page.waitForFunction(predicate, null, { timeout });
}

async function main() {
  let browser = null;
  try {
    browser = await chromium.launch({
      executablePath: CHROME,
      headless: true,
      args: GPU
        ? [
            '--no-sandbox',
            '--disable-dev-shm-usage',
            '--headless=new',
            '--enable-gpu',
            '--ignore-gpu-blocklist',
            '--use-angle=' + (process.platform === 'darwin' ? 'metal' : 'default'),
          ]
        : [
            '--no-sandbox',
            '--disable-dev-shm-usage',
            '--enable-unsafe-swiftshader',
            '--use-angle=swiftshader',
          ],
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  /* A slow link on demand: window.__LAG__ = {ms, jitter} delays every packet on
   * the unordered state channel by ms +/- jitter one way (so they overtake each
   * other too), in the real WebRTC path and without touching the game's code. */
  await context.addInitScript(() => {
    if (typeof RTCDataChannel === 'undefined') return;
    /* Both tabs run on this machine, so let them meet on loopback: point every
     * host candidate at 127.0.0.1. Otherwise mDNS names a headless browser
     * cannot resolve, or a VPN that swallows packets to our own address, push
     * the pair onto the HTTP relay and WebRTC is never tested. */
    const setRemote = RTCPeerConnection.prototype.setRemoteDescription;
    RTCPeerConnection.prototype.setRemoteDescription = function (d) {
      if (!d || !d.sdp) return setRemote.call(this, d);
      const sdp = d.sdp.replace(/(a=candidate:\S+ \d+ udp \d+ )\S+( \d+ typ host)/gi, '$1127.0.0.1$2');
      return setRemote.call(this, { type: d.type, sdp });
    };
    const send = RTCDataChannel.prototype.send;
    window.__LAGGED__ = 0;
    RTCDataChannel.prototype.send = function (data) {
      const lag = window.__LAG__;
      if (!lag || this.label !== 'state') return send.call(this, data);
      window.__LAGGED__++;
      setTimeout(() => {
        if (this.readyState === 'open') send.call(this, data);
      }, Math.max(0, lag.ms + (Math.random() * 2 - 1) * lag.jitter));
    };
  });
  const host = await context.newPage();
  const client = await context.newPage();

  const errors = [];
  for (const [name, page] of [
    ['host', host],
    ['client', client],
  ]) {
    page.on('pageerror', (err) => {
      errors.push(`${name}: ${err.message}`);
      console.log('[browser]', name, 'pageerror', err.message);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'warning' && msg.text().includes('[net]')) {
        console.log('[browser]', name, 'net warning', msg.text());
      }
      if (msg.type() === 'error' && !msg.text().includes('Failed to load resource')) {
        errors.push(`${name} console: ${msg.text()}`);
        console.log('[browser]', name, 'console error', msg.text());
      }
    });
  }

  log('opening host page');
  await host.goto(URL, { waitUntil: 'domcontentloaded' });
  await host.waitForSelector('#menu:not([hidden])', { timeout: 60000 });
  await host.click('.genderBtn[data-gender="female"]');
  const pickedGender = await host.evaluate(() => ({
    pressed: document.querySelector('.genderBtn[data-gender="female"]')?.getAttribute('aria-pressed'),
    stored: localStorage.getItem('grasshopperGender'),
    deathMenu: !!document.getElementById('deathMenu'),
  }));
  log('avatar picker', JSON.stringify(pickedGender));
  if (pickedGender.pressed !== 'true' || pickedGender.stored !== 'female') {
    throw new Error('avatar picker did not persist the selection');
  }
  if (!pickedGender.deathMenu) throw new Error('respawn menu is missing');
  await host.fill('#mpName', 'HostTest');
  log('creating room');
  await Promise.all([
    host.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 60000 }),
    host.click('#mpHost'),
  ]);
  await host.waitForSelector('#hud:not([hidden])', { timeout: 120000 });
  await host.waitForFunction(() => window.__GH_NET__?.role === 'host' && !!window.__GH_NET__.room, null, {
    timeout: 30000,
  });
  const room = await host.evaluate(() => window.__GH_NET__.room);
  const hostChecksum = await host.evaluate(() => window.__GH_NET__.checksum);
  log('room', room, 'host checksum', hostChecksum);

  log('checking third-person toggle');
  await host.keyboard.press('F3');
  await host.waitForFunction(() => window.__GH_NET__?.thirdPerson === true, null, { timeout: 10000 });
  const third = await host.evaluate(() => ({
    thirdPerson: window.__GH_NET__.thirdPerson,
    avatarVisible: window.__GH_NET__.avatarVisible,
    gender: window.__GH_NET__.gender,
  }));
  log('third person', JSON.stringify(third));
  if (!third.avatarVisible || third.gender !== 'female') throw new Error('third-person avatar not visible');
  await host.keyboard.press('F3');
  await host.waitForFunction(() => window.__GH_NET__?.thirdPerson === false, null, { timeout: 10000 });

  log('checking invite link and QR');
  await host.keyboard.press('i');
  await host.waitForSelector('#invitePanel:not([hidden])', { timeout: 10000 });
  const invite = await host.evaluate(() => ({
    code: document.getElementById('inviteCode')?.textContent,
    link: document.getElementById('inviteLink')?.value,
    qrBytes: document.getElementById('inviteQr')?.toDataURL?.().length || 0,
  }));
  log('invite', JSON.stringify(invite));
  if (invite.code !== room) throw new Error('invite code does not match room');
  if (!invite.link.includes('?join=' + room)) throw new Error('invite link is missing the room code');
  if (invite.qrBytes < 1000) throw new Error('invite QR code was not rendered');

  const guest = await context.newPage();
  await guest.goto(invite.link, { waitUntil: 'domcontentloaded' });
  await guest.waitForSelector('#menu:not([hidden])', { timeout: 60000 });
  await guest.waitForFunction((code) => document.getElementById('mpCode')?.value === code, room, {
    timeout: 10000,
  });
  log('invite link prefilled the join code');
  await guest.close();
  await host.bringToFront();
  await host.keyboard.press('Escape');
  await host.waitForFunction(() => document.getElementById('invitePanel')?.hidden === true, null, {
    timeout: 10000,
  });

  log('opening client page');
  /* background tabs are throttled; wake the client before waiting for its menu */
  await client.bringToFront();
  await client.goto(URL, { waitUntil: 'domcontentloaded' });
  await client.waitForSelector('#menu:not([hidden])', { timeout: 60000 });
  await client.waitForSelector('#mpName', { state: 'visible', timeout: 60000 });
  await client.bringToFront();
  /* give the guest a different avatar so gender sync can be verified */
  await client.evaluate(() => document.querySelector('.genderBtn[data-gender="male"]')?.click());
  await client.waitForTimeout(150);
  const guestPicked = await client.evaluate(() => ({
    pressed: document.querySelector('.genderBtn[data-gender="male"]')?.getAttribute('aria-pressed'),
    stored: localStorage.getItem('grasshopperGender'),
    gender: window.__GH_NET__?.gender,
  }));
  log('client avatar picker', JSON.stringify(guestPicked));
  if (guestPicked.pressed !== 'true' || guestPicked.stored !== 'male' || guestPicked.gender !== 'male') {
    throw new Error('client avatar picker did not persist the male selection');
  }
  /* React controlled inputs: set the native value then dispatch input so the
   * component state updates. This avoids actionability flakiness in a second
   * software-rendered WebGL tab. */
  await client.evaluate(({ name, code }) => {
    const setValue = (el, value) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    setValue(document.getElementById('mpName'), name);
    setValue(document.getElementById('mpCode'), code);
  }, { name: 'ClientTest', code: room });
  await client.waitForTimeout(200);
  log('joining room');
  await client.evaluate(() => document.getElementById('mpJoin').click());
  /* the reload into the room builds the whole world again: on a busy machine
   * with SwiftShader its load event alone can take longer than a minute */
  await client.waitForURL(/\?mp=1/, { timeout: 180000, waitUntil: 'domcontentloaded' });
  /* The host must be the visible tab for its rAF loop to keep simulating and
   * sending snapshots; a background host is a documented limitation. */
  await host.bringToFront();
  try {
    await client.waitForFunction(() => {
      const hud = document.getElementById('hud');
      return !!hud && !hud.hidden;
    }, null, { timeout: 120000 });
  } catch (err) {
    const diag = await client.evaluate(() => ({
      hud: !document.getElementById('hud').hidden,
      state: window.__GH_NET__?.state,
      welcome: window.__GH_NET__?.welcome,
      recent: window.__GH_NET__?.recent,
      counters: window.__GH_NET__?.counters,
      netLost: !document.getElementById('netLost').hidden,
      netLostMsg: document.getElementById('netLostMsg')?.textContent,
      debug: window.__GH_NET__?.debug,
      errorText: document.getElementById('mpStatus')?.textContent,
    }));
    const hdiag = await host.evaluate(() => ({
      remotes: window.__GH_NET__?.remoteCount,
      counters: window.__GH_NET__?.counters,
      debug: window.__GH_NET__?.debug,
      recent: window.__GH_NET__?.recent,
    }));
    log('HUD timeout client', JSON.stringify(diag));
    log('HUD timeout host', JSON.stringify(hdiag));
    throw err;
  }

  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 2500));
    const h = await host.evaluate(() => ({ net: window.__GH_NET__?.debug, connected: window.__GH_NET__?.connected, remotes: window.__GH_NET__?.remoteCount }));
    const c = await client.evaluate(() => ({ net: window.__GH_NET__?.debug, connected: window.__GH_NET__?.connected, remotes: window.__GH_NET__?.remoteCount }));
    log('probe', i, 'host', JSON.stringify(h), 'client', JSON.stringify(c));
    if (h.connected && c.connected && h.remotes >= 1 && c.remotes >= 1) break;
  }

  await waitForNet(host, () => window.__GH_NET__?.connected === true && window.__GH_NET__.remoteCount >= 1, 45000);
  await waitForNet(
    client,
    () => window.__GH_NET__?.connected === true && window.__GH_NET__.remoteCount >= 1,
    45000
  );

  const transport = async () => {
    const d = await host.evaluate(() => window.__GH_NET__.debug.peers[0]);
    return d && d.relay ? 'relay' : `webrtc (${d && d.pc}, state channel ${d && d.state})`;
  };
  const via = await transport();
  log('transport', via);
  if (via === 'relay' && !ALLOW_RELAY) throw new Error('the peers fell back to the HTTP relay; WebRTC was not tested');

  const hostState = await host.evaluate(() => ({
    role: window.__GH_NET__.role,
    room: window.__GH_NET__.room,
    checksum: window.__GH_NET__.checksum,
    remotes: window.__GH_NET__.remotes,
    entities: window.__GH_NET__.entityCount,
  }));
  const clientState = await client.evaluate(() => ({
    role: window.__GH_NET__.role,
    room: window.__GH_NET__.room,
    checksum: window.__GH_NET__.checksum,
    remotes: window.__GH_NET__.remotes,
    entities: window.__GH_NET__.entityCount,
  }));
  log('host state', JSON.stringify(hostState));
  log('client state', JSON.stringify(clientState));

  if (hostState.checksum !== clientState.checksum) {
    throw new Error(`world checksum mismatch: ${hostState.checksum} vs ${clientState.checksum}`);
  }
  if (hostState.remotes.length < 1) throw new Error('host has no remote player');
  if (clientState.remotes.length < 1) throw new Error('client has no host avatar');

  /* world layout: a deck on every river (the highland river crosses its town),
     and two cities per biome */
  const world = await host.evaluate(() => window.__GH_NET__.world);
  const clientWorld = await client.evaluate(() => window.__GH_NET__.world);
  log('world layout', JSON.stringify({
    bridges: world.bridges.length,
    biomeCities: world.biomeCities.length,
    villages: world.villages.length,
  }));
  if (JSON.stringify(world) !== JSON.stringify(clientWorld)) {
    throw new Error('host and client generated different world layouts');
  }
  if (world.bridges.length !== 12) throw new Error(`expected 12 bridges, found ${world.bridges.length}`);
  if (world.homeCities.length !== 6) throw new Error(`expected 6 home cities, found ${world.homeCities.length}`);
  if (world.biomeCities.length !== 15) throw new Error(`expected 15 biome cities, found ${world.biomeCities.length}`);
  if (world.villages.length !== 21) throw new Error(`expected 21 cities, found ${world.villages.length}`);
  /* cars belong to the towns: every parked car must be inside a city radius */
  if (!Array.isArray(world.cars) || world.cars.length < 21) {
    throw new Error(`expected city cars, found ${world.cars ? world.cars.length : 'none'}`);
  }
  for (const car of world.cars) {
    const inside = world.citySpots.some(
      (city) => Math.hypot(car.x - city.x, car.z - city.z) <= city.radius
    );
    if (!inside) throw new Error(`car ${car.id || car.kind} was placed outside every city`);
  }
  const segDist = (pts, x, z) => {
    let best = Infinity;
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, az] = pts[i];
      const [bx, bz] = pts[i + 1];
      const dx = bx - ax;
      const dz = bz - az;
      const l2 = dx * dx + dz * dz || 1;
      let t = ((x - ax) * dx + (z - az) * dz) / l2;
      t = Math.max(0, Math.min(1, t));
      best = Math.min(best, Math.hypot(x - (ax + dx * t), z - (az + dz * t)));
    }
    return best;
  };
  for (const b of world.bridges) {
    const hit = world.rivers
      .map((river) => ({ river, d: segDist(river.pts, b.x, b.z) }))
      .sort((a, c) => a.d - c.d)[0];
    if (hit.d > hit.river.w / 2 + 2) {
      throw new Error(`bridge at ${b.x},${b.z} is not on a river (${hit.d.toFixed(1)})`);
    }
    if (b.len < hit.river.w + 10) throw new Error('bridge is too short for its river');
    const city = [...world.homeCities, ...world.biomeCities]
      .map((c) => ({ c, d: Math.hypot(c.x - b.x, c.z - b.z) }))
      .sort((a, c) => a.d - c.d)[0];
    if (city.d > 350) {
      throw new Error(`bridge at ${b.x},${b.z} is ${city.d.toFixed(1)} from the nearest city`);
    }
  }
  const biomeRivers = world.rivers.filter((r) => r.biome);
  const riverCounts = { desert: 2, snow: 2, savanna: 3 };
  if (biomeRivers.length !== 7) throw new Error(`expected 7 biome rivers, found ${biomeRivers.length}`);
  /* every deck is dry, even where a river starts inside a lake */
  const deckProbes = await host.evaluate(() => window.__GH_NET__.world.bridges.map((b) => ({
    b,
    p: window.__GH_NET__.probeBridge(b.x, b.z),
  })));
  for (const { b, p } of deckProbes) {
    if (!p.onDeck || p.water) {
      throw new Error(`bridge at ${b.x},${b.z} is not solid dry ground: ${JSON.stringify(p)}`);
    }
  }
  for (const name of ['desert', 'snow', 'savanna']) {
    const B = world.biomes[name];
    const cities = world.biomeCities.filter((c) => c.biome === name);
    if (cities.length !== 5) throw new Error(`expected 5 ${name} cities, found ${cities.length}`);
    for (const c of cities) {
      if (Math.hypot(c.x - B.x, c.z - B.z) > B.r - 60) {
        throw new Error(`${name} city at ${c.x},${c.z} is outside its island`);
      }
    }
    const villages = world.villages.filter((v) => v.biome === name);
    if (villages.length !== 5) throw new Error(`expected 5 ${name} towns, found ${villages.length}`);
    const rivers = biomeRivers.filter((r) => r.biome === name);
    if (rivers.length !== riverCounts[name]) {
      throw new Error(`expected ${riverCounts[name]} ${name} rivers, found ${rivers.length}`);
    }
    for (const river of rivers) {
      const deck = world.bridges.some((b) => segDist(river.pts, b.x, b.z) <= river.w / 2 + 2);
      if (!deck) throw new Error(`${name} river has no bridge`);
    }
  }

  /* each player's chosen gender must be what the other device sees */
  await host.bringToFront();
  await host.waitForFunction(
    () => window.__GH_NET__?.remotes[0]?.g === 'male' &&
      window.__GH_NET__.remotes[0]?.avatarGender === 'male',
    null,
    { timeout: 20000 }
  );
  await client.bringToFront();
  await client.waitForFunction(
    () => window.__GH_NET__?.remotes[0]?.g === 'female' &&
      window.__GH_NET__.remotes[0]?.avatarGender === 'female',
    null,
    { timeout: 20000 }
  );
  await host.bringToFront();
  const hostSeesGuest = await host.evaluate(() => window.__GH_NET__.remotes[0]);
  const guestSeesHost = await client.evaluate(() => window.__GH_NET__.remotes[0]);
  log('gender sync host sees', JSON.stringify(hostSeesGuest), 'client sees', JSON.stringify(guestSeesHost));
  if (hostSeesGuest.g !== 'male' || hostSeesGuest.avatarGender !== 'male') {
    throw new Error(`host does not see the guest as male: ${JSON.stringify(hostSeesGuest)}`);
  }
  if (guestSeesHost.g !== 'female' || guestSeesHost.avatarGender !== 'female') {
    throw new Error(`client does not see the host as female: ${JSON.stringify(guestSeesHost)}`);
  }

  /* the host owns the day/night clock */
  const firstDay = await Promise.all([
    host.evaluate(() => window.__GH_NET__.dayT),
    client.evaluate(() => window.__GH_NET__.dayT),
  ]);
  await host.waitForTimeout(1500);
  const secondDay = await Promise.all([
    host.evaluate(() => window.__GH_NET__.dayT),
    client.evaluate(() => window.__GH_NET__.dayT),
  ]);
  const dayDiff = [Math.abs(firstDay[0] - firstDay[1]), Math.abs(secondDay[0] - secondDay[1])];
  log('day sync', JSON.stringify({ host: secondDay[0], client: secondDay[1], diff: dayDiff }));
  if (dayDiff[0] > 0.02 || dayDiff[1] > 0.02) throw new Error(`day/night is out of sync: ${JSON.stringify(dayDiff)}`);

  /* Simulate input through the same client→host path the keyboard uses. The
   * guest normally reports its own position and the host only checks it; an
   * input WITHOUT a position must still move the player, by the host replaying
   * the keys (the fallback). Silence the guest's own input messages so only
   * the scripted ones reach the host, whatever the guest's frame rate is. */
  await client.evaluate(() => window.__GH_NET__.setAutoInput(false));
  await host.waitForTimeout(400);
  const before = await host.evaluate(() => window.__GH_NET__.remotes[0]);
  await host.bringToFront();
  let animSample = null;
  let poseAmp = 0;
  for (let i = 0; i < 30; i++) {
    await client.evaluate(() => window.__GH_NET__.sendInput(0, 1));
    await host.waitForTimeout(150);
    const r = await host.evaluate(() => window.__GH_NET__.remotes[0]);
    poseAmp = Math.max(poseAmp, Math.abs(r.legX || 0), Math.abs(r.armX || 0));
    if (r.netSpeed > 1 && poseAmp > 0.01 && r.walkT > before.walkT + 0.1) {
      animSample = r;
      break;
    }
  }
  await client.evaluate(() => window.__GH_NET__.sendInput(0, 0));
  await host.waitForTimeout(700);

  const after = await host.evaluate(() => window.__GH_NET__.remotes[0]);
  const replayed = await host.evaluate(() => window.__GH_NET__.debug.peers[0]);
  if (replayed.reported) throw new Error('host should be replaying keys while the guest sends no position');
  await client.evaluate(() => window.__GH_NET__.setAutoInput(true));
  const moved = Math.hypot(after.x - before.x, after.z - before.z);
  log('remote moved', moved.toFixed(3), before, after);
  log('remote animation', JSON.stringify({ animSample, poseAmp }));
  if (!animSample || animSample.netSpeed < 1 || animSample.walkT < before.walkT + 0.1) {
    throw new Error(`host did not animate the moving remote player: ${JSON.stringify(animSample)}`);
  }
  if (poseAmp < 0.01) throw new Error('remote avatar limbs never moved');
  if (moved < 0.2) {
    const cdiag = await client.evaluate(() => ({
      keys: window.__GH_NET__?.keys,
      focus: window.__GH_NET__?.focus,
      state: window.__GH_NET__?.state,
      counters: window.__GH_NET__?.counters,
      recent: window.__GH_NET__?.recent,
      debug: window.__GH_NET__?.debug,
      wel: window.__GH_NET__?.welcome,
    }));
    log('movement diag', JSON.stringify(cdiag));
    throw new Error('host did not observe client movement');
  }

  /* the reverse direction: the host's avatar must animate on the client too */
  const guestBeforeMove = await client.evaluate(() => window.__GH_NET__.remotes[0]);
  await host.bringToFront();
  const hostStart = await host.evaluate(() => window.__GH_NET__.player);
  const hostWalkT0 = Date.now();
  await host.keyboard.down('w');
  await host.waitForTimeout(1200);
  /* Keep the host in front and its key held: it must keep simulating and
   * sending for the guest to see it walk. (The guest used to keep the last
   * speed it had computed when snapshots stopped, and walked the avatar on the
   * spot; it now draws from the interpolated motion, so a host that stalls is
   * drawn standing still.) tickRemotes drives the guest's avatar update even
   * when its own frames are slow. */
  let guestAnim = null;
  let guestPoseAmp = 0;
  for (let i = 0; i < 40; i++) {
    await host.waitForTimeout(250);
    const ticked = await client.evaluate(() => {
      let rows = [];
      for (let j = 0; j < 8; j++) rows = window.__GH_NET__.tickRemotes(0.05);
      return { rows, remote: window.__GH_NET__.remotes[0] };
    });
    guestAnim = ticked.remote;
    for (const row of ticked.rows) {
      guestPoseAmp = Math.max(guestPoseAmp, Math.abs(row.legX || 0), Math.abs(row.armX || 0));
    }
    if (guestAnim && guestPoseAmp > 0.01 && guestAnim.walkT > guestBeforeMove.walkT + 0.1) break;
  }
  await host.keyboard.up('w');
  const hostEnd = await host.evaluate(() => window.__GH_NET__.player);
  const hostWalked = Math.hypot(hostEnd.x - hostStart.x, hostEnd.z - hostStart.z);
  /* real metres per second: under SwiftShader the host simulates in slow motion */
  const hostSpeed = hostWalked / ((Date.now() - hostWalkT0) / 1000);
  log('host->guest animation', JSON.stringify({ hostWalked, hostSpeed: +hostSpeed.toFixed(2), guestBeforeMove, guestAnim, guestPoseAmp }));
  if (hostWalked < 0.2) throw new Error('host did not move for the animation test');
  /* the guest always has to see where the host went */
  await client.waitForFunction(
    (to) => {
      const r = window.__GH_NET__.remotes[0];
      return !!r && Math.hypot(r.x - to.x, r.z - to.z) < 0.6;
    },
    { x: hostEnd.x, z: hostEnd.z },
    { timeout: 30000 }
  );
  /* ... and to draw it walking. A host that crawls (a frame or two a second is
   * 5% of walking speed in real time) is rightly drawn almost standing, so the
   * walk cycle is only demanded when the host really covered ground. */
  if (hostSpeed >= 1) {
    if (!guestAnim || guestPoseAmp < 0.01 || guestAnim.walkT < guestBeforeMove.walkT + 0.1) {
      throw new Error(`client did not animate the host avatar: ${JSON.stringify(guestAnim)}`);
    }
  } else {
    log(`host moved at ${hostSpeed.toFixed(2)} m/s (slow-motion frames): walk animation on the guest not judged`);
  }

  /* ---- a guest's world is smooth: animals glide between snapshots ---- */
  /* Judging frames needs both tabs to draw at once. Software rendering manages
   * a frame or two a second per tab, far below the snapshot rate, so there is
   * nothing to judge: say so and skip, rather than pass or fail on noise. */
  const countFrames = (page) => page.evaluate(() => new Promise((resolve) => {
    let n = 0;
    const t0 = performance.now();
    const tick = (now) => {
      n++;
      if (now - t0 < 2000) requestAnimationFrame(tick);
      else resolve((n * 1000) / (now - t0));
    };
    requestAnimationFrame(tick);
    setTimeout(() => resolve((n * 1000) / 2500), 2500);
  }));
  const bothFps = await Promise.all([countFrames(host), countFrames(client)]);
  const canJudgeFrames = Math.min(bothFps[0], bothFps[1]) >= 20;
  log('frame rates with both tabs open', JSON.stringify({ host: +bothFps[0].toFixed(1), guest: +bothFps[1].toFixed(1), canJudgeFrames }));
  if (!canJudgeFrames) {
    log('SKIPPED: per-frame smoothness of animals on the guest (needs GAME_GPU=1 and a free GPU)');
  } else {
  log('checking that the guest draws animals smoothly');
  await host.bringToFront();
  await host.evaluate(() => {
    window.__GH_DEBUG__.god(true);
    window.__GH_DEBUG__.spawn('horse', 3);
    window.__GH_DEBUG__.spawn('cow', 3);
    window.__GH_DEBUG__.spawn('lizard', 6);
  });
  await client.bringToFront();
  await client.waitForFunction(
    () => window.__GH_NET__.debug.snap.tracks > 5 && window.__GH_NET__.debug.snap.applied > 20,
    null,
    { timeout: 60000 }
  );
  if (RAW) {
    log('NEGATIVE CONTROL: interpolation is off, the next checks are expected to fail');
    await client.evaluate(() => window.__GH_NET__.setInterp(false));
  }
  await sleep(2500);
  const smooth = { moving: 0, plateau: 0, big: 0, fed: 0, fedPlateau: 0, fedBig: 0, animals: 0, swinging: 0, longest: 0 };
  let motionFrames = null;
  let avatarMotion = null;
  for (let round = 0; round < 3 && (smooth.animals < 3 || smooth.fed < 60); round++) {
    await host.keyboard.down('w');
    /* SwiftShader manages a few frames a second: watch longer, expect fewer */
    const m = await sampleMotion(client, motionFrames && motionFrames.avg > 50 ? 9000 : 4000);
    await host.keyboard.up('w');
    motionFrames = frameStats(m.frames);
    avatarMotion = judgeMotion(m.avatar);
    const enough = Math.max(3, Math.min(15, Math.floor(m.frames.length / 16)));
    for (const row of m.rows) {
      const j = judgeMotion(row.s);
      if (j.moving < enough) continue;
      smooth.animals++;
      for (const k of ['moving', 'plateau', 'big', 'fed', 'fedPlateau', 'fedBig']) smooth[k] += j[k];
      smooth.longest = Math.max(smooth.longest, j.longestPlateauMs);
      if (j.legSwing > 0.05) smooth.swinging++;
    }
  }
  const snapDebug = await client.evaluate(() => window.__GH_NET__.debug.snap);
  log('guest frames', JSON.stringify(motionFrames), 'snapshots', JSON.stringify(snapDebug));
  log('animal motion on the guest', JSON.stringify(smooth));
  log('host avatar on the guest', JSON.stringify(avatarMotion));
  if (smooth.animals < 3) throw new Error(`only ${smooth.animals} animals moved while the guest was watching`);
  if (smooth.swinging < 1 && !RAW) throw new Error('no moving animal swung its legs on the guest');
  /* Between two snapshots every frame must move the animal, by about its own
   * speed x frame time. Drawing raw snapshots at 60 fps fails both: three frames
   * in four stand still (a 66 ms plateau), the fourth jumps four frames' worth. */
  if (!RAW) {
    if (smooth.fed < 60) throw new Error(`too few interpolated frames to judge (${smooth.fed})`);
    const fedPlateau = smooth.fedPlateau / smooth.fed;
    const fedBig = smooth.fedBig / smooth.fed;
    if (fedPlateau > 0.05) throw new Error(`animals stood still in ${(fedPlateau * 100).toFixed(1)}% of interpolated frames`);
    if (fedBig > 0.05) throw new Error(`animals jumped in ${(fedBig * 100).toFixed(1)}% of interpolated frames`);
  }
  /* The same over ALL frames, late snapshots included. That is only fair when
   * the link and the frame rate were decent, so say which it was. */
  const healthy = motionFrames.avg < 34 && snapDebug.hostInterval < 100 && snapDebug.jitter < 60;
  const allPlateau = smooth.plateau / smooth.moving;
  const allBig = smooth.big / smooth.moving;
  log('overall', JSON.stringify({ healthy, plateau: +allPlateau.toFixed(3), big: +allBig.toFixed(3), longestPlateauMs: +smooth.longest.toFixed(1) }));
  if (healthy) {
    if (allPlateau > 0.15) throw new Error(`animals stood still in ${(allPlateau * 100).toFixed(1)}% of frames on a healthy link`);
    if (allBig > 0.05) throw new Error(`animals jumped in ${(allBig * 100).toFixed(1)}% of frames on a healthy link`);
  } else {
    log('link or frame rate too poor for the all-frames check; skipped (interpolated frames were checked above)');
  }
  if (avatarMotion.fed >= 30 && avatarMotion.fedPlateau / avatarMotion.fed > 0.05) {
    throw new Error(`the host avatar stood still in ${avatarMotion.fedPlateau} of ${avatarMotion.fed} interpolated frames`);
  }
  }

  /* the numbers a debug overlay needs are there, whatever the frame rate */
  const overlay = await client.evaluate(() => window.__GH_NET__.debug.snap);
  for (const key of ['interval', 'hostInterval', 'jitter', 'delay', 'extrapolations']) {
    if (typeof overlay[key] !== 'number' || Number.isNaN(overlay[key])) {
      throw new Error(`debug.snap.${key} is missing: ${JSON.stringify(overlay)}`);
    }
  }
  if (overlay.interval <= 0 || overlay.hostInterval <= 0) throw new Error('snapshot interval was not measured');
  if (overlay.delay < 99 || overlay.delay > 401) {
    throw new Error(`interpolation delay ${overlay.delay} ms is outside 100-400 ms`);
  }
  if (!(overlay.applied > 0) || !(overlay.tracks > 0)) throw new Error('the guest is not drawing snapshot entities from tracks');

  /* ---- the guest owns its position; the host agrees, and checks it ---- */
  log('checking host/guest agreement on the guest position');
  const where = async () => {
    const [g, h] = await Promise.all([
      client.evaluate(() => window.__GH_NET__.player),
      host.evaluate(() => {
        const r = window.__GH_NET__.remotes[0];
        return { x: r.x, z: r.z };
      }),
    ]);
    return { g, h, err: Math.hypot(g.x - h.x, g.z - h.z) };
  };
  await client.bringToFront();
  /* a tab that draws once a second needs longer to do the same things */
  const slow = canJudgeFrames ? 1 : 5;
  const walkAndCompare = async (label, script) => {
    /* settle whatever the replay section above left behind */
    for (let i = 0; i < 60 && (await where()).err > 0.3; i++) await sleep(500);
    await sleep(500);
    const hostBefore = await host.evaluate(() => window.__GH_NET__.debug.peers[0]);
    const walkStart = await where();
    /* ten seconds of scripted walking: forward, strafe, sprint, sprint-jump, sideways, back */
    let walkErr = 0;
    for (const [keys, ms] of script || [
      [['w'], 2500],
      [['w', 'd'], 1500],
      [['w', 'Shift'], 2500],
      [['w', 'Shift', 'Space'], 600],
      [['a'], 1400],
      [['s'], 1500],
    ]) {
      for (const k of keys) await client.keyboard.down(k);
      const until = Date.now() + ms * slow;
      while (Date.now() < until) {
        await sleep(250);
        walkErr = Math.max(walkErr, (await where()).err);
      }
      for (const k of keys.slice().reverse()) await client.keyboard.up(k);
    }
    await sleep(1500 * slow);
    const walkEnd = await where();
    const hostAfter = await host.evaluate(() => window.__GH_NET__.debug.peers[0]);
    const walked = Math.hypot(walkEnd.g.x - walkStart.g.x, walkEnd.g.z - walkStart.g.z);
    log('guest walk, ' + label, JSON.stringify({
      walked: +walked.toFixed(2),
      endError: +walkEnd.err.toFixed(3),
      maxErrorWhileMoving: +walkErr.toFixed(2),
      reported: hostAfter.reported,
      corrections: hostAfter.corrections - hostBefore.corrections,
      clamps: hostAfter.clamps - hostBefore.clamps,
      inputInterval: hostAfter.inputInterval,
      inputJitter: hostAfter.inputJitter,
    }));
    if (walked < 2) throw new Error('the guest did not walk');
    if (!hostAfter.reported) throw new Error('the host is not using the guest-reported position');
    if (walkEnd.err > 0.5) {
      throw new Error(`host and guest disagree on the guest position by ${walkEnd.err.toFixed(2)} m after walking (${label})`);
    }
    if (hostAfter.clamps !== hostBefore.clamps || hostAfter.corrections !== hostBefore.corrections) {
      throw new Error(`honest walking was corrected by the host (${label}): ${JSON.stringify(hostAfter)}`);
    }
    if (typeof hostAfter.corrections !== 'number') throw new Error('host debug has no correction count');
    return hostAfter;
  };
  await walkAndCompare('clean link');
  /* the same ten seconds with 150 ms +/- 60 ms added in each direction */
  for (const page of [host, client]) {
    await page.evaluate(() => { window.__LAGGED__ = 0; window.__LAG__ = { ms: 150, jitter: 60 }; });
  }
  await sleep(1500 * slow);
  const hostAfter = await walkAndCompare('150 ms latency with jitter');
  const lagged = await Promise.all([host, client].map((page) => page.evaluate(() => window.__LAGGED__)));
  const lagSnap = await client.evaluate(() => window.__GH_NET__.debug.snap);
  log('delayed packets', JSON.stringify({ host: lagged[0], guest: lagged[1] }), 'snapshots', JSON.stringify(lagSnap));
  /* on the HTTP relay fallback nothing goes through the patched channel */
  if (via !== 'relay' && (!lagSnap || lagged[0] < 10 / slow || lagged[1] < 10 / slow)) throw new Error('the simulated latency was not in effect');
  for (const page of [host, client]) await page.evaluate(() => { window.__LAG__ = null; });
  await sleep(1500 * slow);

  /* a teleport hack: the guest claims to be 60 m away. The host must not follow. */
  log('checking that a teleport hack is clamped');
  const hackFrom = await where();
  await client.evaluate(() => {
    const p = window.__GH_NET__.player;
    window.__GH_DEBUG__.teleport(p.x + 60, p.z);
  });
  let hackMoved = 0;
  const hackT0 = Date.now();
  let hackDebug = null;
  for (let i = 0; i < 12 * slow; i++) {
    await sleep(250);
    const now = await where();
    hackMoved = Math.max(hackMoved, Math.hypot(now.h.x - hackFrom.h.x, now.h.z - hackFrom.h.z));
    hackDebug = await host.evaluate(() => window.__GH_NET__.debug.peers[0]);
    if (hackDebug.clamps > hostAfter.clamps && i >= 5) break;
  }
  log('teleport hack', JSON.stringify({ hostProxyMoved: +hackMoved.toFixed(2), clamps: hackDebug.clamps - hostAfter.clamps, worst: hackDebug.worst }));
  if (hackDebug.clamps <= hostAfter.clamps) throw new Error('the host accepted a 60 m teleport without clamping it');
  /* the proxy may walk toward the claim (5.8 m/s + 12 %) and spend its jitter
   * allowance (3.9 m), never more; slow tabs also bring a few seconds of silence */
  const hackLimit = 6.5 * ((Date.now() - hackT0) / 1000 + (slow > 1 ? 5 : 0.5)) + 4;
  if (hackMoved > hackLimit) throw new Error(`the host proxy followed the teleport for ${hackMoved.toFixed(1)} m`);
  /* put the guest back where the host has it; the two must agree again */
  const hostHas = (await where()).h;
  await client.evaluate((h) => window.__GH_DEBUG__.teleport(h.x, h.z), hostHas);
  await sleep(2500 * slow);
  const healed = await where();
  log('after the hack', JSON.stringify({ error: +healed.err.toFixed(3) }));
  if (healed.err > 0.5) throw new Error(`host and guest still disagree by ${healed.err.toFixed(2)} m after the hack was undone`);

  log('reloading client to test rejoin');
  await client.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  /* Give the host a moment to process the rejoin/relay hello, then bring the
   * client forward so its throttled background poll timer actually runs. */
  await host.bringToFront();
  await host.waitForTimeout(2000);
  await client.bringToFront();
  try {
    await client.waitForFunction(() => {
      const hud = document.getElementById('hud');
      return !!hud && !hud.hidden;
    }, null, { timeout: 120000 });
  } catch (err) {
    const diag = await client.evaluate(() => ({
      href: location.href,
      ready: document.readyState,
      hud: !document.getElementById('hud').hidden,
      menu: !!document.getElementById('menu') && !document.getElementById('menu').hidden,
      loading: !!document.getElementById('loadingMenu') && !document.getElementById('loadingMenu').hidden,
      state: window.__GH_NET__?.state,
      role: window.__GH_NET__?.role,
      connected: window.__GH_NET__?.connected,
      welcome: window.__GH_NET__?.welcome,
      checksum: window.__GH_NET__?.checksum,
      world: window.__GH_WORLD__ || null,
      counters: window.__GH_NET__?.counters,
      netLost: !document.getElementById('netLost').hidden,
      netLostMsg: document.getElementById('netLostMsg')?.textContent,
      debug: window.__GH_NET__?.debug,
      recent: window.__GH_NET__?.recent,
      self: window.__GH_NET__?.self,
      hostPeer: window.__GH_NET__?.hostPeer,
    }));
    const hdiag = await host.evaluate(() => ({
      remotes: window.__GH_NET__?.remoteCount,
      debug: window.__GH_NET__?.debug,
      counters: window.__GH_NET__?.counters,
      recent: window.__GH_NET__?.recent,
    }));
    log('rejoin timeout client', JSON.stringify(diag));
    log('rejoin timeout host', JSON.stringify(hdiag));
    throw err;
  }
  await waitForNet(
    client,
    () => window.__GH_NET__?.connected === true && window.__GH_NET__.remoteCount >= 1,
    45000
  );
  await host.bringToFront();
  await waitForNet(host, () => window.__GH_NET__?.remoteCount >= 1, 30000);
  log('client rejoined');
  /* A reload restarts the guest's input numbering and its clock. The host must
   * take the new positions right away, not wait for the old numbers to pass. */
  await client.bringToFront();
  const reportedAgain = Date.now();
  await waitForNet(host, () => window.__GH_NET__.debug.peers[0]?.reported === true, 30000);
  log('transport after the rejoin', await transport());
  log('host uses the rejoined guest position again after', Date.now() - reportedAgain, 'ms');
  await walkAndCompare('after the rejoin', [[['w'], 2500], [['d'], 1000]]);

  log('leaving the room from the client and checking peer cleanup');
  await client.bringToFront();
  await client.keyboard.press('i');
  await client.waitForSelector('#invitePanel:not([hidden])', { timeout: 10000 });
  await client.click('#inviteCloseRoom');
  await host.bringToFront();
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const h = await host.evaluate(() => ({
      remotes: window.__GH_NET__.remoteCount,
      connected: window.__GH_NET__.connected,
      debug: window.__GH_NET__.debug,
    }));
    log('cleanup probe', i, JSON.stringify(h));
    if (h.remotes === 0) break;
  }
  await host.waitForFunction(() => window.__GH_NET__.remoteCount === 0, null, { timeout: 15000 });
  if (errors.length) {
    log('page errors', errors);
    throw new Error(errors[0]);
  }

    log('PASS room=', room, 'checksum=', hostState.checksum, 'entityCount=', hostState.entities);
  } finally {
    /* With GAME_GPU=1 Chrome sometimes never acknowledges the close; the
     * verdict is already known, so do not let the shutdown hang the run. */
    if (browser) await Promise.race([browser.close().catch(() => {}), sleep(8000)]);
  }
}

main()
  .catch((err) => {
    console.error('[browser] FAIL', err && err.stack ? err.stack : err);
    process.exitCode = 1;
  })
  .finally(() => process.exit(process.exitCode || 0));
