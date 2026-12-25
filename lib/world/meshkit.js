/* Low-poly mesh kit: build one rigid piece out of many primitives.
 *
 *   const kit = createMeshKit(THREE);
 *   const s = kit.shape();
 *   s.box(w, h, d, {x, y, z, rx, ry, rz, sx, sy, sz, c});
 *   s.tube(r0, r1, len, seg, {...});     // along -Z, r0 at z=0, r1 at z=-len
 *   const mesh = s.mesh(material);       // ONE mesh, one draw call
 *
 * Every primitive is transformed (scale, then rotate XYZ, then translate) and
 * appended to the same non-indexed BufferGeometry, so a hand with knuckles, a
 * nail and a joint ball is still a single mesh. `c` tints the part through a
 * vertex colour that multiplies the material colour (a number is a grey level,
 * an array is rgb), which is how one skin material gets lighter nails and
 * darker creases, and how a hat gets its band without a second material. Use
 * the kit only with materials created with `vertexColors: true`.
 *
 * Nothing here runs per frame: shapes are built once and the geometries are
 * shared by every object that uses them.
 */
export function createMeshKit(THREE) {
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler();
  const _p = new THREE.Vector3(), _s = new THREE.Vector3(), _v = new THREE.Vector3();
  const HALF = Math.PI / 2;

  class Shape {
    constructor() { this.pos = []; this.uv = []; this.col = []; this.count = 0; }

    /* append any geometry; `o` is the placement and tint described above */
    geo(g, o) {
      o = o || {};
      const src = g.index ? g.toNonIndexed() : g;
      _e.set(o.rx || 0, o.ry || 0, o.rz || 0);
      _q.setFromEuler(_e);
      _p.set(o.x || 0, o.y || 0, o.z || 0);
      const sx = o.sx == null ? 1 : o.sx, sy = o.sy == null ? 1 : o.sy, sz = o.sz == null ? 1 : o.sz;
      _s.set(sx, sy, sz);
      _m.compose(_p, _q, _s);
      const flip = sx * sy * sz < 0;
      const P = src.attributes.position, U = src.attributes.uv;
      const c = o.c == null ? 1 : o.c;
      const cr = Array.isArray(c) ? c[0] : c, cg = Array.isArray(c) ? c[1] : c, cb = Array.isArray(c) ? c[2] : c;
      const us = o.us == null ? 1 : o.us, vs = o.vs == null ? 1 : o.vs;
      for (let t = 0; t < P.count; t += 3) {
        for (let k = 0; k < 3; k++) {
          /* a mirrored part keeps facing outwards: reverse its winding */
          const i = t + (flip ? 2 - k : k);
          _v.fromBufferAttribute(P, i).applyMatrix4(_m);
          this.pos.push(_v.x, _v.y, _v.z);
          if (U) this.uv.push(U.getX(i) * us, U.getY(i) * vs); else this.uv.push(0, 0);
          this.col.push(cr, cg, cb);
        }
      }
      this.count += P.count;
      if (src !== g) src.dispose();
      g.dispose();
      return this;
    }

    box(w, h, d, o) { return this.geo(new THREE.BoxGeometry(w, h, d), o); }

    /* a box that changes size along its length: w0 x h0 at z=0, w1 x h1 at
       z=-len. o.tx / o.ty slide the far end sideways (a wedge or a hook). */
    tbox(w0, h0, w1, h1, len, o) {
      const g = new THREE.BoxGeometry(1, 1, 1), P = g.attributes.position;
      const tx = (o && o.tx) || 0, ty = (o && o.ty) || 0;
      for (let i = 0; i < P.count; i++) {
        const far = P.getZ(i) < 0;
        P.setXYZ(i, P.getX(i) * (far ? w1 : w0) + (far ? tx : 0), P.getY(i) * (far ? h1 : h0) + (far ? ty : 0), far ? -len : 0);
      }
      return this.geo(g, o);
    }

    /* the same along -Y: w0 x d0 at y=0, w1 x d1 at y=-len (limbs, torsos) */
    ybox(w0, d0, w1, d1, len, o) {
      const g = new THREE.BoxGeometry(1, 1, 1), P = g.attributes.position;
      const tx = (o && o.tx) || 0, tz = (o && o.tz) || 0;
      for (let i = 0; i < P.count; i++) {
        const low = P.getY(i) < 0;
        P.setXYZ(i, P.getX(i) * (low ? w1 : w0) + (low ? tx : 0), low ? -len : 0, P.getZ(i) * (low ? d1 : d0) + (low ? tz : 0));
      }
      return this.geo(g, o);
    }

    /* an n-sided tapered prism along -Z: radius r0 at z=0, r1 at z=-len.
       o.roll turns it about its own axis first; by default a flat side faces
       up (roll 0 puts an edge on top: a diamond for four sides). */
    tube(r0, r1, len, seg, o) {
      const n = seg || 6, g = new THREE.CylinderGeometry(r1, r0, len, n);
      g.rotateY(o && o.roll != null ? o.roll : Math.PI / n);
      g.translate(0, len / 2, 0);
      g.rotateX(-HALF);
      return this.geo(g, o);
    }

    /* the same along -Y: radius r0 at y=0, r1 at y=-len */
    ytube(r0, r1, len, seg, o) {
      const n = seg || 6, g = new THREE.CylinderGeometry(r0, r1, len, n);
      g.rotateY(o && o.roll != null ? o.roll : Math.PI / n);
      g.translate(0, -len / 2, 0);
      return this.geo(g, o);
    }

    cyl(rt, rb, h, seg, o) { return this.geo(new THREE.CylinderGeometry(rt, rb, h, seg || 8), o); }
    cone(r, h, seg, o) { return this.geo(new THREE.ConeGeometry(r, h, seg || 6), o); }
    sph(r, ws, hs, o) { return this.geo(new THREE.SphereGeometry(r, ws || 6, hs || 4), o); }
    /* part of a sphere: a cap from the pole down to `theta` radians */
    cap(r, ws, hs, theta, o) { return this.geo(new THREE.SphereGeometry(r, ws || 8, hs || 4, 0, Math.PI * 2, 0, theta), o); }
    torus(r, tube, rs, ts, arc, o) { return this.geo(new THREE.TorusGeometry(r, tube, rs || 5, ts || 8, arc == null ? Math.PI * 2 : arc), o); }
    plane(w, h, o) { return this.geo(new THREE.PlaneGeometry(w, h), o); }

    build() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
      g.computeVertexNormals();
      g.computeBoundingSphere();
      this.pos = this.uv = this.col = null;
      return g;
    }

    mesh(material) { return new THREE.Mesh(this.build(), material); }
  }

  return {
    shape: () => new Shape(),
    /* build a geometry once per key and hand the same one to every caller */
    cached(cache, key, make) {
      let g = cache.get(key);
      if (!g) { g = make(new Shape()).build(); cache.set(key, g); }
      return g;
    },
  };
}
