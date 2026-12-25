/* The mini map and the world map: one painter for both, north up.
 * The world is given once as plain shapes; things that move are given per draw
 * as marks {x, z, k, name?, yaw?}. Metres in, canvas pixels out. */
const LAND = { home: '#7dbb57', desert: '#dfbd74', snow: '#eef5fb', savanna: '#b3a255' };
const INK = '#24331c';
export const MARKS = {
  person: { c: '#ffe9b0', r: 2.6 }, car: { c: '#3f7fe0', r: 3.2, sq: 1 }, chest: { c: '#f1c24b', r: 3.6, dia: 1 },
  beast: { c: '#d8342b', r: 3.8, tri: 1 }, mount: { c: '#a8642f', r: 2.8 }, storm: { c: '#6a4fb0', r: 6 }, friend: { c: '#ff7ad1', r: 4.4 },
};

/* where a mark lands on a map of half-size `half` px; `out` when past the rim */
export function project(m, x, z, scale, half, rim) {
  let px = (m.x - x) * scale, py = (m.z - z) * scale;
  const d = Math.hypot(px, py), out = d > half - rim;
  if (out && d > 0) { px *= (half - rim) / d; py *= (half - rim) / d; }
  return { px, py, out };
}

export function createMap(canvas, world) {
  const ctx = canvas.getContext('2d');
  /* the canvas follows its CSS size, sharp on dense screens */
  function fit() {
    const w = Math.round(canvas.clientWidth * Math.min(2, window.devicePixelRatio || 1));
    if (w > 0 && canvas.width !== w) canvas.width = canvas.height = w;
    return canvas.width;
  }
  function mark(k, px, py, u, yaw) {
    const s = MARKS[k];
    if (!s) return;
    const r = s.r * u;
    ctx.fillStyle = s.c; ctx.strokeStyle = INK; ctx.lineWidth = 1.2 * u;
    ctx.beginPath();
    if (s.sq) ctx.rect(px - r, py - r * 0.75, r * 2, r * 1.5);
    else if (s.dia) { ctx.moveTo(px, py - r); ctx.lineTo(px + r, py); ctx.lineTo(px, py + r); ctx.lineTo(px - r, py); ctx.closePath(); }
    else if (s.tri) { ctx.moveTo(px, py - r); ctx.lineTo(px + r, py + r * 0.8); ctx.lineTo(px - r, py + r * 0.8); ctx.closePath(); }
    else ctx.arc(px, py, r, 0, 7);
    ctx.fill(); ctx.stroke();
    if (yaw != null) arrow(px, py, u * 0.7, yaw, s.c);
  }
  /* yaw 0 looks north (-z) and grows to the west */
  function arrow(px, py, u, yaw, c) {
    ctx.save(); ctx.translate(px, py); ctx.rotate(-yaw);
    ctx.beginPath(); ctx.moveTo(0, -8.5 * u); ctx.lineTo(6 * u, 6.5 * u); ctx.lineTo(0, 3.2 * u); ctx.lineTo(-6 * u, 6.5 * u); ctx.closePath();
    ctx.fillStyle = c; ctx.strokeStyle = INK; ctx.lineWidth = 1.8 * u; ctx.lineJoin = 'round'; ctx.fill(); ctx.stroke(); ctx.restore();
  }
  function text(s, px, py, size, c = '#fff7dc') {
    ctx.font = `800 ${size}px Nunito, system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineWidth = size * 0.28; ctx.strokeStyle = INK; ctx.lineJoin = 'round'; ctx.strokeText(s, px, py); ctx.fillStyle = c; ctx.fillText(s, px, py);
  }
  /* o: {x, z, yaw} the player, cx, cz the middle, metres shown across, marks, names: label places */
  function draw(o) {
    const W = fit();
    if (!W) return;
    const half = W / 2, k = W / o.metres, u = W / canvas.clientWidth * (o.size || 1), cx = o.cx, cz = o.cz;
    const X = (x) => half + (x - cx) * k, Z = (z) => half + (z - cz) * k;
    const seen = (x, z, r) => Math.abs(x - cx) < o.metres / 2 + r && Math.abs(z - cz) < o.metres / 2 + r;
    const disc = (x, z, r, c) => { if (!seen(x, z, r)) return; ctx.fillStyle = c; ctx.beginPath(); ctx.arc(X(x), Z(z), Math.max(r * k, 0.5), 0, 7); ctx.fill(); };
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#3f9cc4'; ctx.fillRect(0, 0, W, W);
    for (const s of world.shores) { disc(s.x, s.z, s.r, '#ecd9a0'); }
    for (const s of world.lands) disc(s.x, s.z, s.r, LAND[s.kind]);
    for (const t of world.towns) disc(t.x, t.z, t.radius * 1.15, 'rgba(214,190,140,.85)');
    ctx.lineCap = ctx.lineJoin = 'round'; ctx.strokeStyle = '#4fb0d8';
    for (const r of world.rivers) {
      ctx.lineWidth = Math.max(r.w * k, 1.2 * u); ctx.beginPath();
      r.pts.forEach((p, i) => (i ? ctx.lineTo(X(p[0]), Z(p[1])) : ctx.moveTo(X(p[0]), Z(p[1])))); ctx.stroke();
    }
    for (const l of world.lakes) disc(l.x, l.z, l.r, '#4fb0d8');
    for (const m of world.mounts) disc(m.x, m.z, m.r, '#8b8f86');
    for (const m of world.mounts) disc(m.x - m.r * 0.12, m.z - m.r * 0.14, m.r * 0.6, '#a9ada3');
    for (const m of world.mounts) disc(m.x - m.r * 0.18, m.z - m.r * 0.2, m.r * 0.25, '#e9ece6');
    if (k * 7 > 1.2 * u) {
      ctx.lineWidth = u; ctx.strokeStyle = INK; ctx.fillStyle = '#b8593c';
      for (const h of world.houses) if (seen(h.x, h.z, 8)) { const s = 7 * k; ctx.save(); ctx.translate(X(h.x), Z(h.z)); ctx.rotate(-h.yaw); ctx.fillRect(-s / 2, -s / 2, s, s); ctx.strokeRect(-s / 2, -s / 2, s, s); ctx.restore(); }
      ctx.fillStyle = '#7f8fa0';
      for (const t of world.towers) if (seen(t.x, t.z, 20)) { ctx.save(); ctx.translate(X(t.x), Z(t.z)); ctx.rotate(-t.yaw); ctx.fillRect(-t.w * k / 2, -t.d * k / 2, t.w * k, t.d * k); ctx.strokeRect(-t.w * k / 2, -t.d * k / 2, t.w * k, t.d * k); ctx.restore(); }
    }
    ctx.lineWidth = 1.4 * u;
    for (const c of world.caves()) if (seen(c.x, c.z, 5)) { ctx.fillStyle = '#2b2622'; ctx.strokeStyle = '#fff7dc'; ctx.beginPath(); ctx.arc(X(c.x), Z(c.z), 3.4 * u, 0, 7); ctx.fill(); ctx.stroke(); }
    for (const m of o.marks) {
      const p = project(m, cx, cz, k, half, 9 * u);
      if (p.out && !(m.k === 'friend' || m.k === 'storm')) continue;
      mark(m.k, half + p.px, half + p.py, p.out ? u * 0.8 : u, m.yaw);
      if (m.name && o.names) text(m.name, half + p.px, half + p.py - 13 * u, 11 * u);
    }
    if (o.names) for (const n of world.names) if (seen(n.x, n.z, 0)) text(n.text, X(n.x), Z(n.z), 13 * u);
    if (seen(o.x, o.z, 0)) arrow(X(o.x), Z(o.z), u * 1.05, o.yaw, '#fff');
  }
  return { draw };
}
