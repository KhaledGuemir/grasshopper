/* Flora: every standing plant and rock that keeps its place for the whole game
 * (trees, cacti, acacias, boulders, drifts, termite mounds, flowers).
 *
 *   const flora = createFlora({ THREE, scene, kit, seed, quality });
 *   flora.add('pine', items);         // items: {x,y,z,s|sx,sy,sz,rx,ry,rz,color?}  color: THREE.Color or hex
 *   flora.trees(spots, colours, terra)  // sorts the home island's trees into species
 *   flora.update(px, pz, menu, view); // every frame; re-sorts one species at a time. view: how far the fog lets you see
 *   flora.setQuality(level);
 *
 * Each species is one merged, vertex-coloured geometry in two versions. Within
 * `near` metres of the player the detailed one is drawn and casts the shadow;
 * further out a silhouette of a few dozen triangles takes over, and past `far`
 * (inside the fog) nothing is drawn. The start menu sees silhouettes only.
 * So a species costs two draw calls plus one in the shadow pass, whatever its
 * numbers, and triangles are spent only where someone is standing.
 *
 * Nothing here draws from the world's rand(): variety comes from hashes of
 * where a thing stands and from the kit's own stream. Nothing adds colliders.
 */
const TAU = Math.PI * 2;
export const hash2 = (x, z) => { const h = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return h - Math.floor(h); };

export function createFlora(ctx) {
  const { THREE, scene, kit } = ctx;
  const { part, tris, merge, rnd } = kit;
  let quality = ctx.quality == null ? 2 : ctx.quality;
  const R = (a, b) => a + rnd() * (b - a);
  const cyl = (rt, rb, h, seg, open) => { const g = new THREE.CylinderGeometry(rt, rb, h, seg || 6, 1, open !== false); g.translate(0, h / 2, 0); return g; };
  const ico = (d) => new THREE.IcosahedronGeometry(1, d || 0);

  /* a skirt of boughs: a cone whose rim is cut into drooping points */
  function boughs(r, y, h, seg, droop, cols) {
    const pos = [], br = [], rim = [];
    const turn = R(0, TAU);
    for (let i = 0; i < seg * 2; i++) {
      const a = turn + (i / (seg * 2)) * TAU, tip = i % 2 === 0, rr = r * (tip ? R(0.92, 1.1) : R(0.66, 0.76));
      rim.push([Math.cos(a) * rr, y + (tip ? -droop * R(0.7, 1.2) : 0), Math.sin(a) * rr, tip ? cols[1] : cols[1] * 0.84]);
    }
    for (let i = 0; i < rim.length; i++) {
      const a = rim[i], b = rim[(i + 1) % rim.length];
      pos.push(0, y + h, 0, b[0], b[1], b[2], a[0], a[1], a[2]); br.push(cols[0], b[3], a[3]);
      pos.push(0, y + h * 0.2, 0, a[0], a[1], a[2], b[0], b[1], b[2]); br.push(cols[2] * 0.7, cols[2], cols[2]);
    }
    return [pos, br];
  }
  function roots(n, r, len, color) {
    const out = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + R(-0.3, 0.3), g = new THREE.ConeGeometry(r * 0.34, len, 4, 1, true);
      out.push(part(g, color, { rot: [0, -a, -1.95], at: [Math.cos(a) * (r + len * 0.18), r * 0.2, Math.sin(a) * (r + len * 0.18)], low: 0.75 }));
    }
    return out;
  }
  /* a limb from a to b */
  function limb(a, b, ra, rb, color, seg, o) {
    const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), len = d.length();
    const g = new THREE.CylinderGeometry(rb, ra, len, seg || 5, 1, true); g.translate(0, len / 2, 0);
    g.applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize())));
    g.translate(a[0], a[1], a[2]);
    return part(g, color, o);
  }
  const blob = (at, scale, o) => part(ico(o && o.d != null ? o.d : 1), 0xffffff, Object.assign({ leaf: 1, at, scale, jitter: 0.13, low: 0.68, high: 1.22, rot: [0, R(0, TAU), 0] }, o));

  /* ---------- the species ---------- */
  function pine(hi) {
    const ps = [], bark = 0x6b4527;
    if (hi) {
      ps.push(part(cyl(0.34, 0.5, 1.2, 7), bark, { low: 0.7 }), part(cyl(0.1, 0.34, 5.2, 6), bark, { at: [0, 1.2, 0] }), ...roots(5, 0.44, 0.8, 0x5d3b21));
      const L = [[2.35, 2.05, 1.75], [2.1, 2.95, 1.65], [1.78, 3.85, 1.5], [1.42, 4.7, 1.35], [1.02, 5.5, 1.15], [0.6, 6.2, 1.05]];
      L.forEach(([r, y, h], i) => { const [p, b] = boughs(r, y, h, 7 - (i >> 1), 0.34, [0.72 + i * 0.05, 1.06 + i * 0.04, 0.46]); ps.push(tris(p, 0xffffff, b, 1)); });
      /* a couple of dead lower limbs */
      ps.push(limb([0, 1.5, 0], [0.95, 1.85, 0.3], 0.06, 0.015, 0x54402e, 4), limb([0, 1.7, 0], [-0.7, 2.0, -0.55], 0.05, 0.015, 0x54402e, 4));
    } else {
      ps.push(part(cyl(0.2, 0.5, 2.6, 4), bark, {}));
      [[2.3, 2.0, 2.4], [1.75, 3.5, 2.1], [1.05, 5.0, 2.2]].forEach(([r, y, h], i) => ps.push(part(new THREE.ConeGeometry(r, h, 6, 1, i > 0), 0xffffff, { leaf: 1, at: [0, y + h / 2 - 0.2, 0], low: 0.86, high: 0.95 })));
    }
    return merge(ps);
  }
  function oak(hi) {
    const ps = [], bark = 0x6f5236;
    const B = [[0, 5.35, 0, 1.75, 1.35], [1.45, 4.5, 0.35, 1.3, 1.02], [-1.3, 4.65, 0.75, 1.35, 1.05], [0.15, 4.35, -1.45, 1.35, 1.0], [-0.55, 6.05, -0.5, 1.15, 0.9], [0.75, 4.3, 1.45, 1.05, 0.8], [-1.35, 4.2, -0.85, 1.0, 0.78]];
    if (hi) {
      ps.push(part(cyl(0.36, 0.52, 1.1, 7), bark, { low: 0.68 }), part(cyl(0.26, 0.36, 1.9, 7), bark, { at: [0, 1.1, 0] }), ...roots(5, 0.48, 1.0, 0x5f452d));
      B.slice(1, 6).forEach((b) => ps.push(limb([0, 2.4 + R(0, 0.5), 0], [b[0] * 0.82, b[1] - 0.35, b[2] * 0.82], 0.17, 0.07, bark, 5)));
      B.forEach((b, i) => ps.push(blob([b[0], b[1], b[2]], [b[3], b[4], b[3]], { d: i < 5 ? 1 : 0, high: 1.12 + i * 0.02 })));
    } else {
      ps.push(part(cyl(0.3, 0.52, 3.6, 4), bark, {}));
      ps.push(blob([0.1, 5.2, 0], [2.1, 1.6, 2.0], { d: 0 }), blob([1.35, 4.5, 0.4], [1.3, 1.0, 1.3], { d: 0 }), blob([-1.2, 4.5, -0.1], [1.45, 1.1, 1.5], { d: 0 }));
    }
    return merge(ps);
  }
  function birch(hi) {
    const ps = [], bark = 0xd9d4c4;
    if (hi) {
      ps.push(part(cyl(0.2, 0.34, 1.4, 6), bark, { low: 0.62 }), limb([0, 1.4, 0], [0.12, 4.6, 0.05], 0.2, 0.1, bark, 6), ...roots(3, 0.28, 0.55, 0x8d8674));
      for (let i = 0; i < 7; i++) { const y = 0.6 + i * 0.42 + R(0, 0.2), a = R(0, TAU), q = y < 1.4 ? 0.3 - y * 0.08 : 0.195 - (y - 1.4) * 0.03, sh = Math.max(0, y - 1.4) * 0.0375; ps.push(part(new THREE.BoxGeometry(q * 0.9, 0.045, 0.04), 0x3a3733, { at: [sh + Math.cos(a) * q * 0.86, y, Math.sin(a) * q * 0.86], rot: [0, -a + Math.PI / 2, 0] })); }
      [[0.85, 4.1, 0.3], [-0.75, 4.4, 0.35], [0.1, 4.7, -0.8]].forEach((b) => ps.push(limb([0.05, 2.7, 0], b, 0.08, 0.03, bark, 4)));
      [[0.1, 5.6, 0, 0.95, 1.3], [0.85, 4.45, 0.3, 0.85, 0.95], [-0.75, 4.65, 0.4, 0.85, 1.0], [0.1, 4.9, -0.8, 0.85, 0.95], [0.1, 3.75, 0.3, 0.8, 0.6]].forEach((b, i) => ps.push(blob([b[0], b[1], b[2]], [b[3], b[4], b[3]], { d: i < 4 ? 1 : 0, low: 0.62 })));
    } else {
      ps.push(part(cyl(0.12, 0.3, 4, 4), bark, {}), blob([0.1, 5.4, 0], [1.05, 1.45, 1.05], { d: 0, low: 0.62 }), blob([0.05, 4.4, 0], [1.4, 1.05, 1.3], { d: 0, low: 0.62 }));
    }
    return merge(ps);
  }
  /* a dead one: bleached, broken off, still standing */
  function snag(hi) {
    const ps = [], bark = 0x8b8172;
    ps.push(part(cyl(0.28, 0.5, 1.6, hi ? 7 : 4), bark, { low: 0.6 }), limb([0, 1.6, 0], [0.25, 4.9, 0.1], 0.28, 0.12, bark, hi ? 6 : 4));
    const tip = new THREE.ConeGeometry(0.13, 0.7, 4, 1, true); ps.push(part(tip, 0xa89d8b, { at: [0.31, 5.2, 0.12], rot: [0, 0, -0.1] }));
    const L = [[[0.06, 2.2, 0], [1.3, 3.2, 0.4]], [[0.12, 2.9, 0], [-1.05, 4.0, 0.35]], [[0.16, 3.5, 0], [0.7, 4.5, -0.95]], [[0.2, 4.0, 0], [-0.4, 5.1, -0.6]]];
    L.slice(0, hi ? 4 : 2).forEach(([a, b]) => {
      ps.push(limb(a, b, 0.1, 0.03, bark, 4));
      if (hi) { const m = [a[0] + (b[0] - a[0]) * 0.6, a[1] + (b[1] - a[1]) * 0.6, a[2] + (b[2] - a[2]) * 0.6]; ps.push(limb(m, [m[0] + R(-0.4, 0.4), m[1] + 0.6, m[2] + R(-0.4, 0.4)], 0.04, 0.01, bark, 3)); }
    });
    if (hi) ps.push(...roots(4, 0.46, 0.9, 0x776d60));
    return merge(ps);
  }
  /* northern pine: the same boughs under a load of snow */
  function frostpine(hi) {
    const ps = [], bark = 0x5f4531, green = 0x2f5a44, white = 0xf1f7fd;
    const L = hi ? [[1.5, 0.75, 1.1, 7], [1.3, 1.35, 1.05, 7], [1.06, 1.95, 1.0, 6], [0.8, 2.55, 0.92, 6], [0.52, 3.1, 0.95, 5]] : [[1.45, 0.75, 1.5, 0], [1.1, 1.7, 1.4, 0], [0.65, 2.7, 1.35, 0]];
    ps.push(part(cyl(0.1, 0.24, hi ? 3 : 1.2, hi ? 6 : 4), bark, { low: 0.7 }));
    if (hi) ps.push(...roots(4, 0.2, 0.4, 0x54402e));
    L.forEach(([r, y, h, seg], i) => {
      if (!hi) {
        ps.push(part(new THREE.ConeGeometry(r, h, 6, 1, i > 0), green, { at: [0, y + h / 2, 0], low: 0.9 }));
        ps.push(part(new THREE.ConeGeometry(r * 0.74, h * 0.78, 6, 1, true), white, { at: [0, y + h * 0.66, 0], rot: [0, 0.4, 0] }));
        return;
      }
      const [p, b] = boughs(r, y, h, seg, 0.2, [0.8, 1.15, 0.5]); ps.push(tris(p, green, b, 0));
      /* the snow lies on top, back from the tips */
      const [q, c] = boughs(r * 0.82, y + 0.13, h * 0.95, seg, 0.1, [1, 0.95, 0.72]); ps.push(tris(q, white, c, 0));
    });
    return merge(ps);
  }
  /* umbrella thorn: a forked trunk under flat plates of leaf */
  function acacia(hi) {
    const ps = [], bark = 0x5a4029;
    if (!hi) {
      ps.push(part(cyl(0.14, 0.34, 4.2, 4), bark, {}), limb([0, 2.6, 0], [1.4, 4.5, 0.2], 0.14, 0.06, bark, 3), limb([0, 2.4, 0], [-1.4, 4.4, -0.2], 0.14, 0.06, bark, 3));
      ps.push(blob([0.2, 4.8, 0], [2.9, 0.5, 2.7], { d: 0, jitter: 0.08, low: 0.5, high: 1.1 }), blob([-0.6, 5.2, 0.3], [1.9, 0.42, 1.9], { d: 0, jitter: 0.08, low: 0.8, high: 1.2 }));
      return merge(ps);
    }
    ps.push(part(cyl(0.24, 0.36, 0.9, 7), bark, { low: 0.7 }), limb([0, 0.9, 0], [0.18, 2.5, 0.05], 0.24, 0.2, bark, 6), ...roots(4, 0.32, 0.7, 0x4c3622));
    const P = [[1.75, 4.55, 0.45, 1.55], [-1.7, 4.45, 0.65, 1.6], [0.35, 4.75, -1.65, 1.5], [0.1, 5.15, 0.25, 1.85], [0.5, 4.5, 1.8, 1.25], [-1.05, 4.85, -1.15, 1.2]];
    P.forEach((p, i) => {
      const k = [0.18 + p[0] * 0.42, 3.4 + (i % 3) * 0.2, 0.05 + p[2] * 0.42];
      ps.push(limb([0.18, 2.35 + (i % 2) * 0.12, 0.05], k, 0.14, 0.09, bark, 5), limb(k, [p[0], p[1] - 0.08, p[2]], 0.09, 0.04, bark, 4));
      ps.push(blob([p[0], p[1] + 0.12, p[2]], [p[3], 0.34 + R(0, 0.1), p[3] * R(0.88, 1.05)], { d: 1, jitter: 0.1, low: 0.55, high: 1.25 }));
    });
    return merge(ps);
  }
  function cactusTube(ps, pts, r, seg, color) {
    for (let i = 0; i < pts.length - 1; i++) ps.push(limb(pts[i], pts[i + 1], r[i], r[i + 1], color, seg, { low: 0.86, high: 1.08 }));
    const e = pts[pts.length - 1], rr = r[r.length - 1];
    ps.push(part(new THREE.SphereGeometry(rr, seg, 3, 0, TAU, 0, Math.PI / 2), color, { at: e, high: 1.15 }));
  }
  /* saguaro: ribbed column, arms that turn up, a few blossoms */
  function saguaro(hi) {
    const ps = [], g = 0x4f8a3c, seg = hi ? 10 : 5;
    cactusTube(ps, hi ? [[0, 0, 0], [0, 0.7, 0], [0.02, 1.7, 0], [0.02, 2.35, 0]] : [[0, 0, 0], [0, 2.35, 0]], hi ? [0.25, 0.3, 0.28, 0.2] : [0.29, 0.22], seg, g);
    cactusTube(ps, [[0.2, 1.05, 0], [0.55, 1.12, 0.05], [0.64, 1.35, 0.06], [0.66, 1.95, 0.06]].slice(0, 4), [0.12, 0.13, 0.13, 0.11], hi ? 7 : 4, g);
    cactusTube(ps, [[-0.2, 0.8, 0], [-0.5, 0.86, -0.08], [-0.58, 1.05, -0.09], [-0.6, 1.5, -0.1]], [0.11, 0.12, 0.12, 0.1], hi ? 7 : 4, 0x46803a);
    if (hi) {
      /* ribs: dark slits down the column */
      for (let i = 0; i < 9; i++) { const a = (i / 9) * TAU, c = Math.cos(a), s = Math.sin(a); ps.push(limb([c * 0.265, 0.1, s * 0.265], [c * 0.285 + 0.02, 2.2, s * 0.285 * 0.8], 0.02, 0.016, 0x2f5c2a, 3)); }
      [[0.02, 2.57, 0.04], [0.1, 2.52, -0.08], [0.66, 2.07, 0.06], [-0.6, 1.61, -0.1]].forEach((p) => ps.push(part(ico(0), 0xf6c9d8, { at: p, scale: [0.075, 0.05, 0.075], high: 1.2 })));
    }
    return merge(ps);
  }
  /* prickly pear: flat pads, each growing off the edge of another */
  function pear(hi) {
    const ps = [];
    const pads = [[0, 0.3, 0, 0.36, 0.1, 0], [0.26, 0.82, 0.05, 0.3, 0.5, 0.35], [-0.27, 0.78, -0.02, 0.29, -0.5, -0.3], [0.05, 0.98, -0.12, 0.25, 0, 1.0], [0.5, 1.22, 0.12, 0.22, 0.7, 0.6], [-0.45, 1.2, -0.08, 0.21, -0.6, -0.7], [0.2, 0.34, 0.36, 0.27, 0.3, 1.3], [-0.24, 0.3, -0.3, 0.26, -0.3, 0.9]];
    pads.slice(0, hi ? 8 : 4).forEach((p, i) => {
      ps.push(part(hi ? new THREE.SphereGeometry(1, 8, 5) : ico(0), i % 2 ? 0x679a48 : 0x5b8f42, { at: [p[0], p[1], p[2]], scale: [p[3], p[3] * 1.22, 0.075], rot: [0, p[5], -p[4]], low: 0.72, high: 1.12 }));
      if (hi && i > 2) ps.push(part(ico(0), i % 2 ? 0xd8405f : 0xf0b13a, { at: [p[0] + Math.sin(p[4]) * p[3], p[1] + p[3] * 1.18, p[2]], scale: 0.055 }));
    });
    return merge(ps);
  }
  /* a weathered boulder with its strata and a few chips broken off it */
  function boulder(hi) {
    const ps = [part(ico(hi ? 1 : 0), 0xffffff, { leaf: 1, jitter: 0.13, low: 0.66, high: 1.12, scale: [1, 0.92, 1] })];
    if (hi) for (let i = 0; i < 3; i++) { const a = R(0, TAU); ps.push(part(ico(0), 0xffffff, { leaf: 1, jitter: 0.2, low: 0.7, at: [Math.cos(a) * R(1.05, 1.4), -0.35, Math.sin(a) * R(1.05, 1.4)], scale: R(0.14, 0.32) })); }
    return merge(ps);
  }
  function drift(hi) {
    const g = new THREE.SphereGeometry(1, hi ? 12 : 7, hi ? 6 : 3, 0, TAU, 0, Math.PI / 2);
    /* the wind packs one side steep and lets the other trail off */
    const p = g.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i), k = 1 - p.getY(i); p.setX(i, x > 0 ? x * (1 + 0.75 * k) : x * 0.9); }
    return merge([part(g, 0xffffff, { leaf: 1, low: 0.84, high: 1.12, jitter: hi ? 0.03 : 0 })]);
  }
  /* termite cathedral: fused spires */
  function mound(hi) {
    const ps = [], c = 0x7a5a38, S = [[0, 0, 0.72, 2.3], [0.42, 0.18, 0.5, 1.55], [-0.4, 0.26, 0.48, 1.35], [0.02, -0.42, 0.5, 1.7], [-0.3, -0.3, 0.42, 1.0]];
    S.slice(0, hi ? 5 : 2).forEach((s) => { const g = new THREE.ConeGeometry(s[2], s[3], hi ? 7 : 5, hi ? 3 : 1, true); g.translate(0, s[3] / 2, 0); ps.push(part(g, c, { at: [s[0], 0, s[1]], jitter: hi ? 0.055 : 0, low: 0.76, high: 1.18 })); });
    return merge(ps);
  }
  /* meadow flower: bent stem, two leaves, five petals round an eye */
  function flower(hi) {
    const ps = [];
    if (!hi) {
      return merge([tris([0, 0, 0, 0.02, 0, 0, 0, 0.34, 0], 0x4f8a32, null, 0), part(new THREE.ConeGeometry(0.12, 0.05, 4, 1, true), 0xffffff, { leaf: 1, at: [0, 0.35, 0], rot: [Math.PI, 0, 0] })]);
    }
    ps.push(limb([0, 0, 0], [0.012, 0.33, 0], 0.013, 0.009, 0x4f8a32, 3, { low: 0.7 }));
    ps.push(tris([0, 0.04, 0, 0.1, 0.13, 0.03, 0.03, 0.12, -0.02, 0, 0.07, 0, -0.02, 0.15, 0.02, -0.1, 0.17, -0.03], 0x5a9638, null, 0));
    const pos = [], br = [];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU, w = 0.42, r = 0.125;
      const l = [Math.cos(a - w) * r * 0.74, 0.358, Math.sin(a - w) * r * 0.74], t = [Math.cos(a) * r, 0.372, Math.sin(a) * r], q = [Math.cos(a + w) * r * 0.74, 0.358, Math.sin(a + w) * r * 0.74], c = [0.012, 0.332, 0];
      pos.push(...c, ...q, ...l, ...l, ...q, ...t); br.push(0.72, 1, 1, 1, 1, 1.12);
    }
    ps.push(tris(pos, 0xffffff, br, 1));
    ps.push(part(new THREE.ConeGeometry(0.036, 0.03, 5, 1, true), 0xe8b63a, { at: [0.012, 0.362, 0], low: 0.8, high: 1.15 }));
    return merge(ps);
  }

  const DS = THREE.DoubleSide;
  const W_TREE = { height: 7.2, amp: 0.19, flutter: 0.012 };
  /* near/far in metres; far 0 = up to the fog. Fog goes by view depth, so at the
     sides of a wide screen (51 degrees off axis) it is only full at 380/cos 51 = 607 m. */
  const KINDS = {
    pine: { geo: pine, wind: W_TREE, near: 105 },
    oak: { geo: oak, wind: { height: 7, amp: 0.17, flutter: 0.02 }, near: 105 },
    birch: { geo: birch, wind: { height: 6.6, amp: 0.26, flutter: 0.028 }, near: 105 },
    snag: { geo: snag, wind: { height: 6, amp: 0.05 }, near: 90 },
    frostpine: { geo: frostpine, wind: { height: 4, amp: 0.1 }, near: 90 },
    acacia: { geo: acacia, wind: { height: 5.6, amp: 0.15, flutter: 0.012 }, near: 95 },
    saguaro: { geo: saguaro, near: 70 },
    pear: { geo: pear, near: 60 },
    boulder: { geo: boulder, near: 70 },
    drift: { geo: drift, near: 70 },
    mound: { geo: mound, near: 70 },
    flower: { geo: flower, wind: { height: 0.42, amp: 0.075, speed: 1.9 }, side: DS, near: 34, far: 190, noShadow: true },
  };
  const kinds = [], byName = {};
  const FOG_FAR = 640;
  const _o = new THREE.Object3D(), _c = new THREE.Color();

  function add(name, items) {
    const K = KINDS[name];
    if (!K || !items.length) return;
    let k = byName[name];
    const old = k ? k.items : [];
    const all = old.concat(items), n = all.length;
    if (k) { scene.remove(k.hi); scene.remove(k.lo); k.hi.dispose(); k.lo.dispose(); } else {
      k = byName[name] = { name, K, mat: kit.material({ wind: K.wind, side: K.side }), gHi: K.geo(true), gLo: K.geo(false), x: 1e9, z: 1e9, menu: null };
      kinds.push(k);
    }
    k.items = all; k.n = n;
    k.mats = new Float32Array(n * 16); k.cols = new Float32Array(n * 3); k.px = new Float32Array(n); k.pz = new Float32Array(n);
    all.forEach((it, i) => {
      const s = it.s == null ? 1 : it.s;
      _o.position.set(it.x, it.y || 0, it.z); _o.rotation.set(it.rx || 0, it.ry || 0, it.rz || 0);
      _o.scale.set(it.sx == null ? s : it.sx, it.sy == null ? s : it.sy, it.sz == null ? s : it.sz);
      _o.updateMatrix(); k.mats.set(_o.matrix.elements, i * 16);
      _c.set(it.color == null ? 0xffffff : it.color); k.cols[i * 3] = _c.r; k.cols[i * 3 + 1] = _c.g; k.cols[i * 3 + 2] = _c.b;
      k.px[i] = it.x; k.pz[i] = it.z;
    });
    const mesh = (geo, shadow) => {
      const m = new THREE.InstancedMesh(geo, k.mat, n);
      m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.instanceColor.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false; m.castShadow = shadow; m.receiveShadow = true; m.count = 0; m.visible = false; m.name = 'flora-' + name;
      scene.add(m); return m;
    };
    k.hi = mesh(k.gHi, !K.noShadow); k.lo = mesh(k.gLo, false);
    k.x = 1e9; k.menu = null;
  }

  function put(k, mesh, i, at) {
    const M = mesh.instanceMatrix.array, C = mesh.instanceColor.array, a = k.mats, c = k.cols;
    for (let j = 0, p = at * 16, q = i * 16; j < 16; j++) M[p + j] = a[q + j];
    C[at * 3] = c[i * 3]; C[at * 3 + 1] = c[i * 3 + 1]; C[at * 3 + 2] = c[i * 3 + 2];
  }
  function flush(mesh, n) {
    mesh.count = n; mesh.visible = n > 0;
    if (!n) return;
    mesh.instanceMatrix.updateRange.count = n * 16; mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor.updateRange.count = n * 3; mesh.instanceColor.needsUpdate = true;
  }
  function sort(k, px, pz, menu) {
    const scale = quality >= 2 ? 1 : quality === 1 ? 0.75 : 0.4;
    const nr = menu ? 0 : k.K.near * scale, fr = menu ? 1e6 : Math.min(k.K.far ? k.K.far * (quality ? 1 : 0.6) : far, far), n2 = nr * nr, f2 = fr * fr;
    let a = 0, b = 0;
    for (let i = 0; i < k.n; i++) {
      const dx = k.px[i] - px, dz = k.pz[i] - pz, d = dx * dx + dz * dz;
      if (d < n2) put(k, k.hi, i, a++); else if (d < f2) put(k, k.lo, i, b++);
    }
    /* where the detailed set ends inside the shadow map (menu, lower tiers) the
       silhouettes cast too, or shadows would switch on in plain view */
    k.lo.castShadow = !k.K.noShadow && (menu || quality < 2);
    flush(k.hi, a); flush(k.lo, b);
    k.x = px; k.z = pz; k.menu = menu; k.far = far;
  }
  let turn = 0, far = FOG_FAR;   /* silhouettes reach as far as the fog: further from a mountain */
  function update(px, pz, menu, view) {
    menu = !!menu; far = Math.max(FOG_FAR, (view || 0) + 10);
    /* one species a frame: a sort is a few hundredths of a millisecond. After a
       switch to or from the menu, or a new tier, all of them at once: the menu's
       shadow map is drawn a single time and has to find every tree in place. */
    let fresh = false;
    for (let t = 0; t < kinds.length; t++) if (kinds[t].menu !== menu) { sort(kinds[t], px, pz, menu); fresh = true; }
    if (fresh) return;
    for (let t = 0; t < kinds.length; t++) {
      const k = kinds[turn = (turn + 1) % kinds.length], dx = px - k.x, dz = pz - k.z, step = k.K.near * 0.09;
      if (menu || (dx * dx + dz * dz < step * step && Math.abs(k.far - far) < 12)) continue;
      sort(k, px, pz, menu);
      return;
    }
  }

  /* The home island's trees: which species stands where follows the land (oaks
     on lush ground, birches in their own groves, pines elsewhere), a few are
     dead, a few lean. Only looks: position, size and collider stay as built. */
  function trees(spots, cols, terra) {
    const by = { pine: [], oak: [], birch: [], snag: [] }, s = {}, hsl = {};
    spots.forEach((t, i) => {
      const h = hash2(t.x, t.z), h2 = hash2(t.z + 7.3, t.x - 2.1), c = cols[i].clone(); c.getHSL(hsl);
      terra.sample(t.x, t.z, s);
      let kind = 'pine';
      if (h2 < 0.045) kind = 'snag';
      else if (s.patch > 0.62 + h * 0.2) kind = 'birch';
      else if (s.field > 0.36 + h * 0.4) kind = 'oak';
      if (kind === 'oak') c.setHSL(0.235 + (hsl.h - 0.28) * 0.75, 0.44 + (hsl.s - 0.45) * 0.4, hsl.l * 0.92 + 0.03);
      else if (kind === 'birch') c.setHSL(0.185 + (hsl.h - 0.28) * 0.7, 0.5, hsl.l * 0.95 + 0.09);
      else c.setHSL(hsl.h + 0.03, hsl.s * 0.82, hsl.l * 0.96 + 0.02);
      const lean = h > 0.86 ? 0.1 + (h - 0.86) * 0.6 : 0.025;
      by[kind].push({ x: t.x, y: lean > 0.05 ? -0.05 : 0, z: t.z, sx: t.s, sy: t.sy, sz: t.s, ry: t.r, rx: Math.sin(h2 * 40) * lean, rz: Math.cos(h2 * 40) * lean, color: c });
      terra.mark('canopy', t.x, t.z, 4.9 * t.s, kind === 'snag' ? 0.35 : 0.95, 1.6 * t.s);
    });
    Object.keys(by).forEach((k) => add(k, by[k]));
  }

  return {
    add, trees, update, kinds,
    setQuality(level) { quality = level; kinds.forEach((k) => { k.x = 1e9; k.menu = null; }); },
    get stats() { const o = {}; kinds.forEach((k) => { if (k.hi.count || k.lo.count) o[k.name] = [k.hi.count, k.lo.count]; }); return o; },
  };
}
