/* A raymarched scene as one full-screen pass (the demoscene way), set up with the
 * game's camera so its cost can be compared with the game's frame budget. */
import { THREE, GAME } from './common.js';
import { SDF_LIB } from './sdf.js';

export const SCENES = {
  1: 'sphere on a plane (2 primitives)',
  2: '14 primitives, smooth-blended',
  3: 'endless forest by domain repetition (4 primitives per step)',
  4: 'fractal terrain, 5 octaves of value noise per step',
  5: 'fractal terrain + 3-octave rock detail + forest (demoscene-style full scene)',
  6: 'six blended metaballs in a mesh world (composited against the scene depth)',
};

const VERT = /* glsl */ `
varying vec2 vNdc;
void main(){ vNdc = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const FRAG = /* glsl */ `
varying vec2 vNdc;
uniform mat4 uProjInv; uniform mat4 uCamWorld; uniform vec3 uSunDir; uniform vec3 uSky;
uniform float uFogNear; uniform float uFogFar;
#ifdef USE_SCENE_DEPTH
  uniform sampler2D tColor; uniform sampler2D tDepth; uniform float uFC;
#endif
${SDF_LIB}
float noise2(vec2 x){
  vec2 f0 = floor(x); ivec2 i = ivec2(f0); vec2 f = x - f0; vec2 u = f * f * (3.0 - 2.0 * f);
  float a = wcRand(ivec3(i, 7)), b = wcRand(ivec3(i + ivec2(1, 0), 7)), c = wcRand(ivec3(i + ivec2(0, 1), 7)), d = wcRand(ivec3(i + ivec2(1, 1), 7));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float terrainH(vec2 x){
  float s = 0.0, a = 0.5; vec2 p = x * 0.012;
  for (int i = 0; i < 5; i++){ s += a * noise2(p); p = p * 2.03 + 11.7; a *= 0.5; }
  return (s - 0.42) * 46.0;
}
#if SCENE == 1
float map(vec3 p){ return min(p.y, sdSphere(p - vec3(0.0, 1.2, -8.0), 1.2)); }
#elif SCENE == 2
float map(vec3 p){
  float d = p.y;
  d = smin(d, sdSphere(p - vec3(-3.0, 1.0, -9.0), 1.0), 0.4);
  d = smin(d, sdBox(p - vec3(0.0, 0.8, -10.0), vec3(0.8)) - 0.1, 0.4);
  d = smin(d, sdTorus(p - vec3(3.0, 0.6, -9.0), vec2(1.0, 0.3)), 0.3);
  d = smin(d, sdCapsule(p, vec3(-5.0, 0.0, -14.0), vec3(-5.0, 4.0, -14.0), 0.5), 0.5);
  d = smin(d, sdEllipsoid(p - vec3(5.0, 1.0, -14.0), vec3(1.6, 1.0, 1.2)), 0.5);
  d = smin(d, sdCappedCone(p - vec3(0.0, 1.5, -16.0), 1.5, 1.2, 0.2), 0.4);
  d = smin(d, sdSphere(p - vec3(-8.0, 1.5, -20.0), 1.5), 0.6);
  d = smin(d, sdSphere(p - vec3(8.0, 2.0, -22.0), 2.0), 0.6);
  d = smin(d, sdBox(p - vec3(-2.0, 1.0, -24.0), vec3(1.0, 2.0, 1.0)) - 0.2, 0.5);
  d = smin(d, sdCapsule(p, vec3(4.0, 0.0, -28.0), vec3(6.0, 5.0, -30.0), 0.7), 0.6);
  d = smin(d, sdEllipsoid(p - vec3(-10.0, 2.0, -34.0), vec3(3.0, 2.0, 2.5)), 0.8);
  d = smin(d, sdTorus(p - vec3(10.0, 1.0, -36.0), vec2(2.5, 0.6)), 0.5);
  d = smin(d, sdSphere(p - vec3(0.0, 3.0, -44.0), 3.0), 1.0);
  return d;
}
#elif SCENE == 3
float map(vec3 p){
  vec3 q = p; q.xz = mod(p.xz + 6.0, 12.0) - 6.0;
  float d = p.y;
  d = smin(d, sdCapsule(q, vec3(0.0), vec3(0.0, 3.0, 0.0), 0.4), 0.5);
  d = smin(d, sdEllipsoid(q - vec3(0.0, 4.0, 0.0), vec3(2.2, 1.6, 2.2)), 0.6);
  d = min(d, sdSphere(q - vec3(3.0, 0.6, 2.0), 0.8));
  return d;
}
#elif SCENE == 4
float map(vec3 p){ return (p.y + 6.0 - terrainH(p.xz)) * 0.55; }
#elif SCENE == 6
/* a bounded raymarched thing to drop into a mesh world: metaballs around uAt */
uniform vec3 uAt; uniform float uTime;
float map(vec3 p){
  p -= uAt; float d = sdSphere(p, 2.2);
  for (int i = 0; i < 5; i++){ float a = float(i) * 1.257 + uTime; d = smin(d, sdSphere(p - vec3(cos(a) * 3.2, sin(a * 1.7) * 1.4, sin(a) * 3.2), 0.9), 1.4); }
  return d;
}
#else
float map(vec3 p){
  float h = terrainH(p.xz) - 6.0;
  float d = (p.y - h) * 0.55;
  d -= (fbm3(p * 0.9) - 0.5) * 0.5;
  vec3 q = p; q.xz = mod(p.xz + 7.0, 14.0) - 7.0; q.y -= terrainH(p.xz - q.xz) - 6.0;
  d = min(d, sdCapsule(q, vec3(0.0), vec3(0.0, 3.0, 0.0), 0.35));
  d = smin(d, sdEllipsoid(q - vec3(0.0, 4.2, 0.0), vec3(2.0, 1.7, 2.0)), 0.5);
  return d * 0.8;
}
#endif
vec3 nrm(vec3 p, float e){
  const vec2 k = vec2(1.0, -1.0) * 0.5773;
  return normalize(k.xyy * map(p + k.xyy * e) + k.yyx * map(p + k.yyx * e) + k.yxy * map(p + k.yxy * e) + k.xxx * map(p + k.xxx * e));
}
#ifdef SOFT_SHADOW
float shadow(vec3 ro, vec3 rd){
  float res = 1.0, t = 0.08;
  for (int i = 0; i < 24; i++){ float h = map(ro + rd * t); res = min(res, 10.0 * h / t); t += clamp(h, 0.05, 2.5); if (res < 0.004 || t > 60.0) break; }
  return clamp(res, 0.0, 1.0);
}
#endif
#ifdef AMBIENT_OCC
float ao(vec3 p, vec3 n){
  float o = 0.0, s = 1.0;
  for (int i = 0; i < 5; i++){ float h = 0.02 + 0.12 * float(i); o += (h - map(p + n * h)) * s; s *= 0.9; }
  return clamp(1.0 - 2.5 * o, 0.0, 1.0);
}
#endif
void main(){
  vec4 pv = uProjInv * vec4(vNdc, 1.0, 1.0);
  vec3 rdv = normalize(pv.xyz / pv.w);
  vec3 rd = normalize(mat3(uCamWorld) * rdv), ro = uCamWorld[3].xyz;
  float tMax = MAXD;
  vec3 back = uSky;
  #ifdef USE_SCENE_DEPTH
    vec2 uv = vNdc * 0.5 + 0.5;
    back = texture2D(tColor, uv).rgb;
    /* invert three's log depth: depth = log2(1 + w) * FC / 2  ->  w, the view-space distance along -Z */
    float w = exp2(texture2D(tDepth, uv).x * 2.0 / uFC) - 1.0;
    tMax = min(tMax, w / max(-rdv.z, 1e-4));
  #endif
  float t = 0.05; bool hit = false;
  #ifdef SHOW_STEPS
  float n = 0.0;
  #endif
  for (int i = 0; i < STEPS; i++){
    float d = map(ro + rd * t);
    #ifdef SHOW_STEPS
    n += 1.0;
    #endif
    if (d < 0.0008 * t + 0.0005) { hit = true; break; }
    t += d;
    if (t > tMax) break;
  }
  /* out of steps while still inside the range: shade where the ray stopped instead of
     leaving a hole (grazing rays along a ridge are the usual case) */
  if (!hit && t < tMax && tMax >= MAXD) hit = true;
  vec3 col = back;
  if (hit && t <= tMax) {
    vec3 p = ro + rd * t, nn = nrm(p, 0.001 * t + 0.001);
    #if SCENE == 4 || SCENE == 5
      float slope = 1.0 - nn.y;
      vec3 alb = mix(vec3(0.37, 0.68, 0.24), vec3(0.45, 0.42, 0.38), smoothstep(0.18, 0.4, slope));
      alb = mix(alb, vec3(0.94, 0.97, 0.98), smoothstep(9.0, 13.0, p.y + 6.0 * (1.0 - slope)));
      #if SCENE == 5
        float above = p.y - (terrainH(p.xz) - 6.0);
        if (above > 0.45) alb = above > 2.4 ? vec3(0.20, 0.46, 0.19) : vec3(0.44, 0.29, 0.17);
      #endif
    #else
      #if SCENE == 6
      vec3 alb = vec3(0.85, 0.35, 0.75);
      #else
      vec3 alb = p.y < 0.02 ? vec3(0.37, 0.68, 0.24) : vec3(0.72, 0.68, 0.62);
      #endif
    #endif
    float sun = max(dot(nn, uSunDir), 0.0);
    #ifdef SOFT_SHADOW
      sun *= shadow(p + nn * 0.02, uSunDir);
    #endif
    vec3 hemi = mix(vec3(0.267), vec3(1.0), 0.5 * nn.y + 0.5) * 0.7;
    #ifdef AMBIENT_OCC
      hemi *= ao(p, nn);
    #endif
    col = alb * (hemi + vec3(1.0, 0.96, 0.84) * 1.2 * sun);
    col = mix(col, uSky, smoothstep(uFogNear, uFogFar, t * -rdv.z));
  }
  #ifdef SHOW_STEPS
    col = vec3(n / float(STEPS), 0.15, 1.0 - n / float(STEPS));
  #endif
  gl_FragColor = vec4(col, 1.0);
}
`;

export function fullscreenRaymarch(camera, o = {}) {
  const defines = { SCENE: o.scene || 2, STEPS: o.steps || 64, MAXD: (o.maxd || 400).toFixed(1) };
  if (o.shadow) defines.SOFT_SHADOW = 1;
  if (o.ao) defines.AMBIENT_OCC = 1;
  if (o.showSteps) defines.SHOW_STEPS = 1;
  if (o.sceneDepth) defines.USE_SCENE_DEPTH = 1;
  const uniforms = {
    uProjInv: { value: camera.projectionMatrixInverse }, uCamWorld: { value: camera.matrixWorld },
    uSunDir: { value: new THREE.Vector3(...GAME.sunDir).normalize() }, uSky: { value: new THREE.Color(GAME.sky) },
    uFogNear: { value: GAME.fogNear }, uFogFar: { value: GAME.fogFar },
    uAt: { value: new THREE.Vector3() }, uTime: { value: 0 }, tColor: { value: null }, tDepth: { value: null }, uFC: { value: 2.0 / (Math.log(camera.far + 1.0) / Math.LN2) },
  };
  const material = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, defines, uniforms, depthTest: false, depthWrite: false });
  if (o.accumulate) accumulate(material);
  const tri = new THREE.BufferGeometry();
  tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const mesh = new THREE.Mesh(tri, material); mesh.frustumCulled = false;
  const scene = new THREE.Scene(); scene.add(mesh);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  return { material, uniforms, scene, cam, render: (renderer, target) => { renderer.setRenderTarget(target || null); renderer.render(scene, cam); } };
}

/* For timing: add each pass onto the target instead of replacing it. A pass whose
 * output is overwritten before anyone reads it can be dropped by the driver or by a
 * tile-based GPU (measured: without this, 80 passes cost the same as 1). An additive
 * pass cannot be dropped, because the next one needs its result. */
export function accumulate(material) {
  material.blending = THREE.CustomBlending; material.blendEquation = THREE.AddEquation;
  material.blendSrc = THREE.OneFactor; material.blendDst = THREE.OneFactor;
  material.blendSrcAlpha = THREE.OneFactor; material.blendDstAlpha = THREE.OneFactor;
  return material;
}

/* trivial full-screen pass: the fixed cost of a pass at a given size */
export function flatPass(o = {}) {
  const tri = new THREE.BufferGeometry();
  tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const mesh = new THREE.Mesh(tri, new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: 'varying vec2 vNdc; void main(){ gl_FragColor = vec4(vNdc * 0.5 + 0.5, 0.3, 1.0); }', depthTest: false, depthWrite: false }));
  mesh.frustumCulled = false;
  if (o.accumulate) accumulate(mesh.material);
  const scene = new THREE.Scene(); scene.add(mesh);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  return { render: (renderer, target) => { renderer.setRenderTarget(target || null); renderer.render(scene, cam); } };
}
