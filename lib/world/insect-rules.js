/* Rules for the insect ecosystem: where each species lives, when it is awake,
 * how it copes with weather, who eats it, and a few pure motion helpers.
 *
 * Nothing here touches the DOM, three.js or the game's random stream, so the
 * whole file is unit-tested in tests/insects.test.mjs. lib/world/insects.js is
 * the only consumer: it asks these rules "how many", "is it awake", "who can
 * eat this", and does the modelling, animation and sound itself.
 *
 * Time of day uses the game's own clock: dayT 0 = sunrise (06:00), .25 = noon,
 * .5 = sunset (18:00), .75 = midnight.
 */

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const TAU = Math.PI * 2;

/* ---- species table ----
 * cap      most individuals kept near the player when conditions are perfect
 * hours    activity windows in dayT; a window may wrap past midnight (from > to)
 * fade     how gently a window opens and closes, in dayT
 * storm    storm intensity (0..1) at which the species has fully taken shelter
 * biomes   share of `cap` on each island (missing = 0): nothing but the
 *          hardiest lives in the snow
 * habitat  what it has to be near to be placed at all
 * spawn    ring around the player in which new ones appear
 * despawn  distance at which one that was left behind is removed
 * startle  how close the player gets before it reacts
 * eatenBy  predators that take it
 * species  name written into the field notes (null = not a new find)
 * rain     true for the damp-lovers: rain and wet ground bring them out
 *          instead of sending them to shelter (storm is ignored for them)
 * grab     what it does to a hand that picks it up ('sting' or 'bite'), if
 *          anything. Nothing in this table ever attacks unprovoked.
 *
 * The table also holds the other small crawlers that share the insects'
 * scale and plumbing (spiders, a scorpion, a snail, a worm, a pill bug):
 * "insect" is this module's word for all of them, never the player's.
 */
export const INSECTS = {
  /* --- the original five --- */
  bee: {
    label: 'Bee', species: 'bee', cap: 6, hours: [{ from: 0.045, to: 0.455 }], fade: 0.035, storm: 0.3,
    biomes: { home: 1, savanna: 0.7, desert: 0.35 }, habitat: 'flowers', spawn: [10, 46], despawn: 95,
    startle: 0, eatenBy: ['bird', 'mantis', 'frog', 'human', 'orbweaver'], food: null,
  },
  butterfly: {
    label: 'Butterfly', species: 'butterfly', cap: 5, hours: [{ from: 0.06, to: 0.44 }], fade: 0.04, storm: 0.25,
    biomes: { home: 1, savanna: 0.8, desert: 0.3 }, habitat: 'flowers', spawn: [8, 40], despawn: 95,
    startle: 1.5, eatenBy: ['bird', 'mantis', 'frog', 'lizard', 'human', 'orbweaver'], food: null,
  },
  ant: {
    label: 'Ant', species: 'ant', cap: 7, hours: [{ from: 0.0, to: 0.5 }, { from: 0.5, to: 1.0, level: 0.3 }], fade: 0.03,
    storm: 0.45, biomes: { home: 1, savanna: 1 }, habitat: 'hill', spawn: [0, 110], despawn: 150,
    startle: 0.7, eatenBy: ['bird', 'lizard', 'frog', 'human', 'jumpspider'], food: 'ant',
  },

  /* --- new species --- */
  dragonfly: {
    label: 'Dragonfly', species: 'dragonfly', cap: 3, hours: [{ from: 0.07, to: 0.46 }], fade: 0.035, storm: 0.25,
    biomes: { home: 1, savanna: 1, desert: 0.7 }, habitat: 'water', range: 95, spawn: [0, 95], despawn: 140,
    startle: 2.6, eatenBy: ['bird', 'frog'], eats: ['mosquito', 'housefly'], food: 'dragonfly',
  },
  firefly: {
    label: 'Firefly', species: 'firefly', cap: 12, hours: [{ from: 0.485, to: 0.82 }], fade: 0.03, storm: 0.3,
    biomes: { home: 1, savanna: 0.6 }, habitat: 'cover', range: 60, spawn: [4, 28], despawn: 70,
    startle: 1.2, eatenBy: ['frog', 'orbweaver'], food: null,
  },
  ladybug: {
    label: 'Ladybug', species: 'ladybug', cap: 4, hours: [{ from: 0.05, to: 0.46 }], fade: 0.04, storm: 0.5,
    biomes: { home: 1, savanna: 0.5 }, habitat: 'flowers', spawn: [5, 30], despawn: 75,
    startle: 1.15, eatenBy: ['mantis'], food: null,
  },
  beetle: {
    label: 'Beetle', species: 'beetle', cap: 2, hours: [{ from: 0.02, to: 0.66 }], fade: 0.04, storm: 0.6,
    biomes: { home: 1, savanna: 0.5 }, habitat: 'trees', range: 45, spawn: [6, 34], despawn: 75,
    startle: 1.6, eatenBy: ['bird', 'lizard'], food: 'beetle',
  },
  dungbeetle: {
    label: 'Dung beetle', species: 'dung beetle', cap: 3, hours: [{ from: 0.04, to: 0.47 }], fade: 0.035, storm: 0.5,
    biomes: { savanna: 1, desert: 0.7 }, habitat: 'open', spawn: [7, 34], despawn: 80,
    startle: 1.1, eatenBy: ['bird', 'lizard'], food: 'beetle',
  },
  moth: {
    label: 'Moth', species: 'moth', cap: 4, hours: [{ from: 0.52, to: 0.97 }], fade: 0.03, storm: 0.35,
    biomes: { home: 1, savanna: 0.8, desert: 0.6, snow: 0.3 }, habitat: 'lights', spawn: [4, 30], despawn: 75,
    startle: 0, eatenBy: ['bird', 'frog', 'mantis', 'lizard', 'human', 'orbweaver'], food: 'moth',
  },
  mantis: {
    label: 'Mantis', species: 'mantis', cap: 2, hours: [{ from: 0.04, to: 0.48 }], fade: 0.04, storm: 0.6,
    biomes: { home: 1, savanna: 0.8, desert: 0.3 }, habitat: 'grass', spawn: [6, 30], despawn: 75,
    startle: 1.4, eatenBy: ['bird'],
    eats: ['bee', 'butterfly', 'moth', 'ladybug', 'cricket', 'mosquito', 'caterpillar', 'housefly'], food: null,
  },
  cicada: {
    label: 'Cicada', species: 'cicada', cap: 3, hours: [{ from: 0.05, to: 0.47 }], fade: 0.04, storm: 0.2,
    biomes: { home: 1, savanna: 0.8 }, habitat: 'trunks', range: 50, spawn: [8, 50], despawn: 90,
    startle: 2.4, eatenBy: ['bird', 'mantis'], food: 'cicada',
  },
  cricket: {
    label: 'Cricket', species: 'cricket', cap: 4, hours: [{ from: 0.5, to: 0.985 }], fade: 0.025, storm: 0.4,
    biomes: { home: 1, savanna: 0.8, desert: 0.5 }, habitat: 'grass', spawn: [7, 32], despawn: 75,
    startle: 0.9, eatenBy: ['bird', 'frog', 'lizard', 'mantis', 'human', 'tarantula', 'scorpion'], food: 'cricket',
  },
  mosquito: {
    label: 'Mosquito', species: 'mosquito', cap: 8,
    hours: [{ from: 0.42, to: 0.62 }, { from: 0.62, to: 0.93, level: 0.4 }, { from: 0.95, to: 0.06, level: 0.6 }],
    fade: 0.025, storm: 0.2, biomes: { home: 1, savanna: 1, desert: 0.5 }, habitat: 'water', range: 60,
    spawn: [0, 60], despawn: 95, startle: 0, eatenBy: ['dragonfly', 'frog', 'mantis', 'human', 'orbweaver', 'jumpspider'], food: null,
  },
  wasp: {
    label: 'Wasp', species: 'wasp', cap: 3, hours: [{ from: 0.06, to: 0.45 }], fade: 0.035, storm: 0.3,
    biomes: { home: 1, savanna: 0.6, desert: 0.3 }, habitat: 'fruit', range: 70, spawn: [0, 70], despawn: 100,
    startle: 0, eatenBy: ['human'], food: null, grab: 'sting',
  },
  caterpillar: {
    label: 'Caterpillar', species: 'caterpillar', cap: 3, hours: [{ from: 0.02, to: 0.48 }], fade: 0.04, storm: 0.55,
    biomes: { home: 1, savanna: 0.5 }, habitat: 'bushes', range: 60, spawn: [0, 60], despawn: 90,
    startle: 0.9, eatenBy: ['bird', 'mantis', 'lizard'], food: 'caterpillar',
  },

  /* --- spiders and the other small crawlers --- */
  orbweaver: {
    label: 'Orb-weaver spider', species: 'orb-weaver spider', cap: 2, hours: [{ from: 0, to: 1 }], fade: 0.03, storm: 0.6,
    biomes: { home: 1, savanna: 0.6 }, habitat: 'web', range: 40, spawn: [6, 38], despawn: 90,
    startle: 1.3, eatenBy: ['bird'], eats: ['mosquito', 'moth', 'housefly', 'bee', 'butterfly', 'firefly'], food: null,
  },
  jumpspider: {
    label: 'Jumping spider', species: 'jumping spider', cap: 2, hours: [{ from: 0.04, to: 0.47 }], fade: 0.035, storm: 0.45,
    biomes: { home: 1, savanna: 0.8, desert: 0.8 }, habitat: 'rocks', spawn: [5, 30], despawn: 75,
    startle: 0.8, eatenBy: ['bird', 'lizard'], eats: ['housefly', 'ant', 'mosquito'], food: null,
  },
  tarantula: {
    label: 'Tarantula', species: 'tarantula', cap: 1, hours: [{ from: 0.52, to: 0.96 }], fade: 0.03, storm: 0.5,
    biomes: { desert: 1, savanna: 1 }, habitat: 'open', spawn: [8, 30], despawn: 80,
    startle: 1.7, eatenBy: [], eats: ['cricket'], food: null, grab: 'bite',
  },
  scorpion: {
    label: 'Scorpion', species: 'scorpion', cap: 2, hours: [{ from: 0.53, to: 0.97 }], fade: 0.03, storm: 0.5,
    biomes: { desert: 1 }, habitat: 'open', spawn: [7, 30], despawn: 80,
    startle: 1.5, eatenBy: [], eats: ['cricket'], food: null, grab: 'sting',
  },
  snail: {
    label: 'Snail', species: 'snail', cap: 3, hours: [{ from: 0.52, to: 0.07 }], fade: 0.04, storm: 2, rain: true,
    biomes: { home: 1, savanna: 0.4 }, habitat: 'damp', range: 45, spawn: [4, 30], despawn: 70,
    startle: 1.0, eatenBy: ['bird', 'frog'], food: 'snail',
  },
  earthworm: {
    label: 'Earthworm', species: 'earthworm', cap: 4, hours: [{ from: 0, to: 1, level: 0 }], fade: 0.03, storm: 2, rain: true,
    biomes: { home: 1, savanna: 0.5 }, habitat: 'grass', spawn: [4, 26], despawn: 70,
    startle: 0.9, eatenBy: ['bird', 'frog', 'lizard'], food: 'worm',
  },
  pillbug: {
    label: 'Pill bug', species: 'pill bug', cap: 3, hours: [{ from: 0, to: 1, level: 0.6 }, { from: 0.5, to: 0.98 }], fade: 0.03,
    storm: 2, rain: true, biomes: { home: 1, savanna: 0.4 }, habitat: 'trees', range: 45, spawn: [5, 30], despawn: 70,
    startle: 1.0, eatenBy: ['bird', 'frog', 'lizard'], food: 'pill bug',
  },
  housefly: {
    label: 'Housefly', species: 'housefly', cap: 4, hours: [{ from: 0.04, to: 0.48 }], fade: 0.035, storm: 0.25,
    biomes: { home: 1, savanna: 1, desert: 0.5 }, habitat: 'carrion', range: 55, spawn: [0, 55], despawn: 90,
    startle: 0, eatenBy: ['bird', 'frog', 'lizard', 'mantis', 'dragonfly', 'orbweaver', 'jumpspider', 'human'], food: null,
  },
};

export const INSECT_KINDS = Object.keys(INSECTS);
/* the three flyers and walkers that existed before this module */
export const LEGACY_KINDS = ['bee', 'butterfly', 'ant'];
export const NEW_KINDS = INSECT_KINDS.filter((k) => LEGACY_KINDS.indexOf(k) < 0);
/* Species the field notes did not have before: the twelve new kinds, plus the
 * butterfly, which could not be lifted until now. game.js adds this to its
 * own total. */
export const NEW_FIND_COUNT = NEW_KINDS.length + 1;

export function isInsectKind(kind) {
  return Object.prototype.hasOwnProperty.call(INSECTS, kind);
}
export function labelOf(kind) {
  return isInsectKind(kind) ? INSECTS[kind].label : String(kind || '');
}
export function speciesOfKind(kind) {
  return isInsectKind(kind) ? INSECTS[kind].species : null;
}
export function foodOf(kind) {
  return isInsectKind(kind) ? INSECTS[kind].food || null : null;
}

/* ---- clock ---- */
const wrap01 = (v) => ((v % 1) + 1) % 1;

/* The sun as the sky code sees it: elevation -1..1, daylight 0..1, and a
 * "heat" that lags the sun so the early afternoon is the hottest time. */
export function dayPhase(dayT, out) {
  const t = wrap01(Number(dayT) || 0);
  const sun = Math.sin(t * TAU);
  const light = clamp(sun * 3.2, 0, 1);
  const heat = clamp(Math.sin((t - 0.035) * TAU) * 1.45 - 0.12, 0, 1);
  const hour = (t * 24 + 6) % 24;
  let name = 'night';
  if (t < 0.06 || t > 0.97) name = 'dawn';
  else if (t < 0.44) name = 'day';
  else if (t < 0.56) name = 'dusk';
  const o = out || {};
  o.t = t; o.sun = sun; o.light = light; o.heat = heat; o.hour = hour; o.name = name; o.night = t >= 0.5;
  return o;
}

/* 0..1 membership of dayT in a window that may wrap past midnight, with a soft
 * edge `fade` wide on both sides. */
export function windowLevel(dayT, from, to, fade) {
  const t = wrap01(dayT);
  const f = Math.max(1e-4, fade || 0.03);
  const len = wrap01(to - from) || 1;
  const into = wrap01(t - from); /* how far past the opening edge */
  if (into <= len) return clamp(Math.min(into, len - into) / f + 0.5, 0, 1);
  const before = 1 - into; /* how far before the opening edge */
  const after = into - len; /* how far past the closing edge */
  return clamp(0.5 - Math.min(before, after) / f, 0, 1);
}

/* How active a species is at this time of day, 0..1. */
export function hourActivity(kind, dayT) {
  const def = INSECTS[kind];
  if (!def) return 0;
  let best = 0;
  for (let i = 0; i < def.hours.length; i++) {
    const w = def.hours[i];
    const v = windowLevel(dayT, w.from, w.to, def.fade) * (w.level == null ? 1 : w.level);
    if (v > best) best = v;
  }
  return best;
}

/* 1 in fair weather, falling to 0 once the storm reaches the species' limit.
 * The damp-lovers do not mind rain at all. */
export function weatherActivity(kind, storm) {
  const def = INSECTS[kind];
  if (!def) return 0;
  if (def.rain) return 1;
  const s = clamp(Number(storm) || 0, 0, 1);
  const limit = def.storm;
  if (s >= limit) return 0;
  const start = limit * 0.4;
  if (s <= start) return 1;
  return 1 - (s - start) / (limit - start);
}

export function biomeKey(biome) {
  return biome === 'desert' || biome === 'snow' || biome === 'savanna' ? biome : 'home';
}
export function biomeWeight(kind, biome) {
  const def = INSECTS[kind];
  if (!def) return 0;
  return def.biomes[biomeKey(biome)] || 0;
}

/* How wet the ground is, 0..1, given the last value: rain soaks it within
 * seconds, and it takes a couple of minutes of fair weather to dry out. */
export function wetness(prev, storm, dt) {
  const w = clamp(Number(prev) || 0, 0, 1), s = clamp(Number(storm) || 0, 0, 1);
  if (s > 0.15) return Math.min(1, w + dt * s * 0.12);
  return Math.max(0, w - dt / 140);
}

/* Hours and weather together, 0..1. env = { dayT, storm, biome, wet }.
 * For most species a storm cuts activity; for the damp-lovers wet ground
 * raises it, whatever the hour. */
export function outLevel(kind, env) {
  const def = INSECTS[kind];
  if (!def) return 0;
  const h = hourActivity(kind, env.dayT);
  if (def.rain) return Math.max(h, clamp(Number(env.wet) || 0, 0, 1));
  return h * weatherActivity(kind, env.storm);
}

/* Combined 0..1 activity where the player stands. */
export function activity(kind, env) {
  return outLevel(kind, env) * (biomeWeight(kind, env.biome) > 0 ? 1 : 0);
}

/* How many of a species should be around the player right now. */
export function wantedCount(kind, env) {
  const def = INSECTS[kind];
  if (!def) return 0;
  const a = outLevel(kind, env);
  if (a < 0.12) return 0;
  const n = def.cap * biomeWeight(kind, env.biome) * a;
  if (n <= 0) return 0;
  return Math.max(1, Math.round(n));
}

/* True when an individual that is already out should stop what it is doing
 * and take cover: its hours are over or the weather has turned. */
export function shouldShelter(kind, env) {
  const def = INSECTS[kind];
  if (!def) return true;
  if (def.rain) return outLevel(kind, env) < 0.12;
  return hourActivity(kind, env.dayT) < 0.12 || (Number(env.storm) || 0) >= def.storm;
}
/* 'sting', 'bite' or null: what happens to a hand that picks this one up. */
export function grabHurts(kind) {
  return isInsectKind(kind) ? INSECTS[kind].grab || null : null;
}

/* An individual is retired (removed quietly) only once it is surplus, taking
 * shelter, and far enough away that the player will not see it vanish. */
export function shouldRetire(kind, env, have, distance) {
  return distance > 26 && have > wantedCount(kind, env) && shouldShelter(kind, env);
}

/* Which species to add next: the one furthest below its wanted count.
 * `have` maps kind -> current count, `roll` is a 0..1 random number used to
 * break ties, `allow(kind)` lets the caller veto a species that has no
 * habitat in reach. Returns null when nothing is missing. */
export function nextSpawnKind(kinds, have, env, roll, allow) {
  let best = null;
  let bestScore = 0;
  const r = clamp(Number(roll) || 0, 0, 0.9999);
  for (let i = 0; i < kinds.length; i++) {
    const k = kinds[i];
    const want = wantedCount(k, env);
    const n = have[k] || 0;
    if (n >= want) continue;
    if (allow && !allow(k)) continue;
    /* deficit as a share of the target, nudged by the roll so equally hungry
       species take turns instead of always filling in table order */
    const score = (want - n) / want + ((i * 0.6180339887 + r) % 1) * 0.2;
    if (score > bestScore) {
      bestScore = score;
      best = k;
    }
  }
  return best;
}

/* ---- food web ---- */
export function isPrey(predator, kind) {
  const def = INSECTS[kind];
  return !!def && def.eatenBy.indexOf(predator) >= 0;
}
export function preyKinds(predator) {
  return INSECT_KINDS.filter((k) => isPrey(predator, k));
}
export function hunts(hunter, kind) {
  const def = INSECTS[hunter];
  return !!def && !!def.eats && def.eats.indexOf(kind) >= 0;
}

/* ---- voices ---- */
/* Cicadas need real heat and dry air; crickets need darkness; grasshoppers
 * stridulate in sunshine. */
const SING_PHASE = {};
export function sings(kind, env) {
  const ph = dayPhase(env.dayT, SING_PHASE);
  const storm = Number(env.storm) || 0;
  if (kind === 'cicada') return ph.heat >= 0.6 && storm < 0.15 && biomeWeight('cicada', env.biome) > 0;
  if (kind === 'cricket') return hourActivity('cricket', env.dayT) > 0.5 && storm < 0.35;
  if (kind === 'grasshopper') return ph.light > 0.45 && storm < 0.3;
  return false;
}

/* Seconds between a cricket's chirps. Crickets are thermometers (Dolbear's
 * law): the warmer the night, the faster they sing. warmth is 0..1. */
export function cricketChirpGap(warmth) {
  const w = clamp(Number(warmth) || 0, 0, 1);
  return 1.05 - 0.6 * w;
}
/* The nights are warmest right after sunset and coldest before dawn; the
 * desert and savanna hold more heat than the home meadows. */
export function nightWarmth(dayT, biome) {
  const t = wrap01(dayT);
  const sinceDusk = t >= 0.5 ? t - 0.5 : t + 0.5;
  const base = clamp(1 - sinceDusk * 1.7, 0.1, 1);
  const b = biomeKey(biome);
  return clamp(base * (b === 'desert' ? 1.15 : b === 'savanna' ? 1.05 : b === 'snow' ? 0.2 : 0.85), 0, 1);
}

/* A firefly's lantern: dark most of the cycle, a quick rise and a slower
 * fade. period in seconds, duty = lit share of the cycle. Returns 0..1. */
export function flashLevel(t, period, phase, duty) {
  const p = Math.max(0.2, period || 2.5);
  const d = clamp(duty == null ? 0.28 : duty, 0.05, 0.9);
  const u = wrap01(t / p + (phase || 0));
  if (u >= d) return 0;
  const k = u / d;
  return k < 0.22 ? k / 0.22 : Math.pow(1 - (k - 0.22) / 0.78, 1.6);
}

/* ---- motion helpers ---- */
/* Inchworm gait. One cycle: the tail walks up to the head and the body arches,
 * then the head reaches out and the body lies flat again. Returns how far the
 * tail and head have travelled (in strides) and how arched the body is.
 * Neither end ever moves backwards, and each gains exactly one stride. */
const smooth = (k) => k * k * (3 - 2 * k);
export function inchwormPose(cycle, out) {
  const u = wrap01(cycle);
  const o = out || {};
  if (u < 0.5) {
    const k = smooth(u / 0.5);
    o.tail = k; o.head = 0; o.arch = k;
  } else {
    const k = smooth((u - 0.5) / 0.5);
    o.tail = 1; o.head = k; o.arch = 1 - k;
  }
  return o;
}

/* A dung ball of radius r rolled a distance d turns by d / r radians. */
export function ballRoll(distance, radius) {
  return distance / Math.max(1e-4, radius);
}

/* Height of a hop that is k (0..1) of the way through, peaking at h. A real
 * jump is a parabola, not a sine: the takeoff is sharp and the top floats. */
export function hopArc(k, h) {
  const u = clamp(k, 0, 1);
  return 4 * h * u * (1 - u);
}

/* Sideways sway of an ant trail at k (0..1) along the path from the hill to
 * the food: zero at both ends, so every ant still arrives. */
export function trailOffset(k, amp, waves) {
  const u = clamp(k, 0, 1);
  return Math.sin(u * Math.PI) * Math.sin(u * Math.PI * (waves || 3)) * (amp || 0);
}
