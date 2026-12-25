/* Guards for the rendering modules in lib/fx/.
 *
 * Most of what they do is string surgery on three.js r128 shaders. A
 * `.replace()` whose target is missing fails silently and the feature just
 * stops working, so these tests run every patch against the real shader
 * sources of the installed three and check that it landed.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createSky, SKY_GLSL } from '../lib/fx/sky.js';
import { createWater } from '../lib/fx/water.js';
import { createWind } from '../lib/fx/wind.js';
import { createRain } from '../lib/fx/rain.js';
import { createGfx, isSoftwareGL } from '../lib/fx/post.js';

const THREE = createRequire(import.meta.url)('three');

/* originals, taken before createSky rewrites the global chunks */
const stockFog = THREE.ShaderChunk.fog_fragment;
const physical = () => ({
  uniforms: {},
  vertexShader: THREE.ShaderLib.physical.vertexShader,
  fragmentShader: THREE.ShaderLib.physical.fragmentShader,
});

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, 1.6, 0.1, 2800);
camera.position.set(0, 1.7, 6);
camera.updateMatrixWorld();
const renderer = { domElement: { height: 800 } };
const sky = createSky({ THREE, scene, camera, renderer });

const sunAt = (dayT) => {
  const a = dayT * Math.PI * 2;
  return new THREE.Vector3(Math.cos(a), Math.sin(a), 0.38).normalize();
};
const finite = (c) => Number.isFinite(c.r) && Number.isFinite(c.g) && Number.isFinite(c.b);

test('three is the pinned r128 the patches were written against', () => {
  assert.equal(THREE.REVISION, '128');
});

test('sky replaces the global fog chunks and reaches every fogged shader', () => {
  const C = THREE.ShaderChunk;
  assert.notEqual(C.fog_fragment, stockFog);
  assert.match(C.fog_fragment, /wcSkyColor\( normalize\( wcFogRay \) \)/);
  assert.match(C.fog_pars_fragment, /uniform vec4 wcFog\[ 8 \]/);
  assert.match(C.fog_vertex, /wcFogRay = mvPosition\.xyz \* mat3\( viewMatrix \)/);
  assert.match(C.fog_pars_vertex, /varying vec3 wcFogRay/);
  /* cloud shadows, shadow-map edge fade, night life */
  assert.match(C.lights_fragment_begin, /directLight\.color \*= wcCloudShade\( geometry\.position \)/);
  assert.match(C.shadowmap_pars_fragment, /wcEdge/);
  assert.match(C.emissivemap_fragment, /wcPane/);
  /* merged scenery brings its parts' window seeds along */
  assert.match(C.fog_pars_vertex, /attribute float wcOrigin;/);
  assert.match(C.fog_vertex, /wcSeed = .*\+ wcOrigin;/);
  let fogged = 0;
  for (const name in THREE.ShaderLib) {
    const u = THREE.ShaderLib[name].uniforms;
    if (!u || !u.fogColor) continue;
    fogged++;
    assert.ok(u.wcFog && u.wcFog.value instanceof Float32Array, name + ' carries wcFog');
    assert.equal(u.wcFog.value, sky.uniforms.wcFog.value, name + ' shares the one array');
  }
  assert.ok(fogged >= 8, 'basic, lambert, phong, standard, physical, points, sprite... are covered');
  /* three clones uniforms per material; a typed array must pass through by reference */
  const cloned = THREE.UniformsUtils.clone(THREE.ShaderLib.standard.uniforms);
  assert.equal(cloned.wcFog.value, sky.uniforms.wcFog.value);
});

test('the sky function never feeds pow() a negative base', () => {
  /* dead opposite the sun the azimuth term rounds to a hair below zero;
     unclamped that was NaN pixels in a vertical line across the sky */
  assert.match(SKY_GLSL, /pow\( clamp\( dot\(/);
  assert.doesNotMatch(sky.dome.material.fragmentShader, /pow\(\s*dot\(/, 'nor does the dome');
});

test('only the desktop tier pays for cloud shadows', () => {
  for (const [level, on] of [[0, false], [1, false], [2, true]]) {
    sky.setQuality(level);
    sky.update(sunAt(0.25), 0, 0, 10);
    assert.equal(sky.uniforms.wcFog.value[26] > 0.004, on, 'tier ' + level);
  }
});

test('sky colours follow the hour', () => {
  sky.update(sunAt(0.25), 0, 0, 10);
  assert.ok(sky.day > 0.95 && sky.night === 0);
  assert.ok(sky.zenith.b > sky.zenith.r * 3, 'noon zenith is blue');
  assert.ok(sky.horizon.r > sky.zenith.r, 'horizon is paler than the zenith');
  assert.equal(sky.lit, 0, 'no lit windows at noon');
  assert.ok(sky.uniforms.wcFog.value[26] > 0.3, 'cloud shadows by day');

  sky.update(sunAt(0.5), 0, 0, 10);
  assert.ok(sky.dusk > 0.8, 'sunset is the dusk key');
  assert.ok(sky.glowAmt > 0.9, 'the horizon glows at sunset');
  assert.ok(sky.glow.r > sky.glow.b * 2, 'and the glow is warm');

  sky.update(sunAt(0.75), 0, 0, 10);
  assert.ok(sky.night > 0.99);
  assert.ok(Math.max(sky.zenith.r, sky.zenith.g, sky.zenith.b) < 0.1, 'midnight zenith is dark');
  assert.equal(sky.lit, 1, 'windows are lit at midnight');
  assert.equal(sky.sunVis, 0);
  assert.equal(sky.moonVis, 1);

  for (let i = 0; i <= 200; i++) {
    sky.update(sunAt(i / 200), (i % 7) / 6, (i % 3) / 2, i * 3.7);
    assert.ok(finite(sky.zenith) && finite(sky.horizon) && finite(sky.fog) && finite(sky.sunLight), 'finite at dayT ' + i / 200);
    for (const v of sky.uniforms.wcFog.value) assert.ok(Number.isFinite(v));
  }
});

test('storms grey the sky, hide the glow and switch the lights on', () => {
  sky.update(sunAt(0.25), 1, 0, 10);
  assert.ok(sky.lit > 0.7);
  assert.equal(sky.uniforms.wcFog.value[26], 0, 'an overcast sky casts no cloud shadows');
  sky.update(sunAt(0.5), 1, 0, 10);
  assert.ok(sky.glowAmt < 0.15);
});

test('sky adds a dome and one cloud batch, both exempt from the distance culler', () => {
  assert.ok(sky.dome.isMesh && sky.clouds.isInstancedMesh);
  for (const o of [sky.dome, sky.clouds]) {
    assert.equal(o.userData.noCull, true);
    assert.equal(o.frustumCulled, false);
    assert.ok(scene.children.includes(o));
  }
  const s = physical();
  sky.cloudMat.onBeforeCompile(s);
  assert.match(s.vertexShader, /attribute vec3 aCloud/);
  assert.match(s.vertexShader, /vCloudRay = mvPosition\.xyz - cameraPosition/);
  assert.match(s.fragmentShader, /wcSkyColor\(normalize\(vCloudRay\)\)/);
  const all = sky.clouds.instanceMatrix.count;
  sky.setQuality(0);
  assert.ok(sky.clouds.count < all);
  sky.setQuality(2);
  assert.equal(sky.clouds.count, all);
});

test('water patches land on the r128 standard shader for every kind', () => {
  const water = createWater({ THREE });
  for (const kind of ['sea', 'lake', 'river']) {
    const m = water.material(kind);
    assert.ok(m.isMeshStandardMaterial);
    const s = physical();
    m.onBeforeCompile(s);
    assert.match(s.vertexShader, /vWPos = \(modelMatrix \* vec4\(transformed, 1\.0\)\)\.xyz/, kind);
    assert.match(s.vertexShader, new RegExp('#define WATER_' + kind.toUpperCase()), kind);
    assert.match(s.fragmentShader, /vec3 wN = wFacet\(/, kind + ': facets');
    assert.match(s.fragmentShader, /normal = normalize\(mat3\(viewMatrix\) \* wN\)/, kind + ': normal hook');
    assert.match(s.fragmentShader, /roughnessFactor = mix\(0\.5, roughnessFactor/, kind + ': roughness hook');
    assert.match(s.fragmentShader, /vec3 outgoingLight = mix\(wDiff, wSky, wFres\) \+ wSpec/, kind + ': fresnel hook');
    assert.doesNotMatch(s.fragmentShader, /reflectedLight\.indirectSpecular \+ totalEmissiveRadiance;/, kind + ': stock sum replaced');
    assert.equal(s.uniforms.uWTime, water.shared.uWTime, kind + ': shared clock');
    assert.ok(s.uniforms.uWShallow && s.uniforms.uWWidth, kind + ': own uniforms');
  }
  assert.equal(water.material('sea').transparent, true, 'the sea is see-through');
  assert.equal(water.material('lake').transparent, false, 'lakes stay opaque');
  /* tiers and kinds must not share a compiled program */
  const a = water.material('lake'), b = water.material('river');
  assert.notEqual(a.customProgramCacheKey(), b.customProgramCacheKey());
  const before = a.customProgramCacheKey();
  water.setQuality(0);
  assert.notEqual(a.customProgramCacheKey(), before);
  const low = physical();
  a.onBeforeCompile(low);
  assert.match(low.fragmentShader, /#define WATER_LOW/);
});

test('the sea skips what lies under the islands, but not their open rims', () => {
  const water = createWater({ THREE });
  const frag = (kind) => { const s = physical(); water.material(kind).onBeforeCompile(s); return s.fragmentShader; };
  const sea = frag('sea');
  const cut = Number(/#define SEA_CUT (\S+)/.exec(sea)[1]);
  /* a biome island's ground ends at 812 cos(pi/40) m, its shoreline is at 812 * 1.0225 */
  assert.ok(cut > 812 * 1.0225 - 812 * Math.cos(Math.PI / 40) + 10, 'the gap at the rim still shows water');
  assert.ok(sea.indexOf('discard;') > 0 && sea.indexOf('discard;') < sea.indexOf('vec3 wN = wFacet('), 'before the expensive part');
  for (const kind of ['lake', 'river']) assert.doesNotMatch(frag(kind), /SEA_CUT \d/, kind + ' has nothing to cut');
  for (const kind of ['sea', 'lake', 'river']) assert.match(frag(kind), /wNV = clamp\(dot\(wN, wV\), 0\.0, 1\.0\)/, 'fresnel stays off negative pow() bases');
});

test('river caps continue the ribbon without covering it', () => {
  const water = createWater({ THREE });
  const pts = [[330, 180], [480, 120], [620, 60], [806, 10]], W = 12.2, y = 0.035;
  const rib = water.riverGeometry(pts, W, y), rp = rib.attributes.position, ru = rib.attributes.uv, len = water.riverLength(pts);
  assert.ok(Math.abs(len - ru.getY(7)) < 1e-3);
  assert.equal(water.material('river', { length: len }).userData.water.uniforms.uWLen.value, len);
  for (const end of [false, true]) {
    const g = water.capGeometry(pts, W, y, end), p = g.attributes.position, u = g.attributes.uv, n = p.count - 1;
    const base = end ? 6 : 0, c = pts[end ? 3 : 0], a = pts[end ? 2 : 0], b = pts[end ? 3 : 1];
    for (const [i, j] of [[0, base], [n, base + 1]]) {
      assert.deepEqual([p.getX(i), p.getY(i), p.getZ(i)], [rp.getX(j), rp.getY(j), rp.getZ(j)], 'same corner as the ribbon');
      assert.ok(Math.abs(u.getX(i) - ru.getX(j)) < 1e-6 && Math.abs(u.getY(i) - ru.getY(j)) < 1e-3, 'same uv there');
    }
    const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
    for (let i = 0; i <= n; i++) {
      const beyond = ((p.getX(i) - c[0]) * dx + (p.getZ(i) - c[1]) * dz) / l * (end ? 1 : -1);
      assert.ok(beyond > -1e-3, 'never reaches back over the ribbon');
      assert.ok(Math.abs((end ? u.getY(i) - len : -u.getY(i)) - beyond) < 1e-3, 'uv counts metres past the end');
      assert.ok(Math.abs(Math.hypot((u.getX(i) - 0.5) * W, beyond) - W / 2) < 1e-3, 'the arc is the waterline');
      assert.ok(g.attributes.normal.getY(i) > 0.99, 'faces up');
    }
  }
});

test('water geometry carries what the shader reads', () => {
  const water = createWater({ THREE });
  const ring = (r) => Array.from({ length: 8 }, (_, i) => [Math.cos((i / 8) * Math.PI * 2) * r, Math.sin((i / 8) * Math.PI * 2) * r]);
  const lake = water.lakeGeometry(ring(8), ring(10), 10, 2);
  assert.equal(lake.attributes.position.count, 17);
  assert.equal(lake.attributes.aShore.getX(0), 10, 'centre: a full radius from shore');
  assert.equal(lake.attributes.aShore.getX(1), 2, 'inner loop');
  assert.equal(lake.attributes.aShore.getX(16), 0, 'outer loop is the waterline');
  assert.equal(lake.index.count, 8 * 9);
  const river = water.riverGeometry([[0, 0], [0, 30], [0, 70]], 10, 0.035);
  assert.equal(river.attributes.position.count, 6);
  assert.equal(river.attributes.uv.getY(5), 70, 'v counts metres downstream');
  assert.deepEqual([river.attributes.uv.getX(0), river.attributes.uv.getX(1)], [0, 1], 'u spans the banks');
  assert.equal(Math.abs(river.attributes.position.getX(0) - river.attributes.position.getX(1)), 10);
  water.setIslands([{ x: 1, z: 2, r: 3 }]);
  assert.deepEqual(water.shared.uWIsl.value[0].toArray(), [1, 2, 3]);
  assert.ok(water.shared.uWIsl.value[1].z < 0, 'unused slots never foam');
});

test('wind returns a patched clone and leaves the shared material alone', () => {
  const wind = createWind({ THREE });
  const base = new THREE.MeshStandardMaterial({ color: 0x2f5a44, flatShading: true });
  const stock = base.onBeforeCompile, stockKey = base.customProgramCacheKey();
  const a = wind.apply(base, { height: 4, amp: 0.1 });
  const b = wind.apply(base, { height: 0.42, amp: 0.075, speed: 1.9 });
  assert.notEqual(a, base);
  assert.equal(base.onBeforeCompile, stock, 'original untouched');
  assert.equal(base.customProgramCacheKey(), stockKey);
  assert.equal(a.color.getHex(), 0x2f5a44);
  assert.equal(a.flatShading, true);
  assert.notEqual(a.customProgramCacheKey(), b.customProgramCacheKey(), 'different sway, different program');
  const s = physical();
  a.onBeforeCompile(s);
  assert.match(s.vertexShader, /uniform float uWindPow/);
  assert.match(s.vertexShader, /mvPosition\.xz \+= wdOff/);
  assert.doesNotMatch(s.vertexShader, /#include <project_vertex>/);
  assert.match(s.vertexShader, /transformed\.y - 0\.0 \) \/ 4\.0/, 'heights are written as GLSL floats');
  assert.equal(s.uniforms.uWindT, wind.shared.uWindT);
  wind.update(12, 0);
  const calm = wind.power;
  wind.update(12, 1);
  assert.ok(wind.power > calm * 2.5, 'storms blow harder');
  assert.ok(Math.abs(wind.dir.length() - 1) < 1e-6);
});

test('rain builds one culler-exempt mesh and scales with the tier', () => {
  const rain = createRain({ THREE, scene, camera, renderer });
  assert.equal(rain.mesh.userData.noCull, true);
  assert.equal(rain.mesh.frustumCulled, false);
  assert.match(rain.mesh.material.vertexShader, /#include <logdepthbuf_vertex>/, 'tests against the log depth buffer');
  assert.match(rain.mesh.material.fragmentShader, /#include <logdepthbuf_fragment>/);
  const tint = new THREE.Color(0.5, 0.5, 0.5), dir = new THREE.Vector2(1, 0);
  rain.update(1, 0, dir, 0.3, tint, 0);
  assert.equal(rain.mesh.visible, false, 'no storm, no rain');
  rain.setQuality(2);
  rain.update(1, 1, dir, 1.5, tint, 0);
  assert.equal(rain.mesh.visible, true);
  const full = rain.mesh.geometry.drawRange.count;
  rain.setQuality(0);
  rain.update(1, 1, dir, 1.5, tint, 0);
  assert.ok(rain.mesh.geometry.drawRange.count < full / 2);
  rain.setVisible(false);
  rain.update(1, 1, dir, 1.5, tint, 0);
  assert.equal(rain.mesh.visible, false, 'under a roof');
});

test('rain drifts at the wind\'s own speed however long the session has run', () => {
  const wind = createWind({ THREE });
  const rain = createRain({ THREE, scene, camera, renderer });
  const { uOff, uVel } = rain.mesh.material.uniforms;
  const tint = new THREE.Color(0.5, 0.5, 0.5), prev = new THREE.Vector3(), dt = 1 / 60;
  /* fade in over 4.5 s like the game, then a minute of full storm */
  for (const start of [0, 120, 300, 590, 3600]) {
    rain.update(start, 0);
    let first = true;
    for (let i = 0; i < 65 * 60; i++) {
      const t = start + i * dt, s = Math.min(1, (i * dt) / 4.5);
      wind.update(t, s);
      prev.copy(uOff.value);
      rain.update(t, s, wind.dir, wind.power, tint, 0);
      if (s <= 0.02) continue;
      if (first) { first = false; assert.equal(uOff.value.length(), 0, 'each shower starts from zero'); continue; }
      const drift = Math.hypot(uOff.value.x - prev.x, uOff.value.z - prev.z) / dt;
      const slant = Math.hypot(uVel.value.x, uVel.value.z);
      assert.ok(Math.abs(drift - slant) < 0.01, `t=${t}: drifts at ${drift}, streaks point along ${slant}`);
      assert.ok(drift < 14, `t=${t}: ${drift} m/s`);
      if (s === 1) assert.ok(drift > 10, `t=${t}: ${drift} m/s`);
      assert.ok(Math.abs((prev.y - uOff.value.y) / dt - 25) < 0.01, 'falls at 25 m/s');
    }
  }
  /* a stalled tab, or a clock that was reset, must not fling the drops */
  prev.copy(uOff.value);
  rain.update(9000, 1, wind.dir, wind.power, tint, 0);
  assert.ok(uOff.value.distanceTo(prev) < 3);
  prev.copy(uOff.value);
  rain.update(1, 1, wind.dir, wind.power, tint, 0);
  assert.equal(uOff.value.distanceTo(prev), 0);
  assert.doesNotMatch(rain.mesh.material.vertexShader, /uTime/);
});

test('gfx tier 0 draws straight to the canvas and never allocates a target', () => {
  /* the smallest renderer that satisfies createGfx: enough to prove the
     no-post path and the public API without a GL context */
  const calls = [];
  const fake = {
    info: { autoReset: true, reset() { calls.push('reset'); } },
    capabilities: { isWebGL2: false, maxSamples: 0 },
    extensions: { has: () => false },
    getContext: () => ({ getExtension: () => null, isContextLost: () => false }),
    domElement: new EventTarget(),
    getPixelRatio: () => 1,
    setPixelRatio(r) { calls.push('pr' + r); },
    setRenderTarget(t) { calls.push(t ? 'target' : 'screen'); },
    render(s) { calls.push(s === scene ? 'scene' : 'quad'); },
  };
  let hooks = 0;
  const gfx = createGfx({ THREE, renderer: fake, scene, camera, quality: 0, beforeRender: () => { hooks++; } });
  assert.equal(fake.info.autoReset, false, 'the frame counts every pass');
  for (const fn of ['render', 'resize', 'setPixelRatio', 'setQuality', 'onQuality']) assert.equal(typeof gfx[fn], 'function');
  assert.equal(gfx.quality, 0);
  gfx.resize(1280, 800);
  gfx.render();
  assert.deepEqual(calls, ['reset', 'scene']);
  assert.equal(hooks, 1);
  const seen = [];
  gfx.onQuality((l) => seen.push(l));
  assert.deepEqual(seen, [0], 'listeners hear the current tier at once');
  assert.equal(gfx.setQuality(7), 2, 'clamped to the top tier');
  assert.deepEqual(seen, [0, 2]);
  assert.equal(gfx.setQuality(-3), 0);
  const capped = createGfx({ THREE, renderer: fake, scene, camera, quality: 2, maxQuality: 1 });
  assert.equal(capped.quality, 1);
});

/* a renderer that is just real enough to run the whole post chain, with a GL
   context that can be lost and framebuffers that can be refused */
function fakeGpu() {
  const g = { lost: false, complete: true, targets: [], drawn: 0, last: null };
  const gl = {
    FRAMEBUFFER: 1, FRAMEBUFFER_COMPLETE: 2,
    getExtension: () => null,
    isContextLost: () => g.lost,
    checkFramebufferStatus: () => (g.complete && !g.lost ? 2 : 0),
  };
  const domElement = new EventTarget();
  domElement.width = 1; domElement.height = 1;
  g.renderer = {
    domElement, autoClear: true, info: { autoReset: true, reset() {} },
    capabilities: { isWebGL2: true, maxSamples: 4 }, extensions: { has: () => true },
    getContext: () => gl, getPixelRatio: () => 1, setPixelRatio() {},
    /* like three, attach the depth buffer when a target is first bound */
    setRenderTarget(t) { g.last = t; if (t && t.wcDepth === undefined) t.wcDepth = t.depthBuffer; },
    render(s) { if (s === scene) { g.drawn++; g.sceneTarget = g.last; } },
  };
  g.lose = () => { g.lost = true; };
  g.restore = () => { g.lost = false; domElement.dispatchEvent(new Event('webglcontextrestored')); };
  g.size = (gfx, w, h) => { domElement.width = w; domElement.height = h; gfx.resize(w, h); };
  return g;
}
const quietly = (fn) => {
  const { warn, error } = console, said = [];
  console.warn = console.error = (...a) => said.push(a.join(' '));
  try { fn(); } finally { console.warn = warn; console.error = error; }
  return said;
};

test('a restored context gets new targets, depth buffer included', () => {
  for (const quality of [1, 2]) {
    const g = fakeGpu(), gfx = createGfx({ THREE, renderer: g.renderer, scene, camera, quality });
    g.size(gfx, 640, 400);
    gfx.render(); gfx.render();
    const before = g.sceneTarget;
    assert.equal(before.wcDepth, true);
    assert.equal(before.depthBuffer, false, 'the flag is cleared to keep depth out of the resolve');
    g.lose(); g.restore();
    gfx.render();
    assert.notEqual(g.sceneTarget, before, 'the stale target is replaced');
    assert.equal(g.sceneTarget.wcDepth, true, 'and the new one is depth tested');
    assert.equal(gfx.quality, quality);
  }
});

test('nothing is drawn or judged while the context is lost', () => {
  const g = fakeGpu(), gfx = createGfx({ THREE, renderer: g.renderer, scene, camera, quality: 2 });
  g.size(gfx, 640, 400);
  gfx.render();
  const said = quietly(() => {
    g.lose();
    const n = g.drawn;
    g.size(gfx, 400, 640);
    gfx.render(); gfx.render();
    assert.equal(g.drawn, n);
    g.restore();
    gfx.render();
    assert.equal(g.drawn, n + 1);
  });
  assert.deepEqual(said, []);
  assert.deepEqual({ ...gfx.info }, { level: 2, hdr: true, msaa: true, width: 400, height: 640 });
});

test('a driver that refuses every target drops to tier 0 and says so once', () => {
  const g = fakeGpu(), gfx = createGfx({ THREE, renderer: g.renderer, scene, camera, quality: 2 }), seen = [];
  gfx.onQuality((l) => seen.push(l));
  g.complete = false;
  const said = quietly(() => { g.size(gfx, 640, 400); gfx.render(); });
  assert.equal(said.length, 3, 'hdr + msaa, msaa, plain');
  assert.deepEqual(seen, [2, 0], 'water, rain and shadows follow');
  assert.equal(gfx.info.level, 0);
  assert.equal(g.sceneTarget, null, 'drawn straight to the canvas');
});

test('software rendering is recognised by name', () => {
  const gl = (name, masked) => ({
    RENDERER: 1, getExtension: () => (masked ? null : { UNMASKED_RENDERER_WEBGL: 2 }),
    getParameter: (p) => (p === (masked ? 1 : 2) ? name : 'WebKit WebGL'),
  });
  for (const n of ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)', 'llvmpipe (LLVM 15.0.7, 256 bits)', 'softpipe',
    'ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0)', 'Apple Software Renderer']) {
    assert.equal(isSoftwareGL(gl(n)), true, n);
    assert.equal(isSoftwareGL(gl(n, true)), true, n + ' without the extension');
  }
  for (const n of ['ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro, Unspecified Version)', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)', 'Adreno (TM) 640', 'Mali-G78', 'Mesa Intel(R) UHD Graphics 620 (KBL GT2)', '']) {
    assert.equal(isSoftwareGL(gl(n)), false, n);
  }
  assert.equal(isSoftwareGL({ getExtension() { throw new Error('lost'); } }), false);
});
