/* Shared harness code: the game's renderer configuration, and GPU timing.
 * three is the game's own copy (0.128.0), served from the repo's node_modules. */
import * as THREE from '/three/build/three.module.js';
export { THREE };

/* lib/game.js @2d6e1cd lines 40-97 */
export const GAME = {
  fov: 70, near: 0.1, far: 2800, sky: 0x9bd6f2, fogNear: 60, fogFar: 380,
  hemi: [0xffffff, 0x444444, 0.7], sun: [0xfff5d6, 1.2], sunDir: [32, 52, 22],
  shadowMap: 1024, shadowBox: 45, pixelRatioCap: 1.5, eye: 1.7,
};

export function params() {
  const q = new URLSearchParams(location.search), o = {};
  for (const [k, v] of q) o[k] = v === '' ? true : isNaN(Number(v)) ? v : Number(v);
  return o;
}

export function makeRenderer(opts = {}) {
  const canvas = opts.canvas || document.getElementById('c') || document.body.appendChild(document.createElement('canvas'));
  const renderer = new THREE.WebGLRenderer({
    canvas, antialias: opts.antialias !== false, powerPreference: 'high-performance',
    logarithmicDepthBuffer: opts.logDepth !== false,
  });
  renderer.setPixelRatio(opts.pixelRatio || 1);
  renderer.shadowMap.enabled = opts.shadows !== false;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const w = opts.width || window.innerWidth, h = opts.height || window.innerHeight;
  renderer.setSize(w, h, false);
  canvas.style.width = '100vw'; canvas.style.height = '100vh'; canvas.style.display = 'block';
  return renderer;
}

/* scene, camera, fog and lights exactly as the game sets them up */
export function makeWorld(renderer, opts = {}) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(GAME.sky);
  if (opts.fog !== false) scene.fog = new THREE.Fog(GAME.sky, GAME.fogNear, GAME.fogFar);
  const size = renderer.getSize(new THREE.Vector2());
  const camera = new THREE.PerspectiveCamera(GAME.fov, size.x / size.y, GAME.near, GAME.far);
  camera.rotation.order = 'YXZ';
  scene.add(camera);
  const hemi = new THREE.HemisphereLight(...GAME.hemi);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(...GAME.sun);
  sun.castShadow = true;
  sun.shadow.mapSize.set(GAME.shadowMap, GAME.shadowMap);
  const sc = sun.shadow.camera; sc.left = -GAME.shadowBox; sc.right = GAME.shadowBox; sc.top = GAME.shadowBox; sc.bottom = -GAME.shadowBox; sc.near = 1; sc.far = 200;
  sun.shadow.bias = -0.0004; sun.shadow.radius = 3.5;
  scene.add(sun); scene.add(sun.target);
  const dir = new THREE.Vector3(...GAME.sunDir).normalize();
  const followSun = () => {
    sun.target.position.copy(camera.position);
    sun.position.set(camera.position.x + dir.x * 90, Math.max(6, camera.position.y + dir.y * 90), camera.position.z + dir.z * 90);
  };
  /* game camera convention: yaw about Y, pitch about X, order YXZ, eye 1.7 m above the feet */
  const setCam = (x, y, z, yaw, pitch) => { camera.position.set(x, y, z); camera.rotation.set(pitch || 0, yaw || 0, 0, 'YXZ'); camera.updateMatrixWorld(true); followSun(); };
  return { scene, camera, hemi, sun, sunDir: dir, followSun, setCam };
}

/* the game's material and primitive helpers (game.js 293-298) */
export const std = (c, o) => new THREE.MeshStandardMaterial(Object.assign({ color: c, roughness: 0.92, metalness: 0, flatShading: true }, o || {}));

export function stats(a) {
  const s = Array.from(a).sort((x, y) => x - y), n = s.length;
  const r = (v) => +v.toFixed(4);
  return { n, min: r(s[0]), med: r(s[n >> 1]), max: r(s[n - 1]), mean: r(s.reduce((p, c) => p + c, 0) / n) };
}

/* ---- GPU cost, method 1: block on completion -------------------------------
 * draw() is issued N times, then one pixel is read back. readPixels cannot
 * return until every queued command that feeds that framebuffer has run, so
 * (t1 - t0) / N is CPU submission + GPU execution per draw, independent of
 * vsync. Every draw() must start with a clear so each one is its own render
 * pass (a tile-based GPU may otherwise drop opaque draws that are overdrawn in
 * the same pass). N is chosen so one round lasts about targetMs. */
export function blockingTimer(renderer) {
  const gl = renderer.getContext();
  const px = new Uint8Array(4);
  const sync = () => { gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
  function round(draw, n) {
    const t0 = performance.now();
    for (let i = 0; i < n; i++) draw();
    const t1 = performance.now();
    sync();
    const t2 = performance.now();
    return { total: (t2 - t0) / n, submit: (t1 - t0) / n };
  }
  /* returns per-draw milliseconds: total (to GPU completion) and submit (JS/driver time only) */
  function measure(draw, o = {}) {
    const rounds = o.rounds || 7, targetMs = o.targetMs || 120;
    draw(); sync(); draw(); sync();
    let n = 2;
    const probe = round(draw, n);
    n = Math.max(2, Math.min(o.maxN || 400, Math.round(targetMs / Math.max(probe.total, 0.02))));
    const tot = [], sub = [];
    for (let r = 0; r < rounds; r++) { const m = round(draw, n); tot.push(m.total); sub.push(m.submit); }
    return { n, total: stats(tot), submit: stats(sub) };
  }
  return { measure, round, sync };
}

/* ---- GPU cost, method 2: EXT_disjoint_timer_query_webgl2 (Chromium desktop only) ---- */
export function queryTimer(renderer) {
  const gl = renderer.getContext();
  const ext = gl.getExtension && gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (!ext) return { available: false };
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  async function measure(draw, n) {
    const q = gl.createQuery();
    gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
    for (let i = 0; i < n; i++) draw();
    gl.endQuery(ext.TIME_ELAPSED_EXT);
    gl.flush();
    for (let i = 0; i < 300; i++) {
      await raf();
      if (gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) {
        const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
        const ns = gl.getQueryParameter(q, gl.QUERY_RESULT);
        gl.deleteQuery(q);
        return disjoint ? null : ns / 1e6 / n;
      }
    }
    gl.deleteQuery(q);
    return null;
  }
  return { available: true, measure, bits: gl.getQuery(ext.TIME_ELAPSED_EXT, ext.QUERY_COUNTER_BITS_EXT) };
}

export function geometryBytes(geo) {
  let b = 0;
  for (const k in geo.attributes) b += geo.attributes[k].array.byteLength;
  if (geo.index) b += geo.index.array.byteLength;
  return b;
}
export function sceneBytes(scene) {
  const seenG = new Set(), seenT = new Set(); let geo = 0, tex = 0, inst = 0;
  scene.traverse((o) => {
    if (o.geometry && !seenG.has(o.geometry)) { seenG.add(o.geometry); geo += geometryBytes(o.geometry); }
    if (o.isInstancedMesh) { inst += o.instanceMatrix.array.byteLength + (o.instanceColor ? o.instanceColor.array.byteLength : 0); }
    const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
    for (const m of mats) for (const k of ['map', 'normalMap', 'roughnessMap', 'alphaMap', 'emissiveMap']) {
      const t = m[k];
      if (t && t.image && !seenT.has(t)) { seenT.add(t); tex += Math.round(t.image.width * t.image.height * 4 * (t.generateMipmaps ? 4 / 3 : 1)); }
    }
  });
  return { geometry: geo, instances: inst, textures: tex, geometries: seenG.size };
}

export function glInfo(renderer) {
  const gl = renderer.getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    webgl2: renderer.capabilities.isWebGL2,
    renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    version: gl.getParameter(gl.VERSION), glsl: gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
    maxSamples: renderer.capabilities.maxSamples, timerQuery: !!gl.getExtension('EXT_disjoint_timer_query_webgl2'),
    conservativeDepth: !!gl.getExtension('EXT_conservative_depth'), clipControl: !!gl.getExtension('EXT_clip_control'),
    floatRT: !!gl.getExtension('EXT_color_buffer_float'), crossOriginIsolated: self.crossOriginIsolated === true,
    webgpu: 'gpu' in navigator, three: THREE.REVISION,
  };
}

/* results are handed to the driver through window.__RESULT__ */
export function done(result) { window.__RESULT__ = result; document.title = 'done'; }
export function fail(e) { window.__RESULT__ = { error: String(e && e.stack || e) }; document.title = 'done'; console.error(e); }
