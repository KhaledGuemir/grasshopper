/* Ground surface: what the four islands are painted with, and what grows where.
 *
 *   const terra = createGround({ THREE, seed, quality });
 *   mesh.material = terra.material('home' | 'desert' | 'snow' | 'savanna', { ...MeshStandardMaterial options }, { x, z, r, grassR });
 *                                 // the island's disc is given the first time a kind is used; 'home' must come first
 *   terra.mark('canopy' | 'rocky' | 'worn', x, z, radius, strength);   // while the world is built
 *   terra.bake({ scene, lakes, rivers, mounts, cities, farms, solids });  // once, when the static world stands
 *   terra.sample(x, z, out)      // the same fields the shader paints with, for whoever plants things
 *   terra.tint(out, rgb)         // the ground's own colour there (no facets, no grain)
 *   terra.blocked(x, z, pad)     // true on floors, paths, plazas and decks
 *   terra.solidNear(x, z, pad)   // true inside or within pad of a collider
 *   terra.setQuality(level)      // 0 drops the facet-centre lookups and the second detail octave
 *
 * How the picture is made
 * -----------------------
 * Each island is still one flat disc. Its material is a MeshStandardMaterial
 * whose map lookup is replaced (onBeforeCompile) by a colour worked out from
 * the fragment's world position, so lights, shadows, fog and the logarithmic
 * depth buffer behave exactly as before. Three textures feed it, all generated
 * here from the world seed through a stream of their own (nothing draws from
 * the world's rand()):
 *
 *   drift   256^2, tiling. Four equalised value-noise channels. Sampled at a
 *           420 m and a 97 m period it gives the broad colour drift (lush and
 *           dry ground, dune light and hollow shade) and the patchy clumps.
 *   detail  512^2, tiling, mip-mapped. R = grass blades, G = grain and grit,
 *           B = soft clumps. Sampled at 3.2 m and 13.7 m: what you see at
 *           your feet. The mips fade it out long before it could shimmer.
 *   mask    one per island, baked from the finished world:
 *           R = distance to the nearest lake or river edge (-8..24 m)
 *           G = worn ground: plazas, paths, floors, fields, pens
 *           B = canopy: the shade and litter under the trees
 *           A = rock: mountain feet, stony ground
 *
 * The low-poly look is kept by a triangular lattice in the shader: every
 * fragment finds the facet it is in, takes a small shade of its own from it and
 * reads the fields a little towards its centre. The facets' borders are frayed
 * with the detail texture, so the mosaic is felt rather than seen as a quilt. Transitions (shore, path edge,
 * forest floor, beach) are thresholds on those fields with noise in them, so
 * they come out ragged and soft instead of as a ruled line. Facets fade into
 * the smooth fields with distance, before they could alias.
 *
 * sample() and tint() are the JavaScript twins of the shader's field maths.
 * The ground cover uses them, which is why a grass tuft is the colour of the
 * ground it stands on and reeds only grow where the shader paints mud.
 */
import { mulberry32 } from './rng.js';

const DRIFT_N = 256;
const DETAIL_N = 512;
/* periods (in metres) of the two drift lookups and the two detail lookups */
const DRIFT_A = 1 / 420, DRIFT_B = 1 / 97, DET_A = 1 / 3.2, DET_B = 1 / 13.7;
const ROT_C = 0.809, ROT_S = 0.588;
/* mask channel R: metres to the water's edge, packed as (WET_FAR - d) / WET_SPAN */
const WET_FAR = 24, WET_SPAN = 32;

const KIND_ID = { home: 0, desert: 1, snow: 2, savanna: 3 };

/* ---------- textures ---------- */

/* tiling fractal value noise, each channel equalised so a threshold at t
   always covers a share t of the land */
function makeDrift(rnd) {
  const N = DRIFT_N, data = new Uint8Array(N * N * 4), f = new Float32Array(N * N), keys = new Float64Array(N * N);
  for (let ch = 0; ch < 4; ch++) {
    f.fill(0);
    let amp = 1;
    for (let cells = 4; cells <= 32; cells *= 2) {
      const g = new Float32Array(cells * cells);
      for (let i = 0; i < g.length; i++) g[i] = rnd();
      for (let y = 0; y < N; y++) {
        const v = (y / N) * cells, y0 = Math.floor(v), y1 = (y0 + 1) % cells;
        let fy = v - y0; fy = fy * fy * (3 - 2 * fy);
        for (let x = 0; x < N; x++) {
          const u = (x / N) * cells, x0 = Math.floor(u), x1 = (x0 + 1) % cells;
          let fx = u - x0; fx = fx * fx * (3 - 2 * fx);
          const a = g[y0 * cells + x0], b = g[y0 * cells + x1], c = g[y1 * cells + x0], d = g[y1 * cells + x1];
          f[y * N + x] += (a + (b - a) * fx + (c + (d - c) * fx - a - (b - a) * fx) * fy) * amp;
        }
      }
      amp *= 0.5;
    }
    /* rank transform: value and index packed into one sortable double */
    for (let i = 0; i < f.length; i++) keys[i] = Math.round(f[i] * 1e6) * 65536 + i;
    keys.sort();
    for (let r = 0; r < keys.length; r++) data[(keys[r] % 65536) * 4 + ch] = Math.min(255, Math.floor((r / keys.length) * 256));
  }
  return data;
}

/* the close-up texture: blades, grit and clumps, one pattern per channel */
function makeDetail(rnd) {
  const N = DETAIL_N, M = N - 1, data = new Uint8Array(N * N * 4);
  const R = new Float32Array(N * N), G = new Float32Array(N * N), B = new Float32Array(N * N);
  /* blades: thousands of short tapering strokes, later ones painted over earlier */
  R.fill(0.42);
  for (let i = 0; i < 9000; i++) {
    let x = rnd() * N, y = rnd() * N;
    const a = -Math.PI / 2 + (rnd() - 0.5) * 1.5, len = 7 + rnd() * 13, v = 0.12 + rnd() * 0.88, w = 0.8 + rnd() * 1.1;
    const dx = Math.cos(a), dy = Math.sin(a), bend = (rnd() - 0.5) * 0.06;
    let ang = 0;
    for (let s = 0; s < len; s++) {
      const t = s / len, wd = w * (1 - t * 0.85), r = Math.ceil(wd);
      ang += bend;
      x += dx * Math.cos(ang) - dy * Math.sin(ang); y += dy * Math.cos(ang) + dx * Math.sin(ang);
      for (let oy = -r; oy <= r; oy++) for (let ox = -r; ox <= r; ox++) {
        const d = Math.hypot(ox, oy); if (d > wd + 0.5) continue;
        const k = Math.min(1, wd + 0.5 - d), j = ((Math.round(y) + oy) & M) * N + ((Math.round(x) + ox) & M);
        /* lighter towards the tip, the way a blade catches the sky */
        R[j] += ((v * (0.72 + 0.28 * t)) - R[j]) * k;
      }
    }
  }
  /* grit: fine salt-and-pepper, plus scattered grains and a few pebbles */
  for (let i = 0; i < N * N; i++) G[i] = 0.42 + rnd() * 0.16;
  for (let i = 0; i < 5200; i++) {
    const x = rnd() * N, y = rnd() * N, big = rnd() < 0.07, r = big ? 2.2 + rnd() * 3 : 0.7 + rnd() * 1.1, v = big || rnd() < 0.55 ? 0.02 + rnd() * 0.25 : 0.75 + rnd() * 0.25, ir = Math.ceil(r);
    for (let oy = -ir; oy <= ir; oy++) for (let ox = -ir; ox <= ir; ox++) {
      const d = Math.hypot(ox, oy); if (d > r) continue;
      const j = ((Math.round(y) + oy) & M) * N + ((Math.round(x) + ox) & M);
      G[j] += (v - G[j]) * Math.min(1, r - d);
    }
  }
  /* clumps: overlapping soft blobs, bright in the middle */
  B.fill(0.3);
  for (let i = 0; i < 900; i++) {
    const x = rnd() * N, y = rnd() * N, r = 5 + rnd() * 15, v = 0.15 + rnd() * 0.85, ir = Math.ceil(r);
    for (let oy = -ir; oy <= ir; oy++) for (let ox = -ir; ox <= ir; ox++) {
      const d = Math.hypot(ox, oy) / r; if (d > 1) continue;
      const j = ((Math.round(y) + oy) & M) * N + ((Math.round(x) + ox) & M), k = (1 - d * d);
      B[j] += (v - B[j]) * k * 0.8;
    }
  }
  for (let i = 0; i < N * N; i++) {
    data[i * 4] = Math.max(0, Math.min(255, R[i] * 255));
    data[i * 4 + 1] = Math.max(0, Math.min(255, G[i] * 255));
    data[i * 4 + 2] = Math.max(0, Math.min(255, B[i] * 255));
    data[i * 4 + 3] = 255;
  }
  return data;
}

/* ---------- shader ---------- */

const PARS_VERT = /* glsl */ `
varying vec3 vGcW;
`;

const PARS_FRAG = /* glsl */ `
varying vec3 vGcW;
uniform sampler2D gcMask;
uniform sampler2D gcDrift;
uniform sampler2D gcDetail;
uniform vec4 gcIsle;
uniform vec4 gcHome;
float gcHash( vec2 p ) {
	vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
	p3 += dot( p3, p3.yzx + 33.33 );
	return fract( ( p3.x + p3.y ) * p3.z );
}
/* triangular lattice: xy = centre of the facet this point is in, z = its own random number */
vec3 gcFacet( vec2 p, float size ) {
	vec2 q = p / size;
	vec2 l = vec2( q.x - q.y * 0.57735, q.y * 1.1547 );
	vec2 c = floor( l ), f = l - c;
	float t = step( 1.0, f.x + f.y );
	vec2 cl = c + vec2( 0.33333 + 0.33333 * t );
	return vec3( vec2( cl.x + cl.y * 0.5, cl.y * 0.866025 ) * size, gcHash( c * 1.37 + t * 19.19 ) );
}
vec2 gcRot( vec2 p ) { return vec2( p.x * ${ROT_C} + p.y * ${ROT_S}, p.y * ${ROT_C} - p.x * ${ROT_S} ); }
/* the beach: pale facets, grain, a damp line at the sea and wrack above it */
vec3 gcBeach( vec2 gp, float hr, float fr, float fr2, vec3 dC, vec3 dt ) {
	float h = fr2 * 5.0;
	vec3 c = h < 1.0 ? vec3( 0.914, 0.851, 0.627 ) : h < 2.0 ? vec3( 0.890, 0.816, 0.576 ) : h < 3.0 ? vec3( 0.937, 0.875, 0.663 ) : h < 4.0 ? vec3( 0.867, 0.792, 0.545 ) : vec3( 0.902, 0.835, 0.604 );
	c *= 0.965 + 0.07 * fr;
	c *= 0.93 + 0.14 * dt.g;
	float sea = gcHome.w - hr;
	/* wrack line: weed and shell grit the last tide left */
	float wr = 1.0 - smoothstep( 0.0, 1.5, abs( sea - 8.0 - ( dC.g - 0.5 ) * 7.0 ) );
	c = mix( c, vec3( 0.47, 0.42, 0.29 ), wr * smoothstep( 0.42, 0.7, dt.g ) * 0.75 );
	/* damp sand towards the water, ending on the colour the sea bed starts with */
	c = mix( c, vec3( 0.84, 0.77, 0.55 ), ( 1.0 - smoothstep( 0.5, 6.0, sea + ( dC.b - 0.5 ) * 3.0 ) ) * 0.8 );
	return mix( c, vec3( 0.902, 0.835, 0.604 ), 1.0 - smoothstep( 0.0, 0.8, sea ) );
}
`;

/* shared opening of every ground kind: fields at the facet centre */
const HEAD_FRAG = /* glsl */ `
	vec2 gp = vGcW.xz;
	float gDist = length( vViewPosition );
	vec2 gr = gcRot( gp );
	vec3 dB = texture2D( gcDrift, gr * ${DRIFT_B} ).rgb;
	vec3 dt = texture2D( gcDetail, gp * ${DET_A} ).rgb;
#ifdef GC_LITE
	float fK = 0.0, fK2 = 0.0;
	vec3 f1 = vec3( gp, 0.5 ), f2 = vec3( gp, 0.5 );
	vec2 sp = gp;
	vec4 gs = texture2D( gcMask, ( gp - gcIsle.xy ) * gcIsle.z + 0.5 );
	vec4 gm = gs;
	vec3 dC = dB;
#else
	vec3 dt2 = texture2D( gcDetail, gr * ${DET_B} ).rgb;
	float fK = 1.0 - smoothstep( 45.0, 150.0, gDist );
	float fK2 = 1.0 - smoothstep( 90.0, 260.0, gDist );
	/* fray the facets' borders: clump by clump further out, blade by blade underfoot,
	   so neighbours grow into each other instead of meeting along a ruled line */
	vec2 fry = ( dt2.br - 0.45 ) * GC_FRAY + ( dt.br - 0.45 ) * GC_FRAY * 0.45;
	vec3 f1 = gcFacet( gp + ( dB.rg - 0.5 ) * 2.4 + fry, GC_FACET );
	vec3 f2 = gcFacet( gr + ( dB.gb - 0.5 ) * 7.0 + fry * 2.2, GC_FACET2 );
	/* the land's own fields stay smooth; a facet only nudges where they are read */
	vec2 sp = gp + ( f1.xy - gp ) * fK * 0.3 + fry * 0.6;
	vec4 gs = texture2D( gcMask, ( gp - gcIsle.xy ) * gcIsle.z + 0.5 );
	vec4 gm = texture2D( gcMask, ( sp - gcIsle.xy ) * gcIsle.z + 0.5 );
	vec3 dC = texture2D( gcDrift, gcRot( sp ) * ${DRIFT_B} ).rgb;
#endif
	vec3 dA = texture2D( gcDrift, sp * ${DRIFT_A} ).rgb;
#ifdef GC_LITE
	vec3 dt2 = dt.gbr;
#endif
	float fr = mix( 0.5, f1.z, fK * 0.55 ), fr2 = mix( 0.5, f2.z, fK2 * 0.6 );
	/* metres to the water's edge: mostly the true distance (a clean waterline), a little of the facet's */
	float wd = ${WET_FAR}.0 - ${WET_SPAN}.0 * mix( gs.r, gm.r, 0.3 ) + ( dt2.g - 0.5 ) * 1.5 + ( fr - 0.5 ) * 1.3;
	float worn = smoothstep( 0.28, 0.6, max( gs.g, gm.g * 0.85 ) + ( dt.g - 0.5 ) * 0.34 + ( fr - 0.5 ) * 0.16 );
	float can = gm.b, rock = gm.a;
	vec3 col;
`;

const BODY = {
  home: /* glsl */ `
	float lush = dA.r * 0.6 + dC.g * 0.4 + ( fr - 0.5 ) * 0.16;
	col = mix( vec3( 0.470, 0.560, 0.215 ), vec3( 0.330, 0.555, 0.200 ), smoothstep( 0.16, 0.48, lush ) );
	col = mix( col, vec3( 0.205, 0.455, 0.190 ), smoothstep( 0.52, 0.9, lush ) );
	/* clover and moss: darker, bluer islands in the sward */
	float clov = smoothstep( 0.62, 0.88, dC.b + ( dt2.b - 0.45 ) * 0.22 );
	col = mix( col, vec3( 0.160, 0.400, 0.215 ), clov * 0.6 );
	col *= 0.915 + 0.17 * fr;
	col *= 0.95 + 0.1 * fr2;
	/* blades underfoot, clumps a little further out */
	float bl = dt.r * 0.62 + dt2.b * 0.38;
	col *= 0.76 + 0.5 * bl;
	col = mix( col, vec3( 0.93, 0.92, 0.78 ), step( 0.972, dt.g ) * ( 1.0 - clov ) * ( 1.0 - can ) * 0.8 );
	/* forest floor: shade, needles and leaf litter */
	col = mix( col, vec3( 0.175, 0.235, 0.125 ) * ( 0.8 + 0.4 * dt.b ), can * 0.8 );
	col = mix( col, vec3( 0.38, 0.27, 0.15 ), can * smoothstep( 0.52, 0.66, dt.g ) * 0.75 );
	/* rock: scree and thin soil at the mountain's foot */
	col = mix( col, vec3( 0.40, 0.39, 0.35 ) * ( 0.75 + 0.5 * dt.g ) * ( 0.9 + 0.2 * fr ), smoothstep( 0.25, 0.75, rock + ( fr - 0.5 ) * 0.3 ) );
	/* trodden earth */
	col = mix( col, vec3( 0.700, 0.615, 0.445 ) * ( 0.86 + 0.28 * dt.g ) * ( 0.95 + 0.1 * fr ), worn );
	/* water's edge: lusher and darker, then mud, then a strand of wet sand */
	col = mix( col, col * vec3( 0.68, 0.86, 0.72 ), ( 1.0 - smoothstep( 3.5, 13.0, wd ) ) * ( 1.0 - worn ) );
	col = mix( col, vec3( 0.300, 0.250, 0.165 ) * ( 0.8 + 0.4 * dt.g ), 1.0 - smoothstep( 2.1, 4.4, wd ) );
	col = mix( col, vec3( 0.640, 0.560, 0.385 ) * ( 0.88 + 0.24 * dt.g ), 1.0 - smoothstep( 1.0, 2.3, wd ) );
	col *= mix( 0.7, 1.0, smoothstep( -0.4, 1.3, wd ) );
	/* the beach: the sward thins, dries out and gives way to sand */
	float hr = length( gp - gcHome.xy );
	float edge = hr + ( dC.r - 0.5 ) * 26.0 + ( fr - 0.5 ) * 9.0;
	col = mix( col, vec3( 0.56, 0.57, 0.27 ) * ( 0.78 + 0.44 * bl ), smoothstep( gcHome.z - 64.0, gcHome.z - 18.0, edge ) * 0.75 * ( 1.0 - worn ) );
	vec3 sandC = gcBeach( gp, hr, fr, fr2, dC, dt );
	/* a river crossing the beach keeps its wet banks */
	sandC = mix( sandC, sandC * vec3( 0.74, 0.72, 0.68 ), 1.0 - smoothstep( 1.0, 5.0, wd ) );
	/* facet by facet: tongues of sand in the grass, islands of grass on the sand */
	float bt = smoothstep( gcHome.z - 34.0, gcHome.z + 4.0, edge );
	col = mix( col, sandC, smoothstep( -0.12, 0.12, bt * 1.24 - 0.12 - mix( 0.5, f1.z * 0.6 + dt2.b * 0.4, fK * 0.8 ) ) );
`,
  desert: /* glsl */ `
	float dune = dA.r * 0.62 + dC.g * 0.38 + ( fr - 0.5 ) * 0.22;
	col = mix( vec3( 0.600, 0.450, 0.205 ), vec3( 0.760, 0.600, 0.300 ), smoothstep( 0.15, 0.85, dune ) );
	/* gravel flats between the dunes */
	float grav = smoothstep( 0.6, 0.84, dC.b + ( dt2.g - 0.45 ) * 0.3 + ( dt.g - 0.45 ) * 0.12 );
	col = mix( col, vec3( 0.455, 0.365, 0.235 ) * ( 0.72 + 0.56 * dt.g ), grav * 0.75 );
	col *= 0.92 + 0.16 * fr;
	col *= 0.95 + 0.1 * fr2;
	/* wind ripples: fine ones at your feet, long ones across the dune */
	float rp = sin( dot( gp, vec2( 0.82, 0.57 ) ) * 15.0 + dB.r * 46.0 + dt2.b * 5.0 );
	col *= 1.0 + rp * 0.075 * ( 1.0 - smoothstep( 9.0, 34.0, gDist ) ) * ( 1.0 - grav );
	float rp2 = sin( dot( gp, vec2( 0.82, 0.57 ) ) * 1.9 + dB.g * 13.0 );
	col *= 1.0 + rp2 * 0.05 * ( 1.0 - smoothstep( 70.0, 220.0, gDist ) ) * ( 1.0 - grav );
	col *= 0.9 + 0.2 * dt.g;
	col = mix( col, vec3( 0.43, 0.345, 0.24 ) * ( 0.75 + 0.5 * dt.g ) * ( 0.9 + 0.2 * fr ), smoothstep( 0.2, 0.7, rock + ( fr - 0.5 ) * 0.3 + can * 0.25 ) );
	/* packed earth of the towns */
	col = mix( col, vec3( 0.735, 0.615, 0.385 ) * ( 0.9 + 0.2 * dt.g ), worn * 0.9 );
	/* oasis: green as far as the water reaches, mud, then pale wet sand */
	float oas = ( 1.0 - smoothstep( 4.0, 17.0, wd + ( dC.r - 0.5 ) * 8.0 ) ) * ( 1.0 - worn );
	col = mix( col, vec3( 0.335, 0.47, 0.20 ) * ( 0.76 + 0.5 * ( dt.r * 0.62 + dt2.b * 0.38 ) ) * ( 0.9 + 0.2 * fr ), oas * 0.9 );
	col = mix( col, vec3( 0.36, 0.28, 0.16 ) * ( 0.8 + 0.4 * dt.g ), 1.0 - smoothstep( 2.0, 4.2, wd ) );
	col = mix( col, vec3( 0.69, 0.56, 0.31 ) * ( 0.88 + 0.24 * dt.g ), 1.0 - smoothstep( 1.0, 2.3, wd ) );
	col *= mix( 0.7, 1.0, smoothstep( -0.4, 1.3, wd ) );
`,
  snow: /* glsl */ `
	float drift = dA.r * 0.6 + dC.g * 0.4 + ( fr - 0.5 ) * 0.2;
	/* lit drift crests, blue hollows */
	col = mix( vec3( 0.640, 0.735, 0.850 ), vec3( 0.900, 0.935, 0.970 ), smoothstep( 0.1, 0.75, drift ) );
	col *= 0.94 + 0.12 * fr;
	col *= 0.96 + 0.08 * fr2;
	/* sastrugi: the wind carves long streaks into the crust */
	vec2 sg = vec2( dot( gp, vec2( 0.82, 0.57 ) ), dot( gp, vec2( -0.57, 0.82 ) ) );
	float st = texture2D( gcDetail, sg * vec2( 0.018, 0.21 ) ).b;
	col *= 0.9 + 0.2 * mix( 0.5, st, 1.0 - smoothstep( 40.0, 130.0, gDist ) );
	/* crust sparkle and grain underfoot */
	col *= 0.95 + 0.1 * dt.g;
	col += vec3( 0.16, 0.17, 0.18 ) * step( 0.955, dt.g ) * ( 1.0 - smoothstep( 6.0, 22.0, gDist ) );
	/* wind-scoured ice */
	float ice = smoothstep( 0.68, 0.88, dC.b + ( dt2.b - 0.45 ) * 0.2 );
	col = mix( col, vec3( 0.50, 0.66, 0.80 ) * ( 0.9 + 0.2 * dt2.b ), ice * 0.7 );
	/* bare needles and shade under the pines, rock at the rim */
	col = mix( col, col * vec3( 0.74, 0.8, 0.9 ), can * 0.8 );
	col = mix( col, vec3( 0.30, 0.25, 0.18 ), can * smoothstep( 0.6, 0.72, dt.g ) * 0.6 );
	col = mix( col, vec3( 0.42, 0.45, 0.50 ) * ( 0.75 + 0.5 * dt.g ), smoothstep( 0.25, 0.75, rock + ( fr - 0.5 ) * 0.3 ) );
	/* trampled, gritty snow in the towns */
	col = mix( col, vec3( 0.66, 0.69, 0.72 ) * ( 0.85 + 0.3 * dt.g ), worn * 0.85 );
	/* meltwater: slush, then dark wet shingle, then ice at the edge */
	col = mix( col, vec3( 0.56, 0.68, 0.80 ), ( 1.0 - smoothstep( 3.0, 11.0, wd ) ) * 0.7 );
	col = mix( col, vec3( 0.34, 0.37, 0.41 ) * ( 0.7 + 0.6 * dt.g ), 1.0 - smoothstep( 1.6, 3.6, wd ) );
	col = mix( col, vec3( 0.70, 0.82, 0.90 ), ( 1.0 - smoothstep( 0.2, 1.3, wd ) ) * 0.8 );
`,
  savanna: /* glsl */ `
	float dry = dA.r * 0.6 + dC.g * 0.4 + ( fr - 0.5 ) * 0.24;
	/* green-gold sward, straw where it has dried out */
	col = mix( vec3( 0.330, 0.375, 0.155 ), vec3( 0.470, 0.420, 0.190 ), smoothstep( 0.12, 0.55, dry ) );
	col = mix( col, vec3( 0.590, 0.500, 0.235 ), smoothstep( 0.55, 0.92, dry ) );
	col *= 0.9 + 0.2 * fr;
	col *= 0.94 + 0.12 * fr2;
	/* tufts: grass stands in clumps with shade between them */
	float tf = dt.r * 0.5 + dt2.b * 0.5;
	col *= 0.72 + 0.56 * tf;
	/* bare red earth: pans and game trails */
	float pan = smoothstep( 0.64, 0.86, dC.b + ( dt2.b - 0.45 ) * 0.3 );
	col = mix( col, vec3( 0.50, 0.335, 0.20 ) * ( 0.82 + 0.36 * dt.g ), pan * 0.8 );
	/* under the acacias: shade, dung-dark soil and dropped thorn */
	col = mix( col, vec3( 0.27, 0.25, 0.13 ) * ( 0.8 + 0.4 * dt.b ), can * 0.7 );
	col = mix( col, vec3( 0.40, 0.33, 0.24 ) * ( 0.75 + 0.5 * dt.g ) * ( 0.9 + 0.2 * fr ), smoothstep( 0.25, 0.75, rock + ( fr - 0.5 ) * 0.3 ) );
	col = mix( col, vec3( 0.66, 0.54, 0.34 ) * ( 0.88 + 0.24 * dt.g ), worn * 0.9 );
	/* the watering hole: green flush, churned mud, pale cracked rim */
	float fl = ( 1.0 - smoothstep( 4.0, 20.0, wd + ( dC.r - 0.5 ) * 9.0 ) ) * ( 1.0 - worn );
	col = mix( col, vec3( 0.295, 0.44, 0.17 ) * ( 0.74 + 0.52 * tf ) * ( 0.9 + 0.2 * fr ), fl * 0.85 );
	col = mix( col, vec3( 0.31, 0.245, 0.15 ) * ( 0.8 + 0.4 * dt.g ), 1.0 - smoothstep( 2.0, 4.6, wd ) );
	col = mix( col, vec3( 0.62, 0.55, 0.33 ) * ( 0.88 + 0.24 * dt.g ), 1.0 - smoothstep( 1.0, 2.3, wd ) );
	col *= mix( 0.7, 1.0, smoothstep( -0.4, 1.3, wd ) );
`,
};

/* the three biome islands tuck under the home beach: let the beach run up onto
   them instead of ending in an arc */
const BIOME_TAIL = /* glsl */ `
	{
		float hr = length( gp - gcHome.xy );
		float lr = length( gp - gcIsle.xy );
		float t = 1.0 - smoothstep( gcHome.w - 10.0, gcHome.w + 16.0, hr + ( dC.r - 0.5 ) * 16.0 + ( fr - 0.5 ) * 8.0 );
		col = mix( col, gcBeach( gp, min( hr, gcHome.w - 12.0 ), fr, fr2, dC, dt ), t * smoothstep( gcIsle.w - 60.0, gcIsle.w - 20.0, lr ) );
	}
`;

const FACET = { home: [2.6, 9.0, 2.6], desert: [4.2, 13.0, 3.2], snow: [4.6, 14.0, 2.6], savanna: [3.2, 11.0, 3.0] };

function patchGround(shader, kind) {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>' + PARS_VERT)
    .replace('#include <project_vertex>', '#include <project_vertex>\n\tvGcW = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>' + PARS_FRAG)
    .replace('#include <map_fragment>', '{\n' + HEAD_FRAG + BODY[kind] + (kind === 'home' ? '' : BIOME_TAIL) + '\n\tdiffuseColor.rgb *= col;\n}');
}

/* ---------- factory ---------- */

export function createGround(ctx) {
  const { THREE } = ctx;
  const rnd = mulberry32(((ctx.seed >>> 0) ^ 0x7e11a55) >>> 0);
  let quality = ctx.quality == null ? 2 : ctx.quality;
  const maskN = ctx.maskSize || (quality >= 2 ? 1024 : 512);

  /* islands: home first (its radius is the beach's outer edge), then the biomes */
  const isles = [];
  const home = { x: 0, z: 0, r: 938, grassR: 812 };
  const uHome = { value: new THREE.Vector4(home.x, home.z, home.grassR, home.r) };
  function island(kind, I) {
    let it = isles.find((i) => i.kind === kind);
    if (it || !I) return it;
    const ext = Math.ceil((I.r + 22) / 16) * 32;
    it = {
      kind, id: KIND_ID[kind], x: I.x, z: I.z, r: I.r, grassR: I.grassR || I.r, ext, inv: 1 / ext,
      data: new Uint8Array(maskN * maskN * 4), tex: null, cell: ext / maskN,
    };
    it.tex = tex(it.data, maskN, 'clamp');
    if (kind === 'home') { home.x = it.x; home.z = it.z; home.r = it.r; home.grassR = it.grassR; uHome.value.set(home.x, home.z, home.grassR, home.r); isles.unshift(it); } else isles.push(it);
    return it;
  }

  const driftData = makeDrift(rnd);
  const detailData = makeDetail(rnd);
  const tex = (data, n, mips) => {
    const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
    t.wrapS = t.wrapT = mips === 'clamp' ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = mips === true ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
    t.generateMipmaps = mips === true;
    if (mips === true) t.anisotropy = 8;
    t.needsUpdate = true;
    return t;
  };
  const driftTex = tex(driftData, DRIFT_N, false);
  const detailTex = tex(detailData, DETAIL_N, true);
  const materials = [];

  /* isle = { x, z, r, grassR } the first time a kind is asked for */
  function material(kind, opts, isle) {
    const I = island(kind, isle) || isles[0];
    const m = new THREE.MeshStandardMaterial(Object.assign({ roughness: 1, metalness: 0 }, opts || {}));
    const uniforms = {
      gcMask: { value: I ? I.tex : null }, gcDrift: { value: driftTex }, gcDetail: { value: detailTex },
      gcIsle: { value: new THREE.Vector4(I ? I.x : 0, I ? I.z : 0, I ? I.inv : 0, I ? I.r : 1) }, gcHome: uHome,
    };
    const fc = FACET[kind] || FACET.home;
    m.defines = Object.assign({}, m.defines, { GC_FACET: fc[0].toFixed(2), GC_FACET2: fc[1].toFixed(2), GC_FRAY: fc[2].toFixed(2) });
    if (quality <= 0) m.defines.GC_LITE = '';
    m.onBeforeCompile = (shader) => { Object.assign(shader.uniforms, uniforms); patchGround(shader, kind); };
    m.customProgramCacheKey = () => 'wc-ground-' + kind;
    m.userData.ground = kind;
    materials.push(m);
    return m;
  }

  /* ---------- features marked while the world is built ---------- */
  const marks = [];
  const CH = { wet: 0, worn: 1, canopy: 2, rocky: 3 };
  function mark(what, x, z, radius, strength, core) {
    marks.push({ ch: CH[what], x, z, r: radius, v: strength == null ? 1 : strength, core: core || 0 });
  }

  function isleAt(x, z) {
    for (let i = 1; i < isles.length; i++) { const I = isles[i], dx = x - I.x, dz = z - I.z; if (dx * dx + dz * dz < I.r * I.r) return i; }
    if (isles.length) { const dx = x - home.x, dz = z - home.z; if (dx * dx + dz * dz < home.r * home.r) return 0; }
    return -1;
  }
  /* write max(value) of fn(x, z) into one channel of every island mask the box touches */
  function raster(ch, x0, z0, x1, z1, fn) {
    for (let k = 0; k < isles.length; k++) {
      const I = isles[k], h = I.ext / 2, N = maskN;
      if (x1 < I.x - h || x0 > I.x + h || z1 < I.z - h || z0 > I.z + h) continue;
      const ix0 = Math.max(0, Math.floor((x0 - I.x + h) / I.cell)), ix1 = Math.min(N - 1, Math.ceil((x1 - I.x + h) / I.cell));
      const iz0 = Math.max(0, Math.floor((z0 - I.z + h) / I.cell)), iz1 = Math.min(N - 1, Math.ceil((z1 - I.z + h) / I.cell));
      for (let iz = iz0; iz <= iz1; iz++) {
        const wz = I.z - h + (iz + 0.5) * I.cell;
        for (let ix = ix0; ix <= ix1; ix++) {
          const v = fn(I.x - h + (ix + 0.5) * I.cell, wz);
          if (v <= 0) continue;
          const j = (iz * N + ix) * 4 + ch, b = v >= 1 ? 255 : (v * 255) | 0;
          if (b > I.data[j]) I.data[j] = b;
        }
      }
    }
  }
  const disc = (ch, x, z, r, v, core) => raster(ch, x - r, z - r, x + r, z + r, (px, pz) => {
    const d = Math.hypot(px - x, pz - z);
    return d >= r ? 0 : v * Math.min(1, (r - d) / Math.max(0.01, r - core));
  });

  /* exact footprints of everything flat and man-made, for whoever plants things */
  const rects = [], rounds = [];
  let blockGrid = null, solidGrid = null, solidList = null;
  const GRID = 24;
  const gkey = (cx, cz) => (cx + 2048) * 4096 + (cz + 2048);
  function gridAdd(grid, x0, z0, x1, z1, i) {
    for (let cz = Math.floor(z0 / GRID); cz <= Math.floor(z1 / GRID); cz++) for (let cx = Math.floor(x0 / GRID); cx <= Math.floor(x1 / GRID); cx++) {
      const k = gkey(cx, cz); let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(i);
    }
  }
  function blocked(x, z, pad) {
    if (!blockGrid) return false;
    const a = blockGrid.get(gkey(Math.floor(x / GRID), Math.floor(z / GRID)));
    if (!a) return false;
    const p = pad || 0;
    for (let i = 0; i < a.length; i++) {
      const id = a[i];
      if (id >= 0) {
        const r = rects[id], dx = x - r.x, dz = z - r.z;
        if (Math.abs(dx * r.ux + dz * r.uz) < r.hu + p && Math.abs(dx * r.vx + dz * r.vz) < r.hv + p) return true;
      } else {
        const c = rounds[-id - 1], dx = x - c.x, dz = z - c.z, rr = c.r + p;
        if (dx * dx + dz * dz < rr * rr) return true;
      }
    }
    return false;
  }
  function solidNear(x, z, pad) {
    if (!solidGrid) return false;
    const a = solidGrid.get(gkey(Math.floor(x / GRID), Math.floor(z / GRID)));
    if (!a) return false;
    const p = pad || 0;
    for (let i = 0; i < a.length; i++) {
      const s = solidList[a[i]], dx = x - s.x, dz = z - s.z, rr = s.r + p;
      if (dx * dx + dz * dz < rr * rr) return true;
    }
    return false;
  }

  /* Anything flat, low and man-sized in the scene is a floor, a path, a plaza,
     a field or a deck: nothing grows on it and the ground around it is worn.
     Reading them off the finished scene keeps this in step with the builders
     without the builders having to say anything. */
  function scanFloors(scene) {
    const e = new Float32Array(16);
    scene.traverse((o) => {
      if (!o.isMesh || o.isInstancedMesh || !o.geometry || !o.geometry.parameters) return;
      if (o.visible === false || (o.material && o.material.visible === false)) return;
      if (o.material && o.material.userData && o.material.userData.ground) return;
      const t = o.geometry.type, p = o.geometry.parameters;
      let ext;
      if (t === 'BoxGeometry' || t === 'BoxBufferGeometry') ext = [p.width, p.height, p.depth];
      else if (t === 'PlaneGeometry' || t === 'PlaneBufferGeometry') ext = [p.width, p.height, 0];
      else if (t === 'CircleGeometry' || t === 'CircleBufferGeometry') ext = [p.radius * 2, p.radius * 2, 0];
      else return;
      o.updateWorldMatrix(true, false);
      e.set(o.matrixWorld.elements);
      const y = e[13];
      if (y < -0.06 || y > 0.32) return;
      /* which local axis stands up? the other two span the footprint */
      const up = [Math.abs(e[1]), Math.abs(e[5]), Math.abs(e[9])];
      const len = [Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), Math.hypot(e[8], e[9], e[10])];
      let k = 0; if (up[1] / len[1] > up[k] / len[k]) k = 1; if (up[2] / len[2] > up[k] / len[k]) k = 2;
      if (up[k] / len[k] < 0.98 || ext[k] * len[k] > 0.36) return;
      const a = (k + 1) % 3, b = (k + 2) % 3, wa = ext[a] * len[a], wb = ext[b] * len[b];
      if (wa < 1 || wb < 1 || wa * wb < 3 || wa > 150 || wb > 150) return;
      const x = e[12], z = e[14];
      if (t.charAt(0) === 'C') {
        rounds.push({ x, z, r: wa / 2 });
      } else {
        rects.push({ x, z, ux: e[a * 4] / len[a], uz: e[a * 4 + 2] / len[a], vx: e[b * 4] / len[b], vz: e[b * 4 + 2] / len[b], hu: wa / 2, hv: wb / 2 });
      }
    });
  }

  let baked = false;
  function bake(world) {
    if (baked) return;
    baked = true;
    const w = world || {};
    /* water: R holds the distance to the nearest lake or river edge */
    (w.lakes || []).forEach((L, li) => {
      const seed = li * 1.7, pad = L.r * 1.11 + WET_FAR + 2;
      raster(0, L.x - pad, L.z - pad, L.x + pad, L.z + pad, (px, pz) => {
        const dx = px - L.x, dz = pz - L.z, a = Math.atan2(-dz, dx);
        /* the same wobble the lake's outline is drawn with */
        const wob = 1 + Math.sin(a * 3 + seed) * 0.055 + Math.sin(a * 5 + seed * 1.7) * 0.035 + Math.sin(a * 7 + seed * 0.7) * 0.018;
        return (WET_FAR - (Math.hypot(dx, dz) - L.r * wob)) / WET_SPAN;
      });
    });
    (w.rivers || []).forEach((R) => {
      const half = (R.w + 2.2) / 2, pad = half + WET_FAR + 2;
      for (let i = 0; i < R.pts.length - 1; i++) {
        const ax = R.pts[i][0], az = R.pts[i][1], bx = R.pts[i + 1][0], bz = R.pts[i + 1][1];
        const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz || 1;
        raster(0, Math.min(ax, bx) - pad, Math.min(az, bz) - pad, Math.max(ax, bx) + pad, Math.max(az, bz) + pad, (px, pz) => {
          let t = ((px - ax) * dx + (pz - az) * dz) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t;
          return (WET_FAR - (Math.hypot(px - (ax + dx * t), pz - (az + dz * t)) - half)) / WET_SPAN;
        });
      }
    });
    /* rock at the mountains' feet */
    (w.mounts || []).forEach((m) => disc(3, m.x, m.z, m.r * 1.3 + 26, 1, m.r * 1.3 + 4));
    /* towns: trodden as far as the houses, bare in the square; farm pens are churned */
    (w.cities || []).forEach((c) => { disc(1, c.x, c.z, (c.radius || 60) + 18, 0.2, c.radius || 60); disc(1, c.x, c.z, 21, 1, 16.5); });
    (w.farms || []).forEach((f) => disc(1, f.px, f.pz, 13.5, 0.62, 10));
    marks.forEach((m) => disc(m.ch, m.x, m.z, m.r, m.v, m.core));
    marks.length = 0;
    if (w.scene) scanFloors(w.scene);
    blockGrid = new Map();
    rects.forEach((r, i) => {
      const ex = Math.abs(r.ux) * r.hu + Math.abs(r.vx) * r.hv + 1.5, ez = Math.abs(r.uz) * r.hu + Math.abs(r.vz) * r.hv + 1.5;
      gridAdd(blockGrid, r.x - ex, r.z - ez, r.x + ex, r.z + ez, i);
      const soft = 1.6;
      raster(1, r.x - ex - soft, r.z - ez - soft, r.x + ex + soft, r.z + ez + soft, (px, pz) => {
        const dx = px - r.x, dz = pz - r.z;
        const du = Math.abs(dx * r.ux + dz * r.uz) - r.hu, dv = Math.abs(dx * r.vx + dz * r.vz) - r.hv;
        const d = Math.hypot(Math.max(du, 0), Math.max(dv, 0));
        return 1 - d / soft;
      });
    });
    rounds.forEach((c, i) => {
      gridAdd(blockGrid, c.x - c.r - 1.5, c.z - c.r - 1.5, c.x + c.r + 1.5, c.z + c.r + 1.5, -i - 1);
      disc(1, c.x, c.z, c.r + 2.4, 1, c.r);
    });
    solidGrid = new Map();
    solidList = [];
    (w.solids || []).forEach((s) => {
      if (s.water) return;
      const r = s.w ? Math.hypot(s.w, s.d) / 2 : (s.r || 0.8);
      solidList.push({ x: s.x, z: s.z, r });
      gridAdd(solidGrid, s.x - r - 3, s.z - r - 3, s.x + r + 3, s.z + r + 3, solidList.length - 1);
    });
    isles.forEach((I) => { I.tex.needsUpdate = true; });
  }

  /* ---------- the shader's fields, in JavaScript ---------- */
  const _d = [0, 0, 0, 0];
  function drift(u, v, out) {
    const N = DRIFT_N, fx = u * N - 0.5, fy = v * N - 0.5, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
    const xa = ((x0 % N) + N) % N, xb = (xa + 1) % N, ya = ((y0 % N) + N) % N, yb = (ya + 1) % N;
    const a = (ya * N + xa) * 4, b = (ya * N + xb) * 4, c = (yb * N + xa) * 4, d = (yb * N + xb) * 4, D = driftData;
    for (let k = 0; k < 3; k++) {
      const top = D[a + k] + (D[b + k] - D[a + k]) * tx, bot = D[c + k] + (D[d + k] - D[c + k]) * tx;
      out[k] = (top + (bot - top) * ty) / 255;
    }
  }
  const _a = [0, 0, 0], _b = [0, 0, 0];
  function sample(x, z, o) {
    const k = isleAt(x, z);
    o.isle = k;
    if (k < 0) { o.kind = null; return o; }
    const I = isles[k], N = maskN;
    o.kind = I.kind;
    let fx = ((x - I.x) * I.inv + 0.5) * N - 0.5, fz = ((z - I.z) * I.inv + 0.5) * N - 0.5;
    fx = fx < 0 ? 0 : fx > N - 1.001 ? N - 1.001 : fx; fz = fz < 0 ? 0 : fz > N - 1.001 ? N - 1.001 : fz;
    const x0 = fx | 0, z0 = fz | 0, tx = fx - x0, tz = fz - z0, p = (z0 * N + x0) * 4, q = p + N * 4, D = I.data;
    for (let c = 0; c < 4; c++) {
      const top = D[p + c] + (D[p + 4 + c] - D[p + c]) * tx, bot = D[q + c] + (D[q + 4 + c] - D[q + c]) * tx;
      _d[c] = (top + (bot - top) * tz) / 255;
    }
    o.wet = WET_FAR - WET_SPAN * _d[0];      /* metres to the water's edge, negative in the water */
    o.worn = _d[1]; o.canopy = _d[2]; o.rocky = _d[3];
    drift(x * DRIFT_A, z * DRIFT_A, _a);
    drift((x * ROT_C + z * ROT_S) * DRIFT_B, (z * ROT_C - x * ROT_S) * DRIFT_B, _b);
    o.field = _a[0] * 0.6 + _b[1] * 0.4;      /* lush / dune / drift / dry, by kind */
    o.patch = _b[2];                          /* clover / gravel / ice / pan */
    o.edge = _b[0];
    o.local = Math.hypot(x - I.x, z - I.z);
    o.homeR = Math.hypot(x - home.x, z - home.z);
    /* 0 in the sward, 1 on the beach: the home shader's own ragged line */
    /* and on the biome islands the strip of home beach BIOME_TAIL paints over their rim */
    o.beach = k === 0 ? sstep(home.grassR - 30, home.grassR + 2, o.homeR + (_b[0] - 0.5) * 26)
      : (1 - sstep(home.r - 10, home.r + 16, o.homeR + (_b[0] - 0.5) * 16)) * sstep(I.r - 60, I.r - 20, o.local);
    return o;
  }
  const sstep = (a, b, x) => { const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a); return t * t * (3 - 2 * t); };
  const mix3 = (o, r, g, b, t) => { o[0] += (r - o[0]) * t; o[1] += (g - o[1]) * t; o[2] += (b - o[2]) * t; };
  /* the ground's colour at a sample: the shader's BODY without facets and grain */
  function tint(s, o) {
    const f = s.field, wd = s.wet;
    if (s.kind === 'home') {
      o[0] = 0.47; o[1] = 0.56; o[2] = 0.215;
      mix3(o, 0.33, 0.555, 0.2, sstep(0.16, 0.48, f));
      mix3(o, 0.205, 0.455, 0.19, sstep(0.52, 0.9, f));
      mix3(o, 0.16, 0.4, 0.215, sstep(0.62, 0.88, s.patch) * 0.6);
      mix3(o, 0.175, 0.235, 0.125, s.canopy * 0.8);
      const damp = 1 - sstep(3.5, 13, wd);
      mix3(o, o[0] * 0.68, o[1] * 0.86, o[2] * 0.72, damp);
      const e = s.homeR + (s.edge - 0.5) * 26;
      mix3(o, 0.6, 0.585, 0.3, sstep(home.grassR - 58, home.grassR - 16, e) * 0.8);
      mix3(o, 0.9, 0.83, 0.6, s.beach);
    } else if (s.kind === 'desert') {
      o[0] = 0.6; o[1] = 0.45; o[2] = 0.205;
      mix3(o, 0.76, 0.6, 0.3, sstep(0.15, 0.85, f));
      mix3(o, 0.455, 0.365, 0.235, sstep(0.6, 0.84, s.patch) * 0.75);
      mix3(o, 0.335, 0.47, 0.2, (1 - sstep(4, 17, wd + (s.edge - 0.5) * 8)) * 0.9);
    } else if (s.kind === 'snow') {
      o[0] = 0.64; o[1] = 0.735; o[2] = 0.85;
      mix3(o, 0.9, 0.935, 0.97, sstep(0.1, 0.75, f));
      mix3(o, 0.5, 0.66, 0.8, sstep(0.68, 0.88, s.patch) * 0.7);
    } else {
      o[0] = 0.33; o[1] = 0.375; o[2] = 0.155;
      mix3(o, 0.47, 0.42, 0.19, sstep(0.12, 0.55, f));
      mix3(o, 0.59, 0.5, 0.235, sstep(0.55, 0.92, f));
      mix3(o, 0.5, 0.335, 0.2, sstep(0.64, 0.86, s.patch) * 0.8);
      mix3(o, 0.27, 0.25, 0.13, s.canopy * 0.7);
      mix3(o, 0.295, 0.44, 0.17, (1 - sstep(4, 20, wd + (s.edge - 0.5) * 9)) * 0.85);
    }
    return o;
  }

  function setQuality(level) {
    const lite = level <= 0, was = quality <= 0;
    quality = level;
    if (lite === was) return;
    materials.forEach((m) => { if (lite) m.defines.GC_LITE = ''; else delete m.defines.GC_LITE; m.needsUpdate = true; });
  }

  return {
    material, mark, bake, sample, tint, blocked, solidNear, setQuality, isleAt,
    isles, materials, textures: { drift: driftTex, detail: detailTex },
    get baked() { return baked; },
    /* test hook: run the shader patch against a shader source */
    patch: patchGround,
  };
}
