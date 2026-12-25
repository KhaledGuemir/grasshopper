/* CPU generation cost, memory and cross-engine fingerprints. Runs anywhere (browser, Worker, Node, jsc). */
import { makeTerrain, buildChunk } from './terrain.js';
import { surfaceNets, rockSdf, ROCK_MIN, ROCK_MAX } from './isosurface.js';
import { fractalTree, parametricSurface, shell } from './parametric.js';
import { makeCave } from './cave.js';
import { fingerprint, makeNoise } from './noise.js';
const clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const st = (a) => { a = a.slice().sort((x, y) => x - y); const r = (v) => +v.toFixed(4); return { n: a.length, min: r(a[0]), med: r(a[a.length >> 1]), p95: r(a[Math.min(a.length - 1, Math.floor(a.length * 0.95))]), max: r(a[a.length - 1]) }; };
export function genbench(o = {}) {
  const reps = o.reps || 15, seed = 4242, T = makeTerrain(seed), cave = makeCave(seed), rows = [];
  const job = (name, f) => {
    const first = []; let g; let t = clock(); g = f(); first.push(clock() - t);
    const a = []; for (let i = 0; i < reps; i++) { t = clock(); g = f(); a.push(clock() - t); }
    rows.push({ name, firstMs: +first[0].toFixed(3), ms: st(a), triangles: g.triangles, vertices: g.position.length / 3, bytes: g.bytes, fingerprint: fingerprint(g.position) });
  };
  for (const res of [8, 16, 32, 64]) { job('chunk 64 m, ' + res + ' cells, faceted', () => buildChunk(T, 96, -64, 64, res, { skirt: 3 })); job('chunk 64 m, ' + res + ' cells, indexed', () => buildChunk(T, 96, -64, 64, res, { indexed: true })); }
  job('whole island 1624 m, 128 cells (12.7 m), indexed', () => buildChunk(T, 0, 0, 1624, 128, { indexed: true }));
  job('whole island 1624 m, 512 cells (3.2 m), indexed', () => buildChunk(T, 0, 0, 1624, 512, { indexed: true }));
  job('rock isosurface 14x8x12', () => surfaceNets(rockSdf(0), ROCK_MIN, ROCK_MAX, [14, 8, 12]));
  job('rock isosurface 40x22x36', () => surfaceNets(rockSdf(0), ROCK_MIN, ROCK_MAX, [40, 22, 36]));
  const neg = (x, y, z) => -cave.field(x, y, z), ext = [0, 1, 2].map((i) => cave.max[i] - cave.min[i]);
  for (const cell of [1, 0.5]) job('cave isosurface 70x14x36 m, ' + cell + ' m cells', () => surfaceNets(neg, cave.min, cave.max, ext.map((e) => Math.round(e / cell))));
  for (const d of [4, 5, 6]) job('branching tree, depth ' + d, () => fractalTree(seed, { depth: d }));
  job('parametric shell 96x16', () => parametricSurface(96, 16, shell));
  /* per-query cost, as gameplay would use them */
  const q = {}, per = (name, n, f) => { const a = []; let s = 0; for (let r = 0; r < reps; r++) { const t = clock(); for (let i = 0; i < n; i++) s += f(i); a.push((clock() - t) * 1e6 / n); } q[name + ' (ns)'] = st(a); if (s === 12345.678) throw s; };
  per('heightAt', 20000, (i) => T.heightAt((i * 37 % 1400) - 700, (i * 91 % 1400) - 700));
  per('normalAt', 5000, (i) => T.normalAt((i * 37 % 1400) - 700, (i * 91 % 1400) - 700)[1]);
  const c64 = buildChunk(T, 0, 0, 1624, 812, { indexed: true }).heights, n1 = 813;
  per('height from a 2 m grid, bilinear', 20000, (i) => { const gx = ((i * 37 % 1400) + 112.3) / 2, gz = ((i * 91 % 1400) + 112.7) / 2, x = gx | 0, z = gz | 0, fx = gx - x, fz = gz - z, k = z * n1 + x; const a = c64[k] + (c64[k + 1] - c64[k]) * fx, b = c64[k + n1] + (c64[k + n1 + 1] - c64[k + n1]) * fx; return a + (b - a) * fz; });
  per('cave field', 20000, (i) => cave.field((i * 7 % 60) - 30, 1, (i * 13 % 30) - 15));
  const pt = { x: 0, y: 0, z: 0 }; per('cave push', 5000, (i) => { pt.x = (i * 7 % 50) - 25; pt.z = (i * 13 % 14) - 7; cave.push(pt, 0.5); return pt.x; });
  /* does Math.sin & co. agree between engines? */
  const sample = (f) => { const a = new Float64Array(100000); for (let i = 0; i < a.length; i++) a[i] = f((i - 50000) * 0.01370001); return fingerprint(a); };
  const math = { sin: sample(Math.sin), cos: sample(Math.cos), exp: sample((x) => Math.exp(x * 0.05)), pow: sample((x) => Math.pow(Math.abs(x), 1.7)), atan2: sample((x) => Math.atan2(x, 3)), hypot: sample((x) => Math.hypot(x, 3.3)), sqrt: sample((x) => Math.sqrt(Math.abs(x))), latticeNoise: sample(((n) => (x) => n.fbm2(x, x * 0.7, 5))(makeNoise(seed))) };
  return { reps, rows, perQuery: q, gridBytes2m: c64.byteLength, math };
}
