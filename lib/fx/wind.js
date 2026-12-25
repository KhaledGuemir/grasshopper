/* Wind: foliage, grass and flowers sway in the vertex shader.
 *
 *   const wind = createWind({ THREE });
 *   const leafMat = wind.apply(std(0x2f5a44), { height: 4, amp: .16 });   // returns a CLONE
 *   wind.update(time, storm);                                            // every frame
 *
 * apply() never touches the material it is given: materials are shared and
 * cached across the game, so it returns a patched clone. Options:
 *   height   local-space height of the plant (where the sway is full)   default 1
 *   base     local y below which nothing moves                           default 0
 *   amp      metres the top leans/sways in a fresh breeze                default .1
 *   flutter  metres of fast leaf shiver                                  default 0
 *   speed    sway frequency multiplier                                   default 1
 *
 * The bend grows with the square of the height above the base, so trunks stay
 * planted. Each instance gets its own phase from where it stands, and slow
 * gust fronts roll across the land in the wind's direction. Storms raise
 * everything (wind.update's second argument is stormIntensity).
 *
 * The offset is applied after the instance matrix, in the mesh's own space,
 * which is world space for the instanced batches this is used on.
 */
export function createWind(ctx) {
  const { THREE } = ctx;
  const shared = {
    uWindT: { value: 0 },
    uWindDir: { value: new THREE.Vector2(0.86, 0.5) },
    uWindPow: { value: 0.3 },
  };
  let enabled = true;
  const patched = [];
  const f = (v) => { const s = String(+v); return s.indexOf('.') < 0 && s.indexOf('e') < 0 ? s + '.0' : s; };

  function apply(material, opts) {
    const o = opts || {};
    const H = o.height || 1, base = o.base || 0, amp = o.amp == null ? 0.1 : o.amp, flutter = o.flutter || 0, speed = o.speed || 1;
    const key = 'wc-wind-' + [H, base, amp, flutter, speed].join('_');
    const m = material.clone();
    m.userData = Object.assign({}, material.userData, { wind: true });
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, shared);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
uniform float uWindT;
uniform vec2 uWindDir;
uniform float uWindPow;`)
        .replace('#include <project_vertex>', `
vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  mvPosition = instanceMatrix * mvPosition;
  vec3 wdOrg = instanceMatrix[3].xyz;
  float wdS = length( instanceMatrix[1].xyz );
#else
  vec3 wdOrg = modelMatrix[3].xyz;
  float wdS = 1.0;
#endif
{
  float wdK = clamp( ( transformed.y - ${f(base)} ) / ${f(H - base)}, 0.0, 1.0 );
  wdK *= wdK;
  float wdPh = wdOrg.x * 0.37 + wdOrg.z * 0.23;
  /* gust fronts: slow, hundreds of metres long, travelling down-wind */
  float wdG = 0.5 + 0.5 * sin( dot( wdOrg.xz, uWindDir ) * 0.045 - uWindT * 0.75 + sin( wdOrg.z * 0.021 + wdOrg.x * 0.013 ) * 2.2 );
  float wdLean = uWindPow * ( 0.3 + 0.7 * wdG );
  float wdT = uWindT * ${f(speed)};
  float wdSway = sin( wdT * 1.7 + wdPh ) * 0.62 + sin( wdT * 3.9 + wdPh * 1.7 ) * 0.22;
  vec2 wdOff = uWindDir * ( wdLean * 0.9 + wdSway * ( 0.3 + 0.7 * wdLean ) );
  wdOff += vec2( -uWindDir.y, uWindDir.x ) * sin( wdT * 1.3 + wdPh * 2.3 ) * 0.32 * ( 0.3 + wdLean );
  wdOff *= ${f(amp)} * wdK * wdS;
  ${flutter > 0 ? `wdOff += vec2( sin( uWindT * 8.3 + position.x * 7.0 + wdPh * 3.0 ), cos( uWindT * 7.1 + position.z * 7.0 + wdPh * 2.0 ) ) * ${f(flutter)} * wdK * wdS * ( 0.35 + wdLean );` : ''}
  mvPosition.xz += wdOff;
  /* dip as it leans, so stems keep their length instead of stretching */
  mvPosition.y -= dot( wdOff, wdOff ) * 0.5 / max( ${f(H - base)} * wdS, 0.05 );
}
mvPosition = modelViewMatrix * mvPosition;
gl_Position = projectionMatrix * mvPosition;`);
    };
    m.customProgramCacheKey = () => (enabled ? key : key + '-off');
    patched.push(m);
    return m;
  }

  return {
    apply, shared,
    update(time, storm) {
      const s = storm || 0;
      shared.uWindT.value = time;
      /* a breeze that never quite settles; storms more than triple it */
      shared.uWindPow.value = enabled ? 0.3 + 0.12 * Math.sin(time * 0.13) + 0.08 * Math.sin(time * 0.31 + 1.7) + s * 1.25 : 0;
      const a = 0.53 + Math.sin(time * 0.021) * 0.5 + s * 0.3;
      shared.uWindDir.value.set(Math.cos(a), Math.sin(a));
    },
    /* direction (unit, xz) and strength 0..~1.6, for rain slant and the like */
    get dir() { return shared.uWindDir.value; },
    get power() { return shared.uWindPow.value; },
    setEnabled(on) { enabled = on !== false; },
  };
}
