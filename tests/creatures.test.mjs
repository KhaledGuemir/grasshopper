import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { GAITS, PROFILES, createCreatureMotion, legCycle, spring, strideFreq } from '../lib/world/creature-motion.js';
import { FLIGHT, asleepAt, facing, flightOf, flushDistance, herdHeading, reactDistance, steerStep, turnAway } from '../lib/world/creature-behavior.js';
import { VOICES, createCreatureVoices } from '../lib/world/creature-voices.js';

const THREE = createRequire(import.meta.url)('three');

/* every kind the game hands to animateEntity */
const GAME_KINDS = ['cow', 'bull', 'person', 'cat', 'dog', 'bunny', 'sheep', 'chicken', 'wolf', 'bear', 'deer', 'horse', 'camel',
  'cobra', 'snake', 'penguin', 'snowbear', 'lion', 'tiger', 'elephant', 'zebra', 'meerkat', 'crocodile', 'lizard'];

/* a stand-in for what a builder returns: a root group, four leg joints, head, tail, eyes */
function quadruped(scale) {
  const g = new THREE.Group();
  const add = (x, y, z) => { const p = new THREE.Group(); p.position.set(x, y, z); g.add(p); return p; };
  const legs = [add(-0.3, 1, 0.7), add(0.3, 1, 0.7), add(-0.3, 1, -0.7), add(0.3, 1, -0.7)];
  const head = add(0, 1.8, 1.1);
  const tail = add(0, 1.6, -1);
  const eye = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), new THREE.MeshBasicMaterial());
  head.add(eye);
  g.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 2), new THREE.MeshBasicMaterial()));
  g.userData = { legs, head, tail, eyes: [eye] };
  if (scale) g.scale.setScalar(scale);
  return { g, state: 'walk', baseScale: scale || 1 };
}
function biped() {
  const g = new THREE.Group();
  const add = (x, y, z) => { const p = new THREE.Group(); p.position.set(x, y, z); g.add(p); return p; };
  g.userData = { legs: [add(-0.13, 0.8, 0), add(0.13, 0.8, 0)], arms: [add(-0.33, 1.45, 0), add(0.33, 1.45, 0)], head: add(0, 1.5, 0) };
  return { g, person: true, state: 'idle' };
}
const newMotion = (viewer) => createCreatureMotion({ viewer: viewer || { x: 0, z: 0 }, makeGroup: () => new THREE.Group() });
/* walk an entity in a straight line along +z for some frames */
function walk(motion, e, key, speed, frames, dt) {
  for (let i = 0; i < frames; i++) {
    e.g.position.z += speed * dt;
    motion.animate(e, key, dt, i * dt);
  }
}

test('a leg cycle sweeps back at constant speed on the ground and lifts only in the air', () => {
  const duty = 0.6, amp = 0.5;
  assert.ok(Math.abs(legCycle(0, duty, amp).a + amp) < 1e-9, 'touch-down is fully forward');
  assert.ok(Math.abs(legCycle(duty - 1e-9, duty, amp).a - amp) < 1e-6, 'lift-off is fully back');
  const a1 = legCycle(0.15, duty, amp).a, a2 = legCycle(0.3, duty, amp).a, a3 = legCycle(0.45, duty, amp).a;
  assert.ok(Math.abs((a2 - a1) - (a3 - a2)) < 1e-9, 'stance is linear, so the planted foot does not slide');
  for (let p = 0; p < 1; p += 0.01) {
    const o = legCycle(p, duty, amp);
    assert.ok(Math.abs(o.a) <= amp + 1e-9);
    if (p < duty) assert.equal(o.lift, 0);
    else assert.equal(o.w, 0, 'a swinging leg carries no weight');
  }
  /* no jump where swing hands back to stance */
  assert.ok(Math.abs(legCycle(0.9999, duty, amp).a - legCycle(0, duty, amp).a) < 0.01);
  assert.ok(Math.abs(legCycle(duty + 1e-6, duty, amp).a - amp) < 1e-3);
});

test('stride frequency keeps a planted foot from sliding', () => {
  const v = 2.8, leg = 0.95, amp = 0.42, duty = 0.64;
  const f = strideFreq(v, leg, amp, duty);
  const bodyTravel = (v * duty) / f;
  const footSweep = 2 * leg * Math.sin(amp);
  assert.ok(Math.abs(bodyTravel - footSweep) < 1e-9);
  assert.ok(strideFreq(5.6, leg, amp, duty) > f, 'faster means quicker steps');
  assert.equal(strideFreq(0, leg, amp, duty), 0);
});

test('springs settle on their target without blowing up at a 20 fps step', () => {
  const s = new Float32Array(2);
  for (let i = 0; i < 200; i++) spring(s, 0, 1, 12, 0.05);
  assert.ok(Math.abs(s[0] - 1) < 1e-3);
  /* the stiffest spring in the game: a chicken's head */
  const h = new Float32Array(2);
  let worst = 0;
  for (let i = 0; i < 2400; i++) worst = Math.max(worst, Math.abs(spring(h, 0, 1, 26, 0.05, 0.75)));
  assert.ok(worst < 2 && Math.abs(h[0] - 1) < 1e-3, 'a stiff spring stays stable on slow frames');
  const c = new Float32Array(2);
  let peak = 0;
  for (let i = 0; i < 400; i++) peak = Math.max(peak, spring(c, 0, 1, 9, 1 / 60));
  assert.ok(peak < 1.02, 'a critically damped spring does not overshoot');
});

test('gaits are well formed and every animal has a usable profile', () => {
  for (const [name, g] of Object.entries(GAITS)) {
    assert.equal(g.off.length, 4, name);
    for (const o of g.off) assert.ok(o >= 0 && o < 1, name);
    assert.ok(g.duty > 0.2 && g.duty < 0.8, name);
    assert.ok(g.beats >= 1, name);
  }
  /* a walk lands four separate feet; a trot lands them in diagonal pairs */
  assert.equal(new Set(GAITS.walk.off).size, 4);
  assert.equal(GAITS.trot.off[0], GAITS.trot.off[3]);
  assert.equal(GAITS.trot.off[1], GAITS.trot.off[2]);
  for (const kind of GAME_KINDS) {
    const p = PROFILES[kind];
    assert.ok(p, 'no profile for ' + kind);
    assert.ok(p.leg > 0 && p.vmax > 0, kind);
    if (p.rig === 'quad') {
      assert.equal(p.amps.length, p.gaits.length, kind);
      assert.equal(p.at.length, p.gaits.length - 1, kind);
      for (const g of p.gaits) assert.ok(GAITS[g], kind + ' uses unknown gait ' + g);
      for (let i = 1; i < p.at.length; i++) assert.ok(p.at[i] > p.at[i - 1], kind);
    }
  }
});

test('the pose is driven by movement alone and never touches the root transform', () => {
  const motion = newMotion();
  const e = quadruped();
  e.g.position.set(3, 0.06, 5);
  e.g.rotation.y = 0;
  walk(motion, e, 'horse', 1.4, 90, 1 / 60);
  const u = e.g.userData;
  assert.ok(u.rig, 'everything hangs under an inner rig group');
  assert.equal(e.g.children.length, 1);
  assert.equal(e.g.children[0], u.rig);
  assert.equal(e.g.position.y, 0.06, 'root height is left to the AI and the network');
  assert.equal(e.g.rotation.x, 0);
  assert.equal(e.g.rotation.z, 0);
  assert.ok(Math.abs(e.mo.spd - 1.4) < 0.05, 'speed is measured from the position change: ' + e.mo.spd);
  const swing = u.legs.map((l) => Math.abs(l.rotation.x));
  assert.ok(Math.max(...swing) > 0.1, 'legs move when the body moves');
  /* a four-beat walk: no two legs share an angle */
  assert.equal(new Set(u.legs.map((l) => l.rotation.x.toFixed(3))).size, 4);
  /* the same entity standing still settles back to neutral */
  for (let i = 0; i < 120; i++) motion.animate(e, 'horse', 1 / 60, 2 + i / 60);
  for (const l of u.legs) assert.ok(Math.abs(l.rotation.x) < 0.02);
});

test('speed is still right when position only arrives in network-sized steps', () => {
  const motion = newMotion();
  const e = quadruped();
  const dt = 1 / 60;
  /* a 15 Hz snapshot: the root jumps every fourth frame and holds in between */
  for (let i = 0; i < 240; i++) {
    if (i % 4 === 0) e.g.position.z += 6 * dt * 4;
    motion.animate(e, 'deer', dt, i * dt);
  }
  assert.ok(Math.abs(e.mo.spd - 6) < 0.6, 'measured ' + e.mo.spd);
  assert.ok(e.mo.s.length > 0 && e.g.userData.legs.some((l) => Math.abs(l.rotation.x) > 0.2));
});

test('a teleport is not mistaken for a sprint', () => {
  const motion = newMotion();
  const e = quadruped();
  motion.animate(e, 'cow', 1 / 60, 0);
  e.g.position.x += 80;
  for (let i = 1; i < 20; i++) motion.animate(e, 'cow', 1 / 60, i / 60);
  assert.ok(e.mo.spd < 0.01);
});

test('states change the posture: asleep lies down with eyes shut, grazing drops the head', () => {
  const motion = newMotion({ x: 500, z: 500 });
  const far = quadruped();
  const e = quadruped();
  const m2 = newMotion({ x: 3, z: 3 });
  e.state = 'sleep';
  for (let i = 0; i < 240; i++) m2.animate(e, 'cow', 1 / 60, i / 60);
  const u = e.g.userData;
  assert.ok(u.rig.position.y < -0.6, 'the body sinks to the ground: ' + u.rig.position.y);
  assert.ok(u.eyes[0].scale.y < 0.5, 'eyes closed');
  assert.ok(u.legs[0].rotation.x < -1, 'forelegs folded forward');
  e.state = 'graze';
  for (let i = 0; i < 240; i++) m2.animate(e, 'cow', 1 / 60, 4 + i / 60);
  assert.ok(u.rig.position.y > -0.05, 'back on its feet');
  assert.ok(u.head.rotation.x > 0.5, 'head down to graze');
  assert.ok(u.head.position.y < 1.8, 'and lowered toward the grass');
  /* beyond the detail range only the legs are posed */
  far.state = 'graze';
  for (let i = 0; i < 60; i++) { far.g.position.z += 0.02; motion.animate(far, 'cow', 1 / 60, i / 60); }
  assert.equal(far.g.userData.head.rotation.x, 0);
  assert.ok(motion.stats.far > 0);
});

test('people, carried animals and unknown kinds are all handled without throwing', () => {
  const motion = newMotion({ x: 2, z: 2 });
  const p = biped();
  for (const st of ['idle', 'walk', 'flee', 'aim', 'swat', 'eat', 'talk', 'cower', 'air', 'down', 'dead', '', undefined]) {
    p.state = st;
    for (let i = 0; i < 10; i++) { p.g.position.x += 0.02; motion.animate(p, 'person', 1 / 60, i / 60); }
  }
  p.state = 'aim';
  for (let i = 0; i < 90; i++) motion.animate(p, 'person', 1 / 60, i / 60);
  assert.ok(p.g.userData.arms[1].rotation.x < -1.2, 'the rifle arm comes up to aim');
  const held = quadruped();
  held.held = true;
  motion.animate(held, 'dog', 1 / 60, 0);
  const odd = quadruped();
  motion.animate(odd, 'unicorn', 1 / 60, 0);
  assert.equal(odd.mo.p, PROFILES.dog);
  motion.animate({ g: null }, 'cow', 1 / 60, 0);
  motion.animate(null, 'cow', 1 / 60, 0);
  for (const kind of GAME_KINDS) {
    const e = PROFILES[kind].rig === 'person' ? biped() : quadruped();
    assert.doesNotThrow(() => { for (let i = 0; i < 5; i++) { e.g.position.z += 0.03; motion.animate(e, kind, 1 / 60, i / 60); } }, kind);
  }
});

test('the per-frame path reuses its buffers', () => {
  const motion = newMotion();
  const e = quadruped();
  motion.animate(e, 'horse', 1 / 60, 0);
  const mo = e.mo, s = mo.s, legY = mo.legY, rig = e.g.userData.rig;
  walk(motion, e, 'horse', 5, 200, 1 / 60);
  assert.equal(e.mo, mo);
  assert.equal(e.mo.s, s);
  assert.equal(e.mo.legY, legY);
  assert.equal(e.g.userData.rig, rig);
});

test('animals keep their hours', () => {
  /* dayT: 0 sunrise, .25 noon, .5 sunset, .75 midnight */
  assert.equal(asleepAt('day', 0.75), true);
  assert.equal(asleepAt('day', 0.25), false);
  assert.equal(asleepAt('night', 0.25), true, 'bears sleep by day');
  assert.equal(asleepAt('night', 0.75), false, 'and hunt by night');
  assert.equal(asleepAt('heat', 0.28), true, 'lions doze through the afternoon');
  assert.equal(asleepAt('heat', 0.6), false);
  assert.equal(asleepAt('cat', 0.26), true, 'cats nap at noon');
  assert.equal(asleepAt('cat', 0.45), false);
  assert.equal(asleepAt(null, 0.75), false);
  /* a personal offset moves bedtime, it does not abolish it */
  assert.equal(asleepAt('day', 0.75, 0.03), true);
  assert.equal(asleepAt('day', 0.99, 0.03), false);
});

test('a strayed herd animal heads back; one in the middle drifts with the others', () => {
  const back = herdHeading(0, 0, 30, 0, 0, 5, 5, 9, 0.5, 0.5);
  assert.ok(Math.abs(back - Math.PI / 2) < 1e-9, 'straight toward the centre');
  const drift = herdHeading(0, 0, 2, 0, 0, 5, 5, 9, 0.5, 0.9);
  assert.ok(Math.abs(drift) < 1e-9, 'the way the herd faces');
  assert.ok(herdHeading(0, 0, 0, 0, 0, 0, 0, 9, 0.25, 0.5) === 0.25 * Math.PI * 2, 'a loner picks any direction');
});

test('a body turns and speeds up only as fast as it can', () => {
  const S = { v: 0, yaw: 0, go: 0 };
  steerStep(S, Math.PI, 6, 0.1, 2, 5);
  assert.ok(Math.abs(S.v - 0.5) < 1e-9, 'acceleration is capped');
  assert.ok(Math.abs(Math.abs(S.yaw) - 2 * (1 - 0.4 * (0.5 / 9)) * 0.1) < 1e-9, 'so is the turn');
  assert.ok(S.go < S.v, 'it slows to make a sharp turn');
  for (let i = 0; i < 100; i++) steerStep(S, 1, 6, 0.05, 2, 5);
  assert.ok(Math.abs(S.yaw - 1) < 1e-6);
  assert.ok(Math.abs(S.v - 6) < 1e-9);
  assert.equal(S.go, S.v, 'full speed once it is pointing the right way');
  steerStep(S, 1, 0, 0.05, 2, 5);
  assert.ok(S.v < 6 && S.v > 5, 'it brakes, but not instantly');
});

test('flight distances: deer bolt early, cows do not run from you, sleep and stealth get you closer', () => {
  assert.ok(FLIGHT.deer.flee > FLIGHT.sheep.flee);
  assert.ok(FLIGHT.bunny.flee > 0 && FLIGHT.cat.flee > 0);
  assert.equal(FLIGHT.cow.flee, 0);
  assert.equal(FLIGHT.horse.flee, 0, 'a horse lets you walk up and ride it');
  assert.equal(flightOf('nothing'), FLIGHT.dog);
  assert.ok(reactDistance(15, 0.7, false) < reactDistance(15, 1, false));
  assert.ok(reactDistance(15, 1.3, false) > 15);
  assert.ok(reactDistance(15, 1, true) < 7);
  /* balance: the speeds predators chase at are the ones the game always used */
  assert.equal(FLIGHT.wolf.run, 6.8);
  assert.equal(FLIGHT.lion.run, 6.4);
  assert.equal(FLIGHT.tiger.run, 7.2);
  assert.equal(FLIGHT.bear.run, 7);
  for (const [k, f] of Object.entries(FLIGHT)) {
    assert.ok(f.walk > 0 && f.run >= f.walk && f.turn > 0 && f.acc > 0, k);
    if (f.startle) assert.ok(VOICES[f.startle], k + ' startle voice');
    if (f.idle) assert.ok(VOICES[f.idle] && f.every > 0, k + ' idle voice');
  }
});

/* a sound toolkit that records instead of playing */
function fakeSfx() {
  const log = [];
  return {
    log,
    audio: () => ({}),
    at: (x, z, max, vol) => { const d = Math.hypot(x, z); return d >= max ? null : { vol: vol * (1 - d / max), pan: 0, dist: d }; },
    tone: (o) => { log.push(o); return true; },
    noise: (o) => { log.push(o); return true; },
  };
}

test('every voice has a recipe that produces sound', () => {
  for (const name of Object.keys(VOICES)) {
    const sfx = fakeSfx();
    const voices = createCreatureVoices(sfx, () => 0);
    assert.equal(voices.say(name, 1, 1), true, name);
    assert.ok(sfx.log.length > 0, name + ' made no sound');
    for (const o of sfx.log) {
      assert.ok(o.vol > 0 && o.vol <= 1.5, name);
      assert.ok(o.dur > 0 && o.dur < 4, name);
    }
  }
});

test('a herd cannot shout all at once: voices are rate-limited and have an earshot', () => {
  let now = 0;
  const sfx = fakeSfx();
  const voices = createCreatureVoices(sfx, () => now);
  assert.equal(voices.say('moo', 2, 0), true);
  let again = 0;
  for (let i = 0; i < 20; i++) if (voices.say('moo', 2 + i, 0)) again++;
  assert.equal(again, 0, 'the same voice waits its turn');
  /* different voices, same instant: only a few get through */
  let got = 1;
  for (const n of ['baa', 'bark', 'neigh', 'cluck', 'meow', 'honk']) if (voices.say(n, 1, 0)) got++;
  assert.ok(got <= 3, got + ' voices in one instant');
  now = 10;
  assert.equal(voices.say('moo', 2, 0), true, 'and can speak again later');
  now = 20;
  assert.equal(voices.say('moo', 5000, 0), false, 'out of earshot');
  assert.equal(voices.say('nonsense', 0, 0), false);
  /* footsteps have their own limiter */
  now = 30;
  assert.equal(voices.step(1, 1, 1), true);
  assert.equal(voices.step(1, 1, 1), false);
  now = 30.2;
  assert.equal(voices.step(1, 1, 1), true);
  /* nothing plays, and nothing throws, when audio is off */
  const mute = fakeSfx();
  mute.audio = () => null;
  const quiet = createCreatureVoices(mute, () => 0);
  assert.equal(quiet.say('moo', 1, 1), false);
  assert.equal(mute.log.length, 0);
});

/* ---------- regressions from the behaviour review ---------- */

/* a wall along x = 0: everything must stay at x >= 0 */
const seeded = (n) => () => { n = (n * 16807) % 2147483647; return n / 2147483647; };

test('a wanderer that touches a wall turns clear of it instead of jittering against it', () => {
  assert.equal(turnAway(1.2, 0, 0, 0.5), 1.2, 'no push, no change');
  assert.equal(turnAway(Math.PI / 2, 1, 0, 0.9), Math.PI / 2, 'already leading away: the heading is kept');
  for (const r of [0, 0.3, 0.7, 1]) {
    const d = turnAway(-Math.PI / 2, 1, 0, r);
    assert.ok(Math.sin(d) > 0.5, 'heading into the wall is swapped for one that leads clear');
  }
  for (const kind of ['cow', 'elephant', 'horse', 'sheep', 'lion', 'penguin', 'chicken']) {
    const W = FLIGHT[kind], times = [];
    for (let run = 1; run <= 25; run++) {
      const rand = seeded(run * 7919), S = { v: 0, yaw: -Math.PI / 2, go: 0 };
      let x = 0, dir = -Math.PI / 2, t = 0;
      for (; t < 60 && x < 1.5; t += 1 / 60) {
        steerStep(S, dir, W.walk, 1 / 60, W.turn, W.acc);
        x += Math.sin(S.yaw) * S.go / 60;
        if (x < 0) { dir = turnAway(dir, -x, 0, rand()); x = 0; }
      }
      times.push(t);
    }
    times.sort((a, b) => a - b);
    assert.ok(times[12] < 10 && times[24] < 20, kind + ' median ' + times[12].toFixed(1) + ' s, worst ' + times[24].toFixed(1) + ' s');
  }
});

test('a villager against a wall finishes turning round before giving up on the walk', () => {
  assert.ok(facing(0, 0, 5) && facing(0.9, 0, 5));
  assert.ok(!facing(Math.PI, 0, 5) && !facing(-1.2, 0, 5));
  const S = { v: 0, yaw: -Math.PI / 2, go: 0 };
  let x = 0, z = 0, t = 0;
  for (; t < 10 && x < 1.5; t += 1 / 60) {
    steerStep(S, Math.atan2(5 - x, 1 - z), 1.3, 1 / 60, 5.5, 7);
    x += Math.sin(S.yaw) * S.go / 60;
    z += Math.cos(S.yaw) * S.go / 60;
    if (x < 0) { x = 0; assert.ok(!facing(S.yaw, 5 - x, 1 - z), 'must not give up while still turning away'); }
  }
  assert.ok(t < 4, 'clear of the wall in ' + t.toFixed(1) + ' s');
});

test('birds let a walking player into lift reach but flush early from a runner', () => {
  assert.ok(flushDistance(5.8, false) < 2.75 - 1);
  assert.ok(flushDistance(9.5, false) > 6);
  assert.ok(flushDistance(9.5, true) < 2);
});

test('a stalking cat sinks low but keeps its paws on the ground', () => {
  for (const key of ['lion', 'tiger']) for (const speed of [0, 1.9]) {
    const H = PROFILES[key].leg, m = newMotion({ x: 0, z: 1 }), e = quadruped(1);
    for (const l of e.g.userData.legs) {
      l.position.y = H;
      const paw = new THREE.Object3D(); paw.position.y = -H; l.add(paw);
    }
    let base = 9, low = 9;
    const run = (state) => {
      e.state = state;
      let min = 9;
      for (let i = 0; i < 240; i++) {
        e.g.position.z += speed / 60;
        m.animate(e, key, 1 / 60, i / 60);
        if (i < 120) continue;
        e.g.updateMatrixWorld(true);
        for (const l of e.g.userData.legs) min = Math.min(min, l.children[0].matrixWorld.elements[13]);
      }
      return min;
    };
    base = run('walk'); low = run('stalk');
    assert.ok(e.g.userData.rig.position.y < -0.25 * H, key + ' still crouches visibly');
    assert.ok(low > base - 0.05, key + ' at ' + speed + ' m/s: paws at ' + low.toFixed(3) + ', walking ' + base.toFixed(3));
  }
});
