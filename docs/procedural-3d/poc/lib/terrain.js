/* Procedural heightfield terrain, as plain typed arrays (no three import, so the
 * same code runs on the main thread, in a Worker and in Node).
 *
 * heightAt(x, z) is THE terrain: the mesh is sampled from it, and gameplay
 * (player/animal Y, spawn height, camera) asks the same function, so what you
 * see is what you stand on. It uses only exactly-specified arithmetic
 * (lib/noise.js), so every peer computes the same world from the seed.
 */
import { makeNoise } from './noise.js';

export function makeTerrain(seed, o = {}) {
  const n = makeNoise(seed);
  const R = o.radius || 812;            /* the home island's sand radius is 58*14 = 812 m */
  const amp = o.amp == null ? 1 : o.amp;
  const sst = (a, b, x) => { const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a); return t * t * (3 - 2 * t); };
  function heightAt(x, z) {
    const d = Math.sqrt(x * x + z * z);
    const island = 1 - sst(R * 0.72, R, d);                       /* 1 inland, 0 at the shore */
    const rolling = (n.fbm2(x * 0.004, z * 0.004, 5) - 0.47) * 34; /* broad hills */
    const mask = sst(0.5, 0.68, n.value2(x * 0.0016 + 40, z * 0.0016 - 13));
    const mountains = n.ridge2(x * 0.006 + 5, z * 0.006 + 9, 5) * 120 * mask;
    const h = (rolling + mountains) * amp;
    return (h > 0 ? h : h * 0.25) * island + (island - 1) * 3;      /* slide under the sea outside the island */
  }
  /* slope as a unit normal, by central differences on the same function */
  function normalAt(x, z, e) {
    const k = e || 0.5;
    const dx = heightAt(x + k, z) - heightAt(x - k, z), dz = heightAt(x, z + k) - heightAt(x, z - k);
    const inv = 1 / Math.sqrt(dx * dx + 4 * k * k + dz * dz);
    return [-dx * inv, 2 * k * inv, -dz * inv];
  }
  return { heightAt, normalAt, noise: n, radius: R };
}

/* low-poly palette by height and slope: sand, grass, rock, snow (display-space colours, as the game authors them) */
function shade(h, ny, out, o) {
  let r, g, b;
  if (h < 1.2) { r = 0.914; g = 0.851; b = 0.627; }
  else if (ny < 0.74) { r = 0.49; g = 0.478; b = 0.455; }
  else if (h > 62) { r = 0.957; g = 0.973; b = 0.984; }
  else { r = 0.373; g = 0.682; b = 0.239; }
  out[o] = r; out[o + 1] = g; out[o + 2] = b;
}

/* One square chunk with `res` cells per side.
 *   indexed:false  -> every triangle has its own 3 vertices and one flat colour: the
 *                     game's faceted look without relying on flatShading derivatives
 *   indexed:true   -> shared vertices + smooth normals: a third of the memory
 * skirt > 0 adds a wall around the edge that hides cracks between chunks of different LOD. */
export function buildChunk(terrain, cx, cz, size, res, o = {}) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const n1 = res + 1, step = size / res, x0 = cx - size / 2, z0 = cz - size / 2;
  const H = new Float32Array(n1 * n1);
  for (let j = 0; j < n1; j++) for (let i = 0; i < n1; i++) H[j * n1 + i] = terrain.heightAt(x0 + i * step, z0 + j * step);
  const tSample = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  let position, normal, color, index = null;
  if (o.indexed) {
    position = new Float32Array(n1 * n1 * 3); normal = new Float32Array(n1 * n1 * 3); color = new Float32Array(n1 * n1 * 3);
    for (let j = 0; j < n1; j++) for (let i = 0; i < n1; i++) {
      const k = (j * n1 + i) * 3, h = H[j * n1 + i];
      position[k] = x0 + i * step; position[k + 1] = h; position[k + 2] = z0 + j * step;
      /* central differences inside the grid, the height function itself on the border (no seams) */
      const hl = i > 0 ? H[j * n1 + i - 1] : terrain.heightAt(x0 - step, z0 + j * step);
      const hr = i < res ? H[j * n1 + i + 1] : terrain.heightAt(x0 + size + step, z0 + j * step);
      const hd = j > 0 ? H[(j - 1) * n1 + i] : terrain.heightAt(x0 + i * step, z0 - step);
      const hu = j < res ? H[(j + 1) * n1 + i] : terrain.heightAt(x0 + i * step, z0 + size + step);
      const dx = hr - hl, dz = hu - hd, inv = 1 / Math.sqrt(dx * dx + 4 * step * step + dz * dz);
      normal[k] = -dx * inv; normal[k + 1] = 2 * step * inv; normal[k + 2] = -dz * inv;
      shade(h, normal[k + 1], color, k);
    }
    const Index = n1 * n1 > 65535 ? Uint32Array : Uint16Array;
    index = new Index(res * res * 6);
    let q = 0;
    for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) {
      const a = j * n1 + i, b = a + 1, c = a + n1, d = c + 1;
      index[q++] = a; index[q++] = c; index[q++] = b; index[q++] = b; index[q++] = c; index[q++] = d;
    }
  } else {
    const tris = res * res * 2 + (o.skirt ? res * 8 : 0);
    position = new Float32Array(tris * 9); normal = new Float32Array(tris * 9); color = new Float32Array(tris * 9);
    let k = 0;
    const tri = (ax, ay, az, bx, by, bz, cx2, cy, cz2) => {
      const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx2 - ax, vy = cy - ay, vz = cz2 - az;
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const inv = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1); nx *= inv; ny *= inv; nz *= inv;
      position[k] = ax; position[k + 1] = ay; position[k + 2] = az; position[k + 3] = bx; position[k + 4] = by; position[k + 5] = bz; position[k + 6] = cx2; position[k + 7] = cy; position[k + 8] = cz2;
      shade((ay + by + cy) / 3, ny, color, k); color[k + 3] = color[k + 6] = color[k]; color[k + 4] = color[k + 7] = color[k + 1]; color[k + 5] = color[k + 8] = color[k + 2];
      for (let v = 0; v < 9; v += 3) { normal[k + v] = nx; normal[k + v + 1] = ny; normal[k + v + 2] = nz; }
      k += 9;
    };
    for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) {
      const xa = x0 + i * step, xb = xa + step, za = z0 + j * step, zb = za + step;
      const a = H[j * n1 + i], b = H[j * n1 + i + 1], c = H[(j + 1) * n1 + i], d = H[(j + 1) * n1 + i + 1];
      tri(xa, a, za, xa, c, zb, xb, b, za); tri(xb, b, za, xa, c, zb, xb, d, zb);
    }
    if (o.skirt) {
      const s = o.skirt, k0 = k;
      for (let i = 0; i < res; i++) {
        const xa = x0 + i * step, xb = xa + step, za = z0 + i * step, zb = za + step;
        let a = H[i], b = H[i + 1];                                   /* edge z = z0 */
        tri(xa, a, z0, xb, b, z0, xa, a - s, z0); tri(xb, b, z0, xb, b - s, z0, xa, a - s, z0);
        a = H[res * n1 + i]; b = H[res * n1 + i + 1];                 /* edge z = z0 + size */
        tri(xa, a, z0 + size, xa, a - s, z0 + size, xb, b, z0 + size); tri(xb, b, z0 + size, xa, a - s, z0 + size, xb, b - s, z0 + size);
        a = H[i * n1]; b = H[(i + 1) * n1];                           /* edge x = x0 */
        tri(x0, a, za, x0, a - s, za, x0, b, zb); tri(x0, b, zb, x0, a - s, za, x0, b - s, zb);
        a = H[i * n1 + res]; b = H[(i + 1) * n1 + res];               /* edge x = x0 + size */
        tri(x0 + size, a, za, x0 + size, b, zb, x0 + size, a - s, za); tri(x0 + size, b, zb, x0 + size, b - s, zb, x0 + size, a - s, za);
      }
      /* light the skirt like level ground: with its true sideways normal it shows as a dark dotted line along every chunk edge */
      for (let q = k0; q < k; q += 9) { shade(position[q + 1], 1, color, q); for (let v = 0; v < 9; v += 3) { normal[q + v] = 0; normal[q + v + 1] = 1; normal[q + v + 2] = 0; color[q + v] = color[q]; color[q + v + 1] = color[q + 1]; color[q + v + 2] = color[q + 2]; } }
    }
  }
  const ms = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < H.length; i++) { if (H[i] < min) min = H[i]; if (H[i] > max) max = H[i]; }
  return {
    position, normal, color, index, heights: H, minY: min, maxY: max, ms, sampleMs: tSample,
    triangles: index ? index.length / 3 : position.length / 9,
    bytes: position.byteLength + normal.byteLength + color.byteLength + (index ? index.byteLength : 0),
  };
}
