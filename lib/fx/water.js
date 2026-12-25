/* Water for the sea, the lakes and the rivers, entirely on the GPU.
 *
 *   const water = createWater({ THREE });
 *   const mat = water.material('sea' | 'lake' | 'river', { ...MeshStandardMaterial options });
 *   water.setIslands([{x,z,r}, ...]);                 // shorelines the sea foams against (max 4)
 *   water.update(time, sky, sunDir, storm);           // every frame
 *   water.setQuality(level);                          // 0 drops ripples and foam detail
 *   water.lakeGeometry(loopInner, loopOuter, r)       // disc with a distance-to-shore attribute
 *   water.riverGeometry(pts, width, y)                // ribbon with uv = (across 0..1, metres along)
 *   water.riverLength(pts)                            // for the 'river' material's length option
 *   water.capGeometry(pts, width, y, end)             // the ribbon's round end: false first, true last
 *
 * The materials are MeshStandardMaterials patched with onBeforeCompile, so
 * lights, shadows, fog and the logarithmic depth buffer keep working. What
 * the patch adds:
 *   - low-poly facets without geometry: the fragment shader finds the cell of
 *     a triangular lattice it is in and shades it with one flat normal taken
 *     from a travelling wave field (the facets fade out with distance, before
 *     they could alias)
 *   - fine moving ripples inside the facets, which is where the glints live
 *   - fresnel: the surface turns into the sky's colour at grazing angles and
 *     picks up the sunset glow in the sun's direction
 *   - the sun / moon glint comes from the scene's own directional light
 *   - shallows and animated foam against the shore
 * Lakes and rivers have no depth to look into, so they stay opaque and keep
 * the exact heights and polygon offsets of the layers they replace.
 */

const PARS_VERT = /* glsl */ `
varying vec3 vWPos;
#if defined(WATER_LAKE)
attribute float aShore;
varying float vShore;
#endif
#if defined(WATER_RIVER)
varying vec2 vRiver;
#endif
`;

const PARS_FRAG = /* glsl */ `
varying vec3 vWPos;
uniform float uWTime;
uniform vec3 uWSunDir;
uniform vec3 uWZenith;
uniform vec3 uWHorizon;
uniform vec3 uWGlow;
uniform float uWGlowAmt;
uniform float uWChop;
uniform vec3 uWShallow;
#if defined(WATER_SEA)
uniform vec3 uWIsl[4];
#endif
#if defined(WATER_LAKE)
varying float vShore;
#endif
#if defined(WATER_RIVER)
varying vec2 vRiver;
uniform float uWWidth;
uniform float uWLen;
#endif

float wHash(vec2 p){
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float wNoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(wHash(i), wHash(i + vec2(1.0, 0.0)), f.x),
             mix(wHash(i + vec2(0.0, 1.0)), wHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
/* the travelling wave field, in units of WAVE_LEN */
float wHeight(vec2 p, float t){
  p *= WAVE_FREQ;
  float h = sin(p.x * 0.92 + p.y * 0.36 + t * 1.15) * 0.50;
  h += sin(-p.x * 0.57 + p.y * 1.21 + t * 1.45) * 0.33;
  h += sin(p.x * 1.83 - p.y * 1.47 + t * 2.10) * 0.17;
  return h;
}
vec2 wSlope(vec2 p, float t){
  vec2 q = p * WAVE_FREQ;
  vec2 g = vec2(0.92, 0.36) * cos(q.x * 0.92 + q.y * 0.36 + t * 1.15) * 0.50;
  g += vec2(-0.57, 1.21) * cos(-q.x * 0.57 + q.y * 1.21 + t * 1.45) * 0.33;
  return g * WAVE_FREQ;
}
/* one flat normal per cell of a triangular lattice: the low-poly look */
vec3 wFacet(vec2 p, float t, float amp, out vec2 cellId){
  const float F = 0.3660254, G = 0.2113249;
  vec2 q = p / FACET;
  vec2 i = floor(q + (q.x + q.y) * F);
  vec2 x0 = q - i + (i.x + i.y) * G;
  vec2 o = x0.x > x0.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec2 a = (i - (i.x + i.y) * G) * FACET;
  vec2 b = a + (o - G) * FACET;
  vec2 c = a + (1.0 - 2.0 * G) * FACET;
  cellId = i * 2.0 + o;
  vec3 A = vec3(a.x, wHeight(a, t) * amp, a.y);
  vec3 B = vec3(b.x, wHeight(b, t) * amp, b.y);
  vec3 C = vec3(c.x, wHeight(c, t) * amp, c.y);
  vec3 n = cross(B - A, C - A);
  return normalize(n.y < 0.0 ? -n : n);
}
vec2 wRipple(vec2 p, float t){
  p *= RIPPLE_FREQ;
  vec2 g = vec2(1.9, 0.7) * cos(p.x * 1.9 + p.y * 0.7 + t * 2.3) * 0.42;
  g += vec2(-1.1, 2.3) * cos(-p.x * 1.1 + p.y * 2.3 - t * 2.9) * 0.34;
  g += vec2(3.1, -2.2) * cos(p.x * 3.1 - p.y * 2.2 + t * 3.7) * 0.24;
  return g;
}
`;

/* runs right after <color_fragment>: everything the later hooks need */
const BODY_FRAG = /* glsl */ `
vec2 wP = vWPos.xz;
float wT = uWTime;
#if defined(WATER_RIVER)
  /* river space: metres across, metres downstream; the pattern flows */
  wP = vec2((vRiver.x - 0.5) * uWWidth, vRiver.y - uWTime * FLOW);
  float wShoreD = min(vRiver.x, 1.0 - vRiver.x) * uWWidth;
  /* past either end the bank curves round the river's last point */
  float wOver = max(-vRiver.y, vRiver.y - uWLen);
  if (wOver > 0.0) wShoreD = uWWidth * 0.5 - length(vec2((vRiver.x - 0.5) * uWWidth, wOver));
#elif defined(WATER_LAKE)
  float wShoreD = vShore;
#else
  /* The sheet runs on under the islands, and the logarithmic depth buffer
     keeps the GPU from rejecting those pixels early: stop here instead. What
     counts is where the line of sight goes through ground level (y = 0), not
     where it meets the sea: from far out it slips in through the open ring
     between a biome island's ground and its rim, some 20 m inside the
     shoreline, and meets the sea well inland. */
  vec2 wGr = mix(wP, cameraPosition.xz, cameraPosition.y > 0.0 ? vWPos.y / (vWPos.y - cameraPosition.y) : 0.0);
  float wShoreD = 1.0e5;
  for (int wi = 0; wi < 4; wi++) wShoreD = min(wShoreD, length(wGr - uWIsl[wi].xy) - uWIsl[wi].z);
  if (wShoreD < -SEA_CUT) discard;
  wShoreD = 1.0e5;
  for (int wi = 0; wi < 4; wi++) wShoreD = min(wShoreD, length(wP - uWIsl[wi].xy) - uWIsl[wi].z);
#endif
vec3 wV = cameraPosition - vWPos;
float wDist = length(wV);
wV /= max(wDist, 1e-4);
/* how many facets one pixel covers: beyond ~1 they would shimmer, so fade */
vec2 wFw = fwidth(wP);
float wDetail = 1.0 - smoothstep(0.3, 1.2, max(wFw.x, wFw.y) / FACET);
float wAmp = WAVE_AMP * (1.0 + uWChop * CHOP);
vec2 wCell;
vec3 wN = wFacet(wP, wT, wAmp, wCell);
vec2 wSm = wSlope(wP, wT) * wAmp;
vec3 wNs = normalize(vec3(-wSm.x, 1.0, -wSm.y));
wN = normalize(mix(mix(vec3(0.0, 1.0, 0.0), wNs, wDetail * 0.6 + 0.25), wN, wDetail));
#ifndef WATER_LOW
  vec2 wR = wRipple(wP + wCell * 0.37, wT) * RIPPLE_AMP * (1.0 + uWChop * 0.8);
  wR *= 1.0 - smoothstep(0.25, 1.0, max(wFw.x, wFw.y) * RIPPLE_FREQ);
  wN = normalize(wN + vec3(wR.x, 0.0, wR.y));
#endif
#if defined(WATER_RIVER)
  /* back from river space to the world: rotate about y by the flow direction */
  {
    vec3 wDx = dFdx(vWPos), wDy = dFdy(vWPos);
    vec2 wUx = dFdx(vRiver), wUy = dFdy(vRiver);
    float wDet = wUx.x * wUy.y - wUx.y * wUy.x;
    if (abs(wDet) > 1e-9) {
      vec3 wAlong = normalize((wDy * wUx.x - wDx * wUy.x) / wDet);
      vec3 wAcross = normalize(cross(vec3(0.0, 1.0, 0.0), wAlong));
      wN = normalize(wAcross * wN.x + vec3(0.0, wN.y, 0.0) + wAlong * wN.z);
    }
  }
#endif
/* clamp: two unit vectors can meet at a hair above 1, and pow() of less than 0 is NaN */
float wNV = clamp(dot(wN, wV), 0.0, 1.0);
float wFres = 0.03 + 0.97 * pow(1.0 - wNV, 4.6);
vec3 wRefl = reflect(-wV, wN);
wRefl.y = abs(wRefl.y);
#ifdef USE_FOG
  /* mirror the actual sky: the function the dome and the fog are drawn with */
  vec3 wSky = wcSkyColor(wRefl);
#else
  vec3 wSky = mix(uWHorizon, uWZenith, pow(clamp(wRefl.y, 0.0, 1.0), 0.55));
  wSky += uWGlow * uWGlowAmt * pow(max(dot(wRefl, uWSunDir), 0.0), 5.0) * 0.7;
#endif
/* shallows: the bed shows through near the shore */
float wShal = exp(-max(wShoreD, 0.0) / SHALLOW_LEN);
diffuseColor.rgb = mix(diffuseColor.rgb, uWShallow, wShal * 0.85);
float wFoam = 0.0;
#ifndef WATER_LOW
  {
    float wn1 = wNoise(wP * FOAM_FREQ + vec2(wT * 0.11, -wT * 0.07));
    float wn2 = wHash(wCell);
    /* the waterline breathes in and out; a thin lip of foam rides it */
    float wLap = wShoreD - FOAM_W * (0.25 + 0.3 * sin(wT * 0.8 + wn1 * 5.0 + wP.x * 0.05));
    float wLip = (1.0 - smoothstep(0.0, FOAM_W * 0.45, wLap)) * (0.45 + 0.55 * step(0.3, wn2 + wn1 * 0.4));
    /* rollers: thin lines that travel in to the shore and die out */
    float wBand = sin(wShoreD * FOAM_K + wT * 1.25 + wn1 * 3.0);
    float wLines = smoothstep(0.90, 0.985, wBand) * exp(-max(wShoreD, 0.0) / FOAM_REACH) * smoothstep(0.0, FOAM_W, wShoreD);
    wFoam = clamp(wLip + wLines * (0.25 + 0.75 * step(0.45, wn1 * 0.6 + wn2 * 0.5)), 0.0, 1.0) * 0.92;
    wFoam *= step(-0.6, wShoreD);
    #if defined(WATER_SEA)
      /* storm whitecaps on the facets that crest */
      float wCrest = smoothstep(0.55, 0.95, wHeight(wP, wT) * 0.5 + 0.5 + (wn2 - 0.5) * 0.5);
      wFoam = max(wFoam, wCrest * uWChop * 0.55 * wDetail * step(4.0, wShoreD));
    #endif
  }
#endif
`;

const DEFAULTS = {
  sea:   { color: 0x116fb0, shallow: 0x3fc0c4, roughness: 0.2, metalness: 0, transparent: true, opacity: 0.8,
           defs: { FACET: '2.6', WAVE_FREQ: '0.21', WAVE_AMP: '0.62', CHOP: '1.1', RIPPLE_FREQ: '1.35', RIPPLE_AMP: '0.045', SHALLOW_LEN: '11.0', FOAM_W: '0.8', FOAM_K: '1.05', FOAM_REACH: '7.0', FOAM_FREQ: '0.55', SEA_CUT: '40.0' } },
  lake:  { color: 0x1a6f9e, shallow: 0x55bedb, roughness: 0.18, metalness: 0,
           defs: { FACET: '1.15', WAVE_FREQ: '0.55', WAVE_AMP: '0.055', CHOP: '1.6', RIPPLE_FREQ: '3.1', RIPPLE_AMP: '0.02', SHALLOW_LEN: '2.6', FOAM_W: '0.3', FOAM_K: '2.6', FOAM_REACH: '1.6', FOAM_FREQ: '1.6' } },
  river: { color: 0x1a6f9e, shallow: 0x55bedb, roughness: 0.18, metalness: 0,
           defs: { FACET: '1.0', WAVE_FREQ: '0.8', WAVE_AMP: '0.05', CHOP: '1.6', RIPPLE_FREQ: '3.4', RIPPLE_AMP: '0.026', SHALLOW_LEN: '1.3', FOAM_W: '0.26', FOAM_K: '3.0', FOAM_REACH: '1.0', FOAM_FREQ: '1.9', FLOW: '1.3' } },
};

export function createWater(ctx) {
  const { THREE } = ctx;
  const shared = {
    uWTime: { value: 0 },
    uWSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uWZenith: { value: new THREE.Color(0.17, 0.43, 0.86) },
    uWHorizon: { value: new THREE.Color(0.63, 0.83, 0.97) },
    uWGlow: { value: new THREE.Color(1, 0.6, 0.3) },
    uWGlowAmt: { value: 0 },
    uWChop: { value: 0 },
    uWIsl: { value: [new THREE.Vector3(0, 0, -1e5), new THREE.Vector3(0, 0, -1e5), new THREE.Vector3(0, 0, -1e5), new THREE.Vector3(0, 0, -1e5)] },
  };
  const materials = [];
  let low = false;

  function material(kind, opts) {
    const D = DEFAULTS[kind] || DEFAULTS.lake;
    const o = Object.assign({ color: D.color, roughness: D.roughness, metalness: D.metalness, flatShading: false }, opts || {});
    const shallow = new THREE.Color(o.shallow == null ? D.shallow : o.shallow);
    const width = o.width || 10, length = o.length || 1e9;
    delete o.shallow; delete o.width; delete o.length;
    if (D.transparent && o.transparent == null) { o.transparent = true; o.opacity = o.opacity == null ? D.opacity : o.opacity; }
    const mat = new THREE.MeshStandardMaterial(o);
    const defs = Object.assign({}, D.defs);
    defs['WATER_' + kind.toUpperCase()] = '';
    mat.userData.water = { kind, defs, baseRoughness: mat.roughness, uniforms: { uWShallow: { value: shallow }, uWWidth: { value: width }, uWLen: { value: length } } };
    mat.onBeforeCompile = (shader) => {
      const w = mat.userData.water;
      Object.assign(shader.uniforms, shared, w.uniforms);
      let head = '';
      for (const k in w.defs) head += '#define ' + k + ' ' + w.defs[k] + '\n';
      if (low) head += '#define WATER_LOW\n';
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', head + '#include <common>\n' + PARS_VERT)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
#if defined(WATER_LAKE)
vShore = aShore;
#endif
#if defined(WATER_RIVER)
vRiver = uv;
#endif`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', head + '#include <common>\n' + PARS_FRAG)
        .replace('#include <color_fragment>', '#include <color_fragment>\n' + BODY_FRAG)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = mix(0.5, roughnessFactor, wDetail * 0.8 + 0.2);`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
normal = normalize(mat3(viewMatrix) * wN);`)
        .replace('vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + reflectedLight.directSpecular + reflectedLight.indirectSpecular + totalEmissiveRadiance;',
          `vec3 wDiff = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
vec3 wSpec = min(reflectedLight.directSpecular + reflectedLight.indirectSpecular, vec3(8.0));
vec3 wIrr = wDiff / max(diffuseColor.rgb, vec3(0.04));
vec3 outgoingLight = mix(wDiff, wSky, wFres) + wSpec + totalEmissiveRadiance;
outgoingLight = mix(outgoingLight, min(wIrr, vec3(1.25)) * 0.94, wFoam);
diffuseColor.a = mix(diffuseColor.a, 1.0, max(max(wFres, wFoam), 1.0 - exp(-wDist / 70.0)));`);
    };
    /* three keys programs on onBeforeCompile's source text, which is the
       same for every water material: tell the kinds and tiers apart here */
    mat.customProgramCacheKey = () => 'wc-water-' + kind + (low ? '-low' : '');
    materials.push(mat);
    return mat;
  }

  /* loops: [[x,y],...] in the lake's local XY plane (the mesh is laid flat by
     rotation.x = -PI/2, like the shore rings it sits inside) */
  function lakeGeometry(inner, outer, r, innerD) {
    const n = inner.length, pos = [0, 0, 0], shore = [r], idx = [];
    for (let i = 0; i < n; i++) { pos.push(inner[i][0], inner[i][1], 0); shore.push(innerD); }
    for (let i = 0; i < n; i++) { pos.push(outer[i][0], outer[i][1], 0); shore.push(0); }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, a = 1 + i, b = 1 + j, c = 1 + n + i, d = 1 + n + j;
      idx.push(0, a, b, a, c, d, a, d, b);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aShore', new THREE.Float32BufferAttribute(shore, 1));
    g.setIndex(idx); g.computeVertexNormals();
    return g;
  }
  /* same footprint as the game's riverRibbon(), plus uv = (across, metres along) */
  function riverGeometry(pts, width, y) {
    const n = pts.length, pos = [], uv = [], idx = [];
    let along = 0;
    for (let i = 0; i < n; i++) {
      const p = pts[i], prev = pts[Math.max(0, i - 1)], next = pts[Math.min(n - 1, i + 1)];
      let dx = next[0] - prev[0], dz = next[1] - prev[1];
      const len = Math.hypot(dx, dz) || 1; dx /= len; dz /= len;
      const nx = -dz, nz = dx, half = width / 2;
      if (i) along += Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]);
      pos.push(p[0] + nx * half, y, p[1] + nz * half, p[0] - nx * half, y, p[1] - nz * half);
      uv.push(0, along, 1, along);
    }
    for (let i = 0; i < n - 1; i++) { const a = i * 2, b = a + 1, c = a + 2, d = a + 3; idx.push(a, c, b, b, c, d); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();
    return g;
  }
  function riverLength(pts) {
    let l = 0;
    for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return l;
  }
  /* round end of a river: half a disc that starts on the ribbon's own end edge
     (the same two corners, so there is no seam and no overlap to flicker) and
     whose uv runs on past the end */
  function capGeometry(pts, width, y, end) {
    const N = 12, r = width / 2, last = pts.length - 1, along = end ? riverLength(pts) : 0, out = end ? 1 : -1;
    const p = pts[end ? last : 0], a = pts[end ? last - 1 : 0], b = pts[end ? last : 1];
    let dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz) || 1; dx /= len; dz /= len;
    const pos = [], uv = [], idx = [];
    for (let i = 0; i <= N; i++) {
      const c = i === N ? -1 : Math.cos((i / N) * Math.PI), s = i === N ? 0 : Math.sin((i / N) * Math.PI) * out;
      pos.push(p[0] + (-dz * c + dx * s) * r, y, p[1] + (dx * c + dz * s) * r);
      uv.push(0.5 - c * 0.5, along + s * r);
    }
    for (let i = 1; i < N; i++) { if (end) idx.push(0, i, i + 1); else idx.push(0, i + 1, i); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();
    return g;
  }

  return {
    material, lakeGeometry, riverGeometry, riverLength, capGeometry, shared, materials,
    setIslands(list) {
      for (let i = 0; i < 4; i++) {
        const it = list[i];
        if (it) shared.uWIsl.value[i].set(it.x, it.z, it.r); else shared.uWIsl.value[i].set(0, 0, -1e5);
      }
    },
    update(time, sky, sunDir, storm) {
      shared.uWTime.value = time;
      shared.uWChop.value = storm;
      if (sky) {
        shared.uWZenith.value.copy(sky.zenith).lerp(sky.stormCol, storm * 0.85);
        shared.uWHorizon.value.copy(sky.fog);
        shared.uWGlow.value.copy(sky.glow);
        shared.uWGlowAmt.value = sky.glowAmt;
      }
      if (sunDir) shared.uWSunDir.value.copy(sunDir);
    },
    setQuality(level) {
      const want = level <= 0;
      if (want === low) return;
      low = want;
      for (let i = 0; i < materials.length; i++) materials[i].needsUpdate = true;
    },
  };
}
