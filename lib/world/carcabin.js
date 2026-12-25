/* A car cabin you can see into: roof posts and a belt line instead of a solid
 * block, with seats, a dashboard and a steering wheel inside, so the driver is
 * visible through the glass. Two meshes: painted shell and dark interior.
 *
 *   addCabin(g, { w, h, d, y, z, belt, paint, dark })  // same box the solid cabin filled
 *   seatIn(kind, out)                                  // driver's seat in car space
 */
export function createCarCabin({ THREE, kit }) {
  const put = (g, s, mat) => { const m = s.mesh(mat); g.add(m); return m; };
  function addCabin(g, o) {
    const { w, h, d, y, z, paint, dark } = o, bottom = y - h / 2, top = y + h / 2, belt = o.belt || 0.14, post = 0.09;
    const s = kit.shape();
    /* belt line, four corner posts, a middle post each side, a roof frame */
    [-1, 1].forEach((k) => {
      s.box(post, belt, d, { x: k * (w - post) / 2, y: bottom + belt / 2, z });
      s.box(post, 0.06, d, { x: k * (w - post) / 2, y: top - 0.03, z });
      [-1, 0, 1].forEach((e) => s.box(post, h, e ? post : 0.07, { x: k * (w - post) / 2, y, z: z + e * (d - post) / 2 }));
      s.box(w, belt, post, { y: bottom + belt / 2, z: z + k * (d - post) / 2 });
      s.box(w, 0.06, post, { y: top - 0.03, z: z + k * (d - post) / 2 });
    });
    put(g, s, paint);
    const i = kit.shape(), front = z + d / 2;
    /* the car body under the cabin tops out at .88: the floor lies just above it */
    i.box(w - 0.1, 0.03, d - 0.1, { y: Math.max(bottom + 0.015, 0.885), z });
    i.box(w - 0.16, 0.15, 0.22, { y: bottom + 0.13, z: front - 0.18 });
    [-1, 1].forEach((k) => {
      i.box(0.46, 0.46, 0.1, { x: k * 0.37, y: bottom + 0.22, z: front - 1.17, rx: -0.12 });
      i.box(0.2, 0.13, 0.07, { x: k * 0.37, y: bottom + 0.5, z: front - 1.2 });
    });
    i.torus(0.16, 0.018, 5, 12, Math.PI * 2, { x: 0.37, y: bottom + 0.27, z: front - 0.42, rx: -0.45 });
    if (d > 2.5) i.box(w - 0.14, h - 0.1, 0.05, { y, z: front - 1.4 });
    put(g, i, dark);
  }
  /* hip height is low: the legs disappear into the body of the car, and the
     tallest hat (the beanie) stays under the roof */
  const SEAT = { sedan: [0.37, 0.31, -0.13], pickup: [0.37, 0.35, 0.22], van: [0.37, 0.24, 1.02] };
  return { addCabin, seat: (kind) => SEAT[kind] || SEAT.sedan };
}
