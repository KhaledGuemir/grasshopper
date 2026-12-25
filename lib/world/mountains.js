/* Generated mountains: every cluster of overlapping blocking circles becomes
 * one ridged massif you can climb, two of them with caves you can walk into.
 * Plain typed arrays and pure functions: no three.js, runs in Node too.
 *
 *   const land = createMountains(seed, mounts, { springs, avoid, rivers });
 *
 *   mounts    [{ x, z, r, h }]  the plan; it is read, never changed
 *   springs   [{ x, z }]  where a river rises: a gully with a beck ends there
 *   avoid     [{ x, z, r }]  lakes and towns: the foot stops short of them
 *   rivers    [{ w, pts }]   and of rivers
 *
 *   land.massifs  one per cluster: { x, z, position, normal, color, triangles, routes, tops }
 *                 flat-shaded triangle soup, positions relative to (x, 0, z)
 *   land.caves    { x, z, position, normal, color, glow, triangles, mouths, rooms, ... }
 *                 color is lit by the day (it fades to black inside), glow is not
 *
 * Questions gameplay asks (none of them allocates):
 *   land.heightAt(x, z)     the outer surface, 0 off the mountains; read from the
 *                           very facets that are drawn
 *   land.slopeAt(x, z)      rise over run of that facet (tan of the slope)
 *   land.normalAt(x, z, o)  its normal, into o.x o.y o.z
 *   land.near(x, z, pad)    cheap test: could there be mountain here at all?
 *   land.caveDepth(x, z)    metres from the nearest cave wall, <= 0 when not under/in one
 *   land.insideAt(x, z)     0 outside and at the mouths .. 1 deep inside
 *   land.roofAt(x, z)       height of the cave ceiling, 0 where there is no cave
 *   land.pushCave(p, r)     keeps p.x p.z inside the walls, free to leave by a mouth
 *   land.resolveGround(x, z, y, wasInCave, out)   on the mountain or under it?
 *
 * The shape
 * ---------
 * A summit stands on every mountain of the plan. Spurs run out from it to the
 * foot, crests join neighbouring summits, and the land is the highest of the
 * roofs hanging from all those lines, roughened by ridged noise: so crests are
 * lines, and what lies between two spurs is a gully. Then two trails are traced
 * down from the highest summit, winding round it like a double helix at a
 * steady grade, and the slope is cut and filled to carry them.
 *
 * The mesh
 * --------
 * A right-triangulated irregular network: one conforming mesh whose triangles
 * shrink where the land bends, along the trails and along the foot. No chunks,
 * so no seams. Its outline is cut exactly along the foot line
 * (circles of radius r + 5: the trees keep 6 m away from r).
 *
 * The caves
 * ---------
 * A cave is a chain of tunnels and rooms on the level of the plain, so walking
 * in needs no teleport. The slope is held above the ceiling everywhere; where a
 * tunnel comes out, the slope is made a cliff, an arch is cut from its facets,
 * and a rock frame covers the joint. On the footprint of a cave the outer
 * surface is always well above the ceiling (except in the mouth itself), so
 * height alone tells whether somebody is on the mountain or in it.
 *
 * Every peer must build the same mountains, so only + - * /, Math.sqrt,
 * Math.floor, Math.abs and integer hashes are used: Math.sin, pow, hypot and
 * friends may differ between browsers. The world's own random stream is never
 * touched.
 */
import { mulberry32 } from './rng.js';

const N = 128, W = N + 1;          /* finest grid; the inside of a massif uses every second point */
const ERR = 1.7;                   /* metres a triangle may miss the land by before it is split */
const TRAIL = 3.4, GRADE = 0.47;   /* half width of a trail, and how steeply it climbs */
const PEAK = 0.9;                  /* summits stand at this share of the plan's height */
export const FLOOR = 0.05;         /* cave floors: a hair above the plain, so the two never flicker */
const MOUTH = { w: 2.8, h: 4.15, clearW: 2.3 };   /* the arch cut from the slope, and what the frame leaves open */
const PORCH = 2.6;                 /* the arch is cut this far in front of the cliff's face too */
const FACE = 8;                    /* metres from the foot to the cliff an entrance is cut in */

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const step = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };

function hash2(x, y, seed) {
  let h = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca77) ^ seed;
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12; h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 8) / 16777216;
}
function noise2(x, y, seed) {
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const a = hash2(x0, y0, seed), b = hash2(x0 + 1, y0, seed), c = hash2(x0, y0 + 1, seed), d = hash2(x0 + 1, y0 + 1, seed);
  const p = a + (b - a) * ux, q = c + (d - c) * ux;
  return p + (q - p) * uy;
}
const crease = (x, y, seed) => { const v = 1 - Math.abs(2 * noise2(x, y, seed) - 1); return v * v; };

/* a unit vector for u in turns, without trigonometry (evenly enough spread) */
function heading(u) {
  u = (u - Math.floor(u)) * 4;
  const q = Math.floor(u), k = u - q, d = 1 + k * k, c = (1 - k * k) / d, s = 2 * k / d;
  return q === 0 ? [c, s] : q === 1 ? [-s, c] : q === 2 ? [-c, -s] : [s, -c];
}
/* the inverse of heading(): which turn a direction points to */
function turnOf(x, z) {
  const l = Math.sqrt(x * x + z * z) || 1; x /= l; z /= l;
  let q, c, s;
  if (x > 0 && z >= 0) { q = 0; c = x; s = z; } else if (x <= 0 && z > 0) { q = 1; c = z; s = -x; }
  else if (x < 0) { q = 2; c = -x; s = -z; } else { q = 3; c = -z; s = x; }
  return (q + s / (1 + c)) / 4;
}

/* mountains whose centres are within `link` metres (directly or through others) form one massif */
export function clusterMounts(mounts, link = 170) {
  const left = mounts.map((m, i) => i), out = [];
  while (left.length) {
    const c = [left.shift()];
    for (let k = 0; k < c.length; k++) for (let j = 0; j < left.length; j++) {
      const a = mounts[c[k]], b = mounts[left[j]], dx = a.x - b.x, dz = a.z - b.z;
      if (dx * dx + dz * dz < link * link) { c.push(left[j]); left.splice(j--, 1); }
    }
    out.push(c.sort((a, b) => a - b));
  }
  return out;
}

/* metres inside the foot of a massif: the union of its mountains' circles (radius f),
   less what must stay open, such as a river; negative outside, 0 on the line */
export function footDepth(mounts, keepOut, x, z) {
  let t = -1e9;
  for (let i = 0; i < mounts.length; i++) {
    const m = mounts[i], dx = x - m.x, dz = z - m.z, d = m.f - Math.sqrt(dx * dx + dz * dz);
    if (d > t) t = d;
  }
  for (let i = 0; i < keepOut.length; i++) {               /* [ax, az, bx - ax, bz - az, 1/len2, r] */
    const k = keepOut[i], px = x - k[0], pz = z - k[1], s = clamp01((px * k[2] + pz * k[3]) * k[4]), dx = px - k[2] * s, dz = pz - k[3] * s, d = Math.sqrt(dx * dx + dz * dz) - k[5];
    if (d < t) t = d;
  }
  return t;
}

/* the lines the land hangs from: [ax, az, ah, dx, dz, dh, 1/len2, box] */
function skeleton(ms, rng, spring) {
  const lines = [], line = (ax, az, ah, bx, bz, bh) => {
    const dx = bx - ax, dz = bz - az;
    lines.push([ax, az, ah, dx, dz, bh - ah, 1 / (dx * dx + dz * dz || 1), Math.min(ax, bx), Math.max(ax, bx), Math.min(az, bz), Math.max(az, bz)]);
  };
  const chain = (p) => { for (let i = 1; i < p.length; i++) line(p[i - 1][0], p[i - 1][1], p[i - 1][2], p[i][0], p[i][1], p[i][2]); };
  /* crests: a minimum spanning tree over the summits, sagging to a saddle */
  const inTree = [0], out = ms.map((m, i) => i).slice(1);
  while (out.length) {
    let bi = 0, bj = 0, bd = 1e18;
    for (const i of inTree) for (let j = 0; j < out.length; j++) {
      const dx = ms[i].x - ms[out[j]].x, dz = ms[i].z - ms[out[j]].z, d = dx * dx + dz * dz;
      if (d < bd) { bd = d; bi = i; bj = j; }
    }
    const a = ms[bi], k = out.splice(bj, 1)[0], b = ms[k], d = Math.sqrt(bd) || 1; inTree.push(k);
    const nx = -(b.z - a.z) / d, nz = (b.x - a.x) / d, sag = 0.1 + 0.2 * clamp01(d / 110), p = [[a.x, a.z, a.h]];
    for (const s of [0.3, 0.52, 0.76]) {
      const off = (rng() - 0.5) * d * 0.24, dip = 1 - sag * 4 * s * (1 - s) - rng() * 0.05;
      p.push([a.x + (b.x - a.x) * s + nx * off, a.z + (b.z - a.z) * s + nz * off, (a.h + (b.h - a.h) * s) * dip]);
    }
    p.push([b.x, b.z, b.h]); chain(p);
  }
  /* spurs: from each summit down to the foot, with a shoulder or two on the way */
  ms.forEach((m) => {
    const R = m.f, n = 5 + Math.floor(rng() * 2.99), turn = rng();
    /* where a river rises, the beck comes down between two spurs */
    const from = spring && spring.m === m ? turnOf(spring.x - m.x, spring.z - m.z) + 0.5 / n : turn;
    for (let i = 0; i < n; i++) {
      const wob = spring && spring.m === m ? 0.16 : 0.42;
      const [ux, uz] = heading(from + (i + (rng() - 0.5) * wob) / n), p = [[m.x, m.z, m.h]], bow = (rng() - 0.5) * 0.3;
      let shoulder = 0;
      for (const s of [0.2, 0.42, 0.66, 0.92]) {
        const off = (bow * s + (rng() - 0.5) * 0.14) * R * s, q = 1 - s;
        shoulder = rng() < 0.4 ? 0.07 : rng() * 0.02;
        p.push([m.x + ux * R * s - uz * off, m.z + uz * R * s + ux * off, m.h * (q * (0.6 + 0.4 * q) + (s < 0.8 ? shoulder : 0))]);
      }
      chain(p);
      /* a rib forks off half-way down */
      const k = 1 + Math.floor(rng() * 2), a = p[k], side = rng() < 0.5 ? -1 : 1, len = R * (0.3 + rng() * 0.15);
      let vx = ux - uz * side * 0.9, vz = uz + ux * side * 0.9; const vl = Math.sqrt(vx * vx + vz * vz); vx /= vl; vz /= vl;
      line(a[0], a[1], a[2] * 0.97, a[0] + vx * len, a[1] + vz * len, a[2] * 0.36);
    }
  });
  return lines;
}

/* a Float32Array that grows */
function floats(n = 65536) {
  let a = new Float32Array(n), len = 0;
  return {
    get length() { return len; },
    push3(x, y, z) { if (len + 3 > a.length) { const b = new Float32Array(a.length * 2); b.set(a); a = b; } a[len] = x; a[len + 1] = y; a[len + 2] = z; len += 3; },
    done() { return a.slice(0, len); },
  };
}

const hex = (c) => [(c >> 16 & 255) / 255, (c >> 8 & 255) / 255, (c & 255) / 255];
const TONE = {
  grass: [hex(0x5fa03c), hex(0x558f38), hex(0x6a9a44)], scree: [hex(0xa79f90), hex(0x999284), hex(0xb2a996)],
  rock: [hex(0x9a948b), hex(0xaaa297), hex(0x8b8680), hex(0xb0a28e), hex(0x948f8a), hex(0xa1978a)],
  snow: [hex(0xf4f8fb), hex(0xe9f1f7)], beck: [hex(0x8fc7dc), hex(0xc4e4ee)], trail: [hex(0xb39c74), hex(0xa68f68), hex(0xbda67e)],
};

/* ---------- caves ----------
   Rooms are circles, tunnels are round-ended strips between them, each with its
   own ceiling: [ax, az, ar, ah, bx, bz, br, bh]. */
const HOLE = [[1, -0.4], [1, 0.42], [0.86, 0.72], [0.5, 0.94], [0, 1], [-0.5, 0.94], [-0.86, 0.72], [-1, 0.42], [-1, -0.4]];
const _e = { q: 0, r: 0, h: 0, d: 0, x: 0, z: 0 };
/* where (x,z) stands in one piece: d = metres to its wall, q = 0 on the axis .. 1 at the wall */
function piece(P, x, z) {
  const dx = P[4] - P[0], dz = P[5] - P[1], s = clamp01(((x - P[0]) * dx + (z - P[1]) * dz) / (dx * dx + dz * dz || 1));
  const ax = P[0] + dx * s, az = P[1] + dz * s, ex = x - ax, ez = z - az, l = Math.sqrt(ex * ex + ez * ez);
  _e.r = P[2] + (P[6] - P[2]) * s; _e.h = P[3] + (P[7] - P[3]) * s; _e.d = _e.r - l; _e.q = l / _e.r; _e.x = ax; _e.z = az;
  return _e;
}

function planCave({ ms, depth, routes, rng, blocked, through, beckDist }) {
  /* every place the foot could be opened: far from the trails, on open ground */
  const spots = [];
  for (const m of ms) for (let i = 0; i < 40; i++) {
    const [ux, uz] = heading(i / 40), R = m.f, x = m.x + ux * R, z = m.z + uz * R;
    if (depth(x, z) > 0.01 || depth(x - ux * 20, z - uz * 20) < 17) continue;
    let ok = true;
    for (const [out, side] of [[5, 0], [5, 6], [5, -6], [14, 0], [14, 7], [14, -7], [24, 0], [1, 9], [1, -9]]) {
      const px = x + ux * out - uz * side, pz = z + uz * out + ux * side;
      if (depth(px, pz) > 1.5 || blocked(px, pz)) { ok = false; break; }
    }
    if (ok && beckDist && beckDist(x - ux * 8, z - uz * 8) < 15) ok = false;
    if (ok) for (const p of routes) for (const q of p) if (q[2] < 16 && (q[0] - x) * (q[0] - x) + (q[1] - z) * (q[1] - z) < 18 * 18) { ok = false; break; }
    if (ok) spots.push({ x, z, ux: -ux, uz: -uz, w: rng() });           /* u points into the rock */
  }
  const into = (s, d, side = 0) => [s.x + s.ux * d - s.uz * side, s.z + s.uz * d + s.ux * side];
  /* the ceiling must stay under the trails that cross above, and rooms deep in the rock */
  const fits = (pieces) => {
    for (const P of pieces) {
      if (depth(P[0], P[1]) < P[3] + 1.5 || depth(P[4], P[5]) < P[7] + 1.5) return false;
      for (const p of routes) for (const q of p) { const e = piece(P, q[0], q[1]); if (q[2] + 2.3 * Math.max(0, -e.d - TRAIL - 0.5) < e.h + 4.8) return false; }
    }
    return true;
  };
  const start = (s) => { const a = into(s, FACE - 1.5), b = into(s, FACE + 9); return [a[0], a[1], 3, 4.5, b[0], b[1], 2.9, 4.4]; };
  const room = (x, z, r, h) => [x, z, r, h, x, z, r, h];
  let best = null;
  if (through) {
    for (const a of spots) for (const b of spots) {
      const dx = b.x - a.x, dz = b.z - a.z, l = Math.sqrt(dx * dx + dz * dz); if (l < 75 || l > 150 || a.w > b.w) continue;
      const score = a.w * 0.3 - Math.abs(l - 100) / 60; if (best && score <= best.score) continue;
      const A = start(a), B = start(b), wx = -dz / l, wz = dx / l;
      for (const sway of [11, -11, 6, -6]) {
        const mx = (A[4] + B[4]) / 2 + wx * sway, mz = (A[5] + B[5]) / 2 + wz * sway;
        const p1 = [(A[4] + mx) / 2 - wx * sway * 0.55, (A[5] + mz) / 2 - wz * sway * 0.55], p2 = [(B[4] + mx) / 2 - wx * sway * 0.7, (B[5] + mz) / 2 - wz * sway * 0.7];
        const pc = [[A[4], A[5], 2.9, 4.4, p1[0], p1[1], 2.7, 4], [p1[0], p1[1], 2.7, 4, mx, mz, 4, 6], room(mx, mz, 11, 10), [mx, mz, 4, 6, p2[0], p2[1], 2.7, 4.2], [p2[0], p2[1], 2.7, 4.2, B[4], B[5], 2.9, 4.4]];
        if (depth(mx, mz) > 24 && fits(pc)) { best = { score, mouths: [a, b], pieces: [A, B, ...pc], rooms: [{ x: mx, z: mz, r: 11, h: 10 }] }; break; }
      }
    }
  }
  if (!best) for (const a of spots) for (const side of [1, -1]) {
    const A = start(a), p1 = into(a, 28, 9 * side), p2 = into(a, 42, -3 * side), p3 = into(a, 58, 6 * side), small = into(a, 34, 21 * side);
    const deep = depth(p3[0], p3[1]), score = Math.min(deep, 40) / 40 + a.w * 0.2; if (deep < 24 || (best && score <= best.score)) continue;
    const pc = [[A[4], A[5], 2.9, 4.4, p1[0], p1[1], 3, 4.4], room(p1[0], p1[1], 4.6, 5.4), [p1[0], p1[1], 2.8, 4.2, p2[0], p2[1], 2.6, 3.8], [p2[0], p2[1], 2.6, 3.8, p3[0], p3[1], 4, 6], room(p3[0], p3[1], 12.5, 11.5),
      [p1[0], p1[1], 2.6, 3.8, small[0], small[1], 2.6, 3.8], room(small[0], small[1], 5.5, 5.5)];
    if (fits(pc)) best = { score, mouths: [a], pieces: [A, ...pc], rooms: [{ x: p3[0], z: p3[1], r: 12.5, h: 11.5 }, { x: small[0], z: small[1], r: 5.5, h: 5.5 }] };
  }
  if (!best) return null;
  /* a mouth's own axes: a = metres into the cliff (0 = its face), l = sideways */
  const mouths = best.mouths.map((s) => ({ x: s.x + s.ux * FACE, z: s.z + s.uz * FACE, ux: s.ux, uz: s.uz }));
  const A = (m, x, z) => (x - m.x) * m.ux + (z - m.z) * m.uz, L = (m, x, z) => (z - m.z) * m.ux - (x - m.x) * m.uz;
  const { pieces, rooms } = best;
  const arch = (w, h) => HOLE.map(([x, y]) => [x * w, y * h]);
  return {
    mouths, pieces, rooms,
    /* keep the slope well above the ceiling */
    hold(x, z, h) {
      for (const P of pieces) { const e = piece(P, x, z); if (e.d < -8) continue; const v = e.h + 3.4 + Math.min(0, e.d + 3) * 1.6; if (v > h) h = v; }
      return h;
    },
    /* a level way in, and a cliff to cut the arch from */
    mouthLand(x, z, h) {
      for (const m of mouths) {
        const a = A(m, x, z), l = Math.abs(L(m, x, z)); if (a > 16 || a < -FACE - 4 || l > 18) continue;
        if (a < 0.45) { const v = FLOOR * clamp01((a + FACE) / 2) + Math.max(0, l - 3.6 + a * 0.22) * 1.25; if (v < h) h = v; }
        else { const v = 7.4 + Math.min(a, 8) * 0.55 - Math.max(0, l - 5) * 1.1 - Math.max(0, a - 8) * 0.8; if (v > h) h = v; }
      }
      return h;
    },
    fine(x, z) { for (const P of pieces) if (piece(P, x, z).d > -2.5) return true; for (const m of mouths) { const a = A(m, x, z), l = Math.abs(L(m, x, z)); if (a > -FACE && a < 5 && l < 10) return true; } return false; },
    /* grid points close to the cliff line up along it */
    square(X, Z, k, limit) {
      for (const m of mouths) {
        const a = A(m, X[k], Z[k]), l = Math.abs(L(m, X[k], Z[k])); if (l > 8 || a < -1.6 || a > 2.4) continue;
        let go = (a < 0.45 ? 0 : 0.95) - a; go = go > limit ? limit : go < -limit ? -limit : go; if ((a < 0.45) !== (a + go < 0.45)) continue;
        X[k] += m.ux * go; Z[k] += m.uz * go;
      }
    },
    /* cut the arch out of a facet: split it along each side of the arch and drop what is left inside */
    pierce(p, q, r, out) {
      for (const m of mouths) {
        const near = [p, q, r].some((v) => { const a = A(m, v[0], v[2]); return a > -3 && a < 6 && Math.abs(L(m, v[0], v[2])) < 6; }); if (!near) continue;
        const loc = (v) => [L(m, v[0], v[2]), v[1], A(m, v[0], v[2]), v]; let poly = [p, q, r].map(loc);
        const H = arch(MOUTH.w, MOUTH.h), planes = [];
        for (let i = 0; i < H.length; i++) { const a = H[i], b = H[(i + 1) % H.length], nx = b[1] - a[1], ny = a[0] - b[0]; planes.push((v) => (v[0] - a[0]) * nx + (v[1] - a[1]) * ny); }
        planes.push((v) => 0.1 - v[1], (v) => -PORCH - v[2], (v) => v[2] - 7);
        const done = [];
        for (const side of planes) {
          const ins = [], outs = [];
          for (let i = 0; i < poly.length; i++) {
            const a = poly[i], b = poly[(i + 1) % poly.length], da = side(a), db = side(b);
            (da > 0 ? outs : ins).push(a);
            if ((da > 0) !== (db > 0)) { const s = da / (da - db), v = [0, 1, 2].map((c) => a[3][c] + (b[3][c] - a[3][c]) * s); ins.push(loc(v)); outs.push(loc(v)); }
          }
          if (outs.length > 2) done.push(outs);
          poly = ins; if (poly.length < 3) break;
        }
        if (poly.length < 3) return false;                       /* the arch misses it */
        for (const d of done) for (let i = 2; i < d.length; i++) out(d[0][3], d[i - 1][3], d[i][3]);
        return true;
      }
      return false;
    },
    /* the rock frame that covers the cut edge and the start of the tunnel */
    frames(tri3, tones) {
      for (const m of mouths) {
        const at = (l, y, a) => [m.x + m.ux * a - m.uz * l, y, m.z + m.uz * a + m.ux * l], rings = [];
        const n = 13;
        for (let i = 0; i < n; i++) {
          const f = i / (n - 1) * (HOLE.length - 1), k = Math.min(HOLE.length - 2, Math.floor(f)), s = f - k, ex = HOLE[k][0] + (HOLE[k + 1][0] - HOLE[k][0]) * s, ey = Math.max(-0.05, HOLE[k][1] + (HOLE[k + 1][1] - HOLE[k][1]) * s);
          const g = 1.42 + rng() * 0.42, f0 = -1.1 - rng() * 1.1, b = 3.2 + rng() * 0.4, inn = 0.86 + rng() * 0.07;
          rings.push([at(ex * MOUTH.w * inn, ey * MOUTH.h * inn, f0 + 0.5), at(ex * MOUTH.w * (inn + g) / 2, ey * MOUTH.h * (inn + g) / 2, f0 - 0.25), at(ex * MOUTH.w * g, ey * MOUTH.h * g, f0 + 0.9), at(ex * MOUTH.w * g, ey * MOUTH.h * g, b), at(ex * MOUTH.w * inn, ey * MOUTH.h * inn, b)]);
        }
        for (let i = 1; i < n; i++) for (let k = 0; k < 5; k++) {
          const a = rings[i - 1][k], b = rings[i - 1][(k + 1) % 5], c = rings[i][(k + 1) % 5], d = rings[i][k], q = tones[Math.floor(rng() * tones.length)], l = (k === 4 ? 0.5 : 0.82) + rng() * 0.2, t = [q[0] * l, q[1] * l, q[2] * l];
          tri3(a, b, c, t); tri3(a, c, d, t);
        }
        /* fallen stones either side of the way in */
        for (let i = 0; i < 6; i++) { const e = i & 1 ? 1 : -1, r = 0.5 + rng() * 0.6, p = at(e * (MOUTH.w + 1 + rng() * 1.4), -0.05, -1.5 - rng() * 3.5); rock(tri3, p[0], p[1], p[2], r, r * 1.1, rng, tones[i % tones.length]); }
      }
    },
  };
}

const GLOW = [[0.25, 0.85, 1], [0.72, 0.4, 1], [0.3, 1, 0.62]], SHROOM = [1, 0.55, 0.2];
/* the walls, by surface nets over a field sampled only where the cave is, then the furniture */
function bakeCave(cave, seed) {
  const rng = mulberry32(seed ^ 0x6d2b), { pieces, rooms, mouths } = cave, S = 1.15;
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9, top = 0;
  for (const P of pieces) for (const o of [0, 4]) { const r = P[o + 2] + 2.5; x0 = Math.min(x0, P[o] - r); x1 = Math.max(x1, P[o] + r); z0 = Math.min(z0, P[o + 1] - r); z1 = Math.max(z1, P[o + 1] + r); top = Math.max(top, P[o + 3]); }
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, nx = Math.floor((x1 - x0) / S) + 2, nz = Math.floor((z1 - z0) / S) + 2, y0 = FLOOR - S * 0.5, ny = Math.floor((top + 2.2) / S) + 2;
  const F = new Float32Array(nx * ny * nz).fill(1), id = (i, j, k) => (k * nz + j) * nx + i;                  /* k = height */
  const idx = (i, j, k) => (k * nz + j) * nx + i;
  const field = (x, y, z, rough) => {
    let f = 9;
    for (const P of pieces) {
      const e = piece(P, x, z); if (e.d < -3) continue;
      const base = e.h * 0.34, v = y > base ? (y - base) / (e.h - base) : 0, g = (Math.sqrt(e.q * e.q + v * v) - 1) * Math.min(e.r, e.h);
      if (g < f) f = g;
    }
    return f + rough;
  };
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const x = x0 + i * S, z = z0 + j * S; let d = -9; for (const P of pieces) d = Math.max(d, piece(P, x, z).d); if (d < -2.4) continue;
    for (let k = 0; k < ny; k++) {
      const y = y0 + k * S, a = y < 2.4 ? 0.35 : 1.1, n = (noise2(x * 0.45 + y * 0.31, z * 0.45 - y * 0.23, seed) - 0.5) * a - (y < 2.4 ? 0.12 : 0);
      F[idx(i, j, k)] = Math.max(field(x, y, z, n), FLOOR - y);
    }
  }
  const pos = floats(), nor = floats(), col = floats(), glow = floats(), lamps = [];
  const inward = (x, z) => { let b = 1e9; for (const m of mouths) { const a = (x - m.x) * m.ux + (z - m.z) * m.uz, l = (z - m.z) * m.ux - (x - m.x) * m.uz, d = Math.sqrt(a * a + l * l) * (a < 0 ? 0 : 1); if (d < b) b = d; } return b; };
  /* --- furniture first, because it lights the walls --- */
  const things = [], posts = [];
  const put = (f) => things.push(f);
  const roof = (x, z) => { let y = 0; for (const P of pieces) { const e = piece(P, x, z); if (e.d <= 0) continue; const b = e.h * 0.34; y = Math.max(y, b + (e.h - b) * Math.sqrt(1 - e.q * e.q)); } return y; };
  const wall = (x, z) => { let d = -9; for (const P of pieces) d = Math.max(d, piece(P, x, z).d); return d; };
  const spike = (x, y, z, r, h, tone, g, lean = 0, u = 0) => put(() => {
    const [lx, lz] = heading(u), tip = [x + lx * lean, y + h, z + lz * lean], ring = [], tw = rng();
    for (let k = 0; k < 5; k++) { const [a, b] = heading(tw + k / 5), q = r * (0.85 + rng() * 0.3); ring.push([x + a * q, y, z + b * q]); }
    for (let k = 0; k < 5; k++) { const a = ring[k], b = ring[(k + 1) % 5], l = 0.8 + rng() * 0.35; if (h > 0) face(tip, b, a, tone, g, l); else face(tip, a, b, tone, g, l); }
  });
  const crystals = (x, z, size, hue, n) => {
    const g = GLOW[hue]; lamps.push([x, size * 0.8, z, g[0] * size, g[1] * size, g[2] * size]);
    for (let i = 0; i < n; i++) { const u = rng(), [a, b] = heading(u), d = i ? size * (0.25 + rng() * 0.4) : 0, h = size * (i ? 0.6 + rng() * 0.8 : 1.9); spike(x + a * d, 0, z + b * d, size * (i ? 0.16 : 0.27), h, [0.3, 0.3, 0.3], g, i ? h * 0.45 : 0.1, u); }
  };
  const shrooms = (x, z) => {
    lamps.push([x, 0.5, z, SHROOM[0] * 0.55, SHROOM[1] * 0.55, SHROOM[2] * 0.55]);
    for (let i = 0; i < 4; i++) { const [a, b] = heading(rng()), d = i ? 0.25 + rng() * 0.35 : 0, h = 0.3 + rng() * 0.45, px = x + a * d, pz = z + b * d; spike(px, 0, pz, 0.08, h + 0.15, [0.8, 0.75, 0.62], [0.12, 0.09, 0.05]); spike(px, h, pz, 0.24 + rng() * 0.12, 0.2, [0.5, 0.3, 0.12], SHROOM); }
  };
  rooms.forEach((R, ri) => {
    if (R.r > 8) { crystals(R.x, R.z, 1.5, ri % 3, 9); posts.push({ x: R.x, z: R.z, r: 1.3 }); }
    const n = R.r > 8 ? 26 : 9;
    for (let i = 0; i < n; i++) {
      const [a, b] = heading(rng()), d = R.r * (0.2 + 0.72 * rng()), x = R.x + a * d, z = R.z + b * d, y = roof(x, z), h = Math.min(0.9 + rng() * 2.6, y - 3); if (h < 0.4) continue;
      spike(x, y + 0.5, z, 0.22 + h * 0.1, -h - 0.5, [0.52, 0.49, 0.45], null);
    }
    const m = R.r > 8 ? 6 : 3;
    for (let i = 0; i < m; i++) {
      const [a, b] = heading((i + rng() * 0.5) / m), x = R.x + a * (R.r - 0.75), z = R.z + b * (R.r - 0.75); if (wall(x, z) > 1.1) continue;
      if (i % 3 === 2) shrooms(x, z); else crystals(x, z, 0.75 + rng() * 0.35, (ri + 1 + i) % 3, 6);
      for (let k = 0; k < 2; k++) { const [c, e] = heading(rng()), q = R.r - 0.5, px = R.x + c * q, pz = R.z + e * q; if (wall(px, pz) < 0.7) { const h = 0.7 + rng() * 1.4; spike(px, 0, pz, 0.3 + h * 0.1, h, [0.5, 0.47, 0.43], null); } }
    }
  });
  pieces.forEach((P, i) => {
    const dx = P[4] - P[0], dz = P[5] - P[1], l = Math.sqrt(dx * dx + dz * dz); if (l < 6) return;
    for (let s = i < mouths.length ? 7 : 3, k = 0; s < l; s += 6.5, k++) {
      const t = s / l, e = (k + i) & 1 ? 1 : -1, r = P[2] + (P[6] - P[2]) * t - 0.42, x = P[0] + dx * t - dz / l * r * e, z = P[1] + dz * t + dx / l * r * e; if (wall(x, z) > 0.75) continue;
      if (rng() < 0.55) shrooms(x, z); else crystals(x, z, 0.5 + rng() * 0.25, (i + k) % 3, 5);
      const q = P[2] * 0.4 * e, sx = P[0] + dx * t + dz / l * q, sz = P[1] + dz * t - dx / l * q, y = roof(sx, sz); if (y > 3.6) spike(sx, y + 0.5, sz, 0.26, -1.1, [0.5, 0.47, 0.43], null);
    }
  });
  function face(a, b, c, tone, g, l) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let qx = uy * vz - uz * vy, qy = uz * vx - ux * vz, qz = ux * vy - uy * vx; const len = Math.sqrt(qx * qx + qy * qy + qz * qz); if (len < 1e-7) return;
    qx /= len; qy /= len; qz /= len;
    const mx = (a[0] + b[0] + c[0]) / 3, my = (a[1] + b[1] + c[1]) / 3, mz = (a[2] + b[2] + c[2]) / 3;
    /* day reaches a few metres in; after that only what glows in here gives light */
    const deep = inward(mx, mz) / 6.5, day = 1 / (1 + deep * deep), dl = day < 0.03 ? 0 : day;
    let r = 0.075, gg = 0.08, bb = 0.105;
    for (const p of lamps) {
      const dx = p[0] - mx, dy = p[1] - my, dz = p[2] - mz, d2 = dx * dx + dy * dy + dz * dz; if (d2 > 260) continue;
      const w = (0.45 + 0.55 * clamp01((dx * qx + dy * qy + dz * qz) / Math.sqrt(d2 + 0.01) + 0.25)) * 1.2 / (1 + d2 / 11); r += p[3] * w; gg += p[4] * w; bb += p[5] * w;
    }
    const lit = l * (0.8 + 0.6 * (qx * 0.5 + qy * 0.7 + qz * 0.5)), e = g ? [g[0] * lit, g[1] * lit, g[2] * lit] : [tone[0] * r * l, tone[1] * gg * l, tone[2] * bb * l];
    for (const v of [a, b, c]) { pos.push3(v[0] - cx, v[1], v[2] - cz); nor.push3(qx, qy, qz); col.push3(tone[0] * dl * l, tone[1] * dl * l, tone[2] * dl * l); glow.push3(e[0], e[1], e[2]); }
  }
  /* --- surface nets: one point per cell the wall passes through, one quad per crossed edge --- */
  const V = new Map();
  const C = [0, 1].flatMap((k) => [0, 1].flatMap((j) => [0, 1].map((i) => [i, j, k])));
  const point = (i, j, k) => {
    const key = id(i, j, k); let v = V.get(key); if (v) return v;
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (let a = 0; a < 8; a++) for (let q = 1; q < 8; q <<= 1) {
      if (a & q) continue; const b = a | q, A = C[a], B = C[b], fa = F[idx(i + A[0], j + A[1], k + A[2])], fb = F[idx(i + B[0], j + B[1], k + B[2])]; if ((fa < 0) === (fb < 0)) continue;
      const t = fa / (fa - fb); sx += A[0] + (B[0] - A[0]) * t; sz += A[1] + (B[1] - A[1]) * t; sy += A[2] + (B[2] - A[2]) * t; n++;
    }
    v = [x0 + (i + sx / n) * S, y0 + (k + sy / n) * S, z0 + (j + sz / n) * S]; V.set(key, v); return v;
  };
  const inFrame = (v) => mouths.some((m) => (v[0] - m.x) * m.ux + (v[2] - m.z) * m.uz < 1.2);
  const quad = (a, b, c, d, flip) => {
    if (inFrame(a) || inFrame(b) || inFrame(c) || inFrame(d)) return;
    const t = 0.9 + 0.2 * rng(), up = Math.max(a[1], b[1], c[1], d[1]) < 0.4, tone = up ? [0.46, 0.41, 0.35] : [0.47, 0.45, 0.43];
    if (flip) { face(a, c, b, tone, null, t); face(a, d, c, tone, null, t * 0.95); } else { face(a, b, c, tone, null, t); face(a, c, d, tone, null, t * 0.95); }
  };
  for (let k = 1; k < ny - 1; k++) for (let j = 1; j < nz - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const f = F[idx(i, j, k)] < 0;
    if (f !== F[idx(i + 1, j, k)] < 0) quad(point(i, j - 1, k - 1), point(i, j, k - 1), point(i, j, k), point(i, j - 1, k), !f);
    if (f !== F[idx(i, j + 1, k)] < 0) quad(point(i - 1, j, k - 1), point(i - 1, j, k), point(i, j, k), point(i, j, k - 1), !f);
  }
  for (let k = 0; k < ny - 1; k++) for (let j = 1; j < nz - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const f = F[idx(i, j, k)] < 0;
    if (f !== F[idx(i, j, k + 1)] < 0) quad(point(i - 1, j - 1, k), point(i, j - 1, k), point(i, j, k), point(i - 1, j, k), !f);
  }
  /* the threshold: floor from the cliff's face to where the walls begin */
  for (const m of mouths) for (let s = 0; s < 3; s++) {
    const at = (l, a) => [m.x + m.ux * a - m.uz * l, FLOOR + 0.02, m.z + m.uz * a + m.ux * l], a0 = -0.3 + s, a1 = a0 + 1.05, w = MOUTH.w * 1.05;
    face(at(-w, a0), at(w, a0), at(w, a1), [0.46, 0.41, 0.35], null, 1); face(at(-w, a0), at(w, a1), at(-w, a1), [0.46, 0.41, 0.35], null, 0.95);
  }
  const walls = pos.length / 9;
  things.forEach((f) => f());
  return { x: cx, z: cz, x0, x1, z0, z1, position: pos.done(), normal: nor.done(), color: col.done(), glow: glow.done(), triangles: pos.length / 9, walls, mouths, rooms, pieces, posts };
}

function buildMassif(ms, keepOut, seed, spring, wantCave, blocked, attempt = 0) {
  const rng = mulberry32(seed), lines = skeleton(ms, rng, spring), nl = lines.length;
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
  ms.forEach((m) => { const R = m.f; x0 = Math.min(x0, m.x - R); x1 = Math.max(x1, m.x + R); z0 = Math.min(z0, m.z - R); z1 = Math.max(z1, m.z + R); });
  const main = ms.reduce((a, b) => (b.h > a.h ? b : a));
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, side = Math.max(x1 - x0, z1 - z0) + 8, cell = side / N;
  const ox = cx - side / 2, oz = cz - side / 2;
  const depth = (x, z) => footDepth(ms, keepOut, x, z);
  /* the beck: from high in the gully to the foot */
  let beck = null;
  if (spring) {
    const m = spring.m, dx = spring.x - m.x, dz = spring.z - m.z, l = Math.sqrt(dx * dx + dz * dz) || 1, R = m.f;
    beck = { x: m.x + dx / l * R * 0.42, z: m.z + dz / l * R * 0.42, ux: dx / l, uz: dz / l, len: R * 0.58 };
  }
  const beckDist = (x, z) => {
    const px = x - beck.x, pz = z - beck.z, s = Math.max(0, Math.min(beck.len, px * beck.ux + pz * beck.uz));
    const dx = px - beck.ux * s, dz = pz - beck.uz * s; return Math.sqrt(dx * dx + dz * dz);
  };
  function natural(x, z, t, plain) {
    if (t <= 0) return 0;
    const lean = 0.95 + 0.85 * noise2(x * 0.017 + 3, z * 0.017 - 5, seed);
    let h = 0;
    /* the gully floors climb towards the summit too */
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i], dx = x - m.x, dz = z - m.z, q = 1 - Math.sqrt(dx * dx + dz * dz) / (m.f);
      if (q > 0) { const v = m.h * q * (0.27 + 0.45 * q); if (v > h) h = v; }
    }
    for (let i = 0; i < nl; i++) {
      const L = lines[i], hi = L[5] > 0 ? L[2] + L[5] : L[2]; if (hi <= h || hi - lean * Math.max(L[7] - x, x - L[8], L[9] - z, z - L[10]) <= h) continue;
      const px = x - L[0], pz = z - L[1]; let s = (px * L[3] + pz * L[4]) * L[6]; s = s < 0 ? 0 : s > 1 ? 1 : s;
      const top = L[2] + L[5] * s; if (top <= h) continue;
      const dx = px - L[3] * s, dz = pz - L[4] * s, v = top - lean * Math.sqrt(dx * dx + dz * dz);
      if (v > h) h = v;
    }
    const rough = clamp01(h / 45);
    if (!plain) h += rough * ((crease(x * 0.031, z * 0.031, seed ^ 0x51) - 0.4) * 15 + (crease(x * 0.075 + 9, z * 0.075, seed ^ 0x77) - 0.4) * 7);
    if (beck) { const d = beckDist(x, z); if (d < 9) h -= (1 - d / 9) * 5 * clamp01(h / 12); }
    /* the foot runs out into the plain, then as steep as rock can stand */
    const foot = t * 0.2, e = t - 3;
    if (e <= 0) return foot;
    const least = foot + e * 0.42 + (e < 14 ? 0 : (e - 14) * 0.2), most = foot + e * (0.8 + 0.055 * e);
    return h < least ? least : h > most ? most : h;
  }

  /* --- level summits --- */
  const tops = [];
  ms.forEach((m) => {
    const r = m === main ? 6.5 : 4.2, h = Math.floor(m.h * 97 + 0.5) / 100;
    if (natural(m.x + 3, m.z, 50, true) > h + 6 || natural(m.x - 3, m.z, 50, true) > h + 6) return;   /* buried in a bigger neighbour */
    tops.push({ x: m.x, z: m.z, r, h, main: m === main });
  });
  /* --- trails: follow the contour while losing height, two of them half a turn apart --- */
  const top = tops.find((t) => t.main);
  function trace(aim, hand, grade) {
    const out = [];
    for (let n = 0; n < 2; n++) {
      const [ux, uz] = heading(aim + n / 2), p = [[top.x, top.z, top.h]];
      let x = top.x + ux * (top.r - TRAIL), z = top.z + uz * (top.r - TRAIL), y = top.h, vx = ux, vz = uz;
      for (let i = 0; i < 420; i++) {
        p.push([x, z, y]);
        const t = depth(x, z); if (y < 0.75 || t < 2.5) { p.down = y < 6; break; }
        if (i > 2) {
          const e = 6, a = natural(x + e, z, depth(x + e, z), true), b = natural(x - e, z, depth(x - e, z), true), c = natural(x, z + e, depth(x, z + e), true), d = natural(x, z - e, depth(x, z - e), true);
          let gx = (a - b) / (2 * e), gz = (c - d) / (2 * e); const g = Math.sqrt(gx * gx + gz * gz) || 1e-6; gx /= g; gz /= g;
          const miss = (y - (a + b + c + d) / 4) / (Math.max(g, 0.5) * 9), k = miss < -1.3 ? -1.3 : miss > 1.3 ? 1.3 : miss;
          const wx = -gz * hand + gx * k, wz = gx * hand + gz * k, l = Math.sqrt(wx * wx + wz * wz) || 1;
          vx += (wx / l - vx) * 0.4; vz += (wz / l - vz) * 0.4; const q = Math.sqrt(vx * vx + vz * vz) || 1; vx /= q; vz /= q;
        }
        x += vx * 2.5; z += vz * 2.5; y -= (i < 3 ? 0.36 : grade) * 2.5;
      }
      /* run out on to the plain */
      for (let i = 0; i < 12 && depth(x, z) > -1; i++) {
        const e = 0.5, gx = depth(x + e, z) - depth(x - e, z), gz = depth(x, z + e) - depth(x, z - e), g = Math.sqrt(gx * gx + gz * gz) || 1;
        x -= gx / g * 1.5; z -= gz / g * 1.5; p.push([x, z, Math.max(0, Math.min(y, depth(x, z) * 0.2))]);
      }
      out.push(p);
    }
    return out;
  }
  /* places where a trail would cut away another stretch of trail, or where it never got down */
  function clashes(two) {
    let bad = 0; const [P, Q] = two;
    for (const p of two) if (!p.down) bad += 50;
    for (let a = 0; a < 3; a++) {
      const A = a === 1 ? Q : P, B = a === 2 ? Q : a === 1 ? Q : P;
      for (let i = 3; i < A.length; i++) for (let j = a === 2 ? 3 : i + 5; j < B.length; j++) {
        const dy = Math.abs(A[i][2] - B[j][2]); if (dy < 1.2) continue;
        const dx = A[i][0] - B[j][0]; if (dx > 13 || dx < -13) continue;
        const dz = A[i][1] - B[j][1], d = Math.sqrt(dx * dx + dz * dz); if (d < 4.5 + Math.min(dy * 0.4, 3)) bad++;
      }
    }
    return bad;
  }
  let routes = null, least = 1e9;
  for (let i = 0; i < attempt * 7; i++) rng();
  for (let i = 0; i < 16 && least > 0; i++) {
    const two = trace(rng(), i & 1 ? -1 : 1, GRADE + (i % 3) * 0.03), bad = clashes(two);
    if (bad < least) { least = bad; routes = two; }
  }
  const cave = wantCave ? planCave({ ms, depth, routes, rng, blocked, through: wantCave === 2, beckDist: beck && beckDist }) : null;

  const spot = { d: 0, y: 0 };
  /* nearest point of a trail, looking a few pieces either side of piece i */
  function onTrail(p, i, x, z) {
    let bd = 1e9, y = 0;
    for (let q = Math.max(1, i - 3); q <= Math.min(p.length - 1, i + 3); q++) {
      const a = p[q - 1], b = p[q], dx = b[0] - a[0], dz = b[1] - a[1], s = clamp01(((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1));
      const ex = x - a[0] - dx * s, ez = z - a[1] - dz * s, d = ex * ex + ez * ez;
      if (d < bd) { bd = d; y = a[2] + (b[2] - a[2]) * s; }
    }
    spot.d = Math.sqrt(bd); spot.y = y;
  }
  /* cut and fill: level within w of the line, then banks as steep as they need to be */
  const bank = (h, y, over, up, down) => (over <= 0 ? y : h > y + over * up ? y + over * up : h < y - over * down ? y - over * down : h);
  function heightAt(x, z, t, k) {
    if (t <= 0) return 0;
    let h = natural(x, z, t, false);
    if (cave) h = cave.hold(x, z, h);
    for (let i = 0; i < tops.length; i++) {
      const q = tops[i], dx = x - q.x, dz = z - q.z, d = Math.sqrt(dx * dx + dz * dz);
      if (d < q.r + 9) h = bank(h, q.h, d - q.r, 0.25, 2.4);
    }
    /* the nearer trail has the last word */
    let first = 0; if (near[0][k] && near[1][k]) { onTrail(routes[0], near[0][k], x, z); const d = spot.d; onTrail(routes[1], near[1][k], x, z); first = spot.d < d ? 0 : 1; }
    for (let n = 0; n < 2; n++) {
      const r = n ? 1 - first : first; if (!near[r][k]) continue;
      onTrail(routes[r], near[r][k], x, z); h = bank(h, spot.y, spot.d - TRAIL, 2.3, 2.3);
    }
    if (cave) h = cave.mouthLand(x, z, h);
    return h;
  }

  const BAND = cell * 0.8;
  /* --- grid points: where they stand, how deep, how high --- */
  const X = new Float64Array(W * W), Z = new Float64Array(W * W), T = new Float64Array(W * W), H = new Float64Array(W * W), known = new Uint8Array(W * W);
  const keep = new Uint8Array(W * W);
  /* which piece of which trail passes near each grid point (0 = none) */
  const near = routes.map((p) => {
    const n = new Uint16Array(W * W), D = new Float32Array(W * W).fill(TRAIL + 13), reach = TRAIL + 13;
    for (let q = 1; q < p.length; q++) {
      const x = (p[q - 1][0] + p[q][0]) / 2, z = (p[q - 1][1] + p[q][1]) / 2;
      const i0 = Math.max(0, Math.floor((x - reach - ox) / cell)), i1 = Math.min(N, Math.floor((x + reach - ox) / cell) + 1), j0 = Math.max(0, Math.floor((z - reach - oz) / cell)), j1 = Math.min(N, Math.floor((z + reach - oz) / cell) + 1);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const dx = ox + i * cell - x, dz = oz + j * cell - z, d = Math.sqrt(dx * dx + dz * dz), k = j * W + i;
        if (d < D[k]) { D[k] = d; n[k] = q; if (d < TRAIL + cell * 1.1 + 1.3) keep[k] = 1; }
      }
    }
    return n;
  });
  tops.forEach((q) => {
    const c = Math.floor((q.x - ox) / cell + 0.5), e = Math.floor((q.z - oz) / cell + 0.5), r = Math.floor(q.r / cell) + 1;
    for (let j = e - r; j <= e + r; j++) for (let i = c - r; i <= c + r; i++) keep[j * W + i] = 1;
  });
  if (cave) for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) if (cave.fine(ox + i * cell, oz + j * cell)) keep[j * W + i] = 1;
  const nudgeTo = (i, tx, tz, limit) => {
    const dx = tx - X[i], dz = tz - Z[i], d = Math.sqrt(dx * dx + dz * dz), k = d > limit ? limit / d : 1;
    X[i] += dx * k; Z[i] += dz * k;
  };
  /* next to the finest triangles a point may only move as far as they allow */
  const keepNear = (i, j) => { for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (i + a >= 0 && j + b >= 0 && i + a < W && j + b < W && keep[(j + b) * W + i + a]) return true; return false; };
  for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
    const k = j * W + i; let x = ox + i * cell, z = oz + j * cell;
    X[k] = x; Z[k] = z; T[k] = depth(x, z);
    if (T[k] < -3 * cell) continue;
    if (T[k] < BAND + cell) {
      /* near the line: stand on it if it is close, or it is cut below */
      if (Math.abs(T[k]) < 0.34 * cell) {
        for (let n = 0; n < 3; n++) {
          const e = 0.05, t = depth(x, z), gx = depth(x + e, z) - depth(x - e, z), gz = depth(x, z + e) - depth(x, z - e), g = (gx * gx + gz * gz) / (2 * e); if (g < 1e-6) break;
          x -= gx / g * t; z -= gz / g * t;
        }
        const t = depth(x, z);
        const ex = x - X[k], ez = z - Z[k];
        if (Math.abs(t) < 0.01 && ex * ex + ez * ez < 0.16 * cell * cell) { X[k] = x; Z[k] = z; T[k] = 0; }
      } else if (T[k] > 0) {
        X[k] += (hash2(i, j, seed ^ 0x11) - 0.5) * 0.4 * cell; Z[k] += (hash2(i, j, seed ^ 0x22) - 0.5) * 0.4 * cell; T[k] = depth(X[k], Z[k]);
        if (T[k] < 0) { X[k] = x; Z[k] = z; T[k] = depth(x, z); }
      }
      H[k] = heightAt(X[k], Z[k], T[k], k); known[k] = 1;
    } else if (keep[k]) {
      X[k] += (hash2(i, j, seed ^ 0x11) - 0.5) * 0.3 * cell; Z[k] += (hash2(i, j, seed ^ 0x22) - 0.5) * 0.3 * cell;
      if (cave) cave.square(X, Z, k, 0.3 * cell);
      T[k] = depth(X[k], Z[k]); H[k] = heightAt(X[k], Z[k], T[k], k); known[k] = 1;
    } else if (!(i & 1) && !(j & 1)) {
      /* inside: slide onto a crest line if one passes close by, else wander */
      let bd = 1e9, bx = 0, bz = 0;
      for (let q = 0; q < nl; q++) {
        const L = lines[q]; if (x < L[7] - cell || x > L[8] + cell || z < L[9] - cell || z > L[10] + cell) continue;
        const px = x - L[0], pz = z - L[1], s = clamp01((px * L[3] + pz * L[4]) * L[6]), dx = px - L[3] * s, dz = pz - L[4] * s, d = dx * dx + dz * dz;
        if (d < bd) { bd = d; bx = x - dx; bz = z - dz; }
      }
      if (keepNear(i, j)) { X[k] += (hash2(i, j, seed ^ 0x11) - 0.5) * 0.3 * cell; Z[k] += (hash2(i, j, seed ^ 0x22) - 0.5) * 0.3 * cell; }
      else if (bd < cell * cell) nudgeTo(k, bx, bz, 0.62 * cell);
      else { X[k] += (hash2(i, j, seed ^ 0x11) - 0.5) * 0.9 * cell; Z[k] += (hash2(i, j, seed ^ 0x22) - 0.5) * 0.9 * cell; }
      T[k] = depth(X[k], Z[k]); H[k] = heightAt(X[k], Z[k], T[k], k); known[k] = 1;
    }
  }
  /* --- which midpoints does the mesh need? smallest triangles first, each
         wanted midpoint also asks for the ones its parents need --- */
  const split = new Uint8Array(W * W);
  for (let s = 1; s < N; s *= 2) {
    /* edge midpoints of cells 2s wide: hypotenuse of the triangles with legs s*sqrt2 */
    for (let j = 0; j < W; j += s) for (let i = 0; i < W; i += s) {
      const oi = (i / s) & 1, oj = (j / s) & 1; if (oi === oj) continue;
      const k = j * W + i, a = oi ? k - s : k - s * W, b = oi ? k + s : k + s * W;
      if (s > 1) {
        const h = s >> 1;
        if ((i >= h && ((j >= h && split[k - h * W - h]) || (j + h < W && split[k + h * W - h]))) || (i + h < W && ((j >= h && split[k - h * W + h]) || (j + h < W && split[k + h * W + h])))) { split[k] = 1; continue; }
      }
      split[k] = want(k, a, b, s);
    }
    /* cell centres: hypotenuse of the triangles with legs 2s */
    for (let j = s; j < W; j += 2 * s) for (let i = s; i < W; i += 2 * s) {
      const k = j * W + i;
      if (split[k - s] || split[k + s] || split[k - s * W] || split[k + s * W]) { split[k] = 1; continue; }
      const fall = ((((i - s) / (2 * s)) + ((j - s) / (2 * s))) & 1) === 0;
      split[k] = want(k, fall ? k - s * W - s : k - s * W + s, fall ? k + s * W + s : k + s * W - s, s);
    }
  }
  function want(k, a, b, s) {
    if (keep[k] && T[k] > -2 * cell) return 1;
    if (T[k] < -s * 2.2 * cell) return 0;
    if (T[k] < BAND + s * cell) return 1;
    if (!known[k]) return 0;
    if (s > 4) return 1;
    return Math.abs(H[k] - (H[a] + H[b]) / 2) > ERR ? 1 : 0;
  }

  /* A cell centre is used whenever a smaller neighbour asks for it, also where
     no height was worked out above. Left at 0 it became a shaft to the valley
     floor, a few metres wide, that a climber fell into and could not leave. */
  for (let k = 0; k < W * W; k++) if (split[k] && !known[k] && T[k] > 0) { T[k] = depth(X[k], Z[k]); H[k] = heightAt(X[k], Z[k], T[k], k); known[k] = 1; }

  /* --- triangles --- */
  const pos = floats(), nor = floats(), col = floats(), skin = floats();
  let minY = 0, maxY = 0;
  const relief = (x, z) => {
    const i = 2 * Math.floor((x - ox) / cell / 2 + 0.5), j = 2 * Math.floor((z - oz) / cell / 2 + 0.5), r = 6;
    if (i < r || j < r || i + r >= W || j + r >= W) return 0;
    const k = j * W + i, a = k - r, b = k + r, c = k - r * W, d = k + r * W;
    if (!(known[a] && known[b] && known[c] && known[d] && known[k])) return 0;
    return H[k] - (H[a] + H[b] + H[c] + H[d]) / 4;
  };
  function paint(mx, y, mz, ny, t) {
    const gk = Math.floor((mz - oz) / cell + 0.5) * W + Math.floor((mx - ox) / cell + 0.5);
    let trail = 99; for (let r = 0; r < 2; r++) if (near[r][gk]) { onTrail(routes[r], near[r][gk], mx, mz); if (spot.d < trail) trail = spot.d; }
    const wx = mx, wz = mz, n1 = noise2(wx * 0.045, wz * 0.045, seed ^ 0x99), pick = hash2(Math.floor(wx * 7), Math.floor(wz * 7), seed), rel = relief(mx, mz);
    let c, light = 0.94 + pick * 0.12;
    const wet = beck ? beckDist(mx, mz) : 99;
    const line = 92 + (n1 - 0.5) * 46, snow = (y - line) / 42 + (ny - 0.56) * 3.4 - clamp01(-rel / 30) * -0.25;
    if (trail < TRAIL - 0.2 && y > 0.3 && ny > 0.8) c = TONE.trail[Math.floor(pick * 3)];
    else if (wet < cell * 0.75 && y < 70 && t > 0.2) { c = TONE.beck[pick < 0.4 ? 1 : 0]; }
    else if (snow > 0) c = TONE.snow[pick < 0.35 ? 1 : 0];
    else if (y < 6 + n1 * 34 && ny > 0.66 + 0.004 * y) c = TONE.grass[Math.floor(pick * 3)];
    else if ((y < 34 + n1 * 24 && ny > 0.62) || y < 2.5) c = TONE.scree[Math.floor(pick * 3)];
    else {
      /* tilted beds of darker and warmer rock */
      const bed = Math.floor((y + wx * 0.16 - wz * 0.1 + n1 * 7) / 9);
      c = TONE.rock[Math.floor(hash2(bed, 5, seed) * 6)];
    }
    light *= 1 + (rel < 0 ? Math.max(-0.3, rel * 0.011) : Math.min(0.1, rel * 0.004));
    return [Math.min(1, c[0] * light), Math.min(1, c[1] * light), Math.min(1, c[2] * light)];
  }
  function tri(ax, ay, az, bx, by, bz, qx, qy, qz, tint) {
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = qx - ax, vy = qy - ay, vz = qz - az;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (l < 1e-9) return;
    nx /= l; ny /= l; nz /= l;
    const mx = (ax + bx + qx) / 3, my = (ay + by + qy) / 3, mz = (az + bz + qz) / 3;
    const c = tint || paint(mx, my, mz, ny, depth(mx, mz));
    pos.push3(ax - cx, ay, az - cz); pos.push3(bx - cx, by, bz - cz); pos.push3(qx - cx, qy, qz - cz);
    for (let i = 0; i < 3; i++) { nor.push3(nx, ny, nz); col.push3(c[0], c[1], c[2]); }
    maxY = Math.max(maxY, ay, by, qy); minY = Math.min(minY, ay, by, qy);
  }
  /* where the blocking line crosses the edge a-b (a inside, b outside), the same from both sides */
  const cut = (a, b) => {
    let lo = 0, hi = 1;
    for (let i = 0; i < 14; i++) { const m = (lo + hi) / 2; if (depth(X[a] + (X[b] - X[a]) * m, Z[a] + (Z[b] - Z[a]) * m) > 0) lo = m; else hi = m; }
    return [X[a] + (X[b] - X[a]) * lo, 0, Z[a] + (Z[b] - Z[a]) * lo];
  };
  const P = (k) => [X[k], H[k], Z[k]];
  const T3 = (p, q, r) => {
    skin.push3(p[0] - cx, p[1], p[2] - cz); skin.push3(q[0] - cx, q[1], q[2] - cz); skin.push3(r[0] - cx, r[1], r[2] - cz);
    if (cave && cave.pierce(p, q, r, tri3)) return;
    tri3(p, q, r);
  };
  const tri3 = (p, q, r, tint) => tri(p[0], p[1], p[2], q[0], q[1], q[2], r[0], r[1], r[2], tint);
  function emit(a, b, c) {
    if (X[a] * (Z[b] - Z[c]) + X[b] * (Z[c] - Z[a]) + X[c] * (Z[a] - Z[b]) > 0) { const q = b; b = c; c = q; }   /* face up */
    const v = [a, b, c], ins = v.filter((k) => T[k] > 0).length, outs = v.filter((k) => T[k] < 0).length;
    if (!ins) return;
    if (!outs) { T3(P(a), P(b), P(c)); return; }
    const poly = [];
    for (let i = 0; i < 3; i++) {
      const p = v[i], q = v[(i + 1) % 3];
      if (T[p] >= 0) poly.push(P(p));
      if (T[p] > 0 && T[q] < 0) poly.push(cut(p, q)); else if (T[p] < 0 && T[q] > 0) poly.push(cut(q, p));
    }
    for (let i = 2; i < poly.length; i++) T3(poly[0], poly[i - 1], poly[i]);
  }
  (function walk(ax, ay, bx, by, qx, qy) {
    /* a-b is the hypotenuse, q the right angle */
    const mx = (ax + bx) >> 1, my = (ay + by) >> 1;
    if (Math.abs(ax - qx) + Math.abs(ay - qy) > 1 && split[my * W + mx]) { walk(qx, qy, ax, ay, mx, my); walk(bx, by, qx, qy, mx, my); }
    else emit(ay * W + ax, by * W + bx, qy * W + qx);
    return walk;
  })(0, 0, N, N, N, 0)(N, N, 0, 0, 0, N);
  const land = pos.length / 9;

  if (cave) cave.frames(tri3, TONE.rock);
  /* a cairn at the edge of each top */
  const posts = [];
  tops.forEach((q) => {
    const [ux, uz] = heading(rng()), x = q.x + ux * (q.r - 1.6), z = q.z + uz * (q.r - 1.6); let y = q.h - 0.1, s = q.main ? 0.85 : 0.55;
    posts.push({ x, z, r: s, y: q.h });
    for (let i = 0; i < 5; i++) { rock(tri3, x + (rng() - 0.5) * 0.12, y, z + (rng() - 0.5) * 0.12, s, s * 0.62, rng, TONE.scree[i % 3]); y += s * 0.5; s *= 0.78; }
  });
  return { x: cx, z: cz, half: side / 2, position: pos.done(), normal: nor.done(), color: col.done(), triangles: pos.length / 9, land, minY, maxY, tops, routes, posts, cave, clashes: least, skin: index(skin.done(), side / 2) };
}

/* a squat faceted stone standing on y */
function rock(tri3, x, y, z, r, h, rng, tone) {
  const lo = [], hi = [], tw = rng(), n = 6;
  for (let k = 0; k < n; k++) {
    const [a, b] = heading(tw + k / n), q = r * (0.85 + 0.3 * rng()), w = r * (0.5 + 0.25 * rng());
    lo.push([x + a * q, y, z + b * q]); hi.push([x + a * w, y + h * (0.8 + 0.25 * rng()), z + b * w]);
  }
  const top = [x, y + h * 1.05, z];
  for (let k = 0; k < n; k++) {
    const q = (k + 1) % n, l = 0.84 + 0.24 * rng(), c = [tone[0] * l, tone[1] * l, tone[2] * l], d = [c[0] * 0.85, c[1] * 0.85, c[2] * 0.85];
    tri3(top, hi[q], hi[k], c); tri3(hi[k], hi[q], lo[q], d); tri3(hi[k], lo[q], lo[k], d);
  }
}

/* the drawn facets, bucketed on a grid so the one under a point is found at once */
const G = 72;
function index(v, half) {
  const start = new Uint32Array(G * G + 1), n = v.length / 9, size = 2 * half / G;
  const at = (q) => Math.max(0, Math.min(G - 1, Math.floor((q + half) / size)));
  const each = (f) => {
    for (let t = 0; t < n; t++) {
      const o = t * 9, i0 = at(Math.min(v[o], v[o + 3], v[o + 6])), i1 = at(Math.max(v[o], v[o + 3], v[o + 6])), j0 = at(Math.min(v[o + 2], v[o + 5], v[o + 8])), j1 = at(Math.max(v[o + 2], v[o + 5], v[o + 8]));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) f(j * G + i, t);
    }
  };
  each((b) => { start[b + 1]++; });
  for (let b = 0; b < G * G; b++) start[b + 1] += start[b];
  const fill = start.slice(), list = new Uint16Array(start[G * G]);
  each((b, t) => { list[fill[b]++] = t; });
  return { v, start, list, size };
}

/* FNV-1a over all vertices, rounded to centimetres: the same on every machine */
export function fingerprint(massifs) {
  let h = 2166136261 >>> 0;
  for (const m of massifs) for (let i = 0; i < m.position.length; i++) {
    const v = Math.floor(m.position[i] * 100 + 0.5) | 0;
    h = Math.imul(h ^ (v & 255), 16777619); h = Math.imul(h ^ (v >> 8 & 255), 16777619); h = Math.imul(h ^ (v >> 16 & 255), 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/* leaves the facet under (px,pz) in fv/fo and the place on it in fs/ft */
let fv = null, fo = 0, fs = 0, ft = 0;
function locate(S, half, px, pz) {
  fv = null;
  const v = S.v, b = Math.floor((pz + half) / S.size) * G + Math.floor((px + half) / S.size);
  let best = -1e-4;
  for (let q = S.start[b]; q < S.start[b + 1]; q++) {
    const k = S.list[q] * 9, ax = v[k], az = v[k + 2], ux = v[k + 3] - ax, uz = v[k + 5] - az, wx = v[k + 6] - ax, wz = v[k + 8] - az, D = ux * wz - uz * wx; if (D === 0) continue;
    const s = ((px - ax) * wz - (pz - az) * wx) / D, t = (ux * (pz - az) - uz * (px - ax)) / D, in_ = Math.min(s, t, 1 - s - t);
    if (in_ > best) { best = in_; fv = v; fo = k; fs = s; ft = t; if (in_ >= 0) return true; }
  }
  return fv !== null;
}
const landing = () => fv[fo + 1] + (fv[fo + 4] - fv[fo + 1]) * fs + (fv[fo + 7] - fv[fo + 1]) * ft;

/* Walk both trails on the finished facets, a pace at a time: the middle or a
   or a step to one side of it must be gentle enough. Returns how often it was not. */
const STEEP = 0.76;                /* tan 37 */
function badSteps(m) {
  let bad = 0;
  for (const p of m.routes) for (let q = 1; q < p.length; q++) {
    const a = p[q - 1], b = p[q], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.sqrt(dx * dx + dz * dz) || 1;
    for (let s = 0; s < l; s += 0.8) {
      let ok = 0;
      for (let side = 0; side < 3 && ok < 1; side++) {
        const o = side === 0 ? 0 : side === 1 ? 1 : -1, x = a[0] + dx * s / l - dz / l * o - m.x, z = a[1] + dz * s / l + dx / l * o - m.z;
        if (!locate(m.skin, m.half, x, z)) { ok = 2; break; }
        if (Math.abs(landing() - (a[2] + (b[2] - a[2]) * s / l)) > 1.6) continue;
        const v = fv, k = fo, ux = v[k + 3] - v[k], uy = v[k + 4] - v[k + 1], uz = v[k + 5] - v[k + 2], wx = v[k + 6] - v[k], wy = v[k + 7] - v[k + 1], wz = v[k + 8] - v[k + 2];
        const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx; if (nx * nx + nz * nz < STEEP * STEEP * ny * ny) ok++;
      }
      if (ok < 1) bad++;
    }
  }
  return bad;
}

const NONE = [], HUGE = [{ x: 0, z: 0, f: 1e7 }];
const nearest = (k, m) => clamp01(((m.x - k[0]) * k[2] + (m.z - k[1]) * k[3]) * k[4]);
const cm = (v) => Math.floor(v * 100 + 0.5) / 100;
export function createMountains(seed, plan, o = {}) {
  const now = () => (typeof performance !== 'undefined' ? performance.now() : 0), t0 = now();
  /* whole centimetres: the plan was laid out with Math.cos, whose last digit may differ between browsers */
  const mounts = plan.map((m) => ({ x: cm(m.x), z: cm(m.z), r: cm(m.r), h: cm(m.h) }));
  mounts.forEach((m) => { m.f = m.r + 5; m.h = cm(m.h * PEAK); });
  const springs = (o.springs || []).map((s) => {
    let m = null, b = 1e9;
    for (const q of mounts) { const dx = q.x - s.x, dz = q.z - s.z, d = Math.sqrt(dx * dx + dz * dz) - q.f; if (d < b) { b = d; m = q; } }
    return { x: s.x, z: s.z, m };
  });
  const avoid = o.avoid || [], rivers = o.rivers || [];
  const strips = avoid.map((a) => [a.x, a.z, 0, 0, 0, a.r + 3]);
  for (const R of rivers) for (let i = 1; i < R.pts.length; i++) {
    const p = R.pts[i - 1], q = R.pts[i], dx = q[0] - p[0], dz = q[1] - p[1]; strips.push([p[0], p[1], dx, dz, 1 / (dx * dx + dz * dz || 1), R.w / 2 + 4]);
  }
  /* the caves go to the first massifs that have room: the first gets the one with two mouths */
  const massifs = [], caves = []; let want = 2;
  clusterMounts(mounts).forEach((ids, c) => {
    const ms = ids.map((i) => mounts[i]), keepOut = strips.filter((k) => footDepth(ms, NONE, k[0] + k[2] * nearest(k, ms[0]), k[1] + k[3] * nearest(k, ms[0])) > -190), blocked = (x, z) => footDepth(HUGE, keepOut, x, z) < 2, s = (Math.imul(seed ^ 0x3a7c91e5, 0x9e3779b1) + Math.imul(c + 1, 0x85ebca77)) | 0;
    const spring = springs.find((q) => ms.includes(q.m)) || null;
    let m = buildMassif(ms, keepOut, s, spring, want, blocked); m.bad = badSteps(m);
    /* a trail the mesh did not carry somewhere: lay both out again */
    for (let i = 1; i < 5 && m.bad > 1; i++) { const n = buildMassif(ms, keepOut, s, spring, want, blocked, i); n.bad = badSteps(n); if (n.bad < m.bad) m = n; m.tries = i + 1; }
    if (m.cave) { const v = bakeCave(m.cave, s); v.massif = c; caves.push(v); m.cave = null; if (want) want = caves.length > 1 ? 0 : v.mouths.length > 1 ? 1 : 2; }
    massifs.push(m);
  });

  /* --- the facet under a point --- */
  const facet = (x, z) => { for (let i = 0; i < massifs.length; i++) { const m = massifs[i], px = x - m.x, pz = z - m.z; if (px > -m.half && px < m.half && pz > -m.half && pz < m.half) return locate(m.skin, m.half, px, pz); } fv = null; return false; };
  const heightAt = (x, z) => (facet(x, z) ? landing() : 0);
  const _n = { x: 0, y: 1, z: 0 };
  function normalAt(x, z, out = _n) {
    out.x = 0; out.y = 1; out.z = 0; if (!facet(x, z)) return out;
    const v = fv, k = fo, ux = v[k + 3] - v[k], uy = v[k + 4] - v[k + 1], uz = v[k + 5] - v[k + 2], wx = v[k + 6] - v[k], wy = v[k + 7] - v[k + 1], wz = v[k + 8] - v[k + 2];
    let a = uy * wz - uz * wy, b = uz * wx - ux * wz, c = ux * wy - uy * wx; const l = (b < 0 ? -1 : 1) / Math.sqrt(a * a + b * b + c * c);
    out.x = a * l; out.y = b * l; out.z = c * l; return out;
  }
  const slopeAt = (x, z) => { const n = normalAt(x, z, _n); return Math.sqrt(n.x * n.x + n.z * n.z) / Math.max(n.y, 1e-6); };
  const near = (x, z, pad = 0) => { for (let i = 0; i < massifs.length; i++) { const m = massifs[i], r = m.half + pad; if (Math.abs(x - m.x) < r && Math.abs(z - m.z) < r) return true; } return false; };

  /* --- caves --- */
  const along = (m, x, z) => (x - m.x) * m.ux + (z - m.z) * m.uz, across = (m, x, z) => (z - m.z) * m.ux - (x - m.x) * m.uz;
  let atMouth = null;
  /* the cave whose box holds the point; atMouth = the mouth it stands in, if any */
  function caveAt(x, z) {
    atMouth = null;
    for (let i = 0; i < caves.length; i++) {
      const c = caves[i]; if (x < c.x0 || x > c.x1 || z < c.z0 || z > c.z1) continue;
      for (let q = 0; q < c.mouths.length; q++) { const m = c.mouths[q], a = along(m, x, z), l = across(m, x, z); if (a < 3.4 && a > -FACE && l < 5 && l > -5) { atMouth = m; break; } }
      return c;
    }
    return null;
  }
  function caveDepth(x, z) {
    const c = caveAt(x, z); if (!c) return -1;
    if (atMouth) { const a = along(atMouth, x, z), l = Math.abs(across(atMouth, x, z)), d = MOUTH.clearW - l; return a + PORCH < d ? a + PORCH : d; }
    let d = -1; for (let i = 0; i < c.pieces.length; i++) { const e = piece(c.pieces[i], x, z); if (e.d > d) d = e.d; }
    return d;
  }
  function insideAt(x, z) {
    if (caveDepth(x, z) <= 0) return 0;
    const c = caveAt(x, z); let b = 1e9; if (atMouth && along(atMouth, x, z) < 0) return 0;
    for (let q = 0; q < c.mouths.length; q++) { const m = c.mouths[q], dx = x - m.x, dz = z - m.z, d = Math.sqrt(dx * dx + dz * dz); if (d < b) b = d; }
    return step(0.5, 16, b);
  }
  function roofAt(x, z) {
    if (caveDepth(x, z) <= 0) return 0;
    if (atMouth) return MOUTH.h * 0.84;
    const c = caveAt(x, z); let y = 0;
    for (let i = 0; i < c.pieces.length; i++) { const e = piece(c.pieces[i], x, z); if (e.d <= 0) continue; const b = e.h * 0.34, v = b + (e.h - b) * Math.sqrt(1 - e.q * e.q); if (v > y) y = v; }
    return y;
  }
  function pushCave(p, radius) {
    const c = caveAt(p.x, p.z); if (!c) return false;
    if (atMouth) {
      const m = atMouth, a = along(m, p.x, p.z); if (a < -1.8) return false;
      const l = across(m, p.x, p.z), w = Math.max(0, MOUTH.clearW - radius), k = l > w ? w : l < -w ? -w : l; if (k === l) return false;
      p.x = m.x + m.ux * a - m.uz * k; p.z = m.z + m.uz * a + m.ux * k; return true;
    }
    let hit = false;
    for (let i = 0; i < c.posts.length; i++) { const q = c.posts[i], dx = p.x - q.x, dz = p.z - q.z, r = q.r + radius, d2 = dx * dx + dz * dz; if (d2 < r * r) { const d = Math.sqrt(d2); if (d > 1e-6) { p.x = q.x + dx / d * r; p.z = q.z + dz / d * r; } else p.x = q.x + r; hit = true; } }
    let d = -1e9, ax = 0, az = 0, r = 0;
    for (let i = 0; i < c.pieces.length; i++) { const e = piece(c.pieces[i], p.x, p.z); if (e.d > d) { d = e.d; ax = e.x; az = e.z; r = e.r; } }
    if (d >= radius) return hit;
    const dx = p.x - ax, dz = p.z - az, l = Math.sqrt(dx * dx + dz * dz) || 1, k = Math.max(0, r - radius) / l; p.x = ax + dx * k; p.z = az + dz * k;
    return true;
  }
  /* On the mountain or in it? Over a cave the slope stands metres above the
     ceiling, so whoever is on a cave's footprint and nearer its floor than the
     slope is in the cave. Once in, you stay in until you leave the footprint
     (through a mouth) or are plainly on top of the mountain. In a mouth the
     slope comes down to the ground, so there whoever is below 1 m is in. */
  const _g = { y: 0, cave: false };
  function resolveGround(x, z, y, wasInCave, out = _g) {
    const h = heightAt(x, z); out.y = h; out.cave = false;
    if (h > 0 && caveDepth(x, z) > 0 && (y < h * 0.5 || (atMouth ? y < 1 : wasInCave && y < h - 0.5))) { out.y = FLOOR; out.cave = true; }
    return out;
  }
  const ms = now() - t0, sum = (l) => l.reduce((n, m) => n + m.triangles, 0);
  return {
    massifs, caves, heightAt, slopeAt, normalAt, near, caveDepth, insideAt, roofAt, pushCave, resolveGround,
    stats: { massifs: massifs.length, caves: caves.length, triangles: sum(massifs), caveTriangles: sum(caves), ms: +ms.toFixed(1), get hash() { return fingerprint(massifs); }, get caveHash() { return fingerprint(caves); } },
  };
}
