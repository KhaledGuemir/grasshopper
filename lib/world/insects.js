/* The small-creature ecosystem: insects (and the other little crawlers that
 * share their scale) that live around the player.
 *
 *   const insects = createInsects({ THREE, scene, P, sfx, ... });   // see `ctx` below
 *   insects.note('flowers', groups)      // world generation hands over what it scattered
 *   insects.begin()                      // once, at the very end of world generation
 *   insects.update(dt, t)                // every frame, for every netRole
 *   insects.topUp() / insects.cull()     // from the game's streaming timers
 *
 * Everything here is cosmetic and local: each peer simulates its own insects,
 * none of them is in a network snapshot. Only Math.random() is used, never the
 * game's seeded stream, so the generated world is untouched.
 *
 * Each individual is a plain entity { g, insect:true, kind, held, ... } so the
 * game's lifting, culling and predators treat it like any other creature. The
 * three kinds that existed before this module (bee, butterfly, ant) still live
 * in the game's own arrays, which other systems iterate; every newer kind
 * lives in `insects.bugs`.
 *
 * Rules (where, when, how many, who eats whom) are in insect-rules.js, the
 * models in insect-models.js and the per-species behaviour in
 * insect-behaviors.js. This file is the plumbing between them and the game.
 */
import {
  INSECTS, INSECT_KINDS, LEGACY_KINDS, NEW_KINDS, biomeKey, biomeWeight, cricketChirpGap, dayPhase, foodOf,
  isInsectKind, isPrey, nextSpawnKind, nightWarmth, outLevel, shouldRetire, shouldShelter, sings, speciesOfKind,
  wantedCount, wetness,
} from './insect-rules.js';
import { createInsectModels, MODEL_SCALE, MODEL_VARIANTS } from './insect-models.js';
import { installBehaviors } from './insect-behaviors.js';
import { installCrawlers } from './insect-crawlers.js';

export { NEW_FIND_COUNT } from './insect-rules.js';

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const rnd = (a, b) => a + Math.random() * (b - a);
const angDiff = (a, b) => {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
};

/* A uniform grid over static world points (flowers, trees) with
 * allocation-free "nearest" and "random one within r" queries. */
class Grid {
  constructor(cell) {
    this.cell = cell;
    this.map = new Map();
    this.size = 0;
  }
  key(cx, cz) {
    return (cx + 2048) * 4096 + (cz + 2048);
  }
  add(it) {
    const k = this.key(Math.floor(it.x / this.cell), Math.floor(it.z / this.cell));
    let a = this.map.get(k);
    if (!a) {
      a = [];
      this.map.set(k, a);
    }
    a.push(it);
    this.size++;
  }
  nearest(x, z, r, skip) {
    const c = this.cell, x0 = Math.floor((x - r) / c), x1 = Math.floor((x + r) / c), z0 = Math.floor((z - r) / c), z1 = Math.floor((z + r) / c);
    let best = null, bd = r * r;
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
      const a = this.map.get(this.key(cx, cz));
      if (!a) continue;
      for (let i = 0; i < a.length; i++) {
        const it = a[i];
        if (it === skip) continue;
        const dx = it.x - x, dz = it.z - z, d = dx * dx + dz * dz;
        if (d < bd) { bd = d; best = it; }
      }
    }
    return best;
  }
  /* reservoir sampling: every item inside the circle is equally likely */
  pick(x, z, r, skip) {
    const c = this.cell, x0 = Math.floor((x - r) / c), x1 = Math.floor((x + r) / c), z0 = Math.floor((z - r) / c), z1 = Math.floor((z + r) / c);
    const r2 = r * r;
    let best = null, n = 0;
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
      const a = this.map.get(this.key(cx, cz));
      if (!a) continue;
      for (let i = 0; i < a.length; i++) {
        const it = a[i];
        if (it === skip) continue;
        const dx = it.x - x, dz = it.z - z;
        if (dx * dx + dz * dz > r2) continue;
        n++;
        if (Math.random() * n < 1) best = it;
      }
    }
    return best;
  }
}

export function createInsects(ctx) {
  const THREE = ctx.THREE, scene = ctx.scene, P = ctx.P, sfx = ctx.sfx || null;
  const models = createInsectModels(THREE);
  const bugs = [];
  const legacy = { bee: ctx.bees || [], butterfly: ctx.butterflies || [], ant: ctx.ants || [] };
  const STREAM_KINDS = INSECT_KINDS.filter((k) => k !== 'ant');
  let live = false;

  /* ---- shared simulation state, read by the behaviours ---- */
  const S = {
    ctx, THREE, scene, P, models, bugs, legacy, sc: MODEL_SCALE,
    rnd, clamp, angDiff, TAU,
    /* refreshed every frame */
    t: 0, dt: 0, px: 0, pz: 0, py: 1.7, pspd: 0, play: false,
    /* refreshed twice a second */
    act: {}, shelter: {}, want: {}, storm: 0, light: 1, dark: 0, heat: 0, warm: 0.5, biome: 'home', wet: 0,
    singCicada: false, singCricket: false, chirpGap: 0.7,
    flowers: new Grid(10), trees: new Grid(20), bushes: [], plants: [], lights: [], hives: [],
    /* the one mosquito that is currently pestering the player */
    pest: null, pestCd: 6,
    /* nearest sources of the continuous sounds, found during the update pass */
    buzzD: 1e9, buzzX: 0, buzzZ: 0, buzzK: 0, whineD: 1e9, whineX: 0, whineZ: 0, whineP: 650,
    water: { ok: false, x: 0, z: 0, cx: 0, cz: 0, r: 0, river: false, tx: 0, tz: 0, y: 0, d: 0 },
    ox: 0, oz: 0,
  };
  for (let i = 0; i < INSECT_KINDS.length; i++) {
    S.act[INSECT_KINDS[i]] = 1;
    S.shelter[INSECT_KINDS[i]] = false;
    S.want[INSECT_KINDS[i]] = 0;
  }
  const env = { dayT: 0.3, storm: 0, biome: null, wet: 0 };
  const phase = {};

  /* ctx.groundAt: the mountains' surface, 0 elsewhere. Insects live below them. */
  S.groundY = (x, z) => (ctx.biomeAt(x, z) ? 0.075 : ctx.groundAt ? ctx.groundAt(x, z) : 0);
  S.landOk = (x, z) => ctx.onIslandLand(x, z) && !(ctx.groundAt && ctx.groundAt(x, z) > 0.2) && !ctx.lakeAt(x, z) && !ctx.riverAt(x, z);
  /* a dry spot between rMin and rMax from (cx, cz); result in S.ox / S.oz */
  S.pickLand = (cx, cz, rMin, rMax) => {
    for (let i = 0; i < 6; i++) {
      const a = rnd(0, TAU), d = rnd(rMin, rMax), x = cx + Math.cos(a) * d, z = cz + Math.sin(a) * d;
      if (S.landOk(x, z)) { S.ox = x; S.oz = z; return true; }
    }
    return false;
  };
  /* Accelerate towards a point and move; returns the distance left. `slow`
     is the radius inside which the approach eases off. */
  S.steer = (e, tx, ty, tz, speed, accel, dt, slow) => {
    const p = e.g.position, dx = tx - p.x, dy = ty - p.y, dz = tz - p.z, d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-4;
    let sp = speed;
    if (slow && d < slow) sp *= Math.max(0.2, d / slow);
    if (d < sp * dt) { p.set(tx, ty, tz); e.vx = e.vy = e.vz = 0; return 0; }
    const k = Math.min(1, accel * dt), s = sp / d;
    e.vx += (dx * s - e.vx) * k; e.vy += (dy * s - e.vy) * k; e.vz += (dz * s - e.vz) * k;
    p.x += e.vx * dt; p.y += e.vy * dt; p.z += e.vz * dt;
    return d;
  };
  S.faceVel = (e, dt, rate) => {
    if (e.vx * e.vx + e.vz * e.vz > 0.01) e.g.rotation.y += angDiff(e.g.rotation.y, Math.atan2(e.vx, e.vz)) * Math.min(1, dt * rate);
  };
  S.faceTo = (e, ang, dt, rate) => {
    e.g.rotation.y += angDiff(e.g.rotation.y, ang) * Math.min(1, dt * rate);
  };
  /* one wing-pair mesh: flipping its y scale is the beat */
  S.flap = (mesh, t, rate, ph) => {
    const s = Math.sin(t * rate + ph);
    mesh.scale.y = s > -0.06 && s < 0.06 ? 0.06 : s;
  };
  /* squared distance for level of detail. Unlike playerD2 it stays true behind
     the admin panel and the death screen, where the world is still drawn */
  S.lodD2 = (p) => { const dx = p.x - S.px, dz = p.z - S.pz; return dx * dx + dz * dz; };
  /* legs are sub-pixel beyond a dozen metres: drop their two draw calls there */
  S.legLod = (u, p) => { const near = S.lodD2(p) < 170; u.legs[0].visible = near; u.legs[1].visible = near; };
  /* two leg meshes stepping as alternating tripods */
  S.gait = (legs, w, amp, lift) => {
    const s = Math.sin(w), c = Math.cos(w), a = legs[0], b = legs[1];
    a.position.z = s * amp; a.position.y = c > 0 ? c * lift : 0; a.rotation.x = 0;
    b.position.z = -s * amp; b.position.y = c < 0 ? -c * lift : 0; b.rotation.x = 0;
  };

  /* ---- water ---- */
  /* Nearest lake shore or river channel within maxR; result in S.water. */
  S.nearestWater = (x, z, maxR) => {
    const W = S.water, LAKES = ctx.LAKES || [], RIVERS = ctx.RIVERS || [];
    let bd = maxR;
    W.ok = false;
    for (let i = 0; i < LAKES.length; i++) {
      const L = LAKES[i], dx = x - L.x, dz = z - L.z, dc = Math.sqrt(dx * dx + dz * dz), d = Math.max(0, dc - L.r);
      if (d >= bd) continue;
      bd = d; W.ok = true; W.river = false; W.cx = L.x; W.cz = L.z; W.r = L.r; W.tx = 0; W.tz = 0;
      const k = dc > 1e-3 ? Math.min(1, L.r / dc) : 0;
      W.x = L.x + dx * k; W.z = L.z + dz * k;
      W.y = L.waterY == null ? (L.biome ? 0.06 : 0) + 0.035 : L.waterY;
    }
    for (let i = 0; i < RIVERS.length; i++) {
      const R = RIVERS[i], pts = R.pts;
      for (let k = 0; k < pts.length - 1; k++) {
        const ax = pts[k][0], az = pts[k][1], ex = pts[k + 1][0] - ax, ez = pts[k + 1][1] - az, L2 = ex * ex + ez * ez || 1;
        const u = clamp(((x - ax) * ex + (z - az) * ez) / L2, 0, 1), qx = ax + ex * u, qz = az + ez * u;
        const d = Math.max(0, Math.hypot(x - qx, z - qz) - R.w / 2);
        if (d >= bd) continue;
        const len = Math.sqrt(L2);
        bd = d; W.ok = true; W.river = true; W.cx = qx; W.cz = qz; W.x = qx; W.z = qz; W.r = R.w / 2; W.tx = ex / len; W.tz = ez / len;
        W.y = R.waterY == null ? 0.05 : R.waterY;
      }
    }
    W.d = bd;
    return W.ok;
  };

  /* ---- sound: every voice goes through the shared toolkit ---- */
  const TONE = { freq: 440, to: 0, type: 'sine', dur: 0.1, vol: 0.1, pan: 0, attack: 0.01, release: 0.05, delay: 0, vibrato: null, filter: null, cutoff: 1200, q: 1 };
  const VIB = { rate: 6, depth: 8 };
  const NOISE = { dur: 0.1, vol: 0.1, pan: 0, attack: 0.005, release: 0.05, delay: 0, filter: 'bandpass', freq: 1800, to: 0, q: 2, rate: 1 };
  S.tone = (x, z, maxD, vol, freq, to, type, dur, attack, release, delay, vibRate, vibDepth, filter, cutoff, q) => {
    if (!sfx || !S.play) return false;
    const s = sfx.at(x, z, maxD, vol);
    if (!s) return false;
    TONE.freq = freq; TONE.to = to || 0; TONE.type = type || 'sine'; TONE.dur = dur; TONE.vol = s.vol; TONE.pan = s.pan;
    TONE.attack = attack == null ? 0.01 : attack; TONE.release = release == null ? dur * 0.5 : release; TONE.delay = delay || 0;
    if (vibRate) { VIB.rate = vibRate; VIB.depth = vibDepth || 8; TONE.vibrato = VIB; } else TONE.vibrato = null;
    TONE.filter = filter || null; TONE.cutoff = cutoff || 1200; TONE.q = q || 1;
    return sfx.tone(TONE);
  };
  S.noise = (x, z, maxD, vol, freq, to, dur, filter, q, attack, release, delay) => {
    if (!sfx || !S.play) return false;
    const s = sfx.at(x, z, maxD, vol);
    if (!s) return false;
    NOISE.freq = freq; NOISE.to = to || 0; NOISE.dur = dur; NOISE.vol = s.vol; NOISE.pan = s.pan; NOISE.filter = filter || 'bandpass'; NOISE.q = q || 2;
    NOISE.attack = attack == null ? 0.005 : attack; NOISE.release = release == null ? dur * 0.6 : release; NOISE.delay = delay || 0;
    return sfx.noise(NOISE);
  };
  /* per-voice rate limits: a chorus must never start twenty sounds in a frame */
  const lastAt = {};
  S.limit = (name, gap) => {
    const was = lastAt[name];
    if (was != null && S.t - was < gap) return false;
    lastAt[name] = S.t;
    return true;
  };

  /* ---- firefly lanterns are pooled: they come and go every dusk ---- */
  const glowPool = [];
  S.takeGlow = () => glowPool.pop() || models.buildGlow();
  S.freeGlow = (s) => {
    if (!s) return;
    if (s.parent) s.parent.remove(s);
    s.visible = false;
    if (glowPool.length < 24) glowPool.push(s);
    else s.material.dispose();
  };

  /* ---- world knowledge handed over by world generation ---- */
  function addTree(x, z, r0, r1, ht, clear) {
    S.trees.add({ x, z, r0, r1, ht, h: clear, gy: S.groundY(x, z) });
  }
  /* trunk radius at a height above the ground (trunks taper) */
  S.trunkR = (tr, y) => (tr.r0 + (tr.r1 - tr.r0) * clamp((y - tr.gy) / tr.ht, 0, 1)) * 0.93;
  function note(what, data) {
    if (!data) return;
    if (what === 'flowers') {
      /* buildFlowers' colour groups: { yellow: { items: [{x,y,z,s}] }, ... } */
      const keys = Object.keys(data);
      for (let i = 0; i < keys.length; i++) {
        const items = data[keys[i]] && data[keys[i]].items;
        if (!items) continue;
        for (let k = 0; k < items.length; k++) S.flowers.add(items[k]);
      }
    } else if (what === 'trees') {
      /* home conifers: { x, z, s } */
      for (let i = 0; i < data.length; i++) { const t = data[i], s = t.s || 1; addTree(t.x, t.z, 0.5 * s, 0.35 * s, 3.15 * s, 1.95 * s); }
    } else if (what === 'acacias') {
      for (let i = 0; i < data.length; i++) { const t = data[i], s = t.s || 1; addTree(t.x, t.z, 0.34 * s, 0.16 * s, 4.2 * s, 3.4 * s); }
    }
  }
  /* A lit place moths gather at. The towns register themselves in begin();
     anything else that glows at night (a lamp, a campfire) can be added. */
  function addLight(x, y, z, r) {
    S.lights.push({ x, y: y == null ? 3 : y, z, r: r || 3 });
  }
  /* top of a flower's bloom */
  S.bloomY = (f) => f.y + 0.385 * f.s;

  /* ---- individuals ---- */
  S.lives = (kind, x, z) => biomeWeight(kind, ctx.biomeAt(x, z)) > 0;
  const B = installBehaviors(S);
  installCrawlers(S, B);
  const OPT = {};
  const NO_OPT = Object.freeze({});
  function listOf(kind) {
    return legacy[kind] || bugs;
  }
  function pickVariant(kind, x, z) {
    const n = MODEL_VARIANTS[kind] || 1, b = biomeKey(ctx.biomeAt(x, z));
    if (kind === 'beetle') return b === 'home' ? 0 : 1;            /* stag beetle at home, rhinoceros beetle in the savanna */
    if (kind === 'cicada') return b === 'home' ? 0 : 1;
    if (kind === 'mantis') return b === 'home' ? (Math.random() < 0.85 ? 0 : 1) : (Math.random() < 0.75 ? 1 : 0);
    return Math.floor(Math.random() * n);
  }
  /* Create one insect at (x, z). o: { y, variant, admin, ...species hints }. */
  function spawn(kind, x, z, o) {
    const beh = B[kind];
    if (!beh) return null;
    const opt = o || NO_OPT;
    const variant = opt.variant == null ? pickVariant(kind, x, z) : opt.variant;
    const g = models.build(kind, variant);
    if (!g) return null;
    const gy = S.groundY(x, z);
    g.position.set(x, opt.y == null ? gy : opt.y, z);
    g.rotation.y = rnd(0, TAU);
    scene.add(g);
    const e = {
      g, insect: true, kind, variant, held: false, ambient: true, dead: false, hid: false,
      st: '', t: 0, ph: rnd(0, TAU), gy, vx: 0, vy: 0, vz: 0, tx: x, ty: g.position.y, tz: z, hx: x, hz: z, cd: 0, sp: 1, bt: 0,
      up: beh.update,
    };
    if (kind === 'bee') e.bee = true;
    else if (kind === 'butterfly') e.butterfly = true;
    else if (kind === 'ant') e.ant = true;
    beh.init(e, opt);
    listOf(kind).push(e);
    return e;
  }
  function discard(e) {
    if (e.g.parent) e.g.parent.remove(e.g);
    const u = e.g.userData;
    if (u.glow) { S.freeGlow(u.glow); u.glow = null; }
    if (S.pest === e) { S.pest = null; S.pestCd = rnd(6, 12); }
    if (e.web) { scene.remove(e.web.g); e.web.g.geometry.dispose(); e.web = null; }
    e.snare = null;
    e.dead = true;
  }
  /* remove without a trace (streaming, metamorphosis) */
  S.remove = (e) => {
    if (!e || e.dead) return false;
    discard(e);
    const list = listOf(e.kind), i = list.indexOf(e);
    if (i >= 0) list.splice(i, 1);
    return true;
  };
  const BURST = {
    bee: 0xf2c230, butterfly: 0xffb050, ant: 0x8a2a1a, dragonfly: 0x3f9fe0, firefly: 0xdcff6a, ladybug: 0xd9261c, beetle: 0x4a2a16,
    dungbeetle: 0x2a2018, moth: 0xb8a888, mantis: 0x6fb23a, cicada: 0x5a7a3a, cricket: 0x4a3220, mosquito: 0x8a8a84, wasp: 0xf2c81e, caterpillar: 0x7cc63c,
    orbweaver: 0xd8b21c, jumpspider: 0x3a3632, tarantula: 0x2a2019, scorpion: 0xa8813c, snail: 0x8a5a32, earthworm: 0xb86a5e, pillbug: 0x5c6068, housefly: 0x5a5c5e,
  };
  /* eaten, swatted or squashed. Safe to call from inside the update pass:
     the body leaves the scene now and its list slot is swept on the next
     visit. `tiny` shrinks the puff for the smallest prey. */
  function kill(e, tiny) {
    if (!e || e.dead) return false;
    const p = e.g.position, held = e.held;
    if (!held && ctx.burst) ctx.burst(p.x, Math.max(0.15, p.y), p.z, BURST[e.kind] || 0x8a8a84, tiny ? 2 : 5);
    discard(e);
    return true;
  }
  S.kill = kill;
  /* killed by the player: for a while no other of its kind wanders in, or the
     dead one seems to be back before you have looked away */
  const SLAIN_FOR = 45, slain = {};
  function slay(e) {
    if (!kill(e)) return false;
    slain[e.kind] = SLAIN_FOR;
    return true;
  }
  S.spawn = spawn;
  /* let prey out of a web alive, the right way up again */
  S.unsnare = (q) => { q.snare = null; q.g.rotation.x = q.g.rotation.z = 0; };

  function countKinds(out) {
    for (let i = 0; i < INSECT_KINDS.length; i++) out[INSECT_KINDS[i]] = 0;
    out.bee = legacy.bee.length; out.butterfly = legacy.butterfly.length; out.ant = legacy.ant.length;
    for (let i = 0; i < bugs.length; i++) if (!bugs[i].dead) out[bugs[i].kind]++;
    return out;
  }

  /* ---- environment ---- */
  let envT = 0, wetAt = 0;
  function refreshEnv() {
    env.dayT = ctx.dayT(); env.storm = ctx.storm(); env.biome = ctx.biomeAt(S.px, S.pz);
    /* rain soaks the ground in seconds; it takes minutes of fair weather to dry */
    const now = S.t;
    S.wet = env.wet = wetness(S.wet, env.storm, clamp(now - wetAt, 0, 2));
    wetAt = now;
    dayPhase(env.dayT, phase);
    S.storm = env.storm; S.light = phase.light; S.heat = phase.heat; S.biome = biomeKey(env.biome);
    /* how dark it is for a lantern: black at night, dim under storm clouds */
    S.dark = clamp(1.15 - phase.light * 1.6 + env.storm * 0.25, 0, 1);
    S.warm = nightWarmth(env.dayT, env.biome);
    S.chirpGap = cricketChirpGap(S.warm);
    S.singCicada = sings('cicada', env);
    S.singCricket = sings('cricket', env);
    /* silk is an unlit line, so it has to be dimmed with the daylight by hand;
       dew: the webs shine when the sun is low */
    const wm = models.webMaterial();
    if (wm) wm.opacity = 0.42 * (0.25 + 0.75 * phase.light) + 0.5 * clamp(1 - Math.abs(phase.sun - 0.14) / 0.2, 0, 1) * (1 - env.storm);
    for (let i = 0; i < INSECT_KINDS.length; i++) {
      const k = INSECT_KINDS[i];
      S.act[k] = outLevel(k, env);
      S.shelter[k] = shouldShelter(k, env);
      S.want[k] = wantedCount(k, env);
    }
  }

  /* ---- streaming: a few near the player, the right ones for the place ---- */
  const have = {}, skip = {};
  const SPOT = { x: 0, z: 0 };
  function ringPoint(def, far) {
    const a = rnd(0, TAU), lo = Math.max(def.spawn[0], far ? 6 : 0), d = rnd(lo, Math.max(lo + 1, def.spawn[1]));
    SPOT.x = S.px + Math.cos(a) * d; SPOT.z = S.pz + Math.sin(a) * d;
  }
  const lives = S.lives;
  function nearestBush(x, z, r, free) {
    let best = null, bd = r * r;
    for (let i = 0; i < S.bushes.length; i++) {
      const b = S.bushes[i], dx = b.x - x, dz = b.z - z, d = dx * dx + dz * dz;
      if (d >= bd || (free && b.guest && !b.guest.dead)) continue;
      bd = d; best = b;
    }
    return best;
  }
  function randomPlant(list, x, z, r, free) {
    let best = null, n = 0;
    const r2 = r * r;
    for (let i = 0; i < list.length; i++) {
      const b = list[i], dx = b.x - x, dz = b.z - z;
      if (dx * dx + dz * dz > r2 || (free && b.guest && !b.guest.dead)) continue;
      n++;
      if (Math.random() * n < 1) best = b;
    }
    return best;
  }
  function nearestLight(x, z, r) {
    let best = null, bd = r * r;
    for (let i = 0; i < S.lights.length; i++) {
      const L = S.lights[i], dx = L.x - x, dz = L.z - z, d = dx * dx + dz * dz;
      if (d < bd) { bd = d; best = L; }
    }
    return best;
  }
  S.nearestLight = nearestLight;
  S.nearestBush = nearestBush;

  /* What flies gather on: dropped meat, cattle and other big grazers, and a
     dung beetle's ball. A random one within r of (x, z), or null. */
  S.pickHost = (x, z, r) => {
    let best = null, n = 0;
    const r2 = r * r;
    for (let pass = 0; pass < 5; pass++) {
      const list = pass === 0 ? ctx.meats : pass === 1 ? (ctx.cows ? ctx.cows() : null) : pass === 2 ? (ctx.bulls ? ctx.bulls() : null) : pass === 3 ? ctx.pets : bugs;
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const q = list[i];
        if (!q || q.held || q.dead || !q.g || !q.g.parent) continue;
        if (pass === 3 && !(q.rad >= 0.9)) continue;
        if (pass === 4 && q.kind !== 'dungbeetle') continue;
        const dx = q.g.position.x - x, dz = q.g.position.z - z;
        if (dx * dx + dz * dz > r2) continue;
        n++;
        if (Math.random() * n < 1) best = q;
      }
    }
    return best;
  };

  /* Find a believable place for one more of `kind`. Fills SPOT and the spawn
     hints in OPT; false means this species has no habitat in reach. */
  function place(kind, far) {
    const def = INSECTS[kind];
    for (const k in OPT) delete OPT[k];
    const hab = def.habitat;
    if (hab === 'water') {
      if (!S.nearestWater(S.px, S.pz, def.range || 80)) return false;
      const W = S.water;
      if (!lives(kind, W.cx, W.cz)) return false;
      if (W.river) {
        const s = rnd(-12, 12), l = rnd(-1, 1) * W.r;
        SPOT.x = W.cx + W.tx * s - W.tz * l; SPOT.z = W.cz + W.tz * s + W.tx * l;
      } else {
        const a = Math.atan2(S.pz - W.cz, S.px - W.cx) + rnd(-1.3, 1.3), r = W.r * rnd(0.55, 1.0);
        SPOT.x = W.cx + Math.cos(a) * r; SPOT.z = W.cz + Math.sin(a) * r;
      }
      OPT.hx = W.river ? SPOT.x : W.cx; OPT.hz = W.river ? SPOT.z : W.cz; OPT.hr = W.r; OPT.river = W.river; OPT.rtx = W.tx; OPT.rtz = W.tz; OPT.wy = W.y;
      return true;
    }
    if (hab === 'fruit') {
      const f = randomPlant(S.plants, S.px, S.pz, def.range || 70, false);
      if (!f || !lives(kind, f.x, f.z)) return false;
      SPOT.x = f.x + rnd(-1, 1); SPOT.z = f.z + rnd(-1, 1); OPT.plant = f;
      return true;
    }
    if (hab === 'bushes') {
      const b = randomPlant(S.bushes, S.px, S.pz, def.range || 60, true);
      if (!b || !lives(kind, b.x, b.z)) return false;
      SPOT.x = b.x; SPOT.z = b.z; OPT.bush = b;
      return true;
    }
    if (hab === 'carrion') {
      /* flies gather on cattle, dropped meat and dung balls */
      const host = S.pickHost(S.px, S.pz, def.range || 55);
      if (!host || !lives(kind, host.g.position.x, host.g.position.z)) return false;
      SPOT.x = host.g.position.x + rnd(-1, 1); SPOT.z = host.g.position.z + rnd(-1, 1); OPT.host = host;
      return true;
    }
    if (hab === 'damp' && S.wet < 0.35) {
      /* dry weather: snails keep to the margins of the water */
      if (!S.nearestWater(S.px, S.pz, def.range || 45)) return false;
      const W = S.water;
      for (let i = 0; i < 6; i++) {
        let x, z;
        if (W.river) { const s = rnd(-10, 10), l = (Math.random() < 0.5 ? -1 : 1) * (W.r + rnd(0.8, 4)); x = W.cx + W.tx * s - W.tz * l; z = W.cz + W.tz * s + W.tx * l; }
        else { const a = Math.atan2(S.pz - W.cz, S.px - W.cx) + rnd(-1.2, 1.2), r = W.r + rnd(2.6, 6); x = W.cx + Math.cos(a) * r; z = W.cz + Math.sin(a) * r; }
        if (S.landOk(x, z) && lives(kind, x, z)) { SPOT.x = x; SPOT.z = z; return true; }
      }
      return false;
    }
    if (hab === 'lights') {
      const L = nearestLight(S.px, S.pz, 70);
      if (L) { SPOT.x = L.x + rnd(-L.r, L.r); SPOT.z = L.z + rnd(-L.r, L.r); OPT.y = L.y + rnd(-0.6, 0.6); return true; }
    }
    for (let i = 0; i < 7; i++) {
      ringPoint(def, far);
      let x = SPOT.x, z = SPOT.z;
      if (hab === 'flowers') {
        const f = S.flowers.pick(x, z, 11);
        if (f) { x = f.x; z = f.z; OPT.flower = f; }
        else if (kind !== 'ladybug') continue;
        else delete OPT.flower;
      } else if (hab === 'web') {
        /* a web hangs off a trunk: to a second one if it is close, else to the grass */
        const tr = S.trees.pick(x, z, 18);
        if (!tr) continue;
        OPT.tree = tr; x = tr.x; z = tr.z;
      } else if (hab === 'rocks') {
        /* jumping spiders like a sun-warmed stone, a bale or a barrel */
        const props = ctx.props;
        if (props && props.length && Math.random() < 0.7) {
          const q = props[Math.floor(Math.random() * props.length)];
          if (q && q.g && !q.held && Math.hypot(q.g.position.x - S.px, q.g.position.z - S.pz) < 45) { const a = rnd(0, TAU); x = q.g.position.x + Math.cos(a) * 1.3; z = q.g.position.z + Math.sin(a) * 1.3; }
        }
      } else if (hab === 'trees' || hab === 'trunks') {
        const tr = S.trees.pick(x, z, 16);
        if (!tr) continue;
        OPT.tree = tr;
        if (hab === 'trunks') { x = tr.x; z = tr.z; }
        else { const a = rnd(0, TAU), d = tr.r0 + rnd(0.6, 2.6); x = tr.x + Math.cos(a) * d; z = tr.z + Math.sin(a) * d; }
      } else if (hab === 'cover') {
        const sheltered = S.trees.nearest(x, z, 12) || (S.nearestWater(x, z, 16) && S.water.d < 16);
        if (!sheltered && Math.random() > 0.3) continue;
      } else if (hab === 'grass' && kind === 'mantis' && Math.random() < 0.6) {
        const b = nearestBush(x, z, 24, false);
        if (b) { const a = rnd(0, TAU); x = b.x + Math.cos(a) * (b.r + 0.25); z = b.z + Math.sin(a) * (b.r + 0.25); }
      }
      if (hab !== 'trunks' && hab !== 'web' && !S.landOk(x, z)) continue;
      if (!lives(kind, x, z)) continue;
      SPOT.x = x; SPOT.z = z;
      return true;
    }
    return false;
  }
  const allow = (k) => !skip[k];
  /* ants are tied to their hills: a file of them on every hill near the player */
  function topUpAnts() {
    const want = S.want.ant;
    for (let pass = 0; pass < 2; pass++) {
      const hills = pass ? ctx.SAV_HILLS : ctx.HILLS;
      if (!hills) continue;
      for (let i = 0; i < hills.length; i++) {
        const h = hills[i];
        if (Math.hypot(h.x - S.px, h.z - S.pz) > 110) continue;
        let n = 0;
        for (let k = 0; k < legacy.ant.length; k++) if (legacy.ant[k].hill === h) n++;
        for (; n < want; n++) { for (const k in OPT) delete OPT[k]; OPT.hill = h; spawn('ant', h.x, h.z, OPT); }
      }
    }
  }
  function topUp(max, far) {
    if (!live) return 0;
    S.px = P.x; S.pz = P.z;
    refreshEnv();
    countKinds(have);
    for (const k in skip) skip[k] = false;
    for (const k in slain) if (slain[k] > 0) skip[k] = true;
    let made = 0;
    const n = max || 4;
    for (let i = 0; i < n + 8 && made < n; i++) {
      const kind = nextSpawnKind(STREAM_KINDS, have, env, Math.random(), allow);
      if (!kind) break;
      if (!place(kind, far !== false)) { skip[kind] = true; continue; }
      if (spawn(kind, SPOT.x, SPOT.z, OPT)) { have[kind]++; made++; }
      else skip[kind] = true;
    }
    if (!(slain.ant > 0)) topUpAnts();
    return made;
  }
  function cullList(list, pass) {
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i];
      if (e.held || e.adminSpawned || P.holding === e) continue;
      const def = INSECTS[e.kind], q = e.g.position;
      let d = Math.hypot(q.x - S.px, q.z - S.pz);
      /* an ant belongs to its hill, but one carried off stays where it is put down */
      if (e.ant && e.hill) d = Math.min(d, Math.hypot(e.hill.x - S.px, e.hill.z - S.pz));
      /* left far behind, or surplus and sheltering somewhere out of sight */
      if (d > def.despawn || (pass && shouldRetire(e.kind, env, have[e.kind], d))) {
        have[e.kind]--;
        discard(e);
        list.splice(i, 1);
      }
    }
  }
  function cull() {
    if (!live) return;
    S.px = P.x; S.pz = P.z;
    countKinds(have);
    cullList(bugs, true); cullList(legacy.bee, true); cullList(legacy.butterfly, true); cullList(legacy.ant, false);
    for (let i = S.hives.length - 1; i >= 0; i--) {
      const h = S.hives[i];
      if (Math.hypot(h.x - S.px, h.z - S.pz) < 170) continue;
      scene.remove(h.g); h.dead = true; S.hives.splice(i, 1);
    }
  }

  /* ---- lifecycle ---- */
  function begin() {
    S.bushes.length = 0; S.plants.length = 0;
    const fruits = ctx.fruits || [];
    for (let i = 0; i < fruits.length; i++) {
      const f = fruits[i], q = f.g.position, tree = !!f.tree;
      const rec = { x: q.x, z: q.z, tree, r: tree ? (f.kind === 'oak' ? 0.64 : 0.4) : 0.68, h: tree ? 3 : 0.83, gy: S.groundY(q.x, q.z), guest: null };
      S.plants.push(rec);
      if (tree) addTree(q.x, q.z, f.kind === 'oak' ? 0.8 : 0.5, f.kind === 'oak' ? 0.48 : 0.3, f.kind === 'oak' ? 4.3 : 3.6, f.kind === 'oak' ? 3.6 : 3.0);
      else S.bushes.push(rec);
    }
    /* towns are the lit places: moths gather over the plaza at window height */
    const cities = ctx.CITY_SPOTS || [];
    for (let i = 0; i < cities.length; i++) addLight(cities[i].x, (cities[i].gy || 0) + 3.2, cities[i].z, Math.min(14, (cities[i].radius || 30) * 0.3));
    live = true;
    S.px = P.x; S.pz = P.z;
    topUp(48, false);
  }
  function clear() {
    for (let i = bugs.length - 1; i >= 0; i--) discard(bugs[i]);
    bugs.length = 0;
    for (const k of LEGACY_KINDS) { const l = legacy[k]; for (let i = l.length - 1; i >= 0; i--) discard(l[i]); l.length = 0; }
    for (let i = 0; i < S.hives.length; i++) scene.remove(S.hives[i].g);
    S.hives.length = 0;
    S.pest = null;
  }

  /* ---- per-frame update ---- */
  let lastPx = 0, lastPz = 0, clientT = 3, buzzT = 0, whineT = 0;
  function runList(list, dt, t) {
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i];
      /* swept here: killed this frame, or taken out of the world by the game
         (fed to a pet, wiped by the admin panel) */
      if (e.dead || (!e.held && !e.g.parent)) {
        if (!e.dead) discard(e);
        list.splice(i, 1);
        continue;
      }
      if (!e.held) {
        const p = e.g.position, dx = p.x - S.px, dz = p.z - S.pz;
        if (dx * dx + dz * dz > 32400) continue; /* asleep beyond 180 m */
        if (e.snare) {
          /* stuck in an orb web: it can only struggle until the spider comes */
          if (e.snare.dead || !e.snare.web) S.unsnare(e);
          else { p.x = e.snx + Math.sin(t * 41 + e.ph) * 0.012; p.y = e.sny + Math.sin(t * 33 + e.ph) * 0.012; p.z = e.snz; e.g.rotation.z = Math.sin(t * 50) * 0.35; continue; }
        }
      } else if (e.snare) e.snare = null;
      e.up(e, dt, t);
    }
  }
  function update(dt, t) {
    if (!live || dt <= 0) return;
    S.t = t; S.dt = dt;
    S.px = P.x; S.pz = P.z; S.py = 1.7 + (P.gy || 0) + (P.baseY || 0) + (P.jy || 0);
    S.play = ctx.state() === 'play';
    const moved = Math.hypot(S.px - lastPx, S.pz - lastPz);
    S.pspd += ((moved < 3 ? moved / dt : 0) - S.pspd) * Math.min(1, dt * 6);
    lastPx = S.px; lastPz = S.pz;
    envT -= dt;
    if (envT <= 0) { envT = 0.5; refreshEnv(); }
    if (S.pestCd > 0) S.pestCd -= dt;
    for (const k in slain) if (slain[k] > 0) slain[k] -= dt;
    S.buzzD = 1e9; S.whineD = 1e9;

    runList(legacy.bee, dt, t);
    runList(legacy.butterfly, dt, t);
    runList(legacy.ant, dt, t);
    runList(bugs, dt, t);

    /* continuous voices: only the nearest bee/wasp and the nearest mosquito sing */
    buzzT -= dt; whineT -= dt;
    if (S.buzzD < 3.6 && buzzT <= 0) {
      buzzT = 0.22;
      const wasp = S.buzzK === 1, angry = S.buzzK === 2, fly = S.buzzK === 3, f = (wasp || angry ? 158 : fly ? 245 : 205) + Math.sin(t * 7) * 9 + (angry ? 40 : 0);
      S.tone(S.buzzX, S.buzzZ, 4, angry ? 0.17 : wasp ? 0.11 : fly ? 0.05 : 0.085, f, f * 1.05, 'sawtooth', 0.3, 0.07, 0.13, 0, wasp ? 33 : 26, 13, wasp ? 'bandpass' : 'lowpass', wasp ? 760 : 1100, 0.8);
    }
    if (S.whineD < 1.9 && whineT <= 0) {
      whineT = 0.27;
      const f = S.whineP * (1 + Math.sin(t * 5.3) * 0.03);
      S.tone(S.whineX, S.whineZ, 2.6, 0.13, f, f * 1.04, 'sawtooth', 0.36, 0.06, 0.14, 0, 9, 14, 'bandpass', f * 2.6, 1.3);
    }

    /* guests never run the host's streaming timers, so they keep their own */
    if (ctx.netRole() === 'client' && S.play) {
      clientT -= dt;
      if (clientT <= 0) { clientT = rnd(5, 8); cull(); topUp(); }
    }
  }

  /* ---- hooks for the game ---- */
  const PREY = {};
  function preyTable(pred) {
    let tab = PREY[pred];
    if (!tab) {
      tab = PREY[pred] = {};
      for (let i = 0; i < INSECT_KINDS.length; i++) tab[INSECT_KINDS[i]] = isPrey(pred, INSECT_KINDS[i]);
    }
    return tab;
  }
  /* Nearest insect in `insects.bugs` that `pred` ('bird', 'frog', 'lizard' or
     'human') would eat, within r of (x, z), leaving out `skip` (one it already
     gave up on). Bees, butterflies and ants are in the game's own lists and are
     not returned here. People and lizards cannot follow anything over water. */
  function preyNear(pred, x, z, r, skip) {
    const wades = pred !== 'human' && pred !== 'lizard';
    const tab = preyTable(pred);
    let best = null, bd = r * r;
    for (let i = 0; i < bugs.length; i++) {
      const e = bugs[i];
      if (!tab[e.kind] || e === skip || e.held || e.dead || e.hid || !e.g.parent) continue;
      const q = e.g.position, dx = q.x - x, dz = q.z - z, d = dx * dx + dz * dz;
      if (d < bd && (wades || (!ctx.lakeAt(q.x, q.z) && !ctx.riverAt(q.x, q.z)))) { bd = d; best = e; }
    }
    return best;
  }
  const article = (n) => (/^[aeiou]/.test(n) ? 'an ' : 'a ') + n;
  function release(e) {
    const g = e.g, yaw = ctx.yaw(), fx = -Math.sin(yaw), fz = -Math.cos(yaw), beh = B[e.kind];
    g.scale.setScalar(MODEL_SCALE[e.kind] || 1);
    g.rotation.set(0, Math.atan2(fx, fz), 0);
    const x = P.x + fx, z = P.z + fz;
    e.gy = S.groundY(x, z);
    g.position.set(x, e.gy, z);
    scene.add(g);
    e.held = false; e.vx = e.vy = e.vz = 0; e.hid = false; g.visible = true;
    const said = beh.release ? beh.release(e) : null;
    if (!e.mute && ctx.toast) ctx.toast(said || 'Let go');
    e.mute = false;
  }
  function onLift(e) {
    const beh = B[e.kind];
    if (beh && beh.lift) beh.lift(e);
  }
  /* a bare model worn as an admin morph: mv is 0..1 of walking pace */
  function poseMorph(g, walkT, mv, t) {
    const u = g.userData;
    if (u.kind === 'butterfly') { const a = 0.4 + Math.sin(t * 9) * 0.8; u.wings[0].rotation.z = -a; u.wings[1].rotation.z = a; }
    else if (u.wing) S.flap(u.wing, t, 45, 0);
    if (u.legs) S.gait(u.legs, walkT, 0.035 * mv, 0.014 * mv);
  }
  function nearest(kind) {
    const list = listOf(kind);
    let best = null, bd = 1e12;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (e.kind !== kind || e.dead || e.held) continue;
      const q = e.g.position, d = (q.x - P.x) * (q.x - P.x) + (q.z - P.z) * (q.z - P.z);
      if (d < bd) { bd = d; best = e; }
    }
    return best;
  }

  return {
    bugs,
    kinds: INSECT_KINDS,
    newKinds: NEW_KINDS,
    get live() { return live; },
    has: isInsectKind,
    /* a bare model, for previews and the admin morph */
    build: (kind, variant) => models.build(kind, variant || 0),
    note, addLight, begin, clear, update, topUp, cull, spawn, kill, slay, preyNear, release, onLift, poseMorph, nearest,
    /* names for prompts, toasts and the field notes */
    species: (e) => speciesOfKind(e.kind),
    label: (e) => speciesOfKind(e.kind) || e.kind,
    liftText: (e) => 'Got ' + article(speciesOfKind(e.kind) || e.kind) + '!',
    foodOf: (e) => foodOf(e.kind),
    counts() { return countKinds({}); },
    /* probes for tools/shot.mjs */
    debug: {
      S, env,
      fov(v) { if (ctx.camera) { ctx.camera.fov = Number(v) || 70; ctx.camera.updateProjectionMatrix(); } },
      /* remove every individual of one kind (or of all the newer kinds) */
      wipe(kind) { for (let i = bugs.length - 1; i >= 0; i--) if (!kind || bugs[i].kind === kind) S.remove(bugs[i]); if (legacy[kind]) for (let i = legacy[kind].length - 1; i >= 0; i--) S.remove(legacy[kind][i]); },
      /* when each rate-limited voice last sounded (game clock) */
      voices() { return Object.assign({ now: S.t }, lastAt); },
      draw() { let n = 0; for (let i = 0; i < bugs.length; i++) bugs[i].g.traverse((o) => { if (o.isMesh || o.isSprite) n += o.visible ? 1 : 0; }); return n; },
    },
  };
}
