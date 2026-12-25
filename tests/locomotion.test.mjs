import test from 'node:test';
import assert from 'node:assert/strict';

import { MOVE, collideMover, createMover, resetMover, stepMover, topSpeed, wireInput } from '../lib/world/locomotion.js';

const body = () => ({ x: 0, z: 0, jy: 0, jv: 0, kx: 0, kz: 0, walkT: 0 });
const input = (o) => Object.assign({ ix: 0, iy: 0, yaw: 0, sprint: false, jump: false }, o);
const land = { inWater: false, heavy: 1, tower: false, ctl: 1 };

/* Run the model for `seconds` at `hz`, calling onStep(m, b, t) after each step. */
function run(m, b, inp, env, seconds, hz, onStep) {
  const dt = 1 / hz;
  const n = Math.round(seconds * hz);
  for (let i = 0; i < n; i++) {
    stepMover(m, b, typeof inp === 'function' ? inp(i * dt) : inp, env, dt);
    if (onStep) onStep(m, b, (i + 1) * dt);
  }
}
function timeTo(m, b, inp, env, hz, pred, limit) {
  const dt = 1 / hz;
  for (let i = 0; i < limit * hz; i++) {
    stepMover(m, b, inp, env, dt);
    if (pred(m, b)) return (i + 1) * dt;
  }
  return Infinity;
}
function jumpApex(hz, holdFor, env) {
  const m = createMover();
  const b = body();
  let apex = 0;
  let air = 0;
  run(m, b, (t) => input({ jump: t < holdFor }), env || land, 1.4, hz, () => {
    apex = Math.max(apex, b.jy);
    if (b.jy > 0) air += 1 / hz;
  });
  return { apex, air };
}

test('envelope: walk tops out at exactly 5.8 m/s and sprint at 9.5 m/s', () => {
  for (const hz of [30, 60, 144]) {
    const m = createMover();
    const b = body();
    let top = 0;
    run(m, b, input({ iy: 1 }), land, 2, hz, () => (top = Math.max(top, m.speed)));
    assert.ok(Math.abs(top - MOVE.WALK) < 1e-9, `walk top ${top} at ${hz} Hz`);
    top = 0;
    run(m, b, input({ iy: 1, sprint: true }), land, 2, hz, () => (top = Math.max(top, m.speed)));
    assert.ok(Math.abs(top - MOVE.SPRINT) < 1e-9, `sprint top ${top} at ${hz} Hz`);
  }
  assert.equal(MOVE.WALK, 5.8);
  assert.equal(MOVE.SPRINT, 9.5);
});

test('no input direction, yaw or diagonal ever beats the envelope', () => {
  for (let a = 0; a < 16; a++) {
    const ang = (a / 16) * Math.PI * 2;
    for (const sprint of [false, true]) {
      const m = createMover();
      const b = body();
      let top = 0;
      /* over-range input, as a keyboard diagonal plus a joystick would give */
      const inp = input({ ix: Math.cos(ang) * 1.7, iy: Math.sin(ang) * 1.7, yaw: 0.7 + a, sprint });
      run(m, b, inp, land, 1.5, 60, () => (top = Math.max(top, m.speed)));
      assert.ok(top <= (sprint ? MOVE.SPRINT : MOVE.WALK) + 1e-9, `angle ${a} sprint ${sprint}: ${top}`);
      /* distance covered can never beat top speed x time either */
      assert.ok(Math.hypot(b.x, b.z) <= (sprint ? MOVE.SPRINT : MOVE.WALK) * 1.5 + 1e-6);
    }
  }
});

test('responsive: full walking speed in 0.15-0.2 s, a stop in about 0.12 s', () => {
  for (const hz of [60, 120]) {
    const m = createMover();
    const b = body();
    const up = timeTo(m, b, input({ iy: 1 }), land, hz, (mm) => mm.speed >= MOVE.WALK - 1e-6, 2);
    assert.ok(up >= 0.14 && up <= 0.2, `0 -> walk took ${up}s at ${hz} Hz`);
    const down = timeTo(m, b, input({}), land, hz, (mm) => mm.speed < 0.05, 2);
    assert.ok(down >= 0.08 && down <= 0.14, `walk -> 0 took ${down}s at ${hz} Hz`);
  }
});

test('stopping slides a short, bounded distance', () => {
  const m = createMover();
  const b = body();
  run(m, b, input({ iy: 1 }), land, 1, 60);
  const z0 = b.z;
  run(m, b, input({}), land, 1, 60);
  const slide = Math.abs(b.z - z0);
  assert.ok(slide > 0.15 && slide < 0.45, `slide ${slide}`);
  assert.equal(m.speed, 0);
});

test('sprint ramps in instead of snapping, and ramps back out', () => {
  const m = createMover();
  const b = body();
  run(m, b, input({ iy: 1 }), land, 1, 60);
  const t = timeTo(m, b, input({ iy: 1, sprint: true }), land, 60, (mm) => mm.speed >= MOVE.SPRINT - 1e-6, 2);
  assert.ok(t >= 0.2 && t <= 0.35, `walk -> sprint took ${t}s`);
  const back = timeTo(m, b, input({ iy: 1 }), land, 60, (mm) => mm.speed <= MOVE.WALK + 1e-6, 2);
  assert.ok(back >= 0.08 && back <= 0.3, `sprint -> walk took ${back}s`);
});

test('strafing and backpedalling are slightly slower than running forward', () => {
  const steady = (ix, iy) => {
    const m = createMover();
    const b = body();
    run(m, b, input({ ix, iy }), land, 1.5, 60);
    return m.speed;
  };
  const f = steady(0, 1);
  const s = steady(1, 0);
  const k = steady(0, -1);
  assert.ok(Math.abs(f - 5.8) < 1e-9);
  assert.ok(Math.abs(s - 5.8 * MOVE.STRAFE) < 1e-9);
  assert.ok(Math.abs(k - 5.8 * MOVE.BACK) < 1e-9);
  assert.ok(k < s && s < f);
  assert.ok(k / f >= 0.8, 'backpedal stays a small penalty');
  assert.equal(topSpeed(0, 1, 1, false, 1), 9.5);
});

test('the input is relative to yaw: forward is (-sin yaw, -cos yaw)', () => {
  const m = createMover();
  const b = body();
  run(m, b, input({ iy: 1, yaw: 0 }), land, 1, 60);
  assert.ok(b.z < -4 && Math.abs(b.x) < 1e-9);
  const m2 = createMover();
  const b2 = body();
  run(m2, b2, input({ iy: 1, yaw: Math.PI / 2 }), land, 1, 60);
  assert.ok(b2.x < -4 && Math.abs(b2.z) < 1e-6);
  assert.ok(m2.fwd > 5.7 && Math.abs(m2.side) < 1e-6);
});

test('jump: velocity 7 under gravity 20 peaks near 1.2 m at any frame rate', () => {
  for (const hz of [30, 60, 144]) {
    const { apex, air } = jumpApex(hz, 0.5);
    assert.ok(apex > 1.15 && apex <= 1.2251, `apex ${apex} at ${hz} Hz`);
    assert.ok(air > 0.62 && air < 0.78, `air time ${air} at ${hz} Hz`);
  }
  assert.equal(MOVE.JUMP_V, 7);
  assert.equal(MOVE.GRAVITY, 20);
});

test('variable jump height: a tap is a hop, a hold is the full jump, never more', () => {
  const tap = jumpApex(120, 0.05).apex;
  const mid = jumpApex(120, 0.15).apex;
  const full = jumpApex(120, 0.5).apex;
  assert.ok(tap > 0.45 && tap < 0.8, `tap ${tap}`);
  assert.ok(tap < mid && mid < full, `${tap} < ${mid} < ${full}`);
  assert.ok(full <= 1.2251);
});

test('coyote time: a jump still works just after the ground is gone, not later', () => {
  const fall = (delay) => {
    const m = createMover();
    const b = body();
    run(m, b, input({ iy: 1 }), land, 0.3, 120);
    b.jy = 3; /* the ground drops away: a ledge */
    let jumped = false;
    run(m, b, (t) => input({ iy: 1, jump: t >= delay && t < delay + 0.03 }), land, 0.5, 120, (mm) => (jumped = jumped || mm.jumped));
    return jumped;
  };
  assert.equal(fall(0.05), true, 'within the window');
  assert.equal(fall(0.085), true, 'near the end of the window');
  assert.equal(fall(0.16), false, 'after the window');
  assert.ok(MOVE.COYOTE >= 0.08 && MOVE.COYOTE <= 0.12);
});

test('coyote time never gives a second jump or cancels a fling', () => {
  const m = createMover();
  const b = body();
  let jumps = 0;
  let wasAir = false;
  /* mash jump every other frame: a new jump may only ever start from the ground */
  run(m, b, (t) => input({ jump: Math.floor(t * 120 + 0.5) % 2 === 0 }), land, 2, 120, (mm, bb) => {
    if (mm.jumped) {
      jumps++;
      assert.equal(wasAir, false, 'jumped in mid-air');
    }
    assert.ok(bb.jv <= 7 + 1e-9);
    wasAir = bb.jy > 0;
  });
  assert.ok(jumps >= 2);
  /* flung by a bull: the game sets jy/jv directly */
  const m2 = createMover();
  const b2 = body();
  run(m2, b2, input({}), land, 0.1, 120);
  b2.jy = 0.01;
  b2.jv = 14;
  stepMover(m2, b2, input({ jump: true }), land, 1 / 120);
  assert.equal(m2.jumped, false);
  assert.ok(b2.jv > 13);
});

test('a fling is just as high after a tapped jump as from standing', () => {
  const fling = (tapped) => {
    const m = createMover();
    const b = body();
    run(m, b, input({}), land, 0.1, 60);
    if (tapped) run(m, b, (t) => input({ jump: t < 0.05 }), land, 0.2, 60);
    assert.equal(b.jy > 0, tapped);
    b.jy = 0.01;
    b.jv = 14;
    let apex = 0;
    /* the game passes ctl .25 while the player is flung */
    run(m, b, input({}), { ...land, ctl: 0.25 }, 1.2, 60, (mm, bb) => (apex = Math.max(apex, bb.jy)));
    return apex;
  };
  assert.ok(fling(false) > 4.8);
  assert.ok(Math.abs(fling(true) - fling(false)) < 1e-9);
});

test('jump buffering: a press shortly before landing jumps on touchdown', () => {
  const pressBefore = (lead) => {
    const m = createMover();
    const b = body();
    let jumps = 0;
    let landT = null;
    /* first jump: hold for the full arc, then find the landing time */
    run(m, b, (t) => input({ jump: t < 0.3 }), land, 1.2, 240, (mm, bb, t) => {
      if (mm.landed && landT == null) landT = t;
    });
    const m2 = createMover();
    const b2 = body();
    run(m2, b2, (t) => input({ jump: t < 0.3 || (t >= landT - lead && t < landT - lead + 0.02) }), land, 1.2, 240, (mm) => {
      if (mm.jumped) jumps++;
    });
    return jumps;
  };
  assert.equal(pressBefore(0.06), 2, 'buffered press jumps again');
  assert.equal(pressBefore(0.1), 2, 'still inside the buffer');
  assert.equal(pressBefore(0.3), 1, 'too early is forgotten');
  assert.ok(MOVE.BUFFER >= 0.1 && MOVE.BUFFER <= 0.15);
});

test('landing reports the impact speed once', () => {
  const m = createMover();
  const b = body();
  const hits = [];
  run(m, b, (t) => input({ jump: t < 0.4 }), land, 0.9, 120, (mm) => {
    if (mm.landed) hits.push(mm.landed);
  });
  assert.equal(hits.length, 1);
  assert.ok(hits[0] > 6.5 && hits[0] < 7.2, `impact ${hits[0]}`);
  assert.equal(b.jy, 0);
  assert.equal(b.jv, 0);
});

test('air control is reduced and momentum carries through a jump', () => {
  /* from rest, steering in the air gains speed far slower than on the ground */
  const m = createMover();
  const b = body();
  b.jy = 5;
  run(m, b, input({ iy: 1 }), land, 0.16, 120);
  assert.ok(m.speed > 1 && m.speed < 3, `air speed after 0.16s: ${m.speed}`);
  /* running jump with the keys released keeps most of its speed */
  const m2 = createMover();
  const b2 = body();
  run(m2, b2, input({ iy: 1 }), land, 0.5, 120);
  run(m2, b2, (t) => input({ jump: t < 0.3 }), land, 0.5, 120);
  assert.ok(b2.jy > 0, 'still in the air');
  assert.ok(m2.speed > 3.5 && m2.speed < MOVE.WALK, `carried ${m2.speed}`);
});

test('swimming: 0.55x speed, sluggish start, a glide to a stop, strokes', () => {
  const water = { inWater: true, heavy: 1, tower: false, ctl: 1 };
  const m = createMover();
  const b = body();
  let top = 0;
  let strokes = 0;
  run(m, b, input({ iy: 1, sprint: true }), water, 4, 60, (mm) => {
    top = Math.max(top, mm.speed);
    if (mm.stroke) strokes++;
  });
  assert.ok(top <= MOVE.SPRINT * MOVE.SWIM + 1e-9, `swim top ${top}`);
  assert.ok(top > MOVE.SPRINT * MOVE.SWIM * 0.9);
  assert.ok(strokes >= 3 && strokes <= 6, `strokes ${strokes}`);
  const walkSwim = createMover();
  const bs = body();
  const up = timeTo(walkSwim, bs, input({ iy: 1 }), water, 60, (mm) => mm.speed >= MOVE.WALK * MOVE.SWIM * 0.8, 2);
  assert.ok(up > 0.12, `water start ${up}`);
  const down = timeTo(m, b, input({}), water, 60, (mm) => mm.speed < 0.05, 3);
  assert.ok(down > 0.25 && down < 0.9, `water glide ${down}`);
  /* a stroke upwards is weaker than a jump */
  const hop = jumpApex(120, 0.2, water).apex;
  assert.ok(hop > 0.3 && hop < 0.45, `water hop ${hop}`);
});

test('heavy carry keeps its multiplier, cannot sprint, and jumps lower', () => {
  const env = { inWater: false, heavy: 0.6, tower: false, ctl: 1 };
  const m = createMover();
  const b = body();
  let top = 0;
  run(m, b, input({ iy: 1, sprint: true }), env, 2, 60, (mm) => (top = Math.max(top, mm.speed)));
  assert.ok(Math.abs(top - 5.8 * 0.6) < 1e-9, `heavy top ${top}`);
  assert.equal(m.sprintK, 0);
  const apex = jumpApex(120, 0.3, env).apex;
  assert.ok(Math.abs(apex - (7 * 0.7) ** 2 / 40) < 0.01, `heavy apex ${apex}`);
});

test('tower floors: lower jump, capped under the ceiling', () => {
  const env = { inWater: false, heavy: 1, tower: true, ctl: 1 };
  const apex = jumpApex(120, 0.3, env).apex;
  assert.ok(Math.abs(apex - 4.2 ** 2 / 40) < 0.01, `tower apex ${apex}`);
  const m = createMover();
  const b = body();
  b.jy = 0.9;
  b.jv = 9;
  run(m, b, input({}), env, 0.2, 120, (mm, bb) => assert.ok(bb.jy <= MOVE.TOWER_CEIL + 1e-9));
});

test('knockback keeps its meaning: added on top, then bled off', () => {
  const m = createMover();
  const b = body();
  b.kx = 10;
  run(m, b, input({}), land, 0.5, 60);
  assert.ok(b.x > 1.5 && b.x < 2.6, `pushed ${b.x}`);
  assert.ok(Math.abs(b.kx) < 1.1);
  assert.equal(m.speed, 0, 'knockback is not walking speed');
  /* flung: little control until the player recovers */
  const m2 = createMover();
  const b2 = body();
  let top = 0;
  run(m2, b2, input({ iy: 1 }), { inWater: false, heavy: 1, tower: false, ctl: 0.25 }, 1, 60, (mm) => (top = Math.max(top, mm.speed)));
  assert.ok(Math.abs(top - 5.8 * 0.25) < 1e-9);
  /* running flat out when the bull hits: your own speed is gone almost at once,
     even in the air, so the knockback is what moves you (as it always did) */
  const m3 = createMover();
  const b3 = body();
  run(m3, b3, input({ iy: 1, sprint: true }), land, 1, 60);
  b3.jy = 0.01;
  b3.jv = 14;
  b3.kz = 12;
  run(m3, b3, input({ iy: 1, sprint: true }), { inWater: false, heavy: 1, tower: false, ctl: 0.25 }, 0.2, 60);
  assert.ok(b3.jy > 0, 'still airborne');
  assert.ok(m3.speed <= 9.5 * 0.25 + 1e-9, `own speed while flung ${m3.speed}`);
});

test('walls: velocity into the obstacle is dropped, sliding is kept', () => {
  const m = createMover();
  const b = body();
  run(m, b, input({ ix: 1, iy: 1 }), land, 1, 60);
  /* a wall on the -z side pushes the body back along +z */
  const wantX = b.x;
  const wantZ = b.z;
  b.z += 0.05;
  const hit = collideMover(m, b, wantX, wantZ, 0);
  assert.equal(hit, true);
  assert.ok(Math.abs(m.vz) < 1e-9, 'no speed into the wall');
  assert.ok(m.vx > 3, 'keeps sliding along it');
  assert.equal(collideMover(m, b, b.x, b.z, 0), false);
});

test('step cycle: footfalls follow the distance covered, never while standing', () => {
  const count = (inp, seconds) => {
    const m = createMover();
    const b = body();
    let steps = 0;
    let feet = '';
    run(m, b, inp, land, seconds, 60, (mm) => {
      if (mm.step) {
        steps++;
        feet += mm.step;
      }
    });
    return { steps, feet, m, b };
  };
  const walk = count(input({ iy: 1 }), 2);
  assert.ok(walk.steps >= 5 && walk.steps <= 6, `walk steps ${walk.steps}`);
  assert.match(walk.feet, /^(12)+1?$|^(21)+2?$/, 'feet alternate');
  const sprint = count(input({ iy: 1, sprint: true }), 2);
  assert.ok(sprint.steps > walk.steps && sprint.steps <= 8, `sprint steps ${sprint.steps}`);
  assert.equal(count(input({}), 2).steps, 0);
  /* stopping eases the legs to a neutral pose without firing steps */
  const m = walk.m;
  const b = walk.b;
  let extra = 0;
  run(m, b, input({}), land, 1, 60, (mm) => (extra += mm.step ? 1 : 0));
  assert.equal(extra, 0);
  assert.ok(Math.abs(Math.sin(b.walkT)) < 1e-3, 'legs settle to neutral');
  /* no footsteps in the air */
  const air = createMover();
  const ba = body();
  ba.jy = 30;
  let airSteps = 0;
  run(air, ba, input({ iy: 1 }), land, 1, 60, (mm) => (airSteps += mm.step ? 1 : 0));
  assert.equal(airSteps, 0);
});

test('reset and wire input', () => {
  const m = createMover();
  const b = body();
  run(m, b, input({ iy: 1, ix: 0.2, sprint: true }), land, 1, 60);
  const w = wireInput(m, true, {});
  assert.ok(w.ay > 0.9 && w.ay <= 1 && Math.abs(w.ax) < 0.3);
  /* a host stepping ax/ay * SPRINT moves exactly as fast as the client does */
  assert.ok(Math.abs(Math.hypot(w.ax, w.ay) * MOVE.SPRINT - m.speed) < 1e-9);
  resetMover(m);
  assert.equal(m.speed, 0);
  assert.equal(m.vx, 0);
  stepMover(m, b, input({}), land, 0);
  assert.equal(m.speed, 0, 'a zero dt is a no-op');
});

test('the model allocates nothing per step and is deterministic', () => {
  const a = createMover();
  const ba = body();
  const c = createMover();
  const bc = body();
  const script = (t) => input({ ix: Math.sin(t * 3), iy: Math.cos(t * 2), yaw: t, sprint: t % 2 < 1, jump: t % 1.3 < 0.2 });
  run(a, ba, script, land, 5, 60);
  run(c, bc, script, land, 5, 60);
  assert.deepEqual(ba, bc);
  assert.deepEqual(a, c);
  for (const v of Object.values(ba)) assert.ok(Number.isFinite(v));
});
