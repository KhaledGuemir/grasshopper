import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createGround } from '../lib/world/ground.js';
import { createPlantKit } from '../lib/world/plantkit.js';
import { createFlora } from '../lib/world/flora.js';
import { createGroundCover } from '../lib/world/groundcover.js';
import { createWind } from '../lib/fx/wind.js';

function world(seed, quality = 2, more) {
  const scene = new THREE.Scene(), wind = createWind({ THREE });
  const terra = createGround({ THREE, seed, quality, maskSize: 512 });
  terra.material('home', {}, { x: 0, z: 0, r: 938, grassR: 812 });
  if (more) more(terra);
  const kit = createPlantKit({ THREE, wind, seed });
  const flora = createFlora({ THREE, scene, kit, seed, quality });
  const lakes = [{ x: 30, z: 0, r: 20 }], solids = [{ x: -10, z: -10, r: 2 }];
  terra.bake({ lakes, solids });
  const cover = createGroundCover({ THREE, scene, kit, terra, seed, quality });
  return { scene, terra, kit, flora, cover, solids };
}
const settle = (w, x, z) => { for (let i = 0; i < 6000; i++) { w.cover.update(x, z, true); if (!w.cover.pending && w.cover.layers.every((L) => !L.dirty && !L.old)) return; } assert.fail('cover never settled'); };
const dump = (w, name) => {
  const m = w.cover.layers.find((L) => L.d.name === name).mesh, a = m.instanceMatrix.array, out = [];
  for (let i = 0; i < m.count; i++) out.push(a[i * 16 + 12].toFixed(3) + ',' + a[i * 16 + 14].toFixed(3));
  return out.sort();
};

test('ground cover is the same for every peer, whatever way they came', () => {
  const a = world(4242), b = world(4242), c = world(7);
  settle(a, 0, 0);
  settle(b, 300, 120); settle(b, 0, 0);
  assert.ok(dump(a, 'grass').length > 1000);
  assert.deepEqual(dump(a, 'grass'), dump(b, 'grass'));
  assert.deepEqual(dump(a, 'stone'), dump(b, 'stone'));
  settle(c, 0, 0);
  assert.notDeepEqual(dump(a, 'grass'), dump(c, 'grass'));
});

test('grass keeps off water and out of solids; lower tiers grow less', () => {
  const a = world(4242), s = {};
  settle(a, 0, 0);
  for (const name of ['grass', 'tuft', 'bush', 'fern']) for (const p of dump(a, name)) {
    const [x, z] = p.split(',').map(Number);
    assert.ok(a.terra.sample(x, z, s).wet > 0, name + ' in the lake at ' + p);
    assert.ok(Math.hypot(x + 10, z + 10) >= 2, name + ' inside a solid at ' + p);
  }
  const full = a.cover.stats.tris;
  a.cover.setQuality(1); settle(a, 0, 0);
  const half = a.cover.stats.tris;
  assert.ok(half < full * 0.65 && half > 0);
  a.cover.setQuality(0); settle(a, 0, 0);
  assert.ok(a.cover.stats.tris < half * 0.35);
});

test('flora shows detail near the player, silhouettes far off, nothing in the fog', () => {
  const w = world(4242);
  w.flora.add('pine', [{ x: 10, z: 0, s: 1 }, { x: 200, z: 0, s: 1 }, { x: 700, z: 0, s: 1 }]);
  const k = w.flora.kinds[0];
  w.flora.update(0, 0, false);
  assert.deepEqual([k.hi.count, k.lo.count], [1, 1]);
  w.flora.update(0, 0, true);
  assert.deepEqual([k.hi.count, k.lo.count], [0, 3]);
  /* the 390 m the cut-off used to be is still in plain view at the side of a wide screen */
  w.flora.add('oak', [{ x: 600, z: 0, s: 1 }, { x: 700, z: 0, s: 1 }]);
  for (let i = 0; i < 3; i++) w.flora.update(0, 0, false);
  assert.equal(w.flora.kinds[1].lo.count, 1);
});

test('flora casts shadows wherever the shadow map can see it', () => {
  const w = world(4242), near = [{ x: 10, z: 0, s: 1 }, { x: 50, z: 0, s: 1 }];
  for (const n of ['pine', 'boulder', 'saguaro', 'flower']) w.flora.add(n, near);
  const casts = () => w.flora.kinds.map((k) => k.lo.castShadow);
  /* one call has to do for the menu: its shadow map is drawn once */
  w.flora.update(0, 0, true);
  assert.deepEqual(w.flora.kinds.map((k) => k.lo.count), [2, 2, 2, 2]);
  assert.deepEqual(casts(), [true, true, true, false]);
  w.flora.update(0, 0, false);
  assert.deepEqual(casts(), [false, false, false, false], 'tier 2: the detailed set covers it');
  for (const q of [1, 0]) { w.flora.setQuality(q); w.flora.update(0, 0, false); assert.deepEqual(casts(), [true, true, true, false]); }
});

/* what is drawn right now of one layer, old ring or new */
const drawn = (L) => { const m = L.old || L.mesh; return m && m.visible && L.uR.value > 0 ? m.count : 0; };
test('a quality step never bares the ground, frees what it replaces and settles', () => {
  const w = world(4242), scene = w.scene, geos = new Set();
  let made = 0, freed = 0;
  const watch = () => scene.children.forEach((o) => { if (o.name.startsWith('cover-') && !geos.has(o.geometry)) { geos.add(o.geometry); made++; o.geometry.addEventListener('dispose', () => freed++); } });
  settle(w, 100, 100); watch();
  const always = w.cover.layers.filter((L) => ['tuft', 'bush', 'stone'].includes(L.d.name));
  assert.ok(always.every((L) => drawn(L) > 0));
  const grass = w.cover.layers[0];
  for (const q of [1, 0, 1, 2, 1, 2]) {
    w.cover.setQuality(q); watch();
    if (q) assert.ok(grass.uR.value === 0 || drawn(grass) > 1000, 'grass stays or has yet to rise');
    let left = 6000;
    do {
      w.cover.update(100, 100, true);
      for (const L of always) assert.ok(drawn(L) > 0, `${L.d.name} vanished on the way to tier ${q}`);
    } while (--left && (w.cover.pending || w.cover.layers.some((L) => L.old || (L.on && (L.dirty || L.uR.value !== L.R)))));
    assert.ok(left, 'settles on tier ' + q);
    const on = w.cover.layers.filter((L) => L.on).length;
    assert.equal(scene.children.filter((o) => o.name.startsWith('cover-')).length, on, 'one mesh per layer again');
    assert.equal(made - freed, on, 'no geometry left behind');
  }
  /* reversed half way: the ring on screen is still the first one */
  const old = grass.mesh;
  w.cover.setQuality(1); w.cover.update(100, 100, true); w.cover.setQuality(2); w.cover.update(100, 100, true);
  assert.equal(grass.old, old);
  settle(w, 100, 100);
  /* a jump right after a step: the old ring is out of sight, so the new one need not wait to be whole */
  w.cover.setQuality(1); w.cover.update(400, 100, true);
  for (let i = 0; i < 40 && grass.old; i++) w.cover.update(400, 100, true);
  assert.equal(grass.old, null);
});

test('no savanna grass on the strip of home beach that covers its rim', () => {
  const w = world(4242, 2, (terra) => terra.material('savanna', {}, { x: 1688, z: 0, r: 812 })), s = {};
  assert.equal(w.terra.sample(880, 0, s).kind, 'savanna');
  assert.ok(s.beach > 0.95);
  assert.equal(w.terra.sample(1100, 0, s).beach, 0);
  const at = (x) => { settle(w, x, 0); return ['grass', 'tuft', 'brush'].flatMap((n) => dump(w, n)).filter((p) => { const [px, pz] = p.split(',').map(Number); return Math.hypot(px - x, pz) < 5; }).length; };
  assert.equal(at(882), 0);
  assert.ok(at(1000) > 50);
});
