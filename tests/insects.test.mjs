import test from 'node:test';
import assert from 'node:assert/strict';

import {
  INSECTS, INSECT_KINDS, LEGACY_KINDS, NEW_KINDS, NEW_FIND_COUNT, activity, ballRoll, biomeWeight, cricketChirpGap,
  dayPhase, flashLevel, foodOf, grabHurts, hopArc, hourActivity, hunts, inchwormPose, isInsectKind, isPrey, labelOf,
  nextSpawnKind, nightWarmth, outLevel, preyKinds, shouldRetire, shouldShelter, sings, speciesOfKind, trailOffset,
  wantedCount, weatherActivity, wetness, windowLevel,
} from '../lib/world/insect-rules.js';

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
