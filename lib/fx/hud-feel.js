/* HUD feedback: the few screen-space cues that tell the player a thing landed.
 *
 *   hit marker   four ticks that snap out around the crosshair when a blow or a
 *                shot connects (red and wider on a kill)
 *   hurt flash   a red vignette that jumps in with damage and fades
 *   low health   the same vignette breathing with a heartbeat below 30% health
 *
 * The elements are created here with inline styles, so no markup or stylesheet
 * has to change, and nothing happens at all without a document.
 *
 *   const hud = createHudFeel(document);
 *   hud.hit(kill); hud.hurt(amount); hud.update(dt, healthFraction, visible);
 *   hud.beat  -> true on the frame a heartbeat starts (for the sound)
 */
export function createHudFeel(doc) {
  const off = { hit() {}, hurt() {}, update() {}, beat: false, lowK: 0 };
  if (!doc || !doc.createElement || !doc.body) return off;
  let mark = null;
  let vig = null;
  try {
    mark = doc.createElement('div');
    mark.id = 'hitmark';
    mark.setAttribute('aria-hidden', 'true');
    mark.style.cssText =
      'position:fixed;left:50%;top:50%;width:34px;height:34px;margin:-17px 0 0 -17px;pointer-events:none;opacity:0;will-change:transform,opacity';
    for (let i = 0; i < 4; i++) {
      const t = doc.createElement('i');
      t.style.cssText =
        'position:absolute;left:50%;top:50%;width:3px;height:10px;margin:-5px 0 0 -1.5px;border-radius:2px;background:#fff;box-shadow:0 0 0 1px rgba(20,24,28,.75);transform:rotate(' +
        (45 + i * 90) +
        'deg) translateY(-11px)';
      mark.appendChild(t);
    }
    vig = doc.createElement('div');
    vig.id = 'hurtVignette';
    vig.setAttribute('aria-hidden', 'true');
    vig.style.cssText =
      'position:fixed;inset:0;pointer-events:none;opacity:0;background:radial-gradient(ellipse at center,rgba(150,10,10,0) 42%,rgba(150,10,10,.34) 78%,rgba(120,0,0,.62) 100%)';
    const anchor = doc.getElementById('lightning') || doc.getElementById('flash');
    if (anchor && anchor.parentNode) {
      anchor.parentNode.insertBefore(vig, anchor.nextSibling);
      anchor.parentNode.insertBefore(mark, vig.nextSibling);
    } else {
      doc.body.appendChild(vig);
      doc.body.appendChild(mark);
    }
  } catch (_) {
    return off;
  }
  const ticks = mark.children;
  let hitT = 0;
  let hitKill = false;
  let flash = 0;
  let phase = 0;
  let lastMark = '';
  let lastVig = -1;
  const api = {
    beat: false,
    lowK: 0,
    hit(kill) {
      hitT = kill ? 0.3 : 0.2;
      hitKill = !!kill;
      const c = kill ? '#ff5a4a' : '#fff';
      for (let i = 0; i < ticks.length; i++) ticks[i].style.background = c;
    },
    hurt(amount) {
      flash = Math.min(1, flash + 0.45 + 0.2 * (amount || 1));
    },
    /* health 0..1; visible false hides everything (menus, death screen) */
    update(dt, health, visible) {
      api.beat = false;
      hitT = Math.max(0, hitT - dt);
      flash = Math.max(0, flash - dt * 2.2);
      const low = visible && health > 0 && health <= 0.3 ? 1 - health / 0.3 : 0;
      api.lowK = low;
      let pulse = 0;
      if (low > 0) {
        const before = phase;
        phase += dt * (1.05 + 0.75 * low); /* beats per second */
        if (Math.floor(phase) !== Math.floor(before)) api.beat = true;
        const p = phase - Math.floor(phase);
        /* lub-dub: two quick swells, then a rest */
        pulse = Math.max(Math.exp(-p * 9), 0.7 * Math.exp(-Math.abs(p - 0.2) * 14)) * (0.3 + 0.45 * low) + 0.12 + 0.2 * low;
      } else phase = 0;
      const v = visible ? Math.min(1, Math.max(flash, pulse)) : 0;
      const q = Math.round(v * 50) / 50;
      if (q !== lastVig) {
        lastVig = q;
        vig.style.opacity = String(q);
      }
      let m = '';
      if (hitT > 0 && visible) {
        const k = hitT / (hitKill ? 0.3 : 0.2); /* 1 -> 0 */
        const s = (hitKill ? 1.35 : 1.1) + (1 - k) * 0.35;
        m = Math.min(1, k * 2.2).toFixed(2) + '|' + s.toFixed(2);
      }
      if (m !== lastMark) {
        lastMark = m;
        if (!m) mark.style.opacity = '0';
        else {
          const i = m.indexOf('|');
          mark.style.opacity = m.slice(0, i);
          mark.style.transform = 'scale(' + m.slice(i + 1) + ')';
        }
      }
    },
    elements: { mark, vig },
  };
  return api;
}
