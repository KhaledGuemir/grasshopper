/* The player's body: one articulated low-poly person for the local third-person
 * view, every remote player and the customise-panel preview.
 *
 *   const body = createPlayerBody({ THREE, kit, std });
 *   const g = body.build();                    // feet at y=0, facing +Z
 *   body.setLook(g, { scale, skin, hair, eye, shirt, pants, hairStyle, hat });
 *   body.pose(g.userData, { walkT, mv, punch, ride, jump, hold });
 *   body.state(g.userData).g                  // the root again, from its userData
 *
 * `pose` needs only those six fields: they are all the network carries. What
 * else it wants to know it works out for itself from the avatar's own motion:
 * running from how fast walkT advances, strafing and backpedalling from the way
 * the root moves against the way it faces, rising and falling from the root's
 * height, landing from the end of a jump. Optional extras, all with defaults:
 *
 *   dt        seconds since the last call (default: measured, at most .05)
 *   swim      0..1 swimming; sink: metres to lower the body so it floats
 *   seat      { x, y, z, ry, kind } world position and heading of the saddle or seat;
 *             kind 'horse' | 'camel' | 'bull' | 'car'
 *   steer     -1..1 turns the driver's hands on the wheel
 *   carry     'palm' | 'hug' | 'over', and box { hx, hy, hz } half-size of the load
 *   tool      'sword' | 'rod' | 'pistol' | 'long'; grip/support: hand targets in
 *             the chest's frame for guns; aim: look pitch; recoil 0..1
 *   swing     0..1 progress of a slash; reel: line is out; hurt 0..1
 *
 * The figure is the game's own blocky villager: a box body, box limbs, a ball
 * head with two dot eyes. About twenty meshes, each one merged geometry on a pivot
 * (no skinning). The
 * geometries are shared by every avatar, the materials belong to one avatar and
 * are repainted by setLook. Every pose is a layer with its own eased weight, so
 * nothing snaps when the state changes. pose allocates nothing.
 */
export function createPlayerBody({ THREE, kit, std }) {
  const PI = Math.PI, cache = new Map(), priv = new WeakMap();
  const G = (key, make) => kit.cached(cache, key, make);
  const { sin, cos, abs, min, max } = Math;
  const HIP = 1.02, THIGH = 0.5, SHIN = 0.41, LEG_LEN = THIGH + SHIN, UPPER = 0.44, FORE = 0.33;
  /* the shoulder joint in the chest's frame, and the hip joint's side step */
  const SHX = 0.38, SHY = 0.56, HIPX = 0.16, NECK = 0.63, TUCK = 0.13, PRESS = 0.45, OVERHEAD = 1.36;

  /* ---------- shapes ---------- */
  const HY = 0.23, HZ0 = 0.02; /* the ball of the head above the neck joint */
  const rgb = (h) => [(h >> 16 & 255) / 255, (h >> 8 & 255) / 255, (h & 255) / 255];

  const headGeo = () => G('head', (s) => {
    s.sph(0.23, 8, 6, { y: HY, z: HZ0 });
    [-1, 1].forEach((k) => s.sph(0.045, 6, 6, { x: k * 0.225, y: HY - 0.01, sx: 0.5, sz: 0.7 }));
    return s;
  });
  const eyeGeo = () => G('eye', (s) => { [-1, 1].forEach((k) => s.sph(0.028, 6, 6, { x: k * 0.085, y: HY + 0.05, z: 0.205 })); return s; });

  /* Hair is modelled in locks and shells on the ball of the head. The scalp is a
     slightly larger ball with the face cut out of it. x, y, z are in head radii. */
  const HR = 0.23;
  function hairShell(r, keep) {
    const src = new THREE.SphereGeometry(r, 14, 10).toNonIndexed(), P = src.attributes.position, out = [];
    for (let t = 0; t < P.count; t += 3) {
      const cx = (P.getX(t) + P.getX(t + 1) + P.getX(t + 2)) / 3 / r, cy = (P.getY(t) + P.getY(t + 1) + P.getY(t + 2)) / 3 / r, cz = (P.getZ(t) + P.getZ(t + 1) + P.getZ(t + 2)) / 3 / r;
      if (keep(cx, cy, cz)) for (let k = 0; k < 3; k++) out.push(P.getX(t + k), P.getY(t + k), P.getZ(t + k));
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
    return g;
  }
  /* `hatted` leaves out what a hat would press flat */
  const hairGeo = (style, hatted) => G('hair:' + style + ':' + (hatted ? 1 : 0), (s) => {
    const D = 0.86, buzz = style === 'buzz', curly = style === 'curly';
    const nape = style === 'long' ? -0.9 : buzz ? -0.25 : -0.55;
    const face = (y, z, line) => z > 0.42 && y < line;
    s.geo(hairShell(HR * (buzz ? 1.045 : 1.1), (x, y, z) => y > nape && !face(y, z, 0.6) && !(z > 0.02 && y < (buzz ? 0.12 : -0.08))), { y: HY + (buzz ? 0 : 0.004), z: HZ0 - (buzz ? 0 : 0.006), c: buzz ? 0.9 : 1 });
    if (!buzz && !curly) {
      if (!hatted) {
        /* a swept fringe: three locks laid across the forehead, and a lift on top */
        [[-0.115, 0.125, 0.32], [-0.027, 0.142, 0.22], [0.083, 0.13, -0.3]].forEach((f, i) => s.ybox(0.118, 0.066, 0.07, 0.028, 0.085, { x: f[0], y: HY + f[1] + 0.055, z: HZ0 + 0.168 - abs(f[0]) * 0.4, rx: -0.35, rz: f[2], c: i % 2 ? 1.08 : D }));
        s.sph(0.138, 8, 5, { x: 0.045, y: HY + 0.155, z: HZ0 + 0.02, sy: 0.6, sz: 1.2, c: 1.06 });
      }
      /* sideburns, in front of the ears */
      [-1, 1].forEach((k) => s.ybox(0.034, 0.068, 0.022, 0.036, 0.1, { x: k * 0.216, y: HY + 0.055, z: HZ0 + 0.06, c: D }));
    }
    if (style === 'long') {
      /* down the back, over the collar, and a lock on each side to the shoulder */
      s.ybox(0.42, 0.16, 0.38, 0.08, 0.46, { y: HY + 0.03, z: -0.15, tz: -0.06 });
      s.ybox(0.24, 0.08, 0.17, 0.05, 0.38, { y: HY - 0.05, z: -0.215, tz: -0.05, c: D });
      [-1, 1].forEach((k) => s.ybox(0.06, 0.14, 0.045, 0.09, 0.27, { x: k * 0.225, y: HY + 0.06, z: -0.03, tx: k * 0.015, c: k > 0 ? D : 1.06 }));
    }
    if (style === 'ponytail') {
      s.box(0.07, 0.07, 0.07, { y: HY + 0.06, z: -0.25, c: 0.55 });
      s.ybox(0.1, 0.1, 0.15, 0.125, 0.22, { y: HY + 0.08, z: -0.28, rx: 0.42 });
      s.ybox(0.15, 0.125, 0.04, 0.04, 0.27, { y: HY - 0.12, z: -0.37, rx: 0.12, c: D });
    }
    if (curly) for (let i = 0; i < 34; i++) {
      /* an even spiral of clumps over the scalp, leaving the face open */
      const v = 1 - (i + 0.5) / 34 * 1.45, a = i * 2.39996, h = Math.sqrt(max(0, 1 - v * v)), x = sin(a) * h, z = cos(a) * h;
      if (face(v, z, 0.55) || (z > 0.3 && v < 0.2) || (hatted && v > 0.45)) continue;
      s.sph(0.066 + (i % 3) * 0.009, 5, 4, { x: x * 0.222, y: HY + v * 0.222, z: HZ0 + z * 0.226 - 0.01, rx: i, ry: i * 2, c: 0.86 + (i % 4) * 0.08 });
    }
    return s;
  });

  const HAT = rgb(0x8a5a2b), BAND = rgb(0x4a2f18), GOLD = rgb(0xc9a24a);
  const hatGeo = (kind) => G('hat:' + kind, (s) => {
    const y = HY;
    if (kind === 'straw') {
      s.cyl(0.34, 0.34, 0.05, 8, { y: y + 0.22, c: HAT });
      s.cyl(0.17, 0.2, 0.18, 8, { y: y + 0.32, c: HAT });
      s.cyl(0.205, 0.205, 0.05, 8, { y: y + 0.25, c: BAND });
    } else if (kind === 'cap') {
      s.cyl(0.245, 0.255, 0.15, 10, { y: y + 0.22, c: HAT });
      s.box(0.42, 0.045, 0.26, { y: y + 0.16, z: 0.22, c: HAT });
      s.cyl(0.25, 0.25, 0.04, 10, { y: y + 0.17, c: BAND });
    } else if (kind === 'cowboy') {
      s.cyl(0.43, 0.43, 0.055, 12, { y: y + 0.18, c: HAT });
      s.cyl(0.21, 0.27, 0.26, 10, { y: y + 0.32, c: HAT });
      s.cyl(0.235, 0.265, 0.055, 10, { y: y + 0.25, c: BAND });
    } else if (kind === 'crown') {
      s.cyl(0.25, 0.27, 0.11, 8, { y: y + 0.22, c: GOLD });
      for (let i = 0; i < 5; i++) { const a = i / 5 * PI * 2; s.cone(0.06, 0.2, 4, { x: cos(a) * 0.2, y: y + 0.34, z: sin(a) * 0.2, c: GOLD }); }
    } else if (kind === 'beanie') {
      s.sph(0.255, 10, 7, { y: y + 0.18, sy: 0.72, c: HAT });
      s.cyl(0.255, 0.255, 0.07, 10, { y: y + 0.11, c: BAND });
      s.sph(0.07, 6, 6, { y: y + 0.39, c: GOLD });
    }
    return s;
  });

  /* trunk and limbs, each in its joint's frame */
  const torsoGeo = () => G('torso', (s) => s.box(0.58, 0.74, 0.32, { y: 0.28 }));
  const pelvisGeo = () => G('pelvis', (s) => s.box(0.62, 0.1, 0.34, { y: 0.02 }));
  const thighGeo = () => G('thigh', (s) => s.box(0.18, 0.5, 0.19, { y: -0.25 }));
  const shinGeo = () => G('shin', (s) => s.box(0.155, 0.44, 0.16, { y: -0.22 }));
  const shoeGeo = () => G('shoe', (s) => s.box(0.2, 0.11, 0.31, { y: -0.055, z: 0.06 }));
  const upperGeo = () => G('upper', (s) => s.box(0.15, 0.44, 0.17, { y: -0.22 }));
  const foreGeo = () => G('fore', (s) => s.box(0.13, 0.36, 0.14, { y: -0.18 }));
  const handGeo = () => G('hand', (s) => s.box(0.145, 0.14, 0.15, { y: -0.07 }));

  /* ---------- building ---------- */
  function build() {
    const g = new THREE.Group();
    /* cloned, because these are repainted per avatar and std may hand out shared ones */
    const own = (c, o) => std(c, Object.assign({ vertexColors: true }, o)).clone();
    const m = {
      skin: own(0xe9b98e), shirt: own(0x3f6d4a), pants: own(0x2f5639), shoe: own(0x241c16),
      hair: own(0x35251a, { side: THREE.DoubleSide }), hat: own(0xffffff), eye: own(0x16120e),
    };
    const joint = (parent, x, y, z) => { const j = new THREE.Group(); j.position.set(x, y, z); parent.add(j); return j; };
    const put = (parent, geo, mat, cast) => { const q = new THREE.Mesh(geo, mat); q.castShadow = cast !== false; q.receiveShadow = true; parent.add(q); return q; };
    const hips = joint(g, 0, HIP, 0);
    hips.rotation.order = 'YXZ';
    const spine = joint(hips, 0, 0.1, 0), head = joint(spine, 0, NECK, 0);
    const parts = {
      pelvis: put(hips, pelvisGeo(), m.pants), torso: put(spine, torsoGeo(), m.shirt),
      head: put(head, headGeo(), m.skin), eye: put(head, eyeGeo(), m.eye, false),
      hair: put(head, hairGeo('short', false), m.hair), hat: put(head, hatGeo('straw'), m.hat),
    };
    const arms = [], legs = [];
    [-1, 1].forEach((s) => {
      const sh = joint(spine, s * SHX, SHY, 0), el = joint(sh, 0, -UPPER, 0), wr = joint(el, 0, -FORE, 0);
      put(sh, upperGeo(), m.shirt); put(el, foreGeo(), m.shirt); put(wr, handGeo(), m.skin);
      arms.push({ sh, el, wr });
      const hip = joint(hips, s * HIPX, 0, 0), knee = joint(hip, 0, -THIGH, 0), ankle = joint(knee, 0, -SHIN, 0);
      put(hip, thighGeo(), m.pants); put(knee, shinGeo(), m.pants); put(ankle, shoeGeo(), m.shoe);
      legs.push({ hip, knee, ankle });
    });
    g.userData = { mats: m, hips, spine, head, arms, legs, parts, px: null, pz: null };
    priv.set(g.userData, newState(g));
    return g;
  }

  function setLook(g, L) {
    const u = g.userData, m = u.mats, p = u.parts;
    g.scale.setScalar(L.scale || 1);
    m.skin.color.setHex(L.skin); m.pants.color.setHex(L.pants); m.shirt.color.setHex(L.shirt);
    m.hair.color.setHex(L.hair); m.eye.color.setHex(L.eye);
    p.hair.visible = L.hairStyle !== 'none'; if (p.hair.visible) p.hair.geometry = hairGeo(L.hairStyle, L.hat !== 'none');
    p.hat.visible = L.hat !== 'none'; if (p.hat.visible) p.hat.geometry = hatGeo(L.hat);
  }

  /* ---------- posing ---------- */
  function newState(g) {
    return {
      g, last: 0, t: Math.random() * 40, init: false,
      w: 0, ph: 0, rate: 9, mv: 0, run: 0, fwd: 1, side: 0, lx: 0, ly: 0, lz: 0, vy: 0, still: 0,
      air: 0, wasAir: false, land: 0, swim: 0, sink: 0, ride: 0, car: 0, wide: 0, hold: 0, over: 0, palm: 0, tool: 0, long: 0, blade: 0, rod: 0, reel: 0, wasReel: false, cast: 0,
      hx: 0.24, hy: 0.24, hz: 0.24, sx: 0, sy: 0, sz: 0, sr: 0,
      grip: [-0.1, 0.36, 0.42], support: [0.04, 0.34, 0.44],
    };
  }
  const J = new Float32Array(32), K = new Float32Array(32);
  /* joint slots: root lift, hips xyz, spine xyz, head xyz, then per leg (hip x, hip z, knee, ankle), per arm (sh x, y, z, elbow, wrist x, wrist z) */
  const RY = 0, HX = 1, HYW = 2, HZ = 3, SX = 4, SYW = 5, SZ = 6, NX = 7, NY = 8, NZ = 9, LEG = 10, ARM = 18, N = 30;
  const layer = (w) => { if (w > 0.001) for (let i = 0; i < N; i++) J[i] += (K[i] - J[i]) * w; };
  const ap = (c, t, k) => c + (t - c) * (k > 1 ? 1 : k);
  const smooth = (a, b, v) => { v = min(1, max(0, (v - a) / (b - a))); return v * v * (3 - 2 * v); };
  const DEF_BOX = { hx: 0.2, hy: 0.2, hz: 0.18 }, NOPOSE = {};

  const _u = new THREE.Vector3(), _v = new THREE.Vector3(), _w = new THREE.Vector3(), _U = new THREE.Vector3(), _V = new THREE.Vector3(), _W = new THREE.Vector3();
  const _ma = new THREE.Matrix4(), _mb = new THREE.Matrix4(), _q = new THREE.Quaternion();
  /* Put a wrist at (x,y,z) in the chest's frame, elbow towards the pole (px,py,pz),
     blended over whatever pose the arm already has. */
  function reach(st, arm, i, x, y, z, px, py, pz, w) {
    if (w <= 0.001) return;
    _U.set(x - (i ? 1 : -1) * SHX, y - SHY, z);
    const d = min(UPPER + FORE - 0.004, max(0.12, _U.length()));
    _U.normalize();
    const th = PI - Math.acos(max(-1, min(1, (UPPER * UPPER + FORE * FORE - d * d) / (2 * UPPER * FORE))));
    _u.set(0, -UPPER - FORE * cos(th), FORE * sin(th)).normalize();
    _v.set(0, -UPPER, 0); _v.addScaledVector(_u, -_v.dot(_u));
    if (_v.lengthSq() < 1e-8) _v.set(0, 0, -1); _v.normalize();
    _w.crossVectors(_u, _v);
    _V.set(px, py, pz); _V.addScaledVector(_U, -_V.dot(_U)); if (_V.lengthSq() < 1e-6) _V.set(0, 0, -1); _V.normalize();
    _W.crossVectors(_U, _V);
    _ma.makeBasis(_U, _V, _W); _mb.makeBasis(_u, _v, _w).transpose(); _ma.multiply(_mb);
    _q.setFromRotationMatrix(_ma);
    arm.sh.quaternion.slerp(_q, w);
    arm.el.rotation.x += (-th - arm.el.rotation.x) * w;
  }

  function pose(u, o) {
    const st = priv.get(u);
    if (!st) return;
    o = o || NOPOSE;
    const now = (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000;
    let dt = o.dt != null ? o.dt : now - st.last;
    st.last = now;
    if (!(dt > 0)) dt = 0.001; if (dt > 0.05) dt = 0.05;
    st.t += dt;
    const g = st.g, gp = g.position, sc = g.scale.x || 1, t = st.t, punch = o.punch || 0;

    /* --- what the body is doing, read from its own motion --- */
    const walkT = o.walkT || 0, first = !st.init;
    if (first) { st.init = true; st.w = walkT; st.ph = walkT; st.lx = gp.x; st.ly = gp.y; st.lz = gp.z; }
    const dw = walkT - st.w; st.w = walkT;
    /* the game rewinds walkT when a player stops: only ever step forwards */
    if (dw > 0 && dw < 1.5) { st.ph += dw; st.rate = ap(st.rate, min(14, dw / dt), dt * 6); }
    st.mv = ap(st.mv, min(1, o.mv || 0), dt * 10);
    st.run = ap(st.run, st.mv * smooth(9.8, 11.4, st.rate), dt * 6);
    const vx = (gp.x - st.lx) / dt, vz = (gp.z - st.lz) / dt, vy = (gp.y - st.ly) / dt, sp = Math.hypot(vx, vz);
    st.lx = gp.x; st.ly = gp.y; st.lz = gp.z;
    let tf = 1, ts = 0;
    if (sp > 0.8 && sp < 40) { const a = g.rotation.y, s = sin(a), c = cos(a); tf = (vx * s + vz * c) / sp; ts = (vx * c - vz * s) / sp; }
    if (sp > 0.8 || st.mv < 0.05) { st.fwd = ap(st.fwd, tf, dt * 10); st.side = ap(st.side, ts, dt * 10); }
    if (abs(vy) < 30) st.vy = ap(st.vy, vy, dt * 14);

    /* --- layer weights --- */
    const seat = o.ride ? o.seat || null : null, isCar = !!seat && seat.kind === 'car';
    const swimT = o.ride ? 0 : min(1, max(0, o.swim || 0)), airT = o.jump && !o.ride && swimT < 0.3 ? 1 : 0;
    if (st.wasAir && !airT && !o.ride && swimT < 0.3) st.land = 1;
    st.wasAir = !!airT; st.land = max(0, st.land - dt * 4.2);
    st.air = ap(st.air, airT, dt * 15); st.swim = ap(st.swim, swimT, dt * 7); st.sink = ap(st.sink, o.sink || 0, dt * 6);
    st.ride = ap(st.ride, o.ride && !isCar ? 1 : 0, dt * 12); st.car = ap(st.car, isCar ? 1 : 0, dt * 14);
    st.wide = ap(st.wide, seat && seat.kind === 'bull' ? 1 : seat && seat.kind === 'camel' ? 0.3 : 0, dt * 12);
    const holding = o.hold && !o.ride, tool = !holding && !o.ride ? o.tool || '' : '', gun = tool === 'pistol' || tool === 'long';
    st.hold = ap(st.hold, holding ? 1 : 0, dt * 11);
    st.over = ap(st.over, o.carry === 'over' ? 1 : 0, dt * 11); st.palm = ap(st.palm, o.carry === 'palm' ? 1 : 0, dt * 11);
    st.tool = ap(st.tool, gun ? 1 : 0, dt * 12); st.long = ap(st.long, tool === 'long' ? 1 : 0, dt * 12);
    st.blade = ap(st.blade, tool === 'sword' ? 1 : 0, dt * 12); st.rod = ap(st.rod, tool === 'rod' ? 1 : 0, dt * 12);
    if (o.reel && !st.wasReel) st.cast = 1; st.wasReel = !!o.reel;
    st.cast = max(0, st.cast - dt * 1.9); st.reel = ap(st.reel, o.reel ? 1 : 0, dt * 6);
    const mv = st.mv, run = st.run, fwd = st.fwd, side = st.side, ph = st.ph, idle = 1 - min(1, mv * 3), breath = sin(t * 1.75);

    /* --- standing, walking, running --- */
    const amp = mv * (0.6 + 0.3 * run), shift = sin(t * 0.43) * idle, look = sin(t * 0.37) * sin(t * 0.151 + 1) * idle;
    const stride = amp * (0.35 + 0.65 * abs(fwd));
    J[RY] = -LEG_LEN * (1 - cos(stride * sin(ph))) * 0.85 - 0.012 * mv + run * 0.045 * abs(cos(ph)) - 0.005 * idle * abs(shift);
    J[HX] = 0.03 * mv * fwd + 0.08 * run; J[HYW] = -sin(ph) * 0.13 * mv * fwd + side * 0.42 * mv * (fwd < -0.2 ? -1 : 1); J[HZ] = cos(ph) * 0.035 * mv + shift * 0.028;
    J[SX] = 0.02 + breath * 0.011 * (1 - mv) + mv * 0.05 * fwd + run * 0.16; J[SYW] = sin(ph) * 0.25 * mv * fwd - side * 0.36 * mv * (fwd < -0.2 ? -1 : 1); J[SZ] = -J[HZ] * 1.2;
    J[NX] = -J[SX] * 0.8 - J[HX] + breath * 0.006; J[NY] = -J[HYW] - J[SYW] + look * 0.55; J[NZ] = shift * 0.03;
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1, a = ph + i * PI, k = LEG + i * 4, r = ARM + i * 6, sw = sin(a), up = max(0, cos(a + 0.25));
      const wt = max(0, s * shift);
      J[k] = -sw * amp * fwd - up * mv * (0.16 + 0.3 * run) - 0.03 * idle - wt * 0.05;
      J[k + 1] = s * (0.028 + 0.03 * idle) + sw * amp * side * 0.55 - J[HZ];
      J[k + 2] = 0.05 + mv * 0.1 + up * mv * (0.75 + 0.75 * run) + wt * 0.11;
      J[k + 3] = -(J[k] + J[k + 2]) * (0.75 - 0.35 * mv) - J[HX] + max(0, -sw) * mv * 0.3 * fwd;
      J[r] = sw * amp * fwd * (0.8 + 0.25 * run) + 0.05 - run * 0.1; J[r + 1] = 0;
      J[r + 2] = s * (0.1 + 0.05 * run + breath * 0.012 * idle);
      J[r + 3] = -0.2 - mv * 0.28 - run * 0.95 - max(0, -sw) * mv * 0.25; J[r + 4] = -0.05; J[r + 5] = 0;
    }
    if (st.land > 0) {
      const l = st.land * st.land;
      J[RY] -= 0.13 * l; J[SX] += 0.22 * l; J[NX] -= 0.12 * l;
      for (let i = 0; i < 2; i++) { const k = LEG + i * 4; J[k] -= 0.55 * l; J[k + 2] += 1.05 * l; J[k + 3] -= 0.5 * l; J[ARM + i * 6 + 2] += (i ? 1 : -1) * 0.35 * l; }
    }

    /* --- in the air: tucked on the way up, reaching for the ground on the way down --- */
    if (st.air > 0.001) {
      const f = smooth(1.5, -3.5, st.vy);
      K.fill(0);
      K[SX] = 0.16 - 0.08 * f; K[NX] = -0.1 + 0.25 * f; K[HX] = 0.05;
      for (let i = 0; i < 2; i++) {
        const s = i ? 1 : -1, k = LEG + i * 4, r = ARM + i * 6;
        K[k] = i ? 0.28 - 0.5 * f : -0.95 + 0.55 * f; K[k + 1] = s * (0.05 + 0.08 * f); K[k + 2] = i ? 0.75 - 0.35 * f : 1.25 - 0.75 * f; K[k + 3] = i ? 0.4 - 0.3 * f : 0.1 - 0.1 * f;
        K[r] = (i ? -0.9 : 0.35) * (1 - f) - 0.5 * f; K[r + 2] = s * (0.45 + 0.65 * f); K[r + 3] = -0.75 + 0.25 * f;
      }
      layer(st.air);
    }

    /* --- swimming: treading water when still, a front crawl when moving --- */
    if (st.swim > 0.001) {
      /* busy hands cannot crawl: with a tool or a load the swimmer stays upright */
      const c = smooth(0.12, 0.5, mv) * (1 - max(st.hold, st.tool, st.blade, st.rod)), ps = ph * 0.62, tr = t * 3.1;
      K.fill(0);
      /* the hips float at the surface whatever the avatar's size */
      K[RY] = 0.97 / sc - HIP + 0.02 * sin(t * 1.9) + 0.02 * c; K[HX] = 0.12 + 1.22 * c; K[HYW] = sin(ps) * 0.16 * c; K[SX] = 0.04 - 0.1 * c; K[SYW] = sin(ps) * 0.32 * c;
      K[NX] = -0.12 - 0.72 * c; K[NY] = -sin(ps) * 0.3 * c;
      for (let i = 0; i < 2; i++) {
        const s = i ? 1 : -1, k = LEG + i * 4, r = ARM + i * 6, a = ps + i * PI, kick = sin(ph * 1.7 + i * PI);
        /* recover over the water, catch in front, pull down past the hip */
        const reachF = 0.5 + 0.5 * cos(a), pull = sin(a);
        K[k] = (-0.45 + 0.22 * sin(tr + i * 2.2)) * (1 - c) + (0.04 + kick * 0.24) * c; K[k + 1] = s * (0.2 * (1 - c) + 0.04);
        K[k + 2] = (0.95 + 0.3 * sin(tr + i * 2.2 + 1)) * (1 - c) + (0.22 - kick * 0.16) * c; K[k + 3] = 0.35 + 0.35 * c;
        K[r] = -0.75 * (1 - c) + (-0.15 - 2.65 * reachF) * c; K[r + 1] = s * 0.3 * sin(tr) * (1 - c); K[r + 2] = s * ((0.75 + 0.2 * sin(tr)) * (1 - c) + (0.16 + 0.42 * max(0, -pull)) * c);
        K[r + 3] = -0.75 * (1 - c) + (-0.2 - 1.0 * max(0, -pull)) * c; K[r + 4] = -0.1;
      }
      layer(st.swim);
    }

    /* --- in the saddle and behind the wheel --- */
    const jog = sin(walkT * 1.5), wide = st.wide;
    if (st.ride > 0.001) {
      K.fill(0);
      K[RY] = 0.012 * jog; K[HX] = -0.05; K[SX] = 0.12 + jog * 0.035 + wide * 0.1; K[NX] = -0.08 - jog * 0.03; K[NY] = look * 0.4;
      for (let i = 0; i < 2; i++) {
        const s = i ? 1 : -1, k = LEG + i * 4, r = ARM + i * 6;
        K[k] = -0.95 - 0.25 * wide; K[k + 1] = s * (0.62 + 0.42 * wide); K[k + 2] = 1.12 + 0.1 * wide; K[k + 3] = -0.18;
        K[r] = -0.55; K[r + 2] = s * 0.12; K[r + 3] = -0.9;
      }
      layer(st.ride);
    }
    if (st.car > 0.001) {
      K.fill(0);
      K[HX] = -0.16; K[SX] = 0.06; K[NX] = 0.06; K[NY] = -(o.steer || 0) * 0.28;
      for (let i = 0; i < 2; i++) { const k = LEG + i * 4, r = ARM + i * 6; K[k] = -1.42; K[k + 1] = (i ? 1 : -1) * 0.08; K[k + 2] = 0.12; K[k + 3] = -0.1; K[r] = -1; K[r + 3] = -0.6; }
      layer(st.car);
    }
    /* a load leans the body back a little; a gun squares it up */
    if (st.hold > 0.001) { const h = st.hold * (1 - st.palm * 0.8); J[SX] += (-0.1 - J[SX] * 0.5) * h; J[SYW] *= 1 - 0.7 * h; J[NX] += 0.08 * h; }
    if (st.tool > 0.001) { const w = st.tool, y = 0.42 * st.long; J[SYW] += (-y - J[HYW] - J[SYW]) * w; J[NY] += (y - J[NY]) * w; J[SX] += (0.05 - J[SX]) * w * 0.7 - (o.recoil || 0) * 0.07; J[NX] += (-0.02 - J[NX]) * w; }
    /* looking up and down turns the neck, and leads the back when aiming */
    if (o.aim && !o.ride) { const a = max(-0.9, min(0.9, o.aim)) * (1 - st.swim); J[SX] -= a * (0.12 + 0.5 * st.tool); J[NX] -= a * (0.45 - 0.05 * st.tool); }
    /* punch and slash: the hips and shoulders throw the arm */
    if (punch > 0) {
      const k = punch * (1 - st.ride) * (1 - st.car);
      if (tool === 'sword') { const q = o.swing != null ? o.swing : 0.5; J[SYW] += (0.75 * smooth(0.1, 0.6, q) - 0.42) * k; J[SX] += 0.16 * k; }
      else { J[HYW] += 0.2 * k; J[SYW] += 0.55 * k; J[SX] += 0.1 * k; J[NY] -= 0.6 * k; J[LEG] += 0.22 * k * (1 - mv); J[LEG + 4] -= 0.3 * k * (1 - mv); J[LEG + 6] += 0.25 * k * (1 - mv); J[RY] -= 0.03 * k * (1 - mv); }
    }
    if (st.rod > 0.001) { const c = st.cast, q = 1 - c; if (c > 0) { J[SX] += (q < 0.4 ? -0.18 * smooth(0, 0.4, q) : -0.18 + 0.4 * smooth(0.4, 0.6, q) - 0.22 * smooth(0.6, 1, q)) * st.rod; } }
    if (o.hurt > 0) { const h = o.hurt; J[SX] += 0.38 * h; J[SZ] += 0.2 * h; J[NX] += 0.3 * h; J[RY] -= 0.05 * h; for (let i = 0; i < 2; i++) { const k = LEG + i * 4; J[k] -= 0.3 * h; J[k + 2] += 0.6 * h; J[k + 3] -= 0.3 * h; J[ARM + i * 6] -= 0.5 * h; J[ARM + i * 6 + 3] -= 0.9 * h; } }

    /* --- onto the joints --- */
    const seated = max(st.ride, st.car), H = u.hips;
    let hx = 0, hy = HIP + J[RY] - st.sink / sc, hz = 0;
    if (seat) {
      const a = g.rotation.y, s = sin(a), c = cos(a), dx = seat.x - gp.x, dz = seat.z - gp.z;
      st.sx = (dx * c - dz * s) / sc; st.sz = (dx * s + dz * c) / sc; st.sy = (seat.y - gp.y) / sc + 0.1;
      /* a rider faces where the mount goes, even if the root is turned by a camera */
      st.sr = seat.ry == null ? 0 : Math.atan2(sin(seat.ry - a), cos(seat.ry - a));
    } else if (o.ride) { st.sx = st.sz = st.sr = 0; st.sy = HIP; }
    if (seated > 0.001) { hx = st.sx * seated; hz = st.sz * seated; hy += (st.sy + J[RY] - hy) * seated; }
    H.position.set(hx, hy, hz); H.rotation.set(J[HX], J[HYW] + st.sr * seated, J[HZ]);
    u.spine.rotation.set(J[SX], J[SYW], J[SZ]); u.head.rotation.set(J[NX], J[NY], J[NZ]);
    u.spine.scale.set(1, 1, 1 + breath * 0.012);
    /* a car roof is low: the head sinks between the shoulders and the hat is pressed down */
    u.head.position.y = NECK - TUCK * st.car; u.parts.hat.scale.y = 1 - PRESS * st.car;
    const free = 1 - seated;
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1, k = LEG + i * 4, r = ARM + i * 6, L = u.legs[i], A = u.arms[i];
      L.hip.rotation.set(J[k], 0, J[k + 1]); L.knee.rotation.x = max(0, J[k + 2]); L.ankle.rotation.x = max(-0.9, min(0.8, J[k + 3]));
      A.sh.rotation.set(J[r], J[r + 1], J[r + 2]); A.el.rotation.x = J[r + 3]; A.wr.rotation.set(J[r + 4], 0, J[r + 5]);

      /* reins, or one hand in the air on a bull */
      if (st.ride > 0.001) {
        const rodeo = i ? 0 : wide;
        reach(st, A, i, s * (0.09 + 0.3 * rodeo), 0.12 + jog * 0.02 + 0.85 * rodeo, 0.4 - 0.25 * rodeo, s * 0.6, -0.5, -0.4, st.ride);
      }
      if (st.car > 0.001) { const q = (o.steer || 0) * 0.9, wx = s * cos(q) * 0.17, wy = -s * sin(q) * 0.17; reach(st, A, i, wx, 0.36 + wy, 0.42, s * 0.6, -0.8, 0, st.car); }

      /* carrying: a small thing on one palm, a middling one hugged, a big one overhead */
      if (st.hold > 0.001) {
        const b = o.box || DEF_BOX;
        st.hx = b.hx; st.hy = b.hy; st.hz = b.hz;
        const ov = st.over, pa = st.palm, hugX = min(0.46, st.hx + 0.02), hugZ = 0.2 + min(0.22, st.hz);
        const x = s * (hugX + (min(0.34, max(0.18, st.hx * 0.7)) - hugX) * ov), y = 0.1 + (OVERHEAD - 0.12 - 0.1) * ov, z = hugZ + (0.06 - hugZ) * ov;
        const own = i ? st.hold * (1 - pa) : st.hold;
        reach(st, A, i, x + (-0.17 - x) * pa, y + (0.12 - y) * pa, z + (0.34 - z) * pa, s * (0.7 + 0.5 * ov), -0.7 + 0.5 * ov, -0.5 + 0.7 * ov, own);
        A.wr.rotation.x += (-1.25 * pa - 0.35 * (1 - pa) * (1 - ov) - A.wr.rotation.x) * own;
        A.wr.rotation.z += (s * -0.2 * (1 - ov) - A.wr.rotation.z) * own;
      }
      /* guns: both hands go where the weapon says its grip and fore-end are */
      if (st.tool > 0.001 && free > 0.001) {
        const p = i ? st.support : st.grip, q = i ? o.support : o.grip;
        if (q) { p[0] = q[0]; p[1] = q[1]; p[2] = q[2]; }
        reach(st, A, i, p[0], p[1], p[2], s * 0.8, -0.75, -0.1, st.tool * free);
        A.wr.rotation.x += (0.1 - A.wr.rotation.x) * st.tool; A.wr.rotation.z *= 1 - st.tool;
      }
      if (st.blade > 0.001 && i === 0) {
        /* rest: blade forward at the hip. Slash: up over the shoulder, across, and back */
        reach(st, A, 0, -0.27, 0.06 + sin(ph) * 0.02 * mv, 0.24, -0.5, -0.5, -0.8, st.blade * 0.92);
        A.wr.rotation.x += (0.35 - A.wr.rotation.x) * st.blade;
        if (punch > 0 && o.tool === 'sword') {
          const q = o.swing != null ? o.swing : 0.5, a = smooth(0.12, 0.72, q), w = min(1, punch * 2.2);
          reach(st, A, 0, -0.34 + 0.56 * a, 0.86 - 0.72 * a, 0.2 + 0.32 * sin(a * PI) + 0.1 * a, -0.8, -0.2, -0.3, w);
          A.wr.rotation.x += (-0.35 + 1.25 * a - A.wr.rotation.x) * w;
        }
      }
      if (st.rod > 0.001) {
        /* both hands low on the rod; a cast draws it back over the shoulder and throws it forward */
        const q = 1 - st.cast, back = st.cast > 0 ? (q < 0.4 ? smooth(0, 0.4, q) : 1 - smooth(0.4, 0.58, q)) : 0, crank = t * 9;
        if (i === 0) { reach(st, A, 0, -0.2, 0.12 + 0.42 * back, 0.3 - 0.2 * back, -0.6, -0.7, -0.4, st.rod); A.wr.rotation.x += (0.3 - 0.9 * back - A.wr.rotation.x) * st.rod; }
        else reach(st, A, 1, -0.06 + 0.02 * st.reel * sin(crank), 0.1 + 0.035 * st.reel * cos(crank) + 0.2 * back, 0.42 - 0.15 * back, 0.7, -0.7, 0, st.rod * (1 - 0.5 * back));
      }
      /* bare fists: the right crosses, the left guards the chin */
      if (punch > 0 && tool !== 'sword' && !holding && free > 0.5) {
        const w = min(1, punch * 1.9);
        if (i === 0) reach(st, A, 0, -0.2 + 0.16 * punch, 0.5 + 0.04 * punch, 0.24 + 0.5 * punch, -0.9, -0.5, 0, w);
        else reach(st, A, 1, 0.16, 0.54, 0.3, 0.8, -0.8, 0, w * 0.9);
        A.wr.rotation.set(0, 0, 0);
      }
    }
  }

  /* the pose memory of an avatar: `g` is its root, the rest is free for the caller to read */
  return { build, setLook, pose, state: (u) => priv.get(u), HIP, OVERHEAD, SHY };
}
