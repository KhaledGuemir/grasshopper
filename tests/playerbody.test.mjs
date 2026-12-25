import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createMeshKit } from '../lib/world/meshkit.js';
import { createPlayerBody } from '../lib/world/playerbody.js';
import { createCarCabin } from '../lib/world/carcabin.js';

const kit = createMeshKit(THREE);
const std = (color, o) => new THREE.MeshStandardMaterial(Object.assign({ color }, o));
const body = createPlayerBody({ THREE, kit, std, qPatternTex: new THREE.Texture(), qBadgeMat: std(0) });
const cabin = createCarCabin({ THREE, kit });
const SCALE = 0.94;
const WATER = 0.035;

function avatar(hat) {
  const g = body.build();
  body.setLook(g, { key: 'male', scale: SCALE, skin: 1, hair: 1, eye: 1, shirt: 1, pants: 1, hairStyle: 'short', hat: hat || 'none' });
  return g;
}
/* hold a pose until every layer has eased in */
function settle(g, o, secs) {
  for (let i = 0, n = (secs || 2) * 60; i < n; i++) body.pose(g.userData, Object.assign({ dt: 1 / 60 }, o, { walkT: (o.mv || 0) * i * 0.15 }));
  g.updateMatrixWorld(true);
}
const top = (mesh) => new THREE.Box3().setFromObject(mesh).max.y;
const chestForward = (g) => new THREE.Vector3(0, 0, 1).transformDirection(g.userData.spine.matrixWorld);

test('a swimmer placed at the network height floats with the head well out of the water', () => {
  for (const mv of [0, 0.8]) {
    const g = avatar();
    g.position.y = -0.95; /* avatarStandY with P.sw = 1 */
    settle(g, { mv, swim: 1 });
    const head = top(g.userData.parts.head);
    assert.ok(head > WATER + 0.4, `mv ${mv}: head top ${head.toFixed(2)}`);
    assert.ok(g.userData.hips.getWorldPosition(new THREE.Vector3()).y < WATER + 0.2, 'the hips are at the surface');
  }
});

test('only empty hands crawl: a tool or a load keeps the swimmer upright', () => {
  const swim = (o) => {
    const g = avatar();
    g.position.y = -0.95;
    settle(g, Object.assign({ mv: 0.8, swim: 1 }, o));
    return chestForward(g).y;
  };
  assert.ok(swim({}) < -0.8, 'bare hands: face down in a crawl');
  const hands = { grip: [-0.1, 0.4, 0.3], support: [0.1, 0.4, 0.5] };
  for (const o of [{ tool: 'long', ...hands }, { tool: 'pistol', ...hands }, { tool: 'sword' }, { tool: 'rod' }, { hold: true }, { hold: true, carry: 'over' }]) {
    const y = swim(o);
    assert.ok(y > -0.35, `${JSON.stringify(o)}: chest points ${y.toFixed(2)}`);
  }
});

test('the six network fields alone pose a body', () => {
  const g = avatar();
  for (const o of [{}, { mv: 1 }, { punch: 1 }, { ride: true }, { jump: true }, { hold: true }]) {
    for (let i = 0; i < 60; i++) body.pose(g.userData, Object.assign({ walkT: i * 0.15, mv: 0, punch: 0, ride: false, jump: false, hold: false }, o));
    g.updateMatrixWorld(true);
    g.traverse((n) => assert.ok(Number.isFinite(n.matrixWorld.elements[13]) && Number.isFinite(n.matrixWorld.elements[0])));
  }
});

test('every hat fits under the roof of every car', () => {
  const ROOF = { sedan: 1.58, pickup: 1.62, van: 1.51 };
  for (const kind of Object.keys(ROOF)) {
    for (const hat of ['none', 'straw', 'cap', 'cowboy', 'crown', 'beanie']) {
      const g = avatar(hat), s = cabin.seat(kind);
      settle(g, { ride: true, seat: { x: s[0], y: s[1], z: s[2], ry: 0, kind: 'car' } });
      const y = Math.max(top(g.userData.parts.hat), top(g.userData.parts.head), top(g.userData.parts.hair));
      assert.ok(y < ROOF[kind] - 0.005, `${hat} in the ${kind}: ${y.toFixed(3)}`);
    }
  }
});

test('the cabin floor lies clear above the painted body in every car', () => {
  const BODY_TOP = 0.65 + 0.46 / 2;
  const cars = { sedan: { w: 1.6, h: 0.64, d: 1.95, y: 1.19, z: -0.15 }, pickup: { w: 1.62, h: 0.72, d: 1.6, y: 1.2, z: 0.35 }, van: { w: 1.86, h: 0.6, d: 4, y: 1.15, z: 0 } };
  for (const [kind, o] of Object.entries(cars)) {
    const g = new THREE.Group(), dark = std(0);
    cabin.addCabin(g, Object.assign({ paint: std(1), dark }, o));
    const p = g.children.find((m) => m.material === dark).geometry.attributes.position;
    /* the floor is the only thing that reaches the corner of the interior */
    let floor = -1;
    for (let i = 0; i < p.count; i++) if (Math.abs(p.getX(i) - (o.w - 0.1) / 2) < 1e-4 && Math.abs(p.getZ(i) - (o.z - (o.d - 0.1) / 2)) < 1e-4) floor = Math.max(floor, p.getY(i));
    assert.ok(floor > BODY_TOP + 0.01 && floor < BODY_TOP + 0.05, `${kind} floor at ${floor}`);
  }
});
