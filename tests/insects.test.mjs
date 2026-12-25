import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import {
  INSECTS, INSECT_KINDS, LEGACY_KINDS, NEW_KINDS, NEW_FIND_COUNT, activity, ballRoll, biomeWeight, cricketChirpGap,
  dayPhase, flashLevel, foodOf, grabHurts, hopArc, hourActivity, hunts, inchwormPose, isInsectKind, isPrey, labelOf,
  nextSpawnKind, nightWarmth, outLevel, preyKinds, shouldRetire, shouldShelter, sings, speciesOfKind, trailOffset,
  wantedCount, weatherActivity, wetness, windowLevel,
} from '../lib/world/insect-rules.js';
import { createInsects } from '../lib/world/insects.js';
import { mulberry32 } from '../lib/world/rng.js';

/* the insects think with Math.random: fix the sequence so a hunt cannot miss by luck */
Math.random = mulberry32(4242);

const NOON = 0.25, DUSK = 0.5, MIDNIGHT = 0.75, DAWN = 0.0;
const fair = (dayT, biome) => ({ dayT, storm: 0, biome: biome || null, wet: 0 });
const rainy = (dayT, biome) => ({ dayT, storm: 0.8, biome: biome || null, wet: 1 });
const DAMP = INSECT_KINDS.filter((k) => INSECTS[k].rain);

test('every species has a complete, sane rule set', () => {
  assert.ok(NEW_KINDS.length >= 8, 'at least eight species beyond the original five');
  for (const kind of INSECT_KINDS) {
    const d = INSECTS[kind];
    assert.ok(d.label && d.species, `${kind} has names`);
    assert.ok(d.cap >= 1 && d.cap <= 12, `${kind} cap is small`);
    assert.ok(Array.isArray(d.hours) && d.hours.length, `${kind} has hours`);
    assert.ok(d.rain || (d.storm > 0 && d.storm <= 1), `${kind} has a storm limit`);
    assert.ok(d.spawn[1] > d.spawn[0] && d.despawn > d.spawn[1], `${kind} despawns further out than it spawns`);
    assert.ok(Array.isArray(d.eatenBy), `${kind} lists its predators`);
    assert.ok(Object.values(d.biomes).every((w) => w > 0 && w <= 1), `${kind} biome weights are shares`);
    assert.ok(hourActivity(kind, NOON) > 0.5 || hourActivity(kind, MIDNIGHT) > 0.2 || hourActivity(kind, DUSK) > 0.5 || outLevel(kind, rainy(NOON)) > 0.5, `${kind} is out at some point`);
    assert.ok(/^[a-z][a-z -]+$/.test(d.species) && !/insect|bug$/.test(d.species.replace('pill bug', '').replace('ladybug', '')), `${kind} goes by its real name`);
  }
  assert.deepEqual(LEGACY_KINDS, ['bee', 'butterfly', 'ant']);
  assert.equal(NEW_FIND_COUNT, NEW_KINDS.length + 1);
  assert.equal(new Set(INSECT_KINDS.map(speciesOfKind)).size, INSECT_KINDS.length, 'field-note names are unique');
});

test('names: field notes get real species names, unknown kinds are rejected', () => {
  assert.equal(speciesOfKind('dungbeetle'), 'dung beetle');
  assert.equal(labelOf('dungbeetle'), 'Dung beetle');
  assert.equal(speciesOfKind('cow'), null);
  assert.equal(isInsectKind('dragonfly'), true);
  assert.equal(isInsectKind('toString'), false);
  assert.equal(isInsectKind('cow'), false);
});

test('the clock: noon is bright and hot, midnight is dark', () => {
  const noon = dayPhase(NOON), night = dayPhase(MIDNIGHT), dusk = dayPhase(DUSK);
  assert.equal(noon.light, 1);
  assert.ok(noon.heat > 0.9);
  assert.equal(noon.name, 'day');
  assert.equal(night.light, 0);
  assert.equal(night.heat, 0);
  assert.equal(night.name, 'night');
  assert.equal(dusk.name, 'dusk');
  assert.equal(Math.round(noon.hour), 12);
  /* the afternoon is hotter than the same sun height in the morning */
  assert.ok(dayPhase(0.38).heat > dayPhase(0.12).heat);
  /* the out parameter is filled in place: no garbage per frame */
  const out = {};
  assert.equal(dayPhase(NOON, out), out);
});

test('activity windows open softly and may wrap past midnight', () => {
  assert.equal(windowLevel(0.25, 0.1, 0.4, 0.04), 1);
  assert.equal(windowLevel(0.7, 0.1, 0.4, 0.04), 0);
  assert.ok(Math.abs(windowLevel(0.1, 0.1, 0.4, 0.04) - 0.5) < 1e-9, 'half way in at the edge');
  /* 22:48 -> 01:12 wraps */
  assert.equal(windowLevel(0.99, 0.95, 0.06, 0.02), 1);
  assert.equal(windowLevel(0.02, 0.95, 0.06, 0.02), 1);
  assert.equal(windowLevel(0.5, 0.95, 0.06, 0.02), 0);
});

test('day insects sleep at night and night insects by day', () => {
  for (const kind of ['bee', 'butterfly', 'dragonfly', 'ladybug', 'dungbeetle', 'mantis', 'cicada', 'wasp', 'caterpillar']) {
    assert.equal(hourActivity(kind, NOON), 1, `${kind} is out at noon`);
    assert.equal(hourActivity(kind, MIDNIGHT), 0, `${kind} is gone at midnight`);
    assert.equal(wantedCount(kind, fair(MIDNIGHT)), 0);
  }
  for (const kind of ['firefly', 'moth', 'cricket']) {
    assert.equal(hourActivity(kind, NOON), 0, `${kind} is hidden at noon`);
    assert.ok(hourActivity(kind, 0.62) > 0.9, `${kind} is out after dark`);
    assert.equal(wantedCount(kind, fair(NOON)), 0);
  }
  /* mosquitoes peak at dusk, thin out through the night and return at dawn */
  assert.equal(hourActivity('mosquito', DUSK), 1);
  assert.ok(hourActivity('mosquito', MIDNIGHT) > 0.2 && hourActivity('mosquito', MIDNIGHT) < 0.6);
  assert.ok(hourActivity('mosquito', DAWN) > 0.4);
  assert.equal(hourActivity('mosquito', NOON), 0);
  /* ants keep a skeleton crew out at night */
  assert.equal(hourActivity('ant', NOON), 1);
  assert.ok(hourActivity('ant', MIDNIGHT) > 0.1 && hourActivity('ant', MIDNIGHT) < 0.5);
});

test('storms send everything to shelter, the delicate flyers first', () => {
  for (const kind of INSECT_KINDS) {
    if (INSECTS[kind].rain) continue;
    const limit = INSECTS[kind].storm;
    assert.equal(weatherActivity(kind, 0), 1);
    assert.equal(weatherActivity(kind, 1), 0, `${kind} is sheltering in a full storm`);
    assert.equal(weatherActivity(kind, limit), 0);
    assert.ok(weatherActivity(kind, limit * 0.7) > 0 && weatherActivity(kind, limit * 0.7) < 1);
    assert.equal(shouldShelter(kind, { dayT: NOON, storm: 1, biome: null }) || shouldShelter(kind, { dayT: 0.62, storm: 1, biome: null }), true);
  }
  assert.ok(INSECTS.butterfly.storm < INSECTS.beetle.storm, 'a butterfly gives up before a beetle');
  assert.ok(INSECTS.mosquito.storm < INSECTS.mantis.storm);
  assert.equal(shouldShelter('bee', fair(NOON)), false);
  assert.equal(shouldShelter('bee', fair(MIDNIGHT)), true);
  assert.equal(shouldShelter('bee', { dayT: NOON, storm: 0.5, biome: null }), true);
});

test('biomes: nothing but the hardiest lives in the snow', () => {
  const inSnow = INSECT_KINDS.filter((k) => biomeWeight(k, 'snow') > 0);
  assert.deepEqual(inSnow, ['moth']);
  for (const kind of INSECT_KINDS) {
    if (kind !== 'moth') assert.equal(wantedCount(kind, fair(hourActivity(kind, NOON) ? NOON : 0.6, 'snow')), 0, `${kind} is absent from the snowfield`);
  }
  /* dung beetles belong to the savanna and the desert, not the home meadows */
  assert.equal(biomeWeight('dungbeetle', null), 0);
  assert.ok(biomeWeight('dungbeetle', 'savanna') > biomeWeight('dungbeetle', 'desert'));
  assert.equal(wantedCount('dungbeetle', fair(NOON)), 0);
  assert.ok(wantedCount('dungbeetle', fair(NOON, 'savanna')) >= 2);
  /* fireflies want trees and damp air: none in the desert */
  assert.equal(biomeWeight('firefly', 'desert'), 0);
  assert.equal(activity('firefly', fair(0.6, 'desert')), 0);
});

test('wanted counts follow the cap, the hour and the weather', () => {
  assert.equal(wantedCount('bee', fair(NOON)), INSECTS.bee.cap);
  assert.equal(wantedCount('firefly', fair(0.6)), INSECTS.firefly.cap);
  assert.ok(wantedCount('bee', fair(NOON, 'desert')) < wantedCount('bee', fair(NOON)));
  assert.equal(wantedCount('bee', { dayT: NOON, storm: 0.6, biome: null }), 0);
  /* a thinning storm leaves a few out, never a fraction of one */
  const n = wantedCount('bee', { dayT: NOON, storm: INSECTS.bee.storm * 0.75, biome: null });
  assert.ok(Number.isInteger(n) && n >= 1 && n < INSECTS.bee.cap);
  assert.equal(wantedCount('nonsense', fair(NOON)), 0);
  /* day, night and rain each bring out a different cast, never everyone at once */
  for (const env of [fair(NOON), fair(0.6), rainy(NOON), fair(NOON, 'savanna'), fair(0.6, 'desert')]) {
    let total = 0;
    for (const kind of NEW_KINDS) total += wantedCount(kind, env);
    assert.ok(total <= 48, `at most a few dozen small creatures at a time (${total})`);
  }
});

test('spawning fills the emptiest species first and respects vetoes', () => {
  const env = fair(NOON);
  const kinds = INSECT_KINDS.filter((k) => k !== 'ant');
  const have = {};
  for (const k of kinds) have[k] = wantedCount(k, env);
  assert.equal(nextSpawnKind(kinds, have, env, 0.3), null, 'nothing is missing');
  have.dragonfly = 0;
  assert.equal(nextSpawnKind(kinds, have, env, 0.3), 'dragonfly');
  assert.equal(nextSpawnKind(kinds, have, env, 0.3, (k) => k !== 'dragonfly'), null, 'no water in reach: skipped');
  have.ladybug = wantedCount('ladybug', env) - 1;
  assert.equal(nextSpawnKind(kinds, have, env, 0.9), 'dragonfly', 'an empty species beats a nearly full one');
  /* night species are never offered by day */
  have.firefly = 0; have.moth = 0; have.dragonfly = 99;
  have.ladybug = 99;
  assert.equal(nextSpawnKind(kinds, have, env, 0.5), null);
  /* filling up from nothing terminates and never overshoots */
  const pop = {};
  for (let i = 0; i < 200; i++) {
    const k = nextSpawnKind(kinds, pop, env, (i * 0.37) % 1);
    if (!k) break;
    pop[k] = (pop[k] || 0) + 1;
  }
  for (const k of kinds) assert.equal(pop[k] || 0, wantedCount(k, env), `${k} filled exactly`);
});

test('surplus insects only vanish out of sight', () => {
  const night = fair(MIDNIGHT);
  assert.equal(shouldRetire('bee', night, 3, 10), false, 'too close to remove');
  assert.equal(shouldRetire('bee', night, 3, 40), true);
  assert.equal(shouldRetire('bee', fair(NOON), 3, 40), false, 'not surplus by day');
});

test('the food web matches the brief', () => {
  assert.ok(hunts('dragonfly', 'mosquito'), 'dragonflies hunt mosquitoes');
  assert.ok(hunts('mantis', 'butterfly') && hunts('mantis', 'bee'));
  assert.equal(hunts('mantis', 'beetle'), false, 'too armoured for a mantis');
  assert.equal(hunts('bee', 'butterfly'), false);
  assert.ok(isPrey('bird', 'caterpillar') && isPrey('bird', 'beetle') && isPrey('bird', 'cricket'));
  assert.equal(isPrey('bird', 'ladybug'), false, 'ladybugs taste foul');
  assert.equal(isPrey('bird', 'firefly'), false, 'fireflies are toxic to birds');
  assert.equal(isPrey('bird', 'wasp'), false);
  assert.ok(isPrey('human', 'mosquito'), 'people swat mosquitoes');
  assert.ok(isPrey('dragonfly', 'mosquito'));
  assert.ok(preyKinds('frog').includes('mosquito'));
  /* every hunter's menu is made of real species, and nothing eats itself */
  for (const kind of INSECT_KINDS) {
    for (const prey of INSECTS[kind].eats || []) {
      assert.ok(isInsectKind(prey), `${kind} eats a known species`);
      assert.notEqual(prey, kind);
      assert.ok(isPrey(kind, prey), `${prey} lists ${kind} as a predator`);
    }
  }
  assert.equal(foodOf('caterpillar'), 'caterpillar');
  assert.equal(foodOf('wasp'), null, 'nobody is fed a wasp');
  assert.equal(foodOf('cow'), null);
});

test('voices: cicadas need heat, crickets need darkness', () => {
  assert.equal(sings('cicada', fair(0.28)), true);
  assert.equal(sings('cicada', fair(0.02)), false, 'too cool just after sunrise');
  assert.equal(sings('cicada', fair(MIDNIGHT)), false);
  assert.equal(sings('cicada', { dayT: 0.28, storm: 0.4, biome: null }), false, 'silent in rain');
  assert.equal(sings('cicada', fair(0.28, 'snow')), false);
  assert.equal(sings('cricket', fair(0.65)), true);
  assert.equal(sings('cricket', fair(NOON)), false);
  assert.equal(sings('cricket', { dayT: 0.65, storm: 0.6, biome: null }), false);
  assert.equal(sings('grasshopper', fair(NOON)), true);
  assert.equal(sings('grasshopper', fair(MIDNIGHT)), false);
  /* Dolbear's law: warm crickets chirp faster */
  assert.ok(cricketChirpGap(1) < cricketChirpGap(0));
  assert.ok(cricketChirpGap(1) > 0.3);
  assert.ok(nightWarmth(0.52, null) > nightWarmth(0.95, null), 'the night cools towards dawn');
  assert.ok(nightWarmth(0.6, 'desert') > nightWarmth(0.6, null));
});

test('a firefly flash is dark most of the time, rises fast and fades slowly', () => {
  let lit = 0, peak = 0;
  for (let i = 0; i < 1000; i++) {
    const v = flashLevel(i * 0.003, 3, 0, 0.25);
    assert.ok(v >= 0 && v <= 1);
    if (v > 0.02) lit++;
    if (v > peak) peak = v;
  }
  assert.ok(peak > 0.95);
  assert.ok(lit / 1000 > 0.15 && lit / 1000 < 0.3, 'lit for roughly its duty cycle');
  assert.equal(flashLevel(1.5, 3, 0, 0.25), 0);
  /* two individuals with different phases are out of step */
  assert.notEqual(flashLevel(0.2, 3, 0, 0.25), flashLevel(0.2, 3, 0.5, 0.25));
  /* the rise is quicker than the fall */
  assert.ok(flashLevel(0.08, 3, 0, 0.25) > flashLevel(0.65, 3, 0, 0.25));
});

test('the inchworm gait never slides backwards and gains one stride per cycle', () => {
  let lastTail = -1, lastHead = -1;
  for (let i = 0; i <= 100; i++) {
    const p = inchwormPose(i / 100 - 1e-9 * (i === 100 ? 1 : 0));
    assert.ok(p.tail >= lastTail - 1e-9 && p.head >= lastHead - 1e-9, 'both ends only move forward');
    assert.ok(p.tail >= p.head - 1e-9, 'the tail closes up before the head reaches out');
    assert.ok(p.arch >= 0 && p.arch <= 1);
    assert.ok(Math.abs(p.arch - (p.tail - p.head)) < 1e-9, 'the arch is exactly the slack between the ends');
    lastTail = p.tail; lastHead = p.head;
  }
  const flat = inchwormPose(0), looped = inchwormPose(0.5);
  assert.equal(flat.arch, 0);
  assert.equal(looped.arch, 1);
  const out = {};
  assert.equal(inchwormPose(0.3, out), out);
});

test('small motion helpers', () => {
  /* a ball of radius r turns a full circle over its circumference */
  assert.ok(Math.abs(ballRoll(2 * Math.PI * 0.15, 0.15) - 2 * Math.PI) < 1e-9);
  assert.equal(hopArc(0, 1), 0);
  assert.equal(hopArc(1, 1), 0);
  assert.equal(hopArc(0.5, 0.6), 0.6);
  assert.ok(hopArc(0.25, 1) > 0.5, 'a jump spends most of its time near the top');
  /* the ant trail starts at the hill and ends at the food, however it winds */
  assert.equal(trailOffset(0, 1, 3), 0);
  assert.ok(Math.abs(trailOffset(1, 1, 3)) < 1e-9);
  let widest = 0;
  for (let i = 0; i <= 50; i++) widest = Math.max(widest, Math.abs(trailOffset(i / 50, 1, 3)));
  assert.ok(widest > 0.4 && widest <= 1);
});

test('spiders: two different hunters, a web-builder and a stalker', () => {
  assert.equal(speciesOfKind('orbweaver'), 'orb-weaver spider');
  assert.equal(speciesOfKind('jumpspider'), 'jumping spider');
  /* the orb-weaver takes what flies into silk; the jumping spider what walks or lands */
  for (const prey of ['mosquito', 'moth', 'housefly']) assert.ok(hunts('orbweaver', prey), `a web catches a ${prey}`);
  assert.equal(hunts('orbweaver', 'beetle'), false);
  assert.equal(hunts('orbweaver', 'ant'), false, 'ants do not fly into webs');
  assert.ok(hunts('jumpspider', 'housefly') && hunts('jumpspider', 'ant'));
  assert.equal(hunts('jumpspider', 'moth'), false);
  /* the web is tended day and night; the jumping spider needs daylight to see */
  assert.equal(hourActivity('orbweaver', NOON), 1);
  assert.equal(hourActivity('orbweaver', MIDNIGHT), 1);
  assert.equal(hourActivity('jumpspider', NOON), 1);
  assert.equal(hourActivity('jumpspider', MIDNIGHT), 0);
  assert.equal(INSECTS.orbweaver.habitat, 'web');
  assert.ok(isPrey('bird', 'orbweaver') && isPrey('bird', 'jumpspider'));
});

test('the dry country at night: tarantula and scorpion', () => {
  for (const kind of ['tarantula', 'scorpion']) {
    assert.equal(hourActivity(kind, NOON), 0, `${kind} hides by day`);
    assert.equal(hourActivity(kind, 0.7), 1);
    assert.equal(biomeWeight(kind, null), 0, `no ${kind} on the home island`);
    assert.equal(biomeWeight(kind, 'snow'), 0);
    assert.ok(biomeWeight(kind, 'desert') > 0);
    assert.equal(wantedCount(kind, fair(NOON, 'desert')), 0);
    assert.ok(wantedCount(kind, fair(0.7, 'desert')) >= 1);
    assert.ok(hunts(kind, 'cricket'));
  }
  assert.equal(biomeWeight('scorpion', 'savanna'), 0, 'scorpions keep to the desert');
  assert.ok(biomeWeight('tarantula', 'savanna') > 0);
});

test('only what is grabbed fights back, and nothing else does', () => {
  assert.equal(grabHurts('wasp'), 'sting');
  assert.equal(grabHurts('scorpion'), 'sting');
  assert.equal(grabHurts('tarantula'), 'bite');
  const armed = INSECT_KINDS.filter((k) => grabHurts(k));
  assert.deepEqual(armed.sort(), ['scorpion', 'tarantula', 'wasp']);
  assert.equal(grabHurts('orbweaver'), null);
  assert.equal(grabHurts('mosquito'), null, 'the mosquito only whines');
  assert.equal(grabHurts('cow'), null);
  /* nobody is offered one of them as pet food */
  for (const k of armed) assert.equal(foodOf(k), null);
});

test('rain brings out the damp-lovers and sends the rest to shelter', () => {
  assert.deepEqual(DAMP.sort(), ['earthworm', 'pillbug', 'snail']);
  /* earthworms are underground in dry weather at any hour */
  for (const t of [NOON, DUSK, MIDNIGHT, DAWN]) {
    assert.equal(wantedCount('earthworm', fair(t)), 0);
    assert.equal(shouldShelter('earthworm', fair(t)), true);
  }
  assert.equal(wantedCount('earthworm', rainy(NOON)), INSECTS.earthworm.cap);
  assert.equal(shouldShelter('earthworm', rainy(NOON)), false);
  /* still out on wet grass after the storm has passed */
  assert.ok(wantedCount('earthworm', { dayT: NOON, storm: 0, biome: null, wet: 0.6 }) >= 2);
  /* snails: night and dawn in dry weather, any hour in the wet */
  assert.equal(wantedCount('snail', fair(NOON)), 0);
  assert.equal(wantedCount('snail', fair(0.7)), INSECTS.snail.cap);
  assert.ok(wantedCount('snail', fair(0.02)) >= 1, 'still out at dawn');
  assert.equal(wantedCount('snail', rainy(NOON)), INSECTS.snail.cap);
  /* pill bugs are about all day, more of them after dark or in the wet */
  assert.ok(wantedCount('pillbug', fair(NOON)) >= 1);
  assert.ok(wantedCount('pillbug', fair(0.7)) > wantedCount('pillbug', fair(NOON)));
  for (const kind of DAMP) {
    assert.equal(weatherActivity(kind, 1), 1, `${kind} does not mind rain`);
    assert.equal(biomeWeight(kind, 'desert'), 0, `no ${kind} in the desert`);
    assert.ok(isPrey('bird', kind), `birds take a ${kind}`);
  }
  /* while the butterflies and bees are gone */
  assert.equal(wantedCount('butterfly', rainy(NOON)), 0);
  assert.equal(wantedCount('bee', rainy(NOON)), 0);
});

test('the ground gets wet fast and dries slowly', () => {
  let w = 0;
  for (let i = 0; i < 20; i++) w = wetness(w, 1, 0.5);
  assert.ok(w >= 0.99, 'ten seconds of heavy rain soaks it');
  let secs = 0;
  while (w > 0.12 && secs < 600) { w = wetness(w, 0, 0.5); secs += 0.5; }
  assert.ok(secs > 60 && secs < 200, `it stays damp for a minute or two after the rain (${secs}s)`);
  assert.equal(wetness(0, 0, 1), 0);
  assert.equal(wetness(0.5, 0.1, 0), 0.5);
  assert.ok(wetness(0.2, 0.05, 1) < 0.2, 'drizzle below the threshold does not wet the ground');
});

test('houseflies feed half the food web', () => {
  assert.equal(INSECTS.housefly.habitat, 'carrion');
  for (const hunter of ['orbweaver', 'jumpspider', 'mantis', 'dragonfly']) assert.ok(hunts(hunter, 'housefly'), `${hunter} eats flies`);
  for (const pred of ['bird', 'frog', 'lizard', 'human']) assert.ok(isPrey(pred, 'housefly'));
  assert.equal(hourActivity('housefly', MIDNIGHT), 0);
  assert.equal(wantedCount('housefly', { dayT: NOON, storm: 0.5, biome: null, wet: 1 }), 0, 'flies sit out the rain');
});

/* ======================================================================
   The real module (lib/world/insects.js), run headless: real three.js, a
   stub game around it. Everything above only covers the rules file. */
const HILL = { x: 12, z: -10, fx: 18, fz: -7 };
const POND = { x: 60, z: 0, r: 16 };
function sim(o = {}) {
  const w = {
    THREE, scene: new THREE.Scene(), P: { x: 0, z: 0, holding: null }, day: 0.25, rain: 0, role: 'solo', mode: 'play', biome: null,
    heard: [], bursts: 0, hurts: 0, toasts: [], bees: [], butterflies: [], ants: [], t: 0,
  };
  Object.assign(w, o);
  const lakes = o.lakes || [POND];
  w.sfx = { at: (x, z, maxD, vol) => { w.heard.push({ x, z }); return Math.hypot(x - w.P.x, z - w.P.z) < maxD ? { vol, pan: 0 } : null; }, tone: () => true, noise: () => true };
  w.lakeAt = (x, z) => lakes.find((L) => Math.hypot(x - L.x, z - L.z) < L.r) || null;
  w.bugs = createInsects({
    THREE, scene: w.scene, P: w.P, sfx: w.sfx, state: () => w.mode, dayT: () => w.day, storm: () => w.rain, netRole: () => w.role, yaw: () => 0,
    biomeAt: typeof w.biome === 'function' ? w.biome : () => w.biome, lakeAt: w.lakeAt, riverAt: () => false, onIslandLand: () => true,
    LAKES: lakes, RIVERS: [], HILLS: o.hills || [], SAV_HILLS: [], CITY_SPOTS: [], fruits: o.fruits || [], bees: w.bees, butterflies: w.butterflies, ants: w.ants,
    props: [], meats: [], pets: [], cows: () => [], bulls: () => [], burst: () => { w.bursts++; }, toast: (s) => w.toasts.push(s), hurt: () => { w.hurts++; }, drop: () => w.drop(),
    /* the same contract as the game's stepKnock: true while airborne, last frame included */
    stepKnock: (e, dt) => { if (!(e.knock > 0)) return false; e.knock -= dt; e.g.position.x += e.kvx * dt; if (e.knock <= 0) e.knock = 0; return true; },
  });
  w.run = (secs, each) => { for (let i = 0, n = Math.round(secs * 60); i < n; i++) { w.t += 1 / 60; w.bugs.update(1 / 60, w.t); if (each && each(i) === false) return false; } return true; };
  /* what the game's lift() and release() do to an insect */
  w.lift = (e) => { e.held = true; w.P.holding = e; w.scene.remove(e.g); new THREE.Group().add(e.g); e.g.position.set(0, -0.1, 0); e.g.rotation.set(0, -0.5, 0); w.bugs.onLift(e); };
  w.drop = () => { const e = w.P.holding; w.P.holding = null; e.held = false; e.g.parent.remove(e.g); w.bugs.release(e); };
  if (!o.asleep) w.bugs.begin();
  if (o.empty) for (const k of INSECT_KINDS) w.bugs.debug.wipe(k);
  return w;
}
const berryBush = (x, z) => ({ kind: 'berry', g: { position: { x, y: 0, z } } });
const garden = (w) => {
  const items = [];
  for (let i = 0; i < 60; i++) items.push({ x: Math.cos(i * 2.4) * (4 + i * 0.5), y: 0, z: Math.sin(i * 2.4) * (4 + i * 0.5), s: 1 });
  w.bugs.note('flowers', { yellow: { items } });
  w.bugs.note('trees', [{ x: 14, z: 14, s: 1 }, { x: -16, z: 9, s: 1.1 }, { x: 9, z: -20, s: 1 }]);
};
const total = (w) => Object.values(w.bugs.counts()).reduce((a, b) => a + b, 0);
const inScene = (w, e) => e.g.parent === w.scene;
const spin = (e) => Math.abs(e.g.rotation.x) + Math.abs(e.g.rotation.z);

test('module: the world fills when it begins, never before, and empties again', () => {
  const w = sim({ asleep: true, hills: [HILL], fruits: [berryBush(8, 8)] });
  garden(w);
  w.run(2);
  w.bugs.topUp(); w.bugs.cull();
  assert.equal(total(w), 0, 'nothing appears before world generation is over');
  w.bugs.begin();
  const c = w.bugs.counts(), kinds = Object.keys(c).filter((k) => c[k]);
  assert.ok(kinds.length >= 6, `a noon meadow is mixed (${kinds})`);
  for (const k of ['bee', 'butterfly', 'ant', 'ladybug']) assert.ok(c[k] > 0, `${k} placed`);
  assert.ok(!c.firefly && !c.moth && !c.cricket, 'no night animals at noon');
  for (const k of kinds) if (k !== 'ant') assert.ok(c[k] <= wantedCount(k, fair(NOON)), `${k} never above its target`);
  w.run(20);
  for (const e of [...w.bugs.bugs, ...w.bees, ...w.butterflies, ...w.ants]) assert.ok(Number.isFinite(e.g.position.x + e.g.position.y + e.g.position.z), `${e.kind} has a real position`);
  w.bugs.clear();
  assert.equal(total(w), 0);
  assert.equal(w.scene.children.length, 0, 'every body, web and nest left the scene');
});

test('module: a bare world with no habitat at all is not an error', () => {
  for (const day of [NOON, DUSK, MIDNIGHT]) for (const rain of [0, 0.8]) {
    const w = sim({ day, rain, lakes: [] });
    w.run(3); w.bugs.topUp(); w.bugs.cull();
    assert.ok(total(w) >= 0);
  }
});

test('module: a guest restocks on its own timer, a host waits for the game', () => {
  const restocked = (role) => {
    const w = sim({ role, asleep: true });
    garden(w); w.bugs.begin();
    for (const k of INSECT_KINDS) w.bugs.debug.wipe(k);
    assert.equal(total(w), 0);
    w.run(12);
    return total(w);
  };
  assert.ok(restocked('client') > 0, 'the guest tops itself up');
  assert.equal(restocked('host'), 0, 'the host is topped up by topUpSmall() only');
});

test('module: culling follows shouldRetire and never touches what is near or in the hand', () => {
  const w = sim({ empty: true });
  const near = w.bugs.spawn('ladybug', 5, 0), mid = w.bugs.spawn('ladybug', 40, 0), gone = w.bugs.spawn('ladybug', 400, 0), kept = w.bugs.spawn('ladybug', 41, 0);
  w.run(0.6);
  w.bugs.cull();
  assert.ok(gone.dead && !gone.g.parent, 'left far behind');
  assert.ok(!near.dead && !mid.dead && !kept.dead, 'in its hours nobody retires');
  w.lift(kept);
  w.day = MIDNIGHT; w.run(0.6);
  w.bugs.cull();
  assert.ok(mid.dead, 'surplus, sheltering and out of sight');
  assert.ok(!near.dead, 'too close: the player would see it vanish');
  assert.ok(!kept.dead && w.P.holding === kept);
  /* surplus alone is not enough: it must also be sheltering */
  assert.equal(shouldRetire('ladybug', fair(NOON), 99, 60), false);
});

test('module: a mosquito let go flies home at a mosquito\'s pace and pestering goes on', () => {
  const w = sim({ day: DUSK, empty: true });
  w.P.x = POND.x - 20;
  const e = w.bugs.spawn('mosquito', POND.x - 17, 0), S = w.bugs.debug.S;
  S.pestCd = 0;
  assert.equal(w.run(60, () => e.st !== 'pester'), false, 'it comes to the player');
  w.lift(e);
  assert.equal(S.pest, null, 'the slot is free as soon as it is caught');
  w.run(2);
  w.P.x -= 60;
  w.run(0.1);
  w.drop();
  const p = e.g.position;
  let x = p.x, z = p.z, top = 0;
  w.run(5, () => { top = Math.max(top, Math.hypot(p.x - x, p.z - z) * 60); x = p.x; z = p.z; });
  assert.ok(top > 0.5 && top < 6, `flies, does not streak (${top.toFixed(1)} m/s)`);
  w.run(60);
  assert.ok(Math.hypot(p.x - e.cx, p.z - e.cz) < 2, 'and is back in its swarm');
  w.P.x = POND.x - 20; S.pestCd = 0;
  assert.equal(w.run(90, () => !S.pest), false, 'later mosquitoes still pester');
});

test('module: people are never sent after an insect over the water', () => {
  const w = sim({ day: DUSK, empty: true });
  const e = w.bugs.spawn('mosquito', POND.x - 8, 0);
  assert.equal(w.bugs.preyNear('human', POND.x - 17, 0, 17), null, 'out of reach');
  assert.equal(w.bugs.preyNear('frog', POND.x - 9, 0, 3), e, 'a frog can take it');
  const dry = w.bugs.spawn('cricket', POND.x - 20, 0);
  assert.equal(w.bugs.preyNear('human', POND.x - 17, 0, 17), dry);
  assert.equal(w.bugs.preyNear('human', POND.x - 17, 0, 17, dry), null, 'one it gave up on is skipped');
});

test('module: a flung ant walks home from where it landed', () => {
  const w = sim({ empty: true });
  const e = w.bugs.spawn('ant', HILL.x, HILL.z, { hill: HILL }), p = e.g.position;
  e.shy = 0; w.run(1);
  e.knock = 1; e.kvx = 10;
  let x = p.x, jump = 0;
  w.run(4, () => { jump = Math.max(jump, Math.abs(p.x - x)); x = p.x; });
  assert.ok(jump < 0.2, `no teleport (${jump.toFixed(2)} m in a frame)`);
  w.run(40);
  assert.ok(Math.hypot(e.sx, e.sz) < 0.01, 'back on the trail');
});

test('module: an ant inside its hill stays unseen when the distance culler shows it again', () => {
  const w = sim({ empty: true });
  const e = w.bugs.spawn('ant', HILL.x, HILL.z, { hill: HILL });
  w.day = 0.75; w.run(240, () => !e.hid);
  assert.ok(e.hid && !e.g.visible);
  e.g.visible = true; w.run(1 / 60);
  assert.equal(e.g.visible, false);
  w.day = 0.25; w.run(5);
  assert.ok(!e.hid && e.g.visible, 'and comes out in the morning');
});

test('module: an ant carried far from its hill stays where it is put down', () => {
  const w = sim({ empty: true });
  const e = w.bugs.spawn('ant', HILL.x, HILL.z, { hill: HILL });
  w.lift(e); w.P.x = 220; w.run(0.1); w.drop();
  w.bugs.cull();
  assert.ok(!e.dead && inScene(w, e));
  w.P.x = 600; w.bugs.cull();
  assert.ok(e.dead, 'but it is not kept forever');
});

test('module: prey freed from a web flies on the right way up', () => {
  for (const how of ['lift', 'kill']) {
    const w = sim({ empty: true });
    w.P.x = 30;
    const s = w.bugs.spawn('orbweaver', 0, 0), bee = w.bugs.spawn('bee', s.web.x, s.web.z, { y: s.web.y });
    s.cd = 0;
    assert.equal(w.run(20, () => { if (!bee.snare) bee.g.position.set(s.web.x, s.web.y, s.web.z); return !(s.st === 'wrap' && s.t < 0.7); }), false, 'caught and being wrapped');
    assert.ok(spin(bee) > 0.5);
    if (how === 'lift') w.lift(s); else w.bugs.kill(s);
    w.run(1);
    assert.ok(!bee.dead && !bee.snare && spin(bee) < 1e-6, `upright after ${how}`);
  }
});

test('module: a crawler let go outside its habitat walks on instead of spinning', () => {
  for (const kind of ['dungbeetle', 'tarantula', 'scorpion']) {
    const w = sim({ day: kind === 'dungbeetle' ? 0.25 : 0.7, empty: true, lakes: [] });
    const e = w.bugs.spawn(kind, 0, 0);
    w.lift(e); e.sting = 0; w.drop();
    w.P.x = 60;
    let far = 0;
    w.run(90, () => { far = Math.max(far, Math.hypot(e.g.position.x, e.g.position.z)); });
    assert.ok(far > 2.5, `${kind} got ${far.toFixed(2)} m away`);
  }
  /* at home it still turns back at the border */
  const w = sim({ day: 0.7, empty: true, lakes: [], biome: (x) => (x < 3 ? 'desert' : null) });
  w.P.z = 50;
  const e = w.bugs.spawn('scorpion', 0, 0);
  let out = -9;
  w.run(300, () => { out = Math.max(out, e.g.position.x); });
  assert.ok(out < 3.5, `stayed in the desert (${out.toFixed(2)})`);
});

test('module: an admin earthworm can be seen in dry weather, a wild one cannot', () => {
  const w = sim({ empty: true });
  const a = w.bugs.spawn('earthworm', 5, 0, { admin: true }), b = w.bugs.spawn('earthworm', 6, 0);
  a.adminSpawned = a.adminRoam = true;
  w.run(5);
  assert.ok(a.g.visible && !a.hid && a.dep === 0);
  assert.ok(b.hid && !b.g.visible);
  w.P.x = 4.6; w.run(1);
  assert.ok(a.hid, 'it still bolts from a footstep');
});

test('module: insects keep their legs and bodies behind the admin panel and the death screen', () => {
  const w = sim({ day: 0.55, empty: true });
  const list = ['ant', 'beetle', 'dungbeetle', 'orbweaver', 'jumpspider', 'tarantula', 'scorpion'].map((k, i) => w.bugs.spawn(k, 4 + i * 0.3, 0, { admin: true }));
  for (const e of list) e.adminSpawned = e.adminRoam = true;
  const fly = w.bugs.spawn('firefly', 4, 1);
  for (const mode of ['play', 'admin', 'dead']) {
    w.mode = mode; w.run(0.5);
    for (const e of list) if (!e.hid) assert.ok(e.g.userData.legs[0].visible && e.g.userData.legs[1].visible, `${e.kind} has legs in '${mode}'`);
    assert.ok(fly.g.userData.body.visible, `the firefly has a body in '${mode}'`);
  }
  w.P.x = -60; w.run(0.1);
  assert.ok(!list[1].g.userData.legs[0].visible, 'still dropped in the distance');
});

test('module: webs dim with the daylight', () => {
  const w = sim({ empty: true }), s = w.bugs.spawn('orbweaver', 0, 0), op = (day) => { w.day = day; w.run(0.6); return s.web.g.material.opacity; };
  const noon = op(NOON), night = op(MIDNIGHT), dawn = op(0.03);
  assert.ok(night < noon * 0.4, `${night} at night, ${noon} at noon`);
  assert.ok(dawn > noon, 'dew still shines when the sun is low');
});

test('module: the squawk of a lifted cicada and the hiss of a beetle come from the player', () => {
  for (const kind of ['cicada', 'beetle']) {
    const w = sim({ empty: true });
    w.P.x = 200; w.P.z = 300; w.run(0.1);
    const e = w.bugs.spawn(kind, 206, 300);
    w.heard.length = 0; w.lift(e);
    assert.deepEqual(w.heard, [{ x: 200, z: 300 }], kind);
  }
});

test('module: hunts end in a meal: mantis, dragonfly, web and jumping spider', () => {
  const hunt = (hunter, prey, day, y) => {
    const w = sim({ day, empty: true, lakes: hunter === 'dragonfly' ? [POND] : [] });
    w.P.x = hunter === 'dragonfly' ? POND.x - 30 : 30;
    const h = w.bugs.spawn(hunter, hunter === 'dragonfly' ? POND.x : 0, 0, hunter === 'dragonfly' ? { hx: POND.x, hz: 0, hr: 5, wy: 0 } : undefined);
    h.cd = 0;
    const q = w.bugs.spawn(prey, h.web ? h.web.x : h.g.position.x + 1.2, h.web ? h.web.z : h.g.position.z, { y });
    const seen = new Set();
    w.run(120, () => { seen.add(h.st); if (h.web && !q.snare && !q.dead) q.g.position.set(h.web.x, h.web.y, h.web.z); return !q.dead; });
    assert.ok(q.dead && !inScene(w, q), `${hunter} ate the ${prey} (went through ${[...seen]})`);
    assert.equal(w.bursts, 1);
    return seen;
  };
  assert.ok(hunt('mantis', 'caterpillar', 0.25).has('strike'));
  assert.ok(hunt('dragonfly', 'mosquito', 0.46).has('hunt'));
  assert.ok(hunt('orbweaver', 'housefly', 0.25).has('wrap'));
  assert.ok(hunt('jumpspider', 'housefly', 0.25, 0).has('hop'));
});

test('module: a caterpillar becomes a chrysalis and then a butterfly', () => {
  const w = sim({ asleep: true, fruits: [berryBush(8, 8)] });
  w.bugs.begin();
  for (const k of INSECT_KINDS) w.bugs.debug.wipe(k);
  const bush = w.bugs.debug.S.bushes[0], c = w.bugs.spawn('caterpillar', 8, 8, { bush });
  c.life = 1;
  const seen = new Set();
  w.run(60, () => { seen.add(c.st); return !c.dead; });
  assert.ok(seen.has('pupa') && c.dead);
  assert.equal(w.butterflies.length, 1);
  assert.equal(bush.guest, null, 'the bush is free again');
});

test('module: twenty minutes as a guest leave nothing behind in the scene', () => {
  const w = sim({ role: 'client', asleep: true, hills: [HILL], fruits: [berryBush(8, 8), berryBush(-9, 4)] });
  garden(w); w.bugs.begin();
  for (let m = 0; m < 20; m++) {
    w.day = (m * 0.13) % 1; w.rain = m % 5 === 4 ? 0.8 : 0;
    w.P.x = Math.sin(m) * 40; w.P.z = Math.cos(m * 1.7) * 40;
    for (let i = 0; i < 1200; i++) { w.t += 0.05; w.bugs.update(0.05, w.t); }
    const S = w.bugs.debug.S, all = [...w.bugs.bugs, ...w.bees, ...w.butterflies, ...w.ants].filter((e) => !e.dead);
    const owned = new Set(all.map((e) => e.g));
    for (const e of all) if (e.web) owned.add(e.web.g);
    for (const h of S.hives) owned.add(h.g);
    assert.deepEqual(w.scene.children.filter((o) => !owned.has(o)).length, 0, `minute ${m}: orphans`);
    assert.ok(w.scene.children.length < 120);
  }
});

test('an insect the player kills is gone at once and its kind stays away for a while', () => {
  const w = sim({ hills: [HILL], fruits: [berryBush(8, 8)] });
  garden(w);
  for (const kind of INSECT_KINDS) {
    const e = w.bugs.spawn(kind, 3, 3, { admin: true });
    assert.ok(e, `${kind} spawns`);
    assert.equal(w.bugs.slay(e), true, `${kind} dies`);
    assert.ok(e.dead && !inScene(w, e), `${kind} leaves the world`);
    assert.equal(w.bugs.slay(e), false, `${kind} dies once`);
  }
  w.run(1);
  for (const k of INSECT_KINDS) w.bugs.debug.wipe(k);
  for (let i = 0; i < 5; i++) { w.run(4); w.bugs.topUp(30); }
  const early = w.bugs.counts();
  assert.equal(NEW_KINDS.reduce((n, k) => n + early[k], early.ant), 0, 'none are back within twenty seconds');
  w.run(40);
  for (let i = 0; i < 5; i++) w.bugs.topUp(30);
  const late = w.bugs.counts();
  assert.ok(NEW_KINDS.some((k) => late[k] > 0), 'the world fills up again later');
});
