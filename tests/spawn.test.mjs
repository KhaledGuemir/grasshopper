import test from 'node:test';
import assert from 'node:assert/strict';
import { SPAWN, SPAWN_GAP, pickSpawn, readSpawn } from '../lib/net/spawn.js';

test('alone, or with nobody near, a player starts on the usual spot', () => {
  assert.deepEqual(pickSpawn([]), { x: 0, z: 6 });
  assert.deepEqual(pickSpawn([{ x: 40, z: 6 }]), { x: 0, z: 6 });
});

test('a full room of players all start clear of each other, inside the spawn area', () => {
  const all = [];
  for (let i = 0; i < 6; i++) all.push(pickSpawn(all));
  for (let i = 0; i < all.length; i++) {
    assert.ok(Math.hypot(all[i].x - SPAWN.x, all[i].z - SPAWN.z) <= SPAWN.r);
    for (let j = 0; j < i; j++) assert.ok(Math.hypot(all[i].x - all[j].x, all[i].z - all[j].z) >= SPAWN_GAP);
  }
  assert.equal(all[1].z, 6, 'the first friend stands beside the host, not in front');
});

test('walls and water are skipped, and there is always an answer', () => {
  assert.ok(pickSpawn([{ x: 0, z: 6 }], (x) => x > 0).x < 0);
  assert.deepEqual(pickSpawn([], () => true), { x: 0, z: 6 });
  const crowd = [];
  for (let x = -4; x <= 4; x++) for (let z = 2; z <= 10; z++) crowd.push({ x, z });
  assert.ok(Number.isFinite(pickSpawn(crowd).x));
});

test('a spot from the network is only believed inside the spawn area', () => {
  assert.deepEqual(readSpawn([2.4, 6]), { x: 2.4, z: 6 });
  for (const bad of [undefined, null, 'x', [], [NaN, 6], [900, 6], ['2', 6]]) assert.equal(readSpawn(bad), null);
});
