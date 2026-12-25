/* Plant kit: geometry and materials shared by the trees (flora.js) and the
 * streamed ground cover (groundcover.js).
 *
 *   const kit = createPlantKit({ THREE, wind });
 *   const geo = kit.merge([ kit.part(bufferGeometry, 0x7a4f2b, { leaf: 0, dark: .8, at: [x,y,z], rot: [x,y,z], scale: [x,y,z] | s }), ... ]);
 *   const mat = kit.material({ wind: { height, amp, flutter, speed } | null, up, side, fade, part, shared });
 *
 * merge() bakes any number of parts into ONE geometry with a colour per vertex,
 * so a whole tree (bark, leaves, snow) is one draw call. The attribute `leaf`
 * (0..1) says how much of the per-instance colour a vertex takes: leaves are
 * tinted per tree, bark keeps its own brown.
 *
 * part() options:  leaf   0..1, share of the instance colour            default 0
 *                  low    brightness at the part's lowest vertex        default 1
 *                  high   brightness at its highest                     default 1
 *                  jitter metres every (shared) corner is pushed about  default 0
 *                  color2 colour at the top instead of `high`           default none
 *
 * material() options (besides wind, see lib/fx/wind.js):
 *   up     light the surface as if it faced the sky, both sides alike: grass
 *          then sits in the ground's own light instead of flickering blade by blade
 *   fade   { value: metres } uniform: instances shrink into the ground at that
 *          distance from `shared.uGcP` (thinned by the attribute aRank)
 *   part   true: tops lean away from the player's feet
 */
import { mulberry32 } from './rng.js';

export function createPlantKit(ctx) {
  const { THREE, wind } = ctx;
  /* x, z of the player; z component: how far the grass is pushed aside */
  const shared = { uGcP: { value: new THREE.Vector4(0, 0, 0.9, 0) } };
  const rnd = mulberry32(((ctx.seed || 1) ^ 0x3c6ef372) >>> 0);
  const _c = new THREE.Color(), _c2 = new THREE.Color(), _o = new THREE.Object3D();

  function part(src, color, o) {
    o = o || {};
    let g = src.index ? src.toNonIndexed() : src.clone();
    const p = g.attributes.position;
    if (o.jitter) {
      /* corners that coincide move together, so the surface stays closed */
      const seen = new Map();
      for (let i = 0; i < p.count; i++) {
        const k = Math.round(p.getX(i) * 500) + ',' + Math.round(p.getY(i) * 500) + ',' + Math.round(p.getZ(i) * 500);
        let d = seen.get(k);
        if (!d) seen.set(k, d = [(rnd() - 0.5) * 2 * o.jitter, (rnd() - 0.5) * 2 * o.jitter, (rnd() - 0.5) * 2 * o.jitter]);
        p.setXYZ(i, p.getX(i) + d[0], p.getY(i) + d[1], p.getZ(i) + d[2]);
      }
    }
    const s = o.scale == null ? 1 : o.scale, at = o.at || [0, 0, 0], rot = o.rot || [0, 0, 0];
    _o.position.set(at[0], at[1], at[2]); _o.rotation.set(rot[0], rot[1], rot[2]);
    if (typeof s === 'number') _o.scale.set(s, s, s); else _o.scale.set(s[0], s[1], s[2]);
    _o.updateMatrix(); g.applyMatrix4(_o.matrix);
    let lo = 1e9, hi = -1e9;
    for (let i = 0; i < p.count; i++) { const y = p.getY(i); if (y < lo) lo = y; if (y > hi) hi = y; }
    const col = new Float32Array(p.count * 3), leaf = new Float32Array(p.count).fill(o.leaf || 0);
    const a = o.low == null ? 1 : o.low, b = o.high == null ? 1 : o.high;
    _c.set(color); if (o.color2 != null) _c2.set(o.color2);
    for (let i = 0; i < p.count; i++) {
      const t = hi > lo ? (p.getY(i) - lo) / (hi - lo) : 1, k = a + (b - a) * t;
      const r = o.color2 != null ? _c.r + (_c2.r - _c.r) * t : _c.r, gg = o.color2 != null ? _c.g + (_c2.g - _c.g) * t : _c.g, bb = o.color2 != null ? _c.b + (_c2.b - _c.b) * t : _c.b;
      col[i * 3] = r * k; col[i * 3 + 1] = gg * k; col[i * 3 + 2] = bb * k;
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', p);
    out.setAttribute('color', new THREE.BufferAttribute(col, 3));
    out.setAttribute('leaf', new THREE.BufferAttribute(leaf, 1));
    return out;
  }
  /* raw triangles: pos = [x,y,z ...], cols = brightness per vertex */
  function tris(pos, color, bright, leaf) {
    const n = pos.length / 3, col = new Float32Array(n * 3), lf = new Float32Array(n).fill(leaf == null ? 1 : leaf);
    _c.set(color);
    for (let i = 0; i < n; i++) { const k = bright ? bright[i] : 1; col[i * 3] = _c.r * k; col[i * 3 + 1] = _c.g * k; col[i * 3 + 2] = _c.b * k; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('leaf', new THREE.BufferAttribute(lf, 1));
    return g;
  }
  function merge(parts) {
    let n = 0; parts.forEach((g) => { n += g.attributes.position.count; });
    const out = new THREE.BufferGeometry();
    [['position', 3], ['color', 3], ['leaf', 1]].forEach(([name, size]) => {
      const a = new Float32Array(n * size); let at = 0;
      parts.forEach((g) => { a.set(g.attributes[name].array, at); at += g.attributes[name].array.length; });
      out.setAttribute(name, new THREE.BufferAttribute(a, size));
    });
    out.computeVertexNormals();
    return out;
  }

  function material(o) {
    o = o || {};
    const base = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: o.roughness == null ? 0.95 : o.roughness, metalness: 0, vertexColors: true,
      flatShading: !o.up, side: o.side == null ? THREE.FrontSide : o.side,
    });
    const m = o.wind ? wind.apply(base, o.wind) : base;
    const windCompile = o.wind ? m.onBeforeCompile : null, windKey = o.wind ? m.customProgramCacheKey : null;
    m.onBeforeCompile = (shader, r) => {
      if (windCompile) windCompile(shader, r);
      let v = shader.vertexShader;
      v = v.replace('#include <common>', `#include <common>
attribute float leaf;
${o.fade ? 'attribute float aRank;\nuniform float uGcR;' : ''}
${o.fade || o.part ? 'uniform vec4 uGcP;' : ''}`);
      v = v.replace('#include <color_vertex>', `
#ifdef USE_COLOR
  vColor = color;
#endif
#ifdef USE_INSTANCING_COLOR
  vColor *= mix( vec3( 1.0 ), instanceColor, leaf );
#endif`);
      if (o.fade) {
        shader.uniforms.uGcR = o.fade; shader.uniforms.uGcP = shared.uGcP;
        v = v.replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
{
  float gcR = uGcR * aRank;
  transformed *= 1.0 - smoothstep( gcR * 0.84, gcR, distance( instanceMatrix[3].xz, uGcP.xy ) );
}
#endif`);
      }
      if (o.part && o.wind) {
        shader.uniforms.uGcP = shared.uGcP;
        /* lean away from whoever walks through */
        v = v.replace('mvPosition.xz += wdOff;', `{
    vec2 gcA = mvPosition.xz - uGcP.xy;
    float gcL = length( gcA );
    wdOff += gcA / max( gcL, 0.05 ) * uGcP.z * ( 1.0 - smoothstep( 0.15, 1.15, gcL ) ) * wdK * 0.42;
  }
  mvPosition.xz += wdOff;`);
      }
      if (o.up) {
        v = v.replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3( 0.0, 1.0, 0.0 );');
        shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n\tnormal = normalize( vNormal );\n\tgeometryNormal = normal;');
      }
      shader.vertexShader = v;
    };
    const key = 'wc-plant-' + [!!o.fade, !!o.part, !!o.up].join('_');
    m.customProgramCacheKey = () => key + (windKey ? windKey.call(m) : '');
    return m;
  }
  return { part, tris, merge, material, shared, rnd };
}
