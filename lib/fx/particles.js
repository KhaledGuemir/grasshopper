/* Pooled particles: every speck in the game in two draw calls.
 *
 * Two InstancedMesh pools with per-instance colour, fixed capacity, no
 * allocation after construction:
 *   chips  opaque little boxes: bursts, droplets, impact chips, feathers, tufts
 *   soft   translucent camera-facing discs and flat rings: dust, mist, ripples
 * Live particles are kept packed at the front of each pool, so the instance
 * count is the live count and an idle system draws nothing at all.
 *
 *   const fx = createParticles({ THREE, scene });
 *   fx.burst(x, y, z, 0xffd76a, 12);          // the classic pop, same call as before
 *   fx.footstep(x, y, z, 'sand', speedK, dx, dz);
 *   fx.landing(x, y, z, 'grass', impact);
 *   fx.splash(x, y, z, power);                // droplets + ripple rings + mist
 *   fx.ripple(x, y, z, size);
 *   fx.chips(x, y, z, color, n, dx, dy, dz, speed);
 *   fx.feathers(x, y, z, color, n);
 *   fx.dust(x, y, z, color, n, spread, rise, size);
 *   fx.update(dt, camera);                    // once per frame, for every role
 *   fx.setLight(r, g, b);                     // ambient light colour, 0..1 each
 *   fx.clear();  fx.count;  fx.stats;
 *
 * Randomness here is Math.random() on purpose: effects must never draw from
 * the seeded world stream.
 */
const CF = 18; // floats per chip
const SF = 16; // floats per soft particle
const rnd = (a, b) => a + Math.random() * (b - a);

/* What each kind of ground throws up: dust colour, chip colour, how dusty. */
export const GROUND_FX = {
  grass: { dust: 0xb9b08a, chip: 0x6bba48, amount: 0.55, chips: 1 },
  sand: { dust: 0xe6d59a, chip: 0xddca8b, amount: 1, chips: 1 },
  snow: { dust: 0xf4f8fb, chip: 0xffffff, amount: 0.9, chips: 2 },
  savanna: { dust: 0xd9c48a, chip: 0xc9a85a, amount: 0.9, chips: 1 },
  dirt: { dust: 0xb59a72, chip: 0x8f7650, amount: 0.8, chips: 1 },
  stone: { dust: 0xc8c4ba, chip: 0x9a968c, amount: 0.3, chips: 0 },
  wood: { dust: 0xbfa37a, chip: 0x8a5a2b, amount: 0.3, chips: 0 },
  water: { dust: 0xdff2ff, chip: 0xbfe6ff, amount: 0, chips: 0 },
};

export function createParticles(opts) {
  const THREE = opts.THREE;
  const scene = opts.scene;
  const maxChips = opts.maxChips || 640;
  const maxSoft = opts.maxSoft || 320;
  let quality = opts.low ? 0.5 : 1;
  let enabled = true;

  /* ---- chips: opaque boxes ---- */
  const chip = new Float32Array(maxChips * CF);
  let nChip = 0;
  const chipMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xffffff }), maxChips);
  chipMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  chipMesh.instanceColor = new THREE.BufferAttribute(new Float32Array(maxChips * 3), 3);
  chipMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  const chipM = chipMesh.instanceMatrix.array;
  const chipC = chipMesh.instanceColor.array;

  /* ---- soft: translucent discs and rings ---- */
  const soft = new Float32Array(maxSoft * SF);
  let nSoft = 0;
  const softGeo = new THREE.PlaneGeometry(1, 1);
  const softFx = new THREE.InstancedBufferAttribute(new Float32Array(maxSoft * 2), 2);
  softFx.setUsage(THREE.DynamicDrawUsage);
  softGeo.setAttribute('iFx', softFx);
  const softMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false, side: THREE.DoubleSide });
  /* per-instance opacity and shape (0 = disc, 1 = ring), drawn procedurally */
  softMat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 iFx;\nvarying vec2 vFx;\nvarying vec2 vPuv;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFx = iFx;\nvPuv = uv;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vFx;\nvarying vec2 vPuv;')
      .replace(
        'vec4 diffuseColor = vec4( diffuse, opacity );',
        [
          'vec4 diffuseColor = vec4( diffuse, opacity );',
          'float pr = length( vPuv * 2.0 - 1.0 );',
          'float pDisc = 1.0 - smoothstep( 0.62, 1.0, pr );',
          'float pRing = smoothstep( 0.66, 0.8, pr ) * ( 1.0 - smoothstep( 0.9, 1.0, pr ) );',
          'diffuseColor.a *= vFx.x * mix( pDisc, pRing, vFx.y );',
          'if ( diffuseColor.a < 0.004 ) discard;',
        ].join('\n'),
      );
  };
  softMat.customProgramCacheKey = () => 'wc-soft-particles';
  const softMesh = new THREE.InstancedMesh(softGeo, softMat, maxSoft);
  softMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  softMesh.instanceColor = new THREE.BufferAttribute(new Float32Array(maxSoft * 3), 3);
  softMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  const softM = softMesh.instanceMatrix.array;
  const softC = softMesh.instanceColor.array;
  const softA = softFx.array;

  [chipMesh, softMesh].forEach((m) => {
    m.count = 0;
    m.visible = false;
    m.frustumCulled = false;
    m.castShadow = false;
    m.receiveShadow = false;
    m.matrixAutoUpdate = false;
    m.userData.noCull = true;
    scene.add(m);
  });
  softMesh.renderOrder = 6; /* after the water and the shore foam */
  /* matrices are written straight into the buffers: fill the constant cells once */
  for (let i = 0; i < maxChips; i++) chipM[i * 16 + 15] = 1;
  for (let i = 0; i < maxSoft; i++) softM[i * 16 + 15] = 1;

  let chipColorDirty = false;
  let softColorDirty = false;

  /* The specks are unlit, so they take the colour of the light themselves:
     dust at midnight must not glow like dust at noon. `glow` (0..1) keeps a
     share of full brightness for sparks and loot bursts. */
  let lightR = 1;
  let lightG = 1;
  let lightB = 1;
  let glow = 0;
  function putColor(arr, i, hex, shade) {
    const k = (shade == null ? 1 : shade) / 255;
    arr[i * 3] = ((hex >> 16) & 255) * k * (lightR + (1 - lightR) * glow);
    arr[i * 3 + 1] = ((hex >> 8) & 255) * k * (lightG + (1 - lightG) * glow);
    arr[i * 3 + 2] = (hex & 255) * k * (lightB + (1 - lightB) * glow);
  }

  /* One chip. s* is the box size, grav/drag shape the flight, w* tumble it. */
  function addChip(x, y, z, vx, vy, vz, life, sx, sy, sz, grav, drag, wx, wy, color, shade) {
    if (!enabled) return;
    let i = nChip;
    if (i >= maxChips) i = (Math.random() * maxChips) | 0; /* full: recycle one */
    else nChip++;
    const o = i * CF;
    chip[o] = x;
    chip[o + 1] = y;
    chip[o + 2] = z;
    chip[o + 3] = vx;
    chip[o + 4] = vy;
    chip[o + 5] = vz;
    chip[o + 6] = life;
    chip[o + 7] = life;
    chip[o + 8] = sx;
    chip[o + 9] = sy;
    chip[o + 10] = sz;
    chip[o + 11] = grav;
    chip[o + 12] = drag;
    chip[o + 13] = wx ? Math.random() * 6.283 : 0;
    chip[o + 14] = wy ? Math.random() * 6.283 : 0;
    chip[o + 15] = wx;
    chip[o + 16] = wy;
    chip[o + 17] = 0;
    putColor(chipC, i, color, shade);
    chipColorDirty = true;
  }

  /* One soft particle. shape 0 disc / 1 ring; flat lies on the ground or water. */
  function addSoft(x, y, z, vx, vy, vz, life, size0, size1, grav, drag, alpha, shape, flat, color, shade) {
    if (!enabled) return;
    let i = nSoft;
    if (i >= maxSoft) i = (Math.random() * maxSoft) | 0;
    else nSoft++;
    const o = i * SF;
    soft[o] = x;
    soft[o + 1] = y;
    soft[o + 2] = z;
    soft[o + 3] = vx;
    soft[o + 4] = vy;
    soft[o + 5] = vz;
    soft[o + 6] = life;
    soft[o + 7] = life;
    soft[o + 8] = size0;
    soft[o + 9] = size1;
    soft[o + 10] = grav;
    soft[o + 11] = drag;
    soft[o + 12] = alpha;
    soft[o + 13] = shape;
    soft[o + 14] = flat;
    soft[o + 15] = 0;
    putColor(softC, i, color, shade);
    softColorDirty = true;
  }

  const count = (n) => Math.max(0, Math.round(n * quality));

  /* ---- emitters ---- */

  /* The original pop: n boxes thrown up and out, shrinking as they fall. */
  function burst(x, y, z, color, n) {
    const c = Math.max(n > 0 ? 1 : 0, count(n));
    glow = 0.55; /* bursts mark events (loot, hits, finds): they stay readable at night */
    for (let i = 0; i < c; i++) {
      const s = rnd(0.13, 0.2);
      addChip(x, y, z, rnd(-4, 4), rnd(2, 6), rnd(-4, 4), rnd(0.4, 0.8), s, s, s, 18, 0, rnd(-7, 7), rnd(-7, 7), color, rnd(0.86, 1.06));
    }
    glow = 0;
  }

  /* Soft puffs that drift, swell and fade. */
  function dust(x, y, z, color, n, spread, rise, size) {
    const c = count(n);
    const sp = spread == null ? 0.6 : spread;
    const sz = size == null ? 0.5 : size;
    for (let i = 0; i < c; i++) {
      const a = Math.random() * 6.283;
      const v = rnd(0.2, 1) * sp;
      addSoft(x + Math.cos(a) * 0.1, y + rnd(0, 0.08), z + Math.sin(a) * 0.1, Math.cos(a) * v, rnd(0.25, 0.8) * (rise == null ? 1 : rise), Math.sin(a) * v,
        rnd(0.45, 0.85), sz * rnd(0.35, 0.55), sz * rnd(1, 1.5), -0.2, 2.2, rnd(0.32, 0.5), 0, 0, color, rnd(0.92, 1.05));
    }
  }

  /* A foot coming down: a small puff kicked backwards, plus grains or blades. */
  function footstep(x, y, z, kind, speedK, dx, dz) {
    const g = GROUND_FX[kind] || GROUND_FX.grass;
    if (g.amount <= 0) return;
    const k = Math.max(0.3, speedK || 1);
    const n = count(g.amount * (1.2 + k * 1.6));
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.283;
      const v = rnd(0.15, 0.6);
      addSoft(x + rnd(-0.12, 0.12), y + 0.05, z + rnd(-0.12, 0.12), Math.cos(a) * v - (dx || 0) * 0.7 * k, rnd(0.2, 0.55) + 0.2 * k, Math.sin(a) * v - (dz || 0) * 0.7 * k,
        rnd(0.4, 0.7), rnd(0.14, 0.22), rnd(0.42, 0.68) * (0.7 + 0.3 * k), -0.15, 2.6, rnd(0.2, 0.34) * Math.min(1, 0.55 + g.amount * 0.5), 0, 0, g.dust, rnd(0.93, 1.04));
    }
    const c = count(g.chips * (k > 1.2 ? 2 : 1));
    for (let i = 0; i < c; i++) {
      const blade = kind === 'grass';
      const s = rnd(0.04, 0.07);
      addChip(x + rnd(-0.1, 0.1), y + 0.04, z + rnd(-0.1, 0.1), rnd(-1.1, 1.1) - (dx || 0) * 1.4 * k, rnd(1.2, 2.6), rnd(-1.1, 1.1) - (dz || 0) * 1.4 * k,
        rnd(0.3, 0.55), blade ? s * 0.5 : s, blade ? s * 2.6 : s, blade ? s * 0.5 : s, 12, 0.4, rnd(-9, 9), rnd(-9, 9), g.chip, rnd(0.85, 1.08));
    }
  }

  /* Both feet hitting the ground: a ring of dust rolling outwards. */
  function landing(x, y, z, kind, impact) {
    const g = GROUND_FX[kind] || GROUND_FX.grass;
    const k = Math.max(0.35, Math.min(2.2, (impact || 7) / 7));
    if (kind === 'water') {
      splash(x, y, z, k);
      return;
    }
    const n = count((6 + 8 * k) * Math.max(0.4, g.amount));
    for (let i = 0; i < n; i++) {
      const a = (i / Math.max(1, n)) * 6.283 + rnd(-0.25, 0.25);
      const v = rnd(1.6, 2.9) * (0.6 + 0.4 * k);
      addSoft(x + Math.cos(a) * 0.25, y + 0.06, z + Math.sin(a) * 0.25, Math.cos(a) * v, rnd(0.1, 0.5), Math.sin(a) * v,
        rnd(0.5, 0.85), rnd(0.2, 0.3), rnd(0.6, 0.95) * (0.75 + 0.25 * k), -0.1, 3.4, rnd(0.26, 0.42) * Math.min(1, 0.5 + g.amount * 0.5), 0, 0, g.dust, rnd(0.93, 1.04));
    }
    const c = count(g.chips * (2 + 3 * k));
    for (let i = 0; i < c; i++) {
      const a = Math.random() * 6.283;
      const v = rnd(1.2, 3) * k;
      const s = rnd(0.045, 0.085);
      addChip(x + Math.cos(a) * 0.2, y + 0.05, z + Math.sin(a) * 0.2, Math.cos(a) * v, rnd(1.5, 3.4) * (0.7 + 0.3 * k), Math.sin(a) * v,
        rnd(0.35, 0.65), s, kind === 'grass' ? s * 2.4 : s, s, 14, 0.3, rnd(-9, 9), rnd(-9, 9), g.chip, rnd(0.85, 1.08));
    }
  }

  /* One ring spreading over the surface. */
  function ripple(x, y, z, size, life, alpha) {
    const s = size == null ? 1.6 : size;
    addSoft(x, y, z, 0, 0, 0, life == null ? 1.1 : life, s * 0.25, s * 2, 0, 0, alpha == null ? 0.55 : alpha, 1, 1, 0xf2fbff, 1);
  }

  /* Water thrown up: a crown of droplets, a puff of mist and rings on the surface. */
  function splash(x, y, z, power) {
    const k = Math.max(0.3, Math.min(2.5, power == null ? 1 : power));
    const n = count(8 + 10 * k);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.283;
      const v = rnd(0.8, 2.6) * (0.6 + 0.4 * k);
      const s = rnd(0.05, 0.1);
      addChip(x + Math.cos(a) * 0.15, y + 0.05, z + Math.sin(a) * 0.15, Math.cos(a) * v, rnd(2.4, 5.2) * (0.65 + 0.35 * k), Math.sin(a) * v,
        rnd(0.45, 0.8), s, s * rnd(1, 1.8), s, 16, 0.2, rnd(-6, 6), rnd(-6, 6), i % 3 ? 0xbfe6ff : 0xf4fbff, rnd(0.92, 1.05));
    }
    const m = count(3 + 3 * k);
    for (let i = 0; i < m; i++) {
      const a = Math.random() * 6.283;
      addSoft(x + Math.cos(a) * 0.2, y + 0.12, z + Math.sin(a) * 0.2, Math.cos(a) * rnd(0.3, 1), rnd(0.6, 1.5), Math.sin(a) * rnd(0.3, 1),
        rnd(0.4, 0.7), rnd(0.2, 0.3), rnd(0.6, 0.9) * (0.7 + 0.3 * k), 1.5, 2, rnd(0.25, 0.4), 0, 0, 0xeaf7ff, 1);
    }
    ripple(x, y + 0.03, z, 1.4 * (0.7 + 0.3 * k), 0.9, 0.6);
    ripple(x, y + 0.03, z, 2.3 * (0.7 + 0.3 * k), 1.4, 0.4);
  }

  /* Bits knocked off by a hit, thrown along (dx, dy, dz). */
  function chips(x, y, z, color, n, dx, dy, dz, speed) {
    const c = count(n);
    const sp = speed == null ? 4 : speed;
    for (let i = 0; i < c; i++) {
      const s = rnd(0.05, 0.1);
      addChip(x, y, z, (dx || 0) * sp * rnd(0.4, 1) + rnd(-1.6, 1.6), (dy || 0) * sp * rnd(0.4, 1) + rnd(0.8, 3), (dz || 0) * sp * rnd(0.4, 1) + rnd(-1.6, 1.6),
        rnd(0.3, 0.6), s, s, s, 16, 0.3, rnd(-10, 10), rnd(-10, 10), color, rnd(0.82, 1.08));
    }
  }

  /* Light flakes that flutter down: feathers, fur tufts, petals. */
  function feathers(x, y, z, color, n) {
    const c = count(n);
    for (let i = 0; i < c; i++) {
      const s = rnd(0.07, 0.12);
      addChip(x + rnd(-0.15, 0.15), y + rnd(-0.1, 0.15), z + rnd(-0.15, 0.15), rnd(-2.2, 2.2), rnd(1, 3.2), rnd(-2.2, 2.2),
        rnd(0.8, 1.4), s * 1.5, s * 0.22, s * 0.7, 3.2, 2.6, rnd(-6, 6), rnd(-6, 6), color, rnd(0.9, 1.08));
    }
  }

  /* ---- simulation ---- */
  function update(dt, camera) {
    if (!nChip && !nSoft) {
      if (chipMesh.visible) chipMesh.visible = false;
      if (softMesh.visible) softMesh.visible = false;
      return;
    }
    /* chips */
    for (let i = nChip - 1; i >= 0; i--) {
      const o = i * CF;
      const life = chip[o + 6] - dt;
      if (life <= 0 || chip[o + 1] < -1) {
        nChip--;
        if (i !== nChip) {
          chip.copyWithin(o, nChip * CF, nChip * CF + CF);
          chipC.copyWithin(i * 3, nChip * 3, nChip * 3 + 3);
          chipColorDirty = true;
        }
        continue;
      }
      chip[o + 6] = life;
      const drag = chip[o + 12];
      if (drag) {
        const d = Math.max(0, 1 - drag * dt);
        chip[o + 3] *= d;
        chip[o + 4] *= d;
        chip[o + 5] *= d;
      }
      chip[o + 4] -= chip[o + 11] * dt;
      chip[o] += chip[o + 3] * dt;
      chip[o + 1] += chip[o + 4] * dt;
      chip[o + 2] += chip[o + 5] * dt;
      chip[o + 13] += chip[o + 15] * dt;
      chip[o + 14] += chip[o + 16] * dt;
    }
    for (let i = 0; i < nChip; i++) {
      const o = i * CF;
      const k = Math.max(chip[o + 6] / chip[o + 7], 0);
      const sx = chip[o + 8] * k;
      const sy = chip[o + 9] * k;
      const sz = chip[o + 10] * k;
      const rx = chip[o + 13];
      const ry = chip[o + 14];
      const m = i * 16;
      if (rx || ry) {
        const cx = Math.cos(rx);
        const sn = Math.sin(rx);
        const cy = Math.cos(ry);
        const sY = Math.sin(ry);
        chipM[m] = cy * sx;
        chipM[m + 1] = 0;
        chipM[m + 2] = -sY * sx;
        chipM[m + 4] = sY * sn * sy;
        chipM[m + 5] = cx * sy;
        chipM[m + 6] = cy * sn * sy;
        chipM[m + 8] = sY * cx * sz;
        chipM[m + 9] = -sn * sz;
        chipM[m + 10] = cy * cx * sz;
      } else {
        chipM[m] = sx;
        chipM[m + 1] = 0;
        chipM[m + 2] = 0;
        chipM[m + 4] = 0;
        chipM[m + 5] = sy;
        chipM[m + 6] = 0;
        chipM[m + 8] = 0;
        chipM[m + 9] = 0;
        chipM[m + 10] = sz;
      }
      chipM[m + 12] = chip[o];
      chipM[m + 13] = chip[o + 1];
      chipM[m + 14] = chip[o + 2];
    }
    chipMesh.count = nChip;
    chipMesh.visible = nChip > 0;
    if (nChip) chipMesh.instanceMatrix.needsUpdate = true;
    if (chipColorDirty) {
      chipMesh.instanceColor.needsUpdate = true;
      chipColorDirty = false;
    }

    /* soft */
    for (let i = nSoft - 1; i >= 0; i--) {
      const o = i * SF;
      const life = soft[o + 6] - dt;
      if (life <= 0) {
        nSoft--;
        if (i !== nSoft) {
          soft.copyWithin(o, nSoft * SF, nSoft * SF + SF);
          softC.copyWithin(i * 3, nSoft * 3, nSoft * 3 + 3);
          softColorDirty = true;
        }
        continue;
      }
      soft[o + 6] = life;
      const drag = soft[o + 11];
      if (drag) {
        const d = Math.max(0, 1 - drag * dt);
        soft[o + 3] *= d;
        soft[o + 4] *= d;
        soft[o + 5] *= d;
      }
      soft[o + 4] -= soft[o + 10] * dt;
      soft[o] += soft[o + 3] * dt;
      soft[o + 1] += soft[o + 4] * dt;
      soft[o + 2] += soft[o + 5] * dt;
    }
    if (nSoft) {
      /* camera right and up, so the discs face the viewer */
      const e = camera ? camera.matrixWorld.elements : null;
      const rX = e ? e[0] : 1;
      const rY = e ? e[1] : 0;
      const rZ = e ? e[2] : 0;
      const uX = e ? e[4] : 0;
      const uY = e ? e[5] : 1;
      const uZ = e ? e[6] : 0;
      for (let i = 0; i < nSoft; i++) {
        const o = i * SF;
        const k = Math.max(soft[o + 6] / soft[o + 7], 0); /* 1 -> 0 */
        const age = 1 - k;
        const size = soft[o + 8] + (soft[o + 9] - soft[o + 8]) * (1 - k * k);
        const m = i * 16;
        if (soft[o + 14]) {
          softM[m] = size;
          softM[m + 1] = 0;
          softM[m + 2] = 0;
          softM[m + 4] = 0;
          softM[m + 5] = 0;
          softM[m + 6] = -size;
          softM[m + 8] = 0;
          softM[m + 9] = 1;
          softM[m + 10] = 0;
        } else {
          softM[m] = rX * size;
          softM[m + 1] = rY * size;
          softM[m + 2] = rZ * size;
          softM[m + 4] = uX * size;
          softM[m + 5] = uY * size;
          softM[m + 6] = uZ * size;
          softM[m + 8] = 0;
          softM[m + 9] = 0;
          softM[m + 10] = 1;
        }
        softM[m + 12] = soft[o];
        /* discs stand on their lower edge: a growing puff rolls over the ground
           instead of being cut in half by it */
        softM[m + 13] = soft[o + 1] + (soft[o + 14] ? 0 : size * 0.36);
        softM[m + 14] = soft[o + 2];
        softA[i * 2] = soft[o + 12] * Math.min(1, age * 9) * k;
        softA[i * 2 + 1] = soft[o + 13];
      }
      softMesh.instanceMatrix.needsUpdate = true;
      softFx.needsUpdate = true;
    }
    softMesh.count = nSoft;
    softMesh.visible = nSoft > 0;
    if (softColorDirty) {
      softMesh.instanceColor.needsUpdate = true;
      softColorDirty = false;
    }
  }

  function clear() {
    nChip = 0;
    nSoft = 0;
    chipMesh.count = 0;
    softMesh.count = 0;
    chipMesh.visible = false;
    softMesh.visible = false;
  }

  return {
    burst,
    dust,
    footstep,
    landing,
    splash,
    ripple,
    chips,
    feathers,
    update,
    clear,
    meshes: [chipMesh, softMesh],
    /* the colour of the ambient light, each channel 0..1 (white at noon) */
    setLight(r, g, b) {
      lightR = Math.max(0, Math.min(1.2, r));
      lightG = Math.max(0, Math.min(1.2, g));
      lightB = Math.max(0, Math.min(1.2, b));
    },
    /* 1 = full, 0.5 = half the specks (phones, low-power GPUs), 0 = off */
    setQuality(q) {
      quality = Math.max(0, Math.min(1, Number(q) || 0));
      enabled = quality > 0;
    },
    get count() {
      return nChip + nSoft;
    },
    get stats() {
      return { chips: nChip, soft: nSoft, maxChips, maxSoft, drawCalls: (nChip ? 1 : 0) + (nSoft ? 1 : 0) };
    },
  };
}
