/* First-person body: two articulated arms and the things they hold.
 *
 *   const vm = createViewModel({ THREE, kit, std });
 *   vm.attach({ fist, fistLeft, hand, carry });   // the game's view-model roots
 *   vm.attach({ sword: swordRoot });              // later, where each root is made
 *   vm.attach({ gun: gunRoot }, ['pistol', ...]); // builds vm.gunModels / vm.gunFlashes
 *   vm.attach({ rod: rodRoot });                  // builds the rod, vm.rodTip
 *   vm.setLook({ skin, sleeve, cuff, map });      // colours from the customise panel
 *   vm.setSword(def, index);                      // blade colour and shape
 *   vm.update(dt, state);                         // once a frame, see `update` below
 *   vm.createHeld(handJoint, chestJoint)          // the same tools for a third-person body
 *
 * The game owns the roots: it shows and hides them and moves them every frame
 * (punch, bob, recoil). This module never touches a root's own transform. It
 * puts one inner group ("slot") in each root and keeps exactly two arm rigs,
 * which it moves from slot to slot as the player's state changes: an empty
 * hand, a fist, a cupped palm, a grip on a hilt, a trigger hand and a support
 * hand. Each tool is modelled in its root's frame, and the gripping hand is
 * placed by inverting "where the tool sits in a closed hand", so the hilt is
 * always inside the fingers whatever the root is doing.
 *
 * A rig is rigid pieces on pivots (no skinning): forearm, rolled sleeve and
 * cuff, palm, three phalanges per finger and a three-bone thumb. Every piece
 * is one merged mesh (meshkit), so an arm is 19 draw calls and no shadow pass.
 * Finger curls and placements ease towards their target, so changing from a
 * relaxed hand to a fist or a grip is a short blend rather than a pop.
 *
 * Nothing here allocates per frame.
 */
export function createViewModel({ THREE, kit, std }) {
  const cache = new Map();
  const G = (key, make) => kit.cached(cache, key, make);
  const PI = Math.PI;

  const mats = {
    /* cloned: these are repainted, and std may hand out shared materials */
    skin: std(0xe9b98e, { vertexColors: true, roughness: 0.8 }).clone(),
    sleeve: std(0x3f6d4a, { vertexColors: true, roughness: 0.97 }).clone(),
    cuff: std(0x2f5639, { vertexColors: true, roughness: 0.97 }).clone(),
    /* wood, cork, leather, brass: the colour is in the vertices */
    paint: std(0xffffff, { vertexColors: true, roughness: 0.62, metalness: 0.1 }),
    gun: std(0xffffff, { vertexColors: true, roughness: 0.46, metalness: 0.32 }),
    blade: std(0xb8c4cc, { vertexColors: true, roughness: 0.3, metalness: 0.3 }).clone(),
  };

  /* ---------- the hand ----------
     Right hand, palm down: wrist at the origin, fingers along -Z, back of the
     hand +Y, thumb on -X. The left arm is the same rig mirrored in X. */
  const FING = [
    { x: -0.0395, y: -0.002, z: -0.1, sp: 0.06, l: [0.044, 0.027, 0.023], r: 0.0138 },
    { x: -0.0135, y: 0, z: -0.104, sp: 0.015, l: [0.048, 0.031, 0.024], r: 0.0142 },
    { x: 0.0125, y: -0.001, z: -0.101, sp: -0.03, l: [0.044, 0.028, 0.023], r: 0.0134 },
    { x: 0.037, y: -0.004, z: -0.094, sp: -0.085, l: [0.035, 0.022, 0.02], r: 0.012 },
  ];
  const THUMB = { x: -0.031, y: -0.012, z: -0.014, rx: -0.25, ry: 0.5, rz: 0.85, l: [0.038, 0.031, 0.027], r: 0.0165 };
  const NAIL = [1.1, 1.01, 0.99], KNUCKLE = [0.985, 0.94, 0.94];

  const phalanx = (r, len, tip) => G('ph:' + r.toFixed(4) + ':' + len + ':' + (tip ? 1 : 0), (s) => {
    s.sph(r * 1.02, 6, 4, { sy: 0.88 });
    s.tube(r, r * 0.93, len, 6, { sy: 0.88 });
    if (tip) {
      s.sph(r * 0.95, 6, 4, { z: -len, sy: 0.8, sz: 1.1 });
      s.box(r * 1.2, r * 0.22, len * 0.5, { y: r * 0.76, z: -len * 0.72, c: NAIL });
    }
    return s;
  });
  const palmGeo = () => G('palm', (s) => {
    /* metacarpals: a flattened eight-sided wedge, narrow at the wrist, wide at the knuckles */
    s.tube(0.042, 0.058, 0.102, 8, { sy: 0.4, y: -0.001, z: 0.004 });
    s.sph(0.036, 8, 5, { sy: 0.58, sz: 0.8, z: 0.006 });
    s.sph(0.026, 6, 4, { x: -0.032, y: -0.012, z: -0.036, sy: 0.7, sz: 1.5, ry: 0.3, c: 1.03 });
    s.sph(0.019, 6, 4, { x: 0.036, y: -0.011, z: -0.034, sy: 0.75, sz: 1.7, c: 1.02 });
    FING.forEach((F) => s.sph(F.r * 1.12, 6, 4, { x: F.x, y: 0.0105, z: F.z + 0.007, sy: 0.7, c: KNUCKLE }));
    return s;
  });
  const forearmGeo = () => G('forearm', (s) => {
    s.tube(0.037, 0.05, 0.15, 8, { ry: PI, sy: 0.82 });
    return s;
  });
  const cuffGeo = () => G('cuff', (s) => {
    s.tube(0.061, 0.067, 0.07, 8, { ry: PI, z: 0.108, sy: 0.9 });
    s.tube(0.056, 0.061, 0.012, 8, { ry: PI, z: 0.096, sy: 0.9 });
    return s;
  });
  const sleeveGeo = () => G('sleeve', (s) => s.tube(0.064, 0.105, 1.35, 8, { ry: PI, z: 0.175, sy: 0.9, us: 2, vs: -5 }));

  /* hand pose vector: 4 fingers x (mcp, pip, dip, splay) then thumb (rx, ry, rz, mcp, ip) */
  const NP = 21;
  const hp = (a, b, c, d, t) => Float32Array.from([].concat(a, b, c, d, t));
  const POSE = {
    relaxed: hp([0.34, 0.4, 0.22, 0.0], [0.42, 0.46, 0.26, 0], [0.5, 0.5, 0.28, 0], [0.58, 0.54, 0.3, 0.02], [0, -0.1, 0, 0.32, 0.3]),
    fist: hp([1.5, 1.7, 1.0, -0.04], [1.52, 1.72, 1.0, 0], [1.5, 1.7, 1.0, 0.02], [1.48, 1.66, 0.98, 0.05], [-0.25, -0.55, 0.35, 0.55, 0.75]),
    cup: hp([0.5, 0.55, 0.35, 0.06], [0.55, 0.6, 0.38, 0], [0.6, 0.62, 0.4, -0.05], [0.68, 0.66, 0.42, -0.1], [0.1, 0.25, -0.2, 0.25, 0.3]),
    grip: hp([1.2, 1.45, 0.75, 0], [1.25, 1.5, 0.8, 0], [1.28, 1.5, 0.8, 0], [1.3, 1.5, 0.8, 0], [-0.2, -0.45, 0.3, 0.5, 0.6]),
    trigger: hp([0.5, 0.95, 0.3, 0.02], [1.25, 1.5, 0.8, 0], [1.28, 1.5, 0.8, 0], [1.3, 1.5, 0.8, 0], [-0.2, -0.45, 0.3, 0.5, 0.6]),
    flat: hp([0.05, 0.08, 0.04, 0.1], [0.04, 0.08, 0.04, 0.02], [0.05, 0.08, 0.04, -0.07], [0.08, 0.1, 0.05, -0.18], [0.05, 0.35, -0.1, 0.05, 0.05]),
    hold: hp([0.8, 1.0, 0.5, 0.03], [0.85, 1.05, 0.55, 0], [0.9, 1.05, 0.55, -0.02], [0.95, 1.05, 0.55, -0.05], [-0.05, -0.1, 0.1, 0.3, 0.35]),
  };

  function buildArm(side) {
    const root = new THREE.Group(), wrist = new THREE.Group();
    root.add(wrist);
    const put = (parent, geo, mat) => { const m = new THREE.Mesh(geo, mat); m.receiveShadow = true; parent.add(m); return m; };
    put(root, forearmGeo(), mats.skin);
    put(root, cuffGeo(), mats.cuff);
    put(root, sleeveGeo(), mats.sleeve);
    put(wrist, palmGeo(), mats.skin);
    const chain = (parent, F, x, y, z) => {
      const a = new THREE.Group(); a.position.set(x, y, z); parent.add(a);
      put(a, phalanx(F.r, F.l[0], false), mats.skin);
      const b = new THREE.Group(); b.position.z = -F.l[0]; a.add(b);
      put(b, phalanx(F.r * 0.93, F.l[1], false), mats.skin);
      const c = new THREE.Group(); c.position.z = -F.l[1]; b.add(c);
      put(c, phalanx(F.r * 0.86, F.l[2], true), mats.skin);
      return [a, b, c];
    };
    const fingers = FING.map((F) => chain(wrist, F, F.x, F.y, F.z));
    const thumb = chain(wrist, THUMB, THUMB.x, THUMB.y, THUMB.z);
    if (side < 0) root.scale.x = -1;
    const rig = {
      side, root, wrist, fingers, thumb,
      cur: Float32Array.from(POSE.relaxed), tgt: new Float32Array(NP),
      slot: null, fresh: true,
      pos: new THREE.Vector3(), quat: new THREE.Quaternion(), wq: new THREE.Quaternion(),
    };
    applyFingers(rig);
    return rig;
  }
  function applyFingers(rig) {
    const c = rig.cur;
    for (let f = 0; f < 4; f++) {
      const j = rig.fingers[f], k = f * 4;
      j[0].rotation.set(-c[k], FING[f].sp + c[k + 3], 0);
      j[1].rotation.x = -c[k + 1];
      j[2].rotation.x = -c[k + 2];
    }
    const t = rig.thumb;
    t[0].rotation.set(THUMB.rx + c[16], THUMB.ry + c[17], THUMB.rz + c[18]);
    t[1].rotation.x = -c[19];
    t[2].rotation.x = -c[20];
  }

  const R = buildArm(1), L = buildArm(-1);

  /* ---------- tools ---------- */
  const COL = {
    metal: [0.19, 0.2, 0.235], dark: [0.1, 0.11, 0.13], steel: [0.42, 0.45, 0.5], wood: [0.5, 0.3, 0.15], woodDark: [0.34, 0.2, 0.1],
    brass: [0.8, 0.63, 0.28], gold: [0.82, 0.64, 0.26], leather: [0.34, 0.2, 0.12], leatherDark: [0.22, 0.13, 0.08],
    cork: [0.78, 0.63, 0.45], corkDark: [0.6, 0.47, 0.32], graphite: [0.13, 0.17, 0.15], chrome: [0.72, 0.76, 0.8], white: [0.95, 0.95, 0.9],
    red: [0.75, 0.22, 0.17], olive: [0.37, 0.42, 0.23], oliveDark: [0.27, 0.31, 0.17], ice: [0.75, 0.93, 0.97], ice2: [0.47, 0.81, 0.91],
    glow: [0.85, 0.98, 1.0], drum: [0.23, 0.25, 0.27], brass2: [0.72, 0.53, 0.18], rocket: [0.85, 0.85, 0.78], glass: [0.16, 0.3, 0.4],
  };

  /* sword: blade along -Z, wide in X, thin in Y; the grip is centred on the origin */
  const BLADES = ['straight', 'short', 'cleaver', 'saber', 'great'];
  const bladeGeo = (kind) => G('blade:' + kind, (s) => {
    const E = 1.32, F = 0.74;
    if (kind === 'short') {
      s.tube(0.046, 0.036, 0.3, 4, { roll: 0, sy: 0.19, z: -0.095 });
      s.tube(0.036, 0.002, 0.13, 4, { roll: 0, sy: 0.19, z: -0.395 });
      s.box(0.012, 0.02, 0.24, { z: -0.24, c: F });
      [-1, 1].forEach((k) => s.box(0.006, 0.006, 0.3, { x: k * 0.041, z: -0.245, ry: k * -0.016, c: E }));
    } else if (kind === 'cleaver') {
      /* single edge: a thick spine on one side, a wide belly, a clipped point */
      s.box(0.092, 0.014, 0.5, { x: 0.004, z: -0.345 });
      s.tbox(0.092, 0.014, 0.03, 0.012, 0.13, { x: 0.004, z: -0.595, tx: -0.031 });
      s.box(0.016, 0.022, 0.52, { x: -0.042, z: -0.355, c: F });
      s.box(0.007, 0.007, 0.5, { x: 0.05, z: -0.345, c: E });
      s.box(0.03, 0.018, 0.06, { x: -0.01, z: -0.12, c: F });
    } else if (kind === 'saber') {
      /* a curved blade: four straight runs, each turned a little further */
      let x = 0, z = -0.095, a = 0;
      for (let i = 0; i < 5; i++) {
        const len = i === 4 ? 0.13 : 0.15, w0 = 0.036 - i * 0.003, w1 = i === 4 ? 0.002 : w0 - 0.003;
        s.tube(w0, w1, len, 4, { roll: 0, sy: 0.2, x, z, ry: a });
        s.box(0.005, 0.005, len, { x: x - Math.sin(a) * len / 2 + Math.cos(a) * w0 * 0.92, z: z - Math.cos(a) * len / 2 + Math.sin(a) * w0 * 0.92, ry: a, c: E });
        x -= Math.sin(a) * len; z -= Math.cos(a) * len; a -= 0.085;
      }
    } else {
      const great = kind === 'great', len = great ? 0.72 : 0.6, w = great ? 0.052 : 0.04;
      s.tube(w, w * 0.74, len, 4, { roll: 0, sy: great ? 0.17 : 0.2, z: -0.095 });
      s.tube(w * 0.74, 0.002, 0.15, 4, { roll: 0, sy: great ? 0.17 : 0.2, z: -0.095 - len });
      s.box(great ? 0.016 : 0.012, 0.021, len * 0.74, { z: -0.1 - len * 0.4, c: F });
      [-1, 1].forEach((k) => s.box(0.006, 0.006, len, { x: k * w * 0.87, z: -0.095 - len / 2, ry: k * -(w * 0.26) / len, c: E }));
    }
    return s;
  });
  const hiltGeo = () => G('hilt', (s) => {
    s.tube(0.0165, 0.0185, 0.15, 6, { z: 0.075, c: COL.leather });
    [-0.045, -0.015, 0.015, 0.045].forEach((z) => s.tube(0.0195, 0.0195, 0.008, 6, { z: z + 0.004, c: COL.leatherDark }));
    s.sph(0.027, 6, 4, { z: 0.094, c: COL.gold });
    s.tube(0.02, 0.014, 0.014, 6, { z: 0.079, c: COL.gold });
    s.box(0.2, 0.026, 0.03, { z: -0.086, c: COL.gold });
    [-1, 1].forEach((k) => {
      s.box(0.04, 0.034, 0.038, { x: k * 0.105, z: -0.092, rz: 0.78, c: COL.gold });
    });
    s.box(0.058, 0.036, 0.034, { z: -0.086, c: COL.brass });
    return s;
  });

  const sword = { group: new THREE.Group(), blades: {}, kind: 'straight' };
  function buildSword() {
    BLADES.forEach((k) => {
      const m = new THREE.Mesh(bladeGeo(k), mats.blade); m.receiveShadow = true; m.visible = k === sword.kind;
      sword.blades[k] = m; sword.group.add(m);
    });
    const h = new THREE.Mesh(hiltGeo(), mats.paint); h.receiveShadow = true; sword.group.add(h);
  }
  const _c = new THREE.Color();
  function bladeKindOf(def) {
    const n = (def && def.name) || '';
    if (/Knife|Shortsword|Sting|Fang|Feather|Practice/.test(n)) return 'short';
    if (/Machete|Cleaver|Avalanche|Bloodstone/.test(n)) return 'cleaver';
    if (/Saber|Sandreaver|Mirage|Nightfall|Scorpion/.test(n)) return 'saber';
    if (def && def.dmg >= 100) return 'great';
    return 'straight';
  }
  function setSword(def) {
    if (!def) return;
    mats.blade.color.setHex(def.col);
    /* the legendary blades carry a little light of their own, enough to bloom at night */
    const hot = def.dmg >= 60 ? Math.min(0.5, (def.dmg - 40) / 220) : 0;
    mats.blade.emissive.setHex(def.col).multiplyScalar(hot);
    sword.kind = bladeKindOf(def);
    for (const k in sword.blades) sword.blades[k].visible = k === sword.kind;
  }

  /* guns: barrel along -Z, up +Y, in the same units the old models used */
  const GUN_SCALE = { pistol: 0.74, biggame: 0.76 };
  const gunGeo = (kind) => G('gun:' + kind, (s) => {
    const C = COL;
    const B = (w, h, d, x, y, z, c, rx) => s.box(w, h, d, { x, y, z, c, rx: rx || 0 });
    /* a barrel or tube along Z, centred on z */
    const T = (r, len, x, y, z, c, seg, r1) => s.tube(r, r1 == null ? r : r1, len, seg || 8, { x, y, z: z + len / 2, c });
    const guard = (z, y) => { B(0.016, 0.012, 0.1, 0, y - 0.055, z, C.dark); B(0.016, 0.058, 0.012, 0, y - 0.03, z - 0.05, C.dark); B(0.012, 0.04, 0.012, 0, y - 0.022, z + 0.006, C.steel, -0.25); };
    const sights = (zr, zf, y) => { [-1, 1].forEach((k) => B(0.01, 0.018, 0.016, k * 0.016, y, zr, C.dark)); B(0.01, 0.022, 0.016, 0, y + 0.002, zf, C.dark); };
    if (kind === 'pistol') {
      B(0.072, 0.07, 0.36, 0, 0.055, -0.11, C.metal);
      B(0.064, 0.044, 0.27, 0, 0.004, -0.085, C.dark);
      T(0.019, 0.03, 0, 0.058, -0.3, C.steel, 8);
      [0.02, 0.035, 0.05].forEach((z) => B(0.076, 0.05, 0.006, 0, 0.06, z, C.dark));
      B(0.004, 0.03, 0.08, 0.037, 0.066, -0.12, C.dark);
      B(0.066, 0.23, 0.1, 0, -0.105, 0.06, C.dark, 0.24);
      [-1, 1].forEach((k) => B(0.008, 0.16, 0.075, k * 0.036, -0.1, 0.062, C.wood, 0.24));
      B(0.07, 0.022, 0.115, 0, -0.218, 0.088, C.metal, 0.24);
      B(0.018, 0.03, 0.02, 0, 0.085, 0.075, C.steel, -0.5);
      guard(-0.04, 0.0);
      sights(0.05, -0.27, 0.098);
    } else if (kind === 'shotgun') {
      B(0.092, 0.11, 0.3, 0, 0.02, -0.02, C.metal);
      T(0.036, 0.72, 0, 0.05, -0.5, C.dark, 10);
      T(0.03, 0.5, 0, -0.012, -0.4, C.metal, 8);
      s.tube(0.05, 0.05, 0.24, 8, { y: -0.012, z: -0.24, c: C.wood });
      [-0.27, -0.31, -0.35, -0.39, -0.43].forEach((z) => s.tube(0.052, 0.052, 0.012, 8, { y: -0.012, z: z + 0.006, c: C.woodDark }));
      s.tbox(0.08, 0.12, 0.07, 0.15, 0.36, { z: 0.13, y: -0.012, ry: PI, ty: -0.05, c: C.wood });
      B(0.074, 0.155, 0.03, 0, -0.062, 0.5, C.dark);
      B(0.07, 0.17, 0.09, 0, -0.1, 0.1, C.wood, 0.42);
      guard(0.0, 0.0);
      B(0.01, 0.016, 0.016, 0, 0.092, -0.84, C.brass);
      B(0.094, 0.03, 0.1, 0, 0.02, -0.02, C.dark);
    } else if (kind === 'ak47') {
      B(0.086, 0.11, 0.5, 0, 0.02, -0.08, C.metal);
      B(0.09, 0.02, 0.34, 0, 0.082, -0.02, C.dark);
      T(0.022, 0.5, 0, 0.04, -0.58, C.dark, 8);
      T(0.016, 0.3, 0, 0.085, -0.46, C.metal, 6);
      B(0.03, 0.05, 0.03, 0, 0.065, -0.6, C.metal);
      s.tube(0.046, 0.04, 0.3, 6, { y: 0.035, z: -0.33, c: C.wood, sy: 1.15 });
      B(0.078, 0.05, 0.28, 0, 0.085, -0.47, C.wood);
      s.tbox(0.07, 0.1, 0.06, 0.14, 0.34, { z: 0.17, y: -0.005, ry: PI, ty: -0.04, c: C.wood });
      B(0.064, 0.15, 0.03, 0, -0.044, 0.52, C.dark);
      B(0.062, 0.19, 0.08, 0, -0.12, 0.08, C.wood, 0.34);
      /* the curved magazine, in three leaning blocks */
      B(0.06, 0.12, 0.11, 0, -0.085, -0.15, C.dark, 0.18);
      B(0.06, 0.12, 0.105, 0, -0.175, -0.185, C.dark, 0.42);
      B(0.06, 0.1, 0.1, 0, -0.25, -0.235, C.dark, 0.68);
      guard(-0.03, 0.0);
      sights(0.03, -0.8, 0.105);
      B(0.012, 0.06, 0.014, 0, 0.075, -0.8, C.dark);
      T(0.027, 0.06, 0, 0.04, -0.86, C.metal, 8);
      B(0.02, 0.02, 0.06, 0.05, 0.04, -0.02, C.steel);
    } else if (kind === 'biggame') {
      B(0.11, 0.13, 0.34, 0, 0.02, 0.02, C.metal);
      [-0.04, 0.04].forEach((x) => { T(0.034, 0.86, x, 0.06, -0.58, C.dark, 10); T(0.04, 0.03, x, 0.06, -1.0, C.steel, 10); });
      B(0.03, 0.03, 0.8, 0, 0.09, -0.56, C.steel);
      s.tube(0.062, 0.05, 0.36, 6, { y: 0.012, z: -0.16, c: C.wood, sy: 0.8 });
      s.tbox(0.1, 0.13, 0.09, 0.17, 0.42, { z: 0.19, y: -0.01, ry: PI, ty: -0.05, c: C.wood });
      B(0.092, 0.18, 0.03, 0, -0.06, 0.62, C.woodDark);
      B(0.07, 0.19, 0.09, 0, -0.115, 0.13, C.wood, 0.36);
      T(0.042, 0.32, 0, 0.165, -0.1, C.dark, 10);
      T(0.052, 0.05, 0, 0.165, -0.285, C.dark, 10); T(0.05, 0.04, 0, 0.165, 0.08, C.dark, 10);
      s.cyl(0.044, 0.044, 0.006, 10, { y: 0.165, z: -0.312, rx: PI / 2, c: C.glass });
      [-0.18, -0.02].forEach((z) => B(0.03, 0.05, 0.03, 0, 0.125, z, C.brass));
      guard(0.03, 0.0);
      B(0.11, 0.02, 0.05, 0, 0.0, -0.99, C.brass);
    } else if (kind === 'frost') {
      B(0.1, 0.12, 0.44, 0, 0.02, -0.06, C.ice);
      T(0.03, 0.9, 0, 0.05, -0.62, C.ice2, 10);
      B(0.07, 0.05, 0.66, 0, 0.06, -0.5, C.ice);
      [-0.22, -0.38, -0.54, -0.7, -0.86].forEach((z) => T(0.05, 0.035, 0, 0.055, z, C.glow, 10));
      s.tbox(0.09, 0.12, 0.08, 0.15, 0.38, { z: 0.16, y: -0.005, ry: PI, ty: -0.045, c: C.ice2 });
      B(0.082, 0.16, 0.03, 0, -0.05, 0.55, C.ice);
      B(0.066, 0.18, 0.09, 0, -0.11, 0.07, C.ice2, 0.34);
      T(0.046, 0.3, 0, 0.15, -0.12, C.ice2, 10); T(0.054, 0.05, 0, 0.15, -0.29, C.ice, 10);
      s.cyl(0.046, 0.046, 0.006, 10, { y: 0.15, z: -0.318, rx: PI / 2, c: C.glow });
      [-0.2, -0.03].forEach((z) => B(0.03, 0.05, 0.03, 0, 0.11, z, C.ice));
      B(0.05, 0.13, 0.09, 0, -0.1, -0.16, C.glow, 0.12);
      guard(-0.03, 0.0);
      s.cone(0.05, 0.12, 6, { y: 0.05, z: -1.12, rx: -PI / 2, c: C.glow });
    } else if (kind === 'sandstorm') {
      B(0.13, 0.14, 0.52, 0, 0.02, -0.08, C.metal);
      B(0.134, 0.03, 0.3, 0, 0.1, -0.06, C.dark);
      T(0.036, 0.6, 0, 0.05, -0.62, C.dark, 10);
      s.tube(0.056, 0.056, 0.34, 8, { y: 0.05, z: -0.34, c: C.brass2 });
      [-0.4, -0.46, -0.52, -0.58, -0.64].forEach((z) => s.tube(0.059, 0.059, 0.02, 8, { y: 0.05, z: z + 0.01, c: C.dark }));
      T(0.05, 0.08, 0, 0.05, -0.94, C.metal, 8);
      s.tbox(0.09, 0.13, 0.08, 0.16, 0.36, { z: 0.18, y: -0.005, ry: PI, ty: -0.045, c: C.wood });
      B(0.082, 0.17, 0.03, 0, -0.052, 0.55, C.dark);
      B(0.07, 0.19, 0.09, 0, -0.115, 0.1, C.wood, 0.34);
      s.cyl(0.17, 0.17, 0.12, 14, { y: -0.17, z: -0.14, rz: PI / 2, c: C.drum });
      s.cyl(0.1, 0.1, 0.128, 10, { y: -0.17, z: -0.14, rz: PI / 2, c: C.brass2 });
      s.cyl(0.03, 0.03, 0.134, 8, { y: -0.17, z: -0.14, rz: PI / 2, c: C.dark });
      B(0.1, 0.08, 0.1, 0, -0.06, -0.14, C.dark);
      /* bipod folded under the barrel */
      [-1, 1].forEach((k) => B(0.014, 0.014, 0.3, k * 0.03, -0.005, -0.72, C.steel));
      guard(-0.02, 0.0);
      sights(0.04, -0.9, 0.125);
      B(0.03, 0.03, 0.08, 0.075, 0.05, 0.0, C.steel);
    } else if (kind === 'rpg') {
      T(0.085, 1.26, 0, 0.03, -0.34, C.olive, 12);
      T(0.1, 0.14, 0, 0.03, 0.2, C.oliveDark, 12);
      T(0.1, 0.1, 0, 0.03, -0.9, C.oliveDark, 12);
      s.tube(0.1, 0.14, 0.14, 12, { y: 0.03, z: 0.43, ry: PI, c: C.oliveDark });
      s.tube(0.094, 0.094, 0.4, 10, { y: 0.03, z: -0.02, c: C.wood });
      B(0.062, 0.19, 0.08, 0, -0.13, 0.04, C.wood, 0.3);
      B(0.062, 0.17, 0.08, 0, -0.13, -0.3, C.wood, 0.12);
      guard(-0.02, -0.04);
      B(0.03, 0.1, 0.03, 0.07, 0.13, -0.16, C.dark); T(0.034, 0.2, 0.07, 0.18, -0.18, C.dark, 8);
      B(0.016, 0.07, 0.016, 0, 0.14, -0.86, C.dark);
      /* the rocket in the muzzle: body, warhead, fins */
      T(0.075, 0.3, 0, 0.03, -1.1, C.rocket, 10);
      s.tube(0.11, 0.075, 0.16, 10, { y: 0.03, z: -1.25, c: C.red });
      s.cone(0.11, 0.22, 10, { y: 0.03, z: -1.52, rx: -PI / 2, c: C.red });
      s.tube(0.075, 0.11, 0.06, 10, { y: 0.03, z: -1.19, c: C.rocket });
    } else {
      /* rifle: bolt action, scope, walnut stock running under the barrel */
      B(0.08, 0.1, 0.42, 0, 0.022, -0.1, C.metal);
      T(0.024, 0.66, 0, 0.045, -0.62, C.dark, 8);
      T(0.03, 0.04, 0, 0.045, -0.97, C.metal, 8);
      s.tube(0.052, 0.04, 0.5, 6, { y: 0.0, z: -0.12, c: C.wood, sy: 0.8 });
      s.tbox(0.076, 0.11, 0.07, 0.15, 0.4, { z: 0.11, y: -0.005, ry: PI, ty: -0.045, c: C.wood });
      B(0.072, 0.16, 0.03, 0, -0.05, 0.52, C.woodDark);
      B(0.064, 0.17, 0.085, 0, -0.105, 0.05, C.wood, 0.4);
      T(0.04, 0.3, 0, 0.135, -0.1, C.dark, 10);
      T(0.05, 0.06, 0, 0.135, -0.29, C.dark, 10); T(0.047, 0.04, 0, 0.135, 0.07, C.dark, 10);
      s.cyl(0.042, 0.042, 0.006, 10, { y: 0.135, z: -0.322, rx: PI / 2, c: C.glass });
      [-0.19, -0.02].forEach((z) => B(0.026, 0.04, 0.03, 0, 0.097, z, C.steel));
      B(0.014, 0.014, 0.07, 0.06, 0.05, 0.04, C.steel, 0); s.sph(0.016, 6, 4, { x: 0.09, y: 0.03, z: 0.06, c: C.steel });
      B(0.05, 0.1, 0.07, 0, -0.07, -0.13, C.dark);
      guard(-0.03, 0.0);
      B(0.01, 0.02, 0.014, 0, 0.078, -0.92, C.dark);
    }
    return s;
  });
  /* where the muzzle is, where the right hand closes round the grip and where
     the left hand takes the weight, all in model units */
  const GUN_FIT = {
    pistol: { muzzle: [0, 0.058, -0.36], grip: [0, -0.1, 0.06], rake: 0.24, left: null },
    shotgun: { muzzle: [0, 0.05, -0.9], grip: [0, -0.1, 0.1], rake: 0.42, left: [0, -0.07, -0.36] },
    rifle: { muzzle: [0, 0.045, -1.02], grip: [0, -0.105, 0.05], rake: 0.4, left: [0, -0.05, -0.42] },
    ak47: { muzzle: [0, 0.04, -0.93], grip: [0, -0.12, 0.08], rake: 0.34, left: [0, -0.02, -0.46] },
    biggame: { muzzle: [0, 0.06, -1.06], grip: [0, -0.115, 0.13], rake: 0.36, left: [0, -0.045, -0.36] },
    frost: { muzzle: [0, 0.05, -1.2], grip: [0, -0.11, 0.07], rake: 0.34, left: [0, -0.01, -0.5] },
    sandstorm: { muzzle: [0, 0.05, -1.02], grip: [0, -0.115, 0.1], rake: 0.34, left: [0, -0.02, -0.5] },
    rpg: { muzzle: [0, 0.03, -1.66], grip: [0, -0.13, 0.04], rake: 0.3, left: [0, -0.13, -0.3], leftGrip: true },
  };
  const gunModels = [], gunFlashes = [], gunKinds = [];
  function buildGuns(holder, kinds) {
    kinds.forEach((kind) => {
      const g = new THREE.Group();
      const body = new THREE.Mesh(gunGeo(kind), mats.gun); body.receiveShadow = true; g.add(body);
      const fit = GUN_FIT[kind] || GUN_FIT.rifle;
      const fmat = new THREE.MeshBasicMaterial({ color: 0xffdf7a, transparent: true, opacity: 0.95, depthWrite: false, side: THREE.DoubleSide });
      const flash = new THREE.Group();
      const fs = kind === 'biggame' || kind === 'rpg' ? 0.42 : 0.3;
      const p1 = new THREE.Mesh(new THREE.PlaneGeometry(fs, fs), fmat); flash.add(p1);
      const p2 = p1.clone(); p2.rotation.z = PI / 4; flash.add(p2);
      flash.add(new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), new THREE.MeshBasicMaterial({ color: 0xfff6c9 })));
      flash.position.set(fit.muzzle[0], fit.muzzle[1], fit.muzzle[2] - 0.04);
      flash.visible = false; g.add(flash);
      g.userData.flash = flash; g.userData.kind = kind;
      g.scale.setScalar(GUN_SCALE[kind] || 0.66);
      g.visible = false;
      holder.add(g);
      gunModels.push(g); gunFlashes.push(flash); gunKinds.push(kind);
    });
  }

  /* fishing rod along -Z: cork handle round the origin, reel under the rod just ahead of the hand */
  const rodTip = new THREE.Object3D();
  const rodCrank = new THREE.Group();
  const rodGeo = () => G('rod', (s) => {
    const C = COL;
    s.tube(0.021, 0.019, 0.3, 8, { z: 0.14, c: C.cork });
    [0.1, 0.04, -0.02, -0.08, -0.14].forEach((z) => s.tube(0.0215, 0.0215, 0.006, 8, { z, c: C.corkDark }));
    s.tube(0.024, 0.02, 0.03, 8, { z: 0.17, c: C.dark });
    s.tube(0.019, 0.019, 0.11, 8, { z: -0.16, c: C.dark });
    [-0.165, -0.262].forEach((z) => s.tube(0.022, 0.022, 0.014, 8, { z, c: C.chrome }));
    /* the blank: three runs, each a touch more bowed, like a loaded rod */
    let y = 0, z = -0.27, a = 0;
    [[0.011, 0.008, 0.42], [0.008, 0.0055, 0.4], [0.0055, 0.003, 0.36]].forEach((b) => {
      s.tube(b[0], b[1], b[2], 6, { y, z, rx: a, c: C.graphite });
      y += Math.sin(a) * b[2]; z -= Math.cos(a) * b[2]; a += 0.035;
    });
    /* line guides hang under the blank, largest nearest the reel */
    [[-0.44, 0.02], [-0.66, 0.016], [-0.86, 0.013], [-1.04, 0.011], [-1.2, 0.009], [-1.36, 0.008]].forEach((gd, i) => {
      const gy = i < 2 ? 0 : i < 4 ? 0.012 : 0.03 + (i - 4) * 0.012;
      s.torus(gd[1], 0.003, 4, 8, PI * 2, { y: gy - gd[1] - 0.008, z: gd[0], c: C.chrome });
      s.box(0.004, 0.012, 0.004, { y: gy - 0.008, z: gd[0], c: C.chrome });
    });
    /* spinning reel: foot, stem, body, spool with line, bail wire */
    s.box(0.014, 0.008, 0.07, { y: -0.022, z: -0.21, c: C.chrome });
    s.box(0.012, 0.05, 0.02, { y: -0.048, z: -0.21, c: C.dark });
    s.box(0.04, 0.05, 0.06, { y: -0.092, z: -0.2, c: C.dark });
    s.tube(0.034, 0.034, 0.04, 10, { y: -0.092, z: -0.235, c: C.white });
    s.tube(0.038, 0.038, 0.008, 10, { y: -0.092, z: -0.232, c: C.chrome });
    s.tube(0.038, 0.03, 0.012, 10, { y: -0.092, z: -0.275, c: C.chrome });
    s.torus(0.045, 0.003, 4, 10, PI, { y: -0.092, z: -0.255, ry: PI / 2, c: C.chrome });
    /* the line runs from the spool up through the guides to the tip */
    s.box(0.002, 0.002, 0.2, { y: -0.03, z: -0.36, rx: -0.42, c: C.white });
    s.box(0.002, 0.002, 0.92, { y: 0.012, z: -0.9, rx: 0.032, c: C.white });
    return s;
  });
  const crankGeo = () => G('crank', (s) => {
    s.tube(0.006, 0.006, 0.03, 6, { ry: PI / 2, c: COL.chrome });
    s.box(0.006, 0.05, 0.012, { x: -0.03, y: -0.02, c: COL.chrome });
    s.tube(0.011, 0.011, 0.03, 6, { x: -0.03, y: -0.045, ry: PI / 2, c: COL.dark });
    return s;
  });
  const rod = { group: new THREE.Group() };
  function buildRod() {
    const m = new THREE.Mesh(rodGeo(), mats.paint); m.receiveShadow = true; rod.group.add(m);
    rodCrank.position.set(-0.02, -0.092, -0.2);
    const c = new THREE.Mesh(crankGeo(), mats.paint); c.receiveShadow = true; rodCrank.add(c);
    rod.group.add(rodCrank);
    rodTip.position.set(0, 0.066, -1.444);
    rod.group.add(rodTip);
  }

  /* ---------- placement ---------- */
  const slots = {};
  const _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
  const _e = new THREE.Euler(), _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _one = new THREE.Vector3(1, 1, 1);
  const _tp = new THREE.Vector3(), _tq = new THREE.Quaternion(), _twq = new THREE.Quaternion();

  /* All the numbers that decide how the arms sit. Positions are in the slot's
     frame (which is the game's root frame), rotations are XYZ Euler angles. */
  const T = {
    idle: { pos: [-0.045, 0.045, 0.085], rot: [0.57, -0.2, -0.42], wrist: [-0.1, 0, 0] },
    punch: { pos: [0.0, 0.0, 0.0], rot: [0.1, 0.02, -0.3], wrist: [0.02, 0, 0] },
    /* how the blade sits in its root, then how the hilt sits in the closed hand */
    swordSlot: { pos: [0.0, 0.02, 0.0], rot: [0.92, 0.34, -0.5] },
    swordGrip: { at: [0.004, -0.027, -0.068], rot: [0, PI / 2 - 0.5, 0], wrist: [0, 0, 0] },
    swordLeft: { pos: [-0.045, 0.045, 0.085], rot: [0.57, -0.2, -0.42], wrist: [-0.1, 0, 0] },
    rodSlot: { pos: [0, 0, 0], rot: [0.12, 0, 0] },
    rodGrip: { at: [0.004, -0.027, -0.068], rot: [0, PI / 2 - 0.42, 0], wrist: [0, 0, 0] },
    rodLeft: { pos: [-0.075, -0.115, -0.2], rot: [-0.5, -1.25, -1.9], wrist: [0, 0, 0] },
    gunGrip: { at: [0.004, -0.03, -0.066], wrist: [0, 0.2, 0] },
    gunLeft: { rot: [1.2, -1.15, 2.9], wrist: [0.25, 0, 0], off: [-0.03, -0.035, 0.02] },
    palm: { pos: [-0.02, -0.03, 0.06], rot: [0.32, 0.5, 2.75], wrist: [0.3, 0, 0] },
    palmLeft: { pos: [0.06, -0.03, 0.04], rot: [0.5, 0.25, -1.35], wrist: [-0.2, 0, 0] },
    hug: { rot: [0.75, 0.75, -2.1], wrist: [-0.3, 0, 0] },
    over: { rot: [1.9, 0.3, 2.6], wrist: [1.15, 0, 0] },
    ride: { pos: [0.13, -0.36, -0.5], rot: [0.55, 0.45, -1.3], wrist: [-0.3, 0, 0] },
  };

  function attach(roots, gunIds) {
    for (const k in roots) {
      if (!roots[k] || slots[k]) continue;
      const s = new THREE.Group();
      roots[k].add(s);
      slots[k] = s;
      if (k === 'sword') { buildSword(); s.add(sword.group); s.position.fromArray(T.swordSlot.pos); s.rotation.fromArray(T.swordSlot.rot); }
      if (k === 'rod') { buildRod(); s.add(rod.group); s.position.fromArray(T.rodSlot.pos); s.rotation.fromArray(T.rodSlot.rot); }
      if (k === 'gun') {
        /* the root is scaled for the old models; work in camera units inside it */
        s.scale.setScalar(1 / (roots[k].scale.x || 1));
        buildGuns(s, gunIds || Object.keys(GUN_FIT));
      }
    }
    if (!R.slot && slots.fist) { slots.fist.add(R.root); R.slot = 'fist'; }
    if (!L.slot && slots.fistLeft) { slots.fistLeft.add(L.root); L.slot = 'fistLeft'; }
  }

  /* the rig transform that puts a tool, modelled at `toolAt` in the slot, into
     a hand whose grip centre is g.at and whose grip frame is g.rot */
  function gripInto(toolAt, toolRot, g, gc, outP, outQ, outW) {
    /* wrist-from-tool: W * T(at) * R(rot) * T(-gc) ; slot-from-tool: T(toolAt) R(toolRot) */
    _e.set(g.wrist[0], g.wrist[1], g.wrist[2]); outW.setFromEuler(_e);
    _e.set(g.rot[0], g.rot[1], g.rot[2]); _q.setFromEuler(_e);
    _v.set(-gc[0], -gc[1], -gc[2]).applyQuaternion(_q); _v.x += g.at[0]; _v.y += g.at[1]; _v.z += g.at[2];
    _m.compose(_v, _q, _one);
    _m2.makeRotationFromQuaternion(outW); _m.premultiply(_m2);
    _m.invert();
    _e.set(toolRot[0], toolRot[1], toolRot[2]); _q2.setFromEuler(_e);
    _v2.set(toolAt[0], toolAt[1], toolAt[2]);
    _m2.compose(_v2, _q2, _one); _m2.multiply(_m);
    _m2.decompose(outP, outQ, _v);
  }
  const ZERO = [0, 0, 0];
  const _gunGrip = { at: T.gunGrip.at, rot: [0, 0, 0], wrist: T.gunGrip.wrist };

  function target(rig, slot, pos, rot, wrist, pose) {
    rig.tslot = slot; rig.tpose = pose;
    _tp.set(pos[0], pos[1], pos[2]);
    _e.set(rot[0], rot[1], rot[2]); _tq.setFromEuler(_e);
    _e.set(wrist[0], wrist[1], wrist[2]); _twq.setFromEuler(_e);
    if (rig.side < 0) mirrorTarget();
  }
  /* the left arm takes the right arm's numbers, reflected in the YZ plane */
  function mirrorTarget() {
    _tp.x = -_tp.x; _tq.y = -_tq.y; _tq.z = -_tq.z; _twq.y = -_twq.y; _twq.z = -_twq.z;
  }
  function commit(rig, dt, snap) {
    const slot = slots[rig.tslot];
    if (!slot) return;
    if (rig.slot !== rig.tslot || rig.fresh) { slot.add(rig.root); rig.slot = rig.tslot; snap = true; rig.fresh = false; }
    const k = snap ? 1 : Math.min(1, dt * 16);
    rig.pos.lerp(_tp, k); rig.quat.slerp(_tq, k); rig.wq.slerp(_twq, k);
    rig.root.position.copy(rig.pos); rig.root.quaternion.copy(rig.quat); rig.wrist.quaternion.copy(rig.wq);
    const kf = Math.min(1, dt * 20), c = rig.cur, t = rig.tgt, p = rig.tpose;
    for (let i = 0; i < NP; i++) { t[i] = p[i]; }
    if (rig.mix > 0 && rig.poseB) { const b = rig.poseB, w = rig.mix; for (let i = 0; i < NP; i++) t[i] += (b[i] - t[i]) * w; }
    for (let i = 0; i < NP; i++) c[i] += (t[i] - c[i]) * kf;
    applyFingers(rig);
  }
  const _a3 = [0, 0, 0], _b3 = [0, 0, 0], _c3 = [0, 0, 0];
  const mix3 = (out, a, b, w) => { out[0] = a[0] + (b[0] - a[0]) * w; out[1] = a[1] + (b[1] - a[1]) * w; out[2] = a[2] + (b[2] - a[2]) * w; return out; };

  let lastMode = '', lastGun = -1, crankA = 0;

  /* state: { mode, punch, weapon, reel, hold:{hx,hy,hz,cx,cy,cz} }
       mode   'idle' | 'sword' | 'gun' | 'rod' | 'palm' | 'hug' | 'over' | 'ride'
       punch  0..1, the punch/slash swing
       weapon index into the gun list given to attach()
       reel   true while the line is out (the left hand works the crank)
       hold   half-size and centre of the carried thing, in the carry root's frame */
  function update(dt, s) {
    const mode = s.mode || 'idle', pk = s.punch || 0;
    const snap = mode !== lastMode || (mode === 'gun' && s.weapon !== lastGun);
    lastMode = mode; lastGun = s.weapon;
    R.mix = L.mix = 0;
    if (mode === 'gun') {
      const i = s.weapon | 0, kind = gunKinds[i] || 'rifle', fit = GUN_FIT[kind] || GUN_FIT.rifle, sc = GUN_SCALE[kind] || 0.66;
      /* the gun stays at the slot origin; the trigger hand is fitted to its grip */
      _gunGrip.rot[0] = 0; _gunGrip.rot[1] = 0; _gunGrip.rot[2] = PI / 2;
      _a3[0] = fit.grip[0] * sc; _a3[1] = fit.grip[1] * sc; _a3[2] = fit.grip[2] * sc;
      R.tslot = 'gun'; R.tpose = POSE.trigger;
      /* rake: the grip leans back, so the hand leans with it */
      _gunGrip.rot[0] = 0;
      gripInto(ZERO, ZERO, _gunGrip, _a3, _tp, _tq, _twq);
      commit(R, dt, snap);
      if (fit.left) {
        const gl = T.gunLeft;
        _b3[0] = fit.left[0] * sc + gl.off[0]; _b3[1] = fit.left[1] * sc + gl.off[1]; _b3[2] = fit.left[2] * sc + gl.off[2];
        target(L, 'gun', _b3, gl.rot, gl.wrist, fit.leftGrip ? POSE.grip : POSE.hold);
        /* target() mirrors for the left arm; these numbers are already the left hand's own */
        mirrorTarget();
        commit(L, dt, snap);
      } else {
        /* a pistol is steadied by the off hand cupped under the grip */
        _b3[0] = -0.035; _b3[1] = -0.13; _b3[2] = 0.075;
        _c3[0] = 0.75; _c3[1] = -0.9; _c3[2] = 2.2;
        target(L, 'gun', _b3, _c3, ZERO, POSE.hold); mirrorTarget();
        commit(L, dt, snap);
      }
    } else if (mode === 'sword') {
      R.tslot = 'sword'; R.tpose = POSE.grip;
      gripInto(ZERO, ZERO, T.swordGrip, ZERO, _tp, _tq, _twq);
      commit(R, dt, snap);
      const w = Math.min(1, pk * 2.2);
      target(L, 'fistLeft', mix3(_a3, T.swordLeft.pos, T.punch.pos, w * 0.4), mix3(_b3, T.swordLeft.rot, T.punch.rot, w * 0.4), T.swordLeft.wrist, POSE.relaxed);
      L.poseB = POSE.fist; L.mix = w * 0.7;
      commit(L, dt, snap);
    } else if (mode === 'rod') {
      R.tslot = 'rod'; R.tpose = POSE.grip;
      gripInto(ZERO, ZERO, T.rodGrip, ZERO, _tp, _tq, _twq);
      commit(R, dt, snap);
      if (s.reel) crankA -= dt * 9;
      rodCrank.rotation.x = crankA;
      const cy = Math.cos(crankA) * 0.045, cz = Math.sin(crankA) * 0.045;
      _a3[0] = T.rodLeft.pos[0]; _a3[1] = T.rodLeft.pos[1] - (s.reel ? cy - 0.045 : 0); _a3[2] = T.rodLeft.pos[2] - (s.reel ? cz : 0);
      target(L, 'rod', _a3, T.rodLeft.rot, T.rodLeft.wrist, POSE.hold); mirrorTarget();
      commit(L, dt, snap);
    } else if (mode === 'palm') {
      target(R, 'hand', T.palm.pos, T.palm.rot, T.palm.wrist, POSE.cup);
      commit(R, dt, snap);
      target(L, 'fistLeft', T.palmLeft.pos, T.palmLeft.rot, T.palmLeft.wrist, POSE.relaxed);
      commit(L, dt, snap);
    } else if (mode === 'hug' || mode === 'over') {
      const h = s.hold || HOLD0, o = mode === 'over' ? T.over : T.hug;
      if (mode === 'over') {
        _a3[0] = Math.min(Math.max(h.hx * 0.62, 0.2), 0.42); _a3[1] = h.cy - h.hy - 0.03; _a3[2] = Math.min(-0.5, h.cz + Math.min(h.hz, 0.5) * 0.3);
      } else {
        _a3[0] = Math.min(h.hx + 0.012, 0.72); _a3[1] = h.cy - h.hy * 0.3; _a3[2] = h.cz + Math.min(h.hz * 0.35, 0.1);
      }
      target(R, 'carry', _a3, o.rot, o.wrist, mode === 'over' ? POSE.flat : POSE.cup);
      commit(R, dt, snap);
      target(L, 'carry', _a3, o.rot, o.wrist, mode === 'over' ? POSE.flat : POSE.cup);
      commit(L, dt, snap);
    } else if (mode === 'ride') {
      target(R, 'carry', T.ride.pos, T.ride.rot, T.ride.wrist, POSE.grip);
      commit(R, dt, snap);
      target(L, 'carry', T.ride.pos, T.ride.rot, T.ride.wrist, POSE.grip);
      commit(L, dt, snap);
    } else {
      /* empty hands: relaxed and a little open, closing as the punch starts */
      const w = Math.min(1, pk * 2.6), e = w * w * (3 - 2 * w);
      target(R, 'fist', mix3(_a3, T.idle.pos, T.punch.pos, e), mix3(_b3, T.idle.rot, T.punch.rot, e), mix3(_c3, T.idle.wrist, T.punch.wrist, e), POSE.relaxed);
      R.poseB = POSE.fist; R.mix = e;
      commit(R, dt, snap);
      target(L, 'fistLeft', mix3(_a3, T.idle.pos, T.punch.pos, e), mix3(_b3, T.idle.rot, T.punch.rot, e), mix3(_c3, T.idle.wrist, T.punch.wrist, e), POSE.relaxed);
      L.poseB = POSE.fist; L.mix = e;
      commit(L, dt, snap);
    }
  }
  const HOLD0 = { hx: 0.3, hy: 0.3, hz: 0.3, cx: 0, cy: -0.3, cz: -0.9 };

  /* colours from the customise panel; `map` covers the sleeve (the unknown look) */
  function setLook(look) {
    if (look.skin != null) mats.skin.color.setHex(look.skin);
    if (look.sleeve != null) mats.sleeve.color.setHex(look.sleeve);
    if (look.cuff != null) mats.cuff.color.setHex(look.cuff);
    const map = look.map || null;
    /* the printed cloth is darker than white: lift it back to the chosen colour */
    if (map) mats.sleeve.color.setRGB(Math.min(1, mats.sleeve.color.r * 1.45), Math.min(1, mats.sleeve.color.g * 1.45), Math.min(1, mats.sleeve.color.b * 1.45));
    if (mats.sleeve.map !== map) { mats.sleeve.map = map; mats.sleeve.needsUpdate = true; }
  }

  /* The same tools for the third-person body. sword and rod hang in the right
     hand, guns sit in the chest's frame so the aim stays steady; show() makes
     one of them visible and says which pose it needs and where the hands go. */
  function createHeld(handJoint, chestJoint, rise = 0) { /* rise: how much higher than .455 the shoulders sit */
    const mesh = (geo, mat, parent) => { const m = new THREE.Mesh(geo, mat); m.castShadow = m.receiveShadow = true; parent.add(m); return m; };
    const inHand = (rx) => { const g = new THREE.Group(); g.position.set(0.018, -0.088, 0.006); g.rotation.set(rx, PI, 0); g.visible = false; handJoint.add(g); return g; };
    const sw = inHand(0.35), blade = mesh(bladeGeo('straight'), mats.blade, sw); mesh(hiltGeo(), mats.paint, sw);
    const rd = inHand(0.95); mesh(rodGeo(), mats.paint, rd);
    const tip = new THREE.Object3D(); tip.position.copy(rodTip.position); rd.add(tip);
    const gn = new THREE.Group(); gn.visible = false; chestJoint.add(gn);
    let gunMesh = null, gunAt = -1;
    const held = { tool: '', grip: [0, 0, 0], support: [0, 0, 0], tip, show };
    const place = (out, p, sc, back) => { _v.set(p[0] * sc, p[1] * sc, p[2] * sc + back).applyEuler(gn.rotation).add(gn.position); out[0] = _v.x; out[1] = _v.y; out[2] = _v.z; };
    function show(kind, weapon) {
      sw.visible = kind === 'sword'; rd.visible = kind === 'rod'; gn.visible = kind === 'gun';
      if (kind === 'sword' && blade.geometry !== bladeGeo(sword.kind)) blade.geometry = bladeGeo(sword.kind);
      if (kind !== 'gun') { held.tool = kind || ''; return held; }
      const id = gunKinds[weapon] || 'rifle';
      held.tool = id === 'pistol' ? 'pistol' : 'long';
      if (gunAt !== weapon) {
        gunAt = weapon;
        const fit = GUN_FIT[id] || GUN_FIT.rifle, sc = GUN_SCALE[id] || 0.66;
        if (!gunMesh) gunMesh = mesh(gunGeo(id), mats.gun, gn); else gunMesh.geometry = gunGeo(id);
        gunMesh.scale.setScalar(sc);
        /* long guns: stock in the right shoulder, the body turned side on */
        if (id === 'pistol') { gn.position.set(-0.03, 0.47 + rise, 0.5); gn.rotation.set(0, PI, 0); }
        else { gn.position.set(-0.13 - rise * 0.6, (id === 'rpg' ? 0.6 : 0.46) + rise, id === 'rpg' ? 0.3 : 0.44); gn.rotation.set(0, PI + 0.42, 0); }
        place(held.grip, fit.grip, sc, 0.075);
        if (fit.left) place(held.support, fit.left, sc, 0.06); else { place(held.support, fit.grip, sc, 0.07); held.support[0] += 0.045; held.support[1] -= 0.02; }
        held.support[1] -= fit.left && !fit.leftGrip ? 0.035 : 0;
      }
      return held;
    }
    return held;
  }

  return { createHeld, attach, update, setLook, setSword, applyFingers, mats, hands: { R, L }, gunModels, gunFlashes, gunKinds, rodTip, sword, rod, slots, T, POSE, GUN_FIT, GUN_SCALE };
}
