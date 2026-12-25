import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isForgotten,
  INTERP_DEFAULTS,
  MODE,
  PUSH,
  angDelta,
  createPlayout,
  createSample,
  createTrack,
  interpOptions,
  lerpAngle,
} from '../lib/net/interp.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} is not within ${eps} of ${b}`);

/* Small deterministic generator so the scripted networks are repeatable. */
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

/* ---------- track: interpolation ---------- */

test('a track interpolates position between two states', () => {
  const tr = createTrack();
  const out = createSample();
  assert.equal(tr.sample(0, out), false, 'an empty track has nothing to draw');
  assert.equal(tr.push(1000, 0, 0, 0, 0), PUSH.SNAP);
  assert.equal(tr.push(1100, 2, 1, -4, 0.4), PUSH.OK);
  assert.ok(tr.sample(1050, out));
  near(out.x, 1); near(out.y, 0.5); near(out.z, -2); near(out.yaw, 0.2);
  assert.equal(out.mode, MODE.INTERP);
  near(out.vx, 20); near(out.vy, 10); near(out.vz, -40);
  near(out.speed, Math.hypot(20, 40));
  near(out.turn, 4);
  tr.sample(1025, out);
  near(out.x, 0.5); near(out.z, -1);
});

test('a track picks the right segment out of many', () => {
  const tr = createTrack();
  const out = createSample();
  for (let i = 0; i < 8; i++) assert.notEqual(tr.push(i * 66, i * i * 0.1, 0, 0, 0), PUSH.OLD);
  assert.equal(tr.n, 8);
  for (let i = 0; i < 7; i++) {
    tr.sample(i * 66 + 33, out);
    near(out.x, (i * i + (i + 1) * (i + 1)) * 0.05, 1e-9);
    near(out.vx, (2 * i + 1) * 0.1 / 0.066, 1e-9);
  }
});

test('heading takes the shortest way round', () => {
  near(angDelta(3.1, -3.1), Math.PI * 2 - 6.2);
  near(angDelta(-3.1, 3.1), -(Math.PI * 2 - 6.2));
  near(angDelta(0.2, 0.5), 0.3);
  near(angDelta(6, 0.1), 0.1 + Math.PI * 2 - 6);
  near(Math.abs(angDelta(0, Math.PI)), Math.PI);
  near(lerpAngle(3.1, -3.1, 0.5), Math.PI, 1e-9);

  const tr = createTrack();
  const out = createSample();
  tr.push(0, 0, 0, 0, 3.1);
  tr.push(100, 0, 0, 0, -3.1);
  for (let t = 0; t <= 100; t += 10) {
    tr.sample(t, out);
    /* never swings back through 0: every sample stays next to +-PI */
    assert.ok(Math.abs(Math.cos(out.yaw) + 1) < 0.002, `yaw ${out.yaw} left the short arc at t=${t}`);
  }
  tr.sample(50, out);
  near(Math.cos(out.yaw), -1, 1e-9);
  /* headings that have wound up many turns still interpolate the short way */
  const tr2 = createTrack();
  tr2.push(0, 0, 0, 0, 0.1 + Math.PI * 8);
  tr2.push(100, 0, 0, 0, -0.1);
  tr2.sample(50, out);
  near(Math.sin(out.yaw), 0, 1e-9);
  near(Math.cos(out.yaw), 1, 1e-9);
});

/* ---------- track: late snapshots ---------- */

test('a late snapshot is covered by extrapolation, then the entity holds', () => {
  const tr = createTrack();
  const out = createSample();
  tr.push(0, 0, 0, 0, 1);
  tr.push(100, 1, 0, 0, 1); /* 10 m/s along x */
  tr.sample(100, out);
  near(out.x, 1);
  tr.sample(160, out);
  assert.equal(out.mode, MODE.EXTRAP);
  near(out.x, 1.6);
  near(out.vx, 10);
  near(out.yaw, 1);
  tr.sample(250, out);
  assert.equal(out.mode, MODE.EXTRAP);
  near(out.x, 2.5);
  /* past the limit it stops where the coasting ended, and reports no motion */
  tr.sample(251, out);
  assert.equal(out.mode, MODE.HOLD);
  near(out.x, 2.5);
  near(out.speed, 0);
  tr.sample(900, out);
  assert.equal(out.mode, MODE.HOLD);
  near(out.x, 1 + 10 * (INTERP_DEFAULTS.maxExtrap / 1000));
});

test('a track never extrapolates from stale or single states', () => {
  const out = createSample();
  const one = createTrack();
  one.push(0, 5, 0, 5, 0);
  one.sample(120, out);
  assert.equal(out.mode, MODE.HOLD);
  near(out.x, 5);
  /* two states far apart in time say nothing about the current velocity */
  const far = createTrack();
  far.push(0, 0, 0, 0, 0);
  far.push(900, 9, 0, 0, 0);
  far.sample(1000, out);
  assert.equal(out.mode, MODE.HOLD);
  near(out.x, 9);
});

test('the snapshot that ends an extrapolation is eased in, not popped', () => {
  const tr = createTrack();
  const out = createSample();
  tr.push(0, 0, 0, 0, 0);
  tr.push(100, 1, 0, 0, 0); /* 10 m/s */
  let t = 100;
  let prev = 1;
  for (; t <= 240; t += 10) {
    tr.sample(t, out);
    prev = out.x;
  }
  near(prev, 2.4);
  /* the entity had actually stopped at x=1.2: the truth is 1.2 m behind the guess */
  tr.push(200, 1.2, 0, 0, 0);
  tr.push(300, 1.2, 0, 0, 0);
  let maxStep = 0;
  for (; t <= 700; t += 10) {
    tr.sample(t, out);
    maxStep = Math.max(maxStep, Math.abs(out.x - prev));
    prev = out.x;
  }
  near(out.x, 1.2, 0.02);
  /* 1.2 m of error leaves over many frames; the raw pop would be 1.2 m in one */
  assert.ok(maxStep < 0.2, `largest step while easing was ${maxStep}`);
});

/* ---------- track: snapping ---------- */

test('first sight, a far jump, a long gap and a flagged teleport all snap', () => {
  const tr = createTrack();
  const out = createSample();
  assert.equal(tr.push(0, 10, 0, 10, 0), PUSH.SNAP);
  tr.sample(-100, out);
  near(out.x, 10); /* visible at once, even though the playhead is behind */
  assert.equal(tr.push(66, 10.3, 0, 10, 0), PUSH.OK);
  assert.equal(tr.push(132, 10.6, 0, 10, 0), PUSH.OK);
  /* 60 m in one step: nothing in the game moves like that */
  assert.equal(tr.push(198, 70, 0, 10, 0), PUSH.SNAP);
  assert.equal(tr.n, 1);
  for (const t of [100, 150, 198, 230]) {
    tr.sample(t, out);
    near(out.x, 70);
    near(out.speed, 0);
  }
  /* a fast car (27 m/s) is motion, not a teleport, even after two lost packets */
  const car = createTrack();
  car.push(0, 0, 0, 0, 0);
  assert.equal(car.push(66, 1.8, 0, 0, 0), PUSH.OK);
  assert.equal(car.push(264, 7.1, 0, 0, 0), PUSH.OK);
  /* nothing was heard for over a second: start again instead of sliding */
  const gap = createTrack();
  gap.push(0, 0, 0, 0, 0);
  assert.equal(gap.push(1500, 1, 0, 0, 0), PUSH.SNAP);
  /* a respawn two metres away is still a teleport when the sender says so */
  const tp = createTrack();
  tp.push(0, 0, 0, 0, 0);
  tp.push(66, 0.1, 0, 0, 0);
  assert.equal(tp.push(132, 2, 0, 0, 0, true), PUSH.SNAP);
  tp.sample(100, out);
  near(out.x, 2);
  assert.equal(tp.snaps, 2);
});

test('nothing from before a snap is ever drawn again', () => {
  const tr = createTrack();
  const out = createSample();
  tr.push(0, 0, 0, 0, 0);
  tr.push(66, 0.5, 0, 0, 0);
  assert.equal(tr.push(198, 50, 0, 0, 0), PUSH.SNAP);
  /* the snapshot from before the teleport turns up late */
  assert.equal(tr.push(132, 1, 0, 0, 0), PUSH.OLD);
  assert.equal(tr.push(264, 50.5, 0, 0, 0), PUSH.OK);
  for (let t = 100; t <= 264; t += 8) {
    tr.sample(t, out);
    assert.ok(out.x >= 50 - 1e-9, `drew x=${out.x} from before the teleport`);
  }
});

/* ---------- track: ordering and capacity ---------- */

test('out-of-order snapshots are put where they belong', () => {
  const tr = createTrack();
  const out = createSample();
  tr.push(100, 1, 0, 0, 0);
  tr.push(300, 3, 0, 0, 0);
  assert.equal(tr.push(200, 2.5, 0, 0, 0), PUSH.OK);
  assert.equal(tr.n, 3);
  tr.sample(250, out);
  near(out.x, 2.75); /* between the late 200 ms state and 300 ms, not 100 and 300 */
  tr.sample(150, out);
  near(out.x, 1.75);
  assert.equal(tr.push(200, 9, 0, 0, 0), PUSH.DUP);
  tr.sample(200, out);
  near(out.x, 2.5);
  /* older than the first state we ever showed: of no use */
  assert.equal(tr.push(50, 0, 0, 0, 0), PUSH.OLD);
  assert.equal(tr.n, 3);
});

test('a full track keeps the newest states, in order', () => {
  const tr = createTrack();
  const out = createSample();
  const cap = INTERP_DEFAULTS.capacity;
  for (let i = 0; i < cap + 5; i++) assert.equal(tr.push(i * 50, i, 0, 0, 0), i === 0 ? PUSH.SNAP : PUSH.OK);
  assert.equal(tr.n, cap);
  near(tr.newestT, (cap + 4) * 50);
  tr.sample((cap + 3) * 50 + 25, out);
  near(out.x, cap + 3.5);
  /* an out-of-order state into a full track drops the oldest, not the newest */
  assert.equal(tr.push((cap + 3) * 50 + 25, 99, 0, 0, 0), PUSH.OK);
  assert.equal(tr.n, cap);
  near(tr.newestT, (cap + 4) * 50);
  tr.sample((cap + 3) * 50 + 25, out);
  near(out.x, 99);
  for (let i = 1; i < tr.n; i++) assert.ok(tr.s[i * 5] > tr.s[(i - 1) * 5], 'states are sorted by time');
  /* something older than the whole window is refused */
  assert.equal(tr.push(10, 0, 0, 0, 0), PUSH.OLD);
});

test('bad numbers never get in', () => {
  const tr = createTrack();
  const out = createSample();
  assert.equal(tr.push(NaN, 0, 0, 0, 0), PUSH.REJECT);
  assert.equal(tr.push(0, Infinity, 0, 0, 0), PUSH.REJECT);
  assert.equal(tr.push(0, 0, undefined, 0, 0), PUSH.REJECT);
  assert.equal(tr.n, 0);
  assert.equal(tr.push(0, 1, 2, 3, NaN), PUSH.SNAP);
  tr.sample(0, out);
  assert.equal(out.yaw, 0);
  assert.equal(tr.sample(NaN, out), false);
});

test('a restarted sender clock starts the track again', () => {
  const tr = createTrack();
  const out = createSample();
  tr.push(600000, 0, 0, 0, 0);
  tr.push(600066, 0.2, 0, 0, 0);
  /* the sender reloaded: its clock begins near zero again */
  assert.equal(tr.push(1200, 0.4, 0, 0, 0), PUSH.SNAP);
  assert.equal(tr.push(1266, 0.6, 0, 0, 0), PUSH.OK);
  tr.sample(1233, out);
  near(out.x, 0.5);
});

test('hold() pins the last pose so a move starts when it really did', () => {
  const out = createSample();
  /* a grasshopper sat still; its last (sparse) update is 500 ms old when it jumps */
  const plain = createTrack();
  plain.push(0, 5, 0, 5, 0);
  plain.push(566, 5.4, 0.3, 5, 0);
  plain.sample(300, out);
  assert.ok(out.x > 5.15, 'without the pin it creeps toward the jump for half a second');
  const pinned = createTrack();
  pinned.push(0, 5, 0, 5, 0);
  assert.equal(pinned.hold(500), PUSH.OK);
  pinned.push(566, 5.4, 0.3, 5, 0);
  for (const t of [100, 300, 499]) {
    pinned.sample(t, out);
    near(out.x, 5);
    near(out.y, 0);
  }
  pinned.sample(533, out);
  near(out.x, 5.2);
  near(out.y, 0.15);
  assert.equal(createTrack().hold(10), PUSH.REJECT, 'nothing to pin on an empty track');
});

test('shared options are merged once and reused', () => {
  const opts = interpOptions({ maxExtrap: 50 });
  const a = createTrack(opts);
  const b = createTrack(opts);
  assert.equal(a.o, b.o);
  assert.equal(a.o.maxExtrap, 50);
  assert.equal(a.o.capacity, INTERP_DEFAULTS.capacity);
  assert.equal(createTrack({ maxExtrap: 20 }).o.snapDist, INTERP_DEFAULTS.snapDist);
  assert.equal(createTrack().o, INTERP_DEFAULTS);
});

/* ---------- playout clock ---------- */

test('steady 15 Hz snapshots are drawn 100-130 ms in the past', () => {
  const po = createPlayout();
  assert.ok(Number.isNaN(po.playhead(0)), 'no playhead before the first snapshot');
  const offset = 5000; /* local clock is 5 s ahead of the sender's */
  let local = offset;
  for (let i = 0; i < 90; i++) {
    const remote = i * 66.7;
    local = remote + offset + 20; /* 20 ms of constant latency */
    po.note(remote, local);
    po.playhead(local);
  }
  near(po.interval, 66.7, 0.5);
  near(po.remoteInterval, 66.7, 0.5);
  assert.ok(po.jitter < 1, `jitter ${po.jitter}`);
  assert.ok(po.delay >= 100 && po.delay <= 130, `delay ${po.delay}`);
  const head = po.playhead(local);
  near(local - offset - 20 - head, po.delay, 1e-6);
  assert.equal(po.underruns, 0);
});

test('the delay grows to cover jitter and shrinks again when it stops', () => {
  const po = createPlayout();
  const r = rng(7);
  let local = 0;
  let underrunsAfterWarmup = 0;
  const arrivals = [];
  for (let i = 0; i < 300; i++) arrivals.push({ remote: i * 66, local: i * 66 + 40 + r() * 80 });
  let next = 0;
  for (local = 0; local < 300 * 66; local += 16) {
    while (next < arrivals.length && arrivals[next].local <= local) {
      po.note(arrivals[next].remote, arrivals[next].local);
      next++;
    }
    const before = po.underruns;
    po.playhead(local);
    if (local > 3000 && po.underruns > before) underrunsAfterWarmup++;
  }
  assert.ok(po.jitter > 10, `jitter ${po.jitter} should reflect the noisy arrivals`);
  assert.ok(po.delay > 150 && po.delay <= 260, `delay ${po.delay}`);
  assert.equal(underrunsAfterWarmup, 0);
  /* the network calms down: the extra delay is given back within a few seconds */
  const startRemote = 300 * 66;
  for (let i = 0; i < 300; i++) {
    const remote = startRemote + i * 66;
    local = remote + 40;
    po.note(remote, local);
    po.playhead(local);
  }
  assert.ok(po.delay <= 130, `delay ${po.delay} did not come back down`);
});

test('snapshots that arrive in bursts (HTTP relay) do not starve the playhead', () => {
  const po = createPlayout();
  let next = 0;
  let late = 0;
  const N = 400;
  for (let local = 0; local < N * 66; local += 16) {
    /* the relay hands over everything the host produced every 180 ms */
    const due = Math.floor(local / 180) * 180;
    while (next < N && next * 66 + 30 <= due) {
      po.note(next * 66, local);
      next++;
    }
    const before = po.underruns;
    po.playhead(local);
    if (local > 4000 && po.underruns > before) late++;
  }
  assert.equal(late, 0);
  assert.ok(po.delay > 200 && po.delay <= INTERP_DEFAULTS.maxDelay, `delay ${po.delay}`);
});

test('the playhead moves forward smoothly while the delay adapts', () => {
  const po = createPlayout();
  const r = rng(11);
  let prev = NaN;
  let next = 0;
  for (let local = 0; local < 20000; local += 16) {
    while (next * 66 + 30 <= local) {
      /* latency steps from 30 ms to 130 ms after ten seconds */
      const lat = (next * 66 > 10000 ? 130 : 30) + r() * 10;
      po.note(next * 66, next * 66 + lat);
      next++;
    }
    const head = po.playhead(local);
    if (Number.isFinite(prev)) {
      const step = head - prev;
      assert.ok(step > 16 * (1 - INTERP_DEFAULTS.slew) - 1e-6, `playhead step ${step} at ${local}`);
      assert.ok(step < 16 * (1 + INTERP_DEFAULTS.slew) + 1e-6, `playhead step ${step} at ${local}`);
    }
    prev = head;
  }
});

test('a sender whose clock restarts is picked up again within a second', () => {
  const po = createPlayout();
  let local = 0;
  for (let i = 0; i < 60; i++) {
    local = i * 66 + 10;
    po.note(500000 + i * 66, local);
    po.playhead(local);
  }
  const epoch = po.epoch;
  /* reload: the remote clock is back near zero */
  let head = 0;
  for (let i = 0; i < 20; i++) {
    local += 66;
    po.note(i * 66, local);
    head = po.playhead(local);
  }
  assert.equal(po.epoch, epoch + 1, 'tracks are told to start again');
  assert.equal(po.rebases, 1);
  /* drawing just behind the new clock, not half a million ms away */
  assert.ok(head <= 19 * 66 && head > 19 * 66 - INTERP_DEFAULTS.maxDelay, `playhead ${head}`);
  /* a single wild timestamp is ignored, it does not move the timeline */
  po.note(9e9, local + 10);
  po.note(20 * 66, local + 66);
  near(po.playhead(local + 66) - head, 66, 66 * INTERP_DEFAULTS.slew + 1e-6);
  assert.equal(po.epoch, epoch + 1);
});

/* ---------- the two together ---------- */

function simulate({ seed, loss, jitter, burst, speed = 5, seconds = 12 }) {
  const r = rng(seed);
  const po = createPlayout();
  const tr = createTrack();
  const out = createSample();
  /* an animal walking a circle of radius 20 m at `speed` m/s; snapshots at 15 Hz */
  const pos = (t) => {
    const a = (speed * t) / 1000 / 20;
    return [Math.cos(a) * 20, Math.sin(a) * 20, a];
  };
  const packets = [];
  for (let k = 0; k * 66 < seconds * 1000; k++) {
    if (r() < loss) continue;
    let arrive = k * 66 + 150 + r() * jitter;
    if (burst) arrive = Math.ceil(arrive / burst) * burst;
    packets.push({ remote: k * 66, arrive });
  }
  packets.sort((a, b) => a.arrive - b.arrive);
  let next = 0;
  let prev = null;
  let maxStep = 0;
  let plateau = 0;
  let worstPlateau = 0;
  let worstError = 0;
  const frame = 1000 / 60;
  for (let local = 0; local < seconds * 1000; local += frame) {
    while (next < packets.length && packets[next].arrive <= local) {
      const p = packets[next++];
      const [x, z, a] = pos(p.remote);
      po.note(p.remote, p.arrive);
      tr.push(p.remote, x, 0, z, a);
    }
    const head = po.playhead(local);
    if (!tr.sample(head, out)) continue;
    if (prev && local > 4000) {
      const step = Math.hypot(out.x - prev.x, out.z - prev.z);
      maxStep = Math.max(maxStep, step);
      plateau = step < 1e-4 ? plateau + frame : 0;
      worstPlateau = Math.max(worstPlateau, plateau);
      const [tx, tz] = pos(head);
      worstError = Math.max(worstError, Math.hypot(out.x - tx, out.z - tz));
    }
    prev = { x: out.x, z: out.z };
  }
  return { maxStep, worstPlateau, worstError, frame, speed, underruns: po.underruns, delay: po.delay };
}

test('a walking animal is drawn without steps or plateaus on a clean link', () => {
  const s = simulate({ seed: 1, loss: 0, jitter: 6 });
  assert.ok(s.maxStep <= s.speed * (s.frame / 1000) * 1.3, `largest step ${s.maxStep}`);
  assert.ok(s.worstPlateau < 34, `plateau of ${s.worstPlateau} ms`);
  assert.ok(s.worstError < 0.05, `off the true path by ${s.worstError}`);
});

test('jitter and 5% loss still give steady motion', () => {
  for (const seed of [2, 3, 4, 5]) {
    const s = simulate({ seed, loss: 0.05, jitter: 60 });
    assert.ok(s.maxStep <= s.speed * (s.frame / 1000) * 2, `seed ${seed}: largest step ${s.maxStep}`);
    assert.ok(s.worstPlateau < 66, `seed ${seed}: plateau of ${s.worstPlateau} ms`);
    assert.ok(s.worstError < 0.25, `seed ${seed}: off the true path by ${s.worstError}`);
  }
});

test('relay-style bursts every 120 ms still give steady motion', () => {
  for (const seed of [6, 7]) {
    const s = simulate({ seed, loss: 0, jitter: 30, burst: 120 });
    assert.ok(s.maxStep <= s.speed * (s.frame / 1000) * 2, `seed ${seed}: largest step ${s.maxStep}`);
    assert.ok(s.worstPlateau < 66, `seed ${seed}: plateau of ${s.worstPlateau} ms`);
  }
});

test('a sprinting player (9.5 m/s) with 10% loss never pops by more than a frame or two of travel', () => {
  for (const seed of [8, 9, 10]) {
    const s = simulate({ seed, loss: 0.1, jitter: 40, speed: 9.5 });
    assert.ok(s.maxStep <= s.speed * (s.frame / 1000) * 2, `seed ${seed}: largest step ${s.maxStep}`);
  }
});

test('an entity is forgotten after silence about it, not after silence', () => {
  assert.equal(isForgotten(60, 0), false, 'the host was paused for a minute');
  assert.equal(isForgotten(60, 8), false, 'the first refresh round after the pause is still running');
  assert.equal(isForgotten(5, 5), false, 'a link that brings one snapshot a second');
  assert.equal(isForgotten(1.5, 25), false);
  assert.equal(isForgotten(4.1, 60), true, 'four seconds of snapshots without it');
});
