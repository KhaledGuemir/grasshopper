/* Performance overlay: a small text panel with the numbers that decide whether
 * the game feels smooth. Hidden until asked for (F8, or ?perf=1 in the URL).
 *
 *   const hud = createPerfHud({ read });     // read() -> the numbers below
 *   hud.toggle(); hud.show(); hud.hide();
 *   hud.update(nowMs);                       // once per frame; repaints 4x a second
 *
 * read() returns
 *   { frame:{avg,p95,max}, cpu:{update,render,other},   // milliseconds
 *     calls, triangles, geometries, textures, programs,
 *     level, scale, pixelRatio, auto, extra }           // extra: free text line
 *
 * The panel is built here, with inline styles, so it needs no markup or CSS of
 * its own and costs nothing while hidden.
 */
export function createPerfHud({ read, doc }) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  let el = null, shown = false, nextAt = 0;

  function build() {
    if (el || !d) return;
    el = d.createElement('pre');
    el.id = 'perfHud';
    el.setAttribute('aria-hidden', 'true');
    el.style.cssText = 'position:fixed;left:10px;top:78px;z-index:60;margin:0;padding:8px 10px;' +
      'font:11px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#d7f7d0;' +
      'background:rgba(8,14,10,.78);border:1px solid rgba(140,220,120,.35);border-radius:8px;' +
      'pointer-events:none;white-space:pre;min-width:200px;text-shadow:0 1px 0 #000';
    d.body.appendChild(el);
  }
  const f1 = v => (v == null || !isFinite(v) ? '  –' : v.toFixed(1));
  const k = v => (v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(0) + 'k' : String(v | 0));

  function paint() {
    if (!el) return;
    let s;
    try { s = read(); } catch (_) { return; }
    if (!s) return;
    const fr = s.frame || {}, c = s.cpu || {};
    const fps = fr.avg > 0 ? 1000 / fr.avg : 0;
    const lv = s.level === 2 ? 'high' : s.level === 1 ? 'medium' : s.level === 0 ? 'low' : '?';
    el.textContent =
      'FPS   ' + f1(fps) + '\n' +
      'frame ' + f1(fr.avg) + ' avg  ' + f1(fr.p95) + ' p95  ' + f1(fr.max) + ' max ms\n' +
      'cpu   ' + f1(c.update) + ' update  ' + f1(c.render) + ' render' + (c.other > 0.05 ? '  ' + f1(c.other) + ' other' : '') + ' ms\n' +
      'draw  ' + k(s.calls || 0) + ' calls  ' + k(s.triangles || 0) + ' tris\n' +
      'gpu   ' + k(s.geometries || 0) + ' geometries  ' + (s.textures | 0) + ' tex  ' + (s.programs | 0) + ' prog\n' +
      'qual  ' + lv + '  x' + (s.scale == null ? 1 : s.scale).toFixed(2) + '  pr ' + (s.pixelRatio || 1).toFixed(2) + (s.auto === false ? '  (pinned)' : '') +
      (s.extra ? '\n' + s.extra : '');
  }

  return {
    get shown() { return shown; },
    show() { build(); if (el) { shown = true; el.style.display = 'block'; nextAt = 0; paint(); } },
    hide() { shown = false; if (el) el.style.display = 'none'; },
    toggle() { if (shown) this.hide(); else this.show(); return shown; },
    update(now) {
      if (!shown || now < nextAt) return;
      nextAt = now + 250;
      paint();
    },
  };
}
