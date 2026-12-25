/* Sky: one dome shader (gradient, dawn/dusk scattering, sun, moon, stars,
 * storm), one instanced batch of low-poly clouds, and the fog that matches.
 *
 *   const sky = createSky({ THREE, scene, camera, renderer });   // BEFORE any material is drawn
 *   sky.update(sunDir, storm, flash, time);              // every frame
 *   sky.fog       THREE.Color  horizon colour straight ahead of the camera -> scene.fog.color
 *   sky.zenith / sky.horizon / sky.glow / sky.sunLight   colours for lights
 *   sky.day, sky.night, sky.dusk                         0..1 weights of the same model
 *   sky.setQuality(level)                                0 thins the clouds out, 0 and 1 drop their shadows
 *
 * Fog that fades into the sky, not into a colour
 * ----------------------------------------------
 * The sky is a gradient now, so one flat fog colour can only match it along
 * one line; anything tall or far would stand out as a pale cut-out and pop
 * when the distance culler hides it. createSky therefore replaces three's fog
 * chunks (they are global): every fogged material fades towards the colour the
 * sky has in that pixel's own direction, computed by the very function the
 * dome uses (SKY_GLSL). Land, sea and towers dissolve into exactly what is
 * behind them, at dawn towards the glow and away from it.
 * The inputs travel in one Float32Array uniform (wcFog) that is added to every
 * built-in shader's uniform set; three clones uniform values per material but
 * passes typed arrays through by reference, so one write per frame reaches
 * them all. A material that does not carry the uniform (a hand-written
 * ShaderMaterial with fog) reads zeros and falls back to plain scene.fog.color.
 *
 * The same global route carries three more things, all documented where they
 * are installed (installSkyFog): cloud shadows that drift over the land, the
 * soft fade at the edge of the shadow map, and night life (lit windows and
 * brighter lamps after dark).
 *
 * The dome is drawn last among the opaque objects at the far plane, so only
 * the pixels nothing else covered are shaded.
 *
 * Nothing in here draws from the world's seeded random stream.
 */

/* wcFog[0] = zenith rgb, 1 when live   wcFog[1] = horizon rgb, storm 0..1
   wcFog[2] = glow rgb, glow amount     wcFog[3] = sun direction
   wcFog[4] = storm lid rgb             wcFog[5] = sun corona rgb (0 when down)
   wcFog[6] = cloud shadows: drift x, drift z, strength, 1 / size
   wcFog[7] = night life: windows lit 0..1, boost for authored emissives */
export const SKY_GLSL = /* glsl */ `
uniform vec4 wcFog[ 8 ];
vec3 wcSkyColor( vec3 r ) {
	float up = clamp( r.y, 0.0, 1.0 );
	vec3 c = mix( wcFog[ 0 ].rgb, wcFog[ 1 ].rgb, pow( 1.0 - up, 3.2 ) );
	/* dawn / dusk: a warm band hugging the horizon on the sun's side */
	vec2 rxz = r.xz + vec2( 1e-5 );
	vec2 sxz = wcFog[ 3 ].xz + vec2( 1e-5 );
	/* clamp: a hair below zero (rounding, dead opposite the sun) would make pow() return NaN */
	float az = pow( clamp( dot( rxz * inversesqrt( dot( rxz, rxz ) ), sxz * inversesqrt( dot( sxz, sxz ) ) ) * 0.5 + 0.5, 0.0, 1.0 ), 2.6 );
	c = mix( c, wcFog[ 2 ].rgb, wcFog[ 2 ].a * az * pow( 1.0 - up, 5.5 ) * 0.92 );
	float cs = max( dot( r, wcFog[ 3 ].xyz ), 0.0 );
	c += wcFog[ 2 ].rgb * wcFog[ 2 ].a * pow( cs, 10.0 ) * 0.28;
	/* storm: a heavy lid, darker overhead */
	c = mix( c, wcFog[ 4 ].rgb * mix( 1.08, 0.66, up ), wcFog[ 1 ].a * 0.9 );
	/* the sun's corona is light scattered in the air in front of everything,
	   so far things wear it too instead of standing out against it */
	return c + wcFog[ 5 ].rgb * ( pow( cs, 120.0 ) * 0.11 + pow( cs, 14.0 ) * 0.035 );
}
`;

/* Cloud shadows: big soft patches of shade drifting over the land with the
   clouds. They scale the directional light of every lit, fogged material. */
const CLOUD_SHADE_GLSL = /* glsl */ `
float wcHash2( vec2 p ) {
	vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
	p3 += dot( p3, p3.yzx + 33.33 );
	return fract( ( p3.x + p3.y ) * p3.z );
}
float wcNoise2( vec2 p ) {
	vec2 i = floor( p ), f = fract( p );
	f = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( wcHash2( i ), wcHash2( i + vec2( 1.0, 0.0 ) ), f.x ), mix( wcHash2( i + vec2( 0.0, 1.0 ) ), wcHash2( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}
float wcCloudShade( vec3 viewPos ) {
	if ( wcFog[ 6 ].z < 0.004 ) return 1.0;
	vec2 w = ( cameraPosition + viewPos * mat3( viewMatrix ) ).xz * wcFog[ 6 ].w - wcFog[ 6 ].xy;
	float n = wcNoise2( w ) * 0.65 + wcNoise2( w * 2.3 + 7.1 ) * 0.35;
	return 1.0 - wcFog[ 6 ].z * smoothstep( 0.46, 0.62, n );
}
`;

/* Night life: after dark the houses' window panes light up (the pane colour
   is the key, so no building code and no material is touched) and everything
   authored as emissive - lamps, screens, beacons, headlights - burns brighter
   and feeds the bloom. A third of the windows stay dark; each mesh gets its
   own answer from where it stands. Merged scenery (lib/fx/bake.js) has no place
   of its own left, so it carries that of its parts in wcOrigin; everywhere else
   the attribute is absent and reads 0. */
const NIGHT_LIFE_GLSL = /* glsl */ `
#ifdef USE_FOG
	if ( wcFog[ 7 ].x > 0.003 ) {
		float wcE = max( totalEmissiveRadiance.r, max( totalEmissiveRadiance.g, totalEmissiveRadiance.b ) );
		totalEmissiveRadiance *= 1.0 + wcFog[ 7 ].y * smoothstep( 0.2, 0.45, wcE );
		vec3 wcPane = diffuseColor.rgb - vec3( 0.6235, 0.8157, 0.9098 );
		if ( dot( wcPane, wcPane ) < 4.0e-6 ) {
			float wcR = fract( sin( wcSeed ) * 43758.5453 );
			totalEmissiveRadiance += mix( vec3( 1.0, 0.68, 0.32 ), vec3( 1.0, 0.86, 0.6 ), fract( wcR * 7.0 ) ) * ( wcFog[ 7 ].x * step( 0.34, wcR ) * ( 0.8 + 0.4 * fract( wcR * 13.0 ) ) );
		}
	}
#endif
`;

function installSkyFog(THREE, data) {
  const C = THREE.ShaderChunk;
  if (C.fog_pars_fragment.indexOf('wcFog') >= 0) return;
  C.fog_pars_vertex = `#ifdef USE_FOG
	attribute float wcOrigin;
	varying float fogDepth;
	varying vec3 wcFogRay;
	varying float wcSeed;
#endif`;
  /* v * M is transpose(M) * v: view space back to world axes, camera at the origin */
  C.fog_vertex = `#ifdef USE_FOG
	fogDepth = - mvPosition.z;
	wcFogRay = mvPosition.xyz * mat3( viewMatrix );
	wcSeed = dot( modelMatrix[ 3 ].xyz, vec3( 0.731, 0.397, 0.519 ) ) + wcOrigin;
#endif`;
  C.emissivemap_fragment += NIGHT_LIFE_GLSL;
  /* Shadows fade out over the last stretch of the shadow map instead of ending
     in a hard line that slides along with the camera. */
  const sp = C.shadowmap_pars_fragment, sAt = sp.indexOf('float getShadow('), sEnd = sAt < 0 ? -1 : sp.indexOf('return shadow;', sAt);
  if (sEnd >= 0) {
    C.shadowmap_pars_fragment = sp.slice(0, sEnd) + 'vec2 wcEdge = abs( shadowCoord.xy - 0.5 ) * 2.0;\n\t\treturn mix( shadow, 1.0, smoothstep( 0.8, 1.0, max( wcEdge.x, wcEdge.y ) ) );' + sp.slice(sEnd + 'return shadow;'.length);
  }
  C.fog_pars_fragment = `#ifdef USE_FOG
	uniform vec3 fogColor;
	varying float fogDepth;
	varying vec3 wcFogRay;
	varying float wcSeed;
	#ifdef FOG_EXP2
		uniform float fogDensity;
	#else
		uniform float fogNear;
		uniform float fogFar;
	#endif
	${SKY_GLSL}
	${CLOUD_SHADE_GLSL}
#endif`;
  /* cloud shadows ride on the directional light (sun or moon) */
  const lf = C.lights_fragment_begin, at = lf.indexOf('getDirectionalDirectLightIrradiance( directionalLight, geometry, directLight );');
  if (at >= 0 && lf.indexOf('wcCloudShade') < 0) {
    const end = at + 'getDirectionalDirectLightIrradiance( directionalLight, geometry, directLight );'.length;
    C.lights_fragment_begin = lf.slice(0, end) + `
		#ifdef USE_FOG
		directLight.color *= wcCloudShade( geometry.position );
		#endif` + lf.slice(end);
  }
  C.fog_fragment = `#ifdef USE_FOG
	#ifdef FOG_EXP2
		float fogFactor = 1.0 - exp( - fogDensity * fogDensity * fogDepth * fogDepth );
	#else
		float fogFactor = smoothstep( fogNear, fogFar, fogDepth );
	#endif
	vec3 wcFogCol = fogColor;
	if ( fogFactor > 0.003 && wcFog[ 0 ].a > 0.5 ) wcFogCol = wcSkyColor( normalize( wcFogRay ) );
	gl_FragColor.rgb = mix( gl_FragColor.rgb, wcFogCol, fogFactor );
#endif`;
  for (const name in THREE.ShaderLib) {
    const u = THREE.ShaderLib[name].uniforms;
    if (u && u.fogColor) u.wcFog = { value: data };
  }
}

const DOME_VERT = /* glsl */ `
varying vec3 vDir;
void main(){
  vDir = position;
  vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
  gl_Position = vec4(p.xy, p.w * 0.999999, p.w);
}
`;

const DOME_FRAG = /* glsl */ `
varying vec3 vDir;
${SKY_GLSL}
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform float uSunVis;
uniform vec3 uMoonDir;
uniform vec3 uMoonCol;
uniform float uMoonVis;
uniform float uStars;
uniform mat3 uStarRot;
uniform float uStarPx;
uniform float uTime;
uniform float uStorm;

float hash13(vec3 p){
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
vec3 hash33(vec3 p){
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}
float hash12(vec2 p){
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x),
             mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x), f.y);
}
float starLayer(vec3 d, float scale, float density){
  vec3 p = d * scale;
  vec3 ip = floor(p);
  vec3 h = hash33(ip);
  vec3 sp = 0.18 + 0.64 * h;
  float dist = length(p - ip - sp);
  float r = max(0.085, uStarPx * scale * 1.5);
  float pick = step(1.0 - density, hash13(ip + 3.7));
  float mag = hash13(ip + 9.1);
  mag = 0.16 + 0.84 * mag * mag * mag * mag;
  float tw = 0.78 + 0.22 * sin(uTime * (1.5 + h.x * 3.5) + h.y * 40.0);
  float core = 1.0 - smoothstep(0.0, r, dist);
  return pick * mag * tw * core * core;
}

void main(){
  vec3 d = normalize(vDir);
  /* the same function every fogged surface fades towards */
  vec3 col = wcSkyColor(d);
  float cs = dot(d, uSunDir);
  /* slow mottling in the storm lid, kept off the horizon where land meets it */
  col *= 1.0 + uStorm * (vnoise(d.xz / (0.3 + abs(d.y)) * 1.6 + uTime * 0.012) - 0.5) * 0.18 * smoothstep(0.16, 0.5, d.y);

  float clear = 1.0 - uStorm;

  /* stars: two cell layers, turning with the sky */
  if (uStars > 0.003) {
    vec3 sd = uStarRot * d;
    float s = starLayer(sd, 46.0, 0.34) * 1.7 + starLayer(sd, 83.0, 0.2);
    /* a faint band of crowded sky across the dome */
    float bd = dot(sd, normalize(vec3(0.35, 0.25, 0.9))) * 3.2;
    float band = exp(-bd * bd); /* not pow(bd, 2.0): undefined below zero */
    s *= 0.8 + band * 0.9;
    col += vec3(0.05, 0.06, 0.10) * band * uStars * (0.5 + 0.5 * vnoise(sd.xy * 9.0 + sd.z * 4.0)) * smoothstep(0.0, 0.35, d.y);
    vec3 tintS = mix(vec3(0.75, 0.85, 1.25), vec3(1.25, 1.05, 0.8), hash13(floor(sd * 46.0) + 1.3));
    col += tintS * s * uStars * clear * smoothstep(-0.02, 0.18, d.y) * 1.5;
  }

  /* moon: a flat-shaded disc with a few dark seas and a cool halo */
  float cm = dot(d, uMoonDir);
  if (uMoonVis > 0.003 && cm > 0.7) {
    const float cosR = 0.99945;   /* 1.9 degrees */
    float aa = 0.00006;
    float disc = smoothstep(cosR - aa, cosR + aa, cm);
    vec3 mx = normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0)));
    vec3 my = cross(mx, uMoonDir);
    vec2 mp = vec2(dot(d, mx), dot(d, my)) / 0.0332;
    float seas = smoothstep(0.52, 0.62, vnoise(mp * 1.7 + 4.2)) * 0.16 + smoothstep(0.6, 0.66, vnoise(mp * 3.6 + 9.0)) * 0.08;
    float limb = sqrt(max(1.0 - dot(mp, mp), 0.0));
    vec3 moon = uMoonCol * (0.8 + 0.2 * limb) * (1.0 - seas);
    float mv = uMoonVis * clear;
    col = mix(col, moon, disc * mv);
    col += uMoonCol * mv * (pow(max(cm, 0.0), 900.0) * 0.16 + pow(max(cm, 0.0), 60.0) * 0.045) * (1.0 - disc);
  }

  /* sun: hot disc, tight corona, broad forward scatter */
  if (uSunVis > 0.003 && cs > 0.0) {
    const float cosS = 0.99915;   /* 2.36 degrees */
    float aa = 0.00008;
    float disc = smoothstep(cosS - aa, cosS + aa, cs);
    float sv = uSunVis * clear * clear;
    col += uSunCol * sv * pow(cs, 1400.0) * 0.5;
    col = mix(col, uSunCol * 6.0, disc * sv);
  }

  /* break up 8-bit banding in the smooth gradient */
  col += (hash12(gl_FragCoord.xy + fract(uTime) * 61.0) - 0.5) / 255.0;
  gl_FragColor = vec4(max(col, 0.0), 1.0);
}
`;

const smooth = (a, b, x) => { let t = (x - a) / (b - a); t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); };

/* colour keys: [r,g,b] at day, at the horizon crossing and at deep night */
const KEY = {
  zenDay: [0.17, 0.43, 0.86], zenSet: [0.15, 0.21, 0.47], zenNight: [0.008, 0.016, 0.046],
  horDay: [0.63, 0.83, 0.97], horSet: [0.72, 0.56, 0.60], horNight: [0.030, 0.055, 0.115],
  glowLow: [1.0, 0.40, 0.12], glowHigh: [1.0, 0.74, 0.44],
  sunLow: [1.0, 0.50, 0.20], sunHigh: [1.0, 0.95, 0.84],
  lightLow: [1.0, 0.56, 0.30], lightHigh: [1.0, 0.95, 0.85],
  stormDay: [0.37, 0.40, 0.44], stormNight: [0.060, 0.070, 0.085],
  moon: [0.86, 0.91, 1.0],
};

export function createSky(ctx) {
  const { THREE, scene, camera } = ctx;
  const C = () => new THREE.Color();
  const sky = {
    zenith: C(), horizon: C(), fog: C(), glow: C(), sunLight: C(), stormCol: C(),
    glowAmt: 0, day: 1, night: 0, dusk: 0, sunVis: 1, moonVis: 0, lit: 0,
    dome: null, clouds: null, cloudMat: null,
  };
  const fogData = new Float32Array(32);
  installSkyFog(THREE, fogData);
  const uniforms = {
    wcFog: { value: fogData },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunCol: { value: C() }, uSunVis: { value: 1 },
    uMoonDir: { value: new THREE.Vector3(0, -1, 0) }, uMoonCol: { value: C().setRGB(KEY.moon[0], KEY.moon[1], KEY.moon[2]) }, uMoonVis: { value: 0 },
    uStars: { value: 0 }, uStarRot: { value: new THREE.Matrix3() }, uStarPx: { value: 0.0015 },
    uTime: { value: 0 }, uStorm: { value: 0 },
  };
  sky.uniforms = uniforms;

  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(1, 32, 16),
    new THREE.ShaderMaterial({
      vertexShader: DOME_VERT, fragmentShader: DOME_FRAG, uniforms,
      side: THREE.BackSide, depthWrite: false, depthTest: true, fog: false, toneMapped: false,
    })
  );
  dome.frustumCulled = false;
  dome.renderOrder = 1000; /* after every other opaque object: early-z does the rest */
  dome.userData.noCull = true;
  dome.matrixAutoUpdate = false;
  scene.add(dome);
  sky.dome = dome;

  /* ---- clouds: flat-bottomed low-poly puffs, one draw call ----
     They tile a square that wraps around the camera, so there is always
     weather overhead and nothing to move on the CPU. A puff shrinks to nothing
     as its cloud nears the wrap edge, and the whole cloud dissolves into the
     sky colour behind it with distance, so the wrap is never seen. */
  const AREA = 3600, HALF = AREA / 2;
  const cloudU = {
    wcFog: { value: fogData }, uCloudT: { value: 0 }, uCloudCam: { value: new THREE.Vector3() },
    uCloudGrow: { value: 1 }, uCloudGlow: { value: C() },
  };
  (function buildClouds() {
    /* own generator: cloud layout must not touch the world's random stream */
    let s = 0x2f6e2b1;
    const r01 = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
    const rr = (a, b) => a + r01() * (b - a);
    const geo = new THREE.IcosahedronGeometry(1, 1);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) if (pos.getY(i) < -0.28) pos.setY(i, -0.28);
    geo.computeVertexNormals();
    const CLOUDS = 58, items = [];
    for (let c = 0; c < CLOUDS; c++) {
      const cx = rr(-HALF, HALF), cz = rr(-HALF, HALF), alt = rr(190, 310), speed = rr(2.2, 5.5), size = rr(0.7, 1.45);
      const n = 4 + Math.floor(r01() * 5);
      for (let k = 0; k < n; k++) {
        const t = n > 1 ? k / (n - 1) - 0.5 : 0;
        const rad = rr(20, 34) * size * (1 - Math.abs(t) * 0.75);
        items.push({ cx, cz, speed, x: t * n * 21 * size + rr(-6, 6), y: alt + rr(-3, 5) + rad * 0.12, z: rr(-16, 16) * size, sx: rad * rr(1.05, 1.5), sy: rad * rr(0.5, 0.72), sz: rad * rr(0.9, 1.25), ry: rr(0, 6.283) });
      }
    }
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0, flatShading: true, fog: false });
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, cloudU);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
attribute vec3 aCloud;
uniform float uCloudT;
uniform vec3 uCloudCam;
uniform float uCloudGrow;
varying float vCloudFar;
varying vec3 vCloudRay;`)
        .replace('#include <project_vertex>', `
vec2 cRel = mod(aCloud.xy + vec2(uCloudT * aCloud.z, uCloudT * aCloud.z * 0.27) - uCloudCam.xz + ${HALF.toFixed(1)}, ${AREA.toFixed(1)}) - ${HALF.toFixed(1)};
float cDist = length(cRel);
float cEdge = 1.0 - smoothstep(${(HALF * 0.74).toFixed(1)}, ${(HALF * 0.97).toFixed(1)}, cDist);
vec4 mvPosition = instanceMatrix * vec4(transformed * (cEdge * uCloudGrow), 1.0);
mvPosition.xz += cRel + uCloudCam.xz;
vCloudFar = smoothstep(420.0, ${(HALF * 0.86).toFixed(1)}, cDist);
vCloudRay = mvPosition.xyz - cameraPosition;
mvPosition = viewMatrix * mvPosition;
gl_Position = projectionMatrix * mvPosition;`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
${SKY_GLSL}
uniform vec3 uCloudGlow;
varying float vCloudFar;
varying vec3 vCloudRay;`)
        /* the sky's own light fills the undersides; distance melts the cloud into the sky behind it */
        .replace('#include <fog_fragment>', `gl_FragColor.rgb = gl_FragColor.rgb * 0.72 + uCloudGlow;
gl_FragColor.rgb = mix(gl_FragColor.rgb, wcSkyColor(normalize(vCloudRay)), vCloudFar * 0.9);`);
    };
    mat.customProgramCacheKey = () => 'wc-clouds';
    const mesh = new THREE.InstancedMesh(geo, mat, items.length);
    const aCloud = new Float32Array(items.length * 3);
    const o = new THREE.Object3D();
    items.forEach((it, i) => {
      o.position.set(it.x, it.y, it.z); o.rotation.set(0, it.ry, 0); o.scale.set(it.sx, it.sy, it.sz); o.updateMatrix();
      mesh.setMatrixAt(i, o.matrix);
      aCloud[i * 3] = it.cx; aCloud[i * 3 + 1] = it.cz; aCloud[i * 3 + 2] = it.speed;
    });
    geo.setAttribute('aCloud', new THREE.InstancedBufferAttribute(aCloud, 3));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.frustumCulled = false; mesh.castShadow = false; mesh.receiveShadow = false;
    mesh.userData.noCull = true;
    scene.add(mesh);
    sky.clouds = mesh; sky.cloudMat = mat;
  })();

  const mix3 = (out, a, wa, b, wb, c, wc) => out.setRGB(a[0] * wa + b[0] * wb + c[0] * wc, a[1] * wa + b[1] * wb + c[1] * wc, a[2] * wa + b[2] * wb + c[2] * wc);
  const lerp3 = (out, a, b, t) => out.setRGB(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);
  const tmp = C(), tmpV = new THREE.Vector3(), rotM = new THREE.Matrix4();

  /* sunDir: unit vector to the sun. storm, flash: 0..1. time: seconds. */
  sky.update = function (sunDir, storm, flash, time) {
    const e = sunDir.y;
    const wDay = smooth(-0.02, 0.30, e), wNight = smooth(0.05, -0.30, e), wSet = Math.max(0, 1 - wDay - wNight);
    sky.day = wDay; sky.night = wNight; sky.dusk = wSet;
    mix3(sky.zenith, KEY.zenDay, wDay, KEY.zenSet, wSet, KEY.zenNight, wNight);
    mix3(sky.horizon, KEY.horDay, wDay, KEY.horSet, wSet, KEY.horNight, wNight);
    const glowAmt = smooth(-0.24, -0.02, e) * smooth(0.46, 0.04, e);
    sky.glowAmt = glowAmt * (1 - storm * 0.9);
    lerp3(sky.glow, KEY.glowLow, KEY.glowHigh, smooth(-0.04, 0.26, e));
    lerp3(sky.sunLight, KEY.lightLow, KEY.lightHigh, smooth(0.0, 0.46, e));
    lerp3(sky.stormCol, KEY.stormNight, KEY.stormDay, smooth(-0.12, 0.16, e));
    sky.sunVis = smooth(-0.085, -0.01, e);
    sky.moonVis = smooth(-0.085, -0.01, -e);
    /* lightning lights the whole sky for a moment */
    const fr = flash * 0.3, fg = flash * 0.33, fb = flash * 0.4;

    fogData[0] = sky.zenith.r + fr; fogData[1] = sky.zenith.g + fg; fogData[2] = sky.zenith.b + fb; fogData[3] = 1;
    fogData[4] = sky.horizon.r + fr; fogData[5] = sky.horizon.g + fg; fogData[6] = sky.horizon.b + fb; fogData[7] = storm;
    fogData[8] = sky.glow.r; fogData[9] = sky.glow.g; fogData[10] = sky.glow.b; fogData[11] = sky.glowAmt;
    fogData[12] = sunDir.x; fogData[13] = sunDir.y; fogData[14] = sunDir.z; fogData[15] = 0;
    fogData[16] = sky.stormCol.r + fr; fogData[17] = sky.stormCol.g + fg; fogData[18] = sky.stormCol.b + fb; fogData[19] = 0;
    lerp3(uniforms.uSunCol.value, KEY.sunLow, KEY.sunHigh, smooth(0.0, 0.3, e));
    const corona = sky.sunVis * (1 - storm) * (1 - storm);
    fogData[20] = uniforms.uSunCol.value.r * corona; fogData[21] = uniforms.uSunCol.value.g * corona; fogData[22] = uniforms.uSunCol.value.b * corona; fogData[23] = 0;
    /* cloud shadows drift with the clouds; an overcast sky casts none */
    const size = 170;
    fogData[24] = (time * 3.6 / size) % 4096; fogData[25] = (time * 3.6 * 0.27 / size) % 4096;
    fogData[26] = shade * (1 - storm) * (0.5 * wDay + 0.4 * wSet + 0.32 * wNight); fogData[27] = 1 / size;
    /* lights come on as the sun nears the horizon, and under a storm's lid */
    sky.lit = Math.max(smooth(0.12, -0.05, e), storm * 0.8);
    fogData[28] = sky.lit; fogData[29] = sky.lit * 1.7; fogData[30] = 0; fogData[31] = 0;

    /* scene.fog.color is only the fallback for materials without wcFog, and a
       handy "colour of the far distance": the horizon straight ahead */
    camera.getWorldDirection(tmpV);
    const fl = Math.hypot(tmpV.x, tmpV.z) || 1, sl = Math.hypot(sunDir.x, sunDir.z) || 1;
    const cosAz = (tmpV.x * sunDir.x + tmpV.z * sunDir.z) / (fl * sl);
    sky.fog.copy(sky.horizon).lerp(sky.glow, sky.glowAmt * Math.pow(cosAz * 0.5 + 0.5, 2.6) * 0.92);
    tmp.copy(sky.stormCol).multiplyScalar(1.08);
    sky.fog.lerp(tmp, storm * 0.9);
    sky.fog.r += fr; sky.fog.g += fg; sky.fog.b += fb;

    uniforms.uSunDir.value.copy(sunDir);
    uniforms.uSunVis.value = sky.sunVis;
    uniforms.uMoonDir.value.copy(sunDir).multiplyScalar(-1);
    uniforms.uMoonVis.value = sky.moonVis;
    uniforms.uStars.value = smooth(0.06, -0.22, e);
    /* the sun turns about the world z axis, so the stars do too */
    rotM.makeRotationZ(-Math.atan2(sunDir.y, sunDir.x));
    uniforms.uStarRot.value.setFromMatrix4(rotM);
    const fovT = Math.tan((camera.fov * Math.PI) / 360);
    const h = (ctx.renderer ? ctx.renderer.domElement.height : 800) || 800;
    uniforms.uStarPx.value = (2 * fovT) / h;
    uniforms.uTime.value = time % 3600;
    uniforms.uStorm.value = storm;

    cloudU.uCloudT.value = time;
    cloudU.uCloudCam.value.copy(camera.position);
    cloudU.uCloudGrow.value = 1 + storm * 0.75;
    /* sky-lit fill for the clouds: pale by day, rose at dusk, slate in a storm, near black at night */
    tmp.copy(sky.horizon).lerp(sky.glow, sky.glowAmt * 0.35);
    cloudU.uCloudGlow.value.setRGB(0.16 * wDay + tmp.r * 0.22, 0.17 * wDay + tmp.g * 0.22, 0.18 * wDay + tmp.b * 0.24).multiplyScalar(1 - storm * 0.55);
    cloudU.uCloudGlow.value.r += fr * 0.6; cloudU.uCloudGlow.value.g += fg * 0.6; cloudU.uCloudGlow.value.b += fb * 0.6;
  };
  let shade = 1;
  sky.setQuality = function (level) {
    /* two noises for every lit pixel: only the desktop tier pays for cloud shadows */
    shade = level <= 1 ? 0 : 1;
    /* the clouds are one draw call; the cheapest tier draws fewer puffs of it */
    sky.clouds.count = level <= 0 ? Math.ceil(sky.clouds.instanceMatrix.count * 0.6) : sky.clouds.instanceMatrix.count;
  };
  return sky;
}
