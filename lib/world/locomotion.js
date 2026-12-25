/* On-foot locomotion: a small, pure, velocity-based character model.
 *
 * The body keeps a horizontal velocity that is steered towards what the input
 * asks for (ground acceleration, braking friction, weaker air control), a
 * sprint that ramps in, slightly slower strafing and backpedalling, a jump with
 * coyote time, input buffering and variable height, and a swim mode with water
 * drag and a stroke surge. No DOM, no three.js, no globals: the game feeds it
 * input and reads the body back, and tests/locomotion.test.mjs pins the numbers.
 *
 * The envelope is fixed by the multiplayer host, which simulates and validates
 * every other player against it: walk 5.8 m/s, sprint 9.5 m/s, jump velocity 7
 * under gravity 20 (apex 1.225 m), swim x0.55. This model never exceeds it.
 *
 *   const m = createMover();
 *   stepMover(m, body, input, env, dt);        // moves body.x/z/jy, sets events
 *   ...resolve collisions on body.x / body.z...
 *   collideMover(m, body, wantX, wantZ);       // kill velocity into the wall
 *
 *   body  = { x, z, jy, jv, kx, kz, walkT }    (the game's player object `P`)
 *   input = { ix, iy, yaw, sprint, jump }      ix right, iy forward, |i| <= 1
 *   env   = { inWater, heavy, tower, ctl }     heavy: carry multiplier (1 = none),
 *                                              tower: low ceiling, ctl: 0..1 control
 *                                              left after being flung
 *
 * After a step the mover reports what happened this frame:
 *   m.jumped  true on the frame a jump starts
 *   m.landed  impact speed in m/s on the frame the feet touch down, else 0
 *   m.step    1 or 2 (left/right foot) on a footfall, else 0
 *   m.stroke  true on the frame a swim stroke starts
 *   m.speed, m.fwd, m.side   horizontal speed and its forward/right parts
 *   m.grounded, m.sprintK (0..1), m.stride (step-cycle phase = body.walkT)
 */
export const MOVE = {
  WALK: 5.8,
  SPRINT: 9.5,
  GRAVITY: 20,
  JUMP_V: 7,
  JUMP_V_TOWER: 4.2, // indoor floors have a low ceiling
  JUMP_V_SWIM: 4, // a stroke upwards
  TOWER_CEIL: 1.0,
  SWIM: 0.55,
  HEAVY_JUMP: 0.7,
  ACCEL: 36, // m/s2 towards the wanted velocity: 0 -> walk in 0.16 s
  DECEL: 52, // m/s2 braking with no input: walk -> 0 in 0.11 s
  TURN_BOOST: 0.8, // up to +80% acceleration when the input opposes the motion
  AIR_CONTROL: 0.35, // share of ground acceleration left in the air
  AIR_DRAG: 4, // m/s2 lost in the air with no input: momentum carries
  SPRINT_UP: 0.28, // seconds for the sprint to ramp in
  SPRINT_DOWN: 0.18,
  STRAFE: 0.93, // speed share when moving sideways
  BACK: 0.85, // speed share when backpedalling
  COYOTE: 0.1, // seconds a jump is still allowed after the ground is gone
  BUFFER: 0.12, // seconds a jump press is remembered before landing
  JUMP_CUT: 2.4, // gravity multiplier while rising with the button released
  SWIM_ACCEL: 0.45, // water makes starting sluggish
  SWIM_DECEL: 0.22, // and lets you glide to a stop
  SWIM_SURGE: 0.1, // speed dips between strokes
  STEP_RATE: 9, // step-cycle rad/s at walking speed (2 steps per 2*PI)
  STEP_RATE_SPRINT: 12,
};

const TAU = Math.PI * 2;

export function createMover() {
  return {
    vx: 0,
    vz: 0,
    speed: 0,
    fwd: 0,
    side: 0,
    sprintK: 0,
    grounded: true,
    coyote: 0,
    buffer: 0,
    held: false,
    jumping: false,
    stride: 0,
    stepI: 0,
    strokeT: 0,
    jumped: false,
    landed: 0,
    step: 0,
    stroke: false,
  };
}

/* Forget momentum and timers: call after a teleport, respawn, ride or drive. */
export function resetMover(m) {
  m.vx = 0;
  m.vz = 0;
  m.speed = 0;
  m.fwd = 0;
  m.side = 0;
  m.sprintK = 0;
  m.coyote = 0;
  m.buffer = 0;
  m.held = false;
  m.jumping = false;
  m.jumped = false;
  m.landed = 0;
  m.step = 0;
  m.stroke = false;
  return m;
}

/* Top speed the model allows for an input direction (ix right, iy forward). */
export function topSpeed(ix, iy, sprintK, inWater, heavy) {
  const l2 = ix * ix + iy * iy;
  let dir = 1;
  if (l2 > 1e-6) {
    const sx = (ix * ix) / l2;
    const sy = (iy * iy) / l2;
    dir = iy >= 0 ? 1 - (1 - MOVE.STRAFE) * sx : MOVE.STRAFE * sx + MOVE.BACK * sy;
  }
  const h = heavy == null ? 1 : heavy;
  return (MOVE.WALK + (MOVE.SPRINT - MOVE.WALK) * sprintK) * (inWater ? MOVE.SWIM : 1) * h * dir;
}

export function stepMover(m, b, inp, env, dt) {
  m.jumped = false;
  m.landed = 0;
  m.step = 0;
  m.stroke = false;
  if (!(dt > 0)) return m;
  const inW = !!env.inWater;
  const heavy = env.heavy == null ? 1 : env.heavy;
  const ctl = env.ctl == null ? 1 : env.ctl;

  /* ---- jump: buffer the press, forgive a late one, cut a released one ---- */
  const wasGround = b.jy <= 0 && b.jv <= 0;
  if (inp.jump && !m.held) m.buffer = MOVE.BUFFER;
  else m.buffer = Math.max(0, m.buffer - dt);
  m.held = !!inp.jump;
  if (wasGround) {
    m.coyote = MOVE.COYOTE;
    m.jumping = false;
  } else m.coyote = Math.max(0, m.coyote - dt);
  /* a held button keeps hopping (and keeps stroking upwards in water) */
  const wantJump = m.buffer > 0 || inp.jump;
  const canJump = wasGround || (m.coyote > 0 && !m.jumping && b.jv <= 0.5);
  if (wantJump && canJump) {
    b.jv = (env.tower ? MOVE.JUMP_V_TOWER : inW ? MOVE.JUMP_V_SWIM : MOVE.JUMP_V) * (heavy === 1 ? 1 : MOVE.HEAVY_JUMP);
    if (b.jy < 0) b.jy = 0;
    m.buffer = 0;
    m.coyote = 0;
    m.jumping = true;
    m.jumped = true;
  }
  const airborne = b.jy > 0 || b.jv > 0;
  if (airborne) {
    /* exact integration, so the apex does not depend on the frame rate */
    /* (a released button cuts a jump short, never a knock-back: ctl < 1 while flung) */
    const g = MOVE.GRAVITY * (ctl === 1 && m.jumping && !inp.jump && b.jv > 0 && !inW && !env.tower ? MOVE.JUMP_CUT : 1);
    const v0 = b.jv;
    b.jy += v0 * dt - 0.5 * g * dt * dt;
    b.jv = v0 - g * dt;
    if (env.tower && b.jy > MOVE.TOWER_CEIL) {
      b.jy = MOVE.TOWER_CEIL;
      if (b.jv > 0) b.jv = 0;
    }
    if (b.jy <= 0) {
      m.landed = Math.max(0.01, -b.jv);
      b.jy = 0;
      b.jv = 0;
      m.jumping = false;
    }
  } else {
    b.jy = 0;
    b.jv = 0;
  }
  const grounded = b.jy <= 0;
  m.grounded = grounded;

  /* ---- horizontal: steer the velocity towards what the input wants ---- */
  let ix = inp.ix || 0;
  let iy = inp.iy || 0;
  let il = Math.hypot(ix, iy);
  if (il > 1) {
    ix /= il;
    iy /= il;
    il = 1;
  }
  const hasInput = il > 0.05;
  const wantSprint = !!inp.sprint && heavy === 1 && hasInput;
  m.sprintK = wantSprint ? Math.min(1, m.sprintK + dt / MOVE.SPRINT_UP) : Math.max(0, m.sprintK - dt / MOVE.SPRINT_DOWN);

  /* swimming advances in strokes: a surge, then a glide */
  let surge = 1;
  if (inW && grounded) {
    if (hasInput) {
      const before = m.strokeT;
      m.strokeT += dt * 1.15;
      if (Math.floor(m.strokeT) !== Math.floor(before)) m.stroke = true;
    }
    surge = 1 - MOVE.SWIM_SURGE * (0.5 + 0.5 * Math.cos(m.strokeT * TAU));
  }

  const sy = Math.sin(inp.yaw || 0);
  const cy = Math.cos(inp.yaw || 0);
  let wx = 0;
  let wz = 0;
  if (hasInput) {
    const top = topSpeed(ix, iy, m.sprintK, inW, heavy) * ctl * surge;
    /* forward is (-sin yaw, -cos yaw), right is (cos yaw, -sin yaw) */
    wx = (-sy * iy + cy * ix) * top;
    wz = (-cy * iy - sy * ix) * top;
  }
  const dvx = wx - m.vx;
  const dvz = wz - m.vz;
  const dv = Math.hypot(dvx, dvz);
  if (dv > 1e-6) {
    let rate;
    /* flung by a bull or bucked off: the legs are not under you, so your own
       momentum goes at once and only the knockback carries you */
    if (ctl < 1) rate = MOVE.DECEL;
    else if (hasInput) {
      const vl = Math.hypot(m.vx, m.vz);
      const wl = Math.hypot(wx, wz);
      const cos = vl > 0.2 && wl > 0.2 ? (m.vx * wx + m.vz * wz) / (vl * wl) : 1;
      rate = MOVE.ACCEL * (1 + MOVE.TURN_BOOST * (1 - cos) * 0.5) * (0.5 + 0.5 * heavy);
      if (!grounded) rate *= MOVE.AIR_CONTROL;
      else if (inW) rate *= MOVE.SWIM_ACCEL;
    } else if (!grounded) rate = MOVE.AIR_DRAG;
    else rate = MOVE.DECEL * (inW ? MOVE.SWIM_DECEL : 1);
    const stepV = rate * dt;
    if (dv <= stepV) {
      m.vx = wx;
      m.vz = wz;
    } else {
      m.vx += (dvx / dv) * stepV;
      m.vz += (dvz / dv) * stepV;
    }
  }
  /* knockback rides on top of the walk and bleeds off as before */
  b.x += (m.vx + (b.kx || 0)) * dt;
  b.z += (m.vz + (b.kz || 0)) * dt;
  const kd = Math.pow(b.jy > 0 ? 0.35 : 0.01, dt);
  b.kx = (b.kx || 0) * kd;
  b.kz = (b.kz || 0) * kd;

  measure(m, sy, cy);
  cycle(m, b, grounded, inW, dt);
  return m;
}

function measure(m, sy, cy) {
  m.speed = Math.hypot(m.vx, m.vz);
  m.fwd = -sy * m.vx - cy * m.vz;
  m.side = cy * m.vx - sy * m.vz;
}

/* The step cycle: body.walkT drives the legs (one stride = 2*PI = two steps)
   and advances with the distance actually covered, so feet never skate. */
function cycle(m, b, grounded, inW, dt) {
  const v = m.speed;
  const moving = v > 0.35 && (grounded || inW);
  let w = b.walkT || 0;
  if (moving) {
    const rate =
      v <= MOVE.WALK
        ? (MOVE.STEP_RATE * v) / MOVE.WALK
        : MOVE.STEP_RATE + ((MOVE.STEP_RATE_SPRINT - MOVE.STEP_RATE) * (v - MOVE.WALK)) / (MOVE.SPRINT - MOVE.WALK);
    w += rate * (inW ? 1.5 : 1) * dt;
    /* a foot lands when its leg is furthest forward: walkT = PI/2 + n*PI */
    const si = Math.floor(w / Math.PI + 0.5);
    if (si !== m.stepI) {
      if (si > m.stepI && grounded && !inW && v > 0.8) m.step = si & 1 ? 1 : 2;
      m.stepI = si;
    }
  } else if (grounded || inW) {
    /* standing still: ease the legs to the nearest neutral pose */
    const rest = Math.round(w / Math.PI) * Math.PI;
    w += (rest - w) * Math.min(1, dt * 12);
    if (w > TAU * 64) w -= TAU * 64;
    m.stepI = Math.floor(w / Math.PI + 0.5);
  }
  b.walkT = w;
  m.stride = w;
}

/* After the game has pushed the body out of walls, animals and cars: drop the
   part of the velocity that points into whatever blocked it, so the player
   slides along walls and does not store speed while pressing against one. */
export function collideMover(m, b, wantX, wantZ, yaw) {
  const cx = b.x - wantX;
  const cz = b.z - wantZ;
  const c = Math.hypot(cx, cz);
  if (c < 1e-5) return false;
  const nx = cx / c;
  const nz = cz / c;
  const vn = m.vx * nx + m.vz * nz;
  if (vn < 0) {
    m.vx -= nx * vn;
    m.vz -= nz * vn;
    measure(m, Math.sin(yaw || 0), Math.cos(yaw || 0));
  }
  return true;
}

/* What the walk looks like on the wire: the velocity as a share of the speed
   the host uses for this input ({ax, ay} in the player's own frame, -1..1).
   A host that integrates ax/ay * (sprint ? SPRINT : WALK) reproduces the
   client's ramps, directional speeds and swim drag instead of drifting. */
export function wireInput(m, sprint, out) {
  const base = sprint ? MOVE.SPRINT : MOVE.WALK;
  const o = out || {};
  o.ax = Math.max(-1, Math.min(1, m.side / base));
  o.ay = Math.max(-1, Math.min(1, m.fwd / base));
  return o;
}
