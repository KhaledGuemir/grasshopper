/* Low-poly insect models, built for very few draw calls.
 *
 * Every model is one baked, vertex-coloured body mesh plus the handful of
 * parts that really move (a wing pair, a leg tripod, a head). Geometry and
 * materials are cached per species and colour variant and shared by every
 * individual, so spawning an insect allocates a Group and two to four Mesh
 * objects and nothing else. No insect casts a shadow: at the size of the
 * sun's shadow texels a 20 cm body would be noise, and it would double the
 * draw calls.
 *
 * Model space: +z is forward (the head), +y is up. Walkers stand with their
 * feet on y = 0; flyers are centred on their body.
 *
 * Fast wings are a single mesh holding both wings raised in a V; flipping its
 * y scale between +1 and -1 reads as a wing beat for one draw call.
 *
 * The animated parts of each model are listed in the root group's userData
 * (the game's static-mesh merge pass keeps anything referenced from there).
 */

export const MODEL_SCALE = {
  bee: 0.7, butterfly: 0.78, ant: 0.6, dragonfly: 0.7, firefly: 0.75, ladybug: 0.7, beetle: 0.55, dungbeetle: 0.62,
  moth: 0.8, mantis: 0.68, cicada: 0.75, cricket: 0.8, mosquito: 0.85, wasp: 0.7, caterpillar: 0.8,
  orbweaver: 0.8, jumpspider: 1, tarantula: 0.66, scorpion: 0.85, snail: 0.9, earthworm: 0.9, pillbug: 1, housefly: 0.8,
};
/* how many colour variants each species has */
export const MODEL_VARIANTS = {
  bee: 1, butterfly: 5, ant: 2, dragonfly: 3, firefly: 1, ladybug: 3, beetle: 2, dungbeetle: 1,
  moth: 3, mantis: 2, cicada: 2, cricket: 1, mosquito: 1, wasp: 1, caterpillar: 3,
  orbweaver: 2, jumpspider: 2, tarantula: 2, scorpion: 2, snail: 2, earthworm: 1, pillbug: 1, housefly: 1,
};

export function createInsectModels(THREE) {
  const TAU = Math.PI * 2, HALF_PI = Math.PI / 2;
  const M4 = new THREE.Matrix4();
  const Q = new THREE.Quaternion();
  const E = new THREE.Euler();
  const P3 = new THREE.Vector3();
  const S3 = new THREE.Vector3();
  const D3 = new THREE.Vector3();
  const UP = new THREE.Vector3(0, 1, 0);
  const C = new THREE.Color();
  const prims = new Map();
  const geos = new Map();

  function prim(key, make) {
    let g = prims.get(key);
    if (!g) {
      g = make();
      if (g.index) g = g.toNonIndexed();
      prims.set(key, g);
    }
    return g;
  }

  /* Collects coloured triangles from primitives into one geometry. */
  class Bake {
    constructor() {
      this.p = [];
      this.c = [];
      this.m = new THREE.Matrix4();
      this.saved = [];
    }
    push(x, y, z, rx, ry, rz, sx, sy, sz) {
      this.saved.push(this.m.clone());
      const s = sx == null ? 1 : sx;
      M4.compose(P3.set(x || 0, y || 0, z || 0), Q.setFromEuler(E.set(rx || 0, ry || 0, rz || 0)), S3.set(s, sy == null ? s : sy, sz == null ? s : sz));
      this.m.multiply(M4);
      return this;
    }
    pop() {
      this.m.copy(this.saved.pop());
      return this;
    }
    tri(color, ax, ay, az, bx, by, bz, cx, cy, cz) {
      C.set(color);
      const p = this.p, c = this.c, m = this.m;
      D3.set(ax, ay, az).applyMatrix4(m); p.push(D3.x, D3.y, D3.z);
      D3.set(bx, by, bz).applyMatrix4(m); p.push(D3.x, D3.y, D3.z);
      D3.set(cx, cy, cz).applyMatrix4(m); p.push(D3.x, D3.y, D3.z);
      c.push(C.r, C.g, C.b, C.r, C.g, C.b, C.r, C.g, C.b);
    }
    /* emit a primitive through the local matrix currently held in M4 */
    emit(geo, color) {
      const a = geo.attributes.position;
      C.set(color);
      const p = this.p, c = this.c;
      M4.premultiply(this.m);
      for (let i = 0; i < a.count; i++) {
        D3.fromBufferAttribute(a, i).applyMatrix4(M4);
        p.push(D3.x, D3.y, D3.z);
        c.push(C.r, C.g, C.b);
      }
    }
    box(w, h, d, color, x, y, z, rx, ry, rz) {
      M4.compose(P3.set(x || 0, y || 0, z || 0), Q.setFromEuler(E.set(rx || 0, ry || 0, rz || 0)), S3.set(w, h, d));
      this.emit(prim('box', () => new THREE.BoxGeometry(1, 1, 1)), color);
      return this;
    }
    ball(r, color, x, y, z, sx, sy, sz, seg) {
      const n = seg || 7;
      M4.compose(P3.set(x || 0, y || 0, z || 0), Q.identity(), S3.set(r * (sx == null ? 1 : sx), r * (sy == null ? 1 : sy), r * (sz == null ? 1 : sz)));
      this.emit(prim('ball' + n, () => new THREE.SphereGeometry(1, n, Math.max(4, n - 2))), color);
      return this;
    }
    ico(r, color, x, y, z, detail, sx, sy, sz) {
      const d = detail || 0;
      M4.compose(P3.set(x || 0, y || 0, z || 0), Q.identity(), S3.set(r * (sx == null ? 1 : sx), r * (sy == null ? 1 : sy), r * (sz == null ? 1 : sz)));
      this.emit(prim('ico' + d, () => new THREE.IcosahedronGeometry(1, d)), color);
      return this;
    }
    cone(r, h, color, x, y, z, rx, ry, rz, seg) {
      const n = seg || 5;
      M4.compose(P3.set(x || 0, y || 0, z || 0), Q.setFromEuler(E.set(rx || 0, ry || 0, rz || 0)), S3.set(r, h, r));
      this.emit(prim('cone' + n, () => new THREE.ConeGeometry(1, 1, n)), color);
      return this;
    }
    /* a thin limb from a to b */
    seg(ax, ay, az, bx, by, bz, t, color, t2) {
      D3.set(bx - ax, by - ay, bz - az);
      const len = D3.length() || 1e-4;
      Q.setFromUnitVectors(UP, D3.multiplyScalar(1 / len));
      M4.compose(P3.set((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2), Q, S3.set(t, len, t2 || t));
      this.emit(prim('box', () => new THREE.BoxGeometry(1, 1, 1)), color);
      return this;
    }
    /* a jointed limb through any number of points: [x,y,z, x,y,z, ...] */
    limb(pts, t, color, taper) {
      const n = pts.length / 3 - 1;
      for (let i = 0; i < n; i++) {
        const k = taper ? 1 - (i / n) * taper : 1;
        this.seg(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2], pts[i * 3 + 3], pts[i * 3 + 4], pts[i * 3 + 5], t * k, color);
      }
      return this;
    }
    /* A body of revolution along z. pts = [[z, r, color?], ...] in rising z;
       each ring-to-ring band takes the colour of its upper point, which is
       how stripes and segments are drawn. sx/sy flatten the cross-section. */
    lathe(pts, seg, color, sx, sy, x, y) {
      const n = seg || 6, ex = sx == null ? 1 : sx, ey = sy == null ? 1 : sy, ox = x || 0, oy = y || 0;
      for (let i = 0; i < pts.length - 1; i++) {
        const z0 = pts[i][0], r0 = pts[i][1], z1 = pts[i + 1][0], r1 = pts[i + 1][1];
        const col = pts[i + 1][2] == null ? (pts[i][2] == null ? color : pts[i][2]) : pts[i + 1][2];
        for (let k = 0; k < n; k++) {
          const a0 = (k / n) * TAU, a1 = ((k + 1) / n) * TAU;
          const c0 = Math.cos(a0) * ex, s0 = Math.sin(a0) * ey, c1 = Math.cos(a1) * ex, s1 = Math.sin(a1) * ey;
          if (r0 > 1e-4) this.tri(col, ox + c0 * r0, oy + s0 * r0, z0, ox + c1 * r0, oy + s1 * r0, z0, ox + c1 * r1, oy + s1 * r1, z1);
          if (r1 > 1e-4) this.tri(col, ox + c0 * r0, oy + s0 * r0, z0, ox + c1 * r1, oy + s1 * r1, z1, ox + c0 * r1, oy + s0 * r1, z1);
        }
      }
      const cap = (z, r, col, flip) => {
        if (r <= 0.004) return;
        for (let k = 0; k < n; k++) {
          const a0 = (k / n) * TAU, a1 = ((k + 1) / n) * TAU;
          const x0 = ox + Math.cos(a0) * ex * r, y0 = oy + Math.sin(a0) * ey * r, x1 = ox + Math.cos(a1) * ex * r, y1 = oy + Math.sin(a1) * ey * r;
          if (flip) this.tri(col, ox, oy, z, x1, y1, z, x0, y0, z);
          else this.tri(col, ox, oy, z, x0, y0, z, x1, y1, z);
        }
      };
      const first = pts[0], last = pts[pts.length - 1];
      cap(first[0], first[1], first[2] == null ? color : first[2], true);
      cap(last[0], last[1], last[2] == null ? color : last[2], false);
      return this;
    }
    /* a flat polygon in the local xz plane, drawn as a fan from its first point */
    fan(color, pts, y, both) {
      const h = y || 0;
      for (let i = 1; i < pts.length - 1; i++) {
        this.tri(color, pts[0][0], h, pts[0][1], pts[i + 1][0], h, pts[i + 1][1], pts[i][0], h, pts[i][1]);
        if (both) this.tri(color, pts[0][0], h, pts[0][1], pts[i][0], h, pts[i][1], pts[i + 1][0], h, pts[i + 1][1]);
      }
      return this;
    }
    done() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
      g.computeVertexNormals();
      g.computeBoundingSphere();
      return g;
    }
  }

  function geo(key, fn) {
    let g = geos.get(key);
    if (!g) {
      const b = new Bake();
      fn(b);
      g = b.done();
      geos.set(key, g);
    }
    return g;
  }

  /* shared, never mutated at runtime */
  const MAT = {
    matte: new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.92, metalness: 0 }),
    gloss: new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.42, metalness: 0.05 }),
    wing: new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.85, metalness: 0, side: THREE.DoubleSide }),
    shell: new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.42, metalness: 0.05, side: THREE.DoubleSide }),
    /* cicada wings: a clearer membrane that lets the dark veins carry the shape */
    vein: new THREE.MeshStandardMaterial({
      vertexColors: true, flatShading: true, roughness: 0.3, metalness: 0, side: THREE.DoubleSide,
      transparent: true, opacity: 0.72, depthWrite: false,
    }),
    clear: new THREE.MeshStandardMaterial({
      vertexColors: true, flatShading: true, roughness: 0.25, metalness: 0, side: THREE.DoubleSide,
      transparent: true, opacity: 0.5, depthWrite: false,
    }),
  };

  function mesh(g, m) {
    const o = new THREE.Mesh(g, m);
    o.castShadow = false;
    o.receiveShadow = !m.transparent;
    return o;
  }
  function root(kind, variant) {
    const g = new THREE.Group();
    g.rotation.order = 'YXZ';
    g.scale.setScalar(MODEL_SCALE[kind] || 1);
    g.userData = { kind, variant };
    return g;
  }
  const scaleHex = (hex, k) => C.set(hex).multiplyScalar(k).getHex();

  /* shrink an outline towards its centroid (for the bright inner panel of a wing) */
  function inset(pts, k, dx, dz) {
    let cx = 0, cz = 0;
    for (let i = 0; i < pts.length; i++) { cx += pts[i][0]; cz += pts[i][1]; }
    cx /= pts.length; cz /= pts.length;
    return pts.map((p) => [cx + (p[0] - cx) * k + (dx || 0), cz + (p[1] - cz) * k + (dz || 0)]);
  }
  const mirror = (pts, s) => pts.map((p) => [p[0] * s, p[1]]);
  function disc(cx, cz, r, n) {
    const out = [];
    for (let i = 0; i < n; i++) out.push([cx + Math.cos((i / n) * TAU) * r, cz + Math.sin((i / n) * TAU) * r]);
    return out;
  }

  /* Both wings of a pair in one geometry, raised by `dihedral` and swept back
     by `sweep`. Scaling the mesh's y between +1 and -1 flaps them. */
  function wingPair(b, color, pts, hingeX, hingeY, hingeZ, dihedral, sweep, extra) {
    for (const s of [-1, 1]) {
      b.push(s * hingeX, hingeY, hingeZ, 0, s * (sweep || 0), s * (dihedral || 0));
      b.fan(color, mirror(pts, s), 0);
      if (extra) extra(b, s);
      b.pop();
    }
  }

  /* Six legs as two alternating tripods. legs = [front, mid, hind] for the
     right side, each a flat list of points hip -> knee -> foot. Tripod 0 is
     left-front, right-mid, left-hind; tripod 1 is the mirror image. */
  function tripod(b, which, legs, t, color, taper) {
    for (let i = 0; i < 3; i++) {
      const s = (i % 2 === 0) === (which === 0) ? -1 : 1;
      const src = legs[i], pts = new Array(src.length);
      for (let k = 0; k < src.length; k += 3) { pts[k] = src[k] * s; pts[k + 1] = src[k + 1]; pts[k + 2] = src[k + 2]; }
      b.limb(pts, t, color, taper);
    }
  }
  function allLegs(b, legs, t, color, taper) {
    tripod(b, 0, legs, t, color, taper);
    tripod(b, 1, legs, t, color, taper);
  }

  /* ---------------------------------------------------------------- bee */
  function buildBee(variant, pollen) {
    const g = root('bee', variant);
    const Y = 0xf2b824, K = 0x1b1712, FUR = 0xd69a1c;
    const body = mesh(geo('bee:body' + (pollen ? ':p' : ''), (b) => {
      b.lathe([[-0.27, 0.004, K], [-0.24, 0.045, K], [-0.2, 0.082, Y], [-0.155, 0.1, K], [-0.11, 0.104, Y], [-0.065, 0.094, K], [-0.03, 0.07, Y]], 7, Y, 1, 0.94);
      b.ico(0.088, FUR, 0, 0.012, 0.045, 1, 1, 1, 1.05);
      b.ball(0.062, K, 0, 0, 0.155, 1.05, 0.95, 0.9, 6);
      for (const s of [-1, 1]) {
        b.ball(0.03, 0x0a0a0a, s * 0.046, 0.012, 0.17, 0.7, 1.1, 1, 5);
        b.limb([s * 0.02, 0.045, 0.2, s * 0.04, 0.085, 0.235, s * 0.055, 0.075, 0.285], 0.011, K);
        b.limb([s * 0.05, -0.05, 0.09, s * 0.085, -0.105, 0.12, s * 0.08, -0.15, 0.1], 0.014, K);
        b.limb([s * 0.06, -0.055, 0.04, s * 0.105, -0.11, 0.03, s * 0.1, -0.16, 0.0], 0.014, K);
        b.limb([s * 0.055, -0.055, -0.01, s * 0.1, -0.1, -0.07, s * 0.09, -0.17, -0.11], 0.017, K);
        if (pollen) b.ico(0.034, 0xf6dc4a, s * 0.1, -0.11, -0.075, 0);
      }
      b.cone(0.014, 0.05, K, 0, 0, -0.285, -Math.PI / 2, 0, 0, 4);
    }), MAT.matte);
    const wings = mesh(geo('bee:wings', (b) => {
      wingPair(b, 0xeef4ff, [[0, 0.02], [0.07, 0.06], [0.2, 0.05], [0.27, -0.01], [0.24, -0.08], [0.1, -0.09], [0, -0.04]], 0.035, 0.085, 0.05, 0.5, 0.5);
    }), MAT.clear);
    g.add(body, wings);
    g.userData.wing = wings;
    g.userData.wings = [wings];
    g.userData.body = body;
    return g;
  }

  /* ---------------------------------------------------------- butterfly */
  const BUTTERFLY = [
    [0xc8601a, 0x1c120a, 0xd8c8a0, 0x8a6a48], /* monarch orange */
    [0x2f66d0, 0x0e1838, 0x9ac0e8, 0x5a6070], /* morpho blue */
    [0xc0a020, 0x34260a, 0xd8cc90, 0x94885c], /* brimstone yellow */
    [0xc04a78, 0x34101f, 0xd8a8bc, 0x8a6a78], /* pink */
    [0xb8b4a6, 0x3a3128, 0xd0ccc0, 0x94907f], /* cabbage white */
  ];
  const BF_FORE = [[0, 0.07], [0.1, 0.2], [0.33, 0.3], [0.41, 0.23], [0.36, 0.09], [0.24, 0.0], [0, -0.03]];
  const BF_HIND = [[0, 0.0], [0.24, 0.0], [0.32, -0.1], [0.28, -0.24], [0.15, -0.31], [0.05, -0.22], [0, -0.13]];
  function buildButterfly(variant) {
    const g = root('butterfly', variant);
    const pal = BUTTERFLY[variant % BUTTERFLY.length];
    const BODY = 0x2a211a;
    const body = mesh(geo('butterfly:body', (b) => {
      b.lathe([[-0.22, 0.004], [-0.17, 0.026], [-0.06, 0.036], [-0.02, 0.03]], 6, BODY, 1, 1, 0, 0);
      b.lathe([[-0.02, 0.03], [0.02, 0.046], [0.07, 0.042], [0.1, 0.024]], 6, 0x3a2e24, 1, 1, 0, 0.005);
      b.ball(0.036, BODY, 0, 0.01, 0.125, 1, 1, 1, 6);
      for (const s of [-1, 1]) {
        b.ball(0.02, 0x0c0c0c, s * 0.028, 0.02, 0.137, 1, 1, 1, 5);
        b.limb([s * 0.015, 0.035, 0.15, s * 0.05, 0.1, 0.26, s * 0.06, 0.12, 0.3], 0.008, BODY);
        b.ball(0.013, BODY, s * 0.062, 0.125, 0.31, 1, 1, 1.6, 4);
        for (const z of [0.07, 0.03, -0.01]) b.limb([s * 0.02, -0.02, z, s * 0.06, -0.07, z + 0.02, s * 0.065, -0.11, z], 0.008, BODY);
      }
    }), MAT.matte);
    const wings = [];
    for (const s of [-1, 1]) {
      const w = mesh(geo('butterfly:wing:' + variant + ':' + s, (b) => {
        const layer = (pts, light) => {
          const o = mirror(pts, s);
          b.fan(scaleHex(pal[3], 0.62), o, -0.004);       /* dull underside with a darker rim */
          b.fan(pal[3], inset(o, light + 0.06, s * -0.01, 0), -0.008);
          b.fan(pal[1], o, 0);                            /* dark margin */
          b.fan(pal[0], inset(o, light, s * -0.012, 0), 0.004); /* bright panel */
        };
        layer(BF_FORE, 0.78);
        layer(BF_HIND, 0.8);
        b.fan(pal[2], disc(s * 0.33, 0.2, 0.026, 5), 0.007);
        b.fan(pal[2], disc(s * 0.26, 0.24, 0.018, 5), 0.007);
        b.fan(pal[2], disc(s * 0.2, -0.16, 0.03, 5), 0.007);
        b.fan(pal[1], disc(s * 0.2, -0.16, 0.014, 5), 0.009);
        /* veins: thin dark rays from the wing root */
        b.fan(pal[1], [[0, 0.02], [s * 0.34, 0.2], [s * 0.345, 0.185]], 0.006);
        b.fan(pal[1], [[0, 0.0], [s * 0.3, 0.06], [s * 0.3, 0.045]], 0.006);
        b.fan(pal[1], [[0, -0.03], [s * 0.26, -0.16], [s * 0.25, -0.17]], 0.006);
        const under = scaleHex(pal[3], 0.55);
        b.fan(under, [[0, 0.02], [s * 0.34, 0.2], [s * 0.345, 0.185]], -0.01);
        b.fan(under, [[0, 0.0], [s * 0.3, 0.06], [s * 0.3, 0.045]], -0.01);
        b.fan(under, [[0, -0.03], [s * 0.26, -0.16], [s * 0.25, -0.17]], -0.01);
        b.fan(pal[2], disc(s * 0.2, -0.16, 0.022, 5), -0.01);
      }), MAT.wing);
      w.position.set(s * 0.022, 0.03, 0.02);
      g.add(w);
      wings.push(w);
    }
    g.add(body);
    g.userData.wings = wings; /* [left, right] */
    g.userData.body = body;
    return g;
  }

  /* ---------------------------------------------------------------- ant */
  const ANT_LEGS = [
    [0.03, 0.1, 0.04, 0.075, 0.15, 0.1, 0.115, 0, 0.16],
    [0.03, 0.1, 0.0, 0.09, 0.15, -0.005, 0.135, 0, -0.02],
    [0.03, 0.1, -0.04, 0.08, 0.16, -0.12, 0.115, 0, -0.22],
  ];
  function buildAnt(variant, carry) {
    const g = root('ant', variant);
    const c = variant % 2 ? 0x8a2a1a : 0x2a1a14, dk = 0x120c0a;
    const body = mesh(geo('ant:body:' + (variant % 2) + (carry ? ':c' : ''), (b) => {
      b.ball(0.08, c, 0, 0.125, -0.175, 0.92, 0.84, 1.35, 7);
      b.ball(0.024, c, 0, 0.115, -0.065, 1, 1.2, 1, 5);
      b.ball(0.05, c, 0, 0.11, 0.0, 0.8, 0.8, 1.45, 6);
      b.ball(0.062, c, 0, 0.125, 0.125, 1.05, 0.85, 1, 6);
      for (const s of [-1, 1]) {
        b.ball(0.014, dk, s * 0.042, 0.14, 0.15, 1, 1, 1, 4);
        b.limb([s * 0.025, 0.15, 0.165, s * 0.07, 0.2, 0.2, s * 0.085, 0.16, 0.29], 0.011, dk);
        b.seg(s * 0.02, 0.1, 0.17, s * 0.012, 0.085, 0.215, 0.013, dk);
      }
      if (carry) b.box(0.075, 0.07, 0.075, 0xf6ecd2, 0, 0.13, 0.25, 0.3, 0.4, 0.2);
    }), MAT.matte);
    const legs = [0, 1].map((w) => mesh(geo('ant:legs:' + w, (b) => tripod(b, w, ANT_LEGS, 0.014, dk)), MAT.matte));
    g.add(body, legs[0], legs[1]);
    g.userData.legs = legs;
    g.userData.body = body;
    return g;
  }

  /* ---------------------------------------------------------- dragonfly */
  const DRAGON = [
    [0x2f8fe0, 0x163f78, 0x3fd0c0], /* blue darter */
    [0x58b43a, 0x24521c, 0x9ad84a], /* emerald */
    [0xdc4a2c, 0x7a1f12, 0xe89a3a], /* red skimmer */
  ];
  function buildDragonfly(variant) {
    const g = root('dragonfly', variant);
    const pal = DRAGON[variant % DRAGON.length];
    const body = mesh(geo('dragonfly:body:' + variant, (b) => {
      /* long segmented abdomen with a clubbed tip */
      const ab = [[-0.47, 0.004], [-0.45, 0.024, pal[1]]];
      for (let i = 0; i < 9; i++) ab.push([-0.42 + i * 0.046, i === 0 ? 0.03 : 0.02 + i * 0.0018, i % 2 ? pal[1] : pal[0]]);
      ab.push([0.0, 0.042, pal[0]]);
      b.lathe(ab, 6, pal[0]);
      /* humped thorax with pale shoulder stripes */
      b.ball(0.07, pal[0], 0, 0.012, 0.075, 0.95, 1.1, 1.45, 7);
      for (const s of [-1, 1]) b.box(0.012, 0.07, 0.075, 0xe8f0c0, s * 0.062, 0.02, 0.08, 0, 0, s * 0.25);
      /* the head is almost all eye */
      b.ball(0.04, pal[1], 0, 0.0, 0.195, 1, 1, 0.8, 6);
      for (const s of [-1, 1]) {
        b.ball(0.05, pal[2], s * 0.04, 0.018, 0.2, 1, 1.05, 0.95, 7);
        for (const z of [0.13, 0.09, 0.05]) b.limb([s * 0.03, -0.05, z, s * 0.07, -0.1, z + 0.04, s * 0.05, -0.13, z + 0.09], 0.009, 0x16130f);
      }
    }), MAT.gloss);
    const FORE = [[0, 0.02], [0.1, 0.045], [0.3, 0.05], [0.4, 0.025], [0.42, -0.01], [0.34, -0.04], [0.1, -0.035], [0, -0.02]];
    const HIND = [[0, 0.025], [0.08, 0.06], [0.28, 0.06], [0.38, 0.03], [0.4, -0.01], [0.3, -0.05], [0.08, -0.05], [0, -0.025]];
    const stigma = (b, s) => b.fan(0x2a2018, [[s * 0.33, 0.046], [s * 0.39, 0.03], [s * 0.38, 0.016], [s * 0.32, 0.03]], 0.002);
    const fore = mesh(geo('dragonfly:fore', (b) => wingPair(b, 0xdcecf6, FORE, 0.03, 0.07, 0.11, 0.42, -0.1, stigma)), MAT.clear);
    const hind = mesh(geo('dragonfly:hind', (b) => wingPair(b, 0xd4e6f2, HIND, 0.03, 0.07, 0.035, 0.42, 0.12, stigma)), MAT.clear);
    g.add(body, fore, hind);
    g.userData.wings = [fore, hind];
    g.userData.body = body;
    return g;
  }

  /* ------------------------------------------------------------ firefly */
  function buildFirefly(variant) {
    const g = root('firefly', variant);
    const body = mesh(geo('firefly:body', (b) => {
      const DK = 0x231d1a, EDGE = 0xd6ae52;
      /* soft wing cases with a pale margin */
      b.lathe([[-0.1, 0.004], [-0.085, 0.03], [-0.02, 0.04], [0.045, 0.036], [0.06, 0.02]], 6, DK, 1, 0.55, 0, 0.012);
      for (const s of [-1, 1]) b.box(0.007, 0.012, 0.13, EDGE, s * 0.037, 0.012, -0.02, 0, s * 0.06, 0);
      b.box(0.004, 0.012, 0.14, 0x0e0b0a, 0, 0.033, -0.02);
      /* the red head shield with its dark spot hides the head from above */
      b.ball(0.04, 0xd8452f, 0, 0.012, 0.075, 1.05, 0.42, 0.85, 6);
      b.ball(0.016, DK, 0, 0.024, 0.078, 1, 0.5, 1.2, 5);
      b.ball(0.02, DK, 0, 0.0, 0.1, 1.1, 0.8, 0.8, 5);
      /* the lantern: the pale last segments under the tail */
      b.ball(0.034, 0xeaff8c, 0, -0.008, -0.07, 1, 0.6, 1.25, 6);
      for (const s of [-1, 1]) {
        b.limb([s * 0.012, 0.005, 0.115, s * 0.03, 0.03, 0.16, s * 0.04, 0.02, 0.2], 0.007, DK);
        for (const z of [0.05, 0.01, -0.03]) b.limb([s * 0.02, -0.005, z, s * 0.06, -0.035, z + 0.01, s * 0.065, -0.06, z - 0.01], 0.008, DK);
      }
    }), MAT.matte);
    const wings = mesh(geo('firefly:wings', (b) => {
      wingPair(b, 0xcfd4e0, [[0, 0.01], [0.05, 0.035], [0.16, 0.03], [0.2, -0.01], [0.16, -0.05], [0.04, -0.04]], 0.015, 0.03, 0.02, 0.5, 0.35);
    }), MAT.clear);
    g.add(body, wings);
    g.userData.wing = wings;
    g.userData.wings = [wings];
    g.userData.body = body;
    return g;
  }

  /* ------------------------------------------------------------ ladybug */
  const LADY = [[0xd9261c, 7], [0xf0861e, 11], [0xf2c81e, 9]];
  const LADY_SPOTS = [[0, 0.045], [0.045, 0.02], [0.06, -0.035], [0.035, -0.08], [0.02, -0.03], [0.07, 0.005]];
  function ladyShell(b, col, nSpots, s, open) {
    /* one wing case: half of a flattened dome, hinged at the front */
    if (open) b.push(s * 0.012, 0.05, 0.05, -0.55, -s * 1.05, s * 0.5);
    else b.push(s * 0.001, 0.05, 0.05, 0, 0, 0);
    M4.compose(P3.set(0, 0, -0.065), Q.setFromEuler(E.set(0, s > 0 ? Math.PI / 2 : -Math.PI / 2, 0)), S3.set(0.105, 0.064, 0.082));
    b.emit(prim('halfdome', () => new THREE.SphereGeometry(1, 8, 4, 0, Math.PI, 0, Math.PI / 2)), col);
    /* an odd count puts one spot on the seam; the rest are split between the cases */
    const each = Math.min(LADY_SPOTS.length - 1, Math.floor(nSpots / 2));
    for (let i = nSpots % 2 && s > 0 ? 0 : 1; i <= each; i++) {
      const p = LADY_SPOTS[i];
      const x = i === 0 ? s * 0.007 : p[0] * s, zc = p[1];
      const k = Math.max(0, 1 - (x / 0.082) * (x / 0.082) - (zc / 0.105) * (zc / 0.105));
      b.ball(0.014, 0x0e0c0c, x, Math.sqrt(k) * 0.064 + 0.001, zc - 0.065, 1, 0.35, 1, 5);
    }
    b.pop();
  }
  function buildLadybug(variant) {
    const g = root('ladybug', variant);
    const pal = LADY[variant % LADY.length], K = 0x0e0c0c;
    const base = mesh(geo('ladybug:base', (b) => {
      b.ball(0.07, K, 0, 0.04, -0.015, 1.05, 0.5, 1.35, 7);         /* belly and abdomen */
      b.ball(0.052, K, 0, 0.052, 0.062, 1.2, 0.7, 0.62, 7);         /* pronotum */
      for (const s of [-1, 1]) b.ball(0.02, 0xf4f0e6, s * 0.043, 0.062, 0.078, 1, 0.6, 0.8, 5); /* white cheeks */
      b.ball(0.03, K, 0, 0.042, 0.1, 1.1, 0.8, 0.8, 6);             /* head */
      for (const s of [-1, 1]) {
        b.ball(0.008, 0xf4f0e6, s * 0.016, 0.05, 0.123, 1, 1, 0.6, 4);
        b.limb([s * 0.012, 0.05, 0.12, s * 0.03, 0.06, 0.15, s * 0.04, 0.05, 0.165], 0.006, K);
      }
      allLegs(b, [
        [0.04, 0.035, 0.05, 0.085, 0.05, 0.08, 0.1, 0, 0.1],
        [0.05, 0.035, 0.0, 0.1, 0.05, 0.0, 0.115, 0, 0.0],
        [0.04, 0.035, -0.05, 0.085, 0.05, -0.09, 0.1, 0, -0.12],
      ], 0.011, K);
    }), MAT.matte);
    const shut = mesh(geo('ladybug:shut:' + variant, (b) => {
      for (const s of [-1, 1]) ladyShell(b, pal[0], pal[1], s, false);
      b.box(0.005, 0.008, 0.1, K, 0, 0.111, -0.015);
    }), MAT.gloss);
    const open = mesh(geo('ladybug:open:' + variant, (b) => {
      for (const s of [-1, 1]) ladyShell(b, pal[0], pal[1], s, true);
    }), MAT.shell);
    const wings = mesh(geo('ladybug:wings', (b) => {
      wingPair(b, 0xcfd0d8, [[0, 0.02], [0.06, 0.05], [0.2, 0.03], [0.25, -0.03], [0.2, -0.1], [0.06, -0.1], [0, -0.04]], 0.015, 0.07, 0.0, 0.45, 0.6);
    }), MAT.clear);
    open.visible = false;
    wings.visible = false;
    g.add(base, shut, open, wings);
    g.userData.shut = shut;
    g.userData.open = open;
    g.userData.wing = wings;
    g.userData.wings = [wings];
    g.userData.body = base;
    return g;
  }

  /* ------------------------------------------------------------- beetle */
  const BEETLE_LEGS = [
    [0.05, 0.07, 0.09, 0.13, 0.12, 0.15, 0.18, 0, 0.2, 0.2, 0, 0.24],
    [0.06, 0.07, 0.01, 0.16, 0.13, 0.0, 0.21, 0, -0.01, 0.24, 0, -0.03],
    [0.05, 0.07, -0.07, 0.13, 0.13, -0.17, 0.17, 0, -0.26, 0.19, 0, -0.3],
  ];
  function buildBeetle(variant) {
    const g = root('beetle', variant);
    const rhino = variant % 2 === 1;
    const SHELL = rhino ? 0x35221a : 0x5a2b17, K = rhino ? 0x1f1510 : 0x191310, HORN = rhino ? 0x241710 : 0x4a180f;
    const body = mesh(geo('beetle:body:' + (rhino ? 1 : 0), (b) => {
      /* ridged wing cases */
      b.ball(0.105, SHELL, 0, 0.1, -0.09, 1, 0.66, 1.6, 8);
      b.box(0.006, 0.012, 0.3, K, 0, 0.168, -0.09);
      for (const s of [-1, 1]) b.box(0.005, 0.01, 0.24, scaleHex(SHELL, 0.72), s * 0.05, 0.158, -0.1, 0, 0, s * 0.5);
      b.ball(0.09, K, 0, 0.098, 0.085, 1.12, 0.62, 0.78, 7);   /* pronotum */
      b.ball(0.06, K, 0, 0.085, 0.165, 1.15, 0.55, 0.8, 6);    /* head */
      b.ball(0.07, scaleHex(SHELL, 0.6), 0, 0.055, -0.04, 1.1, 0.5, 2.2, 6); /* belly */
      for (const s of [-1, 1]) {
        b.ball(0.014, 0x050505, s * 0.06, 0.09, 0.185, 1, 1, 1, 4);
        b.limb([s * 0.035, 0.095, 0.2, s * 0.075, 0.12, 0.23, s * 0.11, 0.1, 0.225], 0.009, K);
        b.box(0.03, 0.008, 0.012, HORN, s * 0.118, 0.1, 0.225);
      }
      if (rhino) {
        /* a long curved head horn and a short one above it */
        b.limb([0, 0.09, 0.19, 0, 0.14, 0.29, 0, 0.23, 0.33, 0, 0.3, 0.3], 0.032, HORN, 0.45);
        b.box(0.07, 0.02, 0.03, HORN, 0, 0.305, 0.3, 0.3, 0, 0);
        b.limb([0, 0.15, 0.1, 0, 0.2, 0.16, 0, 0.22, 0.2], 0.03, HORN, 0.4);
      } else {
        /* antler jaws, each with an inner tine */
        for (const s of [-1, 1]) {
          b.limb([s * 0.035, 0.08, 0.2, s * 0.095, 0.095, 0.29, s * 0.085, 0.1, 0.37, s * 0.04, 0.1, 0.42], 0.026, HORN, 0.4);
          b.seg(s * 0.092, 0.097, 0.31, s * 0.045, 0.1, 0.33, 0.016, HORN);
        }
      }
    }), MAT.gloss);
    const legs = [0, 1].map((w) => mesh(geo('beetle:legs:' + w, (b) => tripod(b, w, BEETLE_LEGS, 0.024, K, 0.35)), MAT.matte));
    g.add(body, legs[0], legs[1]);
    g.userData.legs = legs;
    g.userData.body = body;
    return g;
  }

  /* -------------------------------------------------------- dung beetle */
  const DUNG_LEGS = [
    [0.05, 0.1, 0.1, 0.14, 0.1, 0.17, 0.17, 0, 0.21],
    [0.06, 0.13, 0.02, 0.16, 0.16, 0.0, 0.2, 0, -0.02],
    [0.05, 0.2, -0.07, 0.14, 0.29, -0.14, 0.12, 0.245, -0.22],
  ];
  function buildDungBeetle(variant) {
    const g = root('dungbeetle', variant);
    const K = 0x15130f, SH = 0x1c2622;
    const body = mesh(geo('dungbeetle:body', (b) => {
      /* head down, tail up: the pushing stance is baked into the mesh */
      b.push(0, 0.15, 0, 0.5, 0, 0);
      b.ball(0.1, SH, 0, 0.0, -0.06, 1.05, 0.72, 1.25, 8);
      b.box(0.005, 0.01, 0.22, K, 0, 0.072, -0.06);
      for (const s of [-1, 1]) b.box(0.004, 0.008, 0.18, K, s * 0.045, 0.064, -0.065, 0, 0, s * 0.45);
      b.ball(0.092, K, 0, -0.005, 0.085, 1.15, 0.62, 0.72, 7);
      /* the flat shovel head with a toothed front edge */
      b.box(0.15, 0.022, 0.085, K, 0, -0.03, 0.165);
      for (const x of [-0.055, -0.02, 0.02, 0.055]) b.cone(0.016, 0.04, K, x, -0.03, 0.215, Math.PI / 2, 0, 0, 4);
      for (const s of [-1, 1]) {
        b.limb([s * 0.05, -0.015, 0.17, s * 0.085, 0.0, 0.2], 0.008, K);
        b.box(0.03, 0.01, 0.014, 0xc8782a, s * 0.095, 0.002, 0.203);
      }
      b.pop();
    }), MAT.gloss);
    const legs = [0, 1].map((w) => mesh(geo('dungbeetle:legs:' + w, (b) => {
      tripod(b, w, DUNG_LEGS, 0.026, K, 0.3);
      /* broad toothed shins on the digging legs */
      const s = w === 0 ? -1 : 1;
      b.box(0.02, 0.05, 0.06, K, s * 0.155, 0.045, 0.19, 0.4, 0, 0);
    }), MAT.matte));
    const ball = mesh(geo('dungbeetle:ball', (b) => {
      /* a lumpy ball whose two-tone facets make the rolling readable */
      const src = new THREE.IcosahedronGeometry(1, 1).toNonIndexed().attributes.position;
      const cols = [0x6b4a2a, 0x5a3d22, 0x7a5a34, 0x9a7b46, 0x4f3620];
      for (let i = 0; i < src.count; i += 3) {
        const v = [];
        for (let k = 0; k < 3; k++) {
          const x = src.getX(i + k), y = src.getY(i + k), z = src.getZ(i + k);
          const lump = 1 + 0.07 * Math.sin(x * 7.1 + y * 3.3) * Math.cos(z * 5.7 + x * 2.1);
          v.push(x * 0.15 * lump, y * 0.15 * lump, z * 0.15 * lump);
        }
        b.tri(cols[(i / 3) % 5 === 3 ? 3 : (i / 3) % cols.length], v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7], v[8]);
      }
      b.box(0.012, 0.012, 0.12, 0xc9b06a, 0.06, 0.12, 0.02, 0.4, 0.7, 0.2);
      b.box(0.01, 0.01, 0.1, 0xc9b06a, -0.09, -0.06, 0.08, 1.1, 0.2, 0.5);
    }), MAT.matte);
    ball.position.set(0, 0.15, -0.26);
    g.add(body, legs[0], legs[1], ball);
    g.userData.legs = legs;
    g.userData.ball = ball;
    g.userData.body = body;
    return g;
  }

  /* --------------------------------------------------------------- moth */
  const MOTH = [
    [0x6a5a44, 0x33281c, 0x8a7a5e, 0x9a8c72], /* brown owlet */
    [0x8e8e86, 0x2e2e2a, 0xa4a49c, 0xb0b0a6], /* peppered grey */
    [0x5a4c3c, 0x241c16, 0xc0621a, 0x857660], /* orange underwing */
  ];
  const MOTH_FORE = [[0, 0.05], [0.12, 0.11], [0.29, 0.1], [0.31, 0.02], [0.22, -0.08], [0, -0.06]];
  const MOTH_HIND = [[0, -0.02], [0.17, -0.07], [0.2, -0.15], [0.14, -0.22], [0.05, -0.2], [0, -0.13]];
  function buildMoth(variant) {
    const g = root('moth', variant);
    const pal = MOTH[variant % MOTH.length];
    const body = mesh(geo('moth:body:' + variant, (b) => {
      b.lathe([[-0.15, 0.004], [-0.12, 0.03], [-0.05, 0.044], [0.0, 0.04]], 6, pal[3]);
      b.ico(0.056, pal[0], 0, 0.008, 0.035, 1, 1, 1, 1.1);
      b.ball(0.034, pal[1], 0, 0.0, 0.1, 1.1, 1, 0.9, 6);
      for (const s of [-1, 1]) {
        b.ball(0.02, 0x0b0b0b, s * 0.028, 0.006, 0.112, 1, 1, 1, 5);
        /* feathery antennae */
        b.push(s * 0.016, 0.03, 0.12, -0.5, -s * 0.5, s * 0.3);
        b.fan(pal[1], [[0, 0], [s * 0.022, 0.04], [s * 0.012, 0.13], [0, 0.15], [-s * 0.012, 0.13], [-s * 0.016, 0.04]], 0, true);
        b.pop();
        for (const z of [0.06, 0.02, -0.02]) b.limb([s * 0.02, -0.03, z, s * 0.06, -0.07, z + 0.01, s * 0.06, -0.1, z - 0.01], 0.009, pal[1]);
      }
    }), MAT.matte);
    const wings = mesh(geo('moth:wings:' + variant, (b) => {
      for (const s of [-1, 1]) {
        b.push(s * 0.02, 0.03, 0.03, 0, 0, s * 0.6);
        const fore = mirror(MOTH_FORE, s), hind = mirror(MOTH_HIND, s);
        b.fan(pal[2], hind, -0.003);
        b.fan(scaleHex(pal[2], 0.55), [[s * 0.13, -0.19], [s * 0.2, -0.15], [s * 0.17, -0.08], [s * 0.1, -0.12]], -0.001);
        b.fan(pal[0], fore, 0);
        /* a dark band, a pale wavy line and an eyespot on each forewing */
        b.fan(pal[1], [[s * 0.11, 0.105], [s * 0.15, 0.108], [s * 0.19, -0.045], [s * 0.15, -0.065]], 0.003);
        b.fan(pal[3], [[s * 0.2, 0.105], [s * 0.225, 0.104], [s * 0.255, -0.04], [s * 0.235, -0.06]], 0.003);
        b.fan(pal[3], disc(s * 0.075, 0.035, 0.028, 6), 0.004);
        b.fan(pal[1], disc(s * 0.075, 0.035, 0.014, 5), 0.006);
        b.pop();
      }
    }), MAT.wing);
    g.add(body, wings);
    g.userData.wing = wings;
    g.userData.wings = [wings];
    g.userData.body = body;
    return g;
  }

  /* ------------------------------------------------------------- mantis */
  function buildMantis(variant) {
    const g = root('mantis', variant);
    const brown = variant % 2 === 1;
    const G = brown ? 0x8a6c40 : 0x4f8f2a, G2 = brown ? 0x65502c : 0x386a1e, LT = brown ? 0xa89268 : 0x74b23e;
    const body = mesh(geo('mantis:body:' + (brown ? 1 : 0), (b) => {
      /* long abdomen carried low behind, leaf-like wings folded on top */
      b.push(0, 0.17, -0.02, -0.12, 0, 0);
      b.lathe([[-0.3, 0.004], [-0.26, 0.03], [-0.14, 0.052], [-0.02, 0.04], [0.02, 0.03]], 6, G, 1, 0.8);
      b.fan(LT, [[0, 0.01], [0.045, -0.02], [0.05, -0.2], [0.02, -0.31], [-0.02, -0.31], [-0.05, -0.2], [-0.045, -0.02]], 0.046, true);
      b.box(0.004, 0.006, 0.28, G2, 0, 0.05, -0.16);
      b.pop();
      /* the long upright neck */
      b.limb([0, 0.17, 0.0, 0, 0.25, 0.08, 0, 0.34, 0.14], 0.04, G, 0.25);
      /* four thin walking legs with high knees */
      for (const s of [-1, 1]) {
        b.limb([s * 0.02, 0.17, 0.0, s * 0.09, 0.215, 0.05, s * 0.13, 0, 0.1, s * 0.14, 0, 0.135], 0.014, G2);
        b.limb([s * 0.02, 0.165, -0.04, s * 0.1, 0.225, -0.13, s * 0.14, 0, -0.25, s * 0.15, 0, -0.285], 0.014, G2);
      }
    }), MAT.matte);
    const head = mesh(geo('mantis:head:' + (brown ? 1 : 0), (b) => {
      /* a triangle: wide across the eyes, pointed at the mouth */
      b.cone(0.058, 0.075, G, 0, -0.012, 0.012, Math.PI, 0, 0, 3);
      b.ball(0.03, G, 0, 0.012, 0.0, 1.5, 0.7, 0.9, 5);
      for (const s of [-1, 1]) {
        b.ball(0.026, LT, s * 0.05, 0.018, 0.008, 1, 1.15, 1, 6);
        b.ball(0.008, 0x0a0a0a, s * 0.056, 0.02, 0.03, 1, 1, 1, 4);
        b.limb([s * 0.014, 0.03, 0.012, s * 0.04, 0.12, 0.06, s * 0.06, 0.17, 0.13], 0.006, G2);
      }
    }), MAT.matte);
    head.position.set(0, 0.355, 0.15);
    const arms = mesh(geo('mantis:arms:' + (brown ? 1 : 0), (b) => {
      /* raptorial forelegs folded in prayer: coxa down, spined femur up, shin folded back */
      for (const s of [-1, 1]) {
        b.seg(s * 0.03, 0, 0.0, s * 0.045, -0.1, 0.06, 0.028, G);
        b.seg(s * 0.045, -0.1, 0.06, s * 0.045, 0.025, 0.15, 0.034, G, 0.04);
        b.seg(s * 0.045, 0.025, 0.15, s * 0.045, -0.085, 0.1, 0.018, LT);
        for (let i = 0; i < 3; i++) b.cone(0.008, 0.028, G2, s * 0.045, -0.062 + i * 0.03, 0.105 + i * 0.022, 2.2, 0, 0, 3);
      }
    }), MAT.matte);
    arms.position.set(0, 0.3, 0.11);
    g.add(body, head, arms);
    g.userData.head = head;
    g.userData.claws = arms;
    g.userData.body = body;
    return g;
  }

  /* ------------------------------------------------------------- cicada */
  const CIC_W = [[0, 0.03], [0.045, 0.06], [0.1, 0.0], [0.115, -0.18], [0.09, -0.33], [0.045, -0.4], [0.01, -0.3], [0, -0.1]];
  function cicadaWing(b, s) {
    const V = 0x2c2a1c;
    b.fan(0xdfe6c8, mirror(CIC_W, s), 0);
    /* a heavy leading edge and the long veins that fan out to the tip */
    b.fan(V, [[0, 0.03], [s * 0.045, 0.06], [s * 0.1, 0.0], [s * 0.115, -0.18], [s * 0.1, -0.18], [s * 0.086, -0.005], [s * 0.04, 0.042]], 0.003);
    b.fan(V, [[s * 0.115, -0.18], [s * 0.09, -0.33], [s * 0.045, -0.4], [s * 0.05, -0.385], [s * 0.082, -0.32], [s * 0.103, -0.18]], 0.003);
    b.fan(V, [[s * 0.01, 0.02], [s * 0.075, -0.31], [s * 0.066, -0.31]], 0.003);
    b.fan(V, [[s * 0.004, 0.0], [s * 0.04, -0.37], [s * 0.031, -0.365]], 0.003);
    b.fan(V, [[s * 0.03, -0.2], [s * 0.1, -0.245], [s * 0.1, -0.256], [s * 0.03, -0.211]], 0.003);
    b.fan(V, [[s * 0.02, -0.29], [s * 0.085, -0.325], [s * 0.082, -0.336], [s * 0.02, -0.301]], 0.003);
  }
  function buildCicada(variant) {
    const g = root('cicada', variant);
    const brown = variant % 2 === 1;
    const K = brown ? 0x34261a : 0x1a1c18, GR = brown ? 0x9a7a40 : 0x4f8a30, EYE = 0xa82c1a;
    const body = mesh(geo('cicada:body:' + (brown ? 1 : 0), (b) => {
      b.push(0, 0.075, 0, 0, 0, 0);
      /* stout ringed abdomen ending in a point */
      b.lathe([[-0.23, 0.004], [-0.2, 0.034, K], [-0.16, 0.056, GR], [-0.12, 0.07, K], [-0.075, 0.08, GR], [-0.03, 0.086, K], [0.0, 0.086, GR]], 7, K, 1, 0.82);
      /* broad shield of a thorax with a pale collar and the "W" mark */
      b.ball(0.09, K, 0, 0.006, 0.05, 1.05, 0.84, 1.0, 7);
      b.box(0.17, 0.022, 0.026, GR, 0, 0.058, 0.098, 0.3, 0, 0);
      for (const s of [-1, 1]) {
        b.box(0.014, 0.014, 0.07, GR, s * 0.03, 0.077, 0.035, 0, s * 0.4, 0);
        b.box(0.012, 0.012, 0.05, GR, s * 0.062, 0.062, 0.03, 0, -s * 0.3, 0);
      }
      /* blunt head as wide as the body, eyes bulging from the corners */
      b.box(0.17, 0.07, 0.05, K, 0, 0.0, 0.135);
      b.box(0.07, 0.04, 0.035, GR, 0, -0.025, 0.16);
      for (const s of [-1, 1]) {
        b.ball(0.034, EYE, s * 0.09, 0.014, 0.14, 1, 1, 1, 6);
        b.seg(s * 0.02, 0.012, 0.16, s * 0.032, 0.035, 0.19, 0.007, K);
      }
      b.pop();
      allLegs(b, [
        [0.045, 0.04, 0.1, 0.1, 0.065, 0.14, 0.115, 0, 0.165],
        [0.055, 0.04, 0.045, 0.115, 0.065, 0.045, 0.13, 0, 0.045],
        [0.045, 0.04, -0.01, 0.1, 0.065, -0.05, 0.115, 0, -0.085],
      ], 0.016, K);
    }), MAT.matte);
    /* at rest the wings pitch over the back like a roof, far longer than the body */
    const rest = mesh(geo('cicada:rest', (b) => {
      for (const s of [-1, 1]) {
        b.push(s * 0.02, 0.155, 0.085, -0.05, 0, -s * 0.9);
        cicadaWing(b, s);
        b.pop();
      }
    }), MAT.vein);
    const fly = mesh(geo('cicada:fly', (b) => {
      for (const s of [-1, 1]) {
        b.push(s * 0.03, 0.14, 0.07, 0, s * 1.15, s * 0.5);
        cicadaWing(b, s);
        b.pop();
      }
    }), MAT.vein);
    fly.visible = false;
    g.add(body, rest, fly);
    g.userData.rest = rest;
    g.userData.wing = fly;
    g.userData.wings = [fly];
    g.userData.body = body;
    return g;
  }

  /* ------------------------------------------------------------ cricket */
  function buildCricket(variant) {
    const g = root('cricket', variant);
    const K = 0x231710, BR = 0x4d3420, LT = 0x6d4c2c;
    const body = mesh(geo('cricket:body', (b) => {
      b.push(0, 0.062, 0, 0, 0, 0);
      b.lathe([[-0.14, 0.004], [-0.11, 0.03, BR], [-0.06, 0.042, K], [-0.01, 0.045, BR]], 6, BR, 1, 0.85);
      b.lathe([[-0.01, 0.047], [0.05, 0.05, K]], 6, K, 1.05, 0.9);          /* saddle */
      b.ball(0.048, K, 0, 0.004, 0.09, 1, 0.95, 0.95, 7);                  /* big round head */
      for (const s of [-1, 1]) {
        b.ball(0.014, 0x050505, s * 0.036, 0.018, 0.108, 1, 1, 1, 4);
        /* antennae longer than the body, cerci at the tail */
        b.limb([s * 0.02, 0.035, 0.12, s * 0.07, 0.11, 0.2, s * 0.13, 0.13, 0.3], 0.006, K);
        b.limb([s * 0.018, -0.005, -0.135, s * 0.05, 0.03, -0.2, s * 0.06, 0.035, -0.235], 0.008, LT);
        b.limb([s * 0.03, -0.02, 0.06, s * 0.07, -0.015, 0.1, s * 0.08, -0.062, 0.12], 0.011, BR);
        b.limb([s * 0.035, -0.02, 0.01, s * 0.08, -0.01, 0.01, s * 0.095, -0.062, 0.0], 0.011, BR);
        /* jumping legs: fat thigh up and back, thin spined shin down */
        b.seg(s * 0.04, -0.005, -0.03, s * 0.07, 0.05, -0.13, 0.03, BR, 0.04);
        b.limb([s * 0.07, 0.05, -0.13, s * 0.085, -0.055, -0.16, s * 0.09, -0.062, -0.13], 0.013, K);
      }
      b.pop();
    }), MAT.gloss);
    const wings = mesh(geo('cricket:wings', (b) => {
      b.fan(0x3d2a18, [[0, 0.0], [0.045, -0.005], [0.048, -0.09], [0.025, -0.125], [-0.025, -0.125], [-0.048, -0.09], [-0.045, -0.005]], 0, true);
      for (const z of [-0.03, -0.06, -0.09]) b.box(0.08, 0.004, 0.005, 0x2f2014, 0, 0.002, z);
      b.box(0.004, 0.005, 0.12, 0x2f2014, 0, 0.002, -0.06);
    }), MAT.wing);
    wings.position.set(0, 0.106, 0.0);
    g.add(body, wings);
    g.userData.wing = wings;
    g.userData.wings = [wings];
    g.userData.body = body;
    return g;
  }

  /* ----------------------------------------------------------- mosquito */
  function buildMosquito(variant) {
    const g = root('mosquito', variant);
    const K = 0x3d3a36, W = 0xd7d4c8, LEG = 0x2a2825;
    const body = mesh(geo('mosquito:body', (b) => {
      const ab = [[-0.125, 0.003]];
      for (let i = 0; i < 6; i++) ab.push([-0.11 + i * 0.019, 0.011 + (i < 4 ? i * 0.0015 : 0.005), i % 2 ? W : K]);
      b.push(0, 0, 0, 0.25, 0, 0);
      b.lathe(ab, 5, K);
      b.pop();
      b.ball(0.024, K, 0, 0.012, 0.012, 0.9, 1.15, 1.2, 6);                /* humped thorax */
      b.ball(0.014, K, 0, -0.004, 0.04, 1, 1, 1, 5);
      b.seg(0, -0.008, 0.05, 0, -0.045, 0.115, 0.005, 0x1a1816);           /* proboscis */
      for (const s of [-1, 1]) {
        b.ball(0.008, 0x0a2a2a, s * 0.011, 0.0, 0.046, 1, 1, 1, 4);
        b.limb([s * 0.006, 0.005, 0.05, s * 0.02, 0.025, 0.08, s * 0.03, 0.02, 0.1], 0.004, LEG);
        /* long jointed legs; the hind pair curls up over the back */
        b.limb([s * 0.012, -0.008, 0.025, s * 0.06, 0.03, 0.07, s * 0.085, -0.07, 0.1, s * 0.09, -0.1, 0.09], 0.005, LEG);
        b.limb([s * 0.014, -0.008, 0.012, s * 0.08, 0.035, 0.01, s * 0.105, -0.075, 0.0, s * 0.11, -0.105, -0.01], 0.005, LEG);
        b.limb([s * 0.012, -0.008, 0.0, s * 0.07, 0.03, -0.06, s * 0.085, 0.06, -0.15, s * 0.075, 0.095, -0.2], 0.005, LEG);
        /* narrow wings held out and back */
        b.push(s * 0.012, 0.03, 0.012, 0, -s * 0.55, s * 0.3);
        b.fan(0xdfe3e8, mirror([[0, 0.006], [0.05, 0.02], [0.12, 0.012], [0.135, -0.008], [0.1, -0.024], [0, -0.012]], s), 0, true);
        b.pop();
      }
    }), MAT.matte);
    g.add(body);
    g.userData.body = body;
    return g;
  }

  /* --------------------------------------------------------------- wasp */
  function buildWasp(variant) {
    const g = root('wasp', variant);
    const Y = 0xf4cc1c, K = 0x14110e, LEG = 0xe2a91a;
    const body = mesh(geo('wasp:body', (b) => {
      /* pointed, boldly banded abdomen on a thread waist */
      b.lathe([[-0.3, 0.003, K], [-0.27, 0.022, Y], [-0.235, 0.04, K], [-0.205, 0.052, Y], [-0.165, 0.06, K], [-0.14, 0.06, Y], [-0.1, 0.05, K], [-0.075, 0.034, Y], [-0.05, 0.012, K]], 7, Y, 1, 0.95);
      b.lathe([[-0.05, 0.011], [-0.012, 0.011]], 5, K);
      b.ball(0.064, K, 0, 0.006, 0.045, 0.95, 0.95, 1.3, 7);
      for (const s of [-1, 1]) {
        b.box(0.03, 0.012, 0.03, Y, s * 0.04, 0.05, 0.085, 0, 0, s * 0.5);
        b.box(0.02, 0.012, 0.02, Y, s * 0.03, 0.052, -0.01);
      }
      b.ball(0.05, K, 0, 0.0, 0.15, 1.05, 1, 0.85, 6);
      b.box(0.06, 0.05, 0.02, Y, 0, -0.012, 0.19);                         /* yellow face */
      for (const s of [-1, 1]) {
        b.ball(0.028, 0x0a0806, s * 0.04, 0.008, 0.16, 0.7, 1.2, 0.9, 5);
        b.limb([s * 0.018, 0.03, 0.185, s * 0.035, 0.075, 0.24, s * 0.05, 0.055, 0.31], 0.01, K);
        /* long yellow legs that hang down and trail in flight */
        b.limb([s * 0.04, -0.045, 0.085, s * 0.08, -0.1, 0.12, s * 0.075, -0.16, 0.105], 0.012, LEG);
        b.limb([s * 0.045, -0.05, 0.045, s * 0.1, -0.11, 0.03, s * 0.095, -0.18, 0.0], 0.012, LEG);
        b.limb([s * 0.04, -0.05, 0.005, s * 0.085, -0.1, -0.09, s * 0.075, -0.17, -0.2, s * 0.07, -0.19, -0.25], 0.013, LEG);
      }
      b.cone(0.008, 0.04, K, 0, 0, -0.315, -Math.PI / 2, 0, 0, 4);
    }), MAT.gloss);
    const wings = mesh(geo('wasp:wings', (b) => {
      wingPair(b, 0xd8b070, [[0, 0.015], [0.08, 0.045], [0.26, 0.04], [0.33, 0.0], [0.28, -0.05], [0.1, -0.055], [0, -0.03]], 0.03, 0.06, 0.06, 0.45, 0.6);
    }), MAT.clear);
    g.add(body, wings);
    g.userData.wing = wings;
    g.userData.wings = [wings];
    g.userData.body = body;
    return g;
  }

  /* -------------------------------------------------------- caterpillar */
  const CATER = [
    { a: 0x7cc63c, b: 0x7cc63c, dot: 0xf2d84a, head: 0xc8641e, feet: 0x5a9a2c },           /* green hornworm */
    { a: 0xf2d84a, b: 0x16130f, dot: 0xf4f0e6, head: 0x16130f, feet: 0x16130f },           /* striped monarch */
    { a: 0xb4561e, b: 0x1a1410, dot: 0xb4561e, head: 0x1a1410, feet: 0x1a1410, fuzz: 1 },  /* woolly bear */
  ];
  function caterHalf(b, pal, front, variant) {
    /* three plump segments running away from the hinge at the origin */
    const dir = front ? 1 : -1, R = 0.036;
    for (let i = 0; i < 3; i++) {
      const z = dir * (0.022 + i * 0.047), stripe = variant === 2 ? (front ? i === 2 : i >= 1) : i % 2 === (front ? 1 : 0);
      const col = stripe ? pal.b : pal.a, r = R * (i === 2 ? 0.9 : 1);
      if (pal.fuzz) b.ico(r * 1.2, col, 0, 0, z, 1, 1, 1, 0.75);
      else b.ball(r, col, 0, 0, z, 1, 0.95, 0.78, 7);
      for (const s of [-1, 1]) {
        if (!pal.fuzz) b.ball(0.008, pal.dot, s * r * 0.86, 0.008, z, 1, 1, 1, 4);
        /* true legs under the front, sucker-like prolegs under the back */
        b.cone(0.01, 0.026, pal.feet, s * 0.018, -R * 0.95, z, Math.PI, 0, 0, 4);
      }
    }
    if (front) {
      b.ball(0.031, pal.head, 0, -0.002, dir * 0.158, 1, 1, 0.9, 6);
      for (const s of [-1, 1]) {
        b.ball(0.007, 0x050505, s * 0.014, 0.008, dir * 0.184, 1, 1, 1, 4);
        if (variant === 1) b.limb([s * 0.012, 0.02, 0.15, s * 0.022, 0.07, 0.175, s * 0.028, 0.1, 0.21], 0.006, 0x16130f);
      }
    } else if (variant === 0) {
      b.limb([0, 0.02, -0.135, 0, 0.06, -0.165, 0, 0.085, -0.16], 0.012, 0xd8452f, 0.5);
    } else if (variant === 1) {
      for (const s of [-1, 1]) b.limb([s * 0.012, 0.02, -0.13, s * 0.02, 0.055, -0.155], 0.006, 0x16130f);
    }
  }
  function buildCaterpillar(variant) {
    const g = root('caterpillar', variant);
    const v = variant % CATER.length, pal = CATER[v];
    const front = mesh(geo('caterpillar:front:' + v, (b) => caterHalf(b, pal, true, v)), MAT.matte);
    const rear = mesh(geo('caterpillar:rear:' + v, (b) => caterHalf(b, pal, false, v)), MAT.matte);
    const pupa = mesh(geo('caterpillar:pupa:' + v, (b) => {
      const col = v === 1 ? 0x7fd0a0 : v === 2 ? 0x5a4630 : 0x8fcf5a;
      b.push(0, 0, 0, -Math.PI / 2, 0, 0);
      b.lathe([[-0.2, 0.004], [-0.17, 0.03], [-0.1, 0.05, col], [-0.03, 0.046, scaleHex(col, 0.85)], [0.0, 0.028], [0.02, 0.008]], 6, col);
      b.pop();
      for (let i = 0; i < 5; i++) b.ball(0.007, 0xf2d84a, Math.cos(i * 1.26) * 0.049, -0.1, Math.sin(i * 1.26) * 0.049, 1, 1, 1, 4);
      b.seg(0, 0.015, 0, 0, 0.1, 0, 0.004, 0xf4f0e6);
    }), MAT.gloss);
    front.position.y = rear.position.y = 0.036;
    pupa.position.y = 0.22;
    pupa.visible = false;
    g.add(front, rear, pupa);
    g.userData.front = front;
    g.userData.rear = rear;
    g.userData.pupa = pupa;
    g.userData.body = front;
    return g;
  }

  /* ============================== spiders and the other small crawlers */
  /* Eight legs as two alternating sets of four. legs = [1st..4th] for the
     right side. Set 0 is left 1, right 2, left 3, right 4; set 1 the mirror:
     the gait every spider, scorpion and tarantula walks with. */
  function tetrapod(b, which, legs, t, color, taper, joint) {
    for (let i = 0; i < 4; i++) {
      const s = (i % 2 === 0) === (which === 0) ? -1 : 1;
      const src = legs[i], pts = new Array(src.length);
      for (let k = 0; k < src.length; k += 3) { pts[k] = src[k] * s; pts[k + 1] = src[k + 1]; pts[k + 2] = src[k + 2]; }
      b.limb(pts, t, color, taper);
      if (joint != null) b.ball(t * 0.85, joint, pts[3], pts[4], pts[5], 1, 1, 1, 4);
    }
  }
  function legSets(key, legs, t, color, taper, joint) {
    return [0, 1].map((w) => mesh(geo(key + ':legs:' + w, (b) => tetrapod(b, w, legs, t, color, taper, joint)), MAT.matte));
  }

  /* ------------------------------------------------------ orb-weaver */
  const ORB_LEGS = [
    [0.04, 0.07, 0.085, 0.13, 0.14, 0.2, 0.19, 0, 0.33],
    [0.045, 0.07, 0.06, 0.17, 0.14, 0.11, 0.27, 0, 0.17],
    [0.045, 0.07, 0.035, 0.16, 0.13, -0.03, 0.24, 0, -0.1],
    [0.04, 0.07, 0.015, 0.12, 0.14, -0.16, 0.18, 0, -0.31],
  ];
  function buildOrbWeaver(variant) {
    const g = root('orbweaver', variant);
    const cross = variant % 2 === 1;
    const K = 0x15120f, Y = cross ? 0x8a5a2a : 0xd8b21c, W = 0xe6e2d4, LEG = cross ? 0x6a4a2a : 0x2a2018, BAND = cross ? 0xb8905a : 0xc89a2a;
    const body = mesh(geo('orbweaver:body:' + (cross ? 1 : 0), (b) => {
      b.push(0, 0.09, 0, 0, 0, 0);
      /* the big patterned abdomen: wasp-striped garden spider, or the brown cross spider */
      if (cross) {
        b.ball(0.105, Y, 0, 0.01, -0.13, 1, 0.9, 1.25, 8);
        for (const p of [[0, -0.07], [0, -0.11], [0, -0.15], [-0.035, -0.11], [0.035, -0.11]]) b.ball(0.016, W, p[0], 0.103, p[1], 1, 0.4, 1, 5);
      } else {
        b.lathe([[-0.27, 0.004, K], [-0.25, 0.04, K], [-0.21, 0.075, Y], [-0.18, 0.09, K], [-0.15, 0.098, Y], [-0.115, 0.098, K], [-0.085, 0.088, Y], [-0.055, 0.068, W], [-0.03, 0.04, K]], 8, Y, 1, 0.8);
      }
      b.ball(0.058, cross ? 0x5a3a20 : 0xb8b4a8, 0, -0.01, 0.045, 1, 0.7, 1.15, 7);     /* silvery carapace */
      for (const s of [-1, 1]) {
        b.ball(0.01, K, s * 0.018, 0.012, 0.1, 1, 1, 1, 4);
        b.ball(0.008, K, s * 0.036, 0.008, 0.09, 1, 1, 1, 4);
        b.limb([s * 0.015, -0.02, 0.095, s * 0.02, -0.035, 0.13, s * 0.012, -0.06, 0.135], 0.012, LEG);   /* palps */
      }
      b.pop();
    }), MAT.matte);
    /* long banded legs held in an X, two pairs forward and two back */
    const legs = [0, 1].map((w) => mesh(geo('orbweaver:legs:' + (cross ? 1 : 0) + ':' + w, (b) => {
      tetrapod(b, w, ORB_LEGS, 0.016, LEG, 0.3);
      for (let i = 0; i < 4; i++) {
        const s = (i % 2 === 0) === (w === 0) ? -1 : 1, L = ORB_LEGS[i];
        b.seg(s * (L[3] * 0.55 + L[0] * 0.45), L[4] * 0.55 + L[1] * 0.45, L[5] * 0.55 + L[2] * 0.45, s * (L[3] * 0.8 + L[0] * 0.2), L[4] * 0.8 + L[1] * 0.2, L[5] * 0.8 + L[2] * 0.2, 0.019, BAND);
        b.seg(s * (L[3] * 0.6 + L[6] * 0.4), L[4] * 0.6, L[5] * 0.6 + L[8] * 0.4, s * (L[3] * 0.35 + L[6] * 0.65), L[4] * 0.35, L[5] * 0.35 + L[8] * 0.65, 0.016, BAND);
      }
    }), MAT.matte));
    g.add(body, legs[0], legs[1]);
    g.userData.legs = legs;
    g.userData.body = body;
    return g;
  }

  /* --------------------------------------------------- jumping spider */
  const JUMP_LEGS = [
    [0.04, 0.05, 0.06, 0.085, 0.085, 0.1, 0.1, 0, 0.15],
    [0.045, 0.05, 0.035, 0.1, 0.08, 0.05, 0.125, 0, 0.07],
    [0.045, 0.05, 0.01, 0.1, 0.08, -0.02, 0.125, 0, -0.05],
    [0.04, 0.05, -0.01, 0.085, 0.085, -0.07, 0.105, 0, -0.13],
  ];
  function buildJumpSpider(variant) {
    const g = root('jumpspider', variant);
    const zebra = variant % 2 === 0;
    const K = zebra ? 0x2a2622 : 0x4a2c16, W = zebra ? 0xdcd8cc : 0xd8a058, LEG = zebra ? 0x3a3530 : 0x6a4220;
    const body = mesh(geo('jumpspider:body:' + (zebra ? 0 : 1), (b) => {
      /* a boxy, flat-faced head end: all the better to hold those eyes */
      b.box(0.105, 0.075, 0.095, K, 0, 0.068, 0.045);
      b.box(0.108, 0.016, 0.03, W, 0, 0.1, 0.02);
      b.ico(0.055, K, 0, 0.062, -0.055, 1, 1, 0.9, 1.2);
      for (const z of [-0.03, -0.065, -0.095]) b.box(0.075, 0.012, 0.016, W, 0, 0.105 - (z + 0.03) * -0.25, z, 0.25, 0, 0);
      /* the face: two huge forward eyes with a glint, two smaller ones beside them */
      for (const s of [-1, 1]) {
        b.ball(0.024, 0x070707, s * 0.024, 0.078, 0.09, 1, 1, 0.7, 7);
        b.ball(0.006, 0xffffff, s * 0.018, 0.086, 0.107, 1, 1, 0.5, 4);
        b.ball(0.012, 0x070707, s * 0.048, 0.086, 0.082, 1, 1, 0.8, 5);
        b.ball(0.007, 0x070707, s * 0.05, 0.1, 0.03, 1, 1, 1, 4);
        b.ball(0.016, W, s * 0.02, 0.04, 0.1, 1, 1.3, 1, 5);                 /* fuzzy white palps */
      }
    }), MAT.matte);
    const legs = legSets('jumpspider:' + (zebra ? 0 : 1), JUMP_LEGS, 0.02, LEG, 0.3, W);
    g.add(body, legs[0], legs[1]);
    g.userData.legs = legs;
    g.userData.body = body;
    return g;
  }

  /* -------------------------------------------------------- tarantula */
  const TARA_LEGS = [
    [0.05, 0.08, 0.08, 0.13, 0.16, 0.17, 0.2, 0, 0.27],
    [0.055, 0.08, 0.05, 0.17, 0.16, 0.08, 0.27, 0, 0.12],
    [0.055, 0.08, 0.02, 0.17, 0.15, -0.04, 0.26, 0, -0.1],
    [0.05, 0.08, -0.01, 0.13, 0.16, -0.15, 0.2, 0, -0.27],
  ];
  function buildTarantula(variant) {
    const g = root('tarantula', variant);
    const red = variant % 2 === 0;
    const K = red ? 0x1c1612 : 0x4a3524, HAIR = red ? 0x2a2019 : 0x6a4c30, KNEE = red ? 0xd8641c : 0x8a6a48;
    const body = mesh(geo('tarantula:body:' + (red ? 0 : 1), (b) => {
      b.ico(0.1, HAIR, 0, 0.1, -0.13, 1, 1, 0.9, 1.25);                    /* furry abdomen */
      b.ball(0.078, K, 0, 0.085, 0.03, 1.1, 0.6, 1.15, 7);                 /* carapace */
      b.ball(0.03, red ? 0xb8905a : HAIR, 0, 0.115, 0.03, 1.2, 0.4, 1.2, 6);
      for (const s of [-1, 1]) {
        b.ball(0.007, 0x050505, s * 0.012, 0.118, 0.085, 1, 1, 1, 4);
        b.limb([s * 0.025, 0.075, 0.1, s * 0.03, 0.06, 0.15, s * 0.028, 0.02, 0.165], 0.028, K, 0.3);    /* fangs */
        b.limb([s * 0.05, 0.075, 0.09, s * 0.075, 0.09, 0.15, s * 0.07, 0.0, 0.19], 0.022, HAIR);       /* palps */
        b.seg(s * 0.02, 0.09, -0.22, s * 0.03, 0.1, -0.26, 0.012, K);                                 /* spinnerets */
      }
    }), MAT.matte);
    const legs = legSets('tarantula:' + (red ? 0 : 1), TARA_LEGS, 0.032, K, 0.35, KNEE);
    g.add(body, legs[0], legs[1]);
    g.userData.legs = legs;
    g.userData.body = body;
    return g;
  }

  /* --------------------------------------------------------- scorpion */
  const SCORP_LEGS = [
    [0.04, 0.04, 0.05, 0.09, 0.085, 0.09, 0.135, 0, 0.12],
    [0.045, 0.04, 0.02, 0.11, 0.085, 0.03, 0.16, 0, 0.04],
    [0.045, 0.04, -0.01, 0.11, 0.085, -0.04, 0.16, 0, -0.07],
    [0.04, 0.04, -0.04, 0.09, 0.09, -0.11, 0.135, 0, -0.17],
  ];
  function buildScorpion(variant) {
    const g = root('scorpion', variant);
    const dark = variant % 2 === 1;
    const C = dark ? 0x1e1a16 : 0xa8813c, D = dark ? 0x100d0b : 0x7a5a26, T = dark ? 0x2a2420 : 0xc09a4a;
    const body = mesh(geo('scorpion:body:' + (dark ? 1 : 0), (b) => {
      /* flat plated body, widest behind the head */
      b.lathe([[-0.14, 0.02, D], [-0.11, 0.045, C], [-0.075, 0.058, D], [-0.04, 0.064, C], [0.0, 0.064, D], [0.04, 0.058, C], [0.085, 0.045, C], [0.1, 0.02, D]], 7, C, 1, 0.5, 0, 0.045);
      for (const s of [-1, 1]) {
        b.ball(0.006, 0x050505, s * 0.012, 0.072, 0.07, 1, 1, 1, 4);
        /* the arms: two joints out and forward, then a fat claw with two fingers */
        b.limb([s * 0.035, 0.045, 0.085, s * 0.1, 0.05, 0.12, s * 0.115, 0.05, 0.2], 0.026, C);
        b.ball(0.034, T, s * 0.12, 0.05, 0.235, 0.9, 0.7, 1.3, 6);
        b.seg(s * 0.105, 0.05, 0.26, s * 0.1, 0.05, 0.33, 0.016, D);
        b.seg(s * 0.135, 0.05, 0.26, s * 0.118, 0.05, 0.325, 0.014, D);
      }
    }), MAT.gloss);
    /* the tail: five beads arching over the back to a hooked sting; it pivots at its root */
    const tail = mesh(geo('scorpion:tail:' + (dark ? 1 : 0), (b) => {
      const P = [[0, 0, 0], [0, 0.03, -0.075], [0, 0.1, -0.13], [0, 0.185, -0.13], [0, 0.25, -0.08], [0, 0.27, -0.01]];
      for (let i = 0; i < P.length - 1; i++) {
        b.seg(P[i][0], P[i][1], P[i][2], P[i + 1][0], P[i + 1][1], P[i + 1][2], 0.034 - i * 0.003, i % 2 ? C : T);
        b.ball(0.02 - i * 0.001, D, P[i + 1][0], P[i + 1][1], P[i + 1][2], 1, 1, 1, 5);
      }
      b.ball(0.026, T, 0, 0.265, 0.02, 1, 1, 1.2, 6);
      b.cone(0.012, 0.06, 0x1a0f08, 0, 0.24, 0.06, 2.3, 0, 0, 4);
    }), MAT.gloss);
    tail.position.set(0, 0.05, -0.13);
    const legs = legSets('scorpion:' + (dark ? 1 : 0), SCORP_LEGS, 0.016, D, 0.3);
    g.add(body, tail, legs[0], legs[1]);
    g.userData.legs = legs;
    g.userData.tail2 = tail;   /* not `tail`: the game's knock-back code wags anything by that name */
    g.userData.body = body;
    return g;
  }

  /* ------------------------------------------------------------ snail */
  function buildSnail(variant) {
    const g = root('snail', variant);
    const A = variant % 2 ? 0xb8a05a : 0x8a5a32, Bc = variant % 2 ? 0x6a5020 : 0x5a3418, SKIN = 0x9a8c74;
    const shell = mesh(geo('snail:shell:' + (variant % 2), (b) => {
      /* a coiled shell: banded whorls shrinking to the apex on one side */
      b.push(0, 0.115, -0.02, 0, 0, HALF_PI);
      b.lathe([[-0.055, 0.02, Bc], [-0.045, 0.07, A], [-0.02, 0.098, Bc], [0.005, 0.105, A], [0.03, 0.092, Bc], [0.05, 0.062, A], [0.07, 0.036, Bc], [0.085, 0.016, A], [0.092, 0.003, Bc]], 9, A, 1, 1);
      b.pop();
      b.ball(0.03, Bc, -0.055, 0.115, -0.02, 0.5, 1, 1, 6);
    }), MAT.gloss);
    const body = mesh(geo('snail:body', (b) => {
      /* the foot, a raised head, two long eye stalks and two short feelers */
      b.lathe([[-0.15, 0.004], [-0.12, 0.03], [-0.02, 0.046], [0.08, 0.04], [0.13, 0.028], [0.15, 0.01]], 7, SKIN, 1, 0.42, 0, 0.018);
      b.ball(0.03, SKIN, 0, 0.045, 0.125, 0.9, 0.9, 1.1, 6);
      for (const s of [-1, 1]) {
        b.limb([s * 0.012, 0.06, 0.135, s * 0.028, 0.12, 0.165, s * 0.034, 0.15, 0.17], 0.008, SKIN);
        b.ball(0.01, 0x1a1612, s * 0.034, 0.155, 0.17, 1, 1, 1, 4);
        b.seg(s * 0.012, 0.035, 0.15, s * 0.022, 0.03, 0.185, 0.007, SKIN);
      }
    }), MAT.matte);
    g.add(shell, body);
    g.userData.slug = body;
    g.userData.shell = shell;
    g.userData.body = shell;
    return g;
  }

  /* -------------------------------------------------------- earthworm */
  function wormHalf(b, front) {
    const A = 0xb86a5e, Bc = 0xa25a50, dir = front ? 1 : -1, pts = [];
    for (let i = 0; i <= 6; i++) {
      const z = dir * i * 0.028, r = i === 6 ? 0.004 : 0.017 - i * 0.0012 + (front && (i === 2 || i === 3) ? 0.005 : 0);
      pts.push([z, r, front && (i === 2 || i === 3) ? 0xd89a84 : i % 2 ? A : Bc]);   /* the pale saddle sits on the front half */
    }
    if (!front) pts.reverse();
    b.lathe(pts, 6, A, 1, 0.9, 0, 0.016);
  }
  function buildEarthworm(variant) {
    const g = root('earthworm', variant);
    const front = mesh(geo('earthworm:front', (b) => wormHalf(b, true)), MAT.matte);
    const rear = mesh(geo('earthworm:rear', (b) => wormHalf(b, false)), MAT.matte);
    g.add(front, rear);
    g.userData.front = front;
    g.userData.rear = rear;
    g.userData.body = front;
    return g;
  }

  /* --------------------------------------------------------- pill bug */
  function buildPillBug(variant) {
    const g = root('pillbug', variant);
    const A = 0x5c6068, Bc = 0x43464d, EDGE = 0x8a8e96;
    const walk = mesh(geo('pillbug:walk', (b) => {
      /* seven overlapping plates, like a tiny armadillo */
      const pts = [[-0.075, 0.006, Bc]];
      for (let i = 0; i < 7; i++) pts.push([-0.062 + i * 0.02, 0.03 + Math.sin(((i + 0.5) / 7) * Math.PI) * 0.022, i % 2 ? A : Bc]);
      pts.push([0.078, 0.012, A]);
      b.lathe(pts, 8, A, 1.1, 0.62, 0, 0.03);
      for (let i = 0; i < 7; i++) {
        const z = -0.055 + i * 0.019;
        b.box(0.115, 0.004, 0.003, EDGE, 0, 0.034, z + 0.009);
        for (const s of [-1, 1]) b.seg(s * 0.03, 0.02, z, s * 0.062, 0, z + 0.004, 0.006, Bc);
      }
      for (const s of [-1, 1]) b.limb([s * 0.012, 0.03, 0.075, s * 0.03, 0.04, 0.105, s * 0.045, 0.03, 0.12], 0.005, Bc);
    }), MAT.gloss);
    const ball = mesh(geo('pillbug:ball', (b) => {
      /* rolled up: the same plates wrapped into a perfect sphere */
      b.push(0, 0.052, 0, 0, 0, HALF_PI);
      const pts = [];
      for (let i = 0; i <= 8; i++) { const a = (i / 8) * Math.PI; pts.push([-Math.cos(a) * 0.052, Math.max(0.003, Math.sin(a) * 0.052), i % 2 ? A : Bc]); }
      b.lathe(pts, 8, A);
      b.pop();
    }), MAT.gloss);
    ball.visible = false;
    g.add(walk, ball);
    g.userData.walk = walk;
    g.userData.ball = ball;
    g.userData.body = walk;
    return g;
  }

  /* --------------------------------------------------------- housefly */
  function buildHousefly(variant) {
    const g = root('housefly', variant);
    const K = 0x2a2a2c, G = 0x5a5c5e, EYE = 0x7a2418;
    const body = mesh(geo('housefly:body', (b) => {
      b.lathe([[-0.105, 0.004, K], [-0.085, 0.03, 0x8a7a52], [-0.05, 0.04, K], [-0.02, 0.036, 0x8a7a52]], 6, K, 1, 0.9);
      b.ball(0.04, G, 0, 0.008, 0.015, 1, 0.95, 1.1, 6);
      for (const x of [-0.016, 0.016]) b.box(0.007, 0.004, 0.06, K, x, 0.046, 0.015);       /* thorax stripes */
      b.ball(0.026, K, 0, 0.0, 0.058, 1, 1, 0.8, 5);
      for (const s of [-1, 1]) {
        b.ball(0.024, EYE, s * 0.022, 0.006, 0.062, 0.85, 1.15, 1, 6);                    /* huge red eyes */
        for (const z of [0.035, 0.012, -0.012]) b.limb([s * 0.02, -0.02, z, s * 0.055, -0.035, z + 0.012, s * 0.06, -0.07, z], 0.007, K);
      }
      b.seg(0, -0.015, 0.07, 0, -0.045, 0.08, 0.008, K);
    }), MAT.matte);
    const wings = mesh(geo('housefly:wings', (b) => {
      wingPair(b, 0xdfe6ee, [[0, 0.01], [0.04, 0.035], [0.13, 0.03], [0.16, -0.005], [0.13, -0.04], [0.03, -0.035]], 0.018, 0.045, 0.02, 0.35, 0.95);
    }), MAT.clear);
    g.add(body, wings);
    g.userData.wing = wings;
    g.userData.wings = [wings];
    g.userData.body = body;
    return g;
  }

  /* An orb web: one LineSegments, so one draw call. Built in a local frame:
     the web lies in the xy plane around the origin, with an anchor halfA to
     the -x side and one halfB to the +x side. An anchor is a tree trunk (the
     guy lines meet it high and low) or, when its `stake` flag is set, a
     grass stem: the lines run down to the ground there. `drop` is how far
     the hub hangs above the ground. */
  let webMat = null;
  function buildWeb(r, halfA, halfB, drop, stakeA, stakeB) {
    const p = [];
    const line = (ax, ay, bx, by) => p.push(ax, ay, 0, bx, by, 0);
    const N = 10;
    for (let i = 0; i < N; i++) { const a = (i / N) * TAU; line(0, 0, Math.cos(a) * r, Math.sin(a) * r); }
    for (let k = 1; k <= 5; k++) {
      const rr = (r * k) / 5.2;
      for (let i = 0; i < N; i++) { const a0 = (i / N) * TAU, a1 = ((i + 1) / N) * TAU; line(Math.cos(a0) * rr, Math.sin(a0) * rr, Math.cos(a1) * rr, Math.sin(a1) * rr); }
    }
    for (const s of [-1, 1]) {
      const half = s < 0 ? halfA : halfB, stake = s < 0 ? stakeA : stakeB;
      const tx = Math.cos(0.9) * r * s, ty = Math.sin(0.9) * r, bx = Math.cos(0.75) * r * s, by = -Math.sin(0.75) * r;
      if (stake) { line(s * half, -drop, tx, ty); line(s * half, -drop, bx, by); }
      else { line(s * half, r * 0.9, tx, ty); line(s * half, -r * 0.7, bx, by); line(s * half, r * 0.9, s * half, -r * 0.7); }
    }
    line(Math.cos(0.9) * r, Math.sin(0.9) * r, -Math.cos(0.9) * r, Math.sin(0.9) * r);
    line(0, -r, 0, -drop);
    const gm = new THREE.BufferGeometry();
    gm.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    if (!webMat) webMat = new THREE.LineBasicMaterial({ color: 0xf4f6f8, transparent: true, opacity: 0.5, depthWrite: false });
    return new THREE.LineSegments(gm, webMat);
  }
  /* the dragline a spider drops on: a unit line, scaled to length */
  let threadGeo = null;
  function buildThread() {
    if (!threadGeo) { threadGeo = new THREE.BufferGeometry(); threadGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 1, 0], 3)); }
    if (!webMat) webMat = new THREE.LineBasicMaterial({ color: 0xf4f6f8, transparent: true, opacity: 0.5, depthWrite: false });
    return new THREE.Line(threadGeo, webMat);
  }

  /* -------------------------------------------------- shared small parts */
  let glowTex = null;
  function glowTexture() {
    if (glowTex) return glowTex;
    try {
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      const x = c.getContext('2d');
      const gr = x.createRadialGradient(32, 32, 1, 32, 32, 32);
      gr.addColorStop(0, 'rgba(255,255,235,1)');
      gr.addColorStop(0.1, 'rgba(240,255,150,1)');
      gr.addColorStop(0.28, 'rgba(205,250,90,.6)');
      gr.addColorStop(0.6, 'rgba(165,235,60,.16)');
      gr.addColorStop(1, 'rgba(150,230,60,0)');
      x.fillStyle = gr;
      x.fillRect(0, 0, 64, 64);
      glowTex = new THREE.CanvasTexture(c);
    } catch (_) {
      glowTex = null;
    }
    return glowTex;
  }
  /* A firefly's lantern: an additive sprite with its own material, because
     every firefly fades on its own rhythm. Never a real light. */
  function buildGlow() {
    const tex = glowTexture();
    const m = new THREE.SpriteMaterial({
      map: tex, color: tex ? 0xffffff : 0xdcff6a, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false, fog: true,
    });
    const s = new THREE.Sprite(m);
    s.scale.setScalar(0.5);
    s.position.set(0, -0.01, -0.07);
    return s;
  }
  /* A wild honeybee nest for a colony to commute to: one small mesh on a trunk. */
  function buildHive() {
    return mesh(geo('hive', (b) => {
      const A = 0xd9a441, B = 0xb9832c;
      b.push(0, 0, 0, Math.PI / 2, 0, 0);
      b.lathe([[-0.34, 0.05], [-0.3, 0.16, A], [-0.22, 0.24, B], [-0.13, 0.28, A], [-0.04, 0.27, B], [0.05, 0.22, A], [0.12, 0.13, B], [0.16, 0.04, A]], 8, A);
      b.pop();
      b.ball(0.05, 0x1c1408, 0, 0.0, 0.255, 1, 1, 0.4, 6);
      b.seg(0, 0.3, 0, 0, 0.44, -0.1, 0.035, 0x5a3d22);
    }), MAT.matte);
  }

  const BUILDERS = {
    bee: buildBee, butterfly: buildButterfly, ant: buildAnt, dragonfly: buildDragonfly, firefly: buildFirefly,
    ladybug: buildLadybug, beetle: buildBeetle, dungbeetle: buildDungBeetle, moth: buildMoth, mantis: buildMantis,
    cicada: buildCicada, cricket: buildCricket, mosquito: buildMosquito, wasp: buildWasp, caterpillar: buildCaterpillar,
    orbweaver: buildOrbWeaver, jumpspider: buildJumpSpider, tarantula: buildTarantula, scorpion: buildScorpion,
    snail: buildSnail, earthworm: buildEarthworm, pillbug: buildPillBug, housefly: buildHousefly,
  };

  return {
    kinds: Object.keys(BUILDERS),
    build(kind, variant, option) {
      const fn = BUILDERS[kind];
      return fn ? fn(variant || 0, option) : null;
    },
    /* swap in the body variant that carries a load (pollen baskets, a crumb) */
    bodyGeometry(kind, variant, loaded) {
      if (kind === 'bee') return geos.get('bee:body' + (loaded ? ':p' : '')) || (buildBee(variant, loaded), geos.get('bee:body' + (loaded ? ':p' : '')));
      if (kind === 'ant') {
        const key = 'ant:body:' + (variant % 2) + (loaded ? ':c' : '');
        return geos.get(key) || (buildAnt(variant, loaded), geos.get(key));
      }
      return null;
    },
    buildGlow,
    buildHive,
    buildWeb,
    buildThread,
    /* webs share one material; its opacity follows the light (dew at dawn) */
    webMaterial: () => webMat,
    materials: MAT,
    BALL_RADIUS: 0.15,
    CATERPILLAR_HALF: 0.15,
  };
}
