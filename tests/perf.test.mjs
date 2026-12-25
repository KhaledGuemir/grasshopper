import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { mulberry32 } from '../lib/world/rng.js';
import { createSolidGrid } from '../lib/world/solidgrid.js';
import { createBaker } from '../lib/fx/bake.js';
import { createMatrixPass } from '../lib/fx/matrixpass.js';
import { createQuality, guessStartRung, QUALITY_LADDER } from '../lib/fx/quality.js';

/* ---------- solid grid ---------- */

/* the linear scan from lib/game.js that the grid replaces */
function pushOutLinear(solids, p, r, sw) {
  let hit = false;
  for (let i = 0; i < solids.length; i++) {
    const s = solids[i];
    if (sw && s.water) continue;
    if (s.w && s.d) {
      const c = Math.cos(s.yaw), sn = Math.sin(s.yaw);
      const dx = p.x - s.x, dz = p.z - s.z;
      let lx = dx * c - dz * sn, lz = dx * sn + dz * c;
      const hx = s.w / 2 + r, hz = s.d / 2 + r;
      if (Math.abs(lx) < hx && Math.abs(lz) < hz) {
        const ox = hx - Math.abs(lx), oz = hz - Math.abs(lz);
        if (ox < oz) lx = lx >= 0 ? hx : -hx; else lz = lz >= 0 ? hz : -hz;
        p.x = s.x + lx * c + lz * sn; p.z = s.z - lx * sn + lz * c; hit = true;
      }
      continue;
    }
    const dx = p.x - s.x, dz = p.z - s.z, m = r + s.r, d2 = dx * dx + dz * dz;
    if (d2 < m * m) { const d = Math.sqrt(d2) || .001; p.x = s.x + dx / d * m; p.z = s.z + dz / d * m; hit = true; }
  }
  return hit;
}

function randomSolids(rand, n) {
  const solids = [];
  /* a few lakes first, like the real world: big, and flagged as water */
  for (let i = 0; i < 6; i++) solids.push({ x: (rand() - .5) * 900, z: (rand() - .5) * 900, r: 20 + rand() * 45, water: true });
  for (let i = 0; i < n; i++) {
    const x = (rand() - .5) * 1000, z = (rand() - .5) * 1000, k = rand();
    if (k < .7) solids.push({ x, z, r: .4 + rand() * 2 });
    else if (k < .8) solids.push({ x, z, r: 5 + rand() * 30, water: rand() < .5 });
    else if (k < .95) solids.push({ x, z, w: .2 + rand() * 8, d: .2 + rand() * 8, yaw: rand() * 6.283, r: rand() < .5 ? 4 : undefined });
    else solids.push({ x, z, w: 20 + rand() * 40, d: .3, yaw: rand() * 6.283 });
  }
  return solids;
}

test('solid grid pushes a point out exactly like the linear scan', () => {
  const rand = mulberry32(4242);
  const solids = randomSolids(rand, 2500);
  const grid = createSolidGrid(solids);
  let hits = 0;
  for (let n = 0; n < 40000; n++) {
    const s = solids[Math.floor(rand() * solids.length)];
    const reach = s.w && s.d ? Math.hypot(s.w, s.d) / 2 : s.r;
    const a = rand() * 6.283, d = rand() * (reach + 4);
    const x = s.x + Math.cos(a) * d, z = s.z + Math.sin(a) * d;
    const r = [.3, .5, 1.1, 1.9, 2.6][Math.floor(rand() * 5)], sw = rand() < .5;
    const p1 = { x, z }, p2 = { x, z };
    const h1 = pushOutLinear(solids, p1, r, sw), h2 = grid.pushOut(p2, r, sw);
    if (h1) hits++;
    assert.equal(h2, h1);
    assert.equal(p2.x, p1.x);
    assert.equal(p2.z, p1.z);
  }
  assert.ok(hits > 10000, 'the probe points should mostly land inside solids');
});

test('solid grid near() matches solids.some() and sees solids added later', () => {
  const rand = mulberry32(77);
  const solids = randomSolids(rand, 1500);
  const grid = createSolidGrid(solids);
  const some = (x, z, pad) => solids.some(s => Math.hypot(s.x - x, s.z - z) < s.r + pad);
  for (let n = 0; n < 20000; n++) {
    const x = (rand() - .5) * 1100, z = (rand() - .5) * 1100, pad = [0.3, 1.2, 2.5, 4][Math.floor(rand() * 4)];
    assert.equal(grid.near(x, z, pad), some(x, z, pad));
  }
  assert.equal(grid.near(5000, 5000, 2), false);
  solids.push({ x: 5000, z: 5000, r: 1 });
  assert.equal(grid.near(5000.5, 5000, 2), true);
  const p = { x: 5000.2, z: 5000 };
  assert.equal(grid.pushOut(p, .5, false), true);
  assert.ok(Math.abs(Math.hypot(p.x - 5000, p.z - 5000) - 1.5) < 1e-9);
});

/* ---------- baking ---------- */

const std = (c, o) => new THREE.MeshStandardMaterial(Object.assign({ color: c, roughness: .92, metalness: 0, flatShading: true }, o || {}));
const box = (w, h, d, m, x, y, z) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x || 0, y || 0, z || 0); return o; };
const pivot = (parent, x, y, z) => { const g = new THREE.Group(); g.position.set(x, y, z); parent.add(g); return g; };

/* a small animal in the style of lib/game.js: body, head joint, legs, tail */
function buildCritter() {
  const g = new THREE.Group();
  const c = std(0xb98a52), dk = std(0x2a2118), eyeMat = std(0x111111, { emissive: 0xff2200, emissiveIntensity: 0 });
  g.add(box(.5, .55, 1.3, c, 0, 1.25, 0));
  const neck = box(.22, .7, .26, c, 0, 1.75, .7); neck.rotation.x = .4; g.add(neck);
  const head = pivot(g, 0, 2.05, .95); head.rotation.x = .4;
  head.add(box(.2, .22, .45, c, 0, -.05, .2));
  /* an unreferenced group below a joint is static: it must fold into the joint */
  const antler = pivot(head, .1, .3, 0); antler.rotation.z = -.3;
  antler.add(box(.04, .5, .04, dk, 0, .25, 0));
  const eye = box(.05, .05, .05, eyeMat, .1, .02, .3); head.add(eye);
  const glass = box(.3, .3, .02, std(0x99ccff, { transparent: true, opacity: .5 }), 0, 1.4, .7); g.add(glass);
  const legs = [];
  [[-.17, .5], [.17, .5], [-.17, -.5], [.17, -.5]].forEach(p => {
    const l = pivot(g, p[0], .95, p[1]); l.add(box(.11, .95, .11, c, 0, -.475, 0)); l.add(box(.13, .1, .15, dk, 0, -.9, 0)); legs.push(l);
  });
  const tail = pivot(g, 0, 1.45, -.66); tail.add(box(.12, .16, .08, dk, 0, 0, -.04));
  /* a mirrored part: the winding has to survive the bake */
  const ear = box(.1, .2, .05, c, .2, 2.3, .9); ear.scale.x = -1; g.add(ear);
  g.scale.setScalar(.9);
  g.userData = { head, tail, legs, eyeMat };
  return { g, head, legs, tail, eye, glass };
}

/* every triangle of every mesh, in world space, with its colour: 3 x (x,y,z,r,g,b) */
function worldTriangles(root) {
  root.updateMatrixWorld(true);
  const tris = [];
  const v = new THREE.Vector3();
  root.traverse(o => {
    if (!o.isMesh) return;
    const g = o.geometry, pos = g.attributes.position, col = g.attributes.color;
    const n = g.index ? g.index.count : pos.count;
    const flip = o.matrixWorld.determinant() < 0;
    for (let i = 0; i < n; i += 3) {
      const t = [];
      for (let k = 0; k < 3; k++) {
        const vi = g.index ? g.index.getX(i + k) : i + k;
        v.fromBufferAttribute(pos, vi).applyMatrix4(o.matrixWorld);
        const c = col ? [col.getX(vi) * o.material.color.r, col.getY(vi) * o.material.color.g, col.getZ(vi) * o.material.color.b] : o.material.color.toArray();
        t.push([v.x, v.y, v.z, c[0], c[1], c[2]]);
      }
      /* front face as seen on screen: an unbaked mirrored mesh is drawn with
         the winding reversed, a baked one already has it reversed */
      if (flip) { const s = t[1]; t[1] = t[2]; t[2] = s; }
      tris.push({ t, transparent: !!o.material.transparent });
    }
  });
  return tris;
}
/* the same triangles (any order, any starting vertex, same winding), to 0.1 mm */
function assertSameTriangles(actual, expected) {
  assert.equal(actual.length, expected.length);
  const used = new Uint8Array(actual.length);
  const close = (a, b, rot) => {
    for (let k = 0; k < 3; k++) for (let j = 0; j < 6; j++) if (Math.abs(a.t[(k + rot) % 3][j] - b.t[k][j]) > 1e-4) return false;
    return a.transparent === b.transparent;
  };
  for (const e of expected) {
    let found = -1;
    for (let i = 0; i < actual.length && found < 0; i++) {
      if (used[i]) continue;
      if (close(actual[i], e, 0) || close(actual[i], e, 1) || close(actual[i], e, 2)) found = i;
    }
    assert.ok(found >= 0, 'triangle lost or changed by the bake: ' + JSON.stringify(e.t[0]));
    used[found] = 1;
  }
}
const countMeshes = root => { let n = 0; root.traverse(o => { if (o.isMesh) n++; }); return n; };

test('bake keeps every triangle, colour and winding, in far fewer meshes', () => {
  const baker = createBaker({ THREE });
  const a = buildCritter();
  const before = worldTriangles(a.g), meshesBefore = countMeshes(a.g);
  baker.bake(a.g);
  const after = worldTriangles(a.g), meshesAfter = countMeshes(a.g);
  assertSameTriangles(after, before);
  assert.equal(meshesBefore, 16);
  /* root + head + 4 legs + tail merged, plus the eye and the glass left alone */
  assert.equal(meshesAfter, 9);
});

test('bake leaves joints, referenced materials and transparent parts alone', () => {
  const baker = createBaker({ THREE });
  const a = buildCritter();
  baker.bake(a.g);
  assert.equal(a.head.parent, a.g);
  assert.equal(a.tail.parent, a.g);
  for (const l of a.legs) assert.equal(l.parent, a.g);
  /* the eye keeps its own, mutable material; the glass keeps its place */
  assert.equal(a.eye.parent, a.head);
  assert.equal(a.eye.material, a.g.userData.eyeMat);
  assert.equal(a.glass.parent, a.g);
  /* the antler group was static: gone, its box now part of the head mesh */
  assert.equal(a.head.children.filter(c => c.type === 'Group').length, 0);
  /* a joint still moves what hangs off it */
  const y0 = new THREE.Box3().setFromObject(a.legs[0]).min.z;
  a.legs[0].rotation.x = 1;
  const y1 = new THREE.Box3().setFromObject(a.legs[0]).min.z;
  assert.notEqual(y0.toFixed(3), y1.toFixed(3));
  /* baking twice changes nothing */
  const n = countMeshes(a.g);
  baker.bake(a.g);
  assert.equal(countMeshes(a.g), n);
});

test('baked models of any colour share one material per material class', () => {
  const baker = createBaker({ THREE });
  const a = buildCritter(), b = buildCritter();
  b.g.traverse(o => { if (o.isMesh && !o.material.transparent && !o.material.emissiveIntensity) o.material.color.setHex(0x3355ff); });
  baker.bake(a.g); baker.bake(b.g);
  const mats = new Set();
  [a.g, b.g].forEach(g => g.traverse(o => { if (o.isMesh && o._baked) mats.add(o.material); }));
  assert.equal(mats.size, 1);
  const m = [...mats][0];
  assert.equal(m.vertexColors, true);
  assert.equal(m.color.getHex(), 0xffffff);
  assert.equal(m.flatShading, true);
  assert.equal(m.roughness, .92);
  /* different roughness, sidedness or emissive must not be merged together */
  const k = baker.matKey;
  assert.notEqual(k(std(1)), k(std(1, { roughness: .5 })));
  assert.notEqual(k(std(1)), k(std(1, { side: THREE.DoubleSide })));
  assert.notEqual(k(std(1)), k(std(1, { emissive: 0xff0000 })));
  assert.equal(k(std(1)), k(std(0xabcdef)));
  assert.equal(k(std(1, { transparent: true })), null);
});

test('bake is deterministic', () => {
  const sig = () => { const baker = createBaker({ THREE }); const a = buildCritter(); baker.bake(a.g); return JSON.stringify(worldTriangles(a.g)); };
  assert.equal(sig(), sig());
});

test('static bake folds groups into the root, freezes it and keeps kept parts live', () => {
  const baker = createBaker({ THREE });
  const chunk = new THREE.Group();
  const wall = std(0xe8d9b5), roof = std(0x8a3a2c);
  for (let i = 0; i < 5; i++) {
    const house = new THREE.Group(); house.position.set(i * 10, 0, 3); house.rotation.y = i;
    house.add(box(7, 4, .2, wall, 0, 2, -3)); house.add(box(5, .3, 6.8, roof, -1.8, 5.4, 0));
    chunk.add(house);
  }
  const turbine = new THREE.Group(); turbine.position.set(60, 0, 0); turbine.scale.setScalar(3.2);
  turbine.add(box(1, 22, 1, wall, 0, 11, 0));
  const rotor = new THREE.Group(); rotor.position.set(0, 22, 1.6); turbine.add(rotor);
  rotor.add(box(.2, 11, .1, wall, 0, 5.8, 0));
  chunk.add(turbine);
  const before = worldTriangles(chunk);
  baker.bake(chunk, { freeze: true, keep: [[{ rotor, sp: .3 }]] });
  assertSameTriangles(worldTriangles(chunk), before);
  /* five houses and the tower in one mesh; the rotor has its own */
  assert.equal(chunk.children.filter(c => c.isMesh).length, 1);
  assert.equal(countMeshes(chunk), 2);
  assert.equal(chunk.matrixAutoUpdate, false);
  assert.equal(turbine.matrixAutoUpdate, false);
  assert.equal(rotor.matrixAutoUpdate, true);
  assert.equal(rotor.parent, turbine);
  assert.equal(baker.tracked, 0);
  /* each part keeps its own window seed: where it stood, folded into 0..1 */
  const merged = chunk.children.find(c => c.isMesh).geometry, seeds = merged.attributes.wcOrigin;
  assert.equal(seeds.count, merged.attributes.position.count);
  const distinct = new Set(seeds.array);
  assert.equal(distinct.size, 11);
  for (const v of distinct) assert.ok(v >= 0 && v <= 1);
  /* a model that moves has a place of its own */
  const cow = buildCritter(); baker.bake(cow.g);
  cow.g.traverse(o => { if (o.isMesh) assert.equal(o.geometry.attributes.wcOrigin, undefined); });
});

test('dispose frees what bake made, and sweep finds models that left the scene', () => {
  const baker = createBaker({ THREE });
  const scene = new THREE.Scene();
  const a = buildCritter(), b = buildCritter();
  scene.add(a.g); scene.add(b.g);
  baker.bake(a.g); baker.bake(b.g);
  assert.equal(baker.tracked, 2);
  let freed = 0;
  a.g.traverse(o => { if (o.geometry) o.geometry.addEventListener('dispose', () => freed++); });
  scene.remove(a.g);
  for (let t = 0; t < 5; t++) baker.sweep(t, 6);
  assert.equal(freed, 0, 'a model is given a grace period before it is freed');
  for (let t = 5; t < 12; t++) baker.sweep(t, 6);
  assert.equal(freed, countMeshes(a.g));
  assert.equal(baker.tracked, 1);
  /* lifting re-parents a model under the camera: still in the scene, never swept */
  const hand = new THREE.Group(); scene.add(hand); hand.add(b.g);
  for (let t = 12; t < 40; t++) baker.sweep(t, 6);
  assert.equal(baker.tracked, 1);
});

test('a geometry shared between living models is freed with the last of them only', () => {
  const baker = createBaker({ THREE });
  const shared = new THREE.BoxGeometry(.1, .1, .1);
  let freed = 0;
  shared.addEventListener('dispose', () => freed++);
  const make = () => {
    const g = new THREE.Group(), wing = new THREE.Mesh(shared, std(0xffffff));
    g.add(wing); g.add(box(.2, .2, .2, std(0x222222))); g.userData = { wing };
    return g;
  };
  const a = baker.bake(make()), b = baker.bake(make());
  baker.dispose(a);
  baker.dispose(a);
  assert.equal(freed, 0);
  baker.dispose(b);
  assert.equal(freed, 1);
  /* never baked: its geometry may belong to a cache, so it is left alone */
  baker.dispose(make());
  assert.equal(freed, 1);
});

test('baking gives the same pose before or after animateEntity has moved the body into userData.rig', () => {
  const rigUp = g => {
    const rig = new THREE.Group(); rig.rotation.order = 'YXZ';
    while (g.children.length) rig.add(g.children[0]);
    g.add(rig); g.userData.rig = rig;
  };
  const pose = c => {
    const rig = c.g.userData.rig;
    rig.position.y = .1; rig.rotation.set(.3, 0, .1); rig.scale.set(1.02, 1.01, 1);
    c.head.rotation.x = .9; c.tail.rotation.z = .4; c.legs.forEach((l, i) => { l.rotation.x = .3 - .2 * i; });
    c.g.position.set(3, 0, -7); c.g.rotation.y = 1.1;
  };
  const raw = buildCritter(), first = buildCritter(), after = buildCritter();
  rigUp(raw.g);
  createBaker({ THREE }).bake(first.g); rigUp(first.g);
  rigUp(after.g); pose(after); createBaker({ THREE }).bake(after.g);
  pose(raw); pose(first);
  const want = worldTriangles(raw.g);
  assertSameTriangles(worldTriangles(first.g), want);
  assertSameTriangles(worldTriangles(after.g), want);
  assert.equal(countMeshes(after.g), countMeshes(first.g));
});

test('boundInstanced gives a frozen InstancedMesh a sphere around all its instances', () => {
  const baker = createBaker({ THREE });
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const im = new THREE.InstancedMesh(geo, std(1), 3);
  const m = new THREE.Matrix4();
  [[0, 0, 0], [100, 0, 0], [0, 50, 0]].forEach((p, i) => { m.makeTranslation(p[0], p[1], p[2]); im.setMatrixAt(i, m); });
  im.frustumCulled = false;
  baker.boundInstanced(im);
  assert.equal(im.frustumCulled, true);
  assert.notEqual(im.geometry, geo);
  assert.equal(im.geometry.attributes.position, geo.attributes.position);
  const s = im.geometry.boundingSphere;
  for (const p of [[0, 0, 0], [100, 0, 0], [0, 50, 0]]) assert.ok(s.containsPoint(new THREE.Vector3(...p)));
  /* the shared source geometry keeps its own small bounds */
  geo.computeBoundingSphere();
  assert.ok(geo.boundingSphere.radius < 1);
});

/* ---------- matrix pass ---------- */

test('a ray still finds single instances of a bounded InstancedMesh, and no others', () => {
  const geo = new THREE.BoxGeometry(2, 6, 2); geo.translate(0, 3, 0);
  const make = () => {
    const im = new THREE.InstancedMesh(geo, std(0x336633), 40), m = new THREE.Matrix4();
    for (let i = 0; i < 40; i++) im.setMatrixAt(i, m.makeScale(1, 1 + i % 3, 1).setPosition((i % 8) * 15 + 100, 0, Math.floor(i / 8) * 15 - 300));
    im.updateMatrixWorld(true); return im;
  };
  const plain = make(), bounded = make();
  createBaker({ THREE }).boundInstanced(bounded);
  const bounds = bounded.geometry;
  const ray = (o, x, z) => new THREE.Raycaster(new THREE.Vector3(x, 48, z), new THREE.Vector3(0, -1, 0)).intersectObject(o).map(h => [h.instanceId, +h.point.y.toFixed(6)]);
  let hits = 0;
  for (let x = 95; x < 215; x += 3) for (let z = -305; z < -235; z += 3) {
    const want = ray(plain, x, z); hits += want.length;
    assert.deepEqual(ray(bounded, x, z), want);
  }
  assert.ok(hits > 20);
  assert.deepEqual(ray(bounded, 900, 900), []);
  assert.equal(bounded.geometry, bounds);
});

test('matrix pass skips hidden objects and refreshes them when they return', () => {
  const scene = new THREE.Scene();
  const pass = createMatrixPass({ THREE, scene });
  const a = new THREE.Group(), child = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), std(1));
  child.position.set(0, 1, 0); a.add(child); scene.add(a);
  const b = new THREE.Group(); scene.add(b);
  pass.update();
  assert.equal(scene.autoUpdate, false);
  assert.equal(child.matrixWorld.elements[13], 1);
  a.visible = false;
  a.position.set(10, 0, 0);
  const visited = pass.update();
  assert.equal(visited, 1, 'only the visible group is walked');
  assert.equal(child.matrixWorld.elements[12], 0, 'hidden: left stale');
  a.visible = true;
  pass.update();
  assert.equal(child.matrixWorld.elements[12], 10);
  /* a frozen child follows a parent that moved while it was hidden */
  pass.freeze(child);
  child.visible = false;
  a.position.set(20, 0, 0); pass.update();
  child.visible = true; pass.update();
  assert.equal(child.matrixWorld.elements[12], 20);
  /* frozen objects ignore later edits until thawed */
  pass.freeze(b); b.position.set(5, 0, 0); pass.update();
  assert.equal(b.matrixWorld.elements[12], 0);
  pass.thaw(b); pass.update();
  assert.equal(b.matrixWorld.elements[12], 5);
});

test('matrix pass keeps a camera inverse matrix current', () => {
  const scene = new THREE.Scene();
  const pass = createMatrixPass({ THREE, scene });
  const cam = new THREE.PerspectiveCamera(70, 1, .1, 100);
  const gun = new THREE.Group(); gun.visible = false; cam.add(gun); scene.add(cam);
  cam.position.set(3, 4, 5);
  pass.update();
  const inv = new THREE.Matrix4().copy(cam.matrixWorld).invert();
  assert.deepEqual(cam.matrixWorldInverse.elements, inv.elements);
});

/* ---------- quality governor ---------- */

function run(q, seconds, frameMs, cpuMs) {
  for (let t = 0; t < seconds * 1000; t += frameMs) q.sample(frameMs, cpuMs);
}

test('governor holds its rung while frames are on budget', () => {
  const q = createQuality();
  let changes = 0; q.onChange(() => changes++);
  run(q, 60, 16.7, 9.5); /* on budget, but no CPU headroom to speak of */
  assert.equal(q.level, 2); assert.equal(q.scale, 1); assert.equal(changes, 0);
});

test('governor ignores a hitch, steps down under sustained load, one rung at a time', () => {
  const q = createQuality();
  const seen = []; q.onChange(s => seen.push([s.level, s.scale]));
  run(q, 5, 16.7, 4);
  q.sample(120, 4); q.sample(90, 4);          /* a loading hitch */
  run(q, 1.5, 16.7, 4);
  assert.equal(seen.length, 0);
  run(q, 1.9, 33.3, 30);                       /* not yet "sustained" */
  assert.equal(seen.length, 0);
  run(q, 1.5, 33.3, 30);
  assert.deepEqual(seen, [[2, .85]]);
  run(q, 30, 33.3, 30);                        /* still slow: keeps going down, never past the end */
  assert.equal(q.rung, QUALITY_LADDER.length - 1);
  assert.equal(q.level, 0);
  assert.equal(seen.length, QUALITY_LADDER.length - 1);
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i][0] < seen[i - 1][0] || seen[i][1] < seen[i - 1][1]);
});

test('governor climbs back with headroom and backs off when the step does not hold', () => {
  const q = createQuality({ start: 3 });
  run(q, 3, 16.7, 3);
  assert.equal(q.rung, 3);
  run(q, 9, 16.7, 3);                          /* eight seconds of headroom: try one rung up */
  assert.equal(q.rung, 2);
  /* the higher rung cannot hold 60: it is undone within the probation window */
  run(q, 2, 33.3, 30);
  assert.equal(q.rung, 3);
  assert.equal(q.last, 'probe-failed');
  /* and the next attempt waits twice as long */
  run(q, 12, 16.7, 3);
  assert.equal(q.rung, 3);
  run(q, 6, 16.7, 3);
  assert.equal(q.rung, 2);
  run(q, 60, 16.7, 3);                         /* this time it holds: all the way up */
  assert.equal(q.rung, 0);
});

test('governor settles below a rung the machine cannot hold', () => {
  for (const slowMs of [20.5, 25]) {
    const q = createQuality({ start: 2 }), ups = [];
    let t = 0; q.onChange((_, why) => { if (why === 'headroom') ups.push(t); });
    for (; t < 1800;) { const ms = q.level >= 2 ? slowMs : 16.7; q.sample(ms, 4); t += ms / 1000; }
    assert.ok(ups.length <= 8, `${ups.length} attempts in half an hour`);
    for (let i = 2; i < ups.length; i++) assert.ok(ups[i] - ups[i - 1] > Math.min(590, 1.8 * (ups[i - 1] - ups[i - 2])), 'each wait doubles: ' + ups.map(Math.round));
    assert.equal(q.rung, 2);
  }
  /* sagging only after probation (a warm phone) counts as a failure too */
  const h = createQuality({ start: 2 }); let hot = 0, tries = 0;
  h.onChange((_, why) => { if (why === 'headroom') { tries++; hot = 0; } });
  for (let t = 0; t < 1800;) { const ms = h.level >= 2 && (hot += .0167) > 10 ? 25 : 16.7; h.sample(ms, 4); t += ms / 1000; }
  assert.ok(tries <= 9, tries + ' attempts');
});

test('governor: a step up that lasts a minute shortens the wait again', () => {
  const q = createQuality({ start: 1 });
  let heavy = true; const run2 = (s) => { for (let t = 0; t < s;) { const ms = q.rung === 0 && heavy ? 25 : 16.7; q.sample(ms, 4); t += ms / 1000; } };
  run2(120); heavy = false; run2(600);
  assert.equal(q.rung, 0);
  heavy = true; run2(10); assert.equal(q.rung, 1);
  let up = -1, t = 0; const off = q.onChange((_, why) => { if (up < 0 && why === 'headroom') up = t; });
  heavy = false; for (; t < 200 && up < 0; t += .0167) q.sample(16.7, 4);
  off();
  assert.ok(up > 0 && up <= 66, 'tried again after ' + up);
});

test('governor can be pinned and follows a slower display instead of fighting it', () => {
  const q = createQuality();
  q.set(1);
  assert.equal(q.level, 1); assert.equal(q.auto, false);
  run(q, 20, 40, 35);
  assert.equal(q.level, 1);
  /* a 30 Hz display (or a phone in low-power mode) is not overload: once the
     bottom rung turns out to change nothing, the cap becomes the budget and
     the quality climbs all the way back */
  const d = createQuality();
  run(d, 20, 33.3, 5);
  assert.equal(d.rung, QUALITY_LADDER.length - 1);
  run(d, 90, 33.3, 5);
  assert.equal(d.rung, 0);
  const steps = d.steps;
  run(d, 120, 33.3, 5);
  assert.equal(d.steps, steps, 'and stays there');
  /* the cap lifts: 60 fps is the budget again, and a real slowdown counts */
  run(d, 10, 16.7, 5);
  run(d, 4, 33.3, 30);
  assert.ok(d.rung >= 1);
  assert.equal(guessStartRung({ renderer: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0)))' }), QUALITY_LADDER.length - 1);
  assert.equal(guessStartRung({ renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro)', cores: 12, memory: 8 }), 0);
  assert.ok(guessStartRung({ touch: true, cores: 4, memory: 2 }) > guessStartRung({ touch: true, cores: 8, memory: 8 }));
});
