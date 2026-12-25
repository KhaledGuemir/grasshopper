/* The rules animals live by, kept apart from the game loop so they can be
 * read in one place and tested without a browser: how each species walks and
 * runs, what frightens it and from how far, when it sleeps, how a herd picks
 * its way, and how fast a body can turn and speed up.
 *
 * Nothing here draws random numbers or keeps state: callers pass in the
 * random values and own the entities.
 */

const PI = Math.PI;
const TAU = PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
function angDiff(a, b) {
  let d = (b - a) % TAU;
  if (d > PI) d -= TAU;
  if (d < -PI) d += TAU;
  return d;
}

/* How each species gets about and what it does about the player.
 *   walk / run   metres per second when wandering and when bolting
 *   turn / acc   radians per second it can swing round, m/s^2 it can gain
 *   alert        the player this close makes it stop and stare
 *   flee         the player this close makes it bolt (0 = it never runs from you)
 *   stam / rest  seconds it can keep running, and seconds it must then stand
 *   graze        share of its standing time spent with its head down eating
 *   herd         how far it looks for its own kind (0 = solitary)
 *   spread       how far from the middle of the herd it will stray
 *   sleep        'lie' on the ground, 'doze' on its feet, or null
 *   hours        'day' animals sleep at night, 'cat' naps at noon too,
 *                'heat' dozes through the hot afternoon, 'night' sleeps by day
 *   startle      what it says when it bolts; idle: what it says now and then
 */
export const FLIGHT = {
  cow: { walk: 0.9, run: 3.6, turn: 1.7, acc: 2.6, alert: 7, flee: 0, stam: 5, rest: 2, graze: 0.75, herd: 45, spread: 9, sleep: 'lie', hours: 'day', startle: 'moo', idle: 'moo', every: 46 },
  sheep: { walk: 1.0, run: 4, turn: 2.8, acc: 6, alert: 13, flee: 9, stam: 3.5, rest: 3, graze: 0.7, herd: 30, spread: 6, sleep: 'lie', hours: 'day', startle: 'baa', idle: 'baa', every: 34 },
  deer: { walk: 1.3, run: 7, turn: 3.4, acc: 11, alert: 25, flee: 15, stam: 3.5, rest: 3, graze: 0.6, herd: 34, spread: 10, sleep: 'lie', hours: 'day', startle: 'snort' },
  zebra: { walk: 1.4, run: 6.5, turn: 2.8, acc: 9, alert: 21, flee: 14, stam: 3.5, rest: 3, graze: 0.65, herd: 44, spread: 10, sleep: 'doze', hours: 'day', startle: 'yip', idle: 'yip', every: 60 },
  meerkat: { walk: 1.6, run: 4.5, turn: 7, acc: 14, alert: 22, flee: 12, stam: 3.5, rest: 3, graze: 0.45, herd: 24, spread: 6, sleep: 'lie', hours: 'day', startle: 'yip' },
  bunny: { walk: 1.3, run: 5.5, turn: 8, acc: 16, alert: 11, flee: 6.5, stam: 2, rest: 3, graze: 0.6, herd: 0, spread: 0, sleep: 'lie', hours: 'day' },
  horse: { walk: 1.4, run: 6, turn: 2.4, acc: 6, alert: 10, flee: 0, stam: 4, rest: 2, graze: 0.6, herd: 34, spread: 10, sleep: 'doze', hours: 'day', startle: 'neigh', idle: 'neigh', every: 70 },
  camel: { walk: 1.4, run: 4, turn: 1.8, acc: 3, alert: 9, flee: 0, stam: 4, rest: 2, graze: 0.35, herd: 34, spread: 10, sleep: 'lie', hours: 'day', startle: 'groan', idle: 'groan', every: 80 },
  elephant: { walk: 1.1, run: 3, turn: 1.2, acc: 1.8, alert: 13, flee: 0, stam: 4, rest: 2, graze: 0.5, herd: 50, spread: 12, sleep: 'doze', hours: 'day', startle: 'trumpet' },
  dog: { walk: 1.6, run: 3.8, turn: 5.5, acc: 10, alert: 18, flee: 0, stam: 6, rest: 2, graze: 0, herd: 0, spread: 0, sleep: 'lie', hours: 'day', startle: 'bark' },
  cat: { walk: 1.0, run: 2.6, turn: 7, acc: 12, alert: 11, flee: 4.2, stam: 1.6, rest: 4, graze: 0, herd: 0, spread: 0, sleep: 'lie', hours: 'cat', startle: 'meow' },
  bear: { walk: 1.3, run: 7, turn: 3.4, acc: 9, alert: 0, flee: 0, stam: 9, rest: 2, graze: 0, herd: 0, spread: 0, sleep: 'lie', hours: 'night' },
  snowbear: { walk: 1.4, run: 7, turn: 3.4, acc: 9, alert: 0, flee: 0, stam: 9, rest: 2, graze: 0, herd: 0, spread: 0, sleep: 'lie', hours: 'day' },
  lion: { walk: 1.3, run: 6.4, turn: 3.6, acc: 11, alert: 0, flee: 0, stam: 9, rest: 2, graze: 0, herd: 30, spread: 8, sleep: 'lie', hours: 'heat' },
  tiger: { walk: 1.3, run: 7.2, turn: 3.8, acc: 12, alert: 0, flee: 0, stam: 9, rest: 2, graze: 0, herd: 0, spread: 0, sleep: 'lie', hours: 'heat' },
  wolf: { walk: 2.0, run: 6.8, turn: 4.4, acc: 13, alert: 0, flee: 0, stam: 9, rest: 2, graze: 0, herd: 40, spread: 9, sleep: null, hours: 'night' },
  chicken: { walk: 0.9, run: 2.8, turn: 8, acc: 14, alert: 5, flee: 2.6, stam: 1.1, rest: 2.5, graze: 0.5, herd: 16, spread: 4, sleep: 'lie', hours: 'day', startle: 'squawk', idle: 'cluck', every: 9 },
  penguin: { walk: 1.0, run: 3.2, turn: 4, acc: 6, alert: 9, flee: 3.6, stam: 2.2, rest: 3, graze: 0, herd: 30, spread: 5, sleep: 'doze', hours: 'day', startle: 'honk', idle: 'honk', every: 40 },
};
const DEFAULT = FLIGHT.dog;
export function flightOf(kind) {
  return FLIGHT[kind] || DEFAULT;
}

/* Is an animal with these habits asleep at this time of day?
   dayT runs 0 sunrise, .25 noon, .5 sunset, .75 midnight. `own` shifts the
   bedtime a little for each animal so a herd does not drop as one. */
export function asleepAt(hours, dayT, own) {
  const d = (((dayT + (own || 0)) % 1) + 1) % 1;
  if (hours === 'day') return d > 0.57 && d < 0.965;
  if (hours === 'cat') return (d > 0.2 && d < 0.32) || (d > 0.7 && d < 0.93);
  if (hours === 'heat') return d > 0.16 && d < 0.4;
  if (hours === 'night') return d < 0.5;
  return false;
}

/* The heading a herd animal picks when it sets off: back toward the middle
   when it has strayed, otherwise roughly the way everyone else is facing.
   (hx, hz) is the sum of the others' facing vectors, n how many there are,
   r1 and r2 two random numbers in 0..1. A loner just picks a direction. */
export function herdHeading(px, pz, cx, cz, hx, hz, n, spread, r1, r2) {
  if (!n) return r1 * TAU;
  const dx = cx - px, dz = cz - pz;
  const d = Math.sqrt(dx * dx + dz * dz);
  if (d > spread) return Math.atan2(dx, dz) + (r1 - 0.5) * 0.9;
  if (hx * hx + hz * hz < 0.04 * n * n) return r1 * TAU;
  /* near the middle: drift with the herd, and one time in four strike out so the herd itself wanders */
  return Math.atan2(hx, hz) + (r1 - 0.5) * (r2 < 0.25 ? 3.4 : 1.2);
}

/* One step of a body that cannot pivot on the spot. S = { v, yaw, go } is
   updated in place: v is the speed it has built up, yaw its heading, go the
   speed it actually makes good this step (it slows to take a sharp corner). */
export function steerStep(S, dir, want, dt, turn, acc) {
  const v0 = S.v;
  S.v = want > v0 ? Math.min(want, v0 + acc * dt) : Math.max(want, v0 - acc * 2.5 * dt);
  const dd = angDiff(S.yaw, dir), ad = Math.abs(dd);
  /* the faster it travels the wider it swings */
  const step = turn * (1 - 0.4 * clamp(S.v / 9, 0, 1)) * dt;
  S.yaw += clamp(dd, -step, step);
  const k = ad > 1.7 ? 0.3 : ad > 0.5 ? 1 - (ad - 0.5) * 0.58 : 1;
  S.go = S.v * k;
  return S;
}

/* How close the player may come before this animal reacts, given how the
   player is moving (noise: ~.7 creeping, 1 walking, 1.3 sprinting) and
   whether the animal is asleep. */
export function reactDistance(base, noise, asleep) {
  return base * noise * (asleep ? 0.38 : 1);
}

/* A wandering animal has touched something that pushed it by (nx, nz). It keeps
   its heading if that already leads clear (the body may still be swinging round
   to it) and otherwise picks one within a radian of straight away from the
   obstacle. r is a random number in 0..1. */
export function turnAway(dir, nx, nz, r) {
  if (nx * nx + nz * nz < 1e-12) return dir;
  if (Math.sin(dir) * nx + Math.cos(dir) * nz > 0) return dir;
  return Math.atan2(nx, nz) + (r - 0.5) * 2;
}

/* Is a body with this heading squarely facing a goal (dx, dz) away? Someone who
   touches a wall gives up only then: until then they are still turning round,
   and the wall is not in their way. */
export function facing(yaw, dx, dz) {
  return Math.abs(angDiff(yaw, Math.atan2(dx, dz))) < 1;
}

/* How close the player gets to a bird before it takes off. Running at it flushes
   it from afar; walking up must stay inside the lift reach (about 2.75 m on the
   ground), or a bird could never be picked up or fed. */
export function flushDistance(speed, asleep) {
  return speed > 6.5 && !asleep ? 7.5 : 1.6;
}
