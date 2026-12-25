/* Ground cover: grass, weeds, ferns, reeds, stones, sticks and undergrowth,
 * streamed in a ring around the player.
 *
 *   const cover = createGroundCover({ THREE, scene, kit, terra, seed, quality });
 *   cover.update(px, pz, active);   // every frame; active=false (start menu) hides it all
 *   cover.setQuality(level);        // 2 full, 1 about half, 0 a sparse handful
 *   cover.stats                     // { layers: {name: instances}, tris, calls, cells, genMs, pubMs, worstMs }
 *
 * How it works
 * ------------
 * Each layer (one plant, one geometry, one draw call) cuts the world into
 * square cells. What grows in a cell is a pure function of (world seed, layer,
 * cell), read off the same fields the ground is painted with, so every peer
 * sees the same meadow and walking back finds the same tuft. Cells are worked
 * out a few at a time, nearest first, inside a time budget, and kept while they
 * are in range. When a layer's set of cells has changed they are copied into
 * its instance buffer, at most one layer per frame.
 *
 * Inside a cell the instances are ordered by rank: rank 1 is seen out to the
 * layer's full radius, lower ranks less far. The vertex shader shrinks each
 * into the ground at its own distance, so cover thins out instead of ending,
 * nothing pops, and cells further out only hand over the ranks still visible.
 *
 * A quality change regrows every layer at the new density. The old mesh stays
 * on screen until its replacement reaches at least as far (L.old), so the
 * governor can change tier in front of the player without baring the ground.
 *
 * All of it is decoration you walk through: no colliders, no shadows from
 * grass, nothing on water, decks, roads, plazas, floors, or inside anything
 * solid. Grass is kept short on purpose: this is a game about finding insects.
 */
import { mulberry32 } from './rng.js';

const TAU = Math.PI * 2;

export function createGroundCover(ctx) {
  const { THREE, scene, kit, terra } = ctx;
  const heightAt = ctx.heightAt || (() => 0);   /* nothing grows through the mountains */
  const { part, tris, merge, rnd } = kit;
  const seed = ctx.seed >>> 0;
  let quality = ctx.quality == null ? 2 : ctx.quality;
  const R = (a, b) => a + rnd() * (b - a);
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const ss = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

  /* ---------- small deterministic noise, for thickets and clumps ---------- */
  function h2(ix, iz, k) {
    let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ Math.imul(k + 1, 974634541) ^ seed;
    h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  function noise(x, z, size, k) {
    const u = x / size, v = z / size, ix = Math.floor(u), iz = Math.floor(v);
    let fx = u - ix, fz = v - iz; fx = fx * fx * (3 - 2 * fx); fz = fz * fz * (3 - 2 * fz);
    const a = h2(ix, iz, k), b = h2(ix + 1, iz, k), c = h2(ix, iz + 1, k), d = h2(ix + 1, iz + 1, k);
    return a + (b - a) * fx + (c + (d - c) * fx - a - (b - a) * fx) * fz;
  }

  /* ---------- geometry ---------- */
  /* a fan of blades: each a tapering strip of `segs` pieces, bent outwards */
  function blades(n, o) {
    const pos = [], br = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + R(-0.5, 0.5), r = R(0, o.r), h = R(o.h[0], o.h[1]), w = R(o.w[0], o.w[1]), out = R(o.lean[0], o.lean[1]);
      const cx = Math.cos(a), cz = Math.sin(a), tw = a + Math.PI / 2 + R(-0.7, 0.7), wx = Math.cos(tw) * w, wz = Math.sin(tw) * w;
      const at = (t) => { const e = r + out * t * t; return [cx * e, h * t * (1 - 0.12 * t * (out / h)), cz * e]; };
      for (let s = 0; s < o.segs; s++) {
        const t0 = s / o.segs, t1 = (s + 1) / o.segs, p = at(t0), q = at(t1), k0 = 1 - t0 * 0.75, k1 = 1 - t1 * 0.75, b0 = o.lo + (o.hi - o.lo) * t0, b1 = o.lo + (o.hi - o.lo) * t1;
        if (s === o.segs - 1) { pos.push(p[0] - wx * k0, p[1], p[2] - wz * k0, p[0] + wx * k0, p[1], p[2] + wz * k0, q[0], q[1], q[2]); br.push(b0, b0, b1); } else {
          pos.push(p[0] - wx * k0, p[1], p[2] - wz * k0, p[0] + wx * k0, p[1], p[2] + wz * k0, q[0] + wx * k1, q[1], q[2] + wz * k1, p[0] - wx * k0, p[1], p[2] - wz * k0, q[0] + wx * k1, q[1], q[2] + wz * k1, q[0] - wx * k1, q[1], q[2] - wz * k1);
          br.push(b0, b0, b1, b0, b1, b1);
        }
      }
    }
    return tris(pos, 0xffffff, br, 1);
  }
  const ico = (d) => new THREE.IcosahedronGeometry(1, d || 0);
  function stick(a, b, ra, rb, color, seg, o) {
    const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), len = d.length();
    const g = new THREE.CylinderGeometry(rb, ra, len, seg || 4, 1, true); g.translate(0, len / 2, 0);
    g.applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()))); g.translate(a[0], a[1], a[2]);
    return part(g, color, o);
  }
  const GEO = {
    grass: () => blades(5, { r: 0.13, h: [0.16, 0.3], w: [0.013, 0.021], lean: [0.03, 0.15], segs: 2, lo: 0.74, hi: 1.24 }),
    tuft: () => blades(6, { r: 0.12, h: [0.22, 0.42], w: [0.022, 0.036], lean: [0.06, 0.24], segs: 1, lo: 0.78, hi: 1.22 }),
    /* clover and plantain: leaves lying nearly flat */
    weed: () => {
      const pos = [], br = [];
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU + R(-0.3, 0.3), l = R(0.09, 0.16), w = R(0.035, 0.055), y = R(0.05, 0.11), c = Math.cos(a), s = Math.sin(a);
        const m = [c * l * 0.55, y, s * l * 0.55], t = [c * l, y * 0.7, s * l], p = [m[0] - s * w, y * 1.15, m[2] + c * w], q = [m[0] + s * w, y * 1.15, m[2] - c * w];
        pos.push(0, 0, 0, ...p, ...m, 0, 0, 0, ...m, ...q, ...p, ...t, ...m, ...m, ...t, ...q); br.push(0.6, 1.1, 0.88, 0.6, 0.95, 1.16, 1.1, 1.2, 0.88, 0.95, 1.2, 1.16);
      }
      return tris(pos, 0xffffff, br, 1);
    },
    fern: () => {
      const pos = [], br = [];
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * TAU + R(-0.25, 0.25), L = R(0.42, 0.66), H = R(0.3, 0.46), c = Math.cos(a), s = Math.sin(a);
        const at = (t) => [c * L * t, H * Math.sin(t * 2.1) * 0.98 + 0.02, s * L * t];
        for (let k = 0; k < 4; k++) {
          const p = at(0.08 + k * 0.22), q = at(0.08 + (k + 1) * 0.22), w = [0.05, 0.115, 0.1, 0.06][k], b = 0.62 + k * 0.17;
          /* a pair of drooping leaflets off every piece of the midrib */
          pos.push(...p, ...q, q[0] * 0.82 + p[0] * 0.18 - s * w, q[1] - w * 0.45, q[2] * 0.82 + p[2] * 0.18 + c * w); br.push(b, b + 0.12, b + 0.2);
          pos.push(...q, ...p, q[0] * 0.82 + p[0] * 0.18 + s * w, q[1] - w * 0.45, q[2] * 0.82 + p[2] * 0.18 - c * w); br.push(b + 0.12, b, b + 0.06);
        }
      }
      return tris(pos, 0xffffff, br, 1);
    },
    /* reeds with a few cattails standing over them */
    reed: () => {
      const ps = [blades(9, { r: 0.24, h: [0.85, 1.5], w: [0.018, 0.028], lean: [0.05, 0.42], segs: 2, lo: 0.62, hi: 1.2 })];
      [[0.05, 0.02, 1.55, 0.07], [-0.12, 0.09, 1.32, -0.08], [0.1, -0.13, 1.42, 0.03]].forEach(([x, z, h, l]) => {
        ps.push(stick([x, 0, z], [x + l, h, z], 0.012, 0.008, 0x6f8a3e, 3));
        ps.push(stick([x + l * 0.8, h * 0.82, z], [x + l * 0.98, h * 0.98, z], 0.03, 0.026, 0x5a3517, 5, { high: 1.2 }));
      });
      return merge(ps);
    },
    bush: () => {
      const B = [[0, 0.46, 0, 0.42, 0.42], [0.34, 0.32, 0.12, 0.34, 0.32], [-0.28, 0.36, 0.2, 0.34, 0.34], [0.02, 0.3, -0.32, 0.34, 0.3]];
      const ps = B.map((b) => part(ico(0), 0xffffff, { leaf: 1, jitter: 0.2, rot: [R(0, 3), R(0, 3), 0], at: [b[0], b[1], b[2]], scale: [b[3], b[4], b[3]], low: 0.8, high: 1.3 }));
      /* sprigs breaking the outline: a heap of blobs alone reads as a rock */
      const pos = [], br = [];
      for (let i = 0; i < 28; i++) {
        const b = B[i % 4], a = R(0, TAU), e = R(-0.1, 1.45), c = Math.cos(e), n = [Math.cos(a) * c, Math.sin(e), Math.sin(a) * c], k = R(0.72, 0.9), l = R(0.2, 0.32), t = R(0, TAU), w = 0.075;
        const p = [b[0] + n[0] * b[3] * k, b[1] + n[1] * b[4] * k, b[2] + n[2] * b[3] * k], v = [Math.cos(t) * w, R(-0.03, 0.03), Math.sin(t) * w], y = 0.95 + 0.35 * n[1];
        pos.push(p[0] - v[0], p[1] - v[1], p[2] - v[2], p[0] + v[0], p[1] + v[1], p[2] + v[2], p[0] + n[0] * l, p[1] + n[1] * l + 0.05, p[2] + n[2] * l); br.push(y, y, y + 0.4);
      }
      ps.push(tris(pos, 0xffffff, br, 1)); return merge(ps);
    },
    /* a knee-high tree with its life ahead of it */
    sapling: () => merge([stick([0, 0, 0], [0, 0.6, 0], 0.035, 0.02, 0x6b4a2c, 4), ...[[0.44, 0.28, 0.72], [0.33, 0.68, 0.62], [0.2, 1.05, 0.55]].map(([r, y, h]) => part(new THREE.ConeGeometry(r, h, 6, 1, true), 0xffffff, { leaf: 1, at: [0, y + h / 2, 0], rot: [0, R(0, 3), 0], low: 1.08, high: 0.72, jitter: 0.03 }))]),
    stone: () => merge([part(ico(0), 0xffffff, { leaf: 1, jitter: 0.24, scale: [1, 0.62, 0.86], low: 0.9, high: 1.22 })]),
    /* a fallen branch: twig in the wood, driftwood on the beach */
    stick: () => merge([stick([-0.5, 0.045, 0], [0.05, 0.06, 0.05], 0.036, 0.03, 0xffffff, 4, { leaf: 1, low: 0.7, high: 1.15 }), stick([0.05, 0.06, 0.05], [0.55, 0.1, -0.06], 0.03, 0.012, 0xffffff, 4, { leaf: 1, low: 0.75, high: 1.15 }), stick([0.0, 0.06, 0.04], [0.28, 0.2, 0.26], 0.02, 0.007, 0xffffff, 3, { leaf: 1 }), stick([-0.22, 0.05, 0.02], [-0.06, 0.13, -0.2], 0.018, 0.006, 0xffffff, 3, { leaf: 1 })]),
    /* the tree that fell: its stump, the log beside it, moss and shelf fungus */
    log: () => {
      const g = new THREE.CylinderGeometry(0.17, 0.21, 2.5, 8, 1, true), wood = 0x6d4d31, cut = 0xc9a673;
      const cap = (r, at, rot) => part(new THREE.CircleGeometry(r, 8), cut, { at, rot });
      const moss = new THREE.CylinderGeometry(0.182, 0.222, 1.5, 8, 1, true, -0.9, 1.8);
      const ps = [part(g, wood, { at: [0.35, 0.18, 0.1], rot: [0, 0.25, Math.PI / 2 - 0.03], low: 0.62, high: 1.14 }),
        part(moss, 0xffffff, { leaf: 1, at: [0.42, 0.185, 0.08], rot: [0, 0.25, Math.PI / 2 - 0.03], low: 0.8, high: 1.1 }),
        cap(0.205, [1.56, 0.16, -0.21], [0, Math.PI / 2 + 0.25, 0]), cap(0.17, [-0.86, 0.2, 0.41], [0, -Math.PI / 2 + 0.25, 0]),
        part(new THREE.CylinderGeometry(0.24, 0.34, 0.42, 8, 1, true), wood, { at: [-1.35, 0.2, 0.55], low: 0.65, jitter: 0.02 }), cap(0.24, [-1.35, 0.41, 0.55], [-Math.PI / 2, 0, 0]),
        stick([0.7, 0.3, -0.02], [0.95, 0.72, 0.18], 0.05, 0.015, wood, 4), stick([0.2, 0.3, 0.12], [0.02, 0.6, -0.16], 0.04, 0.012, wood, 4)];
      for (let i = 0; i < 3; i++) ps.push(part(new THREE.ConeGeometry(0.1 - i * 0.02, 0.05, 6), 0xd9a65c, { at: [0.2 + i * 0.22, 0.2 + i * 0.03, 0.33 - i * 0.05], low: 1.2, high: 0.8 }));
      return merge(ps);
    },
    mushroom: () => {
      const ps = [];
      [[0, 0, 0.17, 0.085], [0.12, 0.05, 0.11, 0.06], [-0.07, 0.11, 0.09, 0.05], [0.03, -0.12, 0.07, 0.04]].forEach(([x, z, h, r], i) => {
        ps.push(stick([x, 0, z], [x * 1.1, h, z * 1.1], r * 0.32, r * 0.24, 0xefe6d2, 5, { low: 0.75 }));
        ps.push(part(new THREE.SphereGeometry(r, 7, 3, 0, TAU, 0, Math.PI / 2), 0xffffff, { leaf: 1, at: [x * 1.1, h - r * 0.15, z * 1.1], scale: [1, 0.72, 1], low: 0.78, high: 1.15 }));
        if (i < 2) for (let k = 0; k < 3; k++) { const a = k * 2.1 + i; ps.push(part(ico(0), 0xfbf6e8, { at: [x * 1.1 + Math.cos(a) * r * 0.55, h + r * 0.4, z * 1.1 + Math.sin(a) * r * 0.55], scale: r * 0.13 })); }
      });
      return merge(ps);
    },
    /* dry brush: a ball of bare twigs */
    brush: () => {
      const pos = [], br = [];
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * TAU * 2.4, e = R(0.25, 1.25), l = R(0.4, 0.7), c = Math.cos(a), s = Math.sin(a), w = 0.014;
        const m = [c * Math.cos(e) * l * 0.55, Math.sin(e) * l * 0.6, s * Math.cos(e) * l * 0.55], t = [c * Math.cos(e) * l, Math.sin(e) * l * R(0.85, 1.1), s * Math.cos(e) * l], f = [m[0] + R(-0.18, 0.18), m[1] + R(0.1, 0.24), m[2] + R(-0.18, 0.18)];
        pos.push(-s * w, 0, c * w, s * w, 0, -c * w, ...t); br.push(0.6, 0.6, 1.15);
        pos.push(m[0] - s * w, m[1], m[2] + c * w, m[0] + s * w, m[1], m[2] - c * w, ...f); br.push(0.8, 0.8, 1.2);
      }
      return tris(pos, 0xffffff, br, 1);
    },
  };
  const finish = (g) => { if (!g.attributes.normal) g.computeVertexNormals(); return g; };

  /* ---------- what grows where ----------
     rule(s, x, z, r, o): s = the ground's fields there, r = this cell's random
     stream, o = result. Return false for nothing, or fill o.sx/o.sy, o.r/g/b,
     o.y, o.tilt. Rules draw freely from r: every cell has its own stream. */
  const _t = [0, 0, 0];
  const paint = (o, rr, gg, bb, k) => { o.r = rr * k; o.g = gg * k; o.b = bb * k; };
  function ground(s, o, k, warm) { terra.tint(s, _t); o.r = _t[0] * k * (1 + (warm || 0)); o.g = _t[1] * k; o.b = _t[2] * k * (1 - (warm || 0)); }
  const thicket = (x, z) => ss(0.6, 0.74, noise(x, z, 34, 1) * 0.72 + noise(x, z, 9, 2) * 0.28);
  const sizeOf = (o, a, b, r, tall) => { const v = a + (b - a) * r(); o.sx = v; o.sy = v * (tall || 1) * (0.8 + 0.4 * r()); };

  /* how much grass a spot carries (0..1), all biomes */
  function sward(s, x, z) {
    let g = 0;
    if (s.kind === 'home') {
      g = (1 - 0.65 * s.canopy) * (1 - ss(0.12, 0.45, s.worn)) * (1 - ss(0.55, 0.95, s.rocky)) * (1 - ss(0.3, 0.75, s.beach) * (1 - 0.7 * ss(0.58, 0.7, noise(x, z, 14, 4)) * (1 - ss(home0.grassR + 28, home0.grassR + 48, s.homeR))));
      g *= 0.55 + 0.45 * ss(0.3, 0.55, noise(x, z, 5.5, 3));
      g *= ss(1.6, 3.4, s.wet);
    } else if (s.kind === 'savanna') {
      g = (0.35 + 0.65 * ss(0.36, 0.6, noise(x, z, 7, 3))) * (1 - 0.85 * ss(0.66, 0.8, s.patch)) * (1 - ss(0.12, 0.45, s.worn)) * (1 - ss(0.5, 0.9, s.rocky)) * ss(1.8, 3.8, s.wet);
    } else if (s.kind === 'desert') {
      g = 0.95 * (1 - ss(5, 15, s.wet + (s.edge - 0.5) * 8)) * ss(1.8, 3.4, s.wet) + 0.3 * ss(0.58, 0.7, noise(x, z, 13, 3)) * ss(0.05, 0.3, s.field);
      g *= 1 - ss(0.1, 0.35, s.worn);
    } else {
      /* tussocks where the wind keeps the snow thin */
      g = 0.3 * ss(0.62, 0.74, noise(x, z, 11, 3)) * (1 - ss(0.66, 0.78, s.patch)) * (1 - ss(0.1, 0.4, s.worn)) * ss(3, 6, s.wet);
    }
    /* the home beach runs up onto the rim of the biome islands: bare sand there */
    return s.kind === 'home' ? g : g * (1 - s.beach);
  }
  function grassLook(s, r, o, far) {
    const v = 0.92 + r() * 0.3;
    if (s.kind === 'home') {
      ground(s, o, v * 1.06, (r() - 0.35) * 0.16);
      const lush = 0.78 + 0.4 * s.field;
      sizeOf(o, 0.8, 1.25, r, lush * (1 - 0.3 * ss(0.05, 0.3, s.worn)));
      /* marram: long pale grass holds the top of the beach */
      if (s.beach > 0.08) { const k = ss(0.08, 0.4, s.beach); o.r += (0.62 * v - o.r) * k; o.g += (0.63 * v - o.g) * k; o.b += (0.33 * v - o.b) * k; o.sy *= 1 + 0.9 * k; }
      if (s.wet < 8) o.sy *= 1.35;
    } else if (s.kind === 'savanna') {
      const st = r(), wet = 1 - ss(5, 18, s.wet);
      if (st < 0.62 * (1 - wet)) paint(o, 0.68, 0.57, 0.28, v * 0.95); else ground(s, o, v * 1.1, 0.03);
      sizeOf(o, 0.95, 1.5, r, far ? 1.55 : 1.45);
    } else if (s.kind === 'desert') {
      if (s.wet < 16) { paint(o, 0.36, 0.5, 0.2, v); sizeOf(o, 0.9, 1.3, r, 1.25); } else { paint(o, 0.66, 0.56, 0.3, v); sizeOf(o, 0.9, 1.4, r, 1.4); }
    } else { paint(o, 0.62, 0.56, 0.38, v); sizeOf(o, 0.8, 1.3, r, 1.3); }
  }
  const STONE = { home: [0.56, 0.56, 0.53], desert: [0.74, 0.57, 0.38], snow: [0.68, 0.74, 0.81], savanna: [0.6, 0.49, 0.38] };

  const RULES = {
    grass(s, x, z, r, o) { if (r() > sward(s, x, z) * (s.kind === 'home' ? 1 : 0.8)) return false; grassLook(s, r, o, false); return true; },
    tuft(s, x, z, r, o) { if (r() > sward(s, x, z)) return false; grassLook(s, r, o, true); return true; },
    weed(s, x, z, r, o) {
      if (s.kind === 'snow' || s.worn > 0.25 || s.wet < 2.4 || s.beach > 0.25 || s.rocky > 0.6) return false;
      const c = s.kind === 'home' ? 0.09 + 0.9 * ss(0.6, 0.78, s.patch) + 0.3 * ss(0.62, 0.72, noise(x, z, 8, 5)) + 0.3 * s.canopy : s.wet < 13 ? 0.35 : s.kind === 'savanna' ? 0.05 : 0;
      if (r() > c) return false;
      const v = 0.95 + r() * 0.35;
      ground(s, o, v * 1.05, r() < 0.7 ? -0.06 : 0.08); if (s.kind !== 'home') paint(o, 0.36, 0.46, 0.2, v);
      sizeOf(o, 0.7, 1.5, r); return true;
    },
    fern(s, x, z, r, o) {
      if ((s.kind !== 'home' && !(s.kind === 'desert' && s.wet < 11)) || s.worn > 0.2 || s.wet < 2.2 || s.beach > 0.1 || s.rocky > 0.85) return false;
      const c = 0.4 * ss(0.15, 0.5, s.canopy) + 0.5 * thicket(x, z) + 0.2 * (1 - ss(4, 9, s.wet)) * ss(0.5, 0.65, noise(x, z, 6, 6));
      if (r() > c) return false;
      paint(o, 0.22 + r() * 0.12, 0.47, 0.17, 0.9 + r() * 0.35); sizeOf(o, 0.65, 1.3, r); return true;
    },
    reed(s, x, z, r, o) {
      if (s.wet > 2.1 || s.wet < -1.3) return false;
      const c = ss(0.44, 0.6, noise(x, z, 11, 7) * 0.75 + noise(x, z, 3.2, 8) * 0.25);
      if (r() > c * (s.kind === 'snow' ? 0.35 : 0.85)) return false;
      const v = 0.85 + r() * 0.4;
      if (s.kind === 'snow') paint(o, 0.66, 0.6, 0.42, v); else if (s.kind === 'savanna') paint(o, 0.5, 0.53, 0.22, v); else paint(o, 0.33, 0.5, 0.2, v);
      sizeOf(o, 0.75, 1.2, r, s.wet < 0 ? 1.1 : 0.92); if (s.wet < 0) o.y = -0.05; return true;
    },
    bush(s, x, z, r, o) {
      if (s.worn > 0.12 || s.wet < 3 || s.beach > 0.3) return false;
      let c = 0;
      const v = 0.85 + r() * 0.35;
      if (s.kind === 'home') { c = 0.5 * thicket(x, z) + 0.12 * ss(0.1, 0.4, s.canopy) + 0.22 * ss(0.2, 0.6, s.rocky) + 0.012; paint(o, 0.28 + 0.14 * r(), 0.53, 0.21, v); sizeOf(o, 0.65, 1.35, r); } else if (s.kind === 'savanna') { c = 0.3 * thicket(x, z) + 0.02; paint(o, 0.52, 0.53, 0.25, v); sizeOf(o, 0.7, 1.35, r); } else if (s.kind === 'snow') { c = 0.3 * thicket(x, z) + 0.02; paint(o, 0.86, 0.91, 0.97, 0.95); sizeOf(o, 0.5, 1.05, r, 0.8); } else { c = 0.55 * (1 - ss(5, 14, s.wet)) + 0.22 * thicket(x, z) + 0.015; paint(o, s.wet < 15 ? 0.36 : 0.6, 0.55, s.wet < 15 ? 0.2 : 0.38, v); sizeOf(o, 0.55, 1.1, r, 0.9); }
      return r() <= c;
    },
    sapling(s, x, z, r, o) {
      if ((s.kind !== 'home' && s.kind !== 'snow') || s.worn > 0.1 || s.wet < 4 || s.beach > 0.05 || s.rocky > 0.9) return false;
      if (r() > 0.3 * thicket(x + 9, z - 6) + 0.012 + 0.07 * ss(0.05, 0.3, s.canopy)) return false;
      if (s.kind === 'snow') paint(o, 0.72, 0.83, 0.86, 0.9 + r() * 0.2); else paint(o, 0.2 + 0.1 * r(), 0.44, 0.2, 0.9 + r() * 0.35);
      sizeOf(o, 0.6, 1.35, r, 1.05); o.tilt = 0.07; return true;
    },
    stone(s, x, z, r, o) {
      if (s.wet < -0.5) return false;
      /* stones come in families: a few spots have many, most have none */
      const fam = ss(0.62, 0.76, noise(x, z, 10, 9)), shore = 1 - ss(1, 4.5, s.wet);
      let c = 0.02 + 0.22 * fam + 0.75 * shore * ss(0.4, 0.62, noise(x, z, 6, 10)) + 0.6 * ss(0.15, 0.5, s.rocky);
      if (s.kind === 'desert') c += 0.45 * ss(0.62, 0.8, s.patch) + 0.05;
      if (s.kind === 'snow') c = c * 0.7 + 0.2 * ss(0.7, 0.85, s.patch);
      if (s.kind === 'home') c += 0.12 * s.beach;
      if (s.worn > 0.4) c *= 0.15;
      if (r() > c) return false;
      const K = STONE[s.kind], v = 0.72 + r() * 0.5, q = r();
      paint(o, K[0], K[1], K[2], v * (s.wet < 1 ? 0.72 : 1));
      let z0 = 0.045 + 0.13 * q * q * q; if (fam + shore + s.rocky > 0.5) z0 += 0.24 * Math.pow(r(), 3.2);
      if (s.kind === 'snow' && (s.patch > 0.68 || s.wet < 3) && r() < 0.6) { paint(o, 0.62, 0.8, 0.92, 0.95 + 0.2 * r()); z0 *= 1.5; }
      if (s.beach > 0.4) { if (r() < 0.6) { paint(o, 1, 0.93, 0.84, 0.95 + 0.2 * r()); z0 *= 0.7; } else paint(o, 0.74, 0.69, 0.6, v); }
      o.sx = z0; o.sy = z0 * (0.75 + 0.6 * r()); o.y = z0 * 0.22; o.tilt = 0.3; return true;
    },
    stick(s, x, z, r, o) {
      if (s.worn > 0.4 || s.wet < 0.3) return false;
      const sea = s.kind === 'home' ? terraR - s.homeR : 1e9;
      let c = 0;
      if (sea < 24) { c = 0.4 * (1 - ss(2, 7, Math.abs(sea - 11))); paint(o, 0.96, 0.87, 0.72, 0.9 + r() * 0.3); o.sx = 0.6 + 2.4 * Math.pow(r(), 2.4); } else {
        c = s.kind === 'home' ? 0.5 * ss(0.15, 0.5, s.canopy) + 0.25 * thicket(x, z) + 0.12 * (1 - ss(2, 5, s.wet)) + 0.006 : s.kind === 'savanna' ? 0.35 * s.canopy + 0.03 : s.kind === 'desert' ? 0.02 : 0.1 * s.canopy;
        paint(o, 0.42, 0.31, 0.21, 0.75 + r() * 0.5); o.sx = 0.45 + 0.75 * r();
      }
      o.sy = o.sx; o.tilt = 0.05; return r() <= c;
    },
    log(s, x, z, r, o) {
      if (s.kind !== 'home' || s.worn > 0.08 || s.wet < 5 || s.beach > 0.05 || s.rocky > 0.7) return false;
      if (r() > 0.09 * thicket(x, z) + 0.05 * ss(0.05, 0.4, s.canopy)) return false;
      paint(o, 0.3, 0.46, 0.18, 0.9 + r() * 0.3); sizeOf(o, 0.75, 1.15, r); o.sy = o.sx; return true;
    },
    mushroom(s, x, z, r, o) {
      if (s.kind !== 'home' || s.worn > 0.15 || s.wet < 3 || s.beach > 0.05) return false;
      if (r() > 0.2 * ss(0.2, 0.6, s.canopy) + 0.12 * thicket(x, z)) return false;
      const q = r(); if (q < 0.4) paint(o, 0.8, 0.2, 0.13, 1); else if (q < 0.75) paint(o, 0.68, 0.45, 0.26, 1); else paint(o, 0.86, 0.72, 0.42, 1);
      sizeOf(o, 0.7, 1.3, r); return true;
    },
    brush(s, x, z, r, o) {
      if ((s.kind !== 'desert' && s.kind !== 'savanna') || s.worn > 0.15 || s.wet < 6 || s.beach > 0.3) return false;
      if (r() > (s.kind === 'desert' ? 0.12 + 0.5 * thicket(x, z) : 0.03 + 0.25 * ss(0.64, 0.8, s.patch))) return false;
      if (r() < 0.6) paint(o, 0.55, 0.42, 0.26, 0.85 + r() * 0.3); else paint(o, 0.5, 0.5, 0.31, 0.85 + r() * 0.3);
      sizeOf(o, 0.7, 1.55, r); return true;
    },
  };
  const home0 = terra.isles[0];
  const terraR = terra.isles[0] ? terra.isles[0].r : 938;

  /* per: candidates per cell. thin: the lowest rank's share of the radius. */
  const W = (height, amp, flutter, speed) => ({ height, amp, flutter: flutter || 0, speed: speed || 1 });
  const DEFS = [
    { name: 'grass', radius: 25, cell: 5, per: 120, thin: 0.3, pad: 0.12, up: true, ds: true, part: true, wind: W(0.3, 0.085, 0.006, 1.7), minQ: 1 },
    { name: 'tuft', radius: 82, cell: 15, per: 138, thin: 0.22, pad: 0.15, up: true, ds: true, part: true, wind: W(0.42, 0.13, 0.008, 1.5), minQ: 0 },
    { name: 'weed', radius: 26, cell: 9, per: 60, thin: 0.4, pad: 0.1, up: true, ds: true, wind: W(0.14, 0.015, 0, 1.6), minQ: 1 },
    { name: 'fern', radius: 62, cell: 15, per: 80, thin: 0.5, pad: 0.25, up: true, ds: true, part: true, wind: W(0.45, 0.07, 0.008, 1.3), minQ: 1 },
    { name: 'reed', radius: 125, cell: 16, per: 210, thin: 0.6, pad: 0.3, up: true, ds: true, part: true, wind: W(1.5, 0.2, 0.012, 1.1), minQ: 0, water: 2.1 },
    { name: 'bush', radius: 135, cell: 24, per: 34, thin: 0.6, pad: 0.6, ds: true, wind: W(0.85, 0.05, 0.012, 1.2), minQ: 0, shadow: true },
    { name: 'sapling', radius: 135, cell: 24, per: 30, thin: 0.65, pad: 0.5, wind: W(1.6, 0.12, 0.01, 1.2), minQ: 1 },
    { name: 'stone', radius: 58, cell: 14, per: 110, thin: 0.3, pad: 0.05, minQ: 0 },
    { name: 'stick', radius: 42, cell: 14, per: 34, thin: 0.45, pad: 0.1, minQ: 1 },
    { name: 'log', radius: 105, cell: 26, per: 12, thin: 0.8, pad: 1.3, minQ: 1 },
    { name: 'mushroom', radius: 24, cell: 12, per: 22, thin: 0.6, pad: 0.05, minQ: 1 },
    { name: 'brush', radius: 105, cell: 21, per: 34, thin: 0.55, pad: 0.4, up: true, ds: true, wind: W(0.6, 0.05, 0.01, 1.8), minQ: 0 },
  ];

  let frame = 0, shown = false, lx = 0, lz = 0;
  const layers = DEFS.map((d, id) => {
    const geo = finish(GEO[d.name]());
    const uR = { value: d.radius };
    const mat = kit.material({ wind: d.wind, up: d.up, side: d.ds ? THREE.DoubleSide : THREE.FrontSide, fade: uR, part: d.part });
    return { d, id, geo, mat, uR, tris: geo.attributes.position.count / 3, mesh: null, cap: 0, cells: new Map(), want: [], pool: [], cx: 1e9, cz: 1e9, pxDone: 1e9, pzDone: 1e9, dirty: false, last: 0, rule: RULES[d.name], count: 0, on: true, R: d.radius, per: d.per, old: null, oldR: d.radius, x0: 0, z0: 0, hold: false };
  });

  /* the geometry is a clone that belongs to the mesh: free both */
  const drop = (m) => { scene.remove(m); m.geometry.dispose(); m.dispose(); };
  const dropOld = (L) => { if (L.old) { drop(L.old); L.old = null; } };
  function configure() {
    const dens = quality >= 2 ? 1 : quality === 1 ? 0.55 : 0.28, reach = quality >= 2 ? 1 : quality === 1 ? 0.85 : 0.6;
    layers.forEach((L) => {
      const d = L.d;
      /* what is on screen carries on; a replacement that was never shown goes */
      if (L.mesh) { if (shown && L.count && !L.old) { L.old = L.mesh; L.oldR = L.R; L.x0 = lx; L.z0 = lz; } else drop(L.mesh); L.mesh = null; }
      if (!L.old) { L.oldR = d.radius * reach; L.x0 = lx; L.z0 = lz; }
      L.hold = shown;
      L.on = quality >= d.minQ; L.R = d.radius * reach; L.per = Math.max(4, Math.round(d.per * dens));
      L.cells.clear(); L.pool.length = 0; L.want.length = 0; L.cx = 1e9; L.dirty = false; L.count = 0;
      /* nobody is looking: no transition. A layer that was off starts from the ground */
      if (!shown) { dropOld(L); L.uR.value = L.R; } else if (L.on && !L.old) L.uR.value = 0;
      if (!L.on) return;
      /* room for every cell the ring can touch, full; almost never reached */
      const n = Math.PI * Math.pow(L.R + d.cell * 1.5, 2) / (d.cell * d.cell);
      const fill = { grass: 0.8, tuft: 0.55, reed: 0.2, stone: 0.4, weed: 0.7 }[d.name] || 0.45;
      L.cap = Math.ceil(n * L.per * fill);
      const g = L.geo.clone(); /* aRank belongs to this mesh */
      L.rank = new THREE.InstancedBufferAttribute(new Float32Array(L.cap), 1); L.rank.setUsage(THREE.DynamicDrawUsage); g.setAttribute('aRank', L.rank);
      const m = new THREE.InstancedMesh(g, L.mat, L.cap);
      m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(L.cap * 3), 3);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.instanceColor.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false; m.castShadow = !!d.shadow && quality >= 2; m.receiveShadow = true; m.count = 0; m.visible = false; m.name = 'cover-' + d.name; m.userData.noCull = true;
      scene.add(m); L.mesh = m;
    });
  }

  /* ---------- growing one cell ---------- */
  const s = {}, o = { sx: 1, sy: 1, y: 0, tilt: 0, r: 1, g: 1, b: 1 };
  function grow(L, cx, cz) {
    const d = L.d, c = L.pool.pop() || { m: new Float32Array(L.per * 16), col: new Float32Array(L.per * 3), rank: new Float32Array(L.per), n: 0, cx: 0, cz: 0 };
    c.cx = cx; c.cz = cz; c.n = 0;
    const x0 = cx * d.cell, z0 = cz * d.cell, half = d.cell * 0.71;
    terra.sample(x0 + d.cell / 2, z0 + d.cell / 2, s);
    if (d.water && (s.kind ? s.wet > d.water + half : true)) return c;
    const r = mulberry32((seed ^ Math.imul(cx + 5000, 73856093) ^ Math.imul(cz + 5000, 19349663) ^ Math.imul(L.id + 1, 83492791)) >>> 0);
    r(); 
    /* ranks follow the full density, so lower tiers show a subset of the same plants */
    for (let i = 0; i < L.per; i++) {
      const x = x0 + r() * d.cell, z = z0 + r() * d.cell, turn = r() * TAU, ta = r();
      terra.sample(x, z, s);
      if (!s.kind || (!d.water && s.wet < 0.3 && d.name !== 'stone') || s.rocky > 0.985) continue;
      if (s.isle === 0 ? s.homeR > terraR - 1.5 : s.local > terra.isles[s.isle].r - 2) continue;
      o.y = 0; o.tilt = 0; o.sx = o.sy = 1;
      if (!L.rule(s, x, z, r, o)) continue;
      if (terra.blocked(x, z, d.pad) || terra.solidNear(x, z, d.pad) || heightAt(x, z) > 0) continue;
      const k = c.n++, M = c.m, q = k * 16, cs = Math.cos(turn), sn = Math.sin(turn), tx = Math.cos(ta * TAU) * o.tilt, tz = Math.sin(ta * TAU) * o.tilt;
      M[q] = cs * o.sx; M[q + 1] = (tx * cs - tz * sn) * -o.sx; M[q + 2] = -sn * o.sx; M[q + 3] = 0;
      M[q + 4] = tx * o.sy; M[q + 5] = o.sy; M[q + 6] = tz * o.sy; M[q + 7] = 0;
      M[q + 8] = sn * o.sx; M[q + 9] = (tx * sn + tz * cs) * -o.sx; M[q + 10] = cs * o.sx; M[q + 11] = 0;
      M[q + 12] = x; M[q + 13] = o.y + (s.isle > 0 ? 0.06 : 0); M[q + 14] = z; M[q + 15] = 1;
      c.col[k * 3] = o.r; c.col[k * 3 + 1] = o.g; c.col[k * 3 + 2] = o.b;
      c.rank[k] = d.thin + (1 - d.thin) * (1 - i / L.per);
    }
    return c;
  }

  /* ---------- streaming ---------- */
  const key = (cx, cz) => (cx + 4096) * 8192 + (cz + 4096);
  function plan(L, px, pz) {
    const d = L.d, C = d.cell, cx = Math.floor(px / C), cz = Math.floor(pz / C);
    if (cx === L.cx && cz === L.cz) return;
    L.cx = cx; L.cz = cz; L.want.length = 0;
    const reach = L.R + C, n = Math.ceil(reach / C), drop = reach + C * 1.5;
    L.cells.forEach((c, k) => {
      const dx = (c.cx + 0.5) * C - px, dz = (c.cz + 0.5) * C - pz;
      if (dx * dx + dz * dz > drop * drop) { L.cells.delete(k); L.pool.push(c); L.dirty = true; }
    });
    for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) {
      const ax = (cx + i + 0.5) * C - px, az = (cz + j + 0.5) * C - pz, dd = ax * ax + az * az;
      if (dd < reach * reach && !L.cells.has(key(cx + i, cz + j))) L.want.push(dd, cx + i, cz + j);
    }
    L.dirty = true; /* ranks handed over depend on distance, so a move alone counts */
  }
  function next(L) {
    /* nearest waiting cell: the list is short (a row or two) once running */
    const w = L.want; let b = 0;
    for (let i = 3; i < w.length; i += 3) if (w[i] < w[b]) b = i;
    const cx = w[b + 1], cz = w[b + 2], e = w.length - 3;
    w[b] = w[e]; w[b + 1] = w[e + 1]; w[b + 2] = w[e + 2]; w.length = e;
    L.cells.set(key(cx, cz), grow(L, cx, cz)); L.dirty = true;
  }
  /* May the new ring take over? When it is complete, or already reaches past
     what is left of the old one ahead of a player who has moved on since. */
  function ready(L, px, pz) {
    const w = L.want; if (!w.length) return true;
    let m = 1e18; for (let i = 0; i < w.length; i += 3) if (w[i] < m) m = w[i];
    return Math.sqrt(m) - L.d.cell * 0.71 >= L.oldR - Math.hypot(px - L.x0, pz - L.z0);
  }
  /* the radius a layer is drawn to follows its tier in under a second, so
     plants rise from and sink into the ground instead of popping */
  function ease(L) {
    const u = L.uR, to = !L.on ? 0 : L.old ? L.oldR : L.hold ? u.value : L.R, step = L.d.radius / 45;
    if (u.value !== to) u.value = Math.abs(to - u.value) <= step ? to : u.value + (to > u.value ? step : -step);
    if (!L.on && L.old && u.value <= 0) dropOld(L);
  }
  function publish(L, px, pz) {
    const m = L.mesh, M = m.instanceMatrix.array, Cc = m.instanceColor.array, K = L.rank.array, C = L.d.cell, thin = L.d.thin;
    let at = 0;
    L.cells.forEach((c) => {
      if (!c.n) return;
      const dx = Math.max(Math.abs((c.cx + 0.5) * C - px) - C / 2, 0), dz = Math.max(Math.abs((c.cz + 0.5) * C - pz) - C / 2, 0);
      /* a cell's width of grace: this set must last until the next crossing */
      const need = (Math.hypot(dx, dz) - C) / L.R;
      let n = c.n;
      if (need > thin) { let lo = 0, hi = n; while (lo < hi) { const q = (lo + hi) >> 1; if (c.rank[q] > need) lo = q + 1; else hi = q; } n = lo; }
      if (n > L.cap - at) n = L.cap - at;
      if (n <= 0) return;
      if (n === L.per) { M.set(c.m, at * 16); Cc.set(c.col, at * 3); K.set(c.rank, at); } else { M.set(c.m.subarray(0, n * 16), at * 16); Cc.set(c.col.subarray(0, n * 3), at * 3); K.set(c.rank.subarray(0, n), at); }
      at += n;
    });
    m.count = L.count = at; m.visible = shown && at > 0; L.dirty = false; L.hold = false;
    if (L.old) { dropOld(L); L.uR.value = Math.min(L.uR.value, L.R); }
    if (!at) return;
    m.instanceMatrix.updateRange.count = at * 16; m.instanceMatrix.needsUpdate = true;
    m.instanceColor.updateRange.count = at * 3; m.instanceColor.needsUpdate = true;
    L.rank.updateRange.count = at; L.rank.needsUpdate = true;
  }

  const stats = { cells: 0, genMs: 0, pubMs: 0, worstMs: 0 };
  const BUDGET = 0.9;
  let lastMs = 0, turn = 0;
  function update(px, pz, active) {
    const g = kit.shared.uGcP.value; g.x = px; g.y = pz;
    if (!terra.baked) return;
    /* the start menu shows none of it, but the ring around the spawn grows meanwhile */
    if (!active && shown) { shown = false; layers.forEach((L) => { dropOld(L); L.hold = false; L.uR.value = L.R; if (L.mesh) L.mesh.visible = false; }); }
    if (active && !shown) { shown = true; layers.forEach((L) => { if (L.mesh) L.mesh.visible = L.count > 0; }); }
    if (shown) for (let i = 0; i < layers.length; i++) ease(layers[i]);
    frame++;
    const t0 = performance.now();
    /* after a jump the old ring is far away and shrunk to nothing already */
    const jump = Math.abs(px - lx) + Math.abs(pz - lz) > 40; lx = px; lz = pz;
    for (let i = 0; i < layers.length; i++) { const L = layers[i]; if (L.on) { if (jump) L.cx = 1e9; plan(L, px, pz); } }
    let t = performance.now(), waiting = 0;
    for (let i = 0; i < layers.length; i++) waiting += layers[i].want.length / 3;
    /* walking never queues more than a few dozen cells; a teleport or the start needs a whole ring */
    let budget = waiting > 260 ? BUDGET * 3 : BUDGET;
    /* at most one layer uploaded per frame, and not the same one ten times a second */
    for (let i = 0; i < layers.length; i++) {
      const L = layers[turn = (turn + 1) % layers.length];
      if (!L.on || !L.dirty || (L.hold && !ready(L, px, pz)) || (frame - L.last < 12 && L.want.length)) continue;
      publish(L, px, pz); L.last = frame; budget = 0; break;
    }
    const t1 = performance.now(); if (!budget) stats.pubMs = t1 - t; /* a frame that uploads grows nothing */
    t = t1;
    while (t - t0 < budget) {
      let best = null, bd = 1e18;
      for (let i = 0; i < layers.length; i++) {
        const L = layers[i]; if (!L.on || !L.want.length) continue;
        let m = 1e18; for (let j = 0; j < L.want.length; j += 3) if (L.want[j] < m) m = L.want[j];
        m /= L.R * L.R; if (m < bd) { bd = m; best = L; }
      }
      if (!best) break;
      next(best); stats.cells++; t = performance.now();
    }
    stats.genMs = t - t1;
    const all = lastMs = t - t0; if (all > stats.worstMs) stats.worstMs = all;
  }

  configure();
  return {
    update,
    setQuality(level) { if (level === quality) return; quality = level; configure(); },
    get pending() { let n = 0; layers.forEach((L) => { n += L.want.length / 3; }); return n; },
    get lastMs() { return lastMs; },
    resetStats() { stats.worstMs = 0; stats.cells = 0; },
    get stats() {
      const l = {}; let tr = 0, calls = 0;
      layers.forEach((L) => { const n = L.old ? L.old.count : L.count; if (n) { l[L.d.name] = n; tr += n * L.tris; calls++; } });
      return { layers: l, tris: tr, calls, cells: stats.cells, pending: this.pending, genMs: +stats.genMs.toFixed(2), pubMs: +stats.pubMs.toFixed(2), worstMs: +stats.worstMs.toFixed(2) };
    },
    layers,
  };
}
