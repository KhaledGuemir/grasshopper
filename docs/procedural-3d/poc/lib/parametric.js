/* Meshes from equations and growth rules, as typed arrays. Only + - * / and Math.sqrt, so the
 * result is bit-identical in every JavaScript engine (ring directions come from exact constants
 * instead of Math.cos/sin). No imports from three: runs in a Worker and in Node. */
import { hash3 } from './noise.js';
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const H = Math.sqrt(3) / 2;
const RING = [[1, 0], [0.5, H], [-0.5, H], [-1, 0], [-0.5, -H], [0.5, -H]];

/* A tree grown by a recursive branching rule (an L-system in all but notation):
 * every branch is a 6-sided tapered tube that splits into 2-3 children; tips carry a faceted leaf blob. */
export function fractalTree(seed, o = {}) {
  const t0 = now(), depth = o.depth == null ? 5 : o.depth;
  const P = [], N = [], C = [], I = [];
  let id = 0, branches = 0;
  const r = (k) => (hash3(id, k, 17, seed) >>> 8) / 16777216;
  const v = (x, y, z, nx, ny, nz, c) => { P.push(x, y, z); N.push(nx, ny, nz); C.push(c[0], c[1], c[2]); return P.length / 3 - 1; };
  const bark = [0.478, 0.310, 0.169];
  function leaf(x, y, z, s) {
    /* octahedron split once would be smoother; 8 facets suit the art style */
    const g = 0.42 + r(9) * 0.2, c = [g * 0.45, g, g * 0.4];
    const V = [[1, 0, 0], [-1, 0, 0], [0, 0.8, 0], [0, -0.6, 0], [0, 0, 1], [0, 0, -1]];
    for (const f of [[0, 2, 4], [4, 2, 1], [1, 2, 5], [5, 2, 0], [4, 3, 0], [1, 3, 4], [5, 3, 1], [0, 3, 5]]) {
      const a = V[f[0]], b = V[f[1]], d = V[f[2]];
      let nx = (a[0] + b[0] + d[0]), ny = (a[1] + b[1] + d[1]), nz = (a[2] + b[2] + d[2]); const q = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz); nx *= q; ny *= q; nz *= q;
      I.push(v(x + a[0] * s, y + a[1] * s, z + a[2] * s, nx, ny, nz, c), v(x + b[0] * s, y + b[1] * s, z + b[2] * s, nx, ny, nz, c), v(x + d[0] * s, y + d[1] * s, z + d[2] * s, nx, ny, nz, c));
    }
  }
  function grow(x, y, z, dx, dy, dz, len, rad, level) {
    id++; branches++;
    /* an orthonormal frame around the branch direction */
    let ax = Math.abs(dy) < 0.9 ? 0 : 1, ay = Math.abs(dy) < 0.9 ? 1 : 0, az = 0;
    let ux = dy * az - dz * ay, uy = dz * ax - dx * az, uz = dx * ay - dy * ax; const q = 1 / Math.sqrt(ux * ux + uy * uy + uz * uz); ux *= q; uy *= q; uz *= q;
    const wx = dy * uz - dz * uy, wy = dz * ux - dx * uz, wz = dx * uy - dy * ux;
    const ex = x + dx * len, ey = y + dy * len, ez = z + dz * len, r2 = rad * 0.68, base = P.length / 3;
    for (let k = 0; k < 6; k++) { const nx = ux * RING[k][0] + wx * RING[k][1], ny = uy * RING[k][0] + wy * RING[k][1], nz = uz * RING[k][0] + wz * RING[k][1];
      v(x + nx * rad, y + ny * rad, z + nz * rad, nx, ny, nz, bark); v(ex + nx * r2, ey + ny * r2, ez + nz * r2, nx, ny, nz, bark); }
    for (let k = 0; k < 6; k++) { const a = base + k * 2, b = base + ((k + 1) % 6) * 2; I.push(a, a + 1, b, b, a + 1, b + 1); }
    if (level >= depth) { leaf(ex, ey, ez, 0.55 + r(3) * 0.5); return; }
    const kids = 2 + (r(1) < 0.45 ? 1 : 0), my = id;
    for (let c = 0; c < kids; c++) {
      const h = (k) => (hash3(my, 100 + c * 8 + k, 17, seed) >>> 8) / 16777216;
      let nx = dx + (h(0) - 0.5) * 1.7, ny = dy + 0.18 + (h(1) - 0.5) * 0.5, nz = dz + (h(2) - 0.5) * 1.7; const m = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      grow(ex, ey, ez, nx * m, ny * m, nz * m, len * (0.68 + h(3) * 0.2), r2, level + 1);
    }
  }
  grow(0, 0, 0, 0, 1, 0, 1.9, 0.32, 0);
  return pack(P, N, C, I, t0, { branches });
}

/* a superellipsoid-like parametric surface z = f(u, v) sampled on a grid: the textbook case */
export function parametricSurface(nu, nv, f) {
  const t0 = now(), P = [], N = [], C = [], I = [], e = 1e-3;
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    const u = i / nu, w = j / nv, p = f(u, w), a = f(u + e, w), b = f(u, w + e);
    const ux = a[0] - p[0], uy = a[1] - p[1], uz = a[2] - p[2], vx = b[0] - p[0], vy = b[1] - p[1], vz = b[2] - p[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const q = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
    P.push(p[0], p[1], p[2]); N.push(nx * q, ny * q, nz * q); C.push(0.9, 0.8, 0.65);
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1; I.push(a, b, c, b, d, c); }
  return pack(P, N, C, I, t0, {});
}
/* a sea-shell: a circle swept along a logarithmic spiral (uses Math.cos/sin/exp: decoration only) */
export const shell = (u, v) => { const a = u * 6.2832 * 3.2, s = Math.exp(-0.17 * a), b = v * 6.2832, r = s * (1 + 0.45 * Math.cos(b)); return [r * Math.cos(a), s * 0.45 * Math.sin(b) + (1 - s) * 1.6, r * Math.sin(a)]; };

function pack(P, N, C, I, t0, extra) {
  const position = new Float32Array(P), normal = new Float32Array(N), color = new Float32Array(C), index = P.length / 3 > 65535 ? new Uint32Array(I) : new Uint16Array(I);
  return Object.assign({ position, normal, color, index, triangles: I.length / 3, vertices: P.length / 3, ms: now() - t0, bytes: position.byteLength + normal.byteLength + color.byteLength + index.byteLength }, extra);
}
