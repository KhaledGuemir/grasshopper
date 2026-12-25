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
const settle = (w, x, z) => { for (let i = 0; i < 6000; i++) { w.cover.update(x, z, true); if (!w.cover.pending && w.cover.layers.every((L) => !L.dirty)) return; } assert.fail('cover never settled'); };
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
});
