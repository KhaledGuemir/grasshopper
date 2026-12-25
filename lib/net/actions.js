/* What a guest may do, decided by the host.
 *
 * A guest never changes the shared world itself. It asks (a CMD message), the
 * host checks the request against what IT knows and then either does it - and
 * tells everybody - or answers "no". This module holds the parts of that
 * decision that need no scene: who may act, how often, how far, who gets hurt
 * how much, what came out of the chest, and which player an animal goes for.
 *
 * Pure: no DOM, no three.js, no clock of its own, no allocation in the
 * functions that run per frame. Distances are metres, times are milliseconds
 * supplied by the caller. */

/* ---------- reach ----------
 * The reach of each action in solo play. A guest aims at a picture of the world
 * that is a moment old (interpolation delay plus latency), and so is the
 * position the host has for the guest: SLACK is what the two may add up to. */
import { bagCount } from '../hud/bag.js';

export const REACH = Object.freeze({
  use: 3.6, eat: 2.8, fruit: 3.1, lift: 3.4, fish: 4.6, feed: 3.2, feedBird: 4.4,
  horse: 4.4, camel: 5, bull: 4.8,
});
export const SLACK = 1.8;

export function inReach(ax, az, bx, bz, reach, slack = SLACK) {
  const dx = bx - ax, dz = bz - az, r = reach + slack;
  return dx * dx + dz * dz <= r * r; /* false for NaN */
}

/* ---------- may this player act at all? ----------
 * `v` is the host's own view of the actor: {dead, holding, ride, car, tornado}.
 * Returns '' when it may, else a short reason that goes on the wire. */
const HANDS = new Set(['punch', 'shoot', 'use', 'eat', 'fruit', 'lift', 'mount', 'catch']);
/* May this player be picked up by another one? `v` as above, plus baseY (upstairs
 * in a tower), morph and slipT, until when it cannot be grabbed again. */
export function refuseLift(v, now) {
  if (v.dead) return 'dead';
  if (v.heldBy || v.ride || v.car || v.tornado || v.morph || v.baseY > 0.2) return 'busy';
  return now < (v.slipT || 0) ? 'slip' : '';
}
export function refuse(type, v) {
  if (v.dead) return 'dead';
  if (HANDS.has(type)) {
    if (v.tornado || v.heldBy) return 'busy'; /* somebody carries this player */
    if (v.holding) return 'full';
    if (v.ride || v.car) return 'busy';
    return '';
  }
  if (type === 'feed') return v.holding ? '' : 'empty';
  if (type === 'snack') return ''; /* out of the bag: also in the saddle */
  return 'unknown';
}

/* ---------- how often ----------
 * One token bucket per kind of action. Honest commands arrive bunched after a
 * hiccup, so a few may come at once; over time nobody beats the real rate. */
const EVERY = { punch: 320, use: 150, eat: 150, fruit: 150, lift: 200, feed: 200, mount: 300, catch: 2400, snack: 200 };
export function createGate() {
  const t = Object.create(null);
  return {
    /* `every` (ms between two uses) overrides the table: the fire rate of a gun */
    take(type, now, every = EVERY[type] || 200, burst = type === 'catch' ? 1 : 3) {
      const full = every * burst;
      const have = t[type] === undefined ? full : Math.min(full, t[type].have + now - t[type].at);
      const b = t[type] || (t[type] = { have: 0, at: 0 });
      b.at = now;
      /* up to 10 % early is jitter, not cheating; the next one pays it back */
      if (have < every * 0.9) { b.have = have; return false; }
      b.have = have - every;
      return true;
    },
  };
}

/* ---------- hearts ----------
 * The host owns a guest's hearts. The guest reports its own number, because
 * hunger runs on its machine, but a report can only ever lower it, and only
 * counts once the guest has seen the host's last change (`hn` numbers those).
 * So a report that crossed a bite on the way neither undoes the bite nor heals,
 * and a guest that leaves `hn` out simply cannot heal itself. */
export const HP_MAX = 10;
export function createVitals(max = HP_MAX) {
  return {
    hp: max, hn: 0,
    get dead() { return this.hp <= 0; },
    /* same formula as hurt() in the game */
    hurt(n, armor = 0) {
      if (this.hp <= 0 || !(n > 0)) return 0;
      const d = Math.min(this.hp, Math.max(0.05, n * (1 - Math.min(0.95, Math.max(0, armor)))));
      this.hp -= d;
      if (this.hp < 1e-6) this.hp = 0;
      this.hn++;
      return d;
    },
    heal(n) { if (this.hp > 0 && n > 0) { this.hp = Math.min(max, this.hp + n); this.hn++; } },
    kill() { if (this.hp > 0) { this.hp = 0; this.hn++; } },
    respawn() { this.hp = max; this.hn++; },
    report(hp, hn) {
      hp = Number(hp);
      if (!Number.isFinite(hp) || (Number(hn) || 0) !== this.hn) return;
      if (hp < 0) hp = 0;
      /* the wire rounds to a tenth: that is not damage */
      if (hp === 0 || hp < this.hp - 0.051) this.hp = Math.min(this.hp, hp);
    },
  };
}

/* ---------- gear ----------
 * What the host has given a guest. Damage is looked up here, never taken from
 * the message. It outlives a reload, so the guest gets its things back. */
export function createGear(guns) {
  return { guns: guns.map(() => false), ammo: guns.map(() => 0), swords: [], armor: 0, rod: false, bag: {} };
}
export function gearToWire(g) {
  return { g: g.guns.map((o, i) => (o ? g.ammo[i] : -1)), s: g.swords.slice(), a: g.armor, r: g.rod ? 1 : 0, b: bagCount(g.bag) ? { ...g.bag } : undefined };
}

/* What a chest holds for THIS player: the same rules for everyone. `gear` needs
 * guns (booleans), swords (indices), armor (0..1) and rod. */
export function chestPrize(loot, gear, defs, rng) {
  const ammo = () => (gear.guns.some(Boolean) ? { k: 'ammo' } : { k: 'gun', i: 0, q: 1 });
  if (loot === 'food') return { k: 'food' };
  if (loot === 'ammo') return ammo();
  if (loot === 'rod') return gear.rod ? { k: 'fish' } : { k: 'rod' };
  if (loot === 'sword') {
    const pool = [];
    for (let i = 0; i < defs.swords.length; i++) if (!gear.swords.includes(i)) pool.push(i);
    return pool.length ? { k: 'sword', i: pool[Math.floor(rng() * pool.length)] } : { ...ammo(), sw: 1 };
  }
  if (loot === 'armor') {
    const pool = defs.armors.filter((a) => a.red > gear.armor + 0.001);
    return pool.length ? { k: 'armor', id: pool[Math.floor(rng() * pool.length)].id } : { ...ammo(), nb: 1 };
  }
  if (loot === 'ak47') return { k: 'gun', i: 3 };
  if (loot === 'biggame') return { k: 'gun', i: 4 };
  return { k: 'gun', i: Math.floor(rng() * 3) };
}
/* write a prize into the host's ledger */
export function grantPrize(gear, prize, defs) {
  if (prize.k === 'gun') { gear.guns[prize.i] = true; gear.ammo[prize.i] = defs.guns[prize.i].cap; }
  else if (prize.k === 'ammo') defs.guns.forEach((d, i) => { if (gear.guns[i]) gear.ammo[i] = d.cap; });
  else if (prize.k === 'sword') { if (!gear.swords.includes(prize.i)) gear.swords.push(prize.i); }
  else if (prize.k === 'armor') gear.armor = Math.max(gear.armor, defs.armors.find((a) => a.id === prize.id).red);
  else if (prize.k === 'rod') gear.rod = true;
}

/* The blade or fist behind a punch: only a sword the host gave out counts. */
export function punchDamage(gear, w, swords) {
  return Number.isInteger(w) && gear.swords.includes(w) ? swords[w].dmg : 1;
}
/* The gun behind a shot, or null: unknown, not owned, or out of ammunition. */
export function gunFor(gear, w, guns) {
  return Number.isInteger(w) && gear.guns[w] && gear.ammo[w] > 0 ? guns[w] : null;
}
/* Clean the hit list of a shot: at most `pellets` hits, spread over entities.
 * Returns [[id, hits], ...] with every id once. */
export function shotHits(h, pellets) {
  const out = [];
  if (!Array.isArray(h)) return out;
  let left = pellets;
  for (let i = 0; i < h.length && i < 16 && left > 0; i++) {
    const row = h[i];
    if (!Array.isArray(row) || typeof row[0] !== 'string') continue;
    const n = Math.min(left, Math.max(0, Math.floor(Number(row[1]) || 0)));
    if (!n) continue;
    left -= n;
    const seen = out.find((o) => o[0] === row[0]);
    if (seen) seen[1] += n;
    else out.push([row[0], n]);
  }
  return out;
}

/* ---------- which player does an animal go for? ----------
 * The nearest one that is up and playing. It does not change its mind for a
 * hair's breadth: `cur`, the one it is after, is kept until somebody is clearly
 * closer. Null when nobody qualifies. No allocation: runs per animal per frame. */
export function nearestFoe(list, x, z, cur) {
  let best = null, bd = Infinity, cd = Infinity;
  for (let i = 0; i < list.length; i++) {
    const v = list[i];
    if (!v.ok) continue;
    const dx = v.x - x, dz = v.z - z, d = Math.sqrt(dx * dx + dz * dz);
    if (v === cur) cd = d;
    if (d < bd) { bd = d; best = v; }
  }
  return cd < Infinity && cd <= bd * 1.25 + 1 ? cur : best;
}

/* How far a knock-back carries a player who is thrown at v0 m/s with take-off
 * speed jv: the horizontal speed fades by .35 per second in the air and by .01
 * per second after landing (see the on-foot branch of update()). */
export function knockReach(v0, jv) {
  const T = (2 * jv) / 20, air = Math.pow(0.35, T);
  return (v0 * (1 - air)) / 1.0498 + (v0 * air) / 4.605;
}
