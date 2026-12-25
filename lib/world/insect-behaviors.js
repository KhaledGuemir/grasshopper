/* How each insect species lives: one small state machine per kind.
 *
 * installBehaviors(S) returns { kind: { init, update, release?, lift? } }.
 * S is the shared simulation state owned by insects.js (player position,
 * time of day, world indices, steering and sound helpers).
 *
 * update(e, dt, t) runs every frame for every individual, so nothing in here
 * allocates: no vectors, no array literals, no closures per call.
 */
import { flashLevel, hopArc, hunts, inchwormPose, INSECTS, INSECT_KINDS, biomeWeight, trailOffset, ballRoll } from './insect-rules.js';

const TAU = Math.PI * 2;
const HALF_PI = Math.PI / 2;

export function installBehaviors(S) {
  const { ctx, models, rnd, clamp, angDiff, bugs, legacy, sc } = S;
  const B = {};
  const POSE = {};
  const QA = new S.THREE.Quaternion();
  const AX = new S.THREE.Vector3(1, 0, 0), AY = new S.THREE.Vector3(0, 1, 0);

  /* squared distance from the player, or a huge number while nobody is playing */
  const playerD2 = (p) => {
    if (!S.play) return 1e9;
    const dx = p.x - S.px, dz = p.z - S.pz;
    return dx * dx + dz * dz;
  };
  /* the nearest flying buzzer owns the buzz this frame (0 bee, 1 wasp, 2 angry wasp, 3 fly) */
  const offerBuzz = (p, d2, k) => {
    if (d2 < S.buzzD * S.buzzD) { S.buzzD = Math.sqrt(d2); S.buzzX = p.x; S.buzzZ = p.z; S.buzzK = k; }
  };
  /* who eats whom, as lookup tables so the hunters never search a list */
  const EATS = {};
  for (const hunter of INSECT_KINDS) {
    if (!INSECTS[hunter].eats) continue;
    EATS[hunter] = {};
    for (const k of INSECT_KINDS) EATS[hunter][k] = hunts(hunter, k);
  }
  /* nearest prey of `hunter` within r, no higher than `reach` above it */
  function findPrey(e, hunter, r, reach) {
    const tab = EATS[hunter], p = e.g.position;
    let best = null, bd = r * r;
    for (let pass = 0; pass < 4; pass++) {
      const list = pass === 0 ? bugs : pass === 1 ? legacy.bee : pass === 2 ? legacy.butterfly : legacy.ant;
      if (pass && !tab[pass === 1 ? 'bee' : pass === 2 ? 'butterfly' : 'ant']) continue;
      for (let i = 0; i < list.length; i++) {
        const q = list[i];
        if (q === e || !tab[q.kind] || q.held || q.dead || q.hid || q.snare) continue;
        const qp = q.g.position, dy = qp.y - p.y;
        if (reach && (dy > reach || dy < -reach)) continue;
        const dx = qp.x - p.x, dz = qp.z - p.z, d = dx * dx + dz * dz;
        if (d < bd) { bd = d; best = q; }
      }
    }
    return best;
  }
  const preyGone = (q) => !q || q.dead || q.held || q.hid || !q.g.parent;
  S.playerD2 = playerD2; S.findPrey = findPrey; S.preyGone = preyGone; S.eats = EATS;

  /* =================================================================== bee
     A colony keeps a nest on a tree. Each bee works a patch of flowers, one
     bloom after another, then flies a straight line home with full pollen
     baskets, unloads and returns to the same patch. */
  function hiveFor(x, z) {
    let best = null, bd = 80 * 80;
    for (let i = 0; i < S.hives.length; i++) {
      const h = S.hives[i], dx = h.x - x, dz = h.z - z, d = dx * dx + dz * dz;
      if (d < bd) { bd = d; best = h; }
    }
    if (best || S.hives.length >= 3) return best;
    const tr = S.trees.nearest(x, z, 48);
    if (!tr || biomeWeight('bee', ctx.biomeAt(tr.x, tr.z)) <= 0) return null;
    const a = rnd(0, TAU), y = tr.gy + tr.h * 0.86, r = S.trunkR(tr, y) + 0.27;
    const g = models.buildHive();
    g.position.set(tr.x + Math.cos(a) * r, y, tr.z + Math.sin(a) * r);
    g.rotation.y = Math.atan2(Math.cos(a), Math.sin(a));
    S.scene.add(g);
    const hive = { g, x: g.position.x + Math.cos(a) * 0.32, y: y - 0.02, z: g.position.z + Math.sin(a) * 0.32, dead: false };
    S.hives.push(hive);
    return hive;
  }
  function beeLoad(e, on) {
    const geo = models.bodyGeometry('bee', e.variant, on);
    if (geo) e.g.userData.body.geometry = geo;
  }
  function beeNext(e) {
    const p = e.g.position;
    const f = S.flowers.pick(e.pcx, e.pcz, 9, e.fl) || S.flowers.pick(p.x, p.z, 28, e.fl);
    e.fl = f;
    if (f) {
      e.tx = f.x; e.ty = S.bloomY(f) + 0.13; e.tz = f.z;
      e.pcx += (f.x - e.pcx) * 0.35; e.pcz += (f.z - e.pcz) * 0.35;
    } else {
      e.tx = p.x + rnd(-7, 7); e.tz = p.z + rnd(-7, 7);
      if (!ctx.onIslandLand(e.tx, e.tz)) { e.tx = e.pcx; e.tz = e.pcz; }
      e.ty = S.groundY(e.tx, e.tz) + rnd(0.7, 1.6);
    }
    e.st = 'toFlower'; e.sp = rnd(2.6, 3.6);
  }
  B.bee = {
    init(e, o) {
      const p = e.g.position;
      if (o.y == null) p.y = e.gy + rnd(0.8, 2);
      e.pcx = p.x; e.pcz = p.z; e.fl = null; e.load = 0; e.need = 3 + Math.floor(Math.random() * 3); e.oa = rnd(0, TAU);
      e.hive = hiveFor(p.x, p.z);
      beeNext(e);
    },
    release(e) {
      e.g.position.y = e.gy + 1.4; e.pcx = e.g.position.x; e.pcz = e.g.position.z;
      beeNext(e);
      return 'The bee flies back to work';
    },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position;
      if (e.held) { S.flap(u.wing, t, 70, e.ph); g.rotation.y = -1.1 + Math.sin(t * 4) * 0.1; return; }
      if (ctx.stepKnock && ctx.stepKnock(e, dt, t)) { S.flap(u.wing, t, 150, e.ph); return; }
      const d2 = playerD2(p), shelter = S.shelter.bee;
      if (e.hive && e.hive.dead) e.hive = null;
      let flying = true;
      if (e.st === 'toFlower') {
        const d = S.steer(e, e.tx, e.ty + Math.sin(t * 9 + e.ph) * 0.03, e.tz, e.sp, 5, dt, 0.9);
        S.faceVel(e, dt, 8);
        if (d < 0.14) {
          if (e.fl) { e.st = 'work'; e.t = rnd(1.6, 3.4); p.set(e.tx, e.ty - 0.02, e.tz); e.vx = e.vy = e.vz = 0; }
          else beeNext(e);
        } else if (shelter && e.hive) e.st = 'toHive';
      } else if (e.st === 'work') {
        /* crawling round the bloom, wings folded with the odd warm-up shiver */
        flying = false;
        e.t -= dt;
        g.rotation.y += dt * (e.ph > Math.PI ? 1.5 : -1.5);
        p.y = e.ty - 0.02 + Math.abs(Math.sin(t * 9 + e.ph)) * 0.008;
        u.wing.scale.y = Math.sin(t * 2.3 + e.ph) > 0.86 ? Math.sin(t * 150) * 0.5 : 0.1;
        if (d2 < 0.5) beeNext(e);
        else if (e.t <= 0) {
          if (shelter) { if (e.hive) e.st = 'toHive'; else e.t = 2; }
          else if (++e.load >= e.need && e.hive) { e.st = 'toHive'; beeLoad(e, true); }
          else beeNext(e);
        }
      } else if (e.st === 'toHive') {
        /* the beeline: climb to cruising height, then straight home */
        const h = e.hive;
        if (!h) beeNext(e);
        else {
          const far = (h.x - p.x) * (h.x - p.x) + (h.z - p.z) * (h.z - p.z) > 16;
          const d = S.steer(e, h.x, far ? Math.max(h.y, e.gy + 1.9) : h.y, h.z, 4.6, 4, dt, 1);
          S.faceVel(e, dt, 8);
          if (!far && d < 0.4) { e.st = 'atHive'; e.t = rnd(2.5, 5); e.load = 0; e.need = 3 + Math.floor(Math.random() * 3); beeLoad(e, false); }
        }
      } else if (e.st === 'atHive') {
        const h = e.hive;
        if (!h) beeNext(e);
        else {
          e.oa += dt * 3.4;
          S.steer(e, h.x + Math.cos(e.oa) * 0.3, h.y + Math.sin(e.oa * 1.7) * 0.16, h.z + Math.sin(e.oa) * 0.3, 1.7, 8, dt);
          S.faceVel(e, dt, 10);
          e.t -= dt;
          if (e.t <= 0) { if (shelter) { e.st = 'roost'; e.ra = e.ph; } else beeNext(e); }
        }
      } else {
        /* night or rain: the colony sits tight on the comb */
        flying = false;
        const h = e.hive;
        if (!h || !shelter) beeNext(e);
        else {
          p.x += (h.x + Math.cos(e.ra) * 0.07 - p.x) * Math.min(1, dt * 4);
          p.y += (h.y + Math.sin(e.ra * 2.3) * 0.1 - p.y) * Math.min(1, dt * 4);
          p.z += (h.z + Math.sin(e.ra) * 0.07 - p.z) * Math.min(1, dt * 4);
          u.wing.scale.y = 0.1;
        }
      }
      if (flying) {
        S.flap(u.wing, t, 150, e.ph);
        if (p.y < e.gy + 0.12) p.y = e.gy + 0.12;
        offerBuzz(p, d2, 0);
      }
    },
  };

  /* ============================================================= butterfly
     Flap-and-glide wandering between flowers; settles on a bloom with the
     wings closed over its back, opening them slowly to bask. */
  function wingsTo(u, a) {
    u.wings[0].rotation.z = -a;
    u.wings[1].rotation.z = a;
  }
  function flutterTarget(e, away) {
    const p = e.g.position;
    let x = p.x + rnd(-7, 7), z = p.z + rnd(-7, 7);
    if (away) { const d = Math.hypot(p.x - S.px, p.z - S.pz) || 1; x = p.x + ((p.x - S.px) / d) * 5; z = p.z + ((p.z - S.pz) / d) * 5; }
    if (!ctx.onIslandLand(x, z)) { x = p.x * 0.96; z = p.z * 0.96; }
    e.tx = x; e.tz = z; e.ty = S.groundY(x, z) + rnd(0.5, 2.3);
    e.bt = rnd(1.5, 3.5); e.sp = rnd(1.0, 1.9);
  }
  B.butterfly = {
    init(e, o) {
      const p = e.g.position;
      e.fp = rnd(0, TAU); e.wa = 0.4; e.fl = null; e.cd = rnd(3, 10);
      if (o.perch) { e.st = 'perch'; e.t = rnd(4, 7); e.wa = 1.4; e.fresh = 3; }
      else if (o.flower && Math.random() < 0.5) {
        e.fl = o.flower; p.set(o.flower.x, S.bloomY(o.flower) + 0.08, o.flower.z); e.st = 'perch'; e.t = rnd(4, 10); e.wa = 1.38;
      } else {
        if (o.y == null) p.y = e.gy + rnd(0.7, 2);
        e.st = 'flutter'; flutterTarget(e, false);
      }
    },
    release(e) {
      e.g.position.y = e.gy + 1.3; e.st = 'flutter'; e.cd = rnd(6, 12); flutterTarget(e, true);
      return 'The butterfly flutters off';
    },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position;
      if (e.held) { wingsTo(u, 0.95 + Math.sin(t * 4 + e.ph) * 0.45); g.rotation.y = -1.1 + Math.sin(t * 3) * 0.1; return; }
      if (ctx.stepKnock && ctx.stepKnock(e, dt, t)) { wingsTo(u, 0.4 + Math.sin(t * 40) * 0.8); return; }
      const d2 = playerD2(p), shelter = S.shelter.butterfly;
      if (e.st === 'flutter') {
        e.bt -= dt; e.cd -= dt;
        e.fp += dt * 62;
        const beat = Math.sin(e.fp);
        const d = S.steer(e, e.tx, e.ty, e.tz, e.sp, 2.6, dt);
        p.y += beat * 0.5 * dt;                      /* every downstroke lifts it a little */
        if (p.y < e.gy + 0.25) p.y = e.gy + 0.25;
        S.faceVel(e, dt, 4);
        g.rotation.z = Math.sin(t * 3 + e.ph) * 0.13;
        wingsTo(u, 0.4 + beat * 0.95);
        if (d2 < 2.25 && S.pspd > 0.8) flutterTarget(e, true);
        else if (d < 0.4 || e.bt <= 0) flutterTarget(e, false);
        if (e.cd <= 0 || shelter) {
          const f = S.flowers.pick(p.x, p.z, 12, e.fl);
          if (f) { e.fl = f; e.tx = f.x; e.ty = S.bloomY(f) + 0.08; e.tz = f.z; e.st = 'settle'; }
          else if (shelter) { e.fl = null; e.tx = p.x; e.tz = p.z; e.ty = e.gy = S.groundY(p.x, p.z); e.ty += 0.09; e.st = 'settle'; }
          else e.cd = rnd(3, 6);
        }
      } else if (e.st === 'settle') {
        /* glide in on raised wings */
        e.fp += dt * 40;
        const d = S.steer(e, e.tx, e.ty, e.tz, 1.3, 3, dt, 1.2);
        S.faceVel(e, dt, 4);
        g.rotation.z *= 1 - Math.min(1, dt * 4);
        wingsTo(u, 0.75 + Math.sin(e.fp) * 0.4);
        if (d < 0.06) { e.st = 'perch'; e.t = rnd(5, 12); e.wa = 0.9; }
      } else {
        /* perched: wings together, with slow basking strokes while the sun is out */
        g.rotation.z = 0;
        let want = shelter ? 1.44 : Math.sin(t * 0.9 + e.ph) > 0.5 ? 0.22 : 1.38;
        if (e.fresh > 0) { e.fresh -= dt; want = 1.1 + Math.sin(t * 5) * 0.3; }  /* pumping up new wings */
        e.wa += (want - e.wa) * Math.min(1, dt * 3);
        wingsTo(u, e.wa);
        e.t -= dt;
        const flushed = d2 < 0.64 || (d2 < 2.25 && S.pspd > 0.6);
        if ((!shelter && e.t <= 0 && !(e.fresh > 0)) || flushed) {
          e.st = 'flutter'; e.cd = rnd(6, 14); e.vy = 1.6; flutterTarget(e, flushed);
        }
      }
    },
  };

  /* =================================================================== ant
     A file of workers on one winding trail between the hill and the food:
     out empty, back with a crumb. They scatter from a footstep and go
     underground for rain and for most of the night. */
  function antCarry(e, on) {
    if (e.carry === on) return;
    e.carry = on;
    const geo = models.bodyGeometry('ant', e.variant, on);
    if (geo) e.g.userData.body.geometry = geo;
  }
  function antSpot(e) {
    /* where the trail is at e.k, in S.ox / S.oz */
    const H = e.hill, lx = H.fx - H.x, lz = H.fz - H.z, len = Math.hypot(lx, lz) || 1, ux = lx / len, uz = lz / len;
    const off = trailOffset(e.k, Math.min(1.1, len * 0.12), 3) + e.lane;
    S.ox = H.x + lx * e.k - uz * off; S.oz = H.z + lz * e.k + ux * off;
    return len;
  }
  B.ant = {
    init(e, o) {
      const p = e.g.position, u = e.g.userData;
      u.crumb = { visible: false }; /* older game code toggles this on ants */
      e.hill = o.hill || { x: p.x, z: p.z, fx: p.x + 1.3, fz: p.z + 0.9 };
      e.k = Math.random(); e.out = Math.random() < 0.5; e.carry = false; e.lane = rnd(-0.1, 0.1);
      e.sx = 0; e.sz = 0; e.sp = rnd(0.55, 0.95); e.shy = Math.random(); e.pz = 0; e.fr = 0; e.w = rnd(0, TAU);
      antCarry(e, !e.out);
      antSpot(e);
      p.set(S.ox, S.groundY(S.ox, S.oz), S.oz);
    },
    release(e) {
      /* wherever it was put down, it walks straight back to its trail */
      const p = e.g.position, H = e.hill;
      const lx = H.fx - H.x, lz = H.fz - H.z, L2 = lx * lx + lz * lz || 1;
      e.k = clamp(((p.x - H.x) * lx + (p.z - H.z) * lz) / L2, 0, 1);
      antSpot(e);
      e.sx = p.x - S.ox; e.sz = p.z - S.oz; e.out = false; e.pz = 0;
      return 'The ant hurries back to its trail';
    },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position;
      if (e.held) { S.gait(u.legs, t * 26, 0.03, 0.012); g.rotation.y = -1.1 + Math.sin(t * 5) * 0.2; return; }
      if (ctx.stepKnock && ctx.stepKnock(e, dt, t)) {
        /* flung: remember how far off the trail it is, so it walks back from there */
        antSpot(e); e.sx = p.x - S.ox; e.sz = p.z - S.oz;
        return;
      }
      const act = S.act.ant, wantIn = act < e.shy * 0.9 + 0.05;
      if (e.hid) {
        if (!wantIn) { e.hid = false; g.visible = true; e.k = 0; e.out = true; }
        else g.visible = false; /* the distance culler shows whatever comes back into range */
        return;
      }
      const d2 = playerD2(p);
      if (d2 < 0.5) {
        /* a foot comes down: run from it */
        const d = Math.sqrt(d2) || 0.01;
        e.sx += ((p.x - S.px) / d) * dt * 3.2; e.sz += ((p.z - S.pz) / d) * dt * 3.2; e.fr = 0.8;
      } else {
        const off = Math.hypot(e.sx, e.sz);
        if (off > 1e-3) { const k = Math.max(0, off - dt * (e.fr > 0 ? 0.2 : 0.7)) / off; e.sx *= k; e.sz *= k; }
      }
      if (e.fr > 0) e.fr -= dt;
      let moving = true;
      if (e.pz > 0) { e.pz -= dt; moving = false; }
      else {
        const len = antSpot(e), speed = e.sp * (e.fr > 0 ? 2.1 : 1);
        e.k += (e.out && !wantIn ? 1 : -1) * (speed * dt) / len;
        if (e.k >= 1) { e.k = 1; e.out = false; antCarry(e, true); e.pz = rnd(0.3, 0.9); }
        else if (e.k <= 0) {
          e.k = 0;
          if (wantIn) { e.hid = true; g.visible = false; return; }
          e.out = true; antCarry(e, false); e.pz = rnd(0.2, 0.6);
        }
      }
      antSpot(e);
      const x = S.ox + e.sx, z = S.oz + e.sz, mx = x - p.x, mz = z - p.z;
      if (mx * mx + mz * mz > 1e-8) S.faceTo(e, Math.atan2(mx, mz), dt, 12);
      p.x = x; p.z = z; p.y = e.gy;
      /* legs are sub-pixel beyond a few metres: one draw call instead of three */
      const near = S.lodD2(p) < 144;
      u.legs[0].visible = u.legs[1].visible = near;
      if (near) {
        if (moving) e.w += dt * (e.fr > 0 ? 34 : 19);
        S.gait(u.legs, e.w, moving ? 0.03 : 0.004, 0.012);
        g.rotation.z = moving ? 0 : Math.sin(t * 22 + e.ph) * 0.05; /* antennae-touching pause */
      }
    },
  };

  /* ============================================================= dragonfly
     Patrols a beat over one lake or one reach of river: hover, snap round,
     dart in a straight line, hover again. Takes mosquitoes on the wing and
     perches with its wings held flat. */
  function dragonWaypoint(e) {
    if (e.river) {
      const s = rnd(-14, 14), l = rnd(-1, 1) * e.hr * 1.25;
      e.tx = e.hx + e.rtx * s - e.rtz * l; e.tz = e.hz + e.rtz * s + e.rtx * l;
    } else if (e.hr > 0) {
      const a = rnd(0, TAU), r = e.hr * Math.sqrt(rnd(0.12, 1.2));
      e.tx = e.hx + Math.cos(a) * r; e.tz = e.hz + Math.sin(a) * r;
    } else { e.tx = e.hx + rnd(-7, 7); e.tz = e.hz + rnd(-7, 7); }
    e.ty = e.wy + rnd(0.45, 1.5);
    e.sp = rnd(6.5, 9.5);
    e.st = 'dart';
  }
  function dragonPerch(e) {
    const p = e.g.position;
    if (e.river) {
      const side = Math.random() < 0.5 ? -1 : 1, s = rnd(-8, 8), l = side * (e.hr + rnd(0.6, 1.6));
      e.tx = e.hx + e.rtx * s - e.rtz * l; e.tz = e.hz + e.rtz * s + e.rtx * l;
    } else if (e.hr > 0) {
      const a = Math.atan2(p.z - e.hz, p.x - e.hx) + rnd(-0.8, 0.8), r = e.hr + rnd(0.7, 2);
      e.tx = e.hx + Math.cos(a) * r; e.tz = e.hz + Math.sin(a) * r;
    } else { e.tx = p.x + rnd(-3, 3); e.tz = p.z + rnd(-3, 3); }
    e.ty = S.groundY(e.tx, e.tz) + 0.1;
    e.st = 'toPerch';
  }
  B.dragonfly = {
    init(e, o) {
      const p = e.g.position;
      if (o.hx != null) { e.hx = o.hx; e.hz = o.hz; e.hr = o.hr; e.river = !!o.river; e.rtx = o.rtx || 0; e.rtz = o.rtz || 0; e.wy = o.wy || 0; }
      else if (S.nearestWater(p.x, p.z, 45)) {
        const W = S.water;
        e.hx = W.cx; e.hz = W.cz; e.hr = W.r; e.river = W.river; e.rtx = W.tx; e.rtz = W.tz; e.wy = W.y;
      } else { e.hx = p.x; e.hz = p.z; e.hr = 0; e.river = false; e.rtx = 0; e.rtz = 0; e.wy = e.gy; }
      p.y = e.wy + rnd(0.5, 1.3);
      e.st = 'hover'; e.t = rnd(0.3, 1.5); e.cd = rnd(4, 12); e.rest = rnd(10, 26); e.yt = 0; e.yaw = e.g.rotation.y; e.prey = null; e.ht = 0;
    },
    release(e) {
      e.g.position.y = e.gy + 1.3; e.hx = e.hr > 0 || e.river ? e.hx : e.g.position.x; e.hz = e.hr > 0 || e.river ? e.hz : e.g.position.z;
      dragonWaypoint(e);
      return 'The dragonfly darts away';
    },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position, fore = u.wings[0], hind = u.wings[1];
      if (e.held) { S.flap(fore, t, 60, e.ph); S.flap(hind, t, 60, e.ph + 2.1); g.rotation.y = -1.1 + Math.sin(t * 3) * 0.12; return; }
      const d2 = playerD2(p), shelter = S.shelter.dragonfly;
      let flying = true, pitch = 0;
      if (d2 < 6.8 && (e.st === 'hover' || e.st === 'perch')) {
        /* too close: gone in a straight line */
        const d = Math.sqrt(d2) || 0.01, far = rnd(5, 8);
        e.tx = p.x + ((p.x - S.px) / d) * far; e.tz = p.z + ((p.z - S.pz) / d) * far; e.ty = e.wy + rnd(0.9, 1.7); e.sp = 10; e.st = 'dart';
        if (S.limit('dfly', 0.3)) S.noise(p.x, p.z, 8, 0.08, 2600, 0, 0.1, 'bandpass', 3);
      }
      if (e.st === 'dart') {
        const d = S.steer(e, e.tx, e.ty, e.tz, e.sp, 9, dt, 1.2);
        S.faceVel(e, dt, 12); pitch = -0.14;
        if (d < 0.35) { e.st = 'hover'; e.t = rnd(0.5, 2.2); e.yaw = g.rotation.y; }
      } else if (e.st === 'hover') {
        /* hanging in the air, turning in sudden snaps */
        const k = 1 - Math.min(1, dt * 6);
        e.vx *= k; e.vy *= k; e.vz *= k;
        p.x += e.vx * dt; p.z += e.vz * dt; p.y += e.vy * dt + Math.sin(t * 5 + e.ph) * 0.1 * dt;
        e.yt -= dt;
        if (e.yt <= 0) { e.yt = rnd(0.35, 0.9); e.yaw = g.rotation.y + rnd(-1.6, 1.6); }
        g.rotation.y += angDiff(g.rotation.y, e.yaw) * Math.min(1, dt * 14);
        e.t -= dt; e.cd -= dt; e.rest -= dt;
        if (shelter) dragonPerch(e);
        else if (e.cd <= 0 && (e.prey = findPrey(e, 'dragonfly', 9, 3))) { e.st = 'hunt'; e.ht = 4; }
        else if (e.t <= 0) {
          if (e.rest <= 0) dragonPerch(e);
          else {
            dragonWaypoint(e);
            if (d2 < 49 && S.limit('dfly', 0.3)) S.noise(p.x, p.z, 8, 0.06, 2600, 0, 0.09, 'bandpass', 3);
          }
        } else if (e.cd <= 0) e.cd = 1.5;
      } else if (e.st === 'hunt') {
        const q = e.prey;
        e.ht -= dt;
        if (preyGone(q) || e.ht <= 0) { e.prey = null; e.st = 'hover'; e.t = rnd(0.4, 1); e.cd = rnd(3, 6); }
        else {
          const qp = q.g.position, d = S.steer(e, qp.x, qp.y, qp.z, 11, 12, dt);
          S.faceVel(e, dt, 14); pitch = -0.2;
          if (d < 0.3) { S.kill(q, true); e.prey = null; e.cd = rnd(14, 28); e.st = 'hover'; e.t = rnd(1, 2); }
        }
      } else if (e.st === 'toPerch') {
        const d = S.steer(e, e.tx, e.ty, e.tz, 4, 5, dt, 1.6);
        S.faceVel(e, dt, 8);
        if (d < 0.06) { e.st = 'perch'; e.t = rnd(5, 11); }
      } else {
        /* perched with the wings spread flat, a little drooped */
        flying = false;
        e.t -= dt;
        if (!shelter && e.t <= 0) { e.rest = rnd(14, 30); dragonWaypoint(e); }
      }
      if (flying) { S.flap(fore, t, 140, e.ph); S.flap(hind, t, 140, e.ph + 2.1); }
      else { fore.scale.y = 0.1; hind.scale.y = -0.14; }
      g.rotation.x += (pitch - g.rotation.x) * Math.min(1, dt * 8);
    },
  };

  /* =============================================================== firefly
     Drifts low at dusk, flashing on its own rhythm; every flash comes with
     a little upward swoop. The lantern is a sprite, never a light. */
  B.firefly = {
    init(e, o) {
      const p = e.g.position, u = e.g.userData;
      u.glow = S.takeGlow();
      e.g.add(u.glow);
      e.period = rnd(1.8, 3.2); e.duty = rnd(0.34, 0.5); e.fph = Math.random();
      if (o.y == null) p.y = e.gy + rnd(0.4, 1.6);
      e.st = 'drift'; e.bt = 0;
    },
    release(e) {
      e.g.position.y = e.gy + 1.2; e.hx = e.g.position.x; e.hz = e.g.position.z; e.st = 'drift'; e.bt = 0;
      return 'The firefly drifts off';
    },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position, glow = u.glow;
      let lvl = 0, flying = false;
      if (e.held) {
        lvl = 0.3 + 0.7 * flashLevel(t, 1.7, e.fph, 0.55);
        g.rotation.y = -1.1 + Math.sin(t * 3) * 0.1;
        u.body.visible = true; u.wing.visible = false;
      } else {
        const d2 = playerD2(p), shelter = S.shelter.firefly;
        if (e.st === 'drift') {
          flying = true;
          e.bt -= dt;
          if (d2 < 1.44) {
            const d = Math.sqrt(d2) || 0.01;
            e.tx = p.x + ((p.x - S.px) / d) * 2.5; e.tz = p.z + ((p.z - S.pz) / d) * 2.5; e.bt = 1.5;
          } else if (e.bt <= 0) {
            e.tx = e.hx + rnd(-5, 5); e.tz = e.hz + rnd(-5, 5); e.ty = S.groundY(e.tx, e.tz) + rnd(0.35, 1.9);
            e.bt = rnd(2, 5); e.sp = rnd(0.45, 0.9);
          }
          lvl = flashLevel(t, e.period, e.fph, e.duty) * S.dark;
          S.steer(e, e.tx, e.ty + lvl * 0.6, e.tz, e.sp, 1.6, dt);
          S.faceVel(e, dt, 3);
          if (shelter) { e.st = 'land'; e.ty = S.groundY(p.x, p.z) + rnd(0.07, 0.25); }
        } else if (e.st === 'land') {
          flying = true;
          if (S.steer(e, p.x, e.ty, p.z, 0.7, 3, dt) < 0.04) e.st = 'rest';
        } else if (!shelter) { e.st = 'drift'; e.bt = 0; e.hx = p.x; e.hz = p.z; }
        /* far away only the lantern is worth a draw call */
        const near = S.lodD2(p) < 200;
        u.body.visible = near;
        u.wing.visible = near && flying;
        if (flying && near) S.flap(u.wing, t, 120, e.ph);
      }
      if (glow) {
        if (lvl > 0.02) {
          /* big and soft out in the dark, small enough to see the beetle in the hand */
          glow.visible = true; glow.material.opacity = Math.min(1, lvl * 1.25);
          glow.scale.setScalar(e.held ? 0.3 + lvl * 0.4 : 0.55 + lvl * 0.95);
        } else glow.visible = false;
      }
    },
  };

  /* =============================================================== ladybug
     Trundles over flowers and grass. Disturbed, it lifts its wing cases and
     whirrs off in a short arc to the next bloom. */
  function ladyShell(u, open) {
    u.shut.visible = !open; u.open.visible = open; u.wing.visible = open;
  }
  function ladyTakeoff(e, away) {
    const p = e.g.position;
    let x = p.x + rnd(-4, 4), z = p.z + rnd(-4, 4);
    if (away) { const d = Math.hypot(p.x - S.px, p.z - S.pz) || 1; x = p.x + ((p.x - S.px) / d) * 3.5 + rnd(-1, 1); z = p.z + ((p.z - S.pz) / d) * 3.5 + rnd(-1, 1); }
    const f = S.flowers.pick(x, z, 5, e.fl);
    e.sx = p.x; e.sy = p.y; e.sz = p.z; e.nf = f;
    if (f) { e.ex = f.x; e.ey = S.bloomY(f); e.ez = f.z; }
    else if (S.landOk(x, z)) { e.ex = x; e.ez = z; e.ey = S.groundY(x, z); }
    else { e.ex = p.x; e.ez = p.z; e.ey = p.y; }
    const d = Math.hypot(e.ex - e.sx, e.ez - e.sz);
    e.fd = Math.max(0.5, d / 2.3); e.fh = rnd(0.7, 1.3) + d * 0.08; e.fk = 0; e.st = 'fly';
    ladyShell(e.g.userData, true);
    if (S.limit('lady', 0.4)) S.tone(p.x, p.z, 6, 0.05, 320, 300, 'triangle', 0.5, 0.05, 0.3, 0, 42, 26);
  }
  B.ladybug = {
    init(e, o) {
      const p = e.g.position;
      e.fl = o.flower || null; e.nf = null; e.next = rnd(10, 28); e.dir = rnd(0, TAU); e.chk = 0;
      if (e.fl) { p.set(e.fl.x, S.bloomY(e.fl), e.fl.z); e.st = 'sit'; e.t = rnd(3, 8); }
      else { e.st = 'crawl'; e.t = rnd(3, 7); }
    },
    release(e) {
      e.fl = null; e.st = 'sit'; e.t = 0.3; e.next = 0.3; ladyShell(e.g.userData, false);
      return 'The ladybug opens its wings';
    },
    lift(e) { ladyShell(e.g.userData, false); },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position;
      if (e.held) { g.rotation.y = -1.1 + Math.sin(t * 2.4) * 0.25; g.rotation.z = Math.sin(t * 11) * 0.04; return; }
      const d2 = playerD2(p), shelter = S.shelter.ladybug, startled = d2 < 1.32 && !shelter;
      if (e.st === 'fly') {
        e.fk += dt / e.fd;
        const k = Math.min(1, e.fk);
        p.x = e.sx + (e.ex - e.sx) * k; p.z = e.sz + (e.ez - e.sz) * k;
        p.y = e.sy + (e.ey - e.sy) * k + hopArc(k, e.fh);
        S.faceTo(e, Math.atan2(e.ex - e.sx, e.ez - e.sz), dt, 8);
        g.rotation.z = Math.sin(t * 13 + e.ph) * 0.18;
        S.flap(u.wing, t, 130, e.ph);
        if (k >= 1) { ladyShell(u, false); g.rotation.z = 0; e.fl = e.nf; e.st = 'sit'; e.t = rnd(3, 8); e.next = rnd(12, 30); e.gy = S.groundY(p.x, p.z); }
        return;
      }
      e.next -= dt; e.t -= dt;
      if (e.st === 'sit') {
        g.rotation.z = 0;
        if (startled || (!shelter && e.next <= 0)) ladyTakeoff(e, startled);
        else if (!shelter && e.t <= 0) {
          if (e.fl) { g.rotation.y += rnd(-1, 1); e.t = rnd(2, 5); }   /* shuffles round on the bloom */
          else { e.st = 'crawl'; e.t = rnd(3, 7); }
        }
      } else {
        /* a busy, slightly wobbling walk */
        e.dir += Math.sin(t * 1.3 + e.ph) * dt * 1.3;
        e.chk -= dt;
        if (e.chk <= 0) { e.chk = 0.5; if (!S.landOk(p.x + Math.sin(e.dir) * 0.5, p.z + Math.cos(e.dir) * 0.5)) e.dir += Math.PI * rnd(0.6, 1.4); }
        p.x += Math.sin(e.dir) * 0.17 * dt; p.z += Math.cos(e.dir) * 0.17 * dt; p.y = e.gy;
        S.faceTo(e, e.dir, dt, 6);
        g.rotation.z = Math.sin(t * 17 + e.ph) * 0.07;
        if (startled) ladyTakeoff(e, true);
        else if (e.t <= 0 || shelter) { e.st = 'sit'; e.t = rnd(2, 6); }
      }
    },
  };

  /* ================================================================ beetle
     The armoured walker of the forest floor: slow, rolling tripod steps,
     long pauses, and a reared-up threat display when something big looms. */
  B.beetle = {
    init(e, o) {
      e.tree = o.tree || null;
      if (e.tree) { e.hx = e.tree.x; e.hz = e.tree.z; }
      e.dir = rnd(0, TAU); e.st = 'walk'; e.t = rnd(3, 8); e.w = rnd(0, TAU); e.chk = 0; e.rear = 0; e.calm = 0;
    },
    release(e) { e.st = 'pause'; e.t = 1; e.rear = 0; return 'The beetle trundles on'; },
    lift(e) {
      /* its own position is already relative to the hand: sound from the player */
      if (S.limit('hiss', 0.5)) S.noise(S.px, S.pz, 6, 0.1, 1500, 900, 0.35, 'bandpass', 1.5);
    },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position;
      if (e.held) { S.gait(u.legs, t * 9, 0.035, 0.012); g.rotation.y = -1.1 + Math.sin(t * 2) * 0.15; return; }
      const d2 = playerD2(p), shelter = S.shelter.beetle;
      S.legLod(u, p);
      if (d2 < 2.56 && e.st !== 'threat' && !shelter) {
        e.st = 'threat'; e.calm = 0;
        if (S.limit('hiss', 0.5)) S.noise(p.x, p.z, 6, 0.09, 1500, 900, 0.35, 'bandpass', 1.5);
      }
      if (e.st === 'threat') {
        /* reared back on its hind legs, jaws to the sky, facing you */
        e.rear += (1 - e.rear) * Math.min(1, dt * 6);
        S.faceTo(e, Math.atan2(S.px - p.x, S.pz - p.z), dt, 3);
        g.rotation.z = Math.sin(t * 5 + e.ph) * 0.05 * e.rear;
        if (d2 > 5.3) { e.calm += dt; if (e.calm > 1.2) { e.st = 'pause'; e.t = rnd(1, 2); } } else e.calm = 0;
      } else {
        e.rear += (0 - e.rear) * Math.min(1, dt * 4);
        e.t -= dt;
        if (e.st === 'walk') {
          e.w += dt * 7.5;
          S.gait(u.legs, e.w, 0.04, 0.016);
          u.body.rotation.z = Math.sin(e.w) * 0.045;
          u.body.position.y = Math.abs(Math.sin(e.w)) * 0.006;
          e.chk -= dt;
          if (e.chk <= 0) {
            e.chk = 0.6;
            const ax = p.x + Math.sin(e.dir) * 0.7, az = p.z + Math.cos(e.dir) * 0.7;
            const hd = Math.hypot(p.x - e.hx, p.z - e.hz);
            if (!S.landOk(ax, az) || (hd > 8 && !e.adminRoam)) e.dir = Math.atan2(e.hx - p.x, e.hz - p.z) + rnd(-0.6, 0.6);
            else if (e.tree && hd < e.tree.r0 + 0.3) e.dir = Math.atan2(p.x - e.hx, p.z - e.hz) + rnd(-0.5, 0.5);
          }
          p.x += Math.sin(e.dir) * 0.2 * dt; p.z += Math.cos(e.dir) * 0.2 * dt;
          S.faceTo(e, e.dir, dt, 2.5);
          if (e.t <= 0 || shelter) { e.st = 'pause'; e.t = rnd(1.5, 5); }
        } else {
          u.body.rotation.z *= 1 - Math.min(1, dt * 5);
          if (e.t <= 0 && !shelter) { e.st = 'walk'; e.t = rnd(4, 10); e.dir += rnd(-1.2, 1.2); }
        }
        g.rotation.z = 0;
      }
      g.rotation.x = -0.52 * e.rear;
      p.y = e.gy + e.rear * 0.05;
    },
  };

  /* ============================================================ dungbeetle
     Walks backwards on its front legs, pushing a ball with the hind pair.
     It holds a straight bearing, and every so often climbs round the ball
     in a slow turn to take a new one. */
  B.dungbeetle = {
    init(e) {
      e.dir = rnd(0, TAU); e.g.rotation.y = e.dir + Math.PI;
      e.st = 'roll'; e.t = rnd(10, 22); e.w = rnd(0, TAU); e.chk = 0; e.calm = 0; e.da = 0; e.dn = 0;
    },
    release(e) { e.dir = e.g.rotation.y + Math.PI; e.st = 'roll'; e.t = rnd(8, 16); return 'The dung beetle gets back to its ball'; },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position, ball = u.ball;
      if (e.held) {
        S.gait(u.legs, t * 10, 0.03, 0.012);
        ball.quaternion.premultiply(QA.setFromAxisAngle(AX, -dt * 1.5));
        g.rotation.y = -1.1 + Math.sin(t * 2) * 0.12;
        return;
      }
      const d2 = playerD2(p), shelter = S.shelter.dungbeetle, close = d2 < 1.21;
      S.legLod(u, p);
      if ((close || shelter) && e.st !== 'freeze') { e.st = 'freeze'; e.calm = 0; }
      if (e.st === 'roll') {
        const v = 0.3;
        e.dir += Math.sin(t * 0.6 + e.ph) * 0.12 * dt;
        e.chk -= dt;
        if (e.chk <= 0) {
          e.chk = 0.5;
          const ax = p.x + Math.sin(e.dir) * 1.1, az = p.z + Math.cos(e.dir) * 1.1;
          /* the border only holds it in: one carried elsewhere just walks */
          if (!S.landOk(ax, az) || (!e.adminRoam && S.lives('dungbeetle', p.x, p.z) && !S.lives('dungbeetle', ax, az))) e.dir += rnd(1.7, 2.9);
        }
        p.x += Math.sin(e.dir) * v * dt; p.z += Math.cos(e.dir) * v * dt;
        S.faceTo(e, e.dir + Math.PI, dt, 4);
        ball.quaternion.premultiply(QA.setFromAxisAngle(AX, -ballRoll(v * dt, models.BALL_RADIUS * sc.dungbeetle)));
        e.w += dt * 9;
        S.gait(u.legs, e.w, 0.035, 0.014);
        u.body.position.y = Math.sin(e.w * 2) * 0.005;
        e.t -= dt;
        if (e.t <= 0) { e.st = 'dance'; e.da = 0; e.dn = rnd(0.8, 1.5) * TAU * (Math.random() < 0.5 ? -1 : 1); }
      } else if (e.st === 'dance') {
        /* circle the ball, which stays where it is, then set off on the new bearing */
        const off = 0.26 * sc.dungbeetle, ry = g.rotation.y, bx = p.x - Math.sin(ry) * off, bz = p.z - Math.cos(ry) * off;
        const step = (e.dn > 0 ? 1 : -1) * dt * 2.2;
        g.rotation.y = ry + step;
        p.x = bx + Math.sin(g.rotation.y) * off; p.z = bz + Math.cos(g.rotation.y) * off;
        ball.quaternion.premultiply(QA.setFromAxisAngle(AY, -step));
        e.w += dt * 11;
        S.gait(u.legs, e.w, 0.03, 0.014);
        e.da += step;
        if (Math.abs(e.da) >= Math.abs(e.dn)) { e.dir = g.rotation.y + Math.PI; e.st = 'roll'; e.t = rnd(12, 24); }
      } else {
        /* frozen, legs tucked, until the danger has gone */
        if (!close && !shelter) { e.calm += dt; if (e.calm > 1) { e.st = 'roll'; if (e.t < 3) e.t = rnd(6, 12); } } else e.calm = 0;
      }
      p.y = e.gy;
    },
  };

  /* ================================================================== moth
     Night only. Drawn to lit places, and to the player, where it whirls in
     a ragged orbit; rests with its wings spread flat when the light goes. */
  B.moth = {
    init(e, o) {
      const p = e.g.position;
      if (o.y == null) p.y = e.gy + rnd(0.8, 2.2);
      e.st = 'flutter'; e.oa = rnd(0, TAU); e.or = rnd(1.1, 2.3); e.os = Math.random() < 0.5 ? -1 : 1;
      e.am = 0; e.ax = p.x; e.ay = p.y; e.az = p.z; e.at = 0; e.nag = rnd(5, 9); e.rec = rnd(0, 14); e.jt = 0; e.jx = 0; e.jy = 0; e.jz = 0;
    },
    release(e) { e.g.position.y = e.gy + 1.4; e.st = 'flutter'; e.at = 0; e.nag = 0; e.rec = rnd(10, 18); return 'The moth flutters away'; },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position;
      if (e.held) { S.flap(u.wing, t, 16, e.ph); g.rotation.y = -1.1 + Math.sin(t * 3) * 0.1; return; }
      const d2 = playerD2(p), shelter = S.shelter.moth;
      if (e.st === 'flutter') {
        e.at -= dt;
        if (e.rec > 0) { e.rec -= dt; if (e.rec <= 0) e.nag = rnd(5, 9); }
        if (e.at <= 0) {
          e.at = 1.5;
          const L = S.nearestLight(p.x, p.z, 45);
          if (L) { e.am = 1; e.ax = L.x; e.ay = L.y; e.az = L.z; }
          else if (d2 < 484 && e.nag > 0 && e.rec <= 0) e.am = 2;
          else { if (e.am !== 0) { e.hx = p.x; e.hz = p.z; } e.am = 0; e.ax = e.hx + rnd(-4, 4); e.az = e.hz + rnd(-4, 4); e.ay = S.groundY(e.ax, e.az) + rnd(0.8, 2.4); }
        }
        if (e.am === 2) {
          /* round and round your head, until it loses interest for a while */
          e.ax = S.px; e.ay = S.py + 0.45; e.az = S.pz;
          e.nag -= dt;
          if (e.nag <= 0 || !S.play) { e.rec = rnd(12, 24); e.am = 0; e.hx = p.x + rnd(-6, 6); e.hz = p.z + rnd(-6, 6); e.at = 0; }
        }
        let r = e.or * (0.75 + 0.35 * Math.sin(t * 1.7 + e.ph));
        if (e.am === 2) r = 1.5 + e.or * 0.5 + 0.4 * Math.sin(t * 1.7 + e.ph);   /* round your head, never in your face */
        else if (e.am === 1 && Math.sin(t * 0.37 + e.ph) > 0.93) r *= 0.3;       /* a dive straight at the light */
        else if (e.am === 0) r *= 0.5;
        e.oa += dt * (2.2 + Math.sin(t * 0.9 + e.ph)) * e.os;
        e.jt -= dt;
        if (e.jt <= 0) { e.jt = rnd(0.12, 0.3); e.jx = rnd(-1.6, 1.6); e.jy = rnd(-1.2, 1.2); e.jz = rnd(-1.6, 1.6); }
        S.steer(e, e.ax + Math.cos(e.oa) * r, e.ay + Math.sin(t * 2.3 + e.ph) * 0.45, e.az + Math.sin(e.oa) * r, 2.7, 5, dt);
        p.x += e.jx * dt; p.y += e.jy * dt; p.z += e.jz * dt;
        const floor = S.groundY(p.x, p.z) + 0.3;
        if (p.y < floor) p.y = floor;
        S.faceVel(e, dt, 6);
        g.rotation.x += (-0.45 - g.rotation.x) * Math.min(1, dt * 6);
        S.flap(u.wing, t, 82, e.ph);
        if (shelter) { e.st = 'land'; e.tx = p.x; e.tz = p.z; e.ty = S.groundY(p.x, p.z) + 0.1; }
      } else if (e.st === 'land') {
        S.flap(u.wing, t, 82, e.ph);
        g.rotation.x += (0 - g.rotation.x) * Math.min(1, dt * 6);
        if (S.steer(e, e.tx, e.ty, e.tz, 1.6, 4, dt, 1) < 0.04) { e.st = 'rest'; g.rotation.x = 0; }
      } else {
        u.wing.scale.y = 0.08;
        if (!shelter) { e.st = 'flutter'; e.at = 0; e.hx = p.x; e.hz = p.z; }
        else if (d2 < 1) { e.st = 'flee'; e.t = 2.5; }
      }
      if (e.st === 'flee') {
        /* flushed from its daytime rest: a short ragged flight to a new spot */
        if (e.t === 2.5) { const d = Math.sqrt(d2) || 0.01; e.tx = p.x + ((p.x - S.px) / d) * 5; e.tz = p.z + ((p.z - S.pz) / d) * 5; e.ty = S.groundY(e.tx, e.tz) + 1.2; }
        e.t -= dt;
        S.flap(u.wing, t, 82, e.ph);
        S.steer(e, e.tx, e.ty, e.tz, 3, 5, dt); S.faceVel(e, dt, 6);
        if (e.t <= 0) { e.st = 'land'; e.tx = p.x; e.tz = p.z; e.ty = S.groundY(p.x, p.z) + 0.1; }
      }
    },
  };

  /* ================================================================ mantis
     Stands motionless, swaying like a leaf, its head turning to follow you.
     Creeps up on small insects that wander close and takes them with one
     snap of the forelegs. */
  B.mantis = {
    init(e) {
      e.st = 'wait'; e.cd = rnd(6, 14); e.scan = rnd(0, 0.4); e.hy = 0; e.mv = rnd(15, 35); e.prey = null; e.calm = 0; e.arm = 0; e.rear = 0; e.hit = false;
    },
    release(e) { e.st = 'wait'; e.cd = rnd(8, 14); e.prey = null; return 'The mantis folds its arms again'; },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position;
      if (e.held) {
        u.claws.rotation.x = -0.25 + Math.sin(t * 6) * 0.15; u.claws.scale.x = 1;
        u.head.rotation.y = Math.sin(t * 1.7) * 0.7; u.head.rotation.x = 0;
        g.rotation.y = -1.1 + Math.sin(t * 2) * 0.1;
        return;
      }
      const d2 = playerD2(p), shelter = S.shelter.mantis, close = d2 < 1.96;
      /* the head swivels to keep both eyes on you */
      let look = Math.sin(t * 0.5 + e.ph) * 0.5;
      if (d2 < 49) look = clamp(angDiff(g.rotation.y, Math.atan2(S.px - p.x, S.pz - p.z)), -1.3, 1.3);
      e.hy += (look - e.hy) * Math.min(1, dt * 5);
      u.head.rotation.y = e.hy;
      u.head.rotation.z = Math.sin(t * 0.7 + e.ph) * 0.12;
      let arm = 0, rear = 0, sway = Math.sin(t * 1.4 + e.ph) * 0.05 * (1 + S.storm * 2), wide = 1, nod = 0;
      if (e.st === 'wait') {
        e.cd -= dt; e.scan -= dt; e.mv -= dt;
        if (close && !shelter) { e.st = 'threat'; e.calm = 0; }
        else if (!shelter && e.cd <= 0 && e.scan <= 0) {
          e.scan = 0.35;
          e.prey = findPrey(e, 'mantis', 3.2, 0.8);
          if (e.prey) { e.st = 'stalk'; e.t = 7; }
        } else if (e.mv <= 0 && !shelter) {
          e.mv = rnd(18, 40);
          if (S.pickLand(p.x, p.z, 1, 2.5)) { e.tx = S.ox; e.tz = S.oz; e.st = 'walk'; e.t = 14; }
        }
      } else if (e.st === 'stalk') {
        const q = e.prey;
        e.t -= dt;
        if (preyGone(q) || e.t <= 0) { e.prey = null; e.st = 'wait'; e.cd = rnd(3, 6); }
        else {
          const qp = q.g.position, dx = qp.x - p.x, dz = qp.z - p.z, dq = Math.hypot(dx, dz) || 0.01;
          S.faceTo(e, Math.atan2(dx, dz), dt, 3);
          sway = Math.sin(t * 3 + e.ph) * 0.09;       /* the rocking, leaf-in-the-wind creep */
          arm = -0.2;
          if (dq > 4.5 || Math.abs(qp.y - p.y) > 0.9) { e.prey = null; e.st = 'wait'; e.cd = rnd(3, 6); }
          else if (dq > 0.75) { p.x += (dx / dq) * 0.24 * dt; p.z += (dz / dq) * 0.24 * dt; }
          else { e.st = 'strike'; e.t = 0; e.hit = false; }
        }
      } else if (e.st === 'strike') {
        e.t += dt;
        arm = e.t < 0.09 ? -1.35 * (e.t / 0.09) : -1.35 * Math.max(0, 1 - (e.t - 0.09) / 0.22);
        if (e.t >= 0.09 && !e.hit) {
          e.hit = true;
          const q = e.prey;
          if (!preyGone(q) && Math.hypot(q.g.position.x - p.x, q.g.position.z - p.z) < 1.05) { S.kill(q, true); e.caught = true; }
          else e.caught = false;
          if (S.limit('snap', 0.2)) S.noise(p.x, p.z, 7, 0.06, 3200, 0, 0.05, 'highpass', 0.8);
        }
        if (e.t > 0.31) { e.prey = null; e.st = e.caught ? 'eat' : 'wait'; e.t = e.caught ? 3.5 : 0; e.cd = e.caught ? rnd(20, 40) : rnd(5, 9); }
      } else if (e.st === 'eat') {
        arm = -0.5 + Math.sin(t * 9) * 0.1; nod = 0.25 + Math.sin(t * 9) * 0.12;
        e.t -= dt;
        if (e.t <= 0) e.st = 'wait';
      } else if (e.st === 'threat') {
        /* reared up, arms thrown wide */
        rear = -0.3; arm = -0.95; wide = 1.7; sway = Math.sin(t * 6) * 0.07;
        S.faceTo(e, Math.atan2(S.px - p.x, S.pz - p.z), dt, 4);
        if (!close) { e.calm += dt; if (e.calm > 1.2) e.st = 'wait'; } else e.calm = 0;
      } else {
        /* a slow, rocking walk to a new ambush */
        const dx = e.tx - p.x, dz = e.tz - p.z, d = Math.hypot(dx, dz);
        e.t -= dt;
        sway = Math.sin(t * 4 + e.ph) * 0.08;
        if (d < 0.1 || e.t <= 0 || shelter) e.st = 'wait';
        else { p.x += (dx / d) * 0.18 * dt; p.z += (dz / d) * 0.18 * dt; S.faceTo(e, Math.atan2(dx, dz), dt, 3); }
        if (close) e.st = 'threat';
      }
      e.arm += (arm - e.arm) * Math.min(1, dt * (e.st === 'strike' ? 60 : 9));
      e.rear += (rear - e.rear) * Math.min(1, dt * 6);
      u.claws.rotation.x = e.arm;
      u.claws.scale.x += (wide - u.claws.scale.x) * Math.min(1, dt * 8);
      u.head.rotation.x = nod;
      g.rotation.x = e.rear; g.rotation.z = sway;
      p.y = e.gy = S.groundY(p.x, p.z);
    },
  };

  /* ================================================================ cicada
     Clamped to a tree trunk, head up, droning louder and louder through
     the hot hours. Falls silent as you come near and, nearer still, bursts
     off to another tree. */
  function cicadaPerch(e) {
    const g = e.g, tr = e.tree, r = S.trunkR(tr, e.hgt) + 0.005;
    g.position.set(tr.x + Math.cos(e.ang) * r, e.hgt, tr.z + Math.sin(e.ang) * r);
    g.rotation.set(-HALF_PI, Math.atan2(-Math.cos(e.ang), -Math.sin(e.ang)), 0);
    e.st = 'perch';
  }
  function cicadaAttach(e, tr) {
    e.tree = tr; e.ang = rnd(0, TAU);
    e.hgt = tr.gy + rnd(0.9, Math.max(1.1, Math.min(2.3, tr.h * 0.85)));
  }
  function cicadaWings(u, flying) {
    u.rest.visible = !flying; u.wing.visible = flying;
  }
  function cicadaFly(e) {
    const g = e.g, p = g.position;
    let tr = S.trees.pick(p.x, p.z, 42, e.tree);
    if (!tr && e.tree) tr = e.tree;
    if (tr) {
      cicadaAttach(e, tr);
      const r = S.trunkR(tr, e.hgt) + 0.02;
      e.tx = tr.x + Math.cos(e.ang) * r; e.ty = e.hgt; e.tz = tr.z + Math.sin(e.ang) * r;
    } else {
      e.tree = null;
      const d = Math.hypot(p.x - S.px, p.z - S.pz) || 1;
      e.tx = p.x + ((p.x - S.px) / d) * 9 + rnd(-2, 2); e.tz = p.z + ((p.z - S.pz) / d) * 9 + rnd(-2, 2);
      if (!S.landOk(e.tx, e.tz)) { e.tx = p.x; e.tz = p.z; }
      e.ty = S.groundY(e.tx, e.tz);
    }
    g.rotation.x = 0; g.rotation.z = 0;
    cicadaWings(g.userData, true);
    e.st = 'fly'; e.arc = 0;
    if (S.limit('cicfly', 0.4)) S.noise(p.x, p.z, 14, 0.12, 3400, 2200, 0.55, 'bandpass', 2);
  }
  B.cicada = {
    init(e, o) {
      const p = e.g.position;
      e.pitch = rnd(3500, 4300); e.sn = rnd(0.5, 4); e.si = 0; e.hush = 0;
      const tr = o.tree || (o.admin ? null : S.trees.nearest(p.x, p.z, 2));
      if (tr) { cicadaAttach(e, tr); cicadaPerch(e); }
      else { e.tree = null; e.st = 'ground'; }
    },
    release(e) { cicadaFly(e); e.hush = rnd(6, 10); return 'The cicada whirrs off to a tree'; },
    lift(e) {
      cicadaWings(e.g.userData, false);
      /* the alarm squawk of a cicada in the hand (where its own position means nothing) */
      if (S.limit('cicsq', 0.5)) S.tone(S.px, S.pz, 8, 0.16, e.pitch * 0.8, e.pitch * 0.5, 'sawtooth', 0.45, 0.01, 0.3, 0, 70, 500, 'bandpass', 3000, 2);
    },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position;
      if (e.held) { g.rotation.y = -1.1 + Math.sin(t * 3) * 0.1; return; }
      const d2 = playerD2(p);
      if (e.st === 'fly') {
        e.arc += dt;
        const d = S.steer(e, e.tx, e.ty + Math.max(0, 1.2 - e.arc) * 0.6, e.tz, 5.4, 3.5, dt, 1.4);
        S.faceVel(e, dt, 6);
        g.rotation.z = Math.sin(t * 9 + e.ph) * 0.2;
        S.flap(u.wing, t, 170, e.ph);
        if (d < 0.25 || e.arc > 12) {
          cicadaWings(u, false);
          if (e.tree) cicadaPerch(e);
          else { p.y = e.gy = S.groundY(p.x, p.z); g.rotation.set(0, g.rotation.y, 0); e.st = 'ground'; }
          e.hush = rnd(5, 9);
        }
        return;
      }
      if (d2 < 30) e.hush = rnd(4, 8); else if (e.hush > 0) e.hush -= dt;
      if (d2 < 5.76) { cicadaFly(e); return; }
      if (S.singCicada && e.hush <= 0) {
        /* the song swells in three steps, then breaks off */
        e.sn -= dt;
        if (e.sn <= 0 && S.limit('cicada', 0.32)) {
          const f = e.pitch * (1 + e.si * 0.035);
          S.tone(p.x, p.z, 46, 0.07 + e.si * 0.065, f, f * 1.05, 'sawtooth', 1.35, 0.3, 0.3, 0, 52 + e.si * 9, f * 0.13, 'bandpass', f, 2.4);
          e.sn = 1.12;
          if (++e.si > 2) { e.si = 0; e.sn = rnd(2.5, 6); }
        }
        u.body.scale.z = 1 + Math.sin(t * 64) * 0.025;   /* the abdomen thrums */
      } else { u.body.scale.z = 1; if (e.sn < 0.5) e.sn = rnd(0.5, 2); e.si = 0; }
    },
  };

  /* =============================================================== cricket
     Sits in the grass and sings after dark, faster on warm nights. It stops
     the moment it feels you coming and starts again once you have gone. */
  function cricketHop(e, away) {
    const p = e.g.position;
    let a = rnd(0, TAU);
    if (away) a = Math.atan2(p.x - S.px, p.z - S.pz) + rnd(-0.8, 0.8);
    const d = rnd(0.9, 1.8);
    e.sx = p.x; e.sz = p.z; e.ex = p.x + Math.sin(a) * d; e.ez = p.z + Math.cos(a) * d;
    if (!S.landOk(e.ex, e.ez)) { e.ex = p.x; e.ez = p.z; }
    e.fk = 0; e.fd = rnd(0.32, 0.42); e.fh = rnd(0.35, 0.6); e.st = 'hop';
    e.g.rotation.y = a;
  }
  B.cricket = {
    init(e) {
      e.st = 'sit'; e.ch = rnd(0, 1.5); e.hush = 0; e.pitch = rnd(4300, 4900); e.rub = 0; e.hopT = rnd(15, 40);
    },
    release(e) { cricketHop(e, true); e.hush = rnd(5, 8); return 'The cricket springs away'; },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position, wings = u.wing;
      if (e.held) {
        e.ch -= dt;
        if (e.ch <= 0) { e.ch = rnd(1.5, 3); e.rub = 0.14; }
        if (e.rub > 0) { e.rub -= dt; wings.rotation.x = -0.7; wings.rotation.z = Math.sin(t * 190) * 0.07; } else { wings.rotation.x = 0; wings.rotation.z = 0; }
        g.rotation.y = -1.1 + Math.sin(t * 3) * 0.12;
        return;
      }
      if (e.st === 'hop') {
        e.fk += dt / e.fd;
        const k = Math.min(1, e.fk);
        p.x = e.sx + (e.ex - e.sx) * k; p.z = e.sz + (e.ez - e.sz) * k;
        e.gy = S.groundY(p.x, p.z);
        p.y = e.gy + hopArc(k, e.fh);
        g.rotation.x = (k - 0.5) * 0.9;
        if (k >= 1) { g.rotation.x = 0; e.st = 'sit'; e.hopT = rnd(15, 40); }
        return;
      }
      const d2 = playerD2(p);
      /* footsteps within five metres, or anyone standing right over it */
      if (d2 < 3.2 || (d2 < 25 && S.pspd > 0.8)) e.hush = rnd(3.5, 7); else if (e.hush > 0) e.hush -= dt;
      const singing = S.singCricket && e.hush <= 0;
      wings.rotation.x += ((singing ? -0.72 : 0) - wings.rotation.x) * Math.min(1, dt * 8);
      if (e.rub > 0) { e.rub -= dt; wings.rotation.z = Math.sin(t * 190) * 0.07; } else wings.rotation.z = 0;
      if (singing) {
        e.ch -= dt;
        if (e.ch <= 0 && S.limit('cricket', 0.08)) {
          e.ch = S.chirpGap * rnd(0.85, 1.2);
          e.rub = 0.15;
          for (let i = 0; i < 3; i++) S.tone(p.x, p.z, 26, 0.2, e.pitch, 0, 'triangle', 0.032, 0.004, 0.02, i * 0.046);
        }
      }
      e.hopT -= dt;
      if (d2 < 0.81) cricketHop(e, true);
      else if (e.hopT <= 0 && !S.shelter.cricket) cricketHop(e, false);
    },
  };

  /* ============================================================== mosquito
     A loose cloud dancing over the water's edge at dusk. Now and then one
     peels off to whine round your ear. Harmless. */
  B.mosquito = {
    init(e, o) {
      const p = e.g.position;
      /* join the nearest swarm if there is one, so the cloud stays a cloud */
      let mate = null, bd = 40 * 40;
      for (let i = 0; i < bugs.length; i++) {
        const q = bugs[i];
        if (q.kind !== 'mosquito' || q.dead) continue;
        const d = (q.cx - p.x) * (q.cx - p.x) + (q.cz - p.z) * (q.cz - p.z);
        if (d < bd) { bd = d; mate = q; }
      }
      if (mate) { e.cx = mate.cx; e.cy = mate.cy; e.cz = mate.cz; }
      else { e.cx = p.x; e.cz = p.z; e.cy = (o.wy == null ? e.gy : o.wy) + rnd(1.1, 1.5); }
      e.f1 = rnd(1.6, 3.2); e.f2 = rnd(2.2, 4); e.f3 = rnd(1.6, 3.2); e.p1 = rnd(0, TAU); e.p2 = rnd(0, TAU); e.p3 = rnd(0, TAU);
      e.pitch = rnd(600, 780); e.st = 'swarm'; e.lx = p.x; e.lz = p.z;
      p.set(e.cx, e.cy, e.cz);
    },
    lift(e) { if (S.pest === e) { S.pest = null; S.pestCd = rnd(10, 20); } e.st = 'swarm'; },
    release(e) { e.g.position.y = S.py - 0.2; e.st = 'swarm'; return 'The mosquito whines off'; },
    update(e, dt, t) {
      const g = e.g, p = g.position;
      if (e.held) { g.rotation.y = -1.1 + Math.sin(t * 7) * 0.2; g.rotation.z = Math.sin(t * 31) * 0.08; return; }
      const d2 = playerD2(p), shelter = S.shelter.mosquito;
      if (e.st === 'pester') {
        const a = t * 3.1 + e.p1, r = 0.45 + 0.15 * Math.sin(t * 1.3 + e.p2);
        S.steer(e, S.px + Math.cos(a) * r, S.py + 0.02 + Math.sin(t * 2.1) * 0.12, S.pz + Math.sin(a) * r, 3.2, 8, dt);
        S.faceVel(e, dt, 10);
        e.t -= dt;
        if (e.t <= 0 || !S.play || shelter) { S.pest = null; S.pestCd = rnd(10, 20); e.st = 'swarm'; }
      } else if (e.st === 'rest') {
        if (!shelter) e.st = 'swarm';
      } else {
        let tx = e.cx + Math.sin(t * e.f1 + e.p1) * 0.6, ty = e.cy + Math.sin(t * e.f2 + e.p2) * 0.4, tz = e.cz + Math.cos(t * e.f3 + e.p3) * 0.6;
        if (shelter) { ty = S.groundY(e.cx, e.cz) + 0.12; if (p.y - ty < 0.05 && Math.abs(e.cx - p.x) + Math.abs(e.cz - p.z) < 2) e.st = 'rest'; }
        const dx = tx - p.x, dy = ty - p.y, dz = tz - p.z;
        /* let go, or done pestering, a long way off: it flies back to the swarm */
        if (dx * dx + dy * dy + dz * dz > 4) S.steer(e, tx, ty, tz, 3, 6, dt);
        else { const k = Math.min(1, dt * 5); p.x += dx * k; p.y += dy * k; p.z += dz * k; }
        const mx = p.x - e.lx, mz = p.z - e.lz;
        if (mx * mx + mz * mz > 1e-7) g.rotation.y = Math.atan2(mx, mz);
        e.lx = p.x; e.lz = p.z;
        if (!shelter && !S.pest && S.pestCd <= 0 && d2 < 64 && Math.random() < dt * 0.5) { S.pest = e; e.st = 'pester'; e.t = rnd(4, 7); e.vx = e.vy = e.vz = 0; }
      }
      g.rotation.z = Math.sin(t * 43 + e.ph) * 0.1;
      /* the whine belongs to whichever one is nearest your ear */
      if (d2 < 4) {
        const dy = p.y - S.py, d = Math.sqrt(d2 + dy * dy);
        if (d < S.whineD) { S.whineD = d; S.whineX = p.x; S.whineZ = p.z; S.whineP = e.pitch; }
      }
    },
  };

  /* ================================================================== wasp
     Works the fruit bushes and trees in a hover-and-sidestep search flight.
     It minds its own business: the sting is for the hand that grabs it. */
  function waspTarget(e) {
    const a = rnd(0, TAU), r = rnd(0.5, e.ar);
    e.tx = e.ax + Math.cos(a) * r; e.tz = e.az + Math.sin(a) * r;
    e.ty = S.groundY(e.tx, e.tz) + rnd(e.ah0, e.ah1);
    e.bt = rnd(0.6, 1.6); e.st = 'cruise';
  }
  B.wasp = {
    init(e, o) {
      const p = e.g.position, f = o.plant || null;
      e.ax = f ? f.x : p.x; e.az = f ? f.z : p.z;
      if (f && f.tree) { e.ar = 2.2; e.ah0 = 0.5; e.ah1 = 2.4; } else { e.ar = 1.5; e.ah0 = 0.35; e.ah1 = 1.2; }
      e.plant = f; e.sting = 0; e.stingCd = 0;
      p.y = e.gy + rnd(0.6, 1.2);
      waspTarget(e);
    },
    lift(e) { if (e.stingCd <= 0) e.sting = 1.1; },
    release(e) {
      e.g.position.y = e.gy + 1.3;
      if (!e.plant) { e.ax = e.g.position.x; e.az = e.g.position.z; }
      e.st = 'angry'; e.t = 2.5;
      return 'The wasp zips off';
    },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position;
      if (e.stingCd > 0) e.stingCd -= dt;
      if (e.held) {
        S.flap(u.wing, t, 90, e.ph);
        g.rotation.y = -1.1 + Math.sin(t * 5) * 0.15;
        S.buzzD = 0.5; S.buzzX = S.px; S.buzzZ = S.pz; S.buzzK = 2;
        if (e.sting > 0) {
          u.body.rotation.x = Math.sin(t * 34) * 0.12;    /* the abdomen curls and jabs */
          e.sting -= dt;
          if (e.sting <= 0) {
            u.body.rotation.x = 0;
            e.stingCd = 8;
            if (ctx.hurt) ctx.hurt(1, 'wasp');
            if (ctx.toast) ctx.toast('Ouch! The wasp stings you — you let it go');
            if (S.limit('sting', 0.3)) S.noise(S.px, S.pz, 4, 0.2, 2400, 600, 0.12, 'bandpass', 1);
            e.mute = true;
            if (ctx.drop) ctx.drop();
          }
        }
        return;
      }
      u.body.rotation.x = 0;
      const d2 = playerD2(p), shelter = S.shelter.wasp;
      let flying = true;
      if (e.st === 'cruise') {
        e.bt -= dt;
        const d = S.steer(e, e.tx, e.ty, e.tz, 2.6, 6, dt);
        /* the side-to-side casting of a hunting wasp */
        const side = Math.sin(t * 9 + e.ph) * 0.55 * dt;
        p.x += Math.cos(g.rotation.y) * side; p.z -= Math.sin(g.rotation.y) * side;
        S.faceVel(e, dt, 9);
        if (d < 0.25 || e.bt <= 0) {
          if (shelter || Math.random() < 0.25) {
            /* settle on the bush, or on the ground under a tree */
            const a = rnd(0, TAU), bush = e.plant && !e.plant.tree;
            e.tx = e.ax + Math.cos(a) * (bush ? 0.45 : 0.9); e.tz = e.az + Math.sin(a) * (bush ? 0.45 : 0.9);
            e.ty = S.groundY(e.tx, e.tz) + (bush ? 0.78 : 0.17); e.st = 'land';
          } else waspTarget(e);
        }
      } else if (e.st === 'land') {
        const d = S.steer(e, e.tx, e.ty, e.tz, 1.6, 5, dt, 0.8);
        S.faceVel(e, dt, 8);
        if (d < 0.05) { e.st = 'sit'; e.t = rnd(1.5, 3.5); }
      } else if (e.st === 'sit') {
        flying = false;
        u.wing.scale.y = 0.08;
        u.body.scale.z = 1 + Math.sin(t * 7 + e.ph) * 0.03;
        e.t -= dt;
        if ((e.t <= 0 && !shelter) || d2 < 0.8) { u.body.scale.z = 1; waspTarget(e); }
      } else {
        /* just let go: a furious zigzag away, then back to the fruit */
        const d = Math.sqrt(d2) || 0.01;
        S.steer(e, p.x + ((p.x - S.px) / d) * 4 + Math.sin(t * 14) * 2, e.gy + 1.8, p.z + ((p.z - S.pz) / d) * 4 + Math.cos(t * 11) * 2, 6, 9, dt);
        S.faceVel(e, dt, 12);
        e.t -= dt;
        if (e.t <= 0) waspTarget(e);
      }
      if (flying) {
        S.flap(u.wing, t, 160, e.ph);
        if (p.y < e.gy + 0.14) p.y = e.gy + 0.14;
        offerBuzz(p, d2, e.st === 'angry' ? 2 : 1);
      }
    },
  };

  /* =========================================================== caterpillar
     Loops its way round a berry bush, stops to chew, rears when poked, and
     after a while hangs up as a chrysalis: a butterfly comes out of it. */
  const BUSH_R = 0.72, BUSH_H = 0.46, BUSH_Y = 0.38, STRIDE = 0.1;
  const BUTTERFLY_OF = [2, 0, 4];
  function caterPlace(e) {
    const g = e.g, b = e.bush, c = Math.cos(e.el);
    g.position.set(b.x + Math.cos(e.th) * BUSH_R * c, b.gy + BUSH_Y + BUSH_H * Math.sin(e.el), b.z + Math.sin(e.th) * BUSH_R * c);
    g.rotation.set(0, Math.atan2(-Math.sin(e.th) * e.os, Math.cos(e.th) * e.os), e.os * (HALF_PI - e.el) * 0.7);
  }
  function caterPose(e, u) {
    inchwormPose(e.cyc, POSE);
    const L = models.CATERPILLAR_HALF, a = Math.acos(clamp((2 * L - STRIDE * (POSE.tail - POSE.head)) / (2 * L), 0, 1));
    u.front.rotation.x = a; u.rear.rotation.x = -a;
    u.front.position.y = u.rear.position.y = 0.036 + L * Math.sin(a);
    /* distance the middle of the body has travelled since the walk began */
    return STRIDE * sc.caterpillar * (Math.floor(e.cyc) + (POSE.tail + POSE.head) / 2);
  }
  B.caterpillar = {
    init(e, o) {
      e.bush = o.bush || null;
      if (e.bush) { e.bush.guest = e; e.th = rnd(0, TAU); e.el = rnd(0.7, 1.05); e.os = Math.random() < 0.5 ? -1 : 1; caterPlace(e); }
      else e.dir = rnd(0, TAU);
      e.cyc = rnd(0, 1); e.adv = caterPose(e, e.g.userData); e.life = rnd(70, 150); e.st = 'crawl'; e.t = rnd(4, 9); e.chk = 0; e.calm = 0;
    },
    release(e) {
      if (e.bush && e.bush.guest === e) e.bush.guest = null;
      e.bush = null; e.dir = e.g.rotation.y;
      if (e.st !== 'pupa') { e.st = 'crawl'; e.t = rnd(4, 8); }
      return e.st === 'pupa' ? 'You set the chrysalis down' : 'The caterpillar loops away';
    },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position;
      if (e.st === 'pupa') {
        if (!e.held) {
          g.rotation.z = Math.sin(t * 2 + e.ph) * 0.06;
          e.t -= dt;
          if (e.t <= 0) {
            if (ctx.burst) ctx.burst(p.x, p.y + 0.2, p.z, 0xfff2b0, 5);
            S.spawn('butterfly', p.x, p.z, { y: p.y + 0.16, variant: BUTTERFLY_OF[e.variant % 3], perch: true });
            if (e.bush && e.bush.guest === e) e.bush.guest = null;
            S.remove(e);
          }
        } else g.rotation.y = -1.1;
        return;
      }
      if (e.held) { e.cyc += dt * 1.6; e.adv = caterPose(e, u); g.rotation.y = -1.1 + Math.sin(t * 2) * 0.1; return; }
      const d2 = playerD2(p), shelter = S.shelter.caterpillar;
      if (e.st === 'crawl') {
        e.cyc += dt * 0.85;
        const adv = caterPose(e, u), step = adv - e.adv;
        e.adv = adv;
        if (e.bush) { e.th += (e.os * step) / (BUSH_R * Math.cos(e.el)); caterPlace(e); }
        else {
          e.dir += Math.sin(t * 0.8 + e.ph) * dt * 0.5;
          e.chk -= dt;
          if (e.chk <= 0) { e.chk = 0.7; if (!S.landOk(p.x + Math.sin(e.dir) * 0.5, p.z + Math.cos(e.dir) * 0.5)) e.dir += Math.PI * rnd(0.6, 1.4); }
          p.x += Math.sin(e.dir) * step; p.z += Math.cos(e.dir) * step; p.y = e.gy;
          S.faceTo(e, e.dir, dt, 4); g.rotation.z = 0;
        }
        e.t -= dt;
        if (d2 < 1600) e.life -= dt;
        if (d2 < 0.81) { e.st = 'rear'; e.calm = 0; }
        else if (e.life <= 0 && e.bush && !shelter) {
          /* time to change: hang up under a leaf */
          e.st = 'pupa'; e.t = rnd(18, 30);
          u.front.visible = u.rear.visible = false; u.pupa.visible = true;
        } else if (e.t <= 0 || shelter) { e.st = 'munch'; e.t = rnd(2, 5); e.cyc = Math.floor(e.cyc); e.adv = caterPose(e, u); }
      } else if (e.st === 'munch') {
        u.front.rotation.x = Math.sin(t * 8 + e.ph) * 0.13 + 0.05;
        e.t -= dt;
        if (d2 < 0.81) { e.st = 'rear'; e.calm = 0; }
        else if (e.t <= 0 && !shelter) { e.st = 'crawl'; e.t = rnd(5, 10); }
      } else {
        /* poked: the front half rears up and waves */
        u.front.rotation.x += (-0.75 + Math.sin(t * 7) * 0.12 - u.front.rotation.x) * Math.min(1, dt * 10);
        u.rear.rotation.x *= 1 - Math.min(1, dt * 6);
        u.front.position.y = u.rear.position.y = 0.036;
        if (d2 > 1.4) { e.calm += dt; if (e.calm > 1.2) { e.st = 'crawl'; e.t = rnd(4, 8); e.cyc = Math.floor(e.cyc); e.adv = caterPose(e, u); } } else e.calm = 0;
      }
    },
  };

  return B;
}
