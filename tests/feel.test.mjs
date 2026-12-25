import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createSfx } from '../lib/fx/sfx.js';
import { createParticles, GROUND_FX } from '../lib/fx/particles.js';
import { createCameraFeel } from '../lib/fx/camera-feel.js';
import { createFoley } from '../lib/fx/foley.js';
import { createAmbience } from '../lib/fx/ambience.js';
import { createHudFeel } from '../lib/fx/hud-feel.js';
import { pauseAudioWhenHidden } from '../lib/fx/audio-visibility.js';

/* ---- a counting stand-in for WebAudio ---- */
function fakeAudio() {
  const made = { total: 0, started: 0, stopped: 0, automation: 0 };
  const param = (v) => ({
    value: v,
    setValueAtTime(x) { this.value = x; made.automation++; },
    linearRampToValueAtTime() { made.automation++; },
    exponentialRampToValueAtTime() { made.automation++; },
    setTargetAtTime(x) { this.target = x; made.automation++; },
  });
  const node = (extra) => {
    made.total++;
    return Object.assign({ context: AC, connect() {}, disconnect() {}, start() { made.started++; }, stop() { made.stopped++; if (this.onended) setTimeout(this.onended, 0); } }, extra);
  };
  const AC = {
    currentTime: 0,
    sampleRate: 8000,
    state: 'running',
    createGain: () => node({ gain: param(1) }),
    createOscillator: () => node({ frequency: param(440), type: 'sine' }),
    createBiquadFilter: () => node({ frequency: param(350), Q: param(1), type: 'lowpass' }),
    createStereoPanner: () => node({ pan: param(0) }),
    createBufferSource: () => node({ playbackRate: param(1), buffer: null, loop: false }),
    createBuffer: (ch, len) => ({ getChannelData: () => new Float32Array(len) }),
  };
  const master = AC.createGain();
  made.total = 0;
  return { AC, master, made };
}

test('sfx: rate limiter and buses', () => {
  const a = fakeAudio();
  let muted = false;
  const sfx = createSfx(() => ({ AC: a.AC, master: a.master, muted }));
  assert.equal(sfx.every('moo', 60), true);
  assert.equal(sfx.every('moo', 60), false, 'second call inside the gap is refused');
  assert.equal(sfx.every('baa', 60), true, 'keys are independent');
  const b = sfx.bus('amb', 0.5);
  assert.equal(b.gain.value, 0.5);
  assert.equal(sfx.bus('amb', 0.9), b, 'a bus is created once');
  assert.equal(createSfx(() => null).bus('x'), null, 'no audio, no bus');
  /* the existing API still behaves */
  assert.equal(sfx.tone({ freq: 440, dur: 0.1, vol: 0.2 }), true);
  assert.equal(sfx.noise({ dur: 0.1, vol: 0.2 }), true);
  assert.equal(sfx.voices, 2);
  muted = true;
  assert.equal(sfx.tone({ freq: 440, dur: 0.1, vol: 0.2 }), false, 'muted: nothing starts');
  assert.equal(sfx.audio(), null);
});

test('foley: every sound plays without throwing and within the voice budget', () => {
  const a = fakeAudio();
  const sfx = createSfx(() => ({ AC: a.AC, master: a.master, muted: false }));
  const vols = [];
  const wrap = { ...sfx, tone: (o) => { vols.push(o.vol); return sfx.tone(o); }, noise: (o) => { vols.push(o.vol); return sfx.noise(o); } };
  const foley = createFoley(wrap);
  for (const kind of ['grass', 'sand', 'snow', 'savanna', 'dirt', 'stone', 'wood', 'water']) {
    foley.step(kind, 1, 1);
    foley.step(kind, 1.6, 2);
    foley.land(kind, 7);
    foley.jump(kind);
  }
  ['swim', 'splash', 'whoosh', 'impact', 'hurt', 'heartbeat', 'eat', 'pickup', 'chest', 'gun', 'thunder', 'ding', 'horn', 'hoof', 'skid', 'bump', 'respawn', 'death'].forEach((k) => foley[k](1));
  foley.impact(2, true);
  foley.gun(2.2);
  assert.ok(vols.length > 80);
  for (const v of vols) assert.ok(v > 0 && v <= 1 && Number.isFinite(v), 'volume ' + v);
  assert.ok(sfx.voices <= sfx.maxVoices, 'voice budget holds: ' + sfx.voices);
  /* footsteps stay far below the gun */
  vols.length = 0;
  foley.step('grass', 1, 1);
  const step = Math.max(...vols);
  vols.length = 0;
  foley.gun(1);
  assert.ok(step < Math.max(...vols) * 0.7);
  /* silence when there is no audio at all */
  const dead = createFoley(createSfx(() => null));
  assert.doesNotThrow(() => { dead.step('grass', 1, 1); dead.gun(1); dead.thunder(1); });
});

test('ambience: built once from long-lived nodes, then only gain automation', () => {
  const a = fakeAudio();
  let muted = false;
  const sfx = createSfx(() => ({ AC: a.AC, master: a.master, muted }));
  const amb = createAmbience(sfx);
  const env = { day: 0, storm: 0, rain: 0, surf: 0, river: 0, biome: null, indoors: false, swim: 0, rush: 0, engine: -1, active: true };
  amb.update(1 / 60, env);
  assert.equal(amb.built, true);
  const built = a.made.total;
  assert.ok(built > 20 && built < 90, 'a fixed, small graph: ' + built + ' nodes');
  /* a full night with no birds: ten simulated minutes create no node at all */
  for (let i = 0; i < 60 * 600; i++) {
    env.storm = (i % 3600) / 3600;
    env.surf = Math.abs(Math.sin(i / 500));
    env.river = Math.abs(Math.cos(i / 700));
    env.engine = i % 2000 < 1000 ? Math.abs(Math.sin(i / 90)) : -1;
    env.biome = 'snow';
    amb.update(1 / 60, env);
  }
  assert.equal(a.made.total, built, 'no nodes created while the bed runs');
  assert.ok(amb.levels.wind > 0 && amb.levels.rain >= 0);
  /* automation is throttled: far fewer param writes than frames */
  assert.ok(a.made.automation < 60 * 600 * 2, 'automation calls: ' + a.made.automation);

  /* levels follow the world */
  const calm = { day: 1, storm: 0, surf: 0, river: 0, biome: null, engine: -1 };
  for (let i = 0; i < 30; i++) amb.update(0.1, calm);
  const windCalm = amb.levels.wind;
  assert.equal(amb.levels.crickets, 0, 'no crickets by day');
  assert.equal(amb.levels.surf, 0);
  assert.equal(amb.levels.engine, 0);
  for (let i = 0; i < 30; i++) amb.update(0.1, { day: 1, storm: 1, surf: 1, river: 1, biome: null, engine: 0.5 });
  assert.ok(amb.levels.wind > windCalm * 2, 'a storm is windier');
  assert.ok(amb.levels.rain > 0.02 && amb.levels.surf > 0.1 && amb.levels.river > 0.05 && amb.levels.engine > 0.02);
  for (let i = 0; i < 30; i++) amb.update(0.1, { day: 0, storm: 0, surf: 0, river: 0, biome: null, engine: -1 });
  assert.ok(amb.levels.crickets > 0.01, 'crickets at night');
  /* every level is quiet: the bed can never dominate */
  for (const k of Object.keys(amb.levels)) assert.ok(amb.levels[k] < 0.45, k + ' ' + amb.levels[k]);
  /* muted: no work, no nodes */
  muted = true;
  const before = a.made.total;
  for (let i = 0; i < 600; i++) amb.update(1 / 60, calm);
  assert.equal(a.made.total, before);
  /* birdsong by day uses a few short voices, never more than the budget */
  muted = false;
  for (let i = 0; i < 60 * 120; i++) amb.update(1 / 60, calm);
  assert.ok(a.made.total > before, 'birds sing by day');
  assert.ok(sfx.voices <= sfx.maxVoices);
  /* without audio it is a no-op */
  const none = createAmbience(createSfx(() => null));
  assert.doesNotThrow(() => none.update(0.016, calm));
  assert.equal(none.built, false);
});

test('particles: two pooled instanced meshes, no growth, bounded', () => {
  const scene = new THREE.Scene();
  const fx = createParticles({ THREE, scene, maxChips: 200, maxSoft: 100 });
  assert.equal(scene.children.length, 2, 'the whole system is two meshes');
  assert.ok(scene.children.every((m) => m.isInstancedMesh && m.visible === false && m.count === 0));
  const cam = new THREE.PerspectiveCamera();
  cam.updateMatrixWorld();
  fx.burst(0, 1, 0, 0xff0000, 10);
  fx.footstep(0, 0, 0, 'sand', 1.2, 0, 1);
  fx.landing(0, 0, 0, 'grass', 7);
  fx.splash(0, 0, 0, 1);
  fx.feathers(0, 1, 0, 0xffffff, 6);
  fx.chips(0, 1, 0, 0xffffff, 5, 1, 0, 0, 4);
  fx.dust(0, 0, 0, 0xcccccc, 5);
  fx.ripple(0, 0, 0, 2);
  assert.ok(fx.count > 40);
  fx.update(1 / 60, cam);
  const st = fx.stats;
  assert.equal(st.drawCalls, 2);
  assert.equal(scene.children[0].count, st.chips);
  assert.equal(scene.children[1].count, st.soft);
  assert.equal(scene.children.length, 2, 'spawning adds no objects to the scene');
  /* colours are per instance */
  const col = scene.children[0].instanceColor.array;
  assert.ok(col[0] > 0.8 && col[1] < 0.05 && col[2] < 0.05, 'first chip is the red burst');
  /* overflow recycles instead of growing */
  for (let i = 0; i < 50; i++) fx.burst(0, 1, 0, 0x00ff00, 20);
  for (let i = 0; i < 50; i++) fx.dust(0, 0, 0, 0xcccccc, 10);
  assert.equal(fx.stats.chips, 200);
  assert.equal(fx.stats.soft, 100);
  /* everything dies and the meshes go idle */
  for (let i = 0; i < 240; i++) fx.update(1 / 60, cam);
  assert.equal(fx.count, 0);
  assert.ok(scene.children.every((m) => m.visible === false && m.count === 0));
  /* matrices stay finite */
  fx.burst(1, 2, 3, 0xffffff, 5);
  fx.update(1 / 60, cam);
  const m = scene.children[0].instanceMatrix.array;
  for (let i = 0; i < 16 * 5; i++) assert.ok(Number.isFinite(m[i]));
  assert.ok(Math.abs(m[12] - 1) < 1 && Math.abs(m[14] - 3) < 1, 'instances sit where they were spawned');
  fx.clear();
  assert.equal(fx.count, 0);
  /* quality scales the counts, zero switches the system off */
  fx.setQuality(0.5);
  fx.burst(0, 0, 0, 0xffffff, 20);
  assert.equal(fx.count, 10);
  fx.setQuality(0);
  fx.burst(0, 0, 0, 0xffffff, 20);
  assert.equal(fx.count, 10);
  for (const k of ['grass', 'sand', 'snow', 'savanna', 'dirt', 'stone', 'wood', 'water']) assert.ok(GROUND_FX[k], k);
});

function fakeCamera() {
  return {
    fov: 70,
    projections: 0,
    position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    rotation: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    updateProjectionMatrix() { this.projections++; },
    lookAt() {},
  };
}
const viewState = (o) => Object.assign({ speed: 0, side: 0, sprintK: 0, grounded: true, stride: 0, onFoot: true, swim: 0, jv: 0, yaw: 0, pitch: 0, walk: 5.8, sprint: 9.5, fovExtra: 0 }, o);

test('camera feel: look is applied exactly; offsets are small and settle', () => {
  const camera = fakeCamera();
  const cam = createCameraFeel({ camera, baseFov: 70 });
  /* standing still: yaw exact, pitch within the breathing */
  for (let i = 0; i < 200; i++) cam.update(1 / 60, viewState({ yaw: 1.234, pitch: -0.3 }));
  cam.applyFirst(1, 1.7, 2, -0.3, 1.234, 0);
  assert.equal(camera.rotation.y, 1.234);
  assert.ok(Math.abs(camera.rotation.x + 0.3) < 0.004);
  /* a sudden turn is not smoothed: the very next frame has the new yaw */
  cam.update(1 / 60, viewState({ yaw: 2.5, pitch: 0.4 }));
  cam.applyFirst(1, 1.7, 2, 0.4, 2.5, 0);
  assert.equal(camera.rotation.y, 2.5);
  assert.ok(Math.abs(camera.rotation.x - 0.4) < 0.004);
  /* walking: the eye bobs a few centimetres, lowest at the footfall */
  let lo = 1e9, hi = -1e9, atFoot = 0, atMid = 0;
  for (let i = 0; i < 600; i++) {
    const stride = i * (9 / 60);
    cam.update(1 / 60, viewState({ speed: 5.8, stride, yaw: 2.5, pitch: 0.4 }));
    cam.applyFirst(0, 1.7, 0, 0.4, 2.5, 0);
    if (i > 120) {
      lo = Math.min(lo, camera.position.y);
      hi = Math.max(hi, camera.position.y);
      if (Math.abs(Math.sin(stride)) > 0.98) atFoot = camera.position.y;
      if (Math.abs(Math.sin(stride)) < 0.1) atMid = camera.position.y;
      assert.equal(camera.rotation.y, 2.5, 'yaw untouched by the bob');
    }
  }
  assert.ok(hi - lo > 0.03 && hi - lo < 0.08, 'bob range ' + (hi - lo));
  assert.ok(atFoot < atMid);
});

test('camera feel: sprint FOV, landing dip, kicks and shake all return to rest', () => {
  const camera = fakeCamera();
  const cam = createCameraFeel({ camera, baseFov: 70 });
  for (let i = 0; i < 120; i++) cam.update(1 / 60, viewState({ speed: 9.5, sprintK: 1, stride: i * 0.2 }));
  assert.ok(camera.fov > 75.5 && camera.fov < 76.5, 'sprint FOV ' + camera.fov);
  for (let i = 0; i < 180; i++) cam.update(1 / 60, viewState({}));
  assert.ok(Math.abs(camera.fov - 70) < 0.05, 'FOV back to ' + camera.fov);
  /* landing: a dip that scales with the impact, then rest */
  const dipFor = (impact) => {
    const c = fakeCamera();
    const f = createCameraFeel({ camera: c, baseFov: 70 });
    f.land(impact);
    let min = 0;
    for (let i = 0; i < 240; i++) {
      f.update(1 / 60, viewState({}));
      min = Math.min(min, f.dip);
    }
    assert.ok(Math.abs(f.dip) < 1e-3, 'dip settles');
    return min;
  };
  const soft = dipFor(3);
  const hard = dipFor(7);
  const fall = dipFor(40);
  assert.ok(hard < soft && soft < 0, soft + ' ' + hard);
  assert.ok(hard < -0.07 && hard > -0.16, 'jump landing dip ' + hard);
  assert.ok(fall > -0.4, 'a long fall is capped: ' + fall);
  /* trauma, kicks and recoil decay to nothing */
  cam.shake(1);
  cam.kick(2, 2, 2);
  cam.recoil(2);
  assert.ok(cam.trauma > 0.9);
  let peak = 0;
  for (let i = 0; i < 360; i++) {
    cam.update(1 / 60, viewState({}));
    cam.applyFirst(0, 1.7, 0, 0, 0, 0);
    peak = Math.max(peak, Math.abs(camera.rotation.z), Math.abs(camera.rotation.y));
  }
  assert.ok(peak > 0.01 && peak < 0.2, 'shake is visible but bounded: ' + peak);
  assert.equal(cam.trauma, 0);
  assert.ok(Math.abs(cam.gunKick) < 1e-3);
  assert.ok(Math.abs(camera.rotation.y) < 1e-4 && Math.abs(camera.rotation.z) < 1e-4);
  /* a long hitch cannot blow the springs up */
  cam.land(60);
  cam.recoil(2);
  for (let i = 0; i < 20; i++) cam.update(0.25, viewState({ speed: 9.5, stride: i }));
  cam.applyFirst(0, 1.7, 0, 0, 0, 0);
  for (const v of [camera.position.x, camera.position.y, camera.position.z, camera.rotation.x, camera.rotation.y, camera.rotation.z, camera.fov]) assert.ok(Number.isFinite(v) && Math.abs(v) < 100);
  /* reduced motion: far less of everything */
  const calm = createCameraFeel({ camera: fakeCamera(), baseFov: 70, reduced: true });
  calm.land(7);
  let m = 0;
  for (let i = 0; i < 60; i++) { calm.update(1 / 60, viewState({})); m = Math.min(m, calm.dip); }
  assert.ok(m > hard * 0.8);
});

test('camera feel: automatic fire keeps the view on the aim line', () => {
  const burst = (rate, power, secs) => {
    const camera = fakeCamera();
    const cam = createCameraFeel({ camera, baseFov: 70 });
    for (let i = 0; i < 30; i++) cam.update(1 / 60, viewState({}));
    let cool = 0, sum = 0, n = 0, peak = 0, trauma = 0, gun = 0;
    for (let i = 0; i < secs * 60; i++) {
      cool -= 1 / 60;
      if (cool <= 0) { cam.recoil(power); cool = rate; }
      cam.update(1 / 60, viewState({}));
      cam.applyFirst(0, 1.7, 0, 0, 0, 0);
      const off = Math.hypot(camera.rotation.x, camera.rotation.y) * 180 / Math.PI;
      sum += off; n++;
      peak = Math.max(peak, off);
      trauma = Math.max(trauma, cam.trauma);
      gun = Math.max(gun, cam.gunKick);
    }
    return { mean: sum / n, peak, trauma, gun };
  };
  for (const [rate, power] of [[0.055, 0.86], [0.062, 1.05]]) {
    const r = burst(rate, power, 3);
    assert.ok(r.mean < 0.4 && r.peak < 1 && r.trauma < 0.2, JSON.stringify(r));
    assert.ok(r.gun > 0.5, 'the gun itself still kicks');
  }
  /* a single shot is as strong as ever */
  const one = burst(9, 0.55, 1);
  assert.ok(one.peak > 0.45 && one.peak < 0.9, 'pistol ' + one.peak);
});

test('audio: suspended while the page is hidden, back when it shows, mute untouched', () => {
  const listeners = {};
  const doc = { hidden: false, addEventListener: (k, f) => (listeners[k] = f), removeEventListener: (k) => delete listeners[k] };
  let AC = null;
  const stop = pauseAudioWhenHidden(doc, () => AC);
  const flip = (h) => { doc.hidden = h; listeners.visibilitychange(); };
  flip(true); /* nothing to suspend before the first input */
  flip(false);
  const calls = [];
  AC = { state: 'running', suspend() { calls.push('suspend'); this.state = 'suspended'; return Promise.reject(new Error('ignored')); }, resume() { calls.push('resume'); this.state = 'running'; throw new Error('ignored'); } };
  flip(true);
  flip(false);
  assert.deepEqual(calls, ['suspend', 'resume']);
  AC.state = 'closed';
  flip(true);
  assert.equal(calls.length, 2);
  stop();
  assert.equal(listeners.visibilitychange, undefined);
});

test('camera feel: third-person arm and car chase trail, then catch up', () => {
  const camera = fakeCamera();
  const cam = createCameraFeel({ camera, baseFov: 70 });
  cam.update(1 / 60, viewState({}));
  cam.applyThird(1 / 60, 0, 1.3, 0, 0, 0, 4.6, 0.4);
  assert.ok(Math.abs(camera.position.z - 4.6) < 1e-6, 'starts on the arm');
  /* the body runs away along -z at sprint speed */
  let z = 0, maxGap = 0;
  for (let i = 0; i < 120; i++) {
    z -= 9.5 / 60;
    cam.update(1 / 60, viewState({ speed: 9.5, sprintK: 1 }));
    cam.applyThird(1 / 60, 0, 1.3, z, 0, 0, 4.6, 0.4);
    maxGap = Math.max(maxGap, camera.position.z - z);
  }
  assert.ok(maxGap > 5 && maxGap < 6.5, 'arm stretches to ' + maxGap);
  for (let i = 0; i < 240; i++) {
    cam.update(1 / 60, viewState({}));
    cam.applyThird(1 / 60, 0, 1.3, z, 0, 0, 4.6, 0.4);
  }
  assert.ok(Math.abs(camera.position.z - z - 4.6) < 0.01, 'and settles back');
  /* a teleport snaps instead of flying across the map */
  cam.applyThird(1 / 60, 500, 1.3, 500, 0, 0, 4.6, 0.4);
  assert.ok(Math.abs(camera.position.x - 500) < 1e-6);
  /* never below the floor */
  cam.applyThird(1 / 60, 500, 1.3, 500, 0, 1.1, 4.6, 0.4);
  assert.ok(camera.position.y >= 0.4 - 0.06);

  /* car: starts 7.6 m behind, falls back with speed, swings behind a turn late */
  cam.applyCar(1 / 60, 0, 0, 0, 0, 0, 27);
  assert.ok(Math.abs(camera.position.z + 7.6) < 1e-6);
  let cz = 0, far = 0;
  for (let i = 0; i < 180; i++) {
    cz += 27 / 60;
    cam.update(1 / 60, viewState({ onFoot: false }));
    cam.applyCar(1 / 60, 0, 0, cz, 0, 27, 27);
    far = Math.max(far, cz - camera.position.z);
  }
  assert.ok(far > 9 && far < 13.5, 'chase distance at top speed ' + far);
  cam.applyCar(1 / 60, 0, 0, cz, 1, 27, 27);
  const behindNow = Math.atan2(0 - camera.position.x, cz - camera.position.z);
  assert.ok(Math.abs(behindNow) < 0.2, 'heading lags a sudden turn');
  for (let i = 0; i < 240; i++) cam.applyCar(1 / 60, 0, 0, cz, 1, 0, 27);
  const settled = Math.atan2(0 - camera.position.x, cz - camera.position.z);
  assert.ok(Math.abs(settled - 1) < 0.02, 'then lines up behind the car');
});

test('camera feel: the view model trails a turn and returns', () => {
  const camera = fakeCamera();
  const cam = createCameraFeel({ camera, baseFov: 70 });
  const g = { position: { set(x, y, z) { this.x = x; this.y = y; this.z = z; } }, rotation: { set(x, y, z) { this.x = x; this.y = y; this.z = z; } } };
  for (let i = 0; i < 30; i++) cam.update(1 / 60, viewState({ yaw: 0 }));
  let peak = 0;
  for (let i = 0; i < 120; i++) {
    cam.update(1 / 60, viewState({ yaw: i < 6 ? i * 0.05 : 0.3 }));
    cam.applyViewModel(g);
    peak = Math.max(peak, Math.abs(g.rotation.y));
  }
  assert.ok(peak > 0.01 && peak < 0.1, 'sway peak ' + peak);
  assert.ok(Math.abs(g.rotation.y) < 1e-3 && Math.abs(g.position.x) < 1e-3, 'settles');
  /* wrapping yaw through PI is not a huge turn */
  cam.update(1 / 60, viewState({ yaw: Math.PI - 0.01 }));
  for (let i = 0; i < 60; i++) cam.update(1 / 60, viewState({ yaw: Math.PI - 0.01 }));
  cam.update(1 / 60, viewState({ yaw: -Math.PI + 0.01 }));
  cam.applyViewModel(g);
  assert.ok(Math.abs(g.rotation.y) < 0.02);
});

test('hud feel: harmless without a document', () => {
  const hud = createHudFeel(null);
  assert.doesNotThrow(() => { hud.hit(true); hud.hurt(2); hud.update(0.016, 0.1, true); });
  assert.equal(hud.beat, false);
});
