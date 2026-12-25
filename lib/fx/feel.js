/* Game feel: one object that makes the player's body answer.
 *
 * It owns the locomotion model, the camera springs, the particle pools, the
 * foley and ambience layers and the HUD cues, and turns what happens to the
 * player into motion, specks and sound. lib/game.js keeps the rules (what a
 * punch does, where the walls are); this decides how it feels.
 *
 *   const feel = createFeel(ctx);
 *
 * ctx (all read live, nothing copied):
 *   THREE, scene, camera, sfx, P, doc
 *   audio()            -> { AC, master, muted, out } | null
 *   ground(x, z)       -> 'grass'|'sand'|'snow'|'savanna'|'dirt'|'stone'|'wood'
 *   waterY(x, z)       -> height of the water surface there
 *   shore(x, z)        -> 0..1 nearness to a sea shore
 *   river(x, z)        -> 0..1 nearness to a river or a lake
 *   biome(x, z)        -> 'desert'|'snow'|'savanna'|null
 *   cave               -> 0 outside .. 1 deep inside a cave
 *   getters: yaw, pitch, clock, state, dayT, storm, flash, third,
 *            tornadoes, bulls, pets, reduced
 *
 * Per frame, from the game:
 *   feel.walk(dt, ix, iy, yaw, sprint, jump, inWater, heavy, tower, ctl)
 *        ...the game resolves collisions on P.x / P.z...
 *   feel.walked(wantX, wantZ, yaw)      footsteps, jump, landing, strokes
 *   feel.drive(dt, car, thr, brake)     car body roll/pitch, dust, engine
 *   feel.frame(dt)                      while playing: water, ride, rumble, world scan
 *   feel.fx.update(dt, camera)          particles, for every netRole
 *   feel.viewUpdate(dt)                 always: camera springs, HUD cues, ambience
 *
 * Events: guestPunch, guestShot, struck, swing, shot, shotHit, killed, hurt, died, respawned, ate,
 *         pickup, chest, thunder, pop, teleported, clear.
 */
import { MOVE, collideMover, createMover, resetMover, stepMover } from '../world/locomotion.js';
import { createCameraFeel } from './camera-feel.js';
import { createParticles } from './particles.js';
import { createFoley } from './foley.js';
import { createAmbience } from './ambience.js';
import { createHudFeel } from './hud-feel.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const TAU = Math.PI * 2;
const FEATHERED = { chicken: 0xf6f2e6, bird: 0xdfe6ee, penguin: 0xf0f3f6, duck: 0xe9e2c8, owl: 0xcbb79a, eagle: 0x6a5238, flamingo: 0xf4a6b4 };

export function createFeel(ctx) {
  const P = ctx.P;
  const sfx = ctx.sfx;
  const camera = ctx.camera;
  const touch = typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1 && typeof matchMedia === 'function' && matchMedia('(pointer:coarse)').matches;
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  const mover = createMover();
  const cam = createCameraFeel({ camera, baseFov: camera.fov, reduced });
  const fx = createParticles({ THREE: ctx.THREE, scene: ctx.scene, low: touch });
  const foley = createFoley(sfx);
  const amb = createAmbience(sfx);
  const hud = createHudFeel(ctx.doc);

  /* reused every frame: no garbage */
  const inp = { ix: 0, iy: 0, yaw: 0, sprint: false, jump: false };
  const env = { inWater: false, heavy: 1, tower: false, ctl: 1 };
  const view = { speed: 0, side: 0, sprintK: 0, grounded: true, stride: 0, onFoot: false, swim: 0, jv: 0, yaw: 0, pitch: 0, walk: MOVE.WALK, sprint: MOVE.SPRINT, fovExtra: 0 };
  const ambEnv = { day: 1, night: false, storm: 0, rain: 0, surf: 0, river: 0, biome: null, indoors: false, cave: 0, high: 0, swim: 0, rush: 0, engine: -1, active: true };

  let walkedAt = -1; /* clock of the last on-foot step */
  let wasInW = false;
  let wasInWInit = false;
  let slowT = 0;
  let rumbleLevel = 0;
  let lastFlash = 0;
  let hoofPh = 0;
  let rush = 0;
  let engine = -1;
  /* car body */
  let carNow = null;
  let carRoll = 0;
  let carRollV = 0;
  let carPitch = 0;
  let carPitchV = 0;
  let carLastSpeed = 0;
  let carAccel = 0;
  let carKind = 'grass';
  let carKindT = 0;
  let dustAcc = 0;

  /* ---- squash and pop on a struck creature (scale only, never materials) ---- */
  const POPS = 6;
  const pops = [];
  for (let i = 0; i < POPS; i++) pops.push({ g: null, t: 0, dur: 0.24, bx: 1, by: 1, bz: 1, lx: 1, ly: 1, lz: 1, amt: 1 });
  function pop(g, amount) {
    if (!g || !g.scale) return;
    let slot = null;
    for (let i = 0; i < POPS; i++) {
      if (pops[i].g === g) {
        /* already popping: restart from its true size */
        slot = pops[i];
        g.scale.set(slot.bx, slot.by, slot.bz);
        break;
      }
      if (!pops[i].g && !slot) slot = pops[i];
    }
    if (!slot) return;
    slot.g = g;
    slot.t = 0;
    slot.amt = amount == null ? 1 : amount;
    slot.bx = slot.lx = g.scale.x;
    slot.by = slot.ly = g.scale.y;
    slot.bz = slot.lz = g.scale.z;
  }
  function updatePops(dt) {
    for (let i = 0; i < POPS; i++) {
      const p = pops[i];
      const g = p.g;
      if (!g) continue;
      const s = g.scale;
      /* someone else resized it (picked up, grown, removed): leave it alone */
      if (!g.parent || Math.abs(s.x - p.lx) > 1e-4 || Math.abs(s.y - p.ly) > 1e-4 || Math.abs(s.z - p.lz) > 1e-4) {
        p.g = null;
        continue;
      }
      p.t += dt;
      const k = p.t / p.dur;
      if (k >= 1) {
        s.set(p.bx, p.by, p.bz);
        p.g = null;
        continue;
      }
      /* squash flat and wide, then spring back past the rest size */
      const w = Math.sin(k * TAU) * (1 - k) * p.amt;
      p.lx = p.bx * (1 + 0.17 * w);
      p.ly = p.by * (1 - 0.24 * w);
      p.lz = p.bz * (1 + 0.17 * w);
      s.set(p.lx, p.ly, p.lz);
    }
  }

  /* ---- on foot ---- */
  function walk(dt, ix, iy, yaw, sprint, jump, inWater, heavy, tower, ctl) {
    /* coming back from a car, a ride, a lift or a tornado: start from rest */
    const now = ctx.clock;
    if (walkedAt < 0 || now - walkedAt > 0.25) {
      resetMover(mover);
      mover.stepI = Math.floor((P.walkT || 0) / Math.PI + 0.5);
    }
    walkedAt = now;
    inp.ix = ix;
    inp.iy = iy;
    inp.yaw = yaw;
    inp.sprint = sprint;
    inp.jump = jump;
    env.inWater = inWater;
    env.heavy = heavy;
    env.tower = tower;
    env.ctl = ctl;
    stepMover(mover, P, inp, env, dt);
  }

  function walked(wantX, wantZ, yaw) {
    collideMover(mover, P, wantX, wantZ, yaw);
    const m = mover;
    if (!m.jumped && !m.landed && !m.step && !m.stroke) return;
    const inW = env.inWater;
    const kind = inW ? 'water' : ctx.ground(P.x, P.z);
    /* the biome islands sit a few centimetres above the home meadow */
    const y = (P.gy || 0) + (P.baseY || 0) + (inW ? ctx.waterY(P.x, P.z) : ctx.biome(P.x, P.z) ? 0.095 : 0.02);
    if (m.jumped) {
      cam.jump();
      if (inW) {
        /* a kick upwards in the water: a ring, and at most a stroke's worth of noise */
        fx.ripple(P.x, y + 0.03, P.z, 1.1, 0.8, 0.45);
        if (sfx.every('swimhop', 0.5)) foley.swim();
      } else {
        foley.jump(kind);
        fx.footstep(P.x, y, P.z, kind, 1.5, 0, 0);
      }
    }
    if (m.landed) {
      cam.land(inW ? m.landed * 0.4 : m.landed);
      if (inW) {
        if (m.landed > 6) {
          fx.splash(P.x, y, P.z, m.landed / 7);
          foley.splash(m.landed / 7);
        } else fx.ripple(P.x, y + 0.03, P.z, 1.3, 0.9, 0.4);
      } else if (m.landed > 2.2) {
        foley.land(kind, m.landed);
        fx.landing(P.x, y, P.z, kind, m.landed);
      }
    }
    if (m.step) {
      const k = m.speed / MOVE.WALK;
      const sp = m.speed || 1;
      /* the puff comes off the foot that just pushed: a little to its side */
      const side = m.step === 1 ? 0.16 : -0.16;
      const fxp = P.x + Math.cos(yaw) * side;
      const fzp = P.z - Math.sin(yaw) * side;
      foley.step(kind, k, m.step);
      fx.footstep(fxp, y, fzp, kind, k, m.vx / sp, m.vz / sp);
    }
    if (m.stroke) {
      foley.swim();
      fx.ripple(P.x, y + 0.03, P.z, 1.5, 1.2, 0.4);
    }
  }

  /* ---- driving: weight transfer, dust and the engine note ---- */
  function drive(dt, car, thr, brake) {
    const g = car.g;
    if (carNow !== car) {
      settleCar();
      carNow = car;
      carRoll = carRollV = carPitch = carPitchV = 0;
      carLastSpeed = car.speed;
      carAccel = 0;
      g.rotation.order = 'YXZ';
      cam.resetCar();
    }
    const v = car.speed;
    const a = dt > 0 ? (v - carLastSpeed) / dt : 0;
    /* a wall or the water's edge flips the speed: that is a crash */
    if (v * carLastSpeed < 0 && Math.abs(carLastSpeed) > 3) {
      const k = Math.min(1.5, Math.abs(carLastSpeed) / 12);
      foley.bump(k);
      cam.shake(0.25 + 0.3 * k);
      cam.kick(-0.9 * k, 0, 0);
      fx.chips(g.position.x + Math.sin(g.rotation.y) * 1.9 * Math.sign(carLastSpeed), 0.6, g.position.z + Math.cos(g.rotation.y) * 1.9 * Math.sign(carLastSpeed), 0xd8d2c4, 7, 0, 0.4, 0, 3);
    }
    carLastSpeed = v;
    carAccel += (clamp(a, -40, 40) - carAccel) * Math.min(1, dt * 10);
    const sk = clamp(Math.abs(v) / 18, 0, 1.5);
    /* lean out of the turn, squat under power, dive under the brake */
    const wantRoll = -car.steer * sk * 0.05 * Math.sign(v || 1);
    const wantPitch = clamp(-carAccel * 0.0032, -0.05, 0.06);
    carRollV += ((wantRoll - carRoll) * 90 - carRollV * 11) * dt;
    carRoll += carRollV * dt;
    carPitchV += ((wantPitch - carPitch) * 110 - carPitchV * 10) * dt;
    carPitch += carPitchV * dt;
    g.rotation.z = carRoll;
    g.rotation.x = carPitch;

    /* what the tyres are on changes slowly: look it up a few times a second */
    carKindT -= dt;
    if (carKindT <= 0) {
      carKindT = 0.12;
      carKind = ctx.ground(g.position.x, g.position.z);
    }
    const kind = carKind;
    const slip = (brake && Math.abs(v) > 7 ? 1.2 : 0) + (Math.abs(a) > 9 && Math.abs(v) < 9 && thr ? 0.8 : 0) + Math.abs(car.steer) * sk * 0.5;
    const loose = kind === 'sand' || kind === 'snow' || kind === 'savanna' || kind === 'dirt' ? 1 : kind === 'grass' ? 0.5 : 0.15;
    dustAcc += dt * (Math.abs(v) > 2 ? (Math.abs(v) / 18) * 9 * loose + slip * 14 * (0.3 + loose) : 0);
    if (dustAcc >= 1) {
      dustAcc = Math.min(dustAcc - 1, 1);
      const h = g.rotation.y;
      const s = Math.random() < 0.5 ? -0.9 : 0.9;
      const back = v >= 0 ? -1.5 : 1.5;
      const wx = g.position.x + Math.sin(h) * back + Math.cos(h) * s;
      const wz = g.position.z + Math.cos(h) * back - Math.sin(h) * s;
      fx.footstep(wx, g.position.y + 0.05, wz, kind === 'stone' || kind === 'wood' ? 'dirt' : kind, 1.5 + slip, Math.sin(h) * Math.sign(v || 1) * 0.5, Math.cos(h) * Math.sign(v || 1) * 0.5);
    }
    if (brake && Math.abs(v) > 9 && sfx.every('skid', 0.24)) foley.skid(Math.abs(v) / 18);
    engine = clamp(Math.abs(v) / 27 * 0.85 + Math.abs(thr) * 0.15, 0, 1);
    rush = Math.max(rush, clamp(Math.abs(v) / 27, 0, 1) * 0.7);
    if (Math.abs(v) > 14) cam.rumble(clamp((Math.abs(v) - 14) / 13, 0, 1) * 0.16 * (0.5 + loose * 0.5));
  }
  /* put the last driven car back on an even keel */
  function settleCar() {
    if (!carNow) return;
    carNow.g.rotation.x = 0;
    carNow.g.rotation.z = 0;
    carNow = null;
    engine = -1;
  }

  /* ---- once a frame while playing ---- */
  function frame(dt) {
    if (carNow && P.car !== carNow) settleCar();
    if (!P.car) engine = -1;

    /* in and out of the water */
    if (!wasInWInit) {
      wasInW = !!P.inW;
      wasInWInit = true;
    } else if (!!P.inW !== wasInW) {
      wasInW = !!P.inW;
      if (ctx.state === 'play' && !P.car) {
        const wy = ctx.waterY(P.x, P.z);
        const power = wasInW ? 0.8 + Math.min(1.2, mover.speed / 6 + Math.abs(P.jv || 0) / 8) : 0.6;
        fx.splash(P.x, wy, P.z, power);
        foley.splash(power);
      }
    }

    /* the rider hears and sees the hooves */
    if (P.ride && !P.ride.bull) {
      const rs = Math.abs(P.ride.rideSpd || 0);
      if (rs > 0.5) {
        const before = hoofPh;
        hoofPh += rs * dt * 0.36;
        if (Math.floor(hoofPh) !== Math.floor(before)) {
          const p = P.ride.g.position;
          const kind = ctx.ground(p.x, p.z);
          foley.hoof(rs / 8);
          fx.footstep(p.x + (Math.random() - 0.5) * 0.6, p.y + 0.03, p.z + (Math.random() - 0.5) * 0.6, kind, 1.4, 0, 0);
        }
        rush = Math.max(rush, clamp(rs / 14, 0, 1) * 0.5);
      }
    } else if (P.ride && P.ride.bull) cam.rumble(0.3);

    /* slow scans: what is shaking the ground, what the world sounds like */
    slowT -= dt;
    if (slowT <= 0) {
      slowT = 0.17;
      let level = 0;
      const T = ctx.tornadoes;
      for (let i = 0; i < T.length; i++) {
        const d = Math.hypot(T[i].x - P.x, T[i].z - P.z);
        const q = clamp(1 - d / 90, 0, 1);
        level = Math.max(level, q * Math.sqrt(q) * 0.65);
      }
      if (P.tornado) level = Math.max(level, 0.72);
      const B = ctx.bulls;
      for (let i = 0; i < B.length; i++) {
        const b = B[i];
        if (b.state !== 'charge' || b.held) continue;
        const d = Math.hypot(b.g.position.x - P.x, b.g.position.z - P.z);
        level = Math.max(level, clamp(1 - d / 16, 0, 1) * 0.4);
      }
      const A = ctx.pets;
      for (let i = 0; i < A.length; i++) {
        const a = A[i];
        if ((a.kind !== 'elephant' && a.kind !== 'rhino') || a.held || !a.moving) continue;
        const d = Math.hypot(a.g.position.x - P.x, a.g.position.z - P.z);
        level = Math.max(level, clamp(1 - d / 11, 0, 1) * 0.2);
      }
      rumbleLevel = level;

      const dayT = ctx.dayT;
      ambEnv.day = clamp(Math.sin(dayT * TAU) * 3 + 0.5, 0, 1);
      /* unlit specks borrow the light of the hour: blue and dim by moonlight,
         grey under a storm, white at noon (the same curve the sky uses) */
      const el = Math.sin(dayT * TAU);
      const sun = clamp(el * 3.2, 0, 1);
      const edge = clamp(1 - Math.abs(el) * 5, 0, 1); /* the warm light of dawn and dusk */
      const lk = (0.3 + 0.7 * sun + 0.18 * edge * (1 - sun)) * (1 - ctx.storm * 0.35);
      fx.setLight(lk * (0.62 + 0.38 * Math.max(sun, edge)), lk * (0.74 + 0.26 * Math.max(sun, edge * 0.6)), lk * (1 - 0.3 * edge * (1 - sun)));
      ambEnv.storm = ctx.storm;
      ambEnv.rain = ctx.storm;
      ambEnv.biome = ctx.biome(P.x, P.z);
      ambEnv.indoors = (P.baseY || 0) > 0.2 || ctx.cave > 0.12;
      ambEnv.cave = ctx.cave || 0;
      ambEnv.high = clamp((P.gy || 0) / 140, 0, 1);
      ambEnv.surf = P.ocean ? 1 : ctx.shore(P.x, P.z);
      ambEnv.river = ctx.river(P.x, P.z);
      ambEnv.swim = P.sw || 0;
    }
    if (rumbleLevel > 0.01) cam.rumble(rumbleLevel);
    /* lightning: a jolt with the flash, the thunder adds its own when it lands */
    const fl = ctx.flash;
    if (fl > lastFlash + 0.5) cam.shake(0.16);
    lastFlash = fl;

    /* air rushing past: a sprint, a fall, a fast car */
    const onFoot = ctx.clock - walkedAt < 0.1;
    if (onFoot) rush = Math.max(rush, clamp((mover.speed - MOVE.WALK) / (MOVE.SPRINT - MOVE.WALK), 0, 1) * 0.35, clamp((-(P.jv || 0) - 9) / 30, 0, 1));
    ambEnv.rush = rush;
    rush = Math.max(0, rush - dt * 1.6);
  }

  /* ---- every frame outside the menu, playing or not: springs settle, the
     vignette fades and the ambient bed keeps breathing on the death screen ---- */
  function viewUpdate(dt) {
    const playing = ctx.state === 'play';
    updatePops(dt);
    if (!playing) {
      ambEnv.rush = 0;
      engine = -1;
    }
    ambEnv.engine = engine;
    ambEnv.active = true;
    amb.update(dt, ambEnv);
    const hp = clamp((P.hp || 0) / (ctx.maxHp || 10), 0, 1);
    hud.update(dt, hp, playing);
    if (hud.beat) foley.heartbeat(hud.lowK);

    const onFoot = playing && ctx.clock - walkedAt < 0.1 && !P.car && !P.ride && !P.tornado && !P.lift;
    view.onFoot = onFoot;
    view.speed = mover.speed;
    view.side = mover.side;
    view.sprintK = onFoot ? mover.sprintK : 0;
    view.grounded = mover.grounded;
    view.stride = mover.stride;
    view.swim = P.sw || 0;
    view.jv = onFoot ? P.jv || 0 : 0;
    view.yaw = ctx.yaw;
    view.pitch = ctx.pitch;
    view.fovExtra = P.car ? clamp(Math.abs(P.car.speed) / 27, 0, 1) * 11 : P.ride ? clamp(Math.abs(P.ride.rideSpd || 0) / 11.5, 0, 1) * 4 : 0;
    cam.update(dt, view);
  }

  /* ---- events ---- */
  /* where a blow meets this creature, above its feet: low on a hen, high on a camel */
  function bodyHeight(a) {
    return a && a.cy ? clamp(a.cy, 0.3, 1.6) : a && a.hopper ? 0.3 : 1;
  }
  /* a blow or a bullet landed on a creature at (x, y, z), thrown along (dx, dz) */
  function struck(a, kind, x, y, z, dx, dz, kill, blade) {
    hud.hit(kill);
    foley.impact(blade ? 1.3 : 1, kill);
    cam.shake(kill ? 0.36 : 0.28);
    cam.kick(kill ? -1.15 : -0.8, (Math.random() - 0.5) * 0.5, (Math.random() - 0.5) * 0.5);
    const feather = FEATHERED[kind];
    if (feather != null) fx.feathers(x, y, z, feather, kill ? 12 : 6);
    else fx.feathers(x, y, z, 0xd9c9a8, kill ? 5 : 3);
    fx.chips(x, y, z, 0xf4efe6, kill ? 6 : 4, dx, 0.3, dz, 3.5);
    if (a && a.g && !kill) pop(a.g, 1);
  }
  /* a fist or a blade swung: air, whether or not it finds anything */
  function swing(blade) {
    foley.whoosh(blade ? 1.5 : 1);
    cam.kick(0.12, blade ? -0.35 : -0.12, blade ? 0.25 : 0);
  }
  /* the trigger was pulled (the bang itself is gunSfx -> foley.gun) */
  function shot(power, hit, kill) {
    cam.recoil(power);
    if (hit) hud.hit(kill);
  }
  /* A guest only asks the host to punch or shoot. Its own arm, camera, crosshair
     and ears answer at once; what the blow did comes back in the snapshots. */
  function guestPunch(a, kind, dx, dz, blade) {
    swing(blade);
    if (!a || !a.g) return;
    const p = a.g.position;
    struck(a, kind, p.x, p.y + bodyHeight(a), p.z, dx, dz, false, blade);
  }
  function guestShot(a, power) {
    shot(power, !!a, false);
    if (a && a.g) shotHit(a, a.g.position.x, a.g.position.y + bodyHeight(a), a.g.position.z, false);
  }
  /* a pellet found a creature at (x, y, z) */
  function shotHit(a, x, y, z, kill) {
    fx.chips(x, y, z, 0xf4efe6, 3, 0, 0.2, 0, 3);
    if (a && a.g && !kill) pop(a.g, 0.6);
  }
  /* an animal went down at (x, y, z): feathers for birds, tufts for the rest */
  function killed(kind, x, y, z) {
    const feather = FEATHERED[kind];
    if (feather != null) fx.feathers(x, y, z, feather, 14);
    else fx.feathers(x, y, z, 0xd9c9a8, 6);
  }
  function hurt(amount, reason) {
    const k = clamp((amount || 1) / 2, 0.4, 2);
    hud.hurt(k);
    foley.hurt(k);
    cam.shake(0.35 + 0.25 * k);
    cam.kick((Math.random() < 0.5 ? -1 : 1) * 1.4 * k, (Math.random() < 0.5 ? -1 : 1) * 1.2 * k, (Math.random() < 0.5 ? -1 : 1) * 2 * k);
    if (reason === 'croc') fx.splash(P.x, ctx.waterY(P.x, P.z), P.z, 1.2);
  }
  function died() {
    foley.death();
    cam.shake(0.5);
    settleCar();
  }
  function respawned() {
    resetMover(mover);
    walkedAt = -1;
    cam.resetThird();
    wasInWInit = false;
    foley.respawn();
  }
  function ate() {
    foley.eat();
  }
  function pickup() {
    foley.pickup();
  }
  function chest(x, z) {
    foley.chest();
    fx.dust(x, 0.5, z, 0xfff0b8, 6, 1.2, 1.6, 0.6);
  }
  function thunder(power) {
    foley.thunder(power);
    cam.shake(0.12 + 0.22 * (power || 0));
  }
  /* forget momentum: the game moved the player somewhere else */
  function teleported() {
    resetMover(mover);
    walkedAt = -1;
    cam.resetThird();
    wasInWInit = false;
  }
  function clear() {
    fx.clear();
    settleCar();
    for (let i = 0; i < POPS; i++) pops[i].g = null;
    teleported();
  }

  /* ---- probes for the headless checks ---- */
  let analyser = null;
  let analyserBuf = null;
  function audioTap() {
    const a = ctx.audio();
    if (!a || !a.AC) return null;
    if (!analyser || analyser.context !== a.AC) {
      try {
        analyser = a.AC.createAnalyser();
        analyser.fftSize = 2048;
        analyserBuf = new Float32Array(analyser.fftSize);
        (a.out || a.master).connect(analyser);
      } catch (_) {
        analyser = null;
      }
    }
    return analyser;
  }
  /* listen to the final mix for `ms` and report its peak and RMS level */
  function audioProbe(ms) {
    const a = ctx.audio();
    const an = audioTap();
    const base = {
      context: a && a.AC ? a.AC.state : 'none',
      muted: !!(a && a.muted),
      master: a && a.master ? a.master.gain.value : null,
      voices: sfx.voices,
      ambience: Object.assign({ built: amb.built }, amb.levels),
    };
    if (!an) return Promise.resolve(base);
    return new Promise((resolve) => {
      let peak = 0;
      let sum = 0;
      let n = 0;
      const end = performance.now() + (ms || 500);
      const iv = setInterval(() => {
        an.getFloatTimeDomainData(analyserBuf);
        for (let i = 0; i < analyserBuf.length; i++) {
          const v = Math.abs(analyserBuf[i]);
          if (v > peak) peak = v;
          sum += v * v;
        }
        n += analyserBuf.length;
        if (performance.now() >= end) {
          clearInterval(iv);
          base.peak = +peak.toFixed(4);
          base.rms = +Math.sqrt(sum / Math.max(1, n)).toFixed(4);
          base.voices = sfx.voices;
          resolve(base);
        }
      }, 20);
    });
  }
  function probe() {
    return {
      speed: mover.speed, fwd: mover.fwd, side: mover.side, vx: mover.vx, vz: mover.vz, sprintK: mover.sprintK,
      grounded: mover.grounded, stride: mover.stride, fovKick: cam.fovKick, trauma: cam.trauma, bob: cam.bob, dip: cam.dip,
      gunKick: cam.gunKick, particles: fx.stats, lowHealth: hud.lowK, voices: sfx.voices,
      pops: pops.reduce((n, p) => n + (p.g ? 1 : 0), 0), popY: pops.reduce((v, p) => (p.g ? p.ly / p.by : v), 1),
    };
  }

  return {
    mover, cam, fx, foley, amb, hud,
    walk, walked, drive, frame, viewUpdate,
    bodyHeight, guestPunch, guestShot, struck, swing, shot, shotHit, killed, hurt, died, respawned, ate, pickup, chest, thunder, pop,
    teleported, clear, probe, audioProbe,
  };
}
