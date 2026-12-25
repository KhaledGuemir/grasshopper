/* What a cave does to light, rain and sound.
 *
 * Light. The sun and the sky light shine through rock, because nothing casts a
 * shadow that far. So every lit, fogged material asks how deep inside a cave the
 * fragment is and turns daylight down by that much: what stands in the cave is
 * dark, the bright world outside its mouth is not, for every player alike. Only
 * the nearest cave is known to the shaders, and a box test drops everything
 * outside it, so the open world pays for one comparison.
 *
 *   const caveData = createCaveData();       // a Float32Array shared by all materials
 *   installCaveLight(THREE, caveData);       // once, before any material is compiled
 *   setCave(caveData, cave | null);          // an entry of mountainLand.caves
 *   CAVE_GLSL                                // float wcCaveDark(vec3 world): 0 outside .. 1 deep inside
 *
 * A material that is lit by itself (the cave's walls) defines WC_CAVE_SELF_LIT.
 *
 * Sound. createCaveSound(AC, master, out) runs the mix through a low-pass and a
 * short feedback echo, faded in by set(0..1); at 0 the direct path is untouched.
 */
const SLOTS = 20, PIECES = 8;

export const CAVE_GLSL = /* glsl */ `
#ifndef WC_CAVE
#define WC_CAVE
uniform vec4 wcCave[ ${SLOTS} ];
float wcCaveDark( vec3 w ) {
	if ( wcCave[ 1 ].x < 0.5 || w.x < wcCave[ 0 ].x || w.x > wcCave[ 0 ].z || w.z < wcCave[ 0 ].y || w.z > wcCave[ 0 ].w || w.y > wcCave[ 1 ].y ) return 0.0;
	float d = - 1.0;
	for ( int i = 0; i < ${PIECES}; i ++ ) {
		vec4 a = wcCave[ 4 + i * 2 ], b = wcCave[ 5 + i * 2 ];
		vec2 e = a.zw - a.xy, p = w.xz - a.xy;
		float s = clamp( dot( p, e ) / max( dot( e, e ), 0.0001 ), 0.0, 1.0 );
		if ( w.y < mix( b.z, b.w, s ) + 0.6 ) d = max( d, mix( b.x, b.y, s ) + 0.6 - length( p - e * s ) );
	}
	if ( d < 0.0 ) return 0.0;
	vec2 p = w.xz - wcCave[ 2 ].xy, q = w.xz - wcCave[ 3 ].xy;
	if ( dot( p, wcCave[ 2 ].zw ) < 0.0 || dot( q, wcCave[ 3 ].zw ) < 0.0 ) return 0.0;
	return smoothstep( 0.5, 16.0, min( length( p ), length( q ) ) );
}
#endif
`;

export const createCaveData = () => new Float32Array(SLOTS * 4);

export function setCave(d, c) {
  if (!c) { d[4] = 0; return; }
  d[0] = c.x0; d[1] = c.z0; d[2] = c.x1; d[3] = c.z1;
  let top = 0;
  for (let i = 0; i < PIECES; i++) {
    const P = c.pieces[i], o = (4 + i * 2) * 4;
    if (!P) { d[o] = d[o + 1] = d[o + 2] = d[o + 3] = 1e6; d[o + 4] = d[o + 5] = d[o + 6] = d[o + 7] = 0; continue; }
    d[o] = P[0]; d[o + 1] = P[1]; d[o + 2] = P[4]; d[o + 3] = P[5]; d[o + 4] = P[2]; d[o + 5] = P[6]; d[o + 6] = P[3]; d[o + 7] = P[7];
    top = Math.max(top, P[3], P[7]);
  }
  for (let i = 0; i < 2; i++) {
    const m = c.mouths[i], o = (2 + i) * 4;
    if (m) { d[o] = m.x; d[o + 1] = m.z; d[o + 2] = m.ux; d[o + 3] = m.uz; } else { d[o] = d[o + 1] = 1e5; d[o + 2] = d[o + 3] = -1; }
  }
  d[4] = 1; d[5] = top + 0.6;
}

export function installCaveLight(THREE, data) {
  const C = THREE.ShaderChunk;
  if (C.lights_fragment_end.indexOf('wcCaveDark') >= 0) return;
  C.fog_pars_fragment += `\n#ifdef USE_FOG\n${CAVE_GLSL}\n#endif\n`;
  /* daylight goes; a breath of the crystals' light stays, so hands and friends keep a shape */
  C.lights_fragment_end += `
#if defined( USE_FOG ) && ! defined( WC_CAVE_SELF_LIT )
	{
		float wcDark = wcCaveDark( cameraPosition + geometry.position * mat3( viewMatrix ) );
		if ( wcDark > 0.0 ) {
			float wcDay = 1.0 - wcDark;
			reflectedLight.directDiffuse *= wcDay;
			reflectedLight.directSpecular *= wcDay;
			reflectedLight.indirectSpecular *= wcDay;
			reflectedLight.indirectDiffuse = reflectedLight.indirectDiffuse * wcDay + diffuseColor.rgb * vec3( 0.26, 0.32, 0.38 ) * ( 0.7 + 0.3 * geometry.normal.y ) * wcDark;
		}
	}
#endif
`;
  for (const name in THREE.ShaderLib) {
    const u = THREE.ShaderLib[name].uniforms;
    if (u && u.fogColor) u.wcCave = { value: data };
  }
}

export function createCaveSound(AC, master, out) {
  const gain = (v) => { const n = AC.createGain(); n.gain.value = v; return n; };
  const dry = gain(1), wet = gain(0), echo = gain(0), back = gain(0.46), mud = AC.createBiquadFilter(), dull = AC.createBiquadFilter(), d1 = AC.createDelay(0.5), d2 = AC.createDelay(0.5);
  mud.type = dull.type = 'lowpass'; mud.frequency.value = 2600; dull.frequency.value = 1500; d1.delayTime.value = 0.13; d2.delayTime.value = 0.21;
  /* direct: untouched outside, dulled inside; echo: two taps chasing each other */
  master.connect(dry); dry.connect(out); master.connect(mud); mud.connect(wet); wet.connect(out);
  master.connect(echo); echo.connect(d1); d1.connect(d2); d2.connect(dull); dull.connect(back); back.connect(d1); dull.connect(out);
  let last = 0;
  return {
    get level() { return last; },
    set(k) {
      if (Math.abs(k - last) < 0.02 && !(k === 0 && last !== 0)) return;
      last = k; const t = AC.currentTime;
      dry.gain.setTargetAtTime(1 - k, t, 0.15); wet.gain.setTargetAtTime(k, t, 0.15); echo.gain.setTargetAtTime(k * 0.42, t, 0.2);
    },
  };
}
