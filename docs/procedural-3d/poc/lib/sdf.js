/* Signed-distance-field rendering inside a three r128 scene.
 *
 *   sdfImpostor({ map, half, center, steps })  -> { material, depthMaterial, geometry, mesh(), instanced(n) }
 *
 * The object is a box (its bounding volume) drawn with a ShaderMaterial whose
 * fragment shader sphere-traces `map` inside the box and then writes the depth
 * of the hit point with the SAME formula three r128 uses for its logarithmic
 * depth buffer, so the result intersects ordinary meshes correctly both ways.
 * It reads three's own light, shadow and fog uniforms (lights:true, fog:true),
 * so it is lit, shadowed and fogged like a MeshStandardMaterial next to it, and
 * a second material (customDepthMaterial) traces it from the sun's orthographic
 * camera so that it casts a shadow shaped like the surface, not like the box.
 *
 * WebGL2 only: needs inverse(), gl_FragDepth and (for the noise) uint maths.
 */
import { THREE } from './common.js';

/* Distance functions and operators. The primitives are the standard closed
 * forms (see Quilez, "distance functions", iquilezles.org/articles/distfunctions). */
export const SDF_LIB = /* glsl */ `
float sdSphere(vec3 p, float r){ return length(p) - r; }
float sdBox(vec3 p, vec3 b){ vec3 q = abs(p) - b; return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0); }
float sdEllipsoid(vec3 p, vec3 r){ float k0 = length(p / r); float k1 = length(p / (r * r)); return k0 * (k0 - 1.0) / k1; }
float sdCapsule(vec3 p, vec3 a, vec3 b, float r){ vec3 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h) - r; }
/* capped cone centred on the origin: half height h, radius r1 at -h and r2 at +h */
float sdCappedCone(vec3 p, float h, float r1, float r2){
  vec2 q = vec2(length(p.xz), p.y);
  vec2 k1 = vec2(r2, h), k2 = vec2(r2 - r1, 2.0 * h);
  vec2 ca = vec2(q.x - min(q.x, (q.y < 0.0) ? r1 : r2), abs(q.y) - h);
  vec2 cb = q - k1 + k2 * clamp(dot(k1 - q, k2) / dot(k2, k2), 0.0, 1.0);
  float s = (cb.x < 0.0 && ca.y < 0.0) ? -1.0 : 1.0;
  return s * sqrt(min(dot(ca, ca), dot(cb, cb)));
}
float sdTorus(vec3 p, vec2 t){ vec2 q = vec2(length(p.xz) - t.x, p.y); return length(q) - t.y; }
/* polynomial smooth minimum: blends two shapes over a band of width k */
float smin(float a, float b, float k){ float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
float smax(float a, float b, float k){ return -smin(-a, -b, k); }

/* Lattice noise on an INTEGER hash. Unsigned integer arithmetic is exact in
 * GLSL ES 3.00, so the lattice values are identical on every GPU; only the
 * final interpolation is floating point (correctly rounded + - *). */
uint wcHash(uvec3 v){
  v = v * uvec3(0x9E3779B1u, 0x85EBCA77u, 0xC2B2AE3Du);
  uint h = v.x ^ v.y ^ v.z;
  h ^= h >> 15; h *= 0x2C1B3C6Du; h ^= h >> 12; h *= 0x297A2D39u; h ^= h >> 15;
  return h;
}
float wcRand(ivec3 c){ return float(wcHash(uvec3(c)) >> 8) * (1.0 / 16777216.0); }
float vnoise(vec3 x){
  vec3 f0 = floor(x); ivec3 i = ivec3(f0); vec3 f = x - f0;
  vec3 u = f * f * (3.0 - 2.0 * f);
  float a = wcRand(i), b = wcRand(i + ivec3(1,0,0)), c = wcRand(i + ivec3(0,1,0)), d = wcRand(i + ivec3(1,1,0));
  float e = wcRand(i + ivec3(0,0,1)), g = wcRand(i + ivec3(1,0,1)), h = wcRand(i + ivec3(0,1,1)), k = wcRand(i + ivec3(1,1,1));
  return mix(mix(mix(a, b, u.x), mix(c, d, u.x), u.y), mix(mix(e, g, u.x), mix(h, k, u.x), u.y), u.z);
}
float fbm3(vec3 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 3; i++){ s += a * vnoise(p); p = p * 2.02 + 17.3; a *= 0.5; } return s; }
float fbm5(vec3 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++){ s += a * vnoise(p); p = p * 2.02 + 17.3; a *= 0.5; } return s; }
`;

const VERT = /* glsl */ `
varying vec3 vRoO; varying vec3 vRdO;   /* ray in object space */
varying vec3 vRoW; varying vec3 vRdW;   /* the same ray in world space (same affine parameter) */
varying vec3 vM0; varying vec3 vM1; varying vec3 vM2;
void main(){
  mat4 m = modelMatrix;
  #ifdef USE_INSTANCING
    m = modelMatrix * instanceMatrix;
  #endif
  mat4 mi = inverse(m);
  vec4 wp = m * vec4(position, 1.0);
  if (isOrthographic) {
    /* shadow pass: parallel rays along the light camera's -Z */
    vec3 fwd = -normalize(vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]));
    vRdW = fwd;
    vRoW = wp.xyz - fwd * 64.0;
  } else {
    vRoW = cameraPosition;
    vRdW = wp.xyz - cameraPosition;
  }
  vRoO = (mi * vec4(vRoW, 1.0)).xyz;
  vRdO = (mi * vec4(vRdW, 0.0)).xyz;
  vM0 = m[0].xyz; vM1 = m[1].xyz; vM2 = m[2].xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const FRAG_HEAD = /* glsl */ `
uniform vec3 uBoxMin; uniform vec3 uBoxMax;
uniform mat4 projectionMatrix;
#if defined( USE_LOGDEPTHBUF ) && defined( USE_LOGDEPTHBUF_EXT )
  uniform float logDepthBufFC;
#endif
varying vec3 vRoO; varying vec3 vRdO; varying vec3 vRoW; varying vec3 vRdW;
varying vec3 vM0; varying vec3 vM1; varying vec3 vM2;
`;

/* trace inside the box; leaves: hit position (object + world), clip-space position */
const FRAG_TRACE = /* glsl */ `
  float rayLen = length(vRdO);
  vec3 rd = vRdO / rayLen, ro = vRoO;
  vec3 inv = 1.0 / rd;
  vec3 ta = (uBoxMin - ro) * inv, tb = (uBoxMax - ro) * inv;
  vec3 tn = min(ta, tb), tf = max(ta, tb);
  float t = max(max(max(tn.x, tn.y), tn.z), 0.0), tEnd = min(min(tf.x, tf.y), tf.z);
  if (tEnd <= t) discard;
  bool hit = false;
  #ifdef SHOW_STEPS
  float steps = 0.0;
  #endif
  #ifdef SDF_BACKFACE
    /* shadow pass: find the surface from behind, the way three draws a mesh's
       back faces into the shadow map, so lit faces do not shadow themselves */
    float tBack = tEnd;
    for (int i = 0; i < SDF_STEPS; i++){
      float d = map(ro + rd * tBack);
      if (d < SDF_EPS) { hit = true; break; }
      tBack -= d;
      if (tBack < t) break;
    }
    t = tBack;
  #else
  for (int i = 0; i < SDF_STEPS; i++){
    float d = map(ro + rd * t);
    #ifdef SHOW_STEPS
    steps += 1.0;
    #endif
    if (d < SDF_EPS) { hit = true; break; }
    t += d;
    if (t > tEnd) break;
  }
  #endif
  if (!hit) discard;
  vec3 p = ro + rd * t;
  vec3 pw = vRoW + vRdW * (t / rayLen);
  vec4 clip = projectionMatrix * viewMatrix * vec4(pw, 1.0);
`;

/* the depth three r128 itself would have written for a mesh fragment at pw:
 *   logdepthbuf_vertex    vFragDepth = 1.0 + gl_Position.w
 *   logdepthbuf_fragment  gl_FragDepth = log2( vFragDepth ) * logDepthBufFC * 0.5      (perspective)
 *                         gl_FragDepth = gl_FragCoord.z                                 (orthographic) */
const FRAG_DEPTH = /* glsl */ `
  float ndcDepth = clip.z / clip.w * 0.5 + 0.5;
  #ifdef SDF_WRITE_DEPTH
    #if defined( USE_LOGDEPTHBUF ) && defined( USE_LOGDEPTHBUF_EXT )
      gl_FragDepthEXT = isOrthographic ? ndcDepth : log2(1.0 + clip.w) * logDepthBufFC * 0.5;
    #else
      gl_FragDepthEXT = ndcDepth;
    #endif
  #endif
`;

const NORMAL = /* glsl */ `
vec3 sdfNormal(vec3 p){
  const vec2 e = vec2(1.0, -1.0) * 0.5773 * SDF_NEPS;
  return normalize(e.xyy * map(p + e.xyy) + e.yyx * map(p + e.yyx) + e.yxy * map(p + e.yxy) + e.xxx * map(p + e.xxx));
}
`;

function fragColor(mapGlsl) {
  return /* glsl */ `
#include <common>
#include <packing>
#include <bsdfs>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <fog_pars_fragment>
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
  uniform mat4 directionalShadowMatrix[ NUM_DIR_LIGHT_SHADOWS ];
#endif
${FRAG_HEAD}
${SDF_LIB}
${mapGlsl}
${NORMAL}
void main(){
${FRAG_TRACE}
${FRAG_DEPTH}
  #ifdef SDF_FLAT
    /* faceted look: the normal of the screen-space triangle, as flatShading does */
    vec3 nw = normalize(cross(dFdx(pw), dFdy(pw)));
    vec3 n = nw;
  #else
    vec3 n = sdfNormal(p);
    vec3 nw = normalize(mat3(vM0, vM1, vM2) * n);          /* rotation + uniform scale */
  #endif
  vec3 nv = normalize(mat3(viewMatrix) * nw);
  vec3 alb = albedo(p, n);

  /* MeshStandardMaterial as r128 evaluates it with one sun, one hemisphere light, no
     environment map and legacy light units: Lambert diffuse + GGX specular for the
     sun, Lambert diffuse for the hemisphere/ambient irradiance */
  GeometricContext geo; geo.position = (viewMatrix * vec4(pw, 1.0)).xyz; geo.normal = nv; geo.viewDir = normalize(-geo.position);
  vec3 irr = getAmbientLightIrradiance(ambientLightColor);
  #if NUM_HEMI_LIGHTS > 0
    irr += getHemisphereLightIrradiance(hemisphereLights[ 0 ], geo);
  #endif
  vec3 col = alb * irr * RECIPROCAL_PI;
  #if NUM_DIR_LIGHTS > 0
    float sh = 1.0;
    #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
      if (receiveShadow) {
        vec4 sc = directionalShadowMatrix[ 0 ] * vec4(pw + nw * directionalLightShadows[ 0 ].shadowNormalBias, 1.0);
        sh = getShadow(directionalShadowMap[ 0 ], directionalLightShadows[ 0 ].shadowMapSize, directionalLightShadows[ 0 ].shadowBias, directionalLightShadows[ 0 ].shadowRadius, sc);
      }
    #endif
    IncidentLight dl; dl.color = directionalLights[ 0 ].color; dl.direction = directionalLights[ 0 ].direction; dl.visible = true;
    vec3 irradiance = saturate(dot(nv, dl.direction)) * dl.color * PI;          /* legacy (non-physical) light units */
    col += sh * irradiance * (BRDF_Diffuse_Lambert(alb) + BRDF_Specular_GGX(dl, geo.viewDir, nv, vec3(0.04), SDF_ROUGHNESS));
  #endif
  #ifdef SHOW_STEPS
    col = vec3(steps / float(SDF_STEPS), 0.2, 1.0 - steps / float(SDF_STEPS));
  #endif
  #ifdef USE_FOG
    /* three's linear fog, with the depth of the HIT point instead of a varying */
    #ifdef FOG_EXP2
      float fogFactor = 1.0 - exp(-fogDensity * fogDensity * clip.w * clip.w);
    #else
      float fogFactor = smoothstep(fogNear, fogFar, clip.w);
    #endif
    col = mix(col, fogColor, fogFactor);
  #endif
  gl_FragColor = vec4(col, 1.0);
}
`;
}

function fragDepth(mapGlsl) {
  return /* glsl */ `
#include <common>
#include <packing>
${FRAG_HEAD}
${SDF_LIB}
${mapGlsl}
void main(){
${FRAG_TRACE}
${FRAG_DEPTH}
  gl_FragColor = packDepthToRGBA(ndcDepth);   /* what MeshDepthMaterial( RGBADepthPacking ) writes */
}
`;
}

export function sdfImpostor(o) {
  const half = o.half || [1, 1, 1], c = o.center || [0, 0, 0];
  const min = new THREE.Vector3(c[0] - half[0], c[1] - half[1], c[2] - half[2]);
  const max = new THREE.Vector3(c[0] + half[0], c[1] + half[1], c[2] + half[2]);
  const defines = Object.assign({ SDF_ROUGHNESS: (o.roughness == null ? 0.92 : o.roughness).toFixed(3), SDF_STEPS: o.steps || 64, SDF_EPS: (o.eps || 0.002).toFixed(5), SDF_NEPS: (o.neps || 0.002).toFixed(5) }, o.defines || {});
  if (o.writeDepth !== false) defines.SDF_WRITE_DEPTH = 1;
  if (o.flat) defines.SDF_FLAT = 1;
  const box = { uBoxMin: { value: min }, uBoxMax: { value: max } };
  const material = new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: fragColor(o.map), defines,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.lights, THREE.UniformsLib.fog, o.uniforms || {}, box]),
    lights: true, fog: true, side: THREE.BackSide,
  });
  material.extensions.derivatives = true;
  material.shadowSide = THREE.BackSide;
  /* merge() clones values; keep the caller's uniform objects shared so they can be animated */
  for (const k in (o.uniforms || {})) material.uniforms[k] = o.uniforms[k];
  const depthMaterial = new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: fragDepth(o.map), defines: Object.assign({}, defines, { SDF_WRITE_DEPTH: 1 }, o.shadowFront ? {} : { SDF_BACKFACE: 1 }),
    uniforms: Object.assign({}, o.uniforms || {}, box), side: THREE.BackSide,
  });
  const geometry = new THREE.BoxGeometry(half[0] * 2, half[1] * 2, half[2] * 2);
  geometry.translate(c[0], c[1], c[2]);
  const finish = (m) => { m.customDepthMaterial = depthMaterial; m.castShadow = o.castShadow !== false; m.receiveShadow = true; return m; };
  return {
    material, depthMaterial, geometry,
    mesh: () => finish(new THREE.Mesh(geometry, material)),
    instanced: (n) => { const im = finish(new THREE.InstancedMesh(geometry, material, n)); im.frustumCulled = false; return im; },
  };
}

/* ---- maps used by the pages ---- */

/* the game's tree (buildWorldGeometry: trunk cylinder + two foliage cones), as distances */
export const MAP_TREE = /* glsl */ `
float map(vec3 p){
  float trunk = sdCappedCone(p - vec3(0.0, 1.5, 0.0), 1.5, 0.5, 0.35);
  float f1 = sdCappedCone(p - vec3(0.0, 3.9, 0.0), 1.7, 2.3, 0.0);
  float f2 = sdCappedCone(p - vec3(0.0, 5.8, 0.0), 1.4, 1.7, 0.0);
  return min(trunk, min(f1, f2));
}
vec3 albedo(vec3 p, vec3 n){ return p.y < 2.2 && length(p.xz) < 0.52 ? vec3(0.478, 0.310, 0.169) : vec3(0.22, 0.47, 0.20); }
`;
export const TREE_BOUNDS = { half: [2.35, 3.65, 2.35], center: [0, 3.6, 0] };

/* a boulder: three blended ellipsoids, roughened with 3 octaves of noise */
export const MAP_ROCK = /* glsl */ `
float map(vec3 p){
  float d = sdEllipsoid(p - vec3(0.0, 0.42, 0.0), vec3(1.0, 0.62, 0.85));
  d = smin(d, sdEllipsoid(p - vec3(0.55, 0.3, 0.25), vec3(0.6, 0.42, 0.55)), 0.3);
  d = smin(d, sdEllipsoid(p - vec3(-0.5, 0.25, -0.3), vec3(0.55, 0.36, 0.5)), 0.3);
  d += (fbm3(p * 2.3) - 0.5) * 0.22;
  return d * 0.75;                       /* the displacement breaks the unit gradient: shorten the steps */
}
vec3 albedo(vec3 p, vec3 n){ return mix(vec3(0.42, 0.40, 0.38), vec3(0.56, 0.54, 0.50), vnoise(p * 6.0)); }
`;
export const ROCK_BOUNDS = { half: [1.35, 0.72, 1.2], center: [0, 0.52, 0] };

/* a soft organic shape that would need many triangles as a mesh: a mushroom-like blob */
export const MAP_BLOB = /* glsl */ `
uniform float uTime;
float map(vec3 p){
  float d = sdCapsule(p, vec3(0.0, 0.2, 0.0), vec3(0.0, 1.3, 0.0), 0.28);
  d = smin(d, sdEllipsoid(p - vec3(0.0, 1.55, 0.0), vec3(0.95, 0.5, 0.95)), 0.35);
  d = smin(d, sdSphere(p - vec3(0.75 * sin(uTime), 1.0 + 0.2 * cos(uTime * 1.3), 0.75 * cos(uTime)), 0.3), 0.4);
  d = smax(d, -sdSphere(p - vec3(0.0, 1.5, 0.95), 0.35), 0.15);
  return d;
}
vec3 albedo(vec3 p, vec3 n){ return mix(vec3(0.80, 0.25, 0.18), vec3(0.95, 0.90, 0.80), smoothstep(1.0, 1.25, p.y) * (1.0 - smoothstep(1.3, 1.6, p.y))); }
`;
export const BLOB_BOUNDS = { half: [1.25, 1.15, 1.25], center: [0, 1.05, 0] };

/* a plain sphere and a plain slab, for the lighting and depth checks */
export const MAP_SPHERE = /* glsl */ `
float map(vec3 p){ return sdSphere(p, 1.0); }
vec3 albedo(vec3 p, vec3 n){ return SDF_COLOR; }
`;
export const MAP_SLAB = /* glsl */ `
float map(vec3 p){ return sdBox(p, vec3(SLAB_X, 0.5, SLAB_Z)); }
vec3 albedo(vec3 p, vec3 n){ return SDF_COLOR; }
`;
