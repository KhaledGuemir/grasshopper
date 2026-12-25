/* Turning a signed distance function into a mesh on the CPU ("bake once, draw as triangles").
 *
 *   surfaceNets(sdf, min, max, res)  -> { position, normal, index, triangles, ms, sampleMs }
 *
 * Naive Surface Nets: one vertex per grid cell that the surface crosses, placed at the mean
 * of the edge crossings, and one quad per crossed grid edge. Fewer and better-shaped
 * triangles than marching cubes for the same grid, and the result is an indexed mesh.
 * (Gibson, "Constrained Elastic SurfaceNets", MERL TR99-24.)
 *
 * Also here: JavaScript twins of the GLSL distance functions in lib/sdf.js, so the very
 * same shape can be raymarched or meshed. No imports; runs in a Worker and in Node.
 */
import { makeNoise } from './noise.js';

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export function surfaceNets(sdf, min, max, res) {
  const t0 = now();
  const nx = res[0] + 1, ny = res[1] + 1, nz = res[2] + 1;
  const sx = (max[0] - min[0]) / res[0], sy = (max[1] - min[1]) / res[1], sz = (max[2] - min[2]) / res[2];
  const F = new Float32Array(nx * ny * nz);
  for (let k = 0, q = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) F[q++] = sdf(min[0] + i * sx, min[1] + j * sy, min[2] + k * sz);
  const sampleMs = now() - t0;
  const cellIndex = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
  const pos = [], idx = [];
  const cx = nx - 1, cy = ny - 1;
  const at = (i, j, k) => F[(k * ny + j) * nx + i];
  const corner = new Float32Array(8);
  /* 12 cube edges as pairs of corner numbers (bit0 = x, bit1 = y, bit2 = z) */
  const EDGES = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7];
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let mask = 0;
    for (let c = 0; c < 8; c++) { const v = at(i + (c & 1), j + ((c >> 1) & 1), k + (c >> 2)); corner[c] = v; if (v < 0) mask |= 1 << c; }
    if (mask === 0 || mask === 255) continue;
    let px = 0, py = 0, pz = 0, n = 0;
    for (let e = 0; e < 24; e += 2) {
      const a = EDGES[e], b = EDGES[e + 1];
      if (((mask >> a) & 1) === ((mask >> b) & 1)) continue;
      const t = corner[a] / (corner[a] - corner[b]);
      px += (a & 1) + ((b & 1) - (a & 1)) * t; py += ((a >> 1) & 1) + (((b >> 1) & 1) - ((a >> 1) & 1)) * t; pz += (a >> 2) + ((b >> 2) - (a >> 2)) * t; n++;
    }
    cellIndex[(k * cy + j) * cx + i] = pos.length / 3;
    pos.push(min[0] + (i + px / n) * sx, min[1] + (j + py / n) * sy, min[2] + (k + pz / n) * sz);
  }
  const cell = (i, j, k) => cellIndex[(k * cy + j) * cx + i];
  const quad = (a, b, c, d, flip) => { if (a < 0 || b < 0 || c < 0 || d < 0) return; if (flip) idx.push(a, c, b, a, d, c); else idx.push(a, b, c, a, c, d); };
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const v = at(i, j, k) < 0;
    if (i < nx - 1 && (at(i + 1, j, k) < 0) !== v) quad(cell(i, j - 1, k - 1), cell(i, j, k - 1), cell(i, j, k), cell(i, j - 1, k), !v);
    if (j < ny - 1 && (at(i, j + 1, k) < 0) !== v) quad(cell(i - 1, j, k - 1), cell(i - 1, j, k), cell(i, j, k), cell(i, j, k - 1), !v);
    if (k < nz - 1 && (at(i, j, k + 1) < 0) !== v) quad(cell(i - 1, j - 1, k), cell(i, j - 1, k), cell(i, j, k), cell(i - 1, j, k), !v);
  }
  const position = new Float32Array(pos), normal = new Float32Array(pos.length);
  /* normals from the gradient of the distance function itself: exact, no smoothing artefacts */
  const e = Math.min(sx, sy, sz) * 0.5;
  for (let p = 0; p < position.length; p += 3) {
    const x = position[p], y = position[p + 1], z = position[p + 2];
    let gx = sdf(x + e, y, z) - sdf(x - e, y, z), gy = sdf(x, y + e, z) - sdf(x, y - e, z), gz = sdf(x, y, z + e) - sdf(x, y, z - e);
    const inv = 1 / (Math.sqrt(gx * gx + gy * gy + gz * gz) || 1);
    normal[p] = gx * inv; normal[p + 1] = gy * inv; normal[p + 2] = gz * inv;
  }
  /* make the triangles face the way the distance grows (outwards) */
  let facing = 0;
  for (let q = 0; q < idx.length && q < 600; q += 3) {
    const a = idx[q] * 3, b = idx[q + 1] * 3, c = idx[q + 2] * 3;
    const ux = position[b] - position[a], uy = position[b + 1] - position[a + 1], uz = position[b + 2] - position[a + 2];
    const vx = position[c] - position[a], vy = position[c + 1] - position[a + 1], vz = position[c + 2] - position[a + 2];
    facing += (uy * vz - uz * vy) * normal[a] + (uz * vx - ux * vz) * normal[a + 1] + (ux * vy - uy * vx) * normal[a + 2];
  }
  if (facing < 0) for (let q = 0; q < idx.length; q += 3) { const t = idx[q + 1]; idx[q + 1] = idx[q + 2]; idx[q + 2] = t; }
  const index = position.length / 3 > 65535 ? new Uint32Array(idx) : new Uint16Array(idx);
  return { position, normal, index, triangles: index.length / 3, vertices: position.length / 3, ms: now() - t0, sampleMs,
    samples: nx * ny * nz, bytes: position.byteLength + normal.byteLength + index.byteLength };
}

/* ---- JavaScript twins of the GLSL primitives ---- */
export const sd = {
  sphere: (x, y, z, r) => Math.sqrt(x * x + y * y + z * z) - r,
  ellipsoid: (x, y, z, rx, ry, rz) => {
    const k0 = Math.sqrt((x / rx) * (x / rx) + (y / ry) * (y / ry) + (z / rz) * (z / rz));
    const k1 = Math.sqrt((x / (rx * rx)) * (x / (rx * rx)) + (y / (ry * ry)) * (y / (ry * ry)) + (z / (rz * rz)) * (z / (rz * rz)));
    return k1 === 0 ? -Math.min(rx, ry, rz) : k0 * (k0 - 1) / k1;
  },
  capsule: (x, y, z, ax, ay, az, bx, by, bz, r) => {
    const pax = x - ax, pay = y - ay, paz = z - az, bax = bx - ax, bay = by - ay, baz = bz - az;
    let h = (pax * bax + pay * bay + paz * baz) / (bax * bax + bay * bay + baz * baz); h = h < 0 ? 0 : h > 1 ? 1 : h;
    const dx = pax - bax * h, dy = pay - bay * h, dz = paz - baz * h;
    return Math.sqrt(dx * dx + dy * dy + dz * dz) - r;
  },
  smin: (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; },
};

/* the boulder of MAP_ROCK (lib/sdf.js), same constants */
export function rockSdf(seed) {
  const n = makeNoise(seed || 0);
  return (x, y, z) => {
    let d = sd.ellipsoid(x, y - 0.42, z, 1.0, 0.62, 0.85);
    d = sd.smin(d, sd.ellipsoid(x - 0.55, y - 0.3, z - 0.25, 0.6, 0.42, 0.55), 0.3);
    d = sd.smin(d, sd.ellipsoid(x + 0.5, y - 0.25, z + 0.3, 0.55, 0.36, 0.5), 0.3);
    return d + (n.fbm3(x * 2.3, y * 2.3, z * 2.3, 3) - 0.5) * 0.22;
  };
}
export const ROCK_MIN = [-1.35, -0.2, -1.2], ROCK_MAX = [1.35, 1.24, 1.2];

/* the blob of MAP_BLOB at uTime = t */
export function blobSdf(t) {
  return (x, y, z) => {
    let d = sd.capsule(x, y, z, 0, 0.2, 0, 0, 1.3, 0, 0.28);
    d = sd.smin(d, sd.ellipsoid(x, y - 1.55, z, 0.95, 0.5, 0.95), 0.35);
    d = sd.smin(d, sd.sphere(x - 0.75 * Math.sin(t), y - (1.0 + 0.2 * Math.cos(t * 1.3)), z - 0.75 * Math.cos(t), 0.3), 0.4);
    d = -sd.smin(-d, sd.sphere(x, y - 1.5, z - 0.95, 0.35), 0.15);
    return d;
  };
}
export const BLOB_MIN = [-1.25, -0.1, -1.25], BLOB_MAX = [1.25, 2.2, 1.25];
