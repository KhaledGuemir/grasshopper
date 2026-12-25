/* Deterministic lattice noise for world generation.
 *
 * Every operation used here is exactly specified by ECMAScript (IEEE-754
 * + - * /, Math.floor, Math.sqrt, Math.imul, >>>), so the same seed gives the
 * same bits in every JavaScript engine and on every CPU. Deliberately NOT used:
 * Math.sin/cos/pow/exp/hypot/atan2, which the language allows to differ in the
 * last bit between engines ("implementation-approximated").
 *
 * The integer hash is the same one the GLSL library uses (lib/sdf.js wcHash),
 * so a shader can reproduce the lattice values exactly; only the interpolation
 * differs (float32 on the GPU, float64 here).
 *
 * No imports: runs unchanged in a browser, a Worker, Node and JavaScriptCore.
 */
export function hash3(x, y, z, seed) {
  let h = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca77) ^ Math.imul(z, 0xc2b2ae3d) ^ seed;
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12; h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return h >>> 0;
}

export function makeNoise(seed) {
  const s = seed | 0;
  const r2 = (x, y) => (hash3(x, y, 7, s) >>> 8) / 16777216;
  const r3 = (x, y, z) => (hash3(x, y, z, s) >>> 8) / 16777216;
  function value2(x, y) {
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const a = r2(x0, y0), b = r2(x0 + 1, y0), c = r2(x0, y0 + 1), d = r2(x0 + 1, y0 + 1);
    const top = a + (b - a) * ux, bot = c + (d - c) * ux;
    return top + (bot - top) * uy;
  }
  function value3(x, y, z) {
    const x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z), fx = x - x0, fy = y - y0, fz = z - z0;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
    const a = r3(x0, y0, z0), b = r3(x0 + 1, y0, z0), c = r3(x0, y0 + 1, z0), d = r3(x0 + 1, y0 + 1, z0);
    const e = r3(x0, y0, z0 + 1), f = r3(x0 + 1, y0, z0 + 1), g = r3(x0, y0 + 1, z0 + 1), h = r3(x0 + 1, y0 + 1, z0 + 1);
    const i0 = a + (b - a) * ux, i1 = c + (d - c) * ux, i2 = e + (f - e) * ux, i3 = g + (h - g) * ux;
    const j0 = i0 + (i1 - i0) * uy, j1 = i2 + (i3 - i2) * uy;
    return j0 + (j1 - j0) * uz;
  }
  function fbm2(x, y, octaves) {
    let sum = 0, amp = 0.5;
    for (let i = 0; i < octaves; i++) { sum += amp * value2(x, y); x = x * 2.03 + 11.7; y = y * 2.03 + 11.7; amp *= 0.5; }
    return sum;
  }
  function fbm3(x, y, z, octaves) {
    let sum = 0, amp = 0.5;
    for (let i = 0; i < octaves; i++) { sum += amp * value3(x, y, z); x = x * 2.02 + 17.3; y = y * 2.02 + 17.3; z = z * 2.02 + 17.3; amp *= 0.5; }
    return sum;
  }
  /* ridged variant: sharp crests, for mountains */
  function ridge2(x, y, octaves) {
    let sum = 0, amp = 0.5;
    for (let i = 0; i < octaves; i++) { const v = 1 - Math.abs(2 * value2(x, y) - 1); sum += amp * v * v; x = x * 2.03 + 11.7; y = y * 2.03 + 11.7; amp *= 0.5; }
    return sum;
  }
  return { value2, value3, fbm2, fbm3, ridge2 };
}

/* FNV-1a over the raw bytes of a typed array: a fingerprint for cross-engine comparison */
export function fingerprint(typed) {
  const b = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < b.length; i++) { h ^= b[i]; h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16).padStart(8, '0');
}
