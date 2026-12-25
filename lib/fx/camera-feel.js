/* Camera feel: everything the view does besides pointing where the player looks.
 *
 * Springs and envelopes layered on top of the game's own camera placement:
 * a head bob locked to the step cycle, a landing dip scaled by impact speed,
 * a sprint FOV kick, a lean into strafes, recoil/damage kicks, trauma-based
 * shake, idle breathing, a third-person spring arm and a lagging car chase
 * camera. It also drives the first-person view model (sway, bob, recoil).
 *
 * Look input is never smoothed or delayed: yaw and pitch are applied exactly
 * as given, and everything here is a small additive offset that settles to
 * zero, so the aim stays 1:1 with the mouse or the touch drag.
 *
 *   const cam = createCameraFeel({ camera, baseFov: 70 });
 *   cam.update(dt, s);            // s: see `update` below; once per frame
 *   cam.applyFirst(x, y, z, pitch, yaw, roll);
 *   cam.applyThird(dt, px, py, pz, yaw, pitch, dist, floorY, clip);   // clip(x, y, z, position, dt) may pull it in
 *   cam.applyCar(dt, x, y, z, heading, speed, topSpeed);
 *   cam.applyViewModel(group);    // sway/bob/recoil for the first-person rigs
 *   cam.land(impact); cam.jump(); cam.kick(pitch, yaw, roll);
 *   cam.shake(amount); cam.rumble(level); cam.recoil(power);
 */
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const TAU = Math.PI * 2;

/* A damped spring: x'' = -k(x - target) - c x'. Sub-stepped so a long frame
   (a hitch, a background tab) can never make it explode. */
function spring(s, target, omega, zeta, dt) {
  const n = dt > 1 / 90 ? Math.ceil(dt * 90) : 1;
  const h = dt / n;
  const k = omega * omega;
  const c = 2 * zeta * omega;
  for (let i = 0; i < n; i++) {
    s.v += (-k * (s.x - target) - c * s.v) * h;
    s.x += s.v * h;
  }
  return s.x;
}
const sp = () => ({ x: 0, v: 0 });

export function createCameraFeel(opts) {
  const camera = opts.camera;
  let baseFov = opts.baseFov || 70;
  /* players who ask the system for less motion get a much calmer camera */
  let motion = opts.reduced ? 0.3 : 1;

  const landY = sp(); // vertical dip after a landing
  const rollS = sp(); // lean into strafes
  const kP = sp(); // pitch kick
  const kY = sp(); // yaw kick
  const kR = sp(); // roll kick
  const fovS = sp(); // extra field of view
  const swayX = sp(); // view model lag behind a turn
  const swayY = sp();
  const gun = sp(); // recoil travel, 0..~1
  const vmY = sp(); // view model vertical inertia
  const pivX = sp(); // third-person pivot
  const pivY = sp();
  const pivZ = sp();
  const armD = sp();
  const carH = sp(); // car chase heading lag
  const carX = sp();
  const carY = sp();
  const carZ = sp();
  let pivInit = false;
  let carInit = false;
  /* which update the arm and the chase camera were last used in: coming back
     to either after a break starts from the body instead of gliding across */
  let frameNo = 0;
  let thirdAt = -9;
  let carAt = -9;

  let amp = 0; // bob envelope 0..1.x
  let bobY = 0;
  let bobX = 0;
  let bobR = 0;
  let bobP = 0;
  let breathe = 0;
  let trauma = 0;
  let floor = 0; // rumble floor: a continuous source such as a tornado
  let shP = 0;
  let shY = 0;
  let shR = 0;
  let shX = 0;
  let shV = 0;
  let time = 0;
  let lastYaw = null;
  let lastPitch = 0;
  let swimK = 0;
  let sprintK = 0;
  let fallV = 0;
  let stridePh = 0;

  /* s = { speed, side, sprintK, grounded, stride, onFoot, swim (0..1), jv,
           yaw, pitch, walk (m/s), sprint (m/s), fovExtra } */
  function update(dt, s) {
    time += dt;
    frameNo++;
    const walk = s.walk || 5.8;
    const sprint = s.sprint || 9.5;
    const onFoot = !!s.onFoot;
    const speed = onFoot ? s.speed || 0 : 0;
    stridePh = s.stride || 0;
    sprintK = s.sprintK || 0;
    swimK = s.swim || 0;
    fallV = s.jv || 0;

    /* bob envelope follows the pace; no bob in the air or when swimming */
    const want = onFoot && s.grounded && swimK < 0.4 ? clamp(speed / walk, 0, sprint / walk) : 0;
    amp += (want - amp) * Math.min(1, dt * (want > amp ? 9 : 7));
    const sn = Math.sin(stridePh);
    const c2 = Math.cos(stridePh * 2);
    const run = clamp((amp - 1) / (sprint / walk - 1), 0, 1);
    /* highest as the legs pass, lowest as a foot lands (sin = +-1) */
    bobY = c2 * (0.026 + 0.02 * run) * Math.min(1, amp) * motion;
    bobX = sn * (0.016 + 0.012 * run) * Math.min(1, amp) * motion;
    bobR = -sn * (0.0035 + 0.003 * run) * Math.min(1, amp) * motion;
    bobP = Math.cos(stridePh * 2 + 0.6) * 0.0028 * Math.min(1, amp) * motion;

    /* idle breathing fades in when standing still */
    const still = onFoot && speed < 0.4 ? 1 : 0;
    breathe += (still - breathe) * Math.min(1, dt * 1.5);

    spring(landY, 0, 15, 0.5, dt);
    spring(rollS, onFoot ? -clamp((s.side || 0) / walk, -1.6, 1.6) * 0.022 * motion : 0, 13, 1, dt);
    spring(kP, 0, 24, 0.55, dt);
    spring(kY, 0, 24, 0.6, dt);
    spring(kR, 0, 20, 0.5, dt);
    spring(gun, 0, 26, 0.48, dt);

    /* the sprint opens the field of view a little, eased both ways */
    const over = clamp((speed - walk) / (sprint - walk), 0, 1);
    const fovWant = (over * over * (3 - 2 * over) * 6 + (s.fovExtra || 0)) * (0.4 + 0.6 * motion);
    spring(fovS, fovWant, 9, 1, dt);
    const fov = baseFov + fovS.x;
    if (Math.abs(camera.fov - fov) > 0.01) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }

    /* trauma: squared for shake, so small knocks stay subtle */
    trauma = Math.max(0, trauma - dt * 1.5);
    const tr = Math.min(1, Math.max(trauma, floor));
    floor = Math.max(0, floor - dt * 2);
    const sh = tr * tr * motion;
    if (sh > 0.0004) {
      const t = time;
      shP = sh * 0.03 * (Math.sin(t * 41.3 + 1.3) * 0.6 + Math.sin(t * 67.9 + 4.1) * 0.4);
      shY = sh * 0.03 * (Math.sin(t * 37.1 + 2.7) * 0.6 + Math.sin(t * 59.3 + 0.4) * 0.4);
      shR = sh * 0.045 * (Math.sin(t * 33.7 + 5.2) * 0.6 + Math.sin(t * 71.1 + 3.3) * 0.4);
      shX = sh * 0.05 * (Math.sin(t * 45.7 + 0.9) * 0.6 + Math.sin(t * 63.1 + 2.2) * 0.4);
      shV = sh * 0.05 * (Math.sin(t * 39.9 + 3.9) * 0.6 + Math.sin(t * 57.7 + 5.7) * 0.4);
    } else shP = shY = shR = shX = shV = 0;

    /* view model: lag behind a turn, then catch up */
    const yaw = s.yaw || 0;
    const pitch = s.pitch || 0;
    if (lastYaw == null) {
      lastYaw = yaw;
      lastPitch = pitch;
    }
    let dy = (yaw - lastYaw) % TAU;
    if (dy > Math.PI) dy -= TAU;
    if (dy < -Math.PI) dy += TAU;
    const dp = pitch - lastPitch;
    lastYaw = yaw;
    lastPitch = pitch;
    if (dt > 0) {
      /* the rig is nudged opposite to the turn; the spring pulls it back */
      swayX.v += clamp(dy, -0.25, 0.25) * 2.6;
      swayY.v += clamp(dp, -0.25, 0.25) * 2.2;
    }
    spring(swayX, 0, 15, 0.72, dt);
    spring(swayY, 0, 15, 0.72, dt);
    swayX.x = clamp(swayX.x, -0.09, 0.09);
    swayY.x = clamp(swayY.x, -0.07, 0.07);
    spring(vmY, clamp(-fallV * 0.004, -0.05, 0.05), 16, 0.8, dt);
  }

  /* ---- events ---- */
  function land(impact) {
    const k = clamp(impact / 7, 0.2, 3.5);
    landY.v -= (1.1 + k * 1.9) * (0.5 + 0.5 * motion);
    kP.v -= 0.3 * k * motion; /* the head nods forward */
    if (k > 1.6) trauma = Math.min(1, trauma + (k - 1.6) * 0.22);
  }
  function jump() {
    landY.v -= 0.5 * motion;
    kP.v += 0.05 * motion;
  }
  /* radians per second of impulse: about 1/24 of it shows up as peak angle */
  function kick(pitch, yaw, roll) {
    kP.v += (pitch || 0) * motion;
    kY.v += (yaw || 0) * motion;
    kR.v += (roll || 0) * motion;
  }
  function shake(amount) {
    trauma = Math.min(1, trauma + amount);
  }
  /* a continuous source: call every frame while it lasts with its level 0..1 */
  function rumble(level) {
    if (level > floor) floor = Math.min(1, level);
  }
  let shotAt = -9;
  function recoil(power) {
    const p = clamp(power == null ? 1 : power, 0.3, 2.2);
    /* bullets follow the raw look, so the view must stay on it: in rapid fire
       each shot kicks less, and shake never piles up from shot to shot */
    const k = motion * clamp((time - shotAt) / 0.3, 0.2, 1);
    shotAt = time;
    gun.v += 44 * Math.min(1.4, 0.8 + 0.2 * p);
    kP.v += (0.38 + 0.3 * p) * k;
    kY.v += (Math.random() - 0.5) * 0.3 * p * k;
    trauma = Math.max(trauma, 0.1 + 0.07 * p);
  }

  /* ---- placement ---- */
  /* First person: the game gives eye position and look angles, we add feel. */
  function applyFirst(x, y, z, pitch, yaw, roll) {
    const off = bobX + shX;
    const br = breathe * motion;
    camera.position.set(
      x + Math.cos(yaw) * off,
      y + bobY + landY.x + shV + Math.sin(time * 1.55) * 0.006 * br + swimK * Math.sin(time * 2.2) * 0.05,
      z - Math.sin(yaw) * off,
    );
    camera.rotation.set(
      pitch + kP.x + shP + bobP + Math.sin(time * 1.55 + 0.7) * 0.0022 * br,
      yaw + kY.x + shY,
      roll + rollS.x + kR.x + shR + bobR,
    );
  }

  /* Third person: a spring arm. The pivot trails the body (so the avatar leads
     when it starts to run and the camera settles behind it), the arm length
     eases between targets, and the direction of the arm is the raw look. */
  function applyThird(dt, px, py, pz, yaw, pitch, dist, floorY, clip) {
    if (frameNo - thirdAt > 1) pivInit = false;
    thirdAt = frameNo;
    if (!pivInit || Math.hypot(px - pivX.x, pz - pivZ.x) > 7 || Math.abs(py - pivY.x) > 9) {
      pivX.x = px;
      pivY.x = py;
      pivZ.x = pz;
      pivX.v = pivY.v = pivZ.v = 0;
      armD.x = dist;
      armD.v = 0;
      pivInit = true;
    }
    spring(pivX, px, 24, 1, dt);
    spring(pivZ, pz, 24, 1, dt);
    spring(pivY, py, 15, 0.9, dt);
    spring(armD, dist + sprintK * 0.55, 7, 1, dt);
    const cp = Math.cos(pitch);
    const sn = Math.sin(pitch);
    const d = armD.x;
    const ty = pivY.x + landY.x * 0.5;
    let cy = ty - sn * d + shV;
    if (cy < floorY) cy = floorY;
    camera.position.set(pivX.x + Math.sin(yaw) * cp * d + Math.cos(yaw) * shX, cy, pivZ.x + Math.cos(yaw) * cp * d - Math.sin(yaw) * shX);
    if (clip) clip(pivX.x, ty, pivZ.x, camera.position, dt);
    camera.lookAt(pivX.x, ty, pivZ.x);
    camera.rotation.z += shR * 0.6 + kR.x * 0.5;
  }
  function resetThird() {
    pivInit = false;
  }

  /* Car: the camera swings in behind the car a beat late, falls back as it
     pulls away and widens its view with speed. */
  function applyCar(dt, x, y, z, heading, speed, topSpeed) {
    const k = clamp(Math.abs(speed) / (topSpeed || 27), 0, 1);
    if (frameNo - carAt > 1) carInit = false;
    carAt = frameNo;
    if (!carInit) {
      carH.x = heading;
      carH.v = 0;
      carX.x = x - Math.sin(heading) * 7.6;
      carY.x = y + 3.35;
      carZ.x = z - Math.cos(heading) * 7.6;
      carX.v = carY.v = carZ.v = 0;
      carInit = true;
    }
    /* unwrap, so the camera takes the short way round */
    let dh = (heading - carH.x) % TAU;
    if (dh > Math.PI) dh -= TAU;
    if (dh < -Math.PI) dh += TAU;
    spring(carH, carH.x + dh, 11, 1, dt);
    const back = 7.6 + k * 1.5;
    const up = 3.35 + k * 0.35;
    const h = carH.x;
    spring(carX, x - Math.sin(h) * back, 20, 1, dt);
    spring(carZ, z - Math.cos(h) * back, 20, 1, dt);
    spring(carY, y + up, 9, 1, dt);
    camera.position.set(carX.x + shX, carY.x + shV + landY.x * 0.4, carZ.x);
    camera.lookAt(x + Math.sin(heading) * 1.5, y + 1.0, z + Math.cos(heading) * 1.5);
    camera.rotation.z += shR * 0.7 + kR.x;
    camera.rotation.x += shP * 0.7 + kP.x * 0.6;
  }
  function resetCar() {
    carInit = false;
  }

  /* The first-person rigs hang from one group: sway behind turns, bob with the
     stride (a figure of eight, opposite the head), sink a little on landing. */
  function applyViewModel(g) {
    const a = Math.min(1, amp);
    const sn = Math.sin(stridePh);
    g.position.set(
      swayX.x * 0.55 + sn * 0.007 * a * motion,
      -swayY.x * 0.5 - Math.abs(sn) * 0.008 * a * motion + landY.x * 0.35 + vmY.x - sprintK * 0.014 + Math.sin(time * 1.55 + 1) * 0.0025 * breathe,
      0,
    );
    g.rotation.set(-swayY.x * 0.7 - sprintK * 0.03 + kP.x * -0.4, swayX.x * 0.9, swayX.x * -0.5 + sn * 0.006 * a * motion);
  }

  return {
    /* the shape of the window changed (lib/hud/layout.js) */
    setBaseFov(v) { baseFov = v; },
    update,
    land,
    jump,
    kick,
    shake,
    rumble,
    recoil,
    applyFirst,
    applyThird,
    applyCar,
    applyViewModel,
    resetThird,
    resetCar,
    setMotion(m) {
      motion = clamp(Number(m) || 0, 0, 1);
    },
    /* recoil travel for the gun view model (replaces a linear decay) */
    get gunKick() {
      return clamp(gun.x, -0.15, 1.4);
    },
    get trauma() {
      return Math.max(trauma, floor);
    },
    get fovKick() {
      return fovS.x;
    },
    get bob() {
      return bobY;
    },
    get dip() {
      return landY.x;
    },
  };
}
