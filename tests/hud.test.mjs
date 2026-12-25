import test from 'node:test';
import assert from 'node:assert/strict';
import { BAG_MAX, bagAdd, bagCount, bagTake, bestFood, readBag } from '../lib/hud/bag.js';
import { hudLayout, viewFov } from '../lib/hud/layout.js';
import { project } from '../lib/hud/map.js';
import { createGear, gearToWire, refuse, refuseLift } from '../lib/net/actions.js';

test('a bag holds so much and no more, and only food', () => {
  const b = {};
  for (let i = 0; i < BAG_MAX; i++) assert.ok(bagAdd(b, i % 2 ? 'meat' : 'apple'));
  assert.equal(bagAdd(b, 'meat'), false);
  assert.equal(bagAdd({}, 'constructor'), false);
  assert.ok(bagTake(b, 'meat'));
  assert.equal(bagCount(b), BAG_MAX - 1);
  assert.equal(bagTake(b, 'fish'), false);
});

test('a bag from the network is cleaned up', () => {
  assert.deepEqual(readBag({ meat: 2, gold: 9, fish: -3, apple: 'x', oak: 1.7 }), { meat: 2, oak: 1 });
  assert.equal(bagCount(readBag({ meat: 1e9, fish: 5 })), BAG_MAX);
  assert.deepEqual(readBag(null), {});
});

test('eating from the bag wastes as little as it can', () => {
  const v = (k) => ({ meat: 3, apple: 1.6, oak: 0.6 })[k];
  assert.equal(bestFood({ meat: 1, apple: 1, oak: 1 }, 6, v), 'meat');
  assert.equal(bestFood({ meat: 1, apple: 1, oak: 1 }, 2, v), 'apple');
  assert.equal(bestFood({ meat: 1, apple: 1 }, 0.2, v), 'apple');
  assert.equal(bestFood({}, 5, v), null);
});

test('the host writes a guest\'s bag into its gear, and the dead do not eat', () => {
  const g = createGear([{ cap: 1 }]);
  assert.equal(gearToWire(g).b, undefined);
  bagAdd(g.bag, 'meat');
  assert.deepEqual(gearToWire(g).b, { meat: 1 });
  assert.equal(refuse('snack', { dead: true }), 'dead');
  assert.equal(refuse('snack', { ride: true }), '');
});

test('the screen furniture fits from a small phone to 4K', () => {
  assert.ok(hudLayout(320, 568, true).ui < hudLayout(390, 844, true).ui);
  assert.equal(hudLayout(1280, 720, false).ui, 1);
  assert.equal(hudLayout(2560, 1440, false).ui, 2);
  assert.ok(hudLayout(740, 360, true).compact && !hudLayout(740, 360, true).portrait);
  assert.ok(!hudLayout(1280, 720, false).compact);
});

test('the view is unchanged on ordinary screens, wider upright, calmer on ultra-wide', () => {
  for (const a of [4 / 3, 1.6, 16 / 9]) assert.equal(viewFov(a), 70);
  assert.ok(viewFov(375 / 667) > 85);
  assert.ok(viewFov(32 / 9) < 62);
  assert.equal(viewFov(NaN), 70);
});

test('a mark past the rim is pulled onto it, in its own direction', () => {
  const p = project({ x: 500, z: 0 }, 0, 0, 1, 100, 10);
  assert.deepEqual([p.px, p.py, p.out], [90, 0, true]);
  assert.equal(project({ x: 10, z: -20 }, 0, 0, 2, 100, 10).py, -40);
});

test('who can be picked up, and that somebody in arms keeps their hands still', () => {
  assert.equal(refuseLift({}, 10), '');
  assert.equal(refuseLift({ dead: true }, 10), 'dead');
  for (const k of ['heldBy', 'ride', 'car', 'tornado', 'morph']) assert.equal(refuseLift({ [k]: 1 }, 10), 'busy', k);
  assert.equal(refuseLift({ baseY: 4 }, 10), 'busy');
  assert.equal(refuseLift({ slipT: 12 }, 10), 'slip');
  assert.equal(refuseLift({ slipT: 12 }, 13), '');
  for (const t of ['punch', 'shoot', 'lift', 'mount', 'use']) assert.equal(refuse(t, { heldBy: 'x' }), 'busy', t);
  assert.equal(refuse('snack', { heldBy: 'x' }), '');
});
