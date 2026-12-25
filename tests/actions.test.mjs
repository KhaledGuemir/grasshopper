import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HP_MAX, REACH, SLACK, chestPrize, createGate, createGear, createVitals, gearToWire, grantPrize,
  gunFor, holdSpot, inReach, knockReach, nearestFoe, punchDamage, refuse, shotHits,
} from '../lib/net/actions.js';

const guns = [{ dmg: 2, cap: 12 }, { dmg: 4, cap: 6 }, { dmg: 5, cap: 24 }, { dmg: 4, cap: 30 }, { dmg: 35, cap: 2 }];
const swords = [{ dmg: 6 }, { dmg: 9 }];
const armors = [{ id: 'scrap', red: 0.15 }, { id: 'iron', red: 0.4 }];
const defs = { guns, swords, armors };
const free = { dead: false, holding: null, ride: null, car: null, tornado: null };

test('reach: solo distance plus the slack for latency, never for NaN', () => {
  assert.ok(inReach(0, 0, REACH.eat + SLACK - 0.01, 0, REACH.eat));
  assert.ok(!inReach(0, 0, REACH.eat + SLACK + 0.01, 0, REACH.eat));
  assert.ok(!inReach(0, 0, NaN, 0, REACH.eat));
});

test('refuse: dead, full or busy hands, unknown commands', () => {
  for (const t of ['punch', 'shoot', 'use', 'eat', 'fruit', 'lift', 'mount', 'catch']) {
    assert.equal(refuse(t, free), '');
    assert.equal(refuse(t, { ...free, dead: true }), 'dead');
    assert.equal(refuse(t, { ...free, holding: {} }), 'full');
    assert.equal(refuse(t, { ...free, ride: {} }), 'busy');
    assert.equal(refuse(t, { ...free, car: 'c1' }), 'busy');
    assert.equal(refuse(t, { ...free, tornado: {} }), 'busy');
  }
  assert.equal(refuse('feed', free), 'empty');
  assert.equal(refuse('feed', { ...free, holding: {} }), '');
  for (const t of ['giveGuns', 'constructor', '__proto__', '']) assert.equal(refuse(t, free), 'unknown');
});

test('gate: honest rate passes, bunched or not; spam is cut to the real rate', () => {
  const honest = createGate();
  for (let i = 0; i < 100; i++) assert.ok(honest.take('punch', i * 320 + (i % 3 ? 0 : 60)), `blow ${i}`);
  const spam = createGate();
  let n = 0;
  for (let t = 0; t < 32000; t += 10) if (spam.take('punch', t)) n++;
  assert.ok(n <= 100 + 5, `${n} blows in 32 s`);
});

test('vitals: a report never heals and never undoes a hit that crossed it', () => {
  const v = createVitals();
  assert.equal(v.hurt(5, 0.4), 3);
  assert.equal(v.hp, 7);
  v.report(10, 0); /* sent before the bite arrived */
  assert.equal(v.hp, 7);
  v.report(10, v.hn); /* a cheat */
  assert.equal(v.hp, 7);
  v.report(6, v.hn); /* starving is the guest's own */
  assert.equal(v.hp, 6);
  v.heal(1);
  assert.equal(v.hp, 7);
  v.kill();
  assert.ok(v.dead);
  v.heal(5);
  v.report(10, v.hn);
  assert.ok(v.dead);
  v.respawn();
  assert.equal(v.hp, HP_MAX);
  v.report('x', v.hn);
  assert.equal(v.hp, HP_MAX);
});

test('vitals: rounding on the wire is not damage', () => {
  const v = createVitals();
  v.hurt(1, 0.15); /* 9.15 -> 9.2 or 9.1 */
  v.report(9.1, v.hn);
  assert.equal(v.hp, 9.15);
});

test('damage comes from the ledger, not from the message', () => {
  const g = createGear(guns);
  assert.equal(punchDamage(g, 1, swords), 1);
  assert.equal(gunFor(g, 4, guns), null);
  grantPrize(g, { k: 'sword', i: 1 }, defs);
  grantPrize(g, { k: 'gun', i: 4 }, defs);
  assert.equal(punchDamage(g, 1, swords), 9);
  assert.equal(punchDamage(g, 0, swords), 1);
  assert.equal(punchDamage(g, 'length', swords), 1);
  assert.equal(gunFor(g, 4, guns).dmg, 35);
  g.ammo[4] = 0;
  assert.equal(gunFor(g, 4, guns), null);
  grantPrize(g, { k: 'ammo' }, defs);
  assert.equal(g.ammo[4], 2);
  assert.equal(g.ammo[0], 0, 'ammunition for guns you do not own stays out');
  assert.deepEqual(gearToWire(g), { g: [-1, -1, -1, -1, 2], s: [1], a: 0, r: 0 });
});

test('a shot has as many hits as pellets, whatever the list says', () => {
  assert.deepEqual(shotHits([['a', 3], ['b', 2], ['a', 9]], 7), [['a', 5], ['b', 2]]);
  assert.deepEqual(shotHits([['a', 1e9]], 1), [['a', 1]]);
  assert.deepEqual(shotHits([['a', -4], [7, 1], null, 'x', ['b', NaN]], 7), []);
  assert.deepEqual(shotHits('a', 7), []);
});

test('chest prizes follow the opener\'s own gear', () => {
  const g = createGear(guns), zero = () => 0;
  assert.deepEqual(chestPrize('food', g, defs, zero), { k: 'food' });
  assert.deepEqual(chestPrize('ammo', g, defs, zero), { k: 'gun', i: 0, q: 1 });
  assert.deepEqual(chestPrize('rod', g, defs, zero), { k: 'rod' });
  assert.deepEqual(chestPrize('armor', g, defs, () => 0.99), { k: 'armor', id: 'iron' });
  assert.deepEqual(chestPrize('gun', g, defs, () => 0.99), { k: 'gun', i: 2 });
  assert.deepEqual(chestPrize('biggame', g, defs, zero), { k: 'gun', i: 4 });
  for (const p of [{ k: 'rod' }, { k: 'sword', i: 0 }, { k: 'armor', id: 'iron' }, { k: 'gun', i: 1 }]) grantPrize(g, p, defs);
  assert.deepEqual(chestPrize('rod', g, defs, zero), { k: 'fish' });
  assert.deepEqual(chestPrize('sword', g, defs, zero), { k: 'sword', i: 1 });
  assert.equal(chestPrize('armor', g, defs, zero).k, 'ammo');
  g.swords.push(1);
  assert.equal(chestPrize('sword', g, defs, zero).k, 'ammo');
});

test('animals go for the nearest player who is up, and do not dither', () => {
  const a = { x: 0, z: 0, ok: true }, b = { x: 10, z: 0, ok: true };
  assert.equal(nearestFoe([a, b], 2, 0), a);
  assert.equal(nearestFoe([a, b], 8, 0), b);
  assert.equal(nearestFoe([a, b], 5.2, 0, a), a, 'keeps the one it is after');
  assert.equal(nearestFoe([a, b], 8, 0, a), b, 'until somebody is clearly closer');
  a.ok = false;
  assert.equal(nearestFoe([a, b], 0, 0, a), b, 'the dead are left alone');
  b.ok = false;
  assert.equal(nearestFoe([a, b], 0, 0, a), null);
});

test('knockReach matches the flight the game simulates', () => {
  for (const [v0, jv] of [[32, 14], [13, 12], [7, 7], [6, 6]]) {
    let x = 0, k = v0, y = 0.01, v = jv;
    const dt = 1 / 60;
    for (let i = 0; i < 300; i++) {
      v -= 20 * dt; y += v * dt;
      if (y <= 0) { y = 0; v = 0; }
      x += k * dt;
      k *= Math.pow(y > 0 ? 0.35 : 0.01, dt);
    }
    assert.ok(Math.abs(knockReach(v0, jv) - x) < 0.6, `${v0}: ${knockReach(v0, jv)} vs ${x}`);
  }
});

test('carried things stay clear of the carrier and the ground', () => {
  const s = holdSpot(0.3, 0.3, {});
  assert.ok(s.up === 1.15 && s.fwd < 0.7);
  const cow = holdSpot(1.2, 2.6, {});
  assert.ok(cow.up - 1.3 > 0 && cow.fwd - 0.6 > 0.3);
});
