/* A cave as one distance function. NEGATIVE = open air, POSITIVE = rock.
 * The same function makes the mesh (surfaceNets of -f) and is the collider: push the player
 * back along the gradient when f(player) > -radius. */
import { makeNoise } from './noise.js';
import { sd } from './isosurface.js';
export function makeCave(seed) {
  const n = makeNoise(seed);
  /* tunnel spine: x, y, z, radius -- in the game this list comes from a seeded stream */
  const K = [[-26, 1.6, 0, 2.6], [-12, 1.4, 6, 2.6], [0, 2.2, 0, 5.5], [13, 1.2, -7, 2.4], [24, 2.6, 4, 6.5]];
  const field = (x, y, z) => {
    let d = 1e9;
    for (let i = 0; i < K.length; i++) { const k = K[i]; d = sd.smin(d, sd.sphere(x - k[0], y - k[1], z - k[2], k[3]), 1.6); if (i) { const q = K[i - 1]; d = sd.smin(d, sd.capsule(x, y, z, q[0], q[1], q[2], k[0], k[1], k[2], 2.1), 1.6); } }
    d += (n.fbm3(x * 0.35, y * 0.35, z * 0.35, 3) - 0.44) * 1.8;           /* rough walls */
    const floor = -y + 0.0;                                               /* rock below y = 0: a flat walkable floor */
    return d > floor ? d : floor;
  };
  /* horizontal collision: keep a disc of radius r inside the air, at chest height */
  const push = (p, r) => {
    let hit = false;
    for (let it = 0; it < 3; it++) {
      const d = field(p.x, p.y + 1, p.z) + r; if (d <= 0) break;
      const e = 0.05, gx = field(p.x + e, p.y + 1, p.z) - field(p.x - e, p.y + 1, p.z), gz = field(p.x, p.y + 1, p.z + e) - field(p.x, p.y + 1, p.z - e), m = Math.sqrt(gx * gx + gz * gz);
      if (m < 1e-6) break;
      p.x -= gx / m * d; p.z -= gz / m * d; hit = true;
    }
    return hit;
  };
  return { field, push, spine: K, min: [-34, -1.5, -18], max: [36, 12.5, 18] };
}
