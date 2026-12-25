/* Spatial index over the world's collision solids.
 *
 * `solids` is one flat array of ~7,500 circles and boxes (trees, walls, lakes,
 * river segments). Every moving thing used to test itself against all of them
 * every frame. This grid answers the same questions from the handful of solids
 * that share a cell with the point.
 *
 *   const grid = createSolidGrid(solids);          // solids may keep growing
 *   grid.pushOut(p, r, skipWater)   // same result as the linear scan, bit for bit
 *   grid.near(x, z, pad)            // === solids.some(s => hypot(s.x-x, s.z-z) < s.r + pad)
 *   grid.query(x, z, r)             // -> count; candidate indices in grid.buf, ascending
 *
 * Solids are only ever appended, never moved or removed; the grid indexes new
 * entries lazily on the next call. If the array ever shrinks it is rebuilt.
 *
 * pushOut order matters: the original walks the array once, in index order,
 * and each push moves the point before the next test. Candidates are therefore
 * visited in ascending index order, and when a push carries the point into
 * other cells the candidates are fetched again and the walk resumes after the
 * solid that pushed.
 */
export function createSolidGrid(solids, cellSize) {
  const CELL = cellSize || 16;
  const BIG = CELL * 2;            /* larger than this: kept in a short always-tested list */
  const OFF = 1 << 14, SPAN = 1 << 15;
  const cells = new Map();
  let large = [];
  let indexed = 0;
  let buf = new Int32Array(256);
  let qx0 = 0, qx1 = 0, qz0 = 0, qz1 = 0;

  const key = (cx, cz) => (cx + OFF) * SPAN + (cz + OFF);
  /* how far from its centre a solid can still touch a point of radius 0:
     the box corner for pushOut, the radius for near() - a box may carry both */
  function reach(s) {
    const r = s.r > 0 ? s.r : 0;
    return s.w && s.d ? Math.max(Math.hypot(s.w, s.d) / 2, r) : r;
  }
  function insert(i) {
    const s = solids[i];
    if (!s || !Number.isFinite(s.x) || !Number.isFinite(s.z)) return;
    const R = reach(s);
    if (!(R <= BIG)) { large.push(i); return; }
    const x0 = Math.floor((s.x - R) / CELL), x1 = Math.floor((s.x + R) / CELL);
    const z0 = Math.floor((s.z - R) / CELL), z1 = Math.floor((s.z + R) / CELL);
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
      const k = key(cx, cz);
      let a = cells.get(k);
      if (!a) { a = []; cells.set(k, a); }
      a.push(i);
    }
  }
  function sync() {
    const n = solids.length;
    if (n === indexed) return;
    if (n < indexed) { cells.clear(); large = []; indexed = 0; }
    for (let i = indexed; i < n; i++) insert(i);
    indexed = n;
  }

  /* candidates for a point of radius r, ascending and unique, into buf */
  function query(x, z, r) {
    sync();
    qx0 = Math.floor((x - r) / CELL); qx1 = Math.floor((x + r) / CELL);
    qz0 = Math.floor((z - r) / CELL); qz1 = Math.floor((z + r) / CELL);
    let n = 0;
    for (let i = 0; i < large.length; i++) { if (n >= buf.length) grow(); buf[n++] = large[i]; }
    const sorted = qx0 === qx1 && qz0 === qz1 && n === 0;
    for (let cx = qx0; cx <= qx1; cx++) for (let cz = qz0; cz <= qz1; cz++) {
      const a = cells.get(key(cx, cz));
      if (!a) continue;
      for (let i = 0; i < a.length; i++) { if (n >= buf.length) grow(); buf[n++] = a[i]; }
    }
    if (sorted || n < 2) return n;
    /* insertion sort, then drop duplicates (a solid spans several cells) */
    for (let i = 1; i < n; i++) {
      const v = buf[i];
      let j = i - 1;
      while (j >= 0 && buf[j] > v) { buf[j + 1] = buf[j]; j--; }
      buf[j + 1] = v;
    }
    let m = 1;
    for (let i = 1; i < n; i++) if (buf[i] !== buf[m - 1]) buf[m++] = buf[i];
    return m;
  }
  function grow() { const b = new Int32Array(buf.length * 2); b.set(buf); buf = b; }
  function sameCells(x, z, r) {
    return Math.floor((x - r) / CELL) === qx0 && Math.floor((x + r) / CELL) === qx1 &&
      Math.floor((z - r) / CELL) === qz0 && Math.floor((z + r) / CELL) === qz1;
  }

  /* Push point p (radius r) out of every solid it overlaps; true if it moved.
     skipWater leaves lakes and rivers out (swimmers); climb leaves out the
     circles under the mountains (players walk on the slope itself). */
  function pushOut(p, r, sw, climb) {
    let hit = false, from = -1;
    /* a box test reaches r past each side, so r*sqrt(2) past the corner */
    const rq = r * 1.4143;
    for (let guard = 0; guard < 64; guard++) {
      const n = query(p.x, p.z, rq);
      let again = false;
      for (let k = 0; k < n; k++) {
        const i = buf[k];
        if (i <= from) continue;
        const s = solids[i];
        if ((sw && s.water) || (climb && s.mount)) continue;
        let moved = false;
        if (s.w && s.d) {
          const c = Math.cos(s.yaw), sn = Math.sin(s.yaw);
          const dx = p.x - s.x, dz = p.z - s.z;
          let lx = dx * c - dz * sn, lz = dx * sn + dz * c;
          const hx = s.w / 2 + r, hz = s.d / 2 + r;
          if (Math.abs(lx) < hx && Math.abs(lz) < hz) {
            const ox = hx - Math.abs(lx), oz = hz - Math.abs(lz);
            if (ox < oz) lx = lx >= 0 ? hx : -hx; else lz = lz >= 0 ? hz : -hz;
            p.x = s.x + lx * c + lz * sn; p.z = s.z - lx * sn + lz * c; moved = true;
          }
        } else {
          const dx = p.x - s.x, dz = p.z - s.z, m = r + s.r, d2 = dx * dx + dz * dz;
          if (d2 < m * m) { const d = Math.sqrt(d2) || .001; p.x = s.x + dx / d * m; p.z = s.z + dz / d * m; moved = true; }
        }
        if (moved) {
          hit = true; from = i;
          if (!sameCells(p.x, p.z, rq)) { again = true; break; }
        }
      }
      if (!again) break;
    }
    return hit;
  }

  /* is any round solid within pad of (x,z)? Boxes without a radius never
     match, exactly like the `solids.some(...)` scans this replaces. */
  function near(x, z, pad) {
    const n = query(x, z, Math.max(0, pad));
    for (let k = 0; k < n; k++) {
      const s = solids[buf[k]];
      if (Math.hypot(s.x - x, s.z - z) < s.r + pad) return true;
    }
    return false;
  }

  return {
    pushOut, near, query, sync,
    get buf() { return buf; },
    get stats() { sync(); let cellsUsed = 0, refs = 0; cells.forEach(a => { cellsUsed++; refs += a.length; }); return { solids: indexed, cells: cellsUsed, refs, large: large.length }; },
  };
}
