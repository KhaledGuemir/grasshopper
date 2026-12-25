/* Walking on the mountains and in the caves: everything the game needs to turn
 * the questions lib/world/mountains.js answers into movement. No three.js, no
 * DOM, no globals, no randomness; nothing here allocates once it is running.
 *
 *   const climb = createClimb();
 *   climb.setLand(mountainLand);               // null = a flat world, every call is a no-op
 *
 * A body on foot is { x, z, gy, jy, jv, inCave }: gy is the height of the ground
 * it stands on (or above), jy how far the feet are above that ground, so the
 * feet are at gy + jy. gy is never a tower floor; that stays P.baseY.
 *
 *   climb.sync(b)                 the body was moved by something else: find its ground
 *   climb.place(b)                the same, but on the open surface (teleport, respawn)
 *   climb.step(b, px, pz, dt)     after a step on foot from (px, pz): slopes, cliffs,
 *                                 slides, cave walls and roofs. Returns `ev`:
 *                                 { landed, drop, dx, dz, sliding }
 *   climb.hover(b, r)             the body moves through the air by itself (flight, tornado)
 *   climb.mount(p, ox, oz)        a ridden animal went from (ox, oz) to p: false = it refused
 *   climb.under(e) / over(e)      wrap an animal's or a person's update: in between, its
 *                                 y is measured from the ground, as its brain expects
 *   climb.rest(e, pad, cave)      put something down where it is
 *   climb.solid(x, y, z)          inside the rock?
 *   climb.rock(ox,oy,oz, dx,dy,dz, max)   distance along a ray to rock, or max
 *   climb.clip(px,py,pz, cam)     pull a camera towards its pivot until nothing is between
 *
 * The rules
 * ---------
 *   up to 38 deg   you walk, a little slower uphill
 *   steeper        you cannot walk up it, and standing on it you slide
 *   a drop that a stride cannot follow is a fall, with the speed you had
 *   a fall hurts only past 8 m, and never more than 6 of the 10 hearts
 *   in a hollow with steep sides all round you may scramble out, slowly
 */
import { FLOOR } from './mountains.js';

const DEG = Math.PI / 180;
export const CLIMB = {
  WALK: Math.tan(38 * DEG),        /* rise over run you can still walk up */
  STRIDE: 0.6,                     /* slopes are judged over a stride, so one sharp facet is no wall */
  BODY: 0.42,                      /* half the width of somebody on foot */
  UPHILL: 0.42,                    /* how much a slope slows you: 1 / (1 + UPHILL * grade) */
  STICK: 1.15,                     /* steepest drop (rise over run) the feet follow without leaving the ground */
  SLIDE_MAX: 8.5,                  /* m/s over the ground, inside what a sprinter may do */
  SLIDE_GRIP: 0.5,                 /* friction of a slide */
  FALL_MAX: 40,                    /* m/s */
  FALL_FREE: 8, FALL_PER: 4, FALL_CAP: 6,   /* metres without harm, metres per heart, most hearts */
  RIDE_UP: Math.tan(31 * DEG), RIDE_DOWN: Math.tan(38 * DEG), RIDE_BASE: 1.3,
  EYE: 1.7,
  PEN_R: 12, PEN_T: 3,             /* walking about for 3 s without leaving a 12 m circle: look for a way out */
  SCRAMBLE: 0.38,                  /* speed on hands and feet */
};

/* hearts lost by falling `drop` metres */
export function fallDamage(drop) {
  return drop <= CLIMB.FALL_FREE ? 0 : Math.min(CLIMB.FALL_CAP, (drop - CLIMB.FALL_FREE) / CLIMB.FALL_PER);
}

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export function createClimb() {
  let land = null, circles = [];
  const g = { y: 0, cave: false }, n = { x: 0, y: 1, z: 0 };
  const ev = { landed: 0, drop: 0, dx: 0, dz: 0, sliding: false };
  const api = { ev, CLIMB, skip: false };       /* skip: pushOut() leaves the mountains' circles out */

  api.setLand = (l, mounts) => { land = l; circles = mounts || []; };
  const near = (x, z, pad) => land !== null && land.near(x, z, pad || 0);
  const heightAt = (x, z) => (near(x, z) ? land.heightAt(x, z) : 0);
  api.near = near;
  api.heightAt = heightAt;
  api.insideAt = (x, z) => (near(x, z) ? land.insideAt(x, z) : 0);
  /* the ground under something whose feet are at height y */
  api.groundAt = (x, z, y, cave) => { if (!near(x, z)) return 0; land.resolveGround(x, z, y, !!cave, g); return g.y; };
  api.caveAt = (x, z, y, cave) => { if (!near(x, z)) return false; land.resolveGround(x, z, y, !!cave, g); return g.cave; };

  /* the slope under a foot-wide patch, not under a point */
  function smoothSlope(x, z) {
    const r = CLIMB.STRIDE, a = (land.heightAt(x + r, z) - land.heightAt(x - r, z)) / (2 * r), b = (land.heightAt(x, z + r) - land.heightAt(x, z - r)) / (2 * r);
    return Math.sqrt(a * a + b * b);
  }
  const steep = (x, z) => land.slopeAt(x, z) > CLIMB.WALK && smoothSlope(x, z) > CLIMB.WALK;
  api.steepAt = (x, z) => near(x, z) && steep(x, z);

  /* may feet at height y go to (x, z), having come d metres along (ux, uz)? */
  function open(x, z, y, ux, uz, d, air) {
    const rise = land.heightAt(x, z) - y;
    if (rise <= CLIMB.WALK * d + 0.03) return true;
    if (air) return rise < 0.25;
    if (rise > 0.5) return false;
    const s = CLIMB.STRIDE;
    return land.heightAt(x + ux * s, z + uz * s) - y <= CLIMB.WALK * (d + s) + 0.08;
  }

  /* Is (x, z) in a hollow nobody can walk out of? A flood over 1 m cells: up only
     as steep as feet can go, down anywhere, and from a slope too steep to stand on
     only down. Reaching the rim of the patch, or the flat land, is a way out. */
  const PR = 16, PW = 2 * PR + 1, seen = new Uint8Array(PW * PW), queue = new Int16Array(PW * PW), hs = new Float32Array(PW * PW);
  function penned(x, z, strict) {
    const up = CLIMB.WALK * (strict ? 0.7 : 1);   /* strict: cells are coarse, a way out that is only just walkable may not be one */
    seen.fill(0); let head = 0, tail = 0; const c = PR * PW + PR; queue[tail++] = c; seen[c] = 1; hs[c] = heightAt(x, z);
    while (head < tail) {
      const k = queue[head++], i = k % PW, j = (k - i) / PW, h = hs[k];
      if (h < 0.3 || i === 0 || j === 0 || i === PW - 1 || j === PW - 1) return false;
      const wall = k !== c && steep(x + i - PR, z + j - PR);
      for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
        const q = k + b * PW + a; if (seen[q]) continue;
        const y = heightAt(x + i + a - PR, z + j + b - PR), rise = y - h;
        if (wall ? rise > 0 : rise > up * (a && b ? 1.4142 : 1)) continue;
        seen[q] = 1; hs[q] = y; queue[tail++] = q;
      }
    }
    return true;
  }
  api.penned = (x, z, strict) => near(x, z) && penned(x, z, strict);
  /* called for every step on foot on the mountain; walk: they are trying to get somewhere */
  function hollow(b, walk, dt) {
    if (b.penX == null || (b.x - b.penX) * (b.x - b.penX) + (b.z - b.penZ) * (b.z - b.penZ) > CLIMB.PEN_R * CLIMB.PEN_R) { b.penX = b.x; b.penZ = b.z; b.penT = b.penN = 0; b.scramble = false; }   /* that far and no further: it is no way up a cliff */
    if (walk) b.penT += dt;
    if (b.scramble) { if (b.penT >= 0.3) { b.penT = 0; if (!steep(b.x, b.z) && !penned(b.x, b.z)) b.scramble = false; } }
    else if (b.penT >= CLIMB.PEN_T) { b.penT = 0; b.penN++; if (penned(b.x, b.z, b.penN > 2)) b.scramble = true; }
  }

  /* the rock frame round a cave mouth is not part of the slope */
  function jambs(b, y) {
    for (let i = 0; i < land.caves.length; i++) {
      const c = land.caves[i];
      for (let q = 0; q < c.mouths.length; q++) {
        const m = c.mouths[q], dx = b.x - m.x, dz = b.z - m.z; if (dx * dx + dz * dz > 49 || y > 4.5) continue;
        const a = dx * m.ux + dz * m.uz, l = Math.abs(dz * m.ux - dx * m.uz);
        if (a > -2.7 && a < 0.45 && l > 2.3 && l < 5.4) { b.x -= m.ux * (a + 2.7); b.z -= m.uz * (a + 2.7); return true; }
      }
    }
    return false;
  }
  function cairns(b, y) {
    for (let i = 0; i < land.massifs.length; i++) {
      const p = land.massifs[i].posts;
      for (let k = 0; k < p.length; k++) {
        const q = p[k], dx = b.x - q.x, dz = b.z - q.z, r = q.r + CLIMB.BODY, d2 = dx * dx + dz * dz; if (d2 >= r * r || Math.abs(y - q.y) > 1.6) continue;
        const d = Math.sqrt(d2) || 1; b.x = q.x + dx / d * r; b.z = q.z + dz / d * r;
      }
    }
  }
  /* headroom: how far the feet may leave a cave's floor */
  const headroom = (x, z) => Math.max(0, land.roofAt(x, z) - CLIMB.EYE - 0.35 - FLOOR);

  api.sync = (b) => {
    if (!near(b.x, b.z, 2)) { if (b.gy || b.inCave) { b.jy = b.jy > 0 ? b.jy + b.gy : 0; b.gy = 0; b.inCave = false; } return; }
    const y = b.gy + b.jy; land.resolveGround(b.x, b.z, y, b.inCave, g);
    if (g.cave !== b.inCave) b.inCave = g.cave;
    if (Math.abs(g.y - b.gy) < 1e-6) return;
    if (b.jy > 0) b.jy = Math.max(0.001, y - g.y);
    b.gy = g.y;
  };
  api.place = (b) => { b.gy = heightAt(b.x, b.z); b.inCave = false; b.sx = b.sz = 0; b.sliding = false; b.topY = b.gy; b.scramble = false; b.penX = null; };

  api.hover = (b, r) => {
    if (!near(b.x, b.z, 2) && !b.gy && !b.inCave) { b.topY = -1e3; return; }
    if (b.inCave) land.pushCave(b, r || 0.5);
    const y = b.gy + b.jy; land.resolveGround(b.x, b.z, y, b.inCave, g);
    b.gy = g.y; b.inCave = g.cave; b.jy = Math.max(0, y - g.y); b.topY = -1e3; b.sx = b.sz = 0; b.sliding = false;
    if (b.inCave) b.jy = Math.min(b.jy, headroom(b.x, b.z));
  };

  api.step = (b, px, pz, dt) => {
    ev.landed = 0; ev.drop = 0; ev.dx = 0; ev.dz = 0; ev.sliding = false;
    if (!near(b.x, b.z, 2) && !near(px, pz, 2)) {
      if (b.gy || b.inCave) api.sync(b);
      if (b.sliding || b.sx || b.sz) { b.sliding = false; b.sx = b.sz = 0; }
      if (b.jy <= 0) { if (b.topY > 0.5) ev.drop = b.topY; b.topY = 0; }
      return ev;
    }
    const gy0 = b.gy, y0 = gy0 + b.jy, air = b.jy > 0;
    if (b.topY == null) b.topY = gy0;

    /* ---- in a cave: walls, posts and the roof ---- */
    if (b.inCave) land.pushCave(b, 0.5);
    land.resolveGround(b.x, b.z, y0, b.inCave, g);
    if (g.cave) {
      const was = b.inCave; b.inCave = true; b.sliding = false; b.sx = b.sz = 0; b.gy = g.y; b.jy = air ? Math.max(0, y0 - g.y) : 0;
      if (!was) land.pushCave(b, 0.5);
      const top = headroom(b.x, b.z); if (b.jy > top) { b.jy = top; if (b.jv > 0) b.jv = 0; }
      if (b.jy <= 0) b.topY = b.gy;
      return ev;
    }
    b.inCave = false;

    /* ---- on the slope ---- */
    let dx = b.x - px, dz = b.z - pz, d = Math.sqrt(dx * dx + dz * dz);
    if (!air) hollow(b, d > 0.4 * dt, dt);
    const scramble = !!b.scramble && !air;
    const ix = dx, iz = dz;
    if (scramble) { dx *= CLIMB.SCRAMBLE; dz *= CLIMB.SCRAMBLE; b.sx = b.sz = 0; }
    else if (b.sliding && !air) { dx *= 0.3; dz *= 0.3; }                        /* the feet find little hold */
    else if (!air && d > 1e-5) {
      const s = CLIMB.STRIDE, up = (heightAt(px + dx / d * s, pz + dz / d * s) - gy0) / s;
      if (up > 0.08) { const k = 1 / (1 + CLIMB.UPHILL * Math.min(up, 1)); dx *= k; dz *= k; }
    }
    if ((b.sx || b.sz) && !air) { dx += b.sx * dt; dz += b.sz * dt; }
    ev.dx = dx - ix; ev.dz = dz - iz;                                        /* wanted, not a collision */
    for (let k = 0; k < 3; k++) {
      d = Math.sqrt(dx * dx + dz * dz); if (d < 1e-6) break;
      const ux = dx / d, uz = dz / d, x = px + dx, z = pz + dz;
      if (scramble || open(x, z, y0, ux, uz, d, air)) break;
      if (k === 2) { dx = dz = 0; break; }
      /* along the wall, not up it */
      land.normalAt(x, z, n); const l = Math.sqrt(n.x * n.x + n.z * n.z);
      const into = l > 1e-4 ? -(dx * n.x + dz * n.z) / l : 0;
      if (into <= 1e-6) { dx = dz = 0; break; }
      dx += n.x / l * into * 1.02; dz += n.z / l * into * 1.02;
      if (b.sx || b.sz) { const v = -(b.sx * n.x + b.sz * n.z) / l; if (v > 0) { b.sx += n.x / l * v; b.sz += n.z / l * v; } }
    }
    b.x = px + dx; b.z = pz + dz;
    /* shoulders: nobody stands inside an upright cliff */
    if (!scramble && land.near(b.x, b.z)) {
      const y = Math.max(y0, land.heightAt(b.x, b.z)); let sx = 0, sz = 0;
      for (let k = 0; k < 8; k++) {
        const a = k & 1 ? 0.7071 : 1, ux = k === 0 || k === 1 || k === 7 ? a : k === 3 || k === 4 || k === 5 ? -a : 0, uz = k === 1 || k === 2 || k === 3 ? a : k === 5 || k === 6 || k === 7 ? -a : 0;
        if (land.heightAt(b.x + ux * CLIMB.BODY, b.z + uz * CLIMB.BODY) - y > 1.15) { sx -= ux; sz -= uz; }
      }
      const l = Math.sqrt(sx * sx + sz * sz);
      if (l > 1e-3) {
        const k = 2 * dt / l, x = b.x + sx * k, z = b.z + sz * k;
        if (land.heightAt(x, z) <= y + 0.12 && y - land.heightAt(x, z) < 0.6) { b.x = x; b.z = z; }
      }
      cairns(b, y); jambs(b, y);
    }
    d = Math.sqrt((b.x - px) * (b.x - px) + (b.z - pz) * (b.z - pz));

    const h = heightAt(b.x, b.z);
    b.gy = h;
    if (!air) {
      /* the feet follow the ground, unless it drops away under them */
      if (scramble || y0 - h <= d * (b.sliding ? 2.7 : CLIMB.STICK) + 0.06) b.jy = 0;
      else { b.jy = y0 - h; b.jv = -Math.min(8, b.sliding ? Math.sqrt(b.sx * b.sx + b.sz * b.sz) : 0); b.topY = y0; }
    } else {
      b.jy = y0 - h; if (b.jv < -CLIMB.FALL_MAX) b.jv = -CLIMB.FALL_MAX;
      if (b.jy <= 0) { ev.landed = Math.max(0.01, -b.jv); b.jy = 0; b.jv = 0; }
    }
    if (b.jy > 0) { b.sliding = false; return ev; }

    /* ---- footing: too steep to stand on? ---- */
    const top = b.topY; b.topY = h;
    if (top - h > 0.5) ev.drop = top - h;
    if (h > 0.3 && !b.scramble && steep(b.x, b.z)) {
      land.normalAt(b.x, b.z, n); const l = Math.sqrt(n.x * n.x + n.z * n.z) || 1, fx = n.x / l, fz = n.z / l;
      /* gravity along the slope less friction, seen from above */
      const a = Math.max(2, 20 * (l - CLIMB.SLIDE_GRIP * n.y) * n.y); let sx = b.sx || 0, sz = b.sz || 0;
      if (!b.sliding && sx * fx + sz * fz < 1.6) { sx += fx * 1.6; sz += fz * 1.6; }
      const along = sx * fx + sz * fz, k = Math.max(0, 1 - dt * 3);          /* sideways drift dies off */
      sx = fx * along + (sx - fx * along) * k + fx * a * dt; sz = fz * along + (sz - fz * along) * k + fz * a * dt;
      const v = Math.sqrt(sx * sx + sz * sz), vm = Math.min(CLIMB.SLIDE_MAX, Math.max(2.5, 15 * n.y)); if (v > vm) { sx *= vm / v; sz *= vm / v; }
      b.sx = sx; b.sz = sz; b.sliding = true;
    } else {
      b.sliding = false;
      if (b.sx || b.sz) { const v = Math.sqrt(b.sx * b.sx + b.sz * b.sz), k = Math.max(0, v - 16 * dt) / v; b.sx *= k; b.sz *= k; if (v < 0.2) b.sx = b.sz = 0; }
    }
    ev.sliding = b.sliding;
    return ev;
  };

  /* ---- other players, judged by the host ----
     The host builds the same land, so a report only has to say how high the
     ground under the player is meant to be (`by`), and that only to tell the
     cave from the slope above it. Changing between the two is believed near a
     mouth, or when `free` says the position itself was not a plain walk. Sets
     a.gy and a.inCave; returns true if it had to overrule the report. */
  api.judge = (a, by, free) => {
    if (!near(a.x, a.z, 2)) { a.gy = 0; a.inCave = false; return false; }
    land.resolveGround(a.x, a.z, by, a.inCave, g);
    let bad = false;
    if (g.cave !== a.inCave && !free && !byMouth(a.x, a.z, 14)) {
      const on = land.caveDepth(a.x, a.z) > 0; bad = on;
      if (on) { g.cave = a.inCave; g.y = a.inCave ? FLOOR : land.heightAt(a.x, a.z); }
    }
    a.inCave = g.cave; a.gy = g.y; return bad;
  };
  function byMouth(x, z, r) {
    for (let i = 0; i < land.caves.length; i++) for (let q = 0; q < land.caves[i].mouths.length; q++) { const m = land.caves[i].mouths[q], dx = x - m.x, dz = z - m.z; if (dx * dx + dz * dz < r * r) return true; }
    return false;
  }

  /* the cave whose light matters at (x, z), if any is near */
  api.caveNear = (x, z, r) => {
    let best = null, bd = r;
    if (land !== null) for (let i = 0; i < land.caves.length; i++) { const c = land.caves[i], d = Math.max(c.x0 - x, x - c.x1, c.z0 - z, z - c.z1); if (d < bd) { bd = d; best = c; } }
    return best;
  };

  /* ---- mounts ---- */
  api.mount = (p, ox, oz) => {
    if (!near(p.x, p.z, 3) && !near(ox, oz, 3)) return true;
    const dx = p.x - ox, dz = p.z - oz, d = Math.sqrt(dx * dx + dz * dz); if (d < 1e-6) return true;
    const h0 = land.heightAt(ox, oz), s = CLIMB.RIDE_BASE, x = p.x + dx / d * s, z = p.z + dz / d * s, k = (land.heightAt(x, z) - h0) / (d + s);
    const near0 = Math.abs(land.heightAt(p.x, p.z) - h0) / Math.max(d, 0.25);
    let ok = k <= CLIMB.RIDE_UP && k >= -CLIMB.RIDE_DOWN && near0 < 1.6 && !(land.caveDepth(x, z) > 0 && h0 < 2);
    /* across a slope too steep to stand on: only to get off it */
    if (ok && smoothSlope(p.x, p.z) > CLIMB.RIDE_DOWN * 1.05 && smoothSlope(p.x, p.z) > smoothSlope(ox, oz)) ok = false;
    if (!ok) { p.x = ox; p.z = oz; }
    return ok;
  };
  /* the slope along a heading (radians, 0 = +z), over the length of a horse */
  api.gradeAlong = (x, z, yaw) => {
    if (!near(x, z, 2)) return 0;
    const s = Math.sin(yaw) * 0.9, c = Math.cos(yaw) * 0.9; return (heightAt(x + s, z + c) - heightAt(x - s, z - c)) / 1.8;
  };

  /* ---- animals and people ----
     Their brains think the world is flat. under() takes the ground's height out
     of y before the brain runs and over() puts the new ground's height back, so
     a jump, a fall or a bob stays what it was. Wild ones do not climb: a slope
     too steep for you turns them round, and they stay out of the caves. One that
     somebody carried up (e.onHill) may walk about up there. */
  const within = (x, z) => { for (let i = 0; i < circles.length; i++) { const m = circles[i], dx = x - m.x, dz = z - m.z, r = m.r * 0.78; if (dx * dx + dz * dz < r * r) return true; } return false; };
  api.under = (e) => {
    const p = e.g.position; e.gx0 = p.x; e.gz0 = p.z;
    if (e.held) { e.gh = 0; e.onHill = e.inCave = false; }              /* in somebody's hands */
    if (e.gh) p.y -= e.gh;
    api.skip = !!(e.onHill || e.inCave || (e.ridden && !e.bull));
  };
  api.over = (e, free) => {
    api.skip = false;
    const p = e.g.position;
    if (e.held) { e.gh = 0; e.onHill = false; e.inCave = false; return false; }
    if (!near(p.x, p.z, 1)) { if (e.gh) { if (p.y > 0.3) { p.y += e.gh; if (e.person) e.y = p.y; } e.gh = 0; } e.onHill = false; e.inCave = false; return false; }
    const first = e.gh === undefined, h0 = e.gh || 0; let turned = false;
    if (first) e.onHill = within(p.x, p.z);
    if (e.inCave) land.pushCave(p, 0.5);
    land.resolveGround(p.x, p.z, first ? 1e3 : h0 + Math.min(Math.max(p.y, 0), 2), !!e.inCave, g);
    const air = !!free || e.knock > 0 || !!e.tornadoed;
    if (!first && !air && (!e.ridden || e.bull)) {
      const dx = p.x - e.gx0, dz = p.z - e.gz0, d = Math.sqrt(dx * dx + dz * dz);
      if (g.cave && !e.inCave && !e.onHill) { p.x = e.gx0; p.z = e.gz0; turned = true; }
      else if (!g.cave && d > 1e-5 && d < 3) {
        if (g.y - h0 > CLIMB.WALK * d + 0.05 && !open(p.x, p.z, h0, dx / d, dz / d, d, false)) {
          land.normalAt(p.x, p.z, n); const l = Math.sqrt(n.x * n.x + n.z * n.z) || 1, into = Math.max(0, -(dx * n.x + dz * n.z) / l);
          const x = e.gx0 + dx + n.x / l * into, z = e.gz0 + dz + n.z / l * into, mx = x - e.gx0, mz = z - e.gz0, k = Math.sqrt(mx * mx + mz * mz);
          if (k > 1e-5 && open(x, z, h0, mx / k, mz / k, k, false)) { p.x = x; p.z = z; } else { p.x = e.gx0; p.z = e.gz0; }
          turned = true;
        }
        jambs(p, h0);
      }
      if (turned) land.resolveGround(p.x, p.z, h0, !!e.inCave, g);
    }
    e.inCave = g.cave;
    if (h0 > 0.3 && g.y < 0.05 && !within(p.x, p.z)) e.onHill = false;
    /* a mount left on the mountain belongs there: the circles must not throw it to the foot */
    if (e.ridden && !e.bull) e.onHill = !g.cave && (g.y > 0.3 || within(p.x, p.z));
    if (air && !first && (p.y > 0.3 || h0 - g.y > 0.35)) {
      /* off the ground: it keeps its height, the ground passes below */
      p.y = Math.max(0, p.y + h0 - g.y); if (e.person) e.y = p.y;
    }
    e.gh = g.y; p.y += g.y;
    return turned;
  };
  /* birds: the ground they fly over is a rounded version of the real one */
  api.soar = (e, dt) => {
    const p = e.g.position; api.skip = false;
    if (e.held) { e.gh = 0; return; }
    if (!near(p.x, p.z, 45) && !e.gh) return;
    let h = heightAt(p.x, p.z); const flying = e.state === 'fly' || p.y > 0.5;
    if (flying) {
      const r = 14, s = Math.sin(e.g.rotation.y) * r, c = Math.cos(e.g.rotation.y) * r;
      const want = Math.max(h, heightAt(p.x + s, p.z + c), heightAt(p.x + s * 2, p.z + c * 2) * 0.9), was = e.gh || 0;
      const v = clamp((want - was) * 1.6, -9, 14) * dt; h = Math.max(h - Math.max(0, p.y - 1), Math.abs(want - was) < Math.abs(v) ? want : was + v);
      if (h < 0.01) h = 0;
    }
    e.gh = h; p.y += h;
  };
  /* put something down: on the slope, or on the cave's floor if that is where you are */
  api.rest = (e, pad, cave) => {
    const p = e.g.position; e.gh = 0; e.onHill = false; e.inCave = false;
    if (!near(p.x, p.z, 1)) return;
    if (cave) {
      land.pushCave(p, pad || 0.4); land.resolveGround(p.x, p.z, 0.1, true, g);
      if (g.cave) { e.inCave = true; e.gh = g.y; p.y += g.y; return; }
    }
    e.gh = land.heightAt(p.x, p.z); e.onHill = e.gh > 0.3; p.y += e.gh;
  };

  /* ---- rock in the way ---- */
  const solid = (x, y, z) => {
    if (!near(x, z)) return false;
    const h = land.heightAt(x, z); if (y >= h) return false;
    return !(land.caveDepth(x, z) > 0 && y < land.roofAt(x, z));
  };
  api.solid = solid;
  api.rock = (ox, oy, oz, dx, dy, dz, max) => {
    if (land === null) return max;
    let t = 0, was = 0;
    while (t < max) {
      const x = ox + dx * t, y = oy + dy * t, z = oz + dz * t;
      if (!near(x, z, 6)) { was = t; t += 5; continue; }
      if (solid(x, y, z)) {
        let a = was, b = t; for (let i = 0; i < 6; i++) { const m = (a + b) / 2; if (solid(ox + dx * m, oy + dy * m, oz + dz * m)) b = m; else a = m; }
        return a;
      }
      /* high over the land there is nothing to miss */
      const gap = y - land.heightAt(x, z); was = t; t += gap > 6 ? gap * 0.35 : 0.45;
    }
    return max;
  };

  /* A camera needs a little room round it, or the near plane cuts the rock open. */
  const tight = (x, y, z) => {
    if (!near(x, z, 1)) return false;
    const c = land.caveDepth(x, z);
    if (c > 0 && y < land.heightAt(x, z) * 0.8) return c < 0.45 || y > land.roofAt(x, z) - 0.3 || y < FLOOR + 0.25;
    const r = 0.35, h = Math.max(land.heightAt(x, z), land.heightAt(x + r, z), land.heightAt(x - r, z), land.heightAt(x, z + r), land.heightAt(x, z - r));
    return y < h + (h > 0 ? 0.3 : 0);
  };
  let arm = 1, armX = 1e9, armZ = 1e9;
  /* cam { x, y, z } is moved; returns the share of the arm that is left (1 = all of it) */
  api.clip = (px, py, pz, cam, dt) => {
    if (!near(px, pz, 12)) { arm = 1; return 1; }
    const dx = cam.x - px, dy = cam.y - py, dz = cam.z - pz, l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1, stepT = Math.min(0.5, 0.2 / l);
    let t = 0; while (t < 1 && !tight(px + dx * Math.min(1, t + stepT), py + dy * Math.min(1, t + stepT), pz + dz * Math.min(1, t + stepT))) t += stepT;
    t = Math.min(1, t);
    if (Math.abs(px - armX) + Math.abs(pz - armZ) > 8) arm = t;
    armX = px; armZ = pz;
    /* in at once, out slowly */
    arm = t < arm ? t : arm + (t - arm) * Math.min(1, (dt || 0) * 4);
    cam.x = px + dx * arm; cam.y = py + dy * arm; cam.z = pz + dz * arm;
    return arm;
  };
  return api;
}
