/* Storm rain: motion-blurred streaks, animated entirely in the vertex shader.
 *
 *   const rain = createRain({ THREE, scene, camera, renderer });
 *   rain.update(time, intensity, windDir, windPow, tint, flash);   // every frame
 *   rain.setVisible(false);                                         // under a roof
 *   rain.setQuality(level);                                         // streak budget
 *
 * Each streak is a camera-facing sliver stretched along its velocity (fall +
 * wind slant), bright at the head and fading up its tail. The streaks live in
 * a box that wraps around the camera, so there is no CPU work per drop and no
 * buffer upload per frame. The wind never holds still, so the distance fallen is
 * summed up here frame by frame: velocity times the clock would swing every
 * drop sideways by the clock times each small change of the wind. Far streaks are widened to at least a pixel and
 * dimmed by the same factor, which keeps them thin lines instead of sparkle.
 * Nearer the eye the drops are sparser, longer and faster, as real rain reads.
 */
import { CAVE_GLSL } from './cave-fx.js';

const VERT = /* glsl */ `
#include <common>
${CAVE_GLSL}
#include <logdepthbuf_pars_vertex>
attribute vec3 aSeed;
attribute vec3 aCorner;
uniform vec3 uOff;
uniform vec3 uVel;
uniform vec3 uBox;
uniform vec3 uCamPos;
uniform float uLen;
uniform float uWidth;
uniform float uPx;
varying float vA;
void main(){
  float sp = 0.75 + aCorner.z * 0.5;
  vec3 p = aSeed * uBox + uOff * sp;
  p = mod(p - uCamPos + uBox * 0.5, uBox) - uBox * 0.5 + uCamPos;
  vec3 dir = normalize(uVel);
  vec3 c = p - dir * (uLen * (0.65 + aCorner.z * 0.7) * aCorner.y);
  vec3 toCam = cameraPosition - c;
  float dist = length(toCam);
  /* one distance for the whole streak, so its near fade is the same at both ends */
  float headDist = length(cameraPosition - p);
  vec3 side = normalize(cross(dir, toCam));
  float w = max(uWidth, dist * uPx * 0.75);
  c += side * (aCorner.x * w);
  /* fade at the box walls so drops never pop, and near the lens, where a
     single streak would otherwise cross the whole screen */
  vec3 q = abs(p - uCamPos) / (uBox * 0.5);
  float edge = 1.0 - smoothstep(0.78, 1.0, max(q.x, max(q.y, q.z)));
  vA = edge * (uWidth / w) * (1.0 - aCorner.y * 0.85) * smoothstep(1.6, 5.5, headDist) * (0.55 + 0.45 * aCorner.z);
  if (wcCaveDark(p) > 0.0) vA = 0.0;   /* a cave has a roof */
  vec4 mvPosition = viewMatrix * vec4(c, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
}
`;
const FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uColor;
uniform float uAlpha;
varying float vA;
void main(){
  #include <logdepthbuf_fragment>
  gl_FragColor = vec4(uColor, vA * uAlpha);
}
`;

export function createRain(ctx) {
  const { THREE, scene, camera, renderer } = ctx;
  const MAX = 3000;
  const seed = new Float32Array(MAX * 4 * 3), corner = new Float32Array(MAX * 4 * 3), index = new Uint16Array(MAX * 6);
  let s = 0x7a1c3;
  const r01 = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  for (let i = 0; i < MAX; i++) {
    const x = r01(), y = r01(), z = r01(), k = r01();
    for (let v = 0; v < 4; v++) {
      const o = (i * 4 + v) * 3;
      seed[o] = x; seed[o + 1] = y; seed[o + 2] = z;
      corner[o] = v & 1 ? 1 : -1; corner[o + 1] = v & 2 ? 1 : 0; corner[o + 2] = k;
    }
    const a = i * 4, j = i * 6;
    index[j] = a; index[j + 1] = a + 1; index[j + 2] = a + 2; index[j + 3] = a + 2; index[j + 4] = a + 1; index[j + 5] = a + 3;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX * 4 * 3), 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 3));
  geo.setAttribute('aCorner', new THREE.BufferAttribute(corner, 3));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  const uniforms = {
    uOff: { value: new THREE.Vector3() }, uVel: { value: new THREE.Vector3(0, -24, 0) }, uBox: { value: new THREE.Vector3(46, 30, 46) },
    uCamPos: { value: new THREE.Vector3() }, uLen: { value: 1.15 }, uWidth: { value: 0.011 }, uPx: { value: 0.0015 },
    uColor: { value: new THREE.Color(0.78, 0.86, 0.94) }, uAlpha: { value: 0 }, wcCave: { value: ctx.caveData || new Float32Array(80) },
  };
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG, uniforms,
    transparent: true, depthWrite: false, depthTest: true, side: THREE.DoubleSide, fog: false, toneMapped: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false; mesh.userData.noCull = true; mesh.renderOrder = 6; mesh.visible = false;
  mesh.castShadow = false; mesh.receiveShadow = false;
  scene.add(mesh);

  /* last: the clock at the previous visible frame, -1 while there is no rain */
  let budget = MAX, allowed = true, last = -1;
  return {
    mesh,
    setVisible(on) { allowed = on !== false; if (!allowed) mesh.visible = false; },
    setQuality(level) { budget = level >= 2 ? MAX : level === 1 ? 1700 : 900; },
    /* intensity 0..1; windDir a unit Vector2 (xz); tint a THREE.Color of the ambient light */
    update(time, intensity, windDir, windPow, tint, flash) {
      if (!allowed || intensity <= 0.02) { mesh.visible = false; last = -1; return; }
      mesh.visible = true;
      geo.setDrawRange(0, Math.max(60, Math.floor(budget * Math.min(1, intensity * 1.15))) * 6);
      const slant = 3 + (windPow || 0) * 6;
      uniforms.uVel.value.set((windDir ? windDir.x : 0.8) * slant, -25, (windDir ? windDir.y : 0.5) * slant);
      /* starting over with each shower keeps the offset small enough for 32-bit floats */
      if (last < 0) uniforms.uOff.value.set(0, 0, 0);
      else uniforms.uOff.value.addScaledVector(uniforms.uVel.value, Math.min(0.1, Math.max(0, time - last)));
      last = time;
      /* centre the box a little above eye level: most of what you see falls past you */
      uniforms.uCamPos.value.set(camera.position.x, camera.position.y + 6, camera.position.z);
      const h = (renderer && renderer.domElement.height) || 800;
      uniforms.uPx.value = (2 * Math.tan((camera.fov * Math.PI) / 360)) / h;
      const f = flash || 0;
      if (tint) uniforms.uColor.value.setRGB(0.42 + tint.r * 0.5 + f, 0.46 + tint.g * 0.5 + f, 0.5 + tint.b * 0.5 + f);
      uniforms.uAlpha.value = 0.5 * Math.min(1, intensity * 1.3);
    },
  };
}
