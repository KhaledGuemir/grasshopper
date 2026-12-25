import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ENVELOPE,
  MOVE,
  clampJump,
  clampFall,
  createMoveCheck,
  maxJumpHeight,
  speedLimit,
} from '../lib/net/movecheck.js';

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const r2 = (v) => Math.round(v * 100) / 100;

/* A guest playing honestly: the same rules the game applies to the local
 * player (walk 5.8, sprint 9.5, swim x0.55, jump 7 against gravity 20), at
 * 60 fps with the odd slow frame, reporting its position 20 times a second
 * rounded to centimetres. Water is everything east of x = 60. */
function honestGuest(seed, seconds) {
  const r = rng(seed);
  const reports = [];
  let x = 0, z = 6, jy = 0, jv = 0, dir = r() * 6.283, sprint = false, moving = true;
  let think = 0, sendT = 0, seq = 0, wall = 0;
  while (wall < seconds * 1000) {
    /* most frames are 16.7 ms; some are slow, and the game clamps dt at 50 ms */
    const frameMs = r() < 0.03 ? 30 + r() * 170 : 1000 / 60;
    const dt = Math.min(frameMs / 1000, 0.05);
    wall += frameMs;
    think -= dt;
    if (think <= 0) {
      think = 0.3 + r() * 2.5;
      dir += (r() - 0.5) * 4;
      sprint = r() < 0.6;
      moving = r() < 0.9;
      if (r() < 0.3 && jy <= 0) jv = ENVELOPE.jumpV;
    }
    const swim = x > 60;
    const speed = (sprint ? ENVELOPE.sprint : ENVELOPE.walk) * (swim ? ENVELOPE.swim : 1);
    if (moving) {
      x += Math.sin(dir) * speed * dt;
      z += Math.cos(dir) * speed * dt;
    }
    if (Math.hypot(x, z) > 120) dir = Math.atan2(-x, -z);
    jv -= ENVELOPE.gravity * dt;
    jy += jv * dt;
    if (jy <= 0) { jy = 0; jv = 0; }
    sendT -= dt;
    if (sendT <= 0) {
      sendT = 0.05;
      reports.push({ seq: ++seq, sent: wall, x: r2(x), z: r2(z), jy: r2(jy), sprint, swim });
    }
  }
  return reports;
}

/* Deliver reports through a link with latency, jitter, loss and reordering to
 * a host that only looks at its inbox once per frame (and stalls now and then),
 * then feed them to the checker exactly as the host does. */
function deliver(reports, { seed, latency, jitter, loss = 0, spikes = false, hostFrame = 1000 / 60, burst = 0 }) {
  const r = rng(seed * 7919 + 1);
  const inbox = [];
  let spikeUntil = -1;
  for (const rep of reports) {
    if (r() < loss) continue;
    if (spikes && r() < 0.004) spikeUntil = rep.sent + 600;
    let at = rep.sent + latency + (r() * 2 - 1) * jitter + (rep.sent < spikeUntil ? 350 : 0);
    if (burst) at = Math.ceil(at / burst) * burst; /* HTTP relay: handed over in batches */
    at = Math.ceil(at / hostFrame) * hostFrame;
    if (r() < 0.01) at += 120; /* the host hitched */
    inbox.push({ at, rep });
  }
  inbox.sort((a, b) => a.at - b.at || a.rep.seq - b.rep.seq);
  const mc = createMoveCheck();
  let lastSeq = 0, last = null, accepted = 0;
  for (const { at, rep } of inbox) {
    if (rep.seq < lastSeq) continue; /* the host drops inputs older than the last */
    lastSeq = rep.seq;
    const code = mc.report(at, rep.x, rep.z, speedLimit(rep));
    if (code === MOVE.ACCEPT) accepted++;
    last = rep;
  }
  return { mc, last, accepted, delivered: inbox.length };
}

test('the envelope matches the movement rules of the game', () => {
  assert.equal(speedLimit({}), 5.8);
  assert.equal(speedLimit({ sprint: true }), 9.5);
  assert.ok(Math.abs(speedLimit({ sprint: true, swim: true }) - 9.5 * 0.55) < 1e-12);
  assert.ok(Math.abs(speedLimit({ swim: true }) - 5.8 * 0.55) < 1e-12);
  assert.equal(speedLimit({ ride: true }), ENVELOPE.ride);
  assert.equal(speedLimit({ car: true, sprint: true }), ENVELOPE.car);
  assert.equal(speedLimit(null), 5.8);
  /* v^2 / 2g with take-off 7 m/s against gravity 20 */
  assert.ok(Math.abs(maxJumpHeight() - 1.225) < 1e-12);
  assert.equal(clampJump(0.8), 0.8);
  assert.equal(clampJump(-3), 0);
  assert.equal(clampJump(NaN), 0);
  assert.ok(clampJump(40) < 1.5, 'a 40 m "jump" is cut to the real apex');
});

test('honest movement is never clamped at 150 ms latency with jitter', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const reports = honestGuest(seed, 180);
    const { mc, last, delivered } = deliver(reports, { seed, latency: 150, jitter: 60 });
    assert.ok(delivered > 2000, `the scripted guest reported for three minutes (${delivered})`);
    assert.equal(mc.clamps, 0, `seed ${seed}: honest guest was clamped ${mc.clamps} times (worst ${mc.worst.toFixed(2)} m)`);
    assert.equal(mc.rejects, 0);
    assert.equal(mc.x, last.x);
    assert.equal(mc.z, last.z);
  }
});

test('honest movement survives loss, reordering, latency spikes and a stalling host', () => {
  for (let seed = 20; seed <= 27; seed++) {
    const reports = honestGuest(seed, 120);
    const { mc, last } = deliver(reports, { seed, latency: 150, jitter: 90, loss: 0.05, spikes: true });
    assert.equal(mc.clamps, 0, `seed ${seed}: clamped ${mc.clamps} times (worst ${mc.worst.toFixed(2)} m)`);
    assert.equal(mc.x, last.x);
    assert.equal(mc.z, last.z);
  }
});

test('honest movement survives the HTTP relay (batches) and a 10 fps host', () => {
  for (let seed = 30; seed <= 35; seed++) {
    const reports = honestGuest(seed, 120);
    const relay = deliver(reports, { seed, latency: 150, jitter: 60, burst: 180 });
    assert.equal(relay.mc.clamps, 0, `relay seed ${seed}: clamped ${relay.mc.clamps} times`);
    const slow = deliver(reports, { seed, latency: 150, jitter: 60, hostFrame: 100 });
    assert.equal(slow.mc.clamps, 0, `slow host seed ${seed}: clamped ${slow.mc.clamps} times`);
  }
});

test('a connection that stalls for seconds does not strand an honest player', () => {
  const mc = createMoveCheck();
  let t = 0, x = 0;
  for (let i = 0; i < 40; i++) { t += 50; x += 9.5 * 0.05; mc.report(t + 150, r2(x), 0, 9.5); }
  /* six seconds of silence while the guest keeps sprinting */
  for (let i = 0; i < 120; i++) { t += 50; x += 9.5 * 0.05; }
  assert.equal(mc.report(t + 150, r2(x), 0, 9.5), MOVE.ACCEPT);
  assert.equal(mc.x, r2(x));
  assert.equal(mc.clamps, 0);
});

test('a teleport hack is clamped to what walking could have covered', () => {
  const mc = createMoveCheck();
  let t = 0, x = 0;
  for (let i = 0; i < 60; i++) { t += 50; x += 5.8 * 0.05; assert.equal(mc.report(t, r2(x), 0, 5.8), MOVE.ACCEPT); }
  const before = mc.x;
  /* blink 80 m forward */
  t += 50;
  assert.equal(mc.report(t, x + 80, 0, 5.8), MOVE.CLAMP);
  const cap = 5.8 * ENVELOPE.burst + ENVELOPE.slack;
  const jumped = mc.x - before;
  assert.ok(jumped > 0 && jumped <= cap + 5.8 * ENVELOPE.tolerance * 0.05 + 1e-9, `proxy jumped ${jumped} m`);
  assert.equal(mc.clamps, 1);
  assert.ok(mc.worst > 70);
  /* the cheat keeps claiming the far position: the proxy only ever walks there */
  const from = mc.x, t0 = t;
  for (let i = 0; i < 40; i++) { t += 50; mc.report(t, x + 80, 0, 5.8); }
  const walked = mc.x - from;
  assert.ok(walked <= 5.8 * ENVELOPE.tolerance * ((t - t0) / 1000) + 1e-6, `proxy covered ${walked} m in 2 s`);
  assert.ok(walked > 5.8 * 1.9, 'and it does keep catching up at walking pace');
  assert.ok(mc.x < x + 80);
});

test('a speed hack never outruns the envelope', () => {
  const mc = createMoveCheck();
  let t = 0, x = 0;
  mc.report(0, 0, 0, 9.5);
  for (let i = 0; i < 200; i++) { t += 50; x += 30 * 0.05; mc.report(t, x, 0, 9.5); } /* 30 m/s on foot */
  const limit = 9.5 * ENVELOPE.tolerance * 10 + 9.5 * ENVELOPE.burst + ENVELOPE.slack;
  assert.ok(mc.x <= limit + 1e-6, `proxy reached ${mc.x} m in 10 s, limit ${limit}`);
  assert.ok(mc.clamps > 150);
  assert.ok(x - mc.x > 150, 'the host and the cheat disagree by a long way');
});

test('standing still does not bank a bigger jump, and silence is capped', () => {
  const mc = createMoveCheck();
  let t = 0;
  for (let i = 0; i < 1200; i++) { t += 50; mc.report(t, 0, 0, 5.8); } /* a minute AFK */
  t += 50;
  assert.equal(mc.report(t, 30, 0, 5.8), MOVE.CLAMP);
  assert.ok(mc.x <= 5.8 * ENVELOPE.burst + ENVELOPE.slack + 5.8 * ENVELOPE.tolerance * 0.05 + 1e-9, `jumped ${mc.x}`);
  /* ten minutes of silence earn ten seconds of walking, not ten minutes */
  const quiet = createMoveCheck();
  quiet.report(0, 0, 0, 5.8);
  assert.equal(quiet.report(600000, 2000, 0, 5.8), MOVE.CLAMP);
  assert.ok(quiet.x <= 5.8 * ENVELOPE.tolerance * ENVELOPE.maxElapsed + 5.8 * ENVELOPE.burst + ENVELOPE.slack + 1e-9, `moved ${quiet.x}`);
});

test('garbage is rejected and leaves the proxy where it was', () => {
  const mc = createMoveCheck();
  mc.report(0, 3, 4, 5.8);
  for (const [x, z] of [[NaN, 0], [0, Infinity], [1e9, 0], [0, -4001], [undefined, 2]]) {
    assert.equal(mc.report(50, x, z, 5.8), MOVE.REJECT);
    assert.equal(mc.x, 3);
    assert.equal(mc.z, 4);
  }
  assert.equal(mc.rejects, 5);
  assert.equal(mc.report(NaN, 3, 4, 5.8), MOVE.REJECT);
  /* a nonsense speed limit falls back to walking instead of opening the gate */
  assert.equal(mc.report(100, 3.2, 4, NaN), MOVE.ACCEPT);
  assert.equal(mc.report(150, 300, 4, -5), MOVE.CLAMP);
  /* the very first report is the starting point, but must be inside the world */
  const fresh = createMoveCheck();
  assert.equal(fresh.report(0, 9999, 0, 5.8), MOVE.REJECT);
  assert.equal(fresh.ready, false);
  assert.equal(fresh.report(0, 2500, -1200, 5.8), MOVE.ACCEPT);
});

test('the legitimate teleports pass: mounting, stepping off, cars, respawn', () => {
  const mc = createMoveCheck();
  let t = 0;
  mc.report(t, 0, 0, speedLimit({}));
  for (let i = 0; i < 20; i++) { t += 50; mc.report(t, i * 0.29, 0, speedLimit({})); }
  /* climbing on a camel standing 5 m away snaps the player onto its back */
  mc.allow(6);
  t += 50;
  assert.notEqual(mc.report(t, 5.5 + 5, 0, speedLimit({ ride: true })), MOVE.CLAMP);
  /* riding at 11 m/s */
  let x = 10.5;
  for (let i = 0; i < 100; i++) { t += 50; x += 11 * 0.05; assert.equal(mc.report(t, r2(x), 0, speedLimit({ ride: true })), MOVE.ACCEPT); }
  /* stepping off lands 1.7 m to the side */
  mc.allow(3);
  t += 50;
  assert.notEqual(mc.report(t, r2(x), 1.7, speedLimit({})), MOVE.CLAMP);
  /* getting into a car parked a few metres away, then driving flat out */
  mc.allow(8);
  t += 50;
  assert.notEqual(mc.report(t, r2(x) + 4, 4, speedLimit({ car: true })), MOVE.CLAMP);
  x += 4;
  for (let i = 0; i < 100; i++) { t += 50; x += 27 * 0.05; assert.equal(mc.report(t, r2(x), 4, speedLimit({ car: true })), MOVE.ACCEPT); }
  /* dying far from home and respawning at the spawn point */
  mc.allowAt(0, 6, 3);
  t += 50;
  assert.equal(mc.report(t, 0, 6, speedLimit({})), MOVE.TELEPORT);
  assert.equal(mc.x, 0);
  assert.equal(mc.z, 6);
  assert.equal(mc.clamps, 0);
});

test('an allowance is for one report and one place only', () => {
  const mc = createMoveCheck();
  mc.report(0, 0, 0, 5.8);
  /* a respawn allowance does not cover a jump to somewhere else */
  mc.allowAt(0, 6, 3);
  assert.equal(mc.report(50, 400, 400, 5.8), MOVE.CLAMP);
  /* ... and it is spent: the next report cannot use it either */
  const at = { x: mc.x, z: mc.z };
  assert.equal(mc.report(100, 0, 6, 5.8), Math.hypot(at.x, at.z - 6) > 1 ? MOVE.CLAMP : MOVE.ACCEPT);
  /* a 6 m mounting allowance does not stretch to 60 m */
  const m2 = createMoveCheck();
  m2.report(0, 0, 0, 5.8);
  m2.allow(6);
  assert.equal(m2.report(50, 60, 0, 14), MOVE.CLAMP);
  assert.ok(m2.x < 12);
  /* unused allowances do not pile up for later */
  const m3 = createMoveCheck();
  m3.report(0, 0, 0, 5.8);
  m3.allow(6);
  assert.equal(m3.report(50, 0.2, 0, 5.8), MOVE.ACCEPT);
  for (let i = 2; i < 40; i++) m3.report(i * 50, 0.2, 0, 5.8);
  assert.equal(m3.report(2000, 9.5, 0, 5.8), MOVE.CLAMP);
});

test('flipping the riding flag on every message is not a speed hack', () => {
  const mc = createMoveCheck();
  mc.report(0, 0, 0, 5.8);
  let t = 0, x = 0;
  for (let i = 0; i < 200; i++) { /* ten seconds of mount / step off / mount ... */
    t += 50;
    x += 6;
    mc.claim(i % 2 ? 3 : 6.5, t);
    mc.report(t, x, 0, 14);
  }
  /* riding speed plus a handful of rationed jumps, not 6 m per message (1200 m) */
  const claims = ENVELOPE.claims + 10 / ENVELOPE.claimEvery;
  assert.ok(mc.x < 14 * ENVELOPE.tolerance * 10 + claims * 6.5 + 14 * ENVELOPE.burst + ENVELOPE.slack, `reached ${mc.x}`);
  /* somebody who changes their mind twice in a second is still believed */
  const honest = createMoveCheck();
  honest.report(0, 0, 0, 5.8);
  assert.equal(honest.claim(6.5, 5000), true);
  honest.report(5000, 5, 0, 14);
  assert.equal(honest.claim(3, 5400), true);
  assert.equal(honest.claim(6.5, 5500), false);
  assert.equal(honest.claim(6.5, 7000), true);
});

test('a proxy the host pushed out of a wall is judged from where the host put it', () => {
  const mc = createMoveCheck();
  mc.report(0, 0, 0, 5.8);
  mc.report(50, 0.25, 0, 5.8);
  mc.place(0.6, 0.4); /* collision moved it */
  assert.equal(mc.x, 0.6);
  assert.equal(mc.report(100, 0.8, 0.4, 5.8), MOVE.ACCEPT);
  assert.equal(mc.clamps, 0);
});

test('a push lets one flight through, spread over many reports, and nothing after it', () => {
  const walk = speedLimit({});
  const mc = createMoveCheck();
  let t = 0, x = 0;
  mc.report(t, 0, 0, walk);
  mc.push(26, t, 3000);
  /* 25 m in 1.4 s: three times faster than walking */
  for (let i = 0; i < 28; i++) assert.equal(mc.report((t += 50), (x += 25 / 28), 0, walk), MOVE.ACCEPT);
  assert.equal(mc.clamps, 0);
  /* the push is spent or over: the same speed is a cheat again */
  t += 3000;
  mc.report(t, x, 0, walk);
  for (let i = 0; i < 40; i++) mc.report((t += 50), (x += 25 / 28), 0, walk);
  assert.ok(mc.clamps > 10, `${mc.clamps} clamps`);
});

test('without a push the same flight is clamped, and pushes do not add up', () => {
  const walk = speedLimit({});
  const a = createMoveCheck();
  a.report(0, 0, 0, walk);
  assert.equal(a.report(50, 20, 0, walk), MOVE.CLAMP);
  const b = createMoveCheck();
  b.report(0, 0, 0, walk);
  for (let i = 0; i < 5; i++) b.push(10, 0, 1000);
  assert.equal(b.report(50, 40, 0, walk), MOVE.CLAMP);
});

test('a tornado is faster than legs, and only a tornado', () => {
  assert.equal(speedLimit({ tornado: true }), ENVELOPE.tornado);
  assert.ok(ENVELOPE.tornado > Math.hypot(15, 7) + 5.5 * 0.9);
});

test('clampFall: a jump on flat ground as before, a fall from a cliff, but nobody hangs in the air', () => {
  for (const jy of [-1, 0, 0.5, 1.2, 3, 50, NaN]) assert.equal(clampFall(jy, 0, 0, 0.2), clampJump(jy));
  /* stepped off a 40 m cliff: true heights pass at every moment, half a second of latency included */
  for (let t = 0; t < 2; t += 0.1) { const jy = Math.max(0, 40 - 10 * t * t); assert.ok(Math.abs(clampFall(jy, 10, 50, t + 0.5) - jy) < 1e-9, 't ' + t); }
  /* claiming more than the last ground plus a jump */
  assert.ok(clampFall(90, 10, 50, 0.2) < 41.5);
  /* hovering: the ceiling comes down like a falling body */
  assert.ok(clampFall(40, 10, 50, 3) < 10); assert.equal(clampFall(40, 10, 50, 6), clampJump(40));
});
