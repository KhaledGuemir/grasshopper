/* Creature motion layer: turns "where it is, which way it faces and what it is
 * doing" into a pose.
 *
 *   const motion = createCreatureMotion({ viewer: P, makeGroup: () => new THREE.Group() });
 *   motion.animate(entity, 'horse', dt, t);      // once per frame per entity
 *
 * The pose depends only on things a network guest also has:
 *   - the root group's position and heading from one frame to the next
 *     (speed, turn rate and acceleration are measured here, never passed in),
 *   - entity.state (a short string such as 'walk', 'graze', 'sleep', 'stalk'),
 *   - the kind of creature (the profile key),
 *   - entity.held / entity.dead / entity.knock when they exist,
 *   - where the local viewer stands (for head-look and level of detail).
 * Nothing here reads AI fields, so the same call animates an animal whose
 * brain runs on another machine.
 *
 * How a creature is rigged: builders hand over a root group whose userData
 * names the animated joints (legs, head, tail, neck, arms, ears, eyes, segs,
 * jaw, ...). On first use everything under the root is moved into one inner
 * group, userData.rig. Body bob, pitch, lean, breathing, sitting and lying
 * down are applied to the rig, so the root transform stays exactly what the
 * AI and the network wrote.
 *
 * Everything in the per-frame path is allocation-free: springs live in one
 * Float32Array per entity, and temporaries are module-level.
 */

const PI = Math.PI;
const TAU = PI * 2;

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, k) => a + (b - a) * k;
export const frac = (x) => x - Math.floor(x);
export function angDiff(a, b) {
  let d = (b - a) % TAU;
  if (d > PI) d -= TAU;
  if (d < -PI) d += TAU;
  return d;
}

/* A damped spring on s[i] (value) and s[i + 1] (velocity). w is the natural
   frequency in rad/s; z the damping ratio (1 = critical, below 1 overshoots).
   Semi-implicit Euler with explicit damping is only stable up to about
   w * dt = 0.83, so a stiff spring is softened on slow frames instead of
   blowing up (a chicken's head at 25 fps used to spin until it was NaN). */
export function spring(s, i, target, w, dt, z) {
  const zz = z == null ? 1 : z;
  if (w * dt > 0.8) w = 0.8 / dt;
  const v = s[i + 1] + (w * w * (target - s[i]) - 2 * zz * w * s[i + 1]) * dt;
  s[i + 1] = v;
  s[i] += v * dt;
  return s[i];
}

/* ---------- gaits ----------
   A gait is the order in which feet land. `off` is each leg's phase offset in
   the stride, in builder order [front-left, front-right, hind-left,
   hind-right]; `duty` is the share of the stride a foot spends on the ground.
   `hopA/hopC/hopN` describe the airborne part of the stride (height in leg
   lengths, phase of the peak, peaks per stride) and `pitA/pitC` the rocking
   of the spine (radians, phase of nose-down). */
export const GAITS = {
  /* four-beat lateral walk: hind foot, then the front foot on the same side */
  walk: { beats: 4, off: [0.25, 0.75, 0.0, 0.5], duty: 0.64, hopA: 0, hopC: 0, hopN: 1, pitA: 0.012, pitC: 0.2, pitN: 2 },
  /* elephants never leave the ground: a slow, flat-backed amble */
  amble: { beats: 4, off: [0.22, 0.72, 0.0, 0.5], duty: 0.7, hopA: 0, hopC: 0, hopN: 1, pitA: 0.008, pitC: 0.2, pitN: 2 },
  /* camels pace: both legs of one side swing together, so the body rolls */
  pace: { beats: 2, off: [0.06, 0.56, 0.0, 0.5], duty: 0.6, hopA: 0, hopC: 0, hopN: 1, pitA: 0.01, pitC: 0.2, pitN: 2, rollA: 0.05 },
  /* two-beat diagonal trot with a small bounce on each beat */
  trot: { beats: 2, off: [0.0, 0.5, 0.5, 0.0], duty: 0.42, hopA: 0.045, hopC: 0.46, hopN: 2, pitA: 0.01, pitC: 0.1, pitN: 2 },
  /* transverse gallop of horses, cattle and antelope: hinds, then fronts, then air */
  canter: { beats: 3, off: [0.42, 0.56, 0.0, 0.14], duty: 0.3, hopA: 0.11, hopC: 0.93, hopN: 1, pitA: 0.085, pitC: 0.64, pitN: 1 },
  /* bounding gallop of dogs, cats and deer: the spine folds and stretches */
  bound: { beats: 2, off: [0.52, 0.44, 0.0, 0.08], duty: 0.26, hopA: 0.16, hopC: 0.9, hopN: 1, pitA: 0.13, pitC: 0.6, pitN: 1 },
  /* rabbit hop: both hind feet push, the fronts land first */
  hop: { beats: 1, off: [0.6, 0.66, 0.0, 0.03], duty: 0.3, hopA: 0.75, hopC: 0.47, hopN: 1, pitA: 0.3, pitC: 0.75, pitN: 1 },
  /* sprawling reptile walk: diagonal pairs, feet down most of the time */
  sprawl: { beats: 2, off: [0.0, 0.5, 0.5, 0.0], duty: 0.55, hopA: 0, hopC: 0, hopN: 1, pitA: 0, pitC: 0, pitN: 1 },
};

/* One leg at phase p (0..1) of its own cycle. Fills LEG with the hip angle
   (negative = reaching forward), how high the foot is lifted (0..1) and how
   much weight the leg carries (0 at touch-down and lift-off, 1 mid-stance). */
const LEG = { a: 0, lift: 0, w: 0 };
export function legCycle(p, duty, amp, out) {
  const o = out || LEG;
  if (p < duty) {
    const q = p / duty;
    o.a = amp * (2 * q - 1);
    o.lift = 0;
    o.w = Math.sin(PI * q);
  } else {
    const q = (p - duty) / (1 - duty);
    o.a = amp * Math.cos(PI * q);
    o.lift = Math.sin(PI * q);
    o.w = 0;
  }
  return o;
}

/* Stride frequency (Hz) at which a planted foot does not slide: during its
   stance the foot sweeps 2 * leg * sin(amp) of ground while the body covers
   speed * duty / freq. */
export function strideFreq(speed, leg, amp, duty) {
  const reach = 2 * leg * Math.sin(Math.max(0.08, amp));
  return (speed * duty) / Math.max(1e-4, reach);
}

/* shortest way round the stride from one phase offset to another */
function lerpPhase(a, b, k) {
  let d = b - a;
  if (d > 0.5) d -= 1;
  else if (d < -0.5) d += 1;
  return a + d * k;
}

/* ---------- profiles ----------
   leg     hip height in model units (root scale is applied separately)
   gaits   slowest to fastest; `at` are the speeds (model units/s) where the
           next gait takes over; `amps` the hip swing of each gait in radians
   vw      a comfortable walking speed, below it the stride shortens
   tail    'hang' (cow, horse), 'back' (cat, dog), 'stub' or null
   neckG / headG  neck and head pitch when grazing (radians, + is down)
   dropY / dropZ  for animals without a neck joint: how far the head slides
           down the chest when grazing
   lookR   how close the viewer must be before the animal watches them */
const QUAD = {
  rig: 'quad', leg: 0.6, gaits: ['walk', 'trot'], at: [3], amps: [0.4, 0.55], vw: 1, fmax: 3.2, lift: 0.1,
  lean: 0.03, accPitch: 0.012, tail: 'hang', tailW: 6, tailRun: 0.5, headW: 9, neckG: 0, headG: 0.8, dropY: 0, dropZ: 0,
  lookR: 8, lookYaw: 1.1, lieDrop: 0.8, foldF: -1.45, foldH: -1.3, sitPitch: 0.5, rear: 0.45, paw: 0, periscope: 0,
  breath: 0.012, nod: 0.05, vmax: 16, wag: 0, flag: 0, crouch: 0.26, mass: 0,
};
const mk = (o) => Object.assign({}, QUAD, o);
export const PROFILES = {
  cow: mk({ mass: 0.7, leg: 1.0, gaits: ['walk', 'canter'], at: [2.4], amps: [0.36, 0.6], vw: 1.0, fmax: 2.6, headG: 0.8, dropY: -0.62, dropZ: 0.16, lookR: 7, nod: 0.06, tailW: 5 }),
  bull: mk({ mass: 1, leg: 1.2, gaits: ['walk', 'canter'], at: [3.4], amps: [0.34, 0.62], vw: 1.6, fmax: 2.9, headG: 0.5, lookR: 14, rear: 0.2, paw: 1, tailRun: 0.9, breath: 0.016, vmax: 20 }),
  horse: mk({ mass: 0.7, leg: 0.95, gaits: ['walk', 'trot', 'canter'], at: [2.0, 5.0], amps: [0.42, 0.5, 0.75], vw: 1.4, fmax: 2.9, neckG: 1.45, headG: -0.35, lookR: 10, nod: 0.07, tailRun: 0.7 }),
  zebra: mk({ mass: 0.6, leg: 0.9, gaits: ['walk', 'trot', 'canter'], at: [2.0, 4.6], amps: [0.42, 0.5, 0.72], vw: 1.4, fmax: 3, neckG: 1.45, headG: -0.35, lookR: 16, nod: 0.07, tailRun: 0.7 }),
  deer: mk({ mass: 0.4, leg: 0.95, gaits: ['walk', 'trot', 'bound'], at: [1.9, 4.4], amps: [0.4, 0.5, 0.8], vw: 1.3, fmax: 2.8, tail: 'stub', flag: 1.2, neckG: 1.25, headG: -0.2, lookR: 24, nod: 0.05 }),
  camel: mk({ mass: 0.7, leg: 1.15, gaits: ['pace', 'pace'], at: [3.6], amps: [0.4, 0.55], vw: 1.4, fmax: 2.2, neckG: 1.7, headG: -0.45, lookR: 9, nod: 0.06, tailW: 4 }),
  sheep: mk({ mass: 0.35, leg: 0.64, gaits: ['walk', 'trot', 'canter'], at: [1.5, 3.2], amps: [0.4, 0.5, 0.65], vw: 1.0, fmax: 3.2, tail: 'stub', headG: 0.75, dropY: -0.5, dropZ: 0.1, lookR: 9, nod: 0.05 }),
  elephant: mk({ mass: 1, leg: 1.22, gaits: ['amble'], at: [], amps: [0.38], vw: 1.2, fmax: 1.6, headG: 0.1, lookR: 14, lookYaw: 0.7, nod: 0.04, tailW: 4, lieDrop: 0.7, breath: 0.01, lift: 0.06 }),
  dog: mk({ mass: 0.22, leg: 0.45, gaits: ['walk', 'trot', 'bound'], at: [1.3, 3.2], amps: [0.45, 0.5, 0.75], vw: 1.0, fmax: 3.6, tail: 'back', wag: 1, lookR: 18, headG: 0.5, lieDrop: 0.82, breath: 0.02 }),
  wolf: mk({ mass: 0.32, leg: 0.68, gaits: ['walk', 'trot', 'bound'], at: [1.6, 4.2], amps: [0.42, 0.5, 0.75], vw: 1.3, fmax: 3.2, tail: 'back', lookR: 30, headG: 0.5, breath: 0.018 }),
  cat: mk({ leg: 0.26, gaits: ['walk', 'trot', 'bound'], at: [0.95, 2.3], amps: [0.45, 0.5, 0.8], vw: 0.7, fmax: 4.2, tail: 'back', lookR: 11, headG: 0.5, lieDrop: 0.85, sitPitch: 0.6 }),
  lion: mk({ mass: 0.45, leg: 0.64, gaits: ['walk', 'trot', 'bound'], at: [2.0, 4.2], amps: [0.45, 0.5, 0.78], vw: 1.3, fmax: 3, tail: 'back', lookR: 22, headG: 0.4, lieDrop: 0.84, breath: 0.016, crouch: 0.3 }),
  tiger: mk({ mass: 0.45, leg: 0.64, gaits: ['walk', 'trot', 'bound'], at: [2.0, 4.2], amps: [0.45, 0.5, 0.78], vw: 1.3, fmax: 3, tail: 'back', lookR: 22, headG: 0.4, lieDrop: 0.84, breath: 0.016, crouch: 0.32 }),
  bear: mk({ mass: 0.75, leg: 0.6, gaits: ['walk', 'bound'], at: [2.6], amps: [0.5, 0.62], vw: 1.3, fmax: 2.7, tail: 'stub', lookR: 16, headG: 0.6, rear: 0.75, lieDrop: 0.82, breath: 0.02, lean: 0.02 }),
  snowbear: mk({ mass: 0.8, leg: 0.62, gaits: ['walk', 'bound'], at: [2.6], amps: [0.5, 0.62], vw: 1.3, fmax: 2.7, tail: 'stub', lookR: 18, headG: 0.6, rear: 0.75, lieDrop: 0.82, breath: 0.02, lean: 0.02 }),
  bunny: mk({ mass: 0.1, leg: 0.28, gaits: ['hop'], at: [], amps: [0.7], vw: 1.2, fmax: 3.4, tail: 'stub', lookR: 12, headG: 0.45, sitPitch: 0.5, periscope: 1, lieDrop: 0.6, lift: 0.3 }),
  person: { rig: 'person', mass: 0.3, leg: 0.8, vw: 1.2, fmax: 2.2, lookR: 9, lookYaw: 1.15, headW: 10, breath: 0.012, vmax: 12 },
  chicken: { rig: 'fowl', leg: 0.15, vw: 0.9, fmax: 5, lookR: 5, lookYaw: 1.3, headW: 26, breath: 0, vmax: 8, tail: 'stub' },
  meerkat: { rig: 'meerkat', leg: 0.18, vw: 1.2, fmax: 6, lookR: 22, lookYaw: 1.4, headW: 18, breath: 0.015, vmax: 9, tail: 'back' },
  penguin: { rig: 'penguin', leg: 0.1, vw: 1.0, fmax: 3.2, lookR: 8, lookYaw: 1.2, headW: 9, breath: 0.01, vmax: 8 },
  cobra: { rig: 'serpent', leg: 0.1, hood: 1, headY: 0.38, headZ: 0.06, strikeT: 0.5, vw: 1, fmax: 3, lookR: 0, breath: 0, vmax: 8 },
  snake: { rig: 'serpent', leg: 0.1, hood: 0, headY: 0.2, headZ: 0.36, strikeT: 0.42, vw: 1.5, fmax: 3, lookR: 0, breath: 0, vmax: 8 },
  lizard: { rig: 'sprawl', leg: 0.13, amp: 0.8, vw: 3, fmax: 5.5, lookR: 0, breath: 0.03, vmax: 14, sway: 0.16, tailA: 0.6 },
  crocodile: { rig: 'sprawl', leg: 0.34, amp: 0.45, vw: 1.5, fmax: 2.4, lookR: 0, breath: 0.012, vmax: 9, sway: 0.07, tailA: 0.34, water: 1 },
};
PROFILES.human = PROFILES.farmer = PROFILES.hunter = PROFILES.traveler = PROFILES.villager = PROFILES.person;

/* which states let an animal spare attention for the viewer */
const LOOK_STATES = { rest: 1, alert: 1, sit: 1, lie: 1, idle: 1, talk: 1, huddle: 0.5, walk: 0.35, hood: 1, wag: 1, bask: 0.5, float: 0 };

/* spring slots */
const HX = 0, HY = 2, NX = 4, TX = 6, TY = 8, RR = 10, LIE = 12, SIT = 14, GRZ = 16, CRO = 18, REAR = 20, ALR = 22, SLP = 24, AUX = 26, AUX2 = 28;
const MV = 30, GC = 31, LOOKW = 32, EX = 33, NS = 34;

const TMP_A = new Float32Array(8);
const TMP_L = new Float32Array(8);
const TMP_D = new Float32Array(8);

/* nose-down tilt of a crouching body, radians */
const CRO_PITCH = 0.04;

export function createCreatureMotion(ctx) {
  const viewer = (ctx && ctx.viewer) || { x: 0, z: 0 };
  const makeGroup = ctx && ctx.makeGroup;
  const farDist = (ctx && ctx.farDist) || 90;
  const FAR2 = farDist * farDist;
  const onStep = ctx && ctx.onStep;
  const stats = { posed: 0, far: 0, skipped: 0 };

  function init(e, key) {
    const g = e.g;
    const u = g.userData;
    const p = PROFILES[key] || PROFILES.dog;
    let rig = u.rig;
    if (!rig && makeGroup) {
      rig = makeGroup();
      rig.rotation.order = 'YXZ';
      while (g.children.length) rig.add(g.children[0]);
      g.add(rig);
      u.rig = rig;
    }
    const legs = u.legs && u.legs.length && u.legs[0] && u.legs[0].rotation ? u.legs : null;
    const mo = {
      key, p, rig, legs,
      s: new Float32Array(NS),
      x: g.position.x, z: g.position.z, yaw: g.rotation.y,
      spd: 0, fwd: 1, turn: 0, acc: 0, wd: 0, wy: 0, wt: 0, vi: 0, ti: 0,
      ph: Math.random(), gi: 0,
      st: e.state, stT: 9,
      seed: Math.random() * 100,
      blinkT: 1 + Math.random() * 4, blink: 0,
      earT: 1 + Math.random() * 6, ear: 0, earSide: 1, beat: 0, beats: 2, flapB: null,
      gazeT: Math.random() * 3, gaze: 0, gazeP: 0,
      flickT: 2 + Math.random() * 6, flick: 0,
      waveT: 0, waved: false, run: 0,
      scale: e.baseScale || e.base || 1,
      d2: 0,
      legY: null, earB: null, sitDrop: 0, rearLift: 0, drop: 0, bph: 0, trunkB: null,
      hbx: 0, hpy: 0, hpz: 0, nbx: 0, tbx: 0,
    };
    if (legs) {
      mo.legY = new Float32Array(legs.length);
      for (let i = 0; i < legs.length; i++) mo.legY[i] = legs[i].position.y;
      if (p.rig === 'quad' && legs.length > 3) {
        const fz = Math.abs(legs[0].position.z), hz = Math.abs(legs[2].position.z);
        mo.sitDrop = Math.max(0, p.leg * (Math.cos(p.sitPitch) - 1) + fz * Math.sin(p.sitPitch));
        mo.rearLift = hz * Math.sin(p.rear) + p.leg * (1 - Math.cos(p.rear));
      }
    }
    if (u.head && p.rig !== 'serpent') {
      u.head.rotation.order = 'YXZ';
      mo.hbx = u.head.rotation.x;
      mo.hpy = u.head.position.y;
      mo.hpz = u.head.position.z;
    }
    if (u.neck && p.rig === 'quad') {
      u.neck.rotation.order = 'YXZ';
      mo.nbx = u.neck.rotation.x;
    }
    if (u.tail && u.tail.rotation) mo.tbx = u.tail.rotation.x;
    if (u.ears && u.ears.length) {
      mo.earB = new Float32Array(u.ears.length * 2);
      for (let i = 0; i < u.ears.length; i++) {
        mo.earB[i * 2] = u.ears[i].rotation.x;
        mo.earB[i * 2 + 1] = u.ears[i].rotation.z;
      }
    }
    e.mo = mo;
    return mo;
  }

  /* ---------- shared pieces ---------- */

  /* blink, with the lids held shut while asleep */
  function eyes(u, mo, dt, shut) {
    const ey = u.eyes;
    if (!ey) return;
    let k = 1;
    if (shut > 0.5) k = 0.12;
    else {
      if (mo.blink > 0) {
        mo.blink -= dt;
        k = 0.12;
      } else {
        mo.blinkT -= dt;
        if (mo.blinkT <= 0) {
          mo.blinkT = 1.6 + Math.random() * 4.5;
          mo.blink = 0.11;
        }
      }
    }
    for (let i = 0; i < ey.length; i++) ey[i].scale.y = k;
  }

  /* ears: an occasional flick, pinned back when running or angry, pricked when alert */
  function ears(u, mo, dt, back, prick) {
    const er = u.ears;
    if (!er || !mo.earB) return;
    let f = 0;
    if (mo.ear > 0) {
      mo.ear -= dt;
      f = Math.sin((0.28 - mo.ear) * 45) * 0.35 * (mo.ear / 0.28);
    } else {
      mo.earT -= dt;
      if (mo.earT <= 0) {
        mo.earT = 1.5 + Math.random() * 7;
        mo.ear = 0.28;
        mo.earSide = Math.random() < 0.5 ? -1 : 1;
      }
    }
    for (let i = 0; i < er.length; i++) {
      const side = er[i].position.x < 0 ? -1 : 1;
      er[i].rotation.x = mo.earB[i * 2] - back * 0.55 + prick * 0.18;
      er[i].rotation.z = mo.earB[i * 2 + 1] + (side === mo.earSide ? f : 0) * side;
    }
  }

  /* chest rise and fall on the rig; faster after a run, slow and deep asleep */
  function breathe(mo, p, dt, t, sleep) {
    const rig = mo.rig;
    if (!rig || !p.breath) return;
    const s = mo.s;
    const ex = (s[EX] += (clamp(mo.spd / (p.vmax * 0.4), 0, 1) - s[EX]) * Math.min(1, dt * (mo.spd > 1 ? 0.5 : 0.18)));
    const rate = lerp(lerp(1.7, 6.5, ex), 1.05, sleep);
    mo.bph += rate * dt;
    const b = Math.sin(mo.bph) * p.breath * (1 + ex * 1.2 + sleep * 1.1);
    rig.scale.x = 1 + b;
    rig.scale.y = 1 + b * 0.55;
  }

  /* how much of its attention the animal gives the viewer, and where to turn the head */
  const LOOK = { yaw: 0, pitch: 0, w: 0 };
  function lookAt(e, mo, p, dt, eyeH) {
    const g = e.g;
    const dx = viewer.x - g.position.x, dz = viewer.z - g.position.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    const allow = LOOK_STATES[mo.st] || 0;
    const want = p.lookR > 0 && d < p.lookR && d > 0.3 && viewer.live !== false ? allow : 0;
    const w = (mo.s[LOOKW] += (want - mo.s[LOOKW]) * Math.min(1, dt * 3));
    LOOK.w = w;
    if (w < 0.01) {
      LOOK.yaw = 0;
      LOOK.pitch = 0;
      return LOOK;
    }
    const raw = angDiff(g.rotation.y, Math.atan2(dx, dz));
    /* something straight behind cannot be looked at: the head goes back to rest instead of pinning */
    const behind = Math.abs(raw) > 2.5 ? 0.25 : 1;
    LOOK.yaw = clamp(raw, -p.lookYaw, p.lookYaw) * w * behind;
    LOOK.pitch = clamp(Math.atan2((viewer.eye == null ? 1.6 : viewer.eye) - eyeH, Math.max(1, d)), -0.45, 0.45) * w;
    return LOOK;
  }

  /* a resting animal glances around on its own */
  function gaze(mo, dt, range, quick) {
    mo.gazeT -= dt;
    if (mo.gazeT <= 0) {
      mo.gazeT = quick ? 0.5 + Math.random() * 1.8 : 1.8 + Math.random() * 4.5;
      mo.gaze = Math.random() < 0.3 ? 0 : (Math.random() * 2 - 1) * range;
      mo.gazeP = (Math.random() * 2 - 1) * 0.08;
    }
  }

  function resetRig(mo) {
    const rig = mo.rig;
    if (!rig) return;
    rig.position.y = 0;
    rig.rotation.set(0, 0, 0);
    rig.scale.set(1, 1, 1);
  }

  /* carried in the player's hands, or flying through the air after a hit: flail */
  function poseLoose(e, u, mo, t, held) {
    resetRig(mo);
    const legs = mo.legs;
    const k = held ? 12 : 15, a = held ? 0.5 : 0.9;
    if (legs) for (let i = 0; i < legs.length; i++) {
      legs[i].rotation.x = Math.sin(t * k + i * 1.7) * a;
      legs[i].position.y = mo.legY[i];
    }
    if (u.arms) for (let i = 0; i < u.arms.length; i++) {
      u.arms[i].rotation.x = Math.sin(t * (held ? 9 : 17) + i * 2.2) * (held ? 1.1 : 1.3);
      u.arms[i].rotation.z = 0;
    }
    if (u.tail && u.tail.rotation) u.tail.rotation.z = Math.sin(t * (held ? 9 : 12)) * (held ? 0.5 : 0.6);
    if (u.segs) for (let i = 0; i < u.segs.length; i++) u.segs[i].rotation.y = Math.sin(t * 9 - i * 0.6) * 0.22;
    if (u.tongue) u.tongue.visible = Math.sin(t * 5) > 0.4;
    if (u.flips) for (let i = 0; i < u.flips.length; i++) u.flips[i].rotation.z = (i ? 1 : -1) * (0.3 + Math.sin(t * 14 + i) * 0.35);
    if (u.head && u.head.rotation && mo.p.rig !== 'serpent') {
      u.head.rotation.x = mo.hbx + Math.sin(t * 6 + mo.seed) * 0.12;
      u.head.rotation.y = Math.sin(t * 4.3 + mo.seed) * 0.3;
      u.head.position.y = mo.hpy;
      u.head.position.z = mo.hpz;
    }
    if (u.neck && mo.p.rig === 'quad') u.neck.rotation.x = mo.nbx;
    if (u.eyes) for (let i = 0; i < u.eyes.length; i++) u.eyes[i].scale.y = 1;
  }

  /* ---------- four-legged animals ---------- */
  function poseQuad(e, u, mo, p, dt, t, far) {
    const s = mo.s, st = mo.st, rig = mo.rig, legs = mo.legs, H = p.leg;
    const v = mo.spd / mo.scale;
    const moving = v > 0.12;

    /* posture the state asks for; an animal that is actually travelling stands up */
    let lieT = 0, sitT = 0, grzT = 0, croT = 0, rearT = 0, alrT = 0, slpT = 0;
    if (st === 'sleep') { lieT = 1; slpT = 1; }
    else if (st === 'doze') slpT = 1;
    else if (st === 'lie') lieT = 1;
    else if (st === 'sit') sitT = 1;
    else if (st === 'graze' || st === 'eat') grzT = 1;
    else if (st === 'stalk') croT = 1;
    else if (st === 'wind') rearT = p.paw ? 0 : 1;
    else if (st === 'alert') { alrT = 1; if (p.periscope) sitT = 1; }
    else if (st === 'huddle') croT = 0.35;
    if (v > p.vw * 0.5) { lieT = 0; sitT = 0; slpT = 0; }
    const lie = clamp(spring(s, LIE, lieT, lieT ? 4.5 : 6, dt), 0, 1);
    const sit = clamp(spring(s, SIT, sitT, 6, dt), 0, 1);
    const grz = clamp(spring(s, GRZ, grzT, 4.5, dt), 0, 1.05);
    const cro = clamp(spring(s, CRO, croT, 6, dt), 0, 1);
    const rear = clamp(spring(s, REAR, rearT, 11, dt, 0.7), -0.1, 1.15);
    const alr = clamp(spring(s, ALR, alrT, 9, dt, 0.8), 0, 1.1);
    const slp = (s[SLP] += (slpT - s[SLP]) * Math.min(1, dt * 1.5));
    const up = 1 - lie;
    const paw = p.paw && st === 'wind';

    /* gait: which footfall pattern, how long a stride, how fast it turns over */
    const ng = p.gaits.length;
    let gt = 0;
    for (let i = 0; i < ng - 1; i++) if (v > p.at[i] * (mo.gi > i ? 0.86 : 1)) gt = i + 1;
    mo.gi = gt;
    const gc = (s[GC] += (gt - s[GC]) * Math.min(1, dt * 5));
    const g0 = Math.min(ng - 1, Math.floor(gc)), g1 = Math.min(ng - 1, g0 + 1), gk = gc - g0;
    const ga = GAITS[p.gaits[g0]], gb = GAITS[p.gaits[g1]];
    const mv = (s[MV] += ((moving ? 1 : 0) - s[MV]) * Math.min(1, dt * (moving ? 9 : 5)));
    const amp = lerp(p.amps[g0], p.amps[g1], gk) * clamp(v / p.vw, 0.4, 1) * mv;
    const duty = lerp(ga.duty, gb.duty, gk);
    if (moving) mo.ph += Math.min(p.fmax, strideFreq(v, H, amp, duty)) * dt * mo.fwd;
    const ph = mo.ph;
    const run = clamp(gc / Math.max(1, ng - 1), 0, 1) * mv;
    mo.beats = gk < 0.5 ? ga.beats : gb.beats;
    mo.run = run;

    if (legs) {
      const n = Math.min(4, legs.length);
      if (far) {
        /* distant animals: the same footfall order from a plain sine, nothing else */
        for (let i = 0; i < n; i++) {
          const a = amp * Math.sin(TAU * (ph + lerpPhase(ga.off[i], gb.off[i], gk)));
          legs[i].rotation.x = lerp(a, i < 2 ? p.foldF : p.foldH, lie);
          legs[i].position.y = mo.legY[i] + cro * H * p.crouch;
        }
      } else {
        let sumW = 0, sumD = 0;
        for (let i = 0; i < n; i++) {
          legCycle(frac(ph + lerpPhase(ga.off[i], gb.off[i], gk)), duty, amp, LEG);
          const drop = H * (1 - Math.cos(LEG.a));
          TMP_A[i] = LEG.a;
          TMP_L[i] = LEG.lift;
          TMP_D[i] = drop;
          sumW += LEG.w;
          sumD += LEG.w * drop;
        }
        /* the body rides the legs that carry it, so planted feet stay on the ground */
        const D = sumD / Math.max(sumW, 0.45);
        mo.drop = D;
        const liftH = H * p.lift * (0.6 + run * 0.6);
        for (let i = 0; i < n; i++) {
          const front = i < 2;
          let a = TMP_A[i];
          let y = D - TMP_D[i] + TMP_L[i] * liftH * mv;
          /* sitting: hind legs tuck forward under the haunches, fronts stay straight under the chest */
          if (sit > 0.01) { a = lerp(a, front ? p.sitPitch : p.sitPitch - 1.45, sit); y *= 1 - sit; }
          /* stalking: every leg bends a little to carry the body low */
          if (cro > 0.01) {
            const b = a + (front ? -0.22 : 0.22) * cro;
            y += H * (Math.cos(b) - Math.cos(a));
            a = b;
          }
          /* rearing or pouncing: forelegs reach up and out */
          if (rear > 0.01) a = front ? lerp(a, -1.0 + Math.sin(t * 26 + i) * 0.12, clamp(rear, 0, 1)) : a + rear * p.rear;
          /* a bull paws the ground with one forefoot before it charges */
          if (paw && i === 0) a = Math.sin(t * 18) * 0.6;
          if (lie > 0.01) { a = lerp(a, front ? p.foldF : p.foldH, lie); y *= up; }
          legs[i].rotation.x = a;
          /* the crouch sinks the body between the legs: the hips come up by as much, so the paws stay down */
          legs[i].position.y = mo.legY[i] + y + cro * (H * p.crouch + legs[i].position.z * CRO_PITCH);
        }
      }
    }

    /* the body: bounce and rock of the gait, lean into turns, weight shift, posture */
    if (rig) {
      const hopA = lerp(ga.hopA, gb.hopA, gk), pitA = lerp(ga.pitA, gb.pitA, gk);
      const hw = gk < 0.5 ? ga : gb;
      let hop = 0;
      if (hopA > 0.001) {
        const c = Math.cos(TAU * hw.hopN * (ph - hw.hopC));
        hop = (hw.hopN === 2 ? 0.5 + 0.5 * c : c > 0 ? c * c : 0) * hopA * H * mv;
      }
      const gp = pitA * Math.cos(TAU * hw.pitN * (ph - hw.pitC)) * mv;
      let y = far ? 0 : -(mo.drop || 0) * mv + hop;
      let pitch = gp - clamp(mo.acc * p.accPitch, -0.09, 0.09) * up;
      let roll = clamp(-mo.turn * mo.spd * p.lean, -0.2, 0.2) * up;
      if (hw.rollA) roll += hw.rollA * Math.sin(TAU * ph) * mv;
      /* sitting and rearing pivot about the hind feet: drop or lift the body so they stay planted */
      y = y * up - lie * H * p.lieDrop - sit * mo.sitDrop - cro * H * p.crouch + clamp(rear, 0, 1) * mo.rearLift;
      pitch = pitch * up - sit * p.sitPitch - rear * p.rear + grz * 0.05 + cro * CRO_PITCH;
      roll += slp * 0.1 * (mo.seed > 50 ? 1 : -1);
      rig.position.y = y;
      rig.rotation.x = pitch;
      rig.rotation.z = far ? roll : spring(s, RR, roll, 9, dt);
      if (far) { rig.scale.x = 1; rig.scale.y = 1; }
      else breathe(mo, p, dt, t, slp);
    }
    if (far) return;

    /* head and neck */
    const head = u.head;
    if (head) {
      const L = lookAt(e, mo, p, dt, (H + 0.6) * mo.scale);
      let hp = 0, hy = L.yaw, np = 0;
      if (!moving && L.w < 0.3 && grzT === 0 && lieT + slpT < 1.5) {
        gaze(mo, dt, 0.7, false);
        hy += mo.gaze * (1 - L.w) * (1 - slp);
        hp += mo.gazeP;
      }
      hp -= L.pitch;
      /* the walk nods the head once per step; at speed the neck reaches out and the head stays level */
      hp += p.nod * Math.sin(TAU * 2 * ph + 1) * mv * (1 - run) - (rig ? rig.rotation.x * 0.6 * run : 0);
      np += run * 0.22;
      hp -= run * 0.12;
      /* grazing: nose to the grass, tearing and chewing, sweeping slowly left and right */
      np += grz * p.neckG;
      hp += grz * (p.headG + Math.sin(t * 7.3 + mo.seed) * 0.05);
      hy += grz * Math.sin(t * 0.6 + mo.seed) * 0.3;
      if (st === 'eat') hp += Math.sin(t * 12) * 0.14;
      np -= alr * 0.16;
      hp -= alr * 0.12;
      np += cro * 0.3;
      hp -= cro * 0.2;
      /* reared up, the head tips back down so the animal still looks where it is going */
      hp += rear * (p.rear * 0.85 - 0.12);
      /* cud chewing while lying awake; head on the ground asleep */
      if (lie > 0.5 && slp < 0.3) hp += Math.sin(t * 4.6 + mo.seed) * 0.03;
      np += slp * up * (p.neckG ? p.neckG * 0.95 : 0); /* lying down, the ground is already close */
      hp += slp * (p.neckG ? 0.1 : 0.55);
      if (paw) hp += 0.35 + Math.sin(t * 20) * 0.1;
      if (st === 'howl') { np -= 0.45; hp -= 0.85; hy = 0; }
      else if (st === 'roar') { hp -= 0.3 + Math.sin(t * 30) * 0.02; hy = 0; }
      else if (st === 'charge' || st === 'chase') hp += 0.2;
      const w = p.headW;
      const hx = spring(s, HX, hp, w, dt, 0.85);
      const hyy = spring(s, HY, hy, w * 0.8, dt, 0.9);
      const neck = p.neckG ? u.neck : null;
      if (neck) {
        const nx = spring(s, NX, np, w * 0.6, dt);
        neck.rotation.x = mo.nbx + nx;
        neck.rotation.y = hyy * 0.4;
        head.rotation.x = mo.hbx + hx;
        head.rotation.y = hyy * 0.6;
      } else {
        head.rotation.x = mo.hbx + hx + np * 0.5;
        head.rotation.y = hyy;
        if (p.dropY) {
          const k = Math.max(grz, slp * up);
          head.position.y = mo.hpy + k * p.dropY;
          head.position.z = mo.hpz + k * p.dropZ;
        }
      }
      head.rotation.z = L.w * Math.sin(t * 0.7 + mo.seed) * 0.05;
    }

    /* tail */
    const tail = u.tail;
    if (tail && tail.rotation) {
      let side = 0, up2 = 0;
      const sw = Math.sin(t * 1.3 + mo.seed);
      if (p.tail === 'hang') {
        /* a lazy pendulum that swats at flies now and then, and streams out behind at a gallop */
        mo.flickT -= dt;
        if (mo.flickT <= 0) { mo.flickT = 2.5 + Math.random() * 7; mo.flick = 0.7; }
        if (mo.flick > 0) mo.flick -= dt;
        side = sw * 0.1 + (mo.flick > 0 ? Math.sin((0.7 - mo.flick) * 18) * 0.55 * (mo.flick / 0.7) : 0) + Math.sin(TAU * ph) * 0.14 * mv;
        side -= clamp(mo.turn * 0.12, -0.4, 0.4);
        up2 = run * p.tailRun + alr * 0.25 + (st === 'charge' || st === 'wind' ? 0.8 : 0) - slp * 0.05;
        const tx = spring(s, TX, up2, p.tailW, dt, 0.6);
        const ty = spring(s, TY, side, p.tailW, dt, 0.45);
        tail.rotation.x = mo.tbx + tx;
        tail.rotation.z = ty;
      } else if (p.tail === 'back') {
        const wagging = p.wag && L_WAG(mo, st);
        side = wagging ? Math.sin(t * 15 + mo.seed) * 0.75 : sw * 0.22 * (1 - run) + (st === 'stalk' ? Math.sin(t * 9) * 0.12 : 0);
        side -= clamp(mo.turn * 0.18, -0.6, 0.6);
        up2 = run * 0.55 + alr * 0.5 + (wagging ? 0.55 : 0) - cro * 0.1 + sit * 0.9 + lie * 0.35 + (st === 'chase' ? 0.15 : 0) + (st === 'huddle' ? -0.5 : 0);
        const tx = spring(s, TX, up2, p.tailW, dt, 0.6);
        const ty = wagging ? side : spring(s, TY, side, p.tailW * 1.4, dt, 0.5);
        tail.rotation.x = mo.tbx + tx;
        tail.rotation.y = ty;
        tail.rotation.z = 0;
      } else {
        /* stubs wiggle; a deer flashes its white flag when it bolts */
        const flag = p.flag ? clamp(run * 1.4 + alr * 0.6, 0, 1) * p.flag : 0;
        tail.rotation.x = mo.tbx + spring(s, TX, flag, 9, dt, 0.6);
        tail.rotation.y = Math.sin(t * (moving ? 9 : 2.2) + mo.seed) * (moving ? 0.25 : 0.1) + (mo.ear > 0 ? Math.sin(mo.ear * 60) * 0.4 : 0);
        tail.rotation.z = 0;
      }
    }

    /* elephant: the trunk swings as it walks and curls to the mouth when feeding */
    if (u.trunk) {
      u.trunk.rotation.z = Math.sin(t * 1.1 + mo.seed) * 0.1 + Math.sin(TAU * ph) * 0.1 * mv;
      u.trunk.rotation.x = grz * (0.55 + Math.sin(t * 1.9 + mo.seed) * 0.45) - alr * 0.5;
      const segs = u.trunkSegs;
      if (segs) {
        if (!mo.trunkB) { mo.trunkB = new Float32Array(segs.length); for (let i = 0; i < segs.length; i++) mo.trunkB[i] = segs[i].rotation.x; }
        const curl = grz * (0.5 + Math.sin(t * 1.9 + mo.seed) * 0.5);
        for (let i = 0; i < segs.length; i++) segs[i].rotation.x = mo.trunkB[i] + (i > 1 ? curl * 0.42 : 0) + Math.sin(t * 1.4 + mo.seed - i * 0.6) * 0.04 - alr * (i > 2 ? 0.35 : 0);
      }
    }
    /* an elephant fans its ears to cool down, and spreads them wide as a warning */
    if (u.flaps) {
      if (!mo.flapB) { mo.flapB = new Float32Array(u.flaps.length); for (let i = 0; i < u.flaps.length; i++) mo.flapB[i] = u.flaps[i].rotation.y; }
      const fan = Math.sin(t * 2.1 + mo.seed) * 0.16 + alr * 0.55;
      for (let i = 0; i < u.flaps.length; i++) u.flaps[i].rotation.y = mo.flapB[i] + (u.flaps[i].position.x < 0 ? -1 : 1) * fan;
    }
    const angry = st === 'chase' || st === 'wind' || st === 'charge' || st === 'stalk';
    ears(u, mo, dt, angry ? 1 : run * 0.8 + slp * 0.4, alr);
    eyes(u, mo, dt, slp);
  }
  /* a dog wags when it is at ease and somebody is near */
  function L_WAG(mo, st) {
    return mo.s[LOOKW] > 0.5 && (st === 'rest' || st === 'sit' || st === 'walk' || st === 'wag' || st === 'eat') && mo.d2 < 64;
  }

  /* ---------- people ---------- */
  function posePerson(e, u, mo, p, dt, t, far) {
    const s = mo.s, st = mo.st, rig = mo.rig, legs = mo.legs, arms = u.arms, H = p.leg;
    const v = mo.spd;
    if (st === 'air') { poseLoose(e, u, mo, t, false); return; }
    if (st === 'down') {
      resetRig(mo);
      if (legs) for (let i = 0; i < legs.length; i++) { legs[i].rotation.x = 0.2 + Math.sin(t * 5 + i) * 0.12; legs[i].position.y = mo.legY[i]; }
      if (arms) for (let i = 0; i < arms.length; i++) { arms[i].rotation.x = 0.4 + Math.sin(t * 6 + i) * 0.15; arms[i].rotation.z = 0; }
      return;
    }
    if (st === 'dead') {
      resetRig(mo);
      if (legs) for (let i = 0; i < legs.length; i++) { legs[i].rotation.x = 0.12 * (i ? 1 : -1); legs[i].position.y = mo.legY[i]; }
      if (arms) for (let i = 0; i < arms.length; i++) { arms[i].rotation.x = 0.3; arms[i].rotation.z = (i ? -1 : 1) * 0.4; }
      eyes(u, mo, dt, 1);
      return;
    }
    const moving = v > 0.15;
    const mv = (s[MV] += ((moving ? 1 : 0) - s[MV]) * Math.min(1, dt * (moving ? 10 : 6)));
    const run = (s[GC] += ((v > 2.4 ? 1 : 0) - s[GC]) * Math.min(1, dt * 6));
    const amp = lerp(0.5, 0.72, run) * clamp(v / 1.1, 0.4, 1) * mv;
    const duty = lerp(0.6, 0.38, run);
    if (moving) mo.ph += Math.min(p.fmax, strideFreq(v, H, amp, duty)) * dt * mo.fwd;
    const ph = mo.ph;
    mo.run = run;
    const cower = clamp(spring(s, CRO, st === 'cower' ? 1 : 0, 9, dt, 0.8), 0, 1.1);
    const aim = clamp(spring(s, REAR, st === 'aim' ? 1 : 0, 10, dt), 0, 1);
    let a0 = 0, a1 = 0, D = 0;
    if (legs && legs.length > 1) {
      if (far) {
        a0 = amp * Math.sin(TAU * ph);
        a1 = -a0;
        legs[0].position.y = mo.legY[0];
        legs[1].position.y = mo.legY[1];
      } else {
        legCycle(frac(ph), duty, amp, LEG);
        a0 = LEG.a;
        const d0 = H * (1 - Math.cos(LEG.a)), w0 = LEG.w, l0 = LEG.lift;
        legCycle(frac(ph + 0.5), duty, amp, LEG);
        a1 = LEG.a;
        const d1 = H * (1 - Math.cos(LEG.a)), w1 = LEG.w, l1 = LEG.lift;
        D = (w0 * d0 + w1 * d1) / Math.max(w0 + w1, 0.45);
        const liftH = H * (0.07 + run * 0.1) * mv;
        legs[0].position.y = mo.legY[0] + D - d0 + l0 * liftH;
        legs[1].position.y = mo.legY[1] + D - d1 + l1 * liftH;
      }
      /* standing still: feet a little apart; aiming: a braced stance; cowering: knees forward */
      const stand = (1 - mv) * (0.04 + aim * 0.1);
      legs[0].rotation.x = a0 + stand - cower * 0.55;
      legs[1].rotation.x = a1 - stand - cower * 0.3;
    }
    if (rig) {
      /* a runner's flight phase, the forward lean of someone hurrying, the sway of someone waiting */
      const hop = run * mv * H * 0.05 * (0.5 - 0.5 * Math.cos(TAU * 2 * (ph - 0.2)));
      rig.position.y = far ? 0 : -D * mv + hop - cower * H * (1 - Math.cos(0.3));
      rig.rotation.x = mv * (0.03 + run * 0.15) - clamp(mo.acc * 0.012, -0.08, 0.08) + cower * 0.55;
      const sway = (1 - mv) * Math.sin(t * 0.55 + mo.seed) * 0.022 + mv * Math.sin(TAU * ph) * 0.03;
      rig.rotation.z = sway + clamp(-mo.turn * v * 0.02, -0.15, 0.15);
      if (far) { rig.scale.x = 1; rig.scale.y = 1; }
      else breathe(mo, p, dt, t, 0);
    }
    if (arms && arms.length > 1) {
      const armK = 0.7 + run * 0.35;
      let x0 = -a0 * armK, x1 = -a1 * armK, z0 = 0, z1 = 0;
      /* arms hang and drift when idle, with the odd scratch of the head */
      const idle = 1 - mv;
      x0 += idle * Math.sin(t * 0.9 + mo.seed) * 0.05;
      x1 += idle * Math.sin(t * 0.8 + mo.seed + 2) * 0.05;
      z0 = -idle * 0.05;
      z1 = idle * 0.05;
      if (st === 'swat') {
        const swing = Math.sin(t * 22) * 0.8;
        x0 = -1.25 + swing; x1 = -0.55 - swing * 0.5;
      } else if (st === 'eat') {
        x0 = -1.25 + Math.sin(t * 11) * 0.09; z0 = 0.78; x1 = -0.22;
      } else if (st === 'talk') {
        x1 = lerp(x1, -0.9 + Math.sin(t * 5 + mo.seed) * 0.3, 0.9);
        z1 = -0.25;
      } else if (st === 'flee') {
        x0 -= 0.5 + Math.sin(TAU * ph * 2) * 0.2; x1 -= 0.5 - Math.sin(TAU * ph * 2) * 0.2;
        z0 = -0.35; z1 = 0.35;
      }
      if (mo.waveT > 0) {
        mo.waveT -= dt;
        const k = clamp(Math.min(mo.waveT, 1.7 - mo.waveT) * 5, 0, 1);
        x0 = lerp(x0, -2.75, k);
        z0 = lerp(z0, -0.3 + Math.sin(t * 11) * 0.3, k);
      }
      if (aim > 0.01) { x0 = lerp(x0, -1.3, aim); x1 = lerp(x1, -1.55, aim); z0 *= 1 - aim; z1 *= 1 - aim; }
      if (cower > 0.01) {
        x0 = lerp(x0, -2.5 + Math.sin(t * 31) * 0.04, cower); x1 = lerp(x1, -2.5 + Math.sin(t * 29) * 0.04, cower);
        z0 = lerp(z0, 0.55, cower); z1 = lerp(z1, -0.55, cower);
      }
      arms[0].rotation.x = x0; arms[1].rotation.x = x1;
      arms[0].rotation.z = z0; arms[1].rotation.z = z1;
    }
    if (far) return;
    const head = u.head;
    if (head) {
      const L = lookAt(e, mo, p, dt, 1.68);
      /* a villager who notices you for the first time raises a hand */
      if (L.w > 0.6 && !mo.waved && mo.d2 < 36 && !moving && (st === 'idle' || st === '' || st == null)) { mo.waved = true; mo.waveT = 1.7; }
      if (mo.d2 > 400) mo.waved = false;
      let hy = L.yaw, hp = -L.pitch;
      if (L.w < 0.3 && !moving) { gaze(mo, dt, 0.8, false); hy += mo.gaze * (1 - L.w); hp += mo.gazeP; }
      if (st === 'talk') hp += Math.sin(t * 3.1 + mo.seed) * 0.07;
      if (st === 'eat') { hp += 0.3; hy = 0; }
      if (st === 'aim') { hp += 0.08; hy = 0; }
      hp += cower * 0.6 + run * mv * -0.1;
      head.rotation.x = mo.hbx + spring(s, HX, hp, p.headW, dt, 0.85);
      head.rotation.y = spring(s, HY, hy, p.headW * 0.8, dt, 0.9);
    }
    eyes(u, mo, dt, 0);
  }

  /* ---------- chickens: two legs, a head that thrusts with every step ---------- */
  function poseFowl(e, u, mo, p, dt, t, far) {
    const s = mo.s, st = mo.st, rig = mo.rig, legs = mo.legs, H = p.leg;
    const v = mo.spd / mo.scale;
    const moving = v > 0.1;
    const mv = (s[MV] += ((moving ? 1 : 0) - s[MV]) * Math.min(1, dt * 10));
    const run = clamp((v - 1.8) / 2, 0, 1);
    const amp = lerp(0.6, 0.85, run) * mv;
    if (moving) mo.ph += Math.min(p.fmax, strideFreq(v, H, amp, 0.55)) * dt;
    const ph = mo.ph;
    const roost = clamp(spring(s, LIE, st === 'sleep' || st === 'sit' ? 1 : 0, 6, dt), 0, 1);
    const peckOn = st === 'peck' || st === 'eat' ? 1 : 0;
    /* a peck is a quick stab and a slower lift, not a sine */
    const pk = peckOn ? Math.pow(Math.max(0, Math.sin(t * (st === 'eat' ? 11 : 6.5) + mo.seed)), 4) : 0;
    const peck = (s[GRZ] += (pk - s[GRZ]) * Math.min(1, dt * 22));
    if (legs) for (let i = 0; i < legs.length && i < 2; i++) {
      legCycle(frac(ph + i * 0.5), 0.55, amp, LEG);
      legs[i].rotation.x = LEG.a * (1 - roost) - roost * 1.3;
      legs[i].position.y = mo.legY[i] + (far ? 0 : LEG.lift * H * 0.35 * mv);
    }
    if (rig) {
      rig.position.y = -roost * H * 0.8 + (far ? 0 : Math.abs(Math.sin(TAU * ph)) * 0.012 * mv);
      rig.rotation.x = peck * 0.55 + run * 0.25;
      rig.rotation.z = Math.sin(TAU * ph) * 0.07 * mv;
    }
    if (far) return;
    const head = u.head;
    if (head) {
      const L = lookAt(e, mo, p, dt, 0.4);
      if (!moving && !peckOn) gaze(mo, dt, 1.1, true);
      /* the head holds still in space while the body walks under it, then snaps forward */
      const thrust = (frac(ph * 2) - 0.5) * -0.09 * mv;
      head.position.z = mo.hpz + thrust;
      head.rotation.x = mo.hbx + spring(s, HX, peck * 0.75 + roost * 0.5 - L.pitch, p.headW, dt, 0.8);
      head.rotation.y = spring(s, HY, peckOn ? 0 : L.yaw + mo.gaze * (1 - L.w) * (1 - roost), p.headW, dt, 0.75);
      head.rotation.z = (1 - mv) * (1 - roost) * mo.gazeP * 3;
    }
    if (u.tail && u.tail.rotation) {
      u.tail.rotation.x = mo.tbx + peck * 0.5 + Math.sin(t * 2 + mo.seed) * 0.05;
      u.tail.rotation.z = 0;
    }
    eyes(u, mo, dt, st === 'sleep' ? 1 : 0);
  }

  /* ---------- penguins: an upright waddle, flippers out for balance ---------- */
  function posePenguin(e, u, mo, p, dt, t, far) {
    const s = mo.s, st = mo.st, rig = mo.rig, legs = mo.legs;
    const v = mo.spd / mo.scale;
    const moving = v > 0.1;
    const mv = (s[MV] += ((moving ? 1 : 0) - s[MV]) * Math.min(1, dt * 8));
    const slide = clamp(spring(s, LIE, st === 'slide' ? 1 : 0, 7, dt, 0.8), 0, 1.05);
    if (moving) mo.ph += Math.min(p.fmax, v * 1.9) * dt;
    const wob = Math.sin(TAU * mo.ph) * mv * (1 - slide);
    if (legs) for (let i = 0; i < legs.length && i < 2; i++) {
      legs[i].rotation.x = (i ? -1 : 1) * wob * 0.5 + slide * 1.2;
      legs[i].position.y = mo.legY[i] + Math.max(0, (i ? -1 : 1) * wob) * 0.04;
    }
    if (rig) {
      /* tobogganing: flat on the belly, pushed along by the feet */
      rig.rotation.z = wob * 0.13;
      rig.rotation.y = wob * 0.1;
      rig.rotation.x = slide * 1.38 + (1 - slide) * mv * 0.05;
      rig.position.y = slide * 0.2 + Math.abs(wob) * 0.02;
      if (!far) breathe(mo, p, dt, t, st === 'sleep' ? 1 : 0);
    }
    const flips = u.flips;
    if (flips) {
      const flap = st === 'alert' || st === 'flap' ? Math.sin(t * 16 + mo.seed) * 0.45 + 0.55 : 0;
      for (let i = 0; i < flips.length; i++) {
        const sd = i ? 1 : -1;
        flips[i].rotation.z = sd * (0.16 + Math.abs(wob) * 0.32 + flap + slide * 0.9);
        flips[i].rotation.x = slide * Math.sin(t * 9 + i * PI) * 0.5;
      }
    }
    if (far) return;
    const head = u.head;
    if (head) {
      const L = lookAt(e, mo, p, dt, 0.8);
      if (!moving) gaze(mo, dt, 0.9, false);
      const sleeping = st === 'sleep' ? 1 : 0;
      head.rotation.x = mo.hbx + spring(s, HX, sleeping * 0.55 - slide * 1.1 - L.pitch + mo.gazeP * (1 - mv), p.headW, dt, 0.85);
      head.rotation.y = spring(s, HY, (L.yaw + mo.gaze * (1 - L.w) * (1 - mv)) * (1 - sleeping), p.headW, dt, 0.85);
    }
    eyes(u, mo, dt, st === 'sleep' ? 1 : 0);
  }

  /* ---------- meerkats: a sentry that stands tall, and drops to all fours to run ---------- */
  function poseMeerkat(e, u, mo, p, dt, t, far) {
    const s = mo.s, st = mo.st, rig = mo.rig, legs = mo.legs, H = p.leg;
    const v = mo.spd / mo.scale;
    const moving = v > 0.15;
    const mv = (s[MV] += ((moving ? 1 : 0) - s[MV]) * Math.min(1, dt * 9));
    const amp = 0.8 * mv;
    if (moving) mo.ph += Math.min(p.fmax, strideFreq(v, H, amp, 0.5)) * dt;
    const down = clamp(spring(s, LIE, moving || st === 'graze' ? 1 : 0, 9, dt, 0.8), 0, 1.05);
    const tall = clamp(spring(s, ALR, st === 'alert' ? 1 : 0, 10, dt, 0.6), -0.1, 1.2);
    if (legs) for (let i = 0; i < legs.length && i < 2; i++) {
      legs[i].rotation.x = Math.sin(TAU * (mo.ph + i * 0.5)) * amp - down * 0.9;
      legs[i].position.y = mo.legY[i];
    }
    if (rig) {
      rig.rotation.x = down * 1.05 + (st === 'graze' ? Math.sin(t * 9 + mo.seed) * 0.05 : 0);
      rig.position.y = -down * 0.16 + Math.abs(Math.sin(TAU * mo.ph)) * 0.04 * mv;
      rig.scale.y = 1 + tall * 0.1;
      rig.scale.x = 1 - tall * 0.04;
    }
    if (far) return;
    const head = u.head;
    if (head) {
      const L = lookAt(e, mo, p, dt, 0.8);
      /* the sentry scans the horizon in quick steps */
      if (!moving) gaze(mo, dt, 1.3, true);
      head.rotation.x = mo.hbx + spring(s, HX, -down * 0.85 - L.pitch - tall * 0.1, p.headW, dt, 0.8);
      head.rotation.y = spring(s, HY, L.yaw + mo.gaze * (1 - L.w) * (1 - mv), p.headW, dt, 0.8);
    }
    if (u.tail && u.tail.rotation) {
      u.tail.rotation.x = mo.tbx + down * 0.9 + tall * 0.2;
      u.tail.rotation.y = Math.sin(t * (moving ? 12 : 1.6) + mo.seed) * (moving ? 0.25 : 0.12);
      u.tail.rotation.z = 0;
    }
    eyes(u, mo, dt, 0);
  }

  /* ---------- snakes: a wave that travels down the body at the speed the ground goes by ---------- */
  function poseSerpent(e, u, mo, p, dt, t, far) {
    const s = mo.s, st = mo.st, segs = u.segs, head = u.head;
    if (!segs || !head) return;
    const v = mo.spd / mo.scale;
    const moving = v > 0.08;
    const mv = (s[MV] += ((moving ? 1 : 0) - s[MV]) * Math.min(1, dt * 6));
    /* one body wave is about two units long, so that is how far it slides per cycle */
    mo.ph += (v * 0.5 + 0.22) * dt;
    const w = TAU * mo.ph + mo.seed;
    const striking = st === 'strike' && mo.stT < p.strikeT;
    const amp = striking ? 0.1 : lerp(0.1, 0.19, mv);
    for (let i = 0; i < segs.length; i++) segs[i].rotation.y = Math.sin(w - i * 0.62) * amp;
    u.spine.rotation.y = Math.sin(w + 0.45) * (striking ? 0.05 : lerp(0.05, 0.1, mv));
    if (far) return;
    const hood = u.hood, jaw = u.jaw, tongue = u.tongue, neck = p.hood ? u.neck : null;
    const threat = st === 'hood' || st === 'strike' || st === 'chase' ? 1 : 0;
    if (striking) {
      const k = clamp(mo.stT / p.strikeT, 0, 1);
      const lunge = Math.sin(clamp(p.hood ? (k - 0.12) / 0.72 : k, 0, 1) * PI);
      if (p.hood) {
        head.rotation.x = -lunge * 0.5;
        if (neck) neck.rotation.x = -0.15 - lunge * 0.18;
        if (u.neck2) u.neck2.rotation.x = -lunge * 0.12;
        hood.scale.x = 1 + lunge * 0.26;
        hood.scale.y = 1 + lunge * 0.08;
      } else {
        head.position.z = p.headZ + lunge * 0.55;
        head.position.y = p.headY + lunge * 0.1;
        head.rotation.x = -lunge * 0.55;
      }
      if (jaw) jaw.rotation.x = lunge * 0.7;
      if (tongue) tongue.visible = true;
      s[HX] = head.rotation.x;
      return;
    }
    if (jaw) jaw.rotation.x += (0 - jaw.rotation.x) * Math.min(1, dt * 12);
    if (!p.hood) head.position.z += (p.headZ - head.position.z) * Math.min(1, dt * 12);
    if (neck) {
      /* a cobra that feels crowded rears up and spreads its hood */
      neck.rotation.x += ((threat ? -0.32 : 0) - neck.rotation.x) * Math.min(1, dt * (threat ? 5 : 3));
      neck.rotation.z = Math.sin(t * 1.8 + mo.seed) * 0.05;
      if (u.neck2) u.neck2.rotation.x += (0 - u.neck2.rotation.x) * Math.min(1, dt * 5);
      hood.scale.x += (1 + threat * 0.3 + Math.sin(t * 2.2 + mo.seed) * 0.02 - hood.scale.x) * Math.min(1, dt * 5);
      hood.scale.y += (1 + threat * 0.09 - hood.scale.y) * Math.min(1, dt * 5);
    }
    head.rotation.x += ((threat && p.hood ? -0.1 : 0) - head.rotation.x) * Math.min(1, dt * 5);
    head.rotation.y = Math.sin(t * 2.2 + mo.seed) * lerp(0.18, 0.08, mv);
    head.rotation.z = Math.sin(t * 1.7 + mo.seed) * 0.05;
    head.position.y = p.headY + lerp(Math.sin(t * 3 + mo.seed) * 0.01, Math.abs(Math.sin(w)) * 0.02, mv);
    if (tongue) {
      tongue.visible = Math.sin(t * 2.9 + mo.seed * 1.9) > 0.86;
      if (tongue.visible) tongue.scale.z = 0.8 + Math.abs(Math.sin(t * 10)) * 0.5;
    }
  }

  /* ---------- lizards and crocodiles: belly low, body and tail swinging side to side ---------- */
  function poseSprawl(e, u, mo, p, dt, t, far) {
    const s = mo.s, st = mo.st, rig = mo.rig, legs = mo.legs, H = p.leg;
    const v = mo.spd / mo.scale;
    const moving = v > 0.1;
    const mv = (s[MV] += ((moving ? 1 : 0) - s[MV]) * Math.min(1, dt * 9));
    /* in the water a crocodile tucks its legs back and drives itself with the tail alone */
    const afloat = p.water && (st === 'swim' || st === 'float' || st === 'chase' || st === 'snap') && e.g.position.y < (e.gy || 0) - 0.08 ? 1 : 0;
    const swim = (s[LIE] += (afloat - s[LIE]) * Math.min(1, dt * 4));
    const amp = p.amp * mv * (1 - swim);
    if (moving) mo.ph += Math.min(p.fmax, swim > 0.5 ? 0.5 + v * 0.22 : strideFreq(v, H, Math.max(amp, 0.2), 0.55)) * dt;
    const ph = mo.ph, wave = Math.sin(TAU * ph);
    if (legs) {
      const off = GAITS.sprawl.off;
      for (let i = 0; i < legs.length && i < 4; i++) {
        legCycle(frac(ph + off[i]), 0.55, amp, LEG);
        legs[i].rotation.x = LEG.a + swim * 1.05;
        legs[i].position.y = mo.legY[i] + (far ? 0 : LEG.lift * H * 0.3 * mv * (1 - swim));
      }
    }
    if (rig) {
      rig.rotation.y = wave * p.sway * mv;
      rig.rotation.z = p.water ? Math.sin(t * 1.6 + mo.seed) * 0.02 : 0;
      /* a basking lizard does push-ups to show the neighbours who owns the rock */
      let y = 0;
      if (!p.water && !moving && st === 'bask') {
        const c = (t * 0.22 + mo.seed) % 1;
        if (c < 0.22) y = Math.max(0, Math.sin(c / 0.22 * PI * 3)) * 0.07;
      }
      rig.position.y = y;
      rig.rotation.x = -y * 1.4;
      if (!far) breathe(mo, p, dt, t, 0);
    }
    const tail = u.tail;
    if (tail) {
      tail.rotation.y = -Math.sin(TAU * ph - 0.9) * p.tailA * mv * (1 + swim * 0.6) + Math.sin(t * (p.water ? 0.9 : 2.2) + mo.seed) * (p.water ? 0.2 : 0.16) * (1 - mv);
      tail.rotation.z = 0;
    }
    if (far) return;
    const head = u.head;
    if (head) {
      head.rotation.y = -wave * p.sway * mv * 0.8 + Math.sin(t * 0.9 + mo.seed) * (p.water ? 0.12 : 0.06) * (1 - mv);
      head.rotation.x = mo.hbx + (p.water ? 0 : st === 'bask' ? -0.18 : 0.02) + Math.sin(t * 1.3 + mo.seed) * 0.03;
    }
    const jaw = u.jaw;
    if (jaw) {
      /* the snap, and the open-mouthed gape of a crocodile warming itself on the bank */
      let open = -0.04;
      if (st === 'snap' && mo.stT < 0.5) open = -0.62 * Math.sin(clamp(mo.stT / 0.5, 0, 1) * PI * 0.9 + 0.3);
      else if (!afloat && !moving && st === 'float') open = -0.3;
      jaw.rotation.x += (open - jaw.rotation.x) * Math.min(1, dt * (st === 'snap' ? 30 : 3));
    }
    eyes(u, mo, dt, 0);
  }

  /* ---------- entry point ---------- */
  function animate(e, key, dt, t) {
    const g = e && e.g;
    if (!g) return;
    let mo = e.mo;
    if (!mo || mo.key !== key) mo = init(e, key);
    const p = mo.p, u = g.userData, pos = g.position;
    const state = e.state;
    if (state !== mo.st) { mo.st = state; mo.stT = 0; } else mo.stT += dt;

    /* measure how the root moved since the last frame */
    const dx = pos.x - mo.x, dz = pos.z - mo.z;
    mo.x = pos.x; mo.z = pos.z;
    const yaw = g.rotation.y, dyaw = angDiff(mo.yaw, yaw);
    mo.yaw = yaw;
    if (dt > 1e-4) {
      let d = Math.sqrt(dx * dx + dz * dz);
      if (d > 6 || e.held) d = 0;
      /* Average over a tenth of a second before believing a speed: a guest's
         copy of an animal moves in network-sized jumps, a few frames apart,
         and a jump must not read as a sprint followed by a standstill. */
      mo.wd += d;
      mo.wy += dyaw;
      mo.wt += dt;
      if (mo.wt >= 0.1) {
        mo.vi = Math.min(mo.wd / mo.wt, p.vmax);
        mo.ti = clamp(mo.wy / mo.wt, -8, 8);
        mo.wd = 0; mo.wy = 0; mo.wt = 0;
      }
      const prev = mo.spd;
      mo.spd += (mo.vi - mo.spd) * (1 - Math.exp(-dt / 0.09));
      mo.acc += (clamp((mo.spd - prev) / dt, -30, 30) - mo.acc) * (1 - Math.exp(-dt / 0.22));
      mo.turn += (mo.ti - mo.turn) * (1 - Math.exp(-dt / 0.1));
      if (d > 1e-5) {
        const f = (dx * Math.sin(yaw) + dz * Math.cos(yaw)) / d;
        mo.fwd += ((f < -0.4 ? -1 : 1) - mo.fwd) * Math.min(1, dt * 8);
      }
    }
    if (g.visible === false) { stats.skipped++; return; }
    if (e.held) { poseLoose(e, u, mo, t, true); return; }
    if (p.rig !== 'person' && (e.knock > 0 || (!p.water && pos.y - (e.gy || 0) > 0.6 && !e.ridden))) { poseLoose(e, u, mo, t, false); return; }
    const vx = pos.x - viewer.x, vz = pos.z - viewer.z;
    mo.d2 = vx * vx + vz * vz;
    const far = mo.d2 > FAR2;
    if (far) stats.far++;
    else stats.posed++;
    /* footfalls the listener could hear: heavy animals and people, close by, actually moving */
    if (onStep && p.mass && mo.d2 < 900 && mo.spd > 0.6) {
      const b = Math.floor(mo.ph * mo.beats);
      if (b !== mo.beat) { mo.beat = b; onStep(e, p.mass, mo.run || 0); }
    }
    switch (p.rig) {
      case 'quad': poseQuad(e, u, mo, p, dt, t, far); break;
      case 'person': posePerson(e, u, mo, p, dt, t, far); break;
      case 'fowl': poseFowl(e, u, mo, p, dt, t, far); break;
      case 'penguin': posePenguin(e, u, mo, p, dt, t, far); break;
      case 'meerkat': poseMeerkat(e, u, mo, p, dt, t, far); break;
      case 'serpent': poseSerpent(e, u, mo, p, dt, t, far); break;
      case 'sprawl': poseSprawl(e, u, mo, p, dt, t, far); break;
      default: break;
    }
  }

  /* forget measured motion, e.g. after an entity is teleported or re-used */
  function reset(e) {
    if (!e || !e.mo) return;
    const mo = e.mo;
    mo.x = e.g.position.x; mo.z = e.g.position.z; mo.yaw = e.g.rotation.y;
    mo.spd = 0; mo.acc = 0; mo.turn = 0; mo.wd = 0; mo.wy = 0; mo.wt = 0; mo.vi = 0; mo.ti = 0;
  }

  return { animate, reset, stats, profiles: PROFILES };
}
