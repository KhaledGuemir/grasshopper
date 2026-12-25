import test from 'node:test';
import assert from 'node:assert/strict';

import { createMountains, FLOOR } from '../lib/world/mountains.js';
import { mulberry32 } from '../lib/world/rng.js';
import { createClimb, fallDamage, CLIMB } from '../lib/world/climb.js';
import { createMover, stepMover, collideMover } from '../lib/world/locomotion.js';

function plan(seed) {
  const r = mulberry32(seed ^ 0x1234), rnd = (a, b) => a + r() * (b - a), out = [];
  [[-345, -495, 6], [510, 375, 5], [-570, 390, 4], [150, -645, 4]].forEach(([x, z, n]) => {
    for (let i = 0; i < n; i++) { const a = rnd(0, Math.PI * 2), d = rnd(0, 70), q = rnd(55, 105); out.push({ x: x + Math.cos(a) * d, z: z + Math.sin(a) * d, r: q, h: q * rnd(1.7, 2.3) }); }
  });
  return out;
}
const mounts = plan(4242), land = createMountains(4242, mounts), climb = createClimb(); climb.setLand(land, mounts);

/* the game's own order: walk, then slopes, then the mover hears about collisions */
function walker(x, z) {
  const b = { x, z, gy: 0, jy: 0, jv: 0, kx: 0, kz: 0, walkT: 0, inCave: false }, m = createMover();
  climb.place(b);
  b.m = m; b.worst = 0;
  b.go = (tx, tz, o = {}) => {
    const dt = o.dt || 1 / 60, dx = tx - b.x, dz = tz - b.z, yaw = Math.atan2(-dx, -dz), idle = o.idle;
    const px = b.x, pz = b.z, y = b.gy + b.jy;
    stepMover(m, b, { ix: 0, iy: idle ? 0 : 1, yaw, sprint: !!o.sprint, jump: !!o.jump && !b.sliding }, { inWater: false, heavy: 1, tower: false, ctl: 1 }, dt);
    const wx = b.x, wz = b.z, e = climb.step(b, px, pz, dt);
    collideMover(m, b, wx + e.dx, wz + e.dz, yaw);
    b.moved = Math.hypot(b.x - px, b.z - pz); b.dy = b.gy + b.jy - y;
    return e;
  };
  return b;
}
const follow = (b, pts, o, each) => {
  let t = 0;
  for (const p of pts) for (let i = 0; Math.hypot(p[0] - b.x, p[1] - b.z) > (o.near || 1); i++) { if (i > 1500) return { stuck: p, t }; const e = b.go(p[0], p[1], o); t += o.dt || 1 / 60; if (each) each(e); }
  return { t };
};

test('fall damage: none for a jump or a ledge, never lethal from full health', () => {
  assert.equal(fallDamage(1.2), 0); assert.equal(fallDamage(8), 0); assert.equal(fallDamage(12), 1); assert.equal(fallDamage(200), 6);
});

test('both trails of every massif can be walked up and down, at 60 and at 20 frames a second, without hopping', () => {
  for (const m of land.massifs) for (const r of m.routes) for (const dt of [1 / 60, 1 / 20]) {
    const top = m.tops.find((v) => v.main), up = r.slice().reverse(), b = walker(up[0][0], up[0][1]);
    let air = 0, rough = 0;
    const each = () => { if (b.jy > 0) air++; if (Math.abs(b.dy) > b.moved * 1.3 + 0.07) rough++; };
    let q = follow(b, up, { dt }, each); assert.ok(!q.stuck, 'stuck going up at ' + q.stuck); assert.ok(Math.abs(b.gy - top.h) < 2);
    q = follow(b, r, { dt, sprint: true }, each); assert.ok(!q.stuck, 'stuck going down at ' + q.stuck); assert.ok(b.gy < 3);
    assert.ok(air * dt < 0.5, 'off the ground for ' + air * dt); assert.equal(rough, 0);
  }
});

test('nobody walks up a cliff, however long they try', () => {
  const rng = mulberry32(5); let tried = 0;
  for (const m of land.massifs) for (let k = 0; k < 40; k++) {
    const a = rng() * 6.283, x = m.x + Math.cos(a) * m.half * 1.3, z = m.z + Math.sin(a) * m.half * 1.3, b = walker(x, z), top = m.tops.find((v) => v.main);
    for (let i = 0; i < 1500; i++) {
      const y = b.gy, px = b.x, pz = b.z; b.go(top.x, top.z, { jump: i % 40 < 3 });
      const d = Math.hypot(b.x - px, b.z - pz); if (b.jy === 0 && y > 0.5 && b.gy > y) assert.ok(b.gy - y < CLIMB.WALK * d + 0.56, `${b.gy - y} over ${d}`);
      assert.ok(Number.isFinite(b.x + b.z + b.gy + b.jy + b.jv));
    }
    tried++;
  }
  assert.ok(tried === 160);
});

test('on a slope too steep to stand on you slide down until it is not, and stop', () => {
  const rng = mulberry32(11); let n = 0;
  while (n < 60) {
    const m = land.massifs[n % 4], x = m.x + (rng() * 2 - 1) * m.half, z = m.z + (rng() * 2 - 1) * m.half; if (!(climb.steepAt(x, z) && land.heightAt(x, z) > 12)) continue; n++;
    const b = walker(x, z), h0 = b.gy; let slid = 0, worst = 0, up = 0, y = h0;
    for (let i = 0; i < 1800; i++) { const e = b.go(b.x, b.z - 1, { idle: true }); if (e.sliding) slid++; worst = Math.max(worst, b.moved * 60); up = Math.max(up, b.gy + b.jy - y); y = b.gy + b.jy; }
    assert.ok(slid > 0); assert.ok(b.gy < h0); assert.ok(worst < 9.5 * 1.12, 'speed ' + worst); assert.ok(up < 0.3);
    const x1 = b.x, z1 = b.z; for (let i = 0; i < 60; i++) b.go(b.x, b.z - 1, { idle: true }); assert.ok(Math.hypot(b.x - x1, b.z - z1) < 0.6, 'comes to rest');
  }
});

test('walking off a cliff is a fall with a landing, a drop and a damage', () => {
  let best = 0;
  for (const m of land.massifs) for (let k = 0; k < 32; k++) {
    const t = m.tops.find((v) => v.main), b = walker(t.x, t.z), a = k / 32 * 6.283; let fell = 0;
    for (let i = 0; i < 2400; i++) { const e = b.go(b.x + Math.cos(a), b.z + Math.sin(a), { sprint: true }); if (e.landed) { assert.ok(e.landed <= CLIMB.FALL_MAX + 1); fell = Math.max(fell, e.drop); } }
    best = Math.max(best, fell); assert.ok(b.gy < t.h);
  }
  assert.ok(best > 8, 'deepest fall ' + best);
});

test('a jump on the flat and on a slope lands where the ground is', () => {
  const m = land.massifs[0], r = m.routes[0], p = r[Math.floor(r.length / 2)], q = r[Math.floor(r.length / 2) - 4], b = walker(p[0], p[1]);
  let landed = 0, top = 0; for (let i = 0; i < 90 && !landed; i++) { const e = b.go(q[0], q[1], { jump: i < 20 }); top = Math.max(top, b.jy); landed = e.landed || b.m.landed; }
  assert.ok(landed > 2 && top > 0.5 && b.jy === 0); assert.ok(Math.abs(b.gy - land.heightAt(b.x, b.z)) < 1e-9);
  /* away from the mountains nothing at all is touched */
  const c = walker(0, 0); for (let i = 0; i < 200; i++) { const e = c.go(1e3, 0, { jump: i % 50 === 0 }); assert.equal(e.dx, 0); assert.equal(e.dz, 0); assert.equal(e.landed, 0); assert.equal(c.gy, 0); }
});

const world = (m, a, l) => [m.x + m.ux * a - m.uz * l, m.z + m.uz * a + m.ux * l];
test('caves: in by one mouth, out by the other, head below the roof even when hopping', () => {
  for (const jump of [false, true]) for (const c of land.caves) {
    const s = world(c.mouths[0], -10, 0), b = walker(s[0], s[1]); let deep = 0;
    const pts = [world(c.mouths[0], 6, 0)];
    if (c.mouths.length > 1) { c.pieces.slice(2).forEach((P) => pts.push([P[4], P[5]])); pts.push(world(c.mouths[1], -10, 0)); }
    else { c.pieces.slice(1, 5).forEach((P) => pts.push([P[4], P[5]])); c.pieces.slice(1, 5).reverse().forEach((P) => pts.push([P[0], P[1]])); pts.push(world(c.mouths[0], -10, 0)); }
    const q = follow(b, pts, { near: 2.6, jump, sprint: true }, () => {
      if (!b.inCave) { assert.ok(b.gy + b.jy < 1.5, 'on the roof'); return; }
      deep = Math.max(deep, land.insideAt(b.x, b.z)); const roof = land.roofAt(b.x, b.z);
      assert.ok(b.gy === FLOOR && b.gy + b.jy + CLIMB.EYE < roof, `eye ${b.jy + 1.75} roof ${roof}`);
    });
    assert.ok(!q.stuck, 'stuck ' + q.stuck); assert.equal(deep, 1); assert.equal(b.inCave, false);
  }
});

test('the frame of a cave mouth is solid from outside', () => {
  for (const c of land.caves) for (const m of c.mouths) for (const l of [-4.4, -3.2, 3.2, 4.4]) {
    const s = world(m, -7, l), b = walker(s[0], s[1]);
    for (let i = 0; i < 200; i++) { const t = world(m, 6, l); b.go(t[0], t[1]); const a = (b.x - m.x) * m.ux + (b.z - m.z) * m.uz, q = Math.abs((b.z - m.z) * m.ux - (b.x - m.x) * m.uz); assert.ok(a < -2 || q < 2.4 || b.gy > 2, `${a} ${q}`); }
  }
});

test('horses take gentle slopes and refuse steep ones and caves', () => {
  let refused = 0, high = 0;
  for (const m of land.massifs) for (let k = 0; k < 24; k++) {
    const a = k / 24 * 6.283, p = { x: m.x + Math.cos(a) * m.half * 1.4, z: m.z + Math.sin(a) * m.half * 1.4 };
    for (let i = 0; i < 1500; i++) { const ox = p.x, oz = p.z, h = land.heightAt(ox, oz), dx = m.x - ox, dz = m.z - oz, l = Math.hypot(dx, dz); p.x += dx / l * 0.18; p.z += dz / l * 0.18; if (!climb.mount(p, ox, oz)) { refused++; assert.deepEqual([p.x, p.z], [ox, oz]); break; } assert.ok(land.heightAt(p.x, p.z) - h < 0.45); assert.ok(!(land.caveDepth(p.x, p.z) > 0 && h < 2)); high = Math.max(high, h); }
  }
  assert.ok(refused > 90); assert.ok(high > 1, 'some slopes are taken: ' + high);
});

const beast = (x, z) => ({ g: { position: { x, y: 0, z }, rotation: { y: 0 } } });
test('animals are lifted on to the foot, turn at steep ground, stay out of caves; carried ones stay up', () => {
  const rng = mulberry32(3);
  for (const m of land.massifs) for (let k = 0; k < 30; k++) {
    const a = rng() * 6.283, e = beast(m.x + Math.cos(a) * m.half * 1.4, m.z + Math.sin(a) * m.half * 1.4), p = e.g.position;
    for (let i = 0; i < 1200; i++) { climb.under(e); assert.ok(Math.abs(p.y) < 1e-9); const dx = m.x - p.x, dz = m.z - p.z, l = Math.hypot(dx, dz); p.x += dx / l * 0.1; p.z += dz / l * 0.1; climb.over(e); assert.ok(Math.abs(p.y - land.heightAt(p.x, p.z)) < 1e-9); assert.ok(!e.inCave); }
  }
  const t = land.massifs[1].tops.find((v) => v.main), e = beast(t.x, t.z); climb.rest(e, 0.4, false); assert.ok(Math.abs(e.g.position.y - t.h) < 1); assert.ok(e.onHill);
  climb.under(e); assert.equal(climb.skip, true); climb.over(e); assert.equal(climb.skip, false); assert.ok(Math.abs(e.g.position.y - t.h) < 1);
  /* thrown off the top it keeps its height until it meets the ground */
  e.knock = 3; let y = e.g.position.y, vy = 6, worst = 0;
  for (let i = 0; i < 900; i++) { climb.under(e); e.g.position.x += 0.1; vy -= 0.4; const was = e.g.position.y; e.g.position.y = Math.max(0, was + vy / 60); if (e.g.position.y === 0) vy = 0; climb.over(e); worst = Math.max(worst, Math.abs(e.g.position.y - y)); y = e.g.position.y; }
  assert.ok(worst < 1.4, 'jumped by ' + worst);
  const c = land.caves[0], q = beast(c.rooms[0].x + 3, c.rooms[0].z); climb.rest(q, 0.4, true); assert.ok(q.inCave && q.g.position.y === FLOOR);
});

test('rock stops rays from outside and inside, air does not', () => {
  const m = land.massifs[0], t = m.tops.find((v) => v.main), c = land.caves[0].rooms[0];
  const d = climb.rock(m.x + m.half * 1.5, 1.7, m.z, -1, 0, 0, 500); assert.ok(d < m.half * 1.5 && d > 5);
  assert.equal(climb.rock(t.x, t.h + 2, t.z, 0, 1, 0, 90), 90); assert.ok(climb.rock(t.x, t.h + 1.7, t.z, 0, -1, 0, 90) < 2.2);
  for (let k = 0; k < 12; k++) { const a = k / 12 * 6.283, r = climb.rock(c.x + 2, 1.7, c.z, Math.cos(a), 0, Math.sin(a), 90); assert.ok(r > 5 && r < 60, 'wall at ' + r); }
  assert.ok(climb.rock(c.x + 2, 1.7, c.z, 0, 1, 0, 90) < 10); assert.equal(climb.rock(0, 1.7, 0, 1, 0, 0, 90), 90);
});

test('the camera arm never ends inside rock', () => {
  const rng = mulberry32(8);
  const probe = (x, y, z) => { climb.clip(1e6, 0, 0, { x: 0, y: 0, z: 0 }, 0); const a = rng() * 6.283, p = rng() * 1.6 - 0.8, cam = { x: x + Math.cos(a) * Math.cos(p) * 4.6, y: y + Math.sin(p) * 4.6, z: z + Math.sin(a) * Math.cos(p) * 4.6 }; climb.clip(x, y, z, cam, 1 / 60); assert.ok(!climb.solid(cam.x, cam.y, cam.z)); };
  for (const m of land.massifs) for (const r of m.routes) for (const q of r) probe(q[0], land.heightAt(q[0], q[1]) + 1.28, q[1]);
  for (const c of land.caves) for (const P of c.pieces) for (let i = 0; i < 60; i++) probe(P[0], 1.33, P[1]);
});

test('the host tells the cave from the slope above it, and does not believe a walk through rock', () => {
  const c = land.caves[0], r = c.rooms[0], m = c.mouths[0], h = land.heightAt(r.x, r.z), a = { x: r.x, z: r.z, gy: 0, inCave: false };
  assert.equal(climb.judge(a, h, false), false); assert.deepEqual([a.gy, a.inCave], [h, false]);
  assert.equal(climb.judge(a, FLOOR, false), true, 'sank through the mountain'); assert.deepEqual([a.gy, a.inCave], [h, false]);
  assert.equal(climb.judge(a, FLOOR, true), false, 'after a teleport the host allowed'); assert.deepEqual([a.gy, a.inCave], [FLOOR, true]);
  assert.equal(climb.judge(a, h, false), true, 'rose through the roof'); assert.equal(a.inCave, true);
  const p = world(m, 5, 0), b = { x: p[0], z: p[1], gy: 0, inCave: false }; assert.equal(climb.judge(b, 0.05, false), false); assert.equal(b.inCave, true);
  Object.assign(b, { x: 0, z: 0 }); assert.equal(climb.judge(b, 0, false), false); assert.deepEqual([b.gy, b.inCave], [0, false]);
});

/* some worlds have hollows with walls all round, too steep to walk up */
const HOLLOWS = [[3, -569.4, 417], [7, -616.3, 391.8], [11, 204.4, -651.4], [99, -392.7, -480.9], [1, 129.3, -603.5]];
test('a player who ends up in a hollow with steep sides all round can scramble out, but not up a mountain', () => {
  for (const [seed, x, z] of HOLLOWS) {
    const ms = plan(seed), other = createMountains(seed, ms); climb.setLand(other, ms);
    try {
      assert.ok(climb.penned(x, z, true), `seed ${seed}: this is a hollow`);
      let out = 0;
      for (let k = 0; k < 8; k++) {
        const b = walker(x, z), a = (k * Math.PI) / 4, y = b.gy; let most = 0, run = 0;
        for (let i = 0; i < 2400; i++) { b.go(b.x + Math.cos(a), b.z + Math.sin(a)); run = b.scramble ? run + b.moved : 0; most = Math.max(most, run); if (!b.scramble && !b.sliding && Math.hypot(b.x - x, b.z - z) > 9 && !climb.penned(b.x, b.z)) { out++; break; } }
        assert.ok(most < 30, `seed ${seed}: scrambled ${most} m in one go`); assert.ok(Number.isFinite(y + b.gy));
      }
      assert.ok(out >= 3, `seed ${seed}: only ${out} of 8 headings lead out`);
    } finally { climb.setLand(land, mounts); }
  }
});

test('the foot of a cliff, a ledge and a trail are not hollows', () => {
  for (const m of land.massifs) {
    for (const r of m.routes) for (let i = 0; i < r.length; i += 5) assert.ok(!climb.penned(r[i][0], r[i][1]));
    for (let k = 0; k < 24; k++) { const a = (k / 24) * 6.283; let d = m.half * 1.4; while (d > 0 && land.heightAt(m.x + Math.cos(a) * d, m.z + Math.sin(a) * d) < 0.5) d -= 1; assert.ok(!climb.penned(m.x + Math.cos(a) * d, m.z + Math.sin(a) * d)); }
  }
});
