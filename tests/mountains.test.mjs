import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createMountains, clusterMounts, FLOOR } from '../lib/world/mountains.js';
import { mulberry32 } from '../lib/world/rng.js';

const LIMIT = Math.tan((38 * Math.PI) / 180);

/* a plan like the game's: 19 mountains in four clusters, plus what they must not cover */
function plan(seed) {
  const r = mulberry32(seed ^ 0x1234), rnd = (a, b) => a + r() * (b - a), out = [];
  [[-345, -495, 6], [510, 375, 5], [-570, 390, 4], [150, -645, 4]].forEach(([x, z, n]) => {
    for (let i = 0; i < n; i++) { const a = rnd(0, Math.PI * 2), d = rnd(0, 70), q = rnd(55, 105); out.push({ x: x + Math.cos(a) * d, z: z + Math.sin(a) * d, r: q, h: q * rnd(1.7, 2.3) }); }
  });
  return out;
}
const AVOID = [[-120, -330, 21], [-430, -230, 20], [370, 230, 20], [120, 480, 20], [-150, -165, 90], [0, -400, 85], [450, -40, 85], [-450, 60, 85], [225, 172, 85]].map(([x, z, r]) => ({ x, z, r }));
const RIVERS = [
  { w: 10, pts: [[330, 180], [480, 120], [620, 60], [806, 10]] }, { w: 9, pts: [[-120, -330], [-80, -480], [-40, -630], [0, -806]] },
  { w: 8, pts: [[-430, -230], [-540, -300], [-650, -370], [-701, -397]] }, { w: 9, pts: [[-70, 330], [-160, 470], [-215, 610], [-267, 757]] },
  { w: 11, pts: [[66, -510], [60, -496], [52, -480], [56, -456]] },
];
const build = (seed) => createMountains(seed, plan(seed), { springs: [{ x: 66, z: -510 }], avoid: AVOID, rivers: RIVERS });
const lands = new Map([1, 2, 3, 4242].map((s) => [s, build(s)]));

test('the same seed builds the same mountains, another seed others', () => {
  assert.deepEqual([build(1).stats.hash, build(1).stats.caveHash], [lands.get(1).stats.hash, lands.get(1).stats.caveHash]);
  assert.notEqual(lands.get(1).stats.hash, lands.get(2).stats.hash);
  /* pinned: if this changes, players on different builds see different mountains */
  assert.equal(lands.get(4242).stats.hash, 'e98cb632');
  assert.equal(lands.get(4242).stats.caveHash, 'b414daa9');
});

test('only arithmetic that every browser does alike', () => {
  const src = readFileSync(new URL('../lib/world/mountains.js', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const used = new Set([...src.matchAll(/Math\.(\w+)/g)].map((m) => m[1]));
  for (const f of used) assert.ok(['sqrt', 'floor', 'abs', 'min', 'max', 'imul'].includes(f), 'Math.' + f);
  assert.ok(!/\*\*|Math\.random|from 'three'/.test(src));
});

test('the plan is not changed, clusters are found, budgets hold', () => {
  const p = plan(5), copy = JSON.stringify(p), land = createMountains(5, p);
  assert.equal(JSON.stringify(p), copy);
  assert.deepEqual(clusterMounts(p).map((c) => c.length), [6, 5, 4, 4]);
  for (const l of [land, ...lands.values()]) {
    assert.equal(l.massifs.length, 4); assert.ok(l.stats.triangles + l.stats.caveTriangles < 62000);
    for (const m of [...l.massifs, ...l.caves]) assert.ok(m.position.every(Number.isFinite) && m.color.every((v) => v >= 0));
  }
});

/* flood over 0.8 m steps from the flat ground, staying within 16 m of one trail */
function reaches(land, m, trail) {
  const S = 0.8, n = Math.ceil((m.half * 2) / S) + 20, ox = m.x - m.half - 8, oz = m.z - m.half - 8, seen = new Uint8Array(n * n), q = [];
  const ok = (x, z) => trail.some((p) => (p[0] - x) ** 2 + (p[1] - z) ** 2 < 256) && land.slopeAt(x, z) < LIMIT;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (land.heightAt(ox + i * S, oz + j * S) === 0 && ok(ox + i * S, oz + j * S)) { seen[j * n + i] = 1; q.push(j * n + i); }
  while (q.length) {
    const k = q.pop(), i = k % n, j = Math.floor(k / n), h = land.heightAt(ox + i * S, oz + j * S);
    for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const u = i + a, v = j + b; if (u < 0 || v < 0 || u >= n || v >= n || seen[v * n + u]) continue;
      const x = ox + u * S, z = oz + v * S; if (!ok(x, z) || Math.abs(land.heightAt(x, z) - h) > LIMIT * S + 0.05) continue;
      seen[v * n + u] = 1; q.push(v * n + u);
    }
  }
  const t = m.tops.find((v) => v.main); return !!seen[Math.round((t.z - oz) / S) * n + Math.round((t.x - ox) / S)];
}
test('two trails lead from the foot to the top of every massif, never steeper than 38 degrees', () => {
  for (const [seed, land] of lands) land.massifs.forEach((m, i) => m.routes.forEach((r, k) => assert.ok(reaches(land, m, r), `seed ${seed} massif ${i} trail ${k}`)));
});

test('summits are level enough to stand on, cliffs are not', () => {
  for (const land of lands.values()) for (const m of land.massifs) {
    const t = m.tops.find((v) => v.main);
    for (const [a, b] of [[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2]]) assert.ok(Math.abs(land.heightAt(t.x + a, t.z + b) - t.h) < 1.1);
    let steep = 0, all = 0;
    for (let x = -m.half; x < m.half; x += 4) for (let z = -m.half; z < m.half; z += 4) if (land.heightAt(m.x + x, m.z + z) > 5) { all++; if (land.slopeAt(m.x + x, m.z + z) > LIMIT) steep++; }
    assert.ok(steep / all > 0.45, 'mostly cliffs: ' + steep / all);
  }
});

test('heightAt is the drawn surface, meets the plain without a step, and is 0 beyond', () => {
  const land = lands.get(4242), rng = mulberry32(9);
  for (const m of land.massifs) {
    for (let n = 0; n < 3000; n++) {                                  /* points on drawn facets of the slope */
      const k = Math.floor(rng() * m.land) * 9, v = m.position, a = 0.2 + rng() * 0.3, b = 0.2 + rng() * 0.3, c = 1 - a - b;
      const x = m.x + v[k] * a + v[k + 3] * b + v[k + 6] * c, y = v[k + 1] * a + v[k + 4] * b + v[k + 7] * c, z = m.z + v[k + 2] * a + v[k + 5] * b + v[k + 8] * c;
      const area = (v[k + 3] - v[k]) * (v[k + 8] - v[k + 2]) - (v[k + 5] - v[k + 2]) * (v[k + 6] - v[k]); if (Math.abs(area) < 0.02) continue;
      const h = land.heightAt(x, z); assert.ok(Math.abs(h - y) < 0.02 * (1 + land.slopeAt(x, z)), `${h} ${y}`);
    }
    for (let n = 0; n < 3000; n++) {
      const x = m.x + (rng() * 2.4 - 1.2) * m.half, z = m.z + (rng() * 2.4 - 1.2) * m.half, h = land.heightAt(x, z);
      if (h === 0) for (const [a, b] of [[0.1, 0], [-0.1, 0], [0, 0.1], [0, -0.1]]) assert.ok(land.heightAt(x + a, z + b) < 0.2);
      if (h > 0) assert.ok(land.near(x, z));
    }
  }
  assert.equal(land.heightAt(0, 0), 0); assert.equal(land.slopeAt(0, 0), 0); assert.equal(land.near(0, 0, 10), false);
});

test('rivers, lakes and towns stay uncovered', () => {
  for (const land of lands.values()) {
    for (const R of RIVERS) for (let i = 1; i < R.pts.length; i++) for (let s = 0; s <= 1; s += 0.02) for (const o of [-R.w / 2 - 2, 0, R.w / 2 + 2]) {
      const [a, b] = [R.pts[i - 1], R.pts[i]], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz); assert.equal(land.heightAt(a[0] + dx * s - dz / l * o, a[1] + dz * s + dx / l * o), 0);
    }
    for (const c of AVOID) for (let a = 0; a < 6.3; a += 0.1) for (const q of [0.5, 1]) assert.equal(land.heightAt(c.x + Math.cos(a) * c.r * q, c.z + Math.sin(a) * c.r * q), 0);
  }
});

const world = (m, a, l) => ({ x: m.x + m.ux * a - m.uz * l, z: m.z + m.uz * a + m.ux * l });
test('there are two caves, one with two mouths; every mouth opens on level, open ground', () => {
  for (const land of lands.values()) {
    assert.deepEqual(land.caves.map((c) => c.mouths.length), [2, 1]); assert.notEqual(land.caves[0].massif, land.caves[1].massif);
    for (const c of land.caves) { assert.ok(c.rooms[0].r >= 10); for (const m of c.mouths) for (let a = -20; a < -2.7; a += 0.3) { const p = world(m, a, 0); assert.ok(land.heightAt(p.x, p.z) < 0.12, 'approach'); assert.equal(land.caveDepth(p.x, p.z) > 0, false); } }
  }
});

test('nothing of a cave pokes out of its mountain', () => {
  for (const land of lands.values()) for (const c of land.caves) for (let i = 0; i < c.position.length; i += 3) {
    const x = c.position[i] + c.x, y = c.position[i + 1], z = c.position[i + 2] + c.z;
    if (y < 0.2 || c.mouths.some((m) => Math.hypot(x - m.x, z - m.z) < 5.5)) continue;                      /* there the frame hides it */
    assert.ok(land.heightAt(x, z) - y > 0.8, `${land.heightAt(x, z) - y}`);
  }
});

/* walk with resolveGround and pushCave exactly as stage 2 should */
function walker(land, p) {
  const s = { ...p, y: 0, cave: false }, g = { y: 0, cave: false };
  s.go = (dx, dz) => {
    s.x += dx; s.z += dz; if (s.cave) land.pushCave(s, 0.5);
    land.resolveGround(s.x, s.z, s.y, s.cave, g); s.y = g.y; s.cave = g.cave;
  };
  return s;
}
test('you can walk in by one mouth, through the hall and out by the other', () => {
  for (const land of lands.values()) {
    const c = land.caves[0], w = walker(land, world(c.mouths[0], -12, 0));
    const stops = [world(c.mouths[0], 6, 0)];
    c.pieces.slice(2).forEach((P) => stops.push({ x: P[4], z: P[5] })); stops.push(world(c.mouths[1], -12, 0));
    let deepest = 0;
    for (const t of stops) for (let i = 0; i < 1500; i++) {
      const dx = t.x - w.x, dz = t.z - w.z, d = Math.hypot(dx, dz); if (d < 2.4) break;
      w.go(dx / d * 0.1 - dz / d * 0.03, dz / d * 0.1 + dx / d * 0.03); assert.ok(w.y < 0.2, 'never jumps on to the roof: ' + w.y);
      deepest = Math.max(deepest, w.cave ? land.insideAt(w.x, w.z) : 0);
    }
    const end = stops[stops.length - 1]; assert.ok(Math.hypot(w.x - end.x, w.z - end.z) < 3); assert.equal(w.cave, false); assert.equal(deepest, 1);
  }
});

test('the walls hold against somebody who keeps running into them', () => {
  const rng = mulberry32(77);
  for (const land of lands.values()) for (const c of land.caves) {
    const w = walker(land, { x: c.rooms[0].x + 4, z: c.rooms[0].z }); w.cave = true;
    for (let run = 0; run < 150; run++) {
      const u = rng() * 6.283, dx = Math.cos(u) * 0.45, dz = Math.sin(u) * 0.45;
      for (let i = 0; i < 60; i++) {
        w.go(dx, dz);
        if (!w.cave) { assert.ok(c.mouths.some((m) => Math.hypot(w.x - m.x, w.z - m.z) < 4.2), 'left through rock'); w.x = c.rooms[0].x + 4; w.z = c.rooms[0].z; w.y = FLOOR; w.cave = true; break; }
        const porch = c.mouths.some((m) => (w.x - m.x) * m.ux + (w.z - m.z) * m.uz < 0.1 && Math.hypot(w.x - m.x, w.z - m.z) < 4);
        assert.ok(porch || land.caveDepth(w.x, w.z) > 0.3 - 1e-6, 'in the wall');
        for (const q of c.posts) assert.ok(Math.hypot(w.x - q.x, w.z - q.z) > q.r + 0.2);
      }
    }
  }
});

test('on the mountain above a cave you stay on the mountain; in it you stay in it', () => {
  for (const land of lands.values()) for (const c of land.caves) {
    const { x, z } = c.rooms[0], h = land.heightAt(x, z), out = {};
    assert.ok(h > land.roofAt(x, z) + 2);
    assert.deepEqual({ ...land.resolveGround(x, z, h, false, out) }, { y: h, cave: false });
    assert.deepEqual({ ...land.resolveGround(x, z, h + 3, true, out) }, { y: h, cave: false });
    assert.deepEqual({ ...land.resolveGround(x, z, 0.05, true, out) }, { y: FLOOR, cave: true });
    assert.deepEqual({ ...land.resolveGround(x, z, 1.2, false, out) }, { y: FLOOR, cave: true });        /* a peer who only sent a height */
    assert.equal(land.insideAt(0, 0), 0); assert.equal(land.roofAt(0, 0), 0);
    const p = { x: 0, z: 0 }; assert.equal(land.pushCave(p, 0.5), false);
  }
});

test('no bottomless shafts: deep inside a massif the surface never drops to the valley floor', () => {
  for (const seed of [1, 2, 3, 4242, 7, 99]) {
    const land = lands.get(seed) || build(seed), mounts = plan(seed);
    const deep = (x, z) => mounts.some((m) => Math.hypot(m.x - x, m.z - z) < m.r * 0.6);
    let checked = 0;
    for (const m of land.massifs) for (let i = 0; i < m.position.length; i += 3) {
      const x = m.x + m.position[i], z = m.z + m.position[i + 2];
      if (deep(x, z)) { checked++; assert.ok(m.position[i + 1] > 3, `seed ${seed}: shaft at ${x.toFixed(1)}, ${z.toFixed(1)}`); }
    }
    assert.ok(checked > 1000);
  }
});
