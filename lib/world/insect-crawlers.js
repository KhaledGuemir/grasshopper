/* Spiders and the other small crawlers that are not insects but live in the
 * same grass: two web-and-hunt spiders, a tarantula, a scorpion, a snail, an
 * earthworm, a pill bug, and (the one true insect here) the housefly that
 * the spiders live on.
 *
 * installCrawlers(S, B) adds their behaviours to the table built by
 * insect-behaviors.js. Same contract: update(e, dt, t) allocates nothing.
 */
import { hopArc } from './insect-rules.js';

const TAU = Math.PI * 2;
const HALF_PI = Math.PI / 2;

export function installCrawlers(S, B) {
  const { ctx, models, rnd, clamp, angDiff, bugs, sc, THREE } = S;
  const playerD2 = S.playerD2, findPrey = S.findPrey, preyGone = S.preyGone;
  const QY = new THREE.Quaternion(), QX = new THREE.Quaternion(), QH = new THREE.Quaternion(), QR = new THREE.Quaternion();
  const AX = new THREE.Vector3(1, 0, 0), AY = new THREE.Vector3(0, 1, 0), AV = new THREE.Vector3();
  QX.setFromAxisAngle(AX, HALF_PI);

  /* Picked up when it should not be: a moment of struggling in the hand,
     then one heart of damage and it is dropped. `verb` is 'stings' or
     'bites'. Never called for anything that is not being held. */
  function grabTick(e, dt, t, name, verb) {
    if (!(e.sting > 0)) return false;
    e.sting -= dt;
    if (e.sting > 0) return false;
    e.stingCd = 8;
    if (ctx.hurt) ctx.hurt(1, name);
    if (ctx.toast) ctx.toast('Ouch! The ' + name + ' ' + verb + ' you — you drop it');
    if (S.limit('sting', 0.3)) S.noise(S.px, S.pz, 4, 0.2, 2400, 600, 0.12, 'bandpass', 1);
    e.mute = true;
    if (ctx.drop) ctx.drop();
    return true;
  }
  S.grabTick = grabTick;

  /* ============================================================ orb-weaver
     Hangs head-down at the hub of a web strung between two trees. Anything
     small that blunders into the silk is held there; the spider runs out
     along the threads, wraps it and carries on waiting. Come too close and
     it drops to the ground on a dragline. */
  function webFor(e, x, z, tree) {
    const a = tree || S.trees.nearest(x, z, 6), b = a ? S.trees.nearest(a.x, a.z, 8.5, a) : null;
    const r = rnd(0.5, 0.65);
    let mx = x, mz = z, ux = 1, uz = 0, halfA = rnd(0.95, 1.3), halfB = rnd(0.95, 1.3), stakeA = true, stakeB = true;
    if (a && b) {
      /* strung between two trunks */
      const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz) || 1;
      mx = (a.x + b.x) / 2; mz = (a.z + b.z) / 2; ux = dx / d; uz = dz / d;
      halfA = Math.max(0.8, d / 2 - a.r0 * 0.9); halfB = Math.max(0.8, d / 2 - b.r0 * 0.9); stakeA = stakeB = false;
    } else {
      const ang = rnd(0, TAU);
      ux = Math.cos(ang); uz = Math.sin(ang);
      if (a) {
        /* one side on a trunk, the other pegged to the grass */
        halfA = r + rnd(0.3, 0.6); stakeA = false;
        mx = a.x + ux * (a.r0 * 0.9 + halfA); mz = a.z + uz * (a.r0 * 0.9 + halfA);
      }
    }
    const gy = S.groundY(mx, mz), y = gy + rnd(1.15, 1.55);
    const g = models.buildWeb(r, halfA, halfB, y - gy, stakeA, stakeB);
    g.position.set(mx, y, mz);
    g.rotation.y = -Math.atan2(uz, ux);
    const thread = models.buildThread();
    thread.visible = false;
    g.add(thread);
    S.scene.add(g);
    e.web = { g, thread, x: mx, y, z: mz, r, ux, uz, nx: -uz, nz: ux, gy };
    e.gy = gy;
  }
  /* put the spider at web coordinates (u along the web, v up), head turned to `h` */
  function onWeb(e, u, v, h) {
    const w = e.web, g = e.g;
    g.position.set(w.x + w.ux * u + w.nx * 0.012, w.y + v, w.z + w.uz * u + w.nz * 0.012);
    g.quaternion.copy(QY.setFromAxisAngle(AY, Math.atan2(w.nx, w.nz))).multiply(QX).multiply(QH.setFromAxisAngle(AY, h));
  }
  function webSnare(e) {
    /* is anything edible in the silk? returns it and pins it there */
    const w = e.web, tab = S.eats.orbweaver;
    for (let pass = 0; pass < 3; pass++) {
      const list = pass === 0 ? bugs : pass === 1 ? S.legacy.bee : S.legacy.butterfly;
      for (let i = 0; i < list.length; i++) {
        const q = list[i];
        if (!tab[q.kind] || q.held || q.dead || q.hid || q.snare) continue;
        const p = q.g.position, dx = p.x - w.x, dy = p.y - w.y, dz = p.z - w.z;
        const pn = dx * w.nx + dz * w.nz;
        if (pn > 0.6 || pn < -0.6) continue;
        const pu = dx * w.ux + dz * w.uz, lim = w.r + 0.3;
        if (pu * pu + dy * dy > lim * lim) continue;
        const k = Math.min(1, (w.r * 0.85) / (Math.hypot(pu, dy) || 1e-3));
        e.pu = pu * k; e.pv = dy * k;
        q.snare = e; q.snx = w.x + w.ux * e.pu; q.sny = w.y + e.pv; q.snz = w.z + w.uz * e.pu;
        return q;
      }
    }
    return null;
  }
  B.orbweaver = {
    init(e, o) {
      webFor(e, e.g.position.x, e.g.position.z, o.tree || null);
      e.u = 0; e.v = 0; e.h = 0; e.st = 'hub'; e.cd = rnd(3, 8); e.scan = rnd(0, 0.3); e.prey = null; e.dr = 0; e.calm = 0; e.w = 0;
      onWeb(e, 0, 0, 0);
    },
    lift(e) { if (e.prey) { S.unsnare(e.prey); e.prey = null; } if (e.web) e.web.thread.visible = false; },
    release(e) {
      /* set down on the ground: it walks back under its web and climbs up */
      e.st = 'walk'; e.dr = 0;
      return 'The spider scuttles back to its web';
    },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position, w = e.web;
      if (e.held) { e.w += dt * 14; S.gait(u.legs, e.w, 0.03, 0.012); g.rotation.y = -1.1 + Math.sin(t * 2) * 0.12; return; }
      if (!w) return;
      const d2 = playerD2(p), shelter = S.shelter.orbweaver;
      S.legLod(u, p);
      let moving = false;
      if (e.st === 'hub') {
        /* dead still, with the odd pluck at the threads */
        e.cd -= dt; e.scan -= dt;
        const tu = shelter ? w.r * 0.55 : 0, tv = shelter ? w.r * 0.6 : 0;
        e.u += (tu - e.u) * Math.min(1, dt * 1.5); e.v += (tv - e.v) * Math.min(1, dt * 1.5);
        onWeb(e, e.u, e.v, 0);
        if (d2 < 1.7) { e.st = 'drop'; w.thread.visible = true; }
        else if (!shelter && e.cd <= 0 && e.scan <= 0) {
          e.scan = 0.3;
          e.prey = webSnare(e);
          if (e.prey) e.st = 'rush';
        }
      } else if (e.st === 'rush' || e.st === 'back') {
        const q = e.prey, tu = e.st === 'rush' ? e.pu : 0, tv = e.st === 'rush' ? e.pv : 0;
        if (e.st === 'rush' && (preyGone(q) || q.snare !== e)) { if (q && q.snare === e) S.unsnare(q); e.prey = null; e.st = 'back'; }
        const du = tu - e.u, dv = tv - e.v, d = Math.hypot(du, dv), sp = e.st === 'rush' ? 1.5 : 0.7;
        moving = true;
        if (d > 0.07) { e.u += (du / d) * Math.min(d, sp * dt); e.v += (dv / d) * Math.min(d, sp * dt); e.h = Math.atan2(du, -dv); }
        else if (e.st === 'rush') { e.st = 'wrap'; e.t = 1.4; }
        else { e.st = 'hub'; e.cd = rnd(10, 24); e.h = 0; }
        onWeb(e, e.u, e.v, e.h);
      } else if (e.st === 'wrap') {
        /* turning the catch in its legs while the silk goes on */
        const q = e.prey;
        moving = true;
        e.t -= dt;
        if (preyGone(q)) { e.prey = null; e.st = 'back'; }
        else {
          q.g.rotation.x += dt * 15;
          if (e.t <= 0) { q.snare = null; S.kill(q, true); e.prey = null; e.st = 'back'; }
        }
        onWeb(e, e.u, e.v, e.h);
      } else if (e.st === 'drop' || e.st === 'ground' || e.st === 'climb') {
        const bottom = w.y - w.gy - 0.06;
        if (e.st === 'drop') { e.dr = Math.min(bottom, e.dr + dt * 1.8); if (e.dr >= bottom) { e.st = 'ground'; e.calm = 0; } }
        else if (e.st === 'ground') { if (d2 > 7) { e.calm += dt; if (e.calm > 2) e.st = 'climb'; } else e.calm = 0; }
        else { moving = true; e.dr = Math.max(0, e.dr - dt * 0.55); if (e.dr <= 0) { e.st = 'hub'; w.thread.visible = false; e.cd = rnd(4, 9); } }
        /* hanging on the dragline, legs drawn in, turning slowly */
        g.position.set(w.x + w.ux * e.u, w.y + e.v - e.dr, w.z + w.uz * e.u);
        g.quaternion.copy(QY.setFromAxisAngle(AY, Math.sin(t * 1.3 + e.ph) * 0.8)).multiply(QX);
        w.thread.position.set(e.u, e.v, 0.012);
        w.thread.scale.y = -Math.max(0.01, e.dr);
      } else {
        /* on the ground, walking home */
        const tx = w.x + w.ux * e.u, tz = w.z + w.uz * e.u, dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
        moving = true;
        g.rotation.set(0, g.rotation.y, 0);
        if (d > 0.12) { p.x += (dx / d) * 0.55 * dt; p.z += (dz / d) * 0.55 * dt; p.y = S.groundY(p.x, p.z); S.faceTo(e, Math.atan2(dx, dz), dt, 8); }
        else { e.dr = w.y + e.v - w.gy - 0.06; e.st = 'climb'; w.thread.visible = true; }
      }
      if (moving) e.w += dt * (e.st === 'rush' ? 30 : 16);
      S.gait(u.legs, e.w, moving ? 0.035 : Math.sin(t * 0.9 + e.ph) > 0.96 ? 0.012 : 0, 0.012);
    },
  };

  /* ========================================================== jumping spider
     A hunter with eyes instead of a web. It moves in short, exact hops,
     and it watches you: come within a few metres and it turns, in quick
     little snaps, to keep its big front eyes on you. */
  function spiderHop(e, x, z, high) {
    const p = e.g.position;
    e.sx = p.x; e.sz = p.z; e.ex = x; e.ez = z;
    if (!S.landOk(x, z)) { e.ex = p.x; e.ez = p.z; }
    const d = Math.hypot(e.ex - e.sx, e.ez - e.sz);
    e.fk = 0; e.fd = 0.16 + d * 0.22; e.fh = (high || 0.08) + d * 0.22; e.st = 'hop';
    if (d > 0.01) e.g.rotation.y = e.yaw = Math.atan2(e.ex - e.sx, e.ez - e.sz);
  }
  B.jumpspider = {
    init(e) {
      e.st = 'idle'; e.t = rnd(0.5, 2); e.cd = rnd(5, 12); e.yaw = e.g.rotation.y; e.yt = 0; e.prey = null; e.w = 0; e.scan = 0;
    },
    release(e) { e.hx = e.g.position.x; e.hz = e.g.position.z; e.st = 'idle'; e.t = 0.4; e.yaw = e.g.rotation.y; return 'The jumping spider hops off'; },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position;
      if (e.held) { e.w += dt * 12; S.gait(u.legs, e.w, 0.02, 0.01); g.rotation.y = -1.1 + Math.round(Math.sin(t * 1.5) * 2) * 0.35; return; }
      if (e.st === 'hop') {
        e.fk += dt / e.fd;
        const k = Math.min(1, e.fk);
        p.x = e.sx + (e.ex - e.sx) * k; p.z = e.sz + (e.ez - e.sz) * k;
        e.gy = S.groundY(p.x, p.z);
        p.y = e.gy + hopArc(k, e.fh);
        S.gait(u.legs, 1.2, 0.03, 0.02);               /* legs gathered in flight */
        if (k >= 1) {
          e.st = 'idle'; e.t = rnd(0.4, 1.8);
          const q = e.prey;
          if (q) {
            if (!preyGone(q) && Math.hypot(q.g.position.x - p.x, q.g.position.z - p.z) < 0.22) { S.kill(q, true); e.t = 3; e.cd = rnd(14, 28); }
            else e.cd = rnd(3, 6);
            e.prey = null;
          }
        }
        return;
      }
      const d2 = playerD2(p), shelter = S.shelter.jumpspider;
      S.legLod(u, p);
      e.t -= dt; e.cd -= dt; e.yt -= dt; e.scan -= dt;
      let shuffle = false;
      if (d2 < 0.64 && !shelter) {
        /* too close: one long hop straight away from you */
        const d = Math.sqrt(d2) || 0.01, far = rnd(0.6, 0.9);
        spiderHop(e, p.x + ((p.x - S.px) / d) * far, p.z + ((p.z - S.pz) / d) * far, 0.14);
        return;
      }
      if (d2 < 16) {
        /* watching you: the body turns in quick steps, never smoothly */
        if (e.yt <= 0) { e.yt = rnd(0.18, 0.4); e.yaw = Math.atan2(S.px - p.x, S.pz - p.z); }
      } else if (e.yt <= 0) { e.yt = rnd(0.8, 2.5); e.yaw = g.rotation.y + rnd(-1.2, 1.2); }
      const turn = angDiff(g.rotation.y, e.yaw);
      if (turn > 0.02 || turn < -0.02) { g.rotation.y += turn * Math.min(1, dt * 22); shuffle = true; }
      if (!shelter && e.cd <= 0 && e.scan <= 0 && d2 > 4) {
        e.scan = 0.4;
        const q = findPrey(e, 'jumpspider', 1.7, 0.25);
        if (q) { e.prey = q; spiderHop(e, q.g.position.x, q.g.position.z, 0.12); return; }
      }
      if (e.t <= 0 && !shelter) {
        /* a short, exact hop; it stays around its own stone */
        let a = g.rotation.y + rnd(-0.9, 0.9);
        if (Math.hypot(p.x - e.hx, p.z - e.hz) > 4 && !e.adminRoam) a = Math.atan2(e.hx - p.x, e.hz - p.z) + rnd(-0.4, 0.4);
        const d = rnd(0.2, 0.55);
        spiderHop(e, p.x + Math.sin(a) * d, p.z + Math.cos(a) * d, 0.07);
        return;
      }
      if (shuffle) e.w += dt * 30;
      S.gait(u.legs, e.w, shuffle ? 0.018 : 0, 0.008);
      p.y = e.gy;
    },
  };

  /* ====================================================== tarantula, scorpion
     The two heavy night walkers of the dry country share a body plan: slow
     alternating-tetrapod steps, long stillnesses, a threat display when
     something big comes close, and a hand that grabs them gets hurt. */
  function heavyWalk(e, dt, t, speed, kind) {
    const g = e.g, u = g.userData, p = g.position;
    e.t -= dt;
    if (e.st === 'walk') {
      e.w += dt * (speed * 34);
      S.gait(u.legs, e.w, 0.035, 0.016);
      e.chk -= dt;
      if (e.chk <= 0) {
        e.chk = 0.6;
        const ax = p.x + Math.sin(e.dir) * 0.8, az = p.z + Math.cos(e.dir) * 0.8;
        if (!S.landOk(ax, az) || (!e.adminRoam && S.lives(kind, p.x, p.z) && !S.lives(kind, ax, az))) e.dir += rnd(1.6, 2.8);
      }
      p.x += Math.sin(e.dir) * speed * dt; p.z += Math.cos(e.dir) * speed * dt;
      S.faceTo(e, e.dir, dt, 3);
      if (e.t <= 0 || S.shelter[kind]) { e.st = 'pause'; e.t = rnd(2, 7); }
    } else if (e.st === 'chase') {
      const q = e.prey;
      if (preyGone(q) || e.t <= 0) { e.prey = null; e.st = 'pause'; e.t = rnd(1, 3); e.cd = rnd(8, 14); }
      else {
        const qp = q.g.position, dx = qp.x - p.x, dz = qp.z - p.z, d = Math.hypot(dx, dz) || 0.01;
        e.w += dt * 30;
        S.gait(u.legs, e.w, 0.04, 0.018);
        p.x += (dx / d) * speed * 3.5 * dt; p.z += (dz / d) * speed * 3.5 * dt;
        S.faceTo(e, Math.atan2(dx, dz), dt, 8);
        if (d < 0.2 && qp.y - p.y < 0.3) { S.kill(q, true); e.prey = null; e.st = 'pause'; e.t = rnd(4, 7); e.cd = rnd(30, 60); }
      }
    } else {
      e.cd -= dt;
      if (e.t <= 0 && !S.shelter[kind]) { e.st = 'walk'; e.t = rnd(4, 10); e.dir += rnd(-1.3, 1.3); }
      else if (e.cd <= 0 && !S.shelter[kind]) {
        e.cd = 1.5;
        e.prey = findPrey(e, kind, 2.4, 0.4);
        if (e.prey) { e.st = 'chase'; e.t = 5; }
      }
    }
    p.y = e.gy = S.groundY(p.x, p.z);
  }
  B.tarantula = {
    init(e) { e.dir = rnd(0, TAU); e.st = 'pause'; e.t = rnd(1, 4); e.w = 0; e.chk = 0; e.cd = rnd(6, 14); e.rear = 0; e.calm = 0; e.sting = 0; e.stingCd = 0; e.prey = null; },
    lift(e) { if (!(e.stingCd > 0)) e.sting = 1.2; },
    release(e) { e.st = 'pause'; e.t = 1.5; e.rear = 0; return 'The tarantula stalks off'; },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position;
      if (e.stingCd > 0) e.stingCd -= dt;
      if (e.held) {
        e.w += dt * (e.sting > 0 ? 22 : 7);
        S.gait(u.legs, e.w, 0.04, 0.02);
        g.rotation.y = -1.1 + Math.sin(t * 2) * 0.12;
        grabTick(e, dt, t, 'tarantula', 'bites');
        return;
      }
      const d2 = playerD2(p);
      S.legLod(u, p);
      if (d2 < 2.9 && e.st !== 'threat') { e.st = 'threat'; e.calm = 0; if (S.limit('hiss', 0.5)) S.noise(p.x, p.z, 6, 0.1, 1900, 1100, 0.4, 'bandpass', 1.2); }
      if (e.st === 'threat') {
        /* reared back, front legs and fangs raised */
        e.rear += (1 - e.rear) * Math.min(1, dt * 7);
        S.faceTo(e, Math.atan2(S.px - p.x, S.pz - p.z), dt, 4);
        S.gait(u.legs, t * 9, 0.008, 0.02);
        if (d2 > 6) { e.calm += dt; if (e.calm > 1.5) { e.st = 'pause'; e.t = rnd(1, 3); } } else e.calm = 0;
      } else { e.rear += (0 - e.rear) * Math.min(1, dt * 4); heavyWalk(e, dt, t, 0.24, 'tarantula'); }
      g.rotation.x = -0.6 * e.rear;
      p.y = e.gy + e.rear * 0.06;
    },
  };
  B.scorpion = {
    init(e) { e.dir = rnd(0, TAU); e.st = 'pause'; e.t = rnd(1, 4); e.w = 0; e.chk = 0; e.cd = rnd(6, 14); e.rear = 0; e.calm = 0; e.sting = 0; e.stingCd = 0; e.prey = null; },
    lift(e) { if (!(e.stingCd > 0)) e.sting = 1.1; },
    release(e) { e.st = 'pause'; e.t = 1.5; e.rear = 0; return 'The scorpion scuttles away'; },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position, tail = u.tail2;
      if (e.stingCd > 0) e.stingCd -= dt;
      if (e.held) {
        e.w += dt * 16;
        S.gait(u.legs, e.w, 0.025, 0.012);
        tail.rotation.x = e.sting > 0 ? 0.55 + Math.sin(t * 30) * 0.2 : Math.sin(t * 3) * 0.15;   /* the tail whips forward */
        g.rotation.y = -1.1 + Math.sin(t * 2) * 0.12;
        grabTick(e, dt, t, 'scorpion', 'stings');
        return;
      }
      const d2 = playerD2(p), shelter = S.shelter.scorpion;
      S.legLod(u, p);
      if (d2 < 2.25 && e.st !== 'threat' && !shelter) { e.st = 'threat'; e.calm = 0; }
      let arch = shelter ? -0.7 : Math.sin(t * 1.2 + e.ph) * 0.06;
      if (e.st === 'threat') {
        /* claws up, sting cocked over its head, backing away while it faces you */
        const d = Math.sqrt(d2) || 0.01;
        arch = 0.45 + Math.sin(t * 9) * 0.06;
        e.rear += (1 - e.rear) * Math.min(1, dt * 7);
        S.faceTo(e, Math.atan2(S.px - p.x, S.pz - p.z), dt, 5);
        if (d < 1.2 && S.landOk(p.x + ((p.x - S.px) / d) * 0.3, p.z + ((p.z - S.pz) / d) * 0.3)) {
          p.x += ((p.x - S.px) / d) * 0.35 * dt; p.z += ((p.z - S.pz) / d) * 0.35 * dt;
          e.w += dt * 24; S.gait(u.legs, e.w, 0.03, 0.012);
        }
        if (d2 > 5) { e.calm += dt; if (e.calm > 1.5) { e.st = 'pause'; e.t = rnd(1, 3); } } else e.calm = 0;
        p.y = e.gy = S.groundY(p.x, p.z);
      } else { e.rear += (0 - e.rear) * Math.min(1, dt * 4); heavyWalk(e, dt, t, 0.3, 'scorpion'); }
      tail.rotation.x += (arch - tail.rotation.x) * Math.min(1, dt * 8);
      g.rotation.x = -0.22 * e.rear;
    },
  };

  /* ================================================================= snail
     Out at night, at dawn and whenever the ground is wet. Glides so slowly
     you have to watch for it, and vanishes into its shell at a touch or a
     heavy footstep. */
  B.snail = {
    init(e) { e.dir = rnd(0, TAU); e.g.rotation.y = e.dir; e.st = 'glide'; e.t = rnd(6, 14); e.in = 0; e.calm = 0; e.chk = 0; },
    lift(e) { e.st = 'shut'; e.calm = 0; },
    release(e) { e.st = 'shut'; e.calm = 0; e.dir = e.g.rotation.y; return 'You set the snail down'; },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position, slug = u.slug;
      let want = 0;
      if (e.held) { want = 1; e.calm += dt; if (e.calm > 4) want = 0.35 + Math.sin(t * 1.5) * 0.2; g.rotation.y = -1.1; }
      else {
        const d2 = playerD2(p), shelter = S.shelter.snail;
        if (d2 < 0.5 || (d2 < 2.6 && S.pspd > 2.2)) { e.st = 'shut'; e.calm = 0; }
        if (e.st === 'shut' || shelter) {
          want = 1;
          e.calm += dt;
          if (e.calm > 4 && !shelter && d2 > 1.2) { e.st = 'glide'; e.t = rnd(6, 14); }
        } else {
          /* the foot ripples; the whole animal covers a few centimetres a second */
          e.dir += Math.sin(t * 0.3 + e.ph) * dt * 0.25;
          e.chk -= dt;
          if (e.chk <= 0) { e.chk = 1; if (!S.landOk(p.x + Math.sin(e.dir) * 0.4, p.z + Math.cos(e.dir) * 0.4)) e.dir += Math.PI * rnd(0.6, 1.4); }
          const v = 0.035 * (1 - e.in);
          p.x += Math.sin(e.dir) * v * dt; p.z += Math.cos(e.dir) * v * dt;
          S.faceTo(e, e.dir, dt, 1.5);
          u.shell.rotation.z = Math.sin(t * 1.1 + e.ph) * 0.05;
        }
        p.y = e.gy;
      }
      e.in += (want - e.in) * Math.min(1, dt * (want > e.in ? 9 : 1.2));   /* in fast, out slowly */
      slug.scale.set(1 - e.in * 0.45, 1 - e.in * 0.55, (1 - e.in * 0.72) * (1 + Math.sin(t * 2.2 + e.ph) * 0.035 * (1 - e.in)));
      u.shell.rotation.x = e.in * 0.3;
      u.shell.position.y = -e.in * 0.03;
    },
  };

  /* ============================================================= earthworm
     Rain floods the burrows and brings the worms up onto the grass, where
     the birds are waiting. Stretch, anchor, pull; and straight back down the
     hole when the ground shakes. */
  B.earthworm = {
    init(e, o) {
      e.dir = rnd(0, TAU); e.g.rotation.y = e.dir; e.st = 'rise'; e.dep = 1; e.cyc = rnd(0, TAU); e.calm = 0; e.chk = 0;
      if (o.admin) { e.st = 'crawl'; e.dep = 0; }   /* asked for by hand: already above ground, whatever the weather */
    },
    lift(e) { e.hid = false; e.g.visible = true; e.dep = 0; },
    release(e) { e.st = 'crawl'; e.dep = 0; e.dir = e.g.rotation.y; return 'The worm wriggles off'; },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position;
      if (e.held) {
        /* a slow, helpless writhe */
        u.front.rotation.y = Math.sin(t * 5) * 0.6; u.rear.rotation.y = Math.sin(t * 5 + 1.6) * 0.6;
        u.front.rotation.x = Math.sin(t * 3.1) * 0.3; u.rear.rotation.x = Math.cos(t * 3.1) * 0.3;
        g.rotation.y = -1.1;
        return;
      }
      const d2 = playerD2(p), shelter = S.shelter.earthworm && !e.adminSpawned, scared = d2 < 0.81;
      if ((scared || shelter) && e.st !== 'down') { e.st = 'down'; e.calm = 0; }
      if (e.st === 'down') {
        e.dep = Math.min(1, e.dep + dt * 2.2);
        if (e.dep >= 1) {
          e.hid = true; g.visible = false;
          if (!scared && !shelter) { e.calm += dt; if (e.calm > 4) { e.st = 'rise'; e.hid = false; g.visible = true; } } else e.calm = 0;
        }
      } else if (e.st === 'rise') {
        e.dep = Math.max(0, e.dep - dt * 0.5);
        if (e.dep <= 0) e.st = 'crawl';
      } else {
        e.cyc += dt * 3.2;
        const s = Math.sin(e.cyc);
        /* the front reaches while the back holds, then the back is drawn up */
        u.front.scale.z = 1 + Math.max(0, s) * 0.3; u.rear.scale.z = 1 + Math.max(0, -s) * 0.3;
        u.front.rotation.y = Math.sin(e.cyc * 0.5 + e.ph) * 0.3; u.rear.rotation.y = -Math.sin(e.cyc * 0.5 + e.ph - 1) * 0.3;
        e.dir += Math.sin(t * 0.5 + e.ph) * dt * 0.4;
        e.chk -= dt;
        if (e.chk <= 0) { e.chk = 0.8; if (!S.landOk(p.x + Math.sin(e.dir) * 0.4, p.z + Math.cos(e.dir) * 0.4)) e.dir += Math.PI * rnd(0.6, 1.4); }
        const v = 0.05 * Math.max(0, Math.cos(e.cyc));
        p.x += Math.sin(e.dir) * v * dt; p.z += Math.cos(e.dir) * v * dt;
        S.faceTo(e, e.dir, dt, 2);
      }
      u.front.rotation.x = 0; u.rear.rotation.x = 0;
      g.rotation.x = e.dep * 0.9;                       /* nose first into the hole */
      p.y = e.gy - e.dep * 0.09;
    },
  };

  /* ============================================================== pill bug
     Trundles through the leaf litter under the trees. Its one trick is a
     good one: anything alarming, and it is a perfect armoured ball. */
  function pillRoll(u, on) {
    u.walk.visible = !on; u.ball.visible = on;
  }
  B.pillbug = {
    init(e, o) {
      if (o.tree) { e.hx = o.tree.x; e.hz = o.tree.z; }
      e.dir = rnd(0, TAU); e.st = 'walk'; e.t = rnd(3, 8); e.calm = 0; e.chk = 0; e.rv = 0; e.rx = 0; e.rz = 0;
    },
    lift(e) { e.st = 'ball'; e.calm = 0; pillRoll(e.g.userData, true); },
    release(e) { e.st = 'ball'; e.calm = 0; e.rv = 0; pillRoll(e.g.userData, true); return 'The pill bug stays rolled up'; },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position;
      if (e.held) {
        e.calm += dt;
        if (e.calm > 3.5) { pillRoll(u, false); g.rotation.z = Math.sin(t * 12) * 0.08; } else u.ball.rotation.y += dt * 0.6;
        g.rotation.y = -1.1 + Math.sin(t * 2) * 0.1;
        return;
      }
      const d2 = playerD2(p), shelter = S.shelter.pillbug;
      if (d2 < 1.1 && e.st !== 'ball') {
        e.st = 'ball'; e.calm = 0; pillRoll(u, true);
        /* kicked by a running foot, the ball trundles a little way */
        const d = Math.sqrt(d2) || 0.01;
        e.rv = S.pspd > 2 ? Math.min(1.2, S.pspd * 0.22) : 0; e.rx = (p.x - S.px) / d; e.rz = (p.z - S.pz) / d;
      }
      if (e.st === 'ball') {
        if (e.rv > 0.02) {
          const nx = p.x + e.rx * e.rv * dt, nz = p.z + e.rz * e.rv * dt;
          if (S.landOk(nx, nz)) { p.x = nx; p.z = nz; }
          AV.set(e.rz, 0, -e.rx);
          u.ball.quaternion.premultiply(QR.setFromAxisAngle(AV, (e.rv * dt) / (0.052 * sc.pillbug)));
          e.rv *= 1 - Math.min(1, dt * 1.6);
        }
        if (d2 > 2) { e.calm += dt; if (e.calm > 2.5 && !shelter) { e.st = 'walk'; e.t = rnd(3, 8); pillRoll(u, false); } } else e.calm = 0;
      } else if (e.st === 'walk') {
        e.dir += Math.sin(t * 0.9 + e.ph) * dt * 0.8;
        e.chk -= dt;
        if (e.chk <= 0) {
          e.chk = 0.7;
          if (!S.landOk(p.x + Math.sin(e.dir) * 0.4, p.z + Math.cos(e.dir) * 0.4) || (Math.hypot(p.x - e.hx, p.z - e.hz) > 6 && !e.adminRoam)) e.dir = Math.atan2(e.hx - p.x, e.hz - p.z) + rnd(-0.6, 0.6);
        }
        p.x += Math.sin(e.dir) * 0.09 * dt; p.z += Math.cos(e.dir) * 0.09 * dt;
        S.faceTo(e, e.dir, dt, 4);
        g.rotation.z = Math.sin(t * 20 + e.ph) * 0.05;       /* fourteen legs make it shimmy */
        e.t -= dt;
        if (e.t <= 0 || shelter) { e.st = 'pause'; e.t = rnd(1.5, 5); g.rotation.z = 0; }
      } else { e.t -= dt; if (e.t <= 0 && !shelter) { e.st = 'walk'; e.t = rnd(3, 8); } }
      p.y = e.gy = S.groundY(p.x, p.z);
    },
  };

  /* ============================================================== housefly
     Where there are cattle, dung or meat there are flies: darting round in
     quick erratic loops, landing to rub their legs together, off again the
     instant anything moves. */
  function flyHost(e) {
    /* something worth circling: cattle, a piece of meat or a dung beetle's ball */
    const p = e.g.position;
    e.host = S.pickHost(p.x, p.z, 50);
    e.hh = e.host && e.host.cow ? 1.5 : e.host && e.host.rad ? 1.0 : 0.25;   /* how tall the host is */
  }
  function flyTarget(e) {
    const a = rnd(0, TAU), r = rnd(0.3, e.host && e.host.cow ? 1.6 : 1.0);
    e.ox = Math.cos(a) * r; e.oz = Math.sin(a) * r; e.oy = rnd(0.15, e.hh + 0.5);
    e.bt = rnd(0.25, 0.8); e.st = 'buzz';
  }
  B.housefly = {
    init(e, o) {
      e.host = o.host || null; e.hh = e.host && e.host.cow ? 1.5 : e.host && e.host.rad ? 1.0 : 0.25; e.find = 0; e.rub = 0;
      e.g.position.y = e.gy + rnd(0.4, 1.2);
      flyTarget(e);
    },
    release(e) { e.g.position.y = e.gy + 1.3; e.hx = e.g.position.x; e.hz = e.g.position.z; flyTarget(e); return 'The fly buzzes off'; },
    update(e, dt, t) {
      const g = e.g, u = g.userData, p = g.position;
      if (e.held) { S.flap(u.wing, t, 120, e.ph); g.rotation.y = -1.1 + Math.sin(t * 9) * 0.2; return; }
      const d2 = playerD2(p), shelter = S.shelter.housefly, h = e.host;
      if (h && (h.dead || h.held || !h.g.parent)) e.host = null;
      e.find -= dt;
      if (!e.host && e.find <= 0) { e.find = 3; flyHost(e); }
      const cx = e.host ? e.host.g.position.x : e.hx, cz = e.host ? e.host.g.position.z : e.hz;
      if (e.st === 'buzz') {
        e.bt -= dt;
        const gy = S.groundY(cx, cz);
        const d = S.steer(e, cx + e.ox, gy + e.oy, cz + e.oz, 3.4, 9, dt);
        S.faceVel(e, dt, 14);
        g.rotation.z = Math.sin(t * 17 + e.ph) * 0.25;
        S.flap(u.wing, t, 190, e.ph);
        if (d < 0.2 || e.bt <= 0) {
          if (shelter || Math.random() < 0.3) { e.st = 'land'; e.ox = rnd(-0.5, 0.5); e.oz = rnd(-0.5, 0.5); e.oy = e.host && e.host.cow && Math.random() < 0.6 ? 1.78 : 0.07 * sc.housefly; }
          else flyTarget(e);
        }
        if (d2 < 12) { const dd = Math.sqrt(d2); if (dd < S.buzzD) { S.buzzD = dd; S.buzzX = p.x; S.buzzZ = p.z; S.buzzK = 3; } }
      } else if (e.st === 'land') {
        const gy = S.groundY(cx, cz), d = S.steer(e, cx + e.ox, gy + e.oy, cz + e.oz, 1.8, 7, dt, 0.6);
        S.faceVel(e, dt, 10);
        S.flap(u.wing, t, 190, e.ph);
        if (d < 0.05) { e.st = 'sit'; e.t = rnd(1.5, 4.5); g.rotation.z = 0; }
      } else {
        /* sitting: wings folded back, rubbing its front legs */
        u.wing.scale.y = 0.07;
        g.rotation.x = Math.sin(t * 16 + e.ph) > 0.2 ? Math.sin(t * 30) * 0.06 : 0;
        if (e.host) { const gy = S.groundY(cx, cz); p.x = cx + e.ox; p.z = cz + e.oz; p.y = gy + e.oy; }
        e.t -= dt;
        if ((e.t <= 0 && !shelter) || d2 < 1.5) { g.rotation.x = 0; flyTarget(e); }
      }
    },
  };
}
