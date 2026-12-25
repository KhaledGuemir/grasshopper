/* Final-image pipeline: quality tiers, bloom and the one grading pass.
 *
 *   const gfx = createGfx({ THREE, renderer, scene, camera, quality, lowPower, beforeRender });
 *   gfx.render();            // once per frame, instead of renderer.render(scene, camera)
 *   gfx.resize(w, h);        // CSS pixels, after renderer.setSize
 *   gfx.setPixelRatio(r);    // also resizes every target
 *   gfx.setQuality(level);   // 0 | 1 | 2
 *   gfx.onQuality(fn);       // fn(level) now and on every change
 *   gfx.look                 // exposure, shoulder, contrast, saturation, tint, shadowTint,
 *                            // vignette, bloom, threshold, knee: plain fields, read every frame
 *   gfx.quality / gfx.info   // current tier; { level, hdr, msaa, width, height }
 *   gfx.profile(n)           // debug: CPU and GPU milliseconds per stage over n frames
 *   gfx.configure({msaa,hdr})// debug / escape hatch: force the FXAA or 8-bit path
 *
 * To make something glow at tier 2, give it a colour above 1 (a MeshBasicMaterial
 * with color.setRGB(4, 3, 1), or emissiveIntensity > 1): the scene target is
 * half-float, the threshold sits near 1 by day and drops at night. The canvas
 * itself is created WITHOUT antialiasing (see makeRenderer in game.js): the
 * multisampling lives in the scene target, so tier 0 is not antialiased.
 *
 * Tiers
 *   0  no targets at all: renderer.render straight to the canvas, as before.
 *   1  scene -> 8-bit MSAA target -> grade (tone curve, colour grade, vignette).
 *   2  scene -> half-float MSAA target -> bloom (quarter res and below) -> grade.
 *
 * Colour management is untouched: the scene is drawn into a LinearEncoding
 * target with the very same programs that draw to the canvas, and the tone
 * curve lives in the grading pass. On the half-float target lit surfaces keep
 * their values above 1, so the curve can roll highlights off instead of
 * clipping them and bloom can tell "bright" from "white".
 *
 * This is a small purpose-built chain rather than three's EffectComposer:
 * with a multisampled target EffectComposer resolves after every pass and
 * keeps a second full-size MSAA buffer, and UnrealBloomPass needs a separate
 * full-screen blend. Here the scene is resolved once and the bloom composite,
 * tone curve, grade, vignette and dither are a single full-screen draw.
 *
 * Everything degrades: no WebGL2 -> plain target + FXAA; no float targets ->
 * 8-bit bloom; a target that will not complete -> one tier down; nothing here
 * throws into the game loop. While the WebGL context is lost nothing is drawn
 * or judged; when it comes back every target is built anew.
 */

const VERT = /* glsl */ `
varying vec2 vUv;
void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

/* bright pass + the reduction to quarter size: four bilinear taps that
   together read the whole 4x4 block, so nothing small slips between samples.
   Karis-weighted so one hot pixel (a sun glint on water) does not flicker as
   a whole bloom blob. */
const FRAG_PREFILTER = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uThreshold;
uniform float uKnee;
vec3 bright(vec3 c){
  c = min(c, vec3(24.0));
  float br = max(c.r, max(c.g, c.b));
  float soft = clamp(br - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  soft = soft * soft / (4.0 * uKnee + 1e-4);
  return c * (max(soft, br - uThreshold) / max(br, 1e-4));
}
void main(){
  vec3 a = bright(texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb);
  vec3 b = bright(texture2D(tSrc, vUv + uTexel * vec2( 1.0, -1.0)).rgb);
  vec3 c = bright(texture2D(tSrc, vUv + uTexel * vec2(-1.0,  1.0)).rgb);
  vec3 d = bright(texture2D(tSrc, vUv + uTexel * vec2( 1.0,  1.0)).rgb);
  float wa = 1.0 / (1.0 + max(a.r, max(a.g, a.b)));
  float wb = 1.0 / (1.0 + max(b.r, max(b.g, b.b)));
  float wc = 1.0 / (1.0 + max(c.r, max(c.g, c.b)));
  float wd = 1.0 / (1.0 + max(d.r, max(d.g, d.b)));
  gl_FragColor = vec4((a * wa + b * wb + c * wc + d * wd) / (wa + wb + wc + wd), 1.0);
}
`;

/* dual-filter blur: 5 taps down, 8 taps up */
const FRAG_DOWN = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tSrc;
uniform vec2 uTexel;
void main(){
  vec3 s = texture2D(tSrc, vUv).rgb * 4.0;
  s += texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb;
  s += texture2D(tSrc, vUv + uTexel * vec2( 1.0, -1.0)).rgb;
  s += texture2D(tSrc, vUv + uTexel * vec2(-1.0,  1.0)).rgb;
  s += texture2D(tSrc, vUv + uTexel * vec2( 1.0,  1.0)).rgb;
  gl_FragColor = vec4(s * 0.125, 1.0);
}
`;
const FRAG_UP = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uGain;
void main(){
  vec3 s = texture2D(tSrc, vUv + uTexel * vec2(-2.0, 0.0)).rgb;
  s += texture2D(tSrc, vUv + uTexel * vec2( 2.0, 0.0)).rgb;
  s += texture2D(tSrc, vUv + uTexel * vec2(0.0, -2.0)).rgb;
  s += texture2D(tSrc, vUv + uTexel * vec2(0.0,  2.0)).rgb;
  s += texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb * 2.0;
  s += texture2D(tSrc, vUv + uTexel * vec2( 1.0, -1.0)).rgb * 2.0;
  s += texture2D(tSrc, vUv + uTexel * vec2(-1.0,  1.0)).rgb * 2.0;
  s += texture2D(tSrc, vUv + uTexel * vec2( 1.0,  1.0)).rgb * 2.0;
  gl_FragColor = vec4(s * (uGain / 12.0), 1.0);
}
`;

/* The one grading pass: bloom composite, exposure, filmic shoulder, contrast,
   saturation, split-tone, vignette, dither. */
const FRAG_GRADE = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tScene;
#ifdef USE_BLOOM
uniform sampler2D tBloom;
uniform float uBloom;
#endif
uniform float uExposure;
uniform float uShoulder;
uniform float uWhite;
uniform float uContrast;
uniform float uSaturation;
uniform vec3 uTint;
uniform vec3 uShadowTint;
uniform float uVignette;
uniform float uAspect;
uniform float uSeed;
/* identity up to uShoulder, then an exponential roll-off that reaches 1 only
   for very bright input: mid-tones keep the colours the materials were
   authored with, highlights stop clipping */
vec3 shoulder(vec3 x){
  float a = uShoulder;
  vec3 over = max(x - a, 0.0);
  return min(x, vec3(a)) + (1.0 - a) * (1.0 - exp(-over / (1.0 - a)));
}
float hash12(vec2 p){
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
void main(){
  vec3 c = texture2D(tScene, vUv).rgb;
  #ifdef USE_BLOOM
  c += texture2D(tBloom, vUv).rgb * uBloom;
  #endif
  c = max(c, 0.0) * uExposure;
  /* blend a little of the max-channel curve in, so saturated highlights
     (sunlit grass) keep their hue instead of bleaching to yellow-white */
  float m = max(c.r, max(c.g, c.b));
  vec3 hue = c * (shoulder(vec3(m)).r / max(m, 1e-4));
  c = mix(shoulder(c), hue, 0.55) * uWhite;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, uSaturation);
  c = clamp(c, 0.0, 1.0);
  c = mix(c, c * c * (3.0 - 2.0 * c), uContrast);
  l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c *= mix(uShadowTint, uTint, smoothstep(0.0, 0.55, l));
  vec2 q = (vUv - 0.5) * vec2(mix(1.0, uAspect, 0.35), 1.0);
  float v = smoothstep(0.92, 0.28, length(q));
  c *= mix(1.0, v, uVignette);
  c += (hash12(gl_FragCoord.xy + uSeed) - 0.5) / 255.0;
  gl_FragColor = vec4(c, 1.0);
}
`;

/* compact FXAA, only used where the scene target cannot be multisampled */
const FRAG_FXAA = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tSrc;
uniform vec2 uTexel;
float luma(vec3 c){ return dot(c, vec3(0.299, 0.587, 0.114)); }
void main(){
  vec3 rgbM = texture2D(tSrc, vUv).rgb;
  float lNW = luma(texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb);
  float lNE = luma(texture2D(tSrc, vUv + uTexel * vec2( 1.0, -1.0)).rgb);
  float lSW = luma(texture2D(tSrc, vUv + uTexel * vec2(-1.0,  1.0)).rgb);
  float lSE = luma(texture2D(tSrc, vUv + uTexel * vec2( 1.0,  1.0)).rgb);
  float lM = luma(rgbM);
  float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
  float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
  vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
  float reduce = max((lNW + lNE + lSW + lSE) * 0.03125, 0.0078125);
  float rcp = 1.0 / (min(abs(dir.x), abs(dir.y)) + reduce);
  dir = clamp(dir * rcp, vec2(-8.0), vec2(8.0)) * uTexel;
  vec3 a = 0.5 * (texture2D(tSrc, vUv + dir * (1.0 / 3.0 - 0.5)).rgb + texture2D(tSrc, vUv + dir * (2.0 / 3.0 - 0.5)).rgb);
  vec3 b = a * 0.5 + 0.25 * (texture2D(tSrc, vUv - dir * 0.5).rgb + texture2D(tSrc, vUv + dir * 0.5).rgb);
  float lB = luma(b);
  gl_FragColor = vec4((lB < lMin || lB > lMax) ? a : b, 1.0);
}
`;

const BLOOM_LEVELS = 5;

/* True when WebGL runs on the CPU (hardware acceleration off, blocklisted GPU).
   Such a context is granted like any other, so only its name gives it away. */
export function isSoftwareGL(gl) {
  try {
    const x = gl.getExtension('WEBGL_debug_renderer_info');
    return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(String(gl.getParameter(x ? x.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || ''));
  } catch (_) { return false; }
}

export function createGfx(ctx) {
  const { THREE, renderer, scene, camera } = ctx;
  const gl = renderer.getContext();
  const caps = renderer.capabilities;
  const webgl2 = !!caps.isWebGL2;
  const ext = renderer.extensions;
  const has = (n) => { try { return !!ext.has(n); } catch (_) { return false; } };
  /* half-float colour targets: core texture type in WebGL2, renderable with either extension */
  const canHalfFloat = webgl2 && (has('EXT_color_buffer_float') || has('EXT_color_buffer_half_float'));
  const maxLevel = ctx.maxQuality == null ? 2 : ctx.maxQuality;

  renderer.info.autoReset = false;

  const tri = new THREE.BufferGeometry();
  tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  tri.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  const quad = new THREE.Mesh(tri, null);
  quad.frustumCulled = false;
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const pass = (frag, uniforms, defines) => new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: frag, uniforms, defines: defines || {},
    depthTest: false, depthWrite: false, fog: false, toneMapped: false,
  });

  /* the look, written every frame by the day/night code (see setLook) */
  const look = {
    exposure: 1, shoulder: 0.78, contrast: 0.22, saturation: 1.06,
    tint: new THREE.Color(1, 1, 1), shadowTint: new THREE.Color(1, 1, 1),
    vignette: 0.3, bloom: 0.55, threshold: 1.0, knee: 0.5,
  };

  const mPre = pass(FRAG_PREFILTER, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: 1 }, uKnee: { value: 0.5 } });
  const mDown = pass(FRAG_DOWN, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } });
  const mUp = pass(FRAG_UP, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uGain: { value: 1 } });
  mUp.blending = THREE.CustomBlending;
  mUp.blendEquation = THREE.AddEquation;
  mUp.blendSrc = THREE.OneFactor;
  mUp.blendDst = THREE.OneFactor;
  mUp.transparent = true;
  const gradeUniforms = () => ({
    tScene: { value: null }, tBloom: { value: null }, uBloom: { value: 0 },
    uExposure: { value: 1 }, uShoulder: { value: 0.78 }, uWhite: { value: 1 }, uContrast: { value: 0.2 }, uSaturation: { value: 1 },
    uTint: { value: look.tint }, uShadowTint: { value: look.shadowTint },
    uVignette: { value: 0.3 }, uAspect: { value: 1 }, uSeed: { value: 0 },
  });
  const mGrade = pass(FRAG_GRADE, gradeUniforms());
  const mGradeBloom = pass(FRAG_GRADE, gradeUniforms(), { USE_BLOOM: 1 });
  const mFxaa = pass(FRAG_FXAA, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } });

  let level = -1;
  let cssW = 1, cssH = 1, pxW = 1, pxH = 1;
  let sceneRT = null, ldrRT = null, hdr = false, msaa = false;
  const bloomRT = [];
  let checked = false, frame = 0;
  const stats = { level: 0, hdr: false, msaa: false, width: 0, height: 0 };

  function disposeTargets() {
    if (sceneRT) { sceneRT.dispose(); sceneRT = null; }
    if (ldrRT) { ldrRT.dispose(); ldrRT = null; }
    while (bloomRT.length) bloomRT.pop().dispose();
    checked = false;
  }
  function makeTarget(w, h, type, depth, multisample) {
    const opts = {
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, format: THREE.RGBAFormat, type,
      /* r128 gives a depth-only target 16 bits. Asking for stencil as well is
         how to get the 24-bit depth the canvas has; the thin water and shore
         layers need every bit of it at a distance. */
      depthBuffer: depth, stencilBuffer: depth, generateMipmaps: false,
    };
    const rt = multisample ? new THREE.WebGLMultisampleRenderTarget(w, h, opts) : new THREE.WebGLRenderTarget(w, h, opts);
    if (multisample) rt.samples = Math.min(4, caps.maxSamples || 4);
    rt.texture.generateMipmaps = false;
    return rt;
  }
  function allocate(wantHdr, wantMsaa) {
    disposeTargets();
    hdr = !!wantHdr; msaa = !!wantMsaa;
    const type = hdr ? THREE.HalfFloatType : THREE.UnsignedByteType;
    sceneRT = makeTarget(pxW, pxH, type, true, msaa);
    if (!msaa) ldrRT = makeTarget(pxW, pxH, THREE.UnsignedByteType, false, false);
    if (level >= 2) {
      /* the chain starts at a quarter of the frame and halves from there */
      let w = Math.max(2, Math.floor(pxW / 2)), h = Math.max(2, Math.floor(pxH / 2));
      for (let i = 0; i < BLOOM_LEVELS; i++) {
        w = Math.max(2, Math.floor(w / 2)); h = Math.max(2, Math.floor(h / 2));
        bloomRT.push(makeTarget(w, h, type, false, false));
        if (w <= 8 || h <= 8) break;
      }
    }
  }
  const listeners = [];
  function announce() {
    stats.level = level;
    for (let i = 0; i < listeners.length; i++) {
      try { listeners[i](level); } catch (err) { console.error('[gfx] quality listener failed', err); }
    }
  }
  /* the chain cannot run: draw directly, and tell water, rain and shadows too */
  function dropToZero() { level = 0; disposeTargets(); announce(); }
  /* what the hardware allows, minus anything switched off through configure() */
  let allowHdr = true, allowMsaa = true;
  function build() {
    if (level <= 0) { disposeTargets(); return; }
    try {
      allocate(level >= 2 && canHalfFloat && allowHdr, webgl2 && allowMsaa);
    } catch (err) {
      console.warn('[gfx] post-processing unavailable, falling back to direct rendering', err);
      dropToZero();
    }
  }
  /* A target the driver refuses (float + MSAA on some phones) must not leave
     the screen black: step down until one completes. */
  function verify() {
    checked = true;
    try {
      renderer.setRenderTarget(sceneRT);
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      renderer.setRenderTarget(null);
      /* a lost context fails every check; that says nothing about the hardware */
      if (!ok && gl.isContextLost()) { checked = false; return false; }
      if (ok) {
        /* three r128 resolves depth and stencil along with colour on every
           multisample blit, and nothing here reads them resolved. The
           renderbuffers are attached by now; clearing the flags only drops
           them from the blit mask (measured: 1-2 ms a frame at 4K). */
        if (msaa) { sceneRT.depthBuffer = false; sceneRT.stencilBuffer = false; }
        return true;
      }
      console.warn('[gfx] scene target incomplete (hdr=' + hdr + ', msaa=' + msaa + '), stepping down');
      if (hdr) allocate(false, msaa);
      else if (msaa) allocate(false, false);
      else { dropToZero(); return false; }
      return verify();
    } catch (err) {
      if (gl.isContextLost()) { checked = false; return false; }
      console.warn('[gfx] target check failed', err);
      dropToZero();
      try { renderer.setRenderTarget(null); } catch (_) { /* context lost */ }
      return false;
    }
  }

  function draw(material, target) {
    quad.material = material;
    renderer.setRenderTarget(target);
    renderer.render(quad, quadCam);
  }
  function renderBloom() {
    const n = bloomRT.length;
    mPre.uniforms.tSrc.value = sceneRT.texture;
    mPre.uniforms.uTexel.value.set(1 / pxW, 1 / pxH);
    /* an 8-bit target cannot hold values above 1: bloom only what is nearly white */
    mPre.uniforms.uThreshold.value = hdr ? look.threshold : Math.min(look.threshold, 0.86);
    mPre.uniforms.uKnee.value = hdr ? look.knee : Math.min(look.knee, 0.12);
    draw(mPre, bloomRT[0]);
    for (let i = 1; i < n; i++) {
      mDown.uniforms.tSrc.value = bloomRT[i - 1].texture;
      mDown.uniforms.uTexel.value.set(1 / bloomRT[i - 1].width, 1 / bloomRT[i - 1].height);
      draw(mDown, bloomRT[i]);
    }
    for (let i = n - 2; i >= 0; i--) {
      mUp.uniforms.tSrc.value = bloomRT[i + 1].texture;
      mUp.uniforms.uTexel.value.set(0.5 / bloomRT[i + 1].width, 0.5 / bloomRT[i + 1].height);
      mUp.uniforms.uGain.value = 1;
      draw(mUp, bloomRT[i]);
    }
  }
  function renderPost() {
    const bloomOn = level >= 2 && bloomRT.length > 1 && look.bloom > 0.001;
    renderer.autoClear = false;
    if (bloomOn) renderBloom();
    const m = bloomOn ? mGradeBloom : mGrade, u = m.uniforms;
    u.tScene.value = sceneRT.texture;
    if (bloomOn) { u.tBloom.value = bloomRT[0].texture; u.uBloom.value = look.bloom / bloomRT.length * (hdr ? 1 : 0.6); }
    u.uExposure.value = look.exposure;
    u.uShoulder.value = look.shoulder;
    /* an 8-bit target tops out at 1: stretch the curve so that still lands on white */
    u.uWhite.value = hdr || look.exposure <= look.shoulder ? 1 : 1 / (look.shoulder + (1 - look.shoulder) * (1 - Math.exp(-(look.exposure - look.shoulder) / (1 - look.shoulder))));
    u.uContrast.value = look.contrast;
    u.uSaturation.value = look.saturation;
    u.uVignette.value = look.vignette;
    u.uAspect.value = pxW / pxH;
    u.uSeed.value = (frame % 64) * 1.37;
    if (msaa) draw(m, null);
    else {
      draw(m, ldrRT);
      mFxaa.uniforms.tSrc.value = ldrRT.texture;
      mFxaa.uniforms.uTexel.value.set(1 / pxW, 1 / pxH);
      draw(mFxaa, null);
    }
    renderer.autoClear = true;
  }

  /* ---- optional GPU timing (debug): EXT_disjoint_timer_query around each stage ---- */
  const tq = webgl2 ? (() => { try { return gl.getExtension('EXT_disjoint_timer_query_webgl2'); } catch (_) { return null; } })() : null;
  let profiling = 0, prof = null;
  const pending = [];
  function timed(slot, fn) {
    if (!profiling) { fn(); return; }
    const t0 = performance.now();
    let q = null;
    if (tq) { q = gl.createQuery(); gl.beginQuery(tq.TIME_ELAPSED_EXT, q); }
    fn();
    if (q) { gl.endQuery(tq.TIME_ELAPSED_EXT); pending.push(q, slot); }
    prof.cpu[slot] += performance.now() - t0;
  }
  function drawDirect() { renderer.render(scene, camera); }
  function drawScene() { renderer.setRenderTarget(sceneRT); renderer.render(scene, camera); }

  function render() {
    if (gl.isContextLost()) return;
    frame++;
    renderer.info.reset();
    if (ctx.beforeRender) ctx.beforeRender();
    /* follow the canvas even if someone resized it or changed the pixel ratio behind our back */
    const cv = renderer.domElement;
    if (level > 0 && cv && (cv.width !== pxW || cv.height !== pxH) && cv.width > 0 && cv.height > 0) { pxW = cv.width; pxH = cv.height; stats.width = pxW; stats.height = pxH; build(); }
    if (level > 0 && sceneRT && !checked) verify();
    if (level <= 0 || !sceneRT) {
      timed('direct', drawDirect);
    } else {
      try {
        timed('scene', drawScene);
        timed('post', renderPost);
      } catch (err) {
        try { renderer.autoClear = true; renderer.setRenderTarget(null); } catch (_) { /* context lost */ }
        /* losing the context half way through a frame is no fault of the chain */
        if (!gl.isContextLost()) {
          console.error('[gfx] post chain failed, switching to direct rendering', err);
          dropToZero();
        }
      }
    }
    if (profiling) { prof.n++; profiling--; }
  }

  function syncSize() {
    const pr = renderer.getPixelRatio();
    pxW = Math.max(1, Math.floor(cssW * pr)); pxH = Math.max(1, Math.floor(cssH * pr));
    stats.width = pxW; stats.height = pxH;
  }
  function resize(w, h) {
    cssW = Math.max(1, w || (typeof window !== 'undefined' ? window.innerWidth : 1));
    cssH = Math.max(1, h || (typeof window !== 'undefined' ? window.innerHeight : 1));
    const ow = pxW, oh = pxH;
    syncSize();
    if (level > 0 && (ow !== pxW || oh !== pxH || !sceneRT)) build();
  }
  function setPixelRatio(r) {
    const pr = Math.max(0.5, Math.min(3, Number(r) || 1));
    if (Math.abs(pr - renderer.getPixelRatio()) < 1e-3) return;
    renderer.setPixelRatio(pr);
    const ow = pxW, oh = pxH;
    syncSize();
    if (level > 0 && (ow !== pxW || oh !== pxH)) build();
  }
  function setQuality(q) {
    const next = Math.max(0, Math.min(maxLevel, Math.round(Number(q) || 0)));
    if (next === level) return level;
    level = next;
    syncSize();
    build();
    if (level === next) announce(); /* otherwise build() fell back to 0 and has said so */
    return level;
  }

  const gfx = {
    render, resize, setPixelRatio, setQuality,
    /* fn(level) runs on every tier change: water detail, shadow map size, rain count */
    onQuality(fn) { listeners.push(fn); if (level >= 0) fn(level); },
    look,
    get quality() { return level; },
    get pixelRatio() { return renderer.getPixelRatio(); },
    get info() { stats.level = level; stats.hdr = level > 0 && hdr; stats.msaa = level > 0 && msaa; return stats; },
    /* Debug: time the next n frames per stage. Resolves to average
       milliseconds: cpu* is the time spent submitting draw calls, gpu* the
       time the GPU took (null where the timer-query extension is missing).
       scene = the world into the target, post = bloom + grade,
       direct = tier 0's single pass. */
    profile(n) {
      const frames = Math.max(1, Math.min(600, n || 60));
      prof = { cpu: { scene: 0, post: 0, direct: 0 }, gpu: { scene: 0, post: 0, direct: 0 }, got: { scene: 0, post: 0, direct: 0 }, n: 0 };
      pending.length = 0;
      profiling = frames;
      return new Promise((resolve) => {
        let waited = 0;
        const tick = () => {
          for (let i = 0; i < pending.length; i += 2) {
            const q = pending[i];
            if (!q || !gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) continue;
            if (!gl.getParameter(tq.GPU_DISJOINT_EXT)) { prof.gpu[pending[i + 1]] += gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6; prof.got[pending[i + 1]]++; }
            gl.deleteQuery(q); pending[i] = null;
          }
          const left = pending.some((q, i) => i % 2 === 0 && q);
          if (profiling > 0 || (left && waited++ < 120)) { requestAnimationFrame(tick); return; }
          const k = Math.max(1, prof.n), ms = (v, c) => (c ? +(v / c).toFixed(3) : null);
          resolve({ level, hdr: level > 0 && hdr, msaa: level > 0 && msaa, frames: prof.n, width: pxW, height: pxH,
            cpuScene: ms(prof.cpu.scene, level > 0 ? k : 0), cpuPost: ms(prof.cpu.post, level > 0 ? k : 0), cpuDirect: ms(prof.cpu.direct, level > 0 ? 0 : k),
            gpuScene: ms(prof.gpu.scene, prof.got.scene), gpuPost: ms(prof.gpu.post, prof.got.post), gpuDirect: ms(prof.gpu.direct, prof.got.direct) });
        };
        requestAnimationFrame(tick);
      });
    },
    /* Escape hatches, also how the fallback paths are tested on a machine
       that supports everything: { msaa: false } antialiases with FXAA instead,
       { hdr: false } keeps the bloom tier on an 8-bit target. */
    configure(o) {
      if (o && o.msaa != null) allowMsaa = !!o.msaa;
      if (o && o.hdr != null) allowHdr = !!o.hdr;
      build();
    },
    dispose() { canvas.removeEventListener('webglcontextrestored', build); disposeTargets(); },
  };
  /* three sets the targets up again by itself, but from flags verify() has
     cleared, so without a depth buffer. Its own listener was added first, so
     the new context is ready when this one runs. */
  const canvas = renderer.domElement;
  canvas.addEventListener('webglcontextrestored', build);
  setQuality(ctx.quality == null ? 2 : ctx.quality);
  return gfx;
}
