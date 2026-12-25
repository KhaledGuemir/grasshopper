/* Quality governor: keeps the frame time steady by trading resolution and
 * detail for speed, and gives them back when there is headroom.
 *
 *   const quality = createQuality({ start: 'auto' });
 *   quality.onChange(q => { applyRenderScale(q.scale); gfx.setQuality(q.level); });
 *   quality.sample(frameMs, cpuMs);      // once per frame, raw rAF gap and CPU work
 *
 *   quality.level   2 high | 1 medium | 0 low     (what effects to run)
 *   quality.scale   1 … 0.55                      (multiply the pixel ratio by this)
 *   quality.onChange(fn) -> unsubscribe           fn(quality) on every step
 *   quality.set(level, scale)                     pin a setting (turns auto off)
 *   quality.auto = true|false
 *
 * It walks a ladder of (level, scale) rungs, one step at a time:
 *   - down when the smoothed frame time has been over budget for `downAfter`
 *     seconds (a single hitch never triggers it);
 *   - up when frames have been on budget, with CPU headroom, for `upAfter`
 *     seconds. A step up is on probation: if the frame rate sags again right
 *     away the step is undone and the wait before the next attempt doubles (up
 *     to ten minutes), so it cannot oscillate between two rungs. Only a step up
 *     that lasts a full minute earns a shorter wait back: time spent on the
 *     lower rung says nothing about whether the higher one is affordable.
 * The budget is 60 fps, or the display's own rate when that is slower (learnt
 * when the bottom rung changes nothing). Frames longer than a quarter second
 * (tab switch, loading) are ignored, and a single long frame counts as one
 * slow frame, not as a trend.
 *
 * No DOM, no three.js: it only looks at numbers, so it runs in a unit test.
 */
export const QUALITY_LADDER = [
  { level: 2, scale: 1 },
  { level: 2, scale: 0.85 },
  { level: 1, scale: 0.85 },
  { level: 1, scale: 0.7 },
  { level: 0, scale: 0.7 },
  { level: 0, scale: 0.55 },
];

export function createQuality(opts) {
  opts = opts || {};
  const ladder = opts.ladder || QUALITY_LADDER;
  const cfg = {
    budgetMs: opts.budgetMs || 1000 / 60,
    slowAt: opts.slowAt || 1.2,       /* smoothed frame time above budget*slowAt = missing frames */
    fastAt: opts.fastAt || 1.08,      /* ...below budget*fastAt = holding the display rate */
    cpuRoom: opts.cpuRoom || 0.55,    /* and CPU work below budget*cpuRoom = room to spare */
    downAfter: opts.downAfter || 2,   /* seconds over budget before stepping down */
    upAfter: opts.upAfter || 8,       /* seconds of headroom before trying a step up */
    probation: opts.probation || 4,   /* seconds a step up is watched */
    maxUpAfter: opts.maxUpAfter || 600,
    proven: opts.proven || 60,        /* seconds after which a step up counts as having held */
    warmup: opts.warmup == null ? 2 : opts.warmup, /* seconds ignored after start/resume */
  };
  const listeners = [];
  let rung = 0;
  let auto = opts.auto !== false;
  let ema = cfg.budgetMs, cpuEma = 0, display = cfg.budgetMs;
  let slowT = 0, fastT = 0, warm = cfg.warmup, probeT = 0, upAfter = cfg.upAfter, held = -1, floorT = 0; /* held: seconds since a step up not yet proven, -1 = none */
  let steps = 0, last = '';

  function startRung(start) {
    if (typeof start === 'number') return Math.max(0, Math.min(ladder.length - 1, start | 0));
    if (start === 'low') return ladder.length - 1;
    if (start === 'medium') return Math.min(ladder.length - 1, 2);
    return 0;
  }
  rung = startRung(opts.start);

  const q = {
    get level() { return ladder[rung].level; },
    get scale() { return ladder[rung].scale; },
    get rung() { return rung; },
    get rungs() { return ladder.length; },
    get auto() { return auto; },
    set auto(v) { auto = !!v; slowT = fastT = 0; },
    get frameMs() { return ema; },
    get cpuMs() { return cpuEma; },
    get budgetMs() { return Math.max(cfg.budgetMs, display); },
    get steps() { return steps; },
    get last() { return last; },
    onChange(fn) {
      listeners.push(fn);
      return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
    },
    /* pin a level (and optionally a scale); the nearest rung is used */
    set(level, scale) {
      auto = false;
      let best = 0, bd = 1e9;
      for (let i = 0; i < ladder.length; i++) {
        const d = Math.abs(ladder[i].level - level) * 10 + (scale == null ? i * 0.001 : Math.abs(ladder[i].scale - scale));
        if (d < bd) { bd = d; best = i; }
      }
      go(best, 'set');
    },
    setRung(i, why) { go(Math.max(0, Math.min(ladder.length - 1, i | 0)), why || 'set'); },
    /* forget timing history, e.g. after a loading screen or a teleport */
    settle(seconds) { warm = seconds == null ? cfg.warmup : seconds; slowT = fastT = 0; },
    sample,
  };

  function go(i, why) {
    if (i === rung) return;
    rung = i; steps++; last = why;
    slowT = fastT = 0;
    for (let k = 0; k < listeners.length; k++) { try { listeners[k](q, why); } catch (err) { if (typeof console !== 'undefined') console.error('[quality] listener failed', err); } }
  }

  function sample(frameMs, cpuMs) {
    if (!(frameMs > 0) || frameMs > 250) { warm = Math.max(warm, 0.5); return; }
    const dt = frameMs / 1000;
    /* the display's own frame interval: the fastest pace frames ever settle at */
    if (frameMs < display) display += (frameMs - display) * 0.2; else display += (frameMs - display) * 0.0005;
    const budget = Math.max(cfg.budgetMs, Math.min(display, 34));
    /* one long frame is a hitch, not a trend: it counts as a slow frame, no more */
    const f = Math.min(frameMs, budget * 2.5);
    const k = Math.min(1, f / 500);
    ema += (f - ema) * k;
    if (cpuMs >= 0) cpuEma += (Math.min(cpuMs, budget * 2.5) - cpuEma) * k;
    if (warm > 0) { warm -= dt; ema = f; return; }
    if (!auto) return;
    const slow = ema > budget * cfg.slowAt;
    const fast = ema < budget * cfg.fastAt && (!(cpuMs >= 0) || cpuEma < budget * cfg.cpuRoom);
    if (slow) { slowT += dt; fastT = 0; } else { slowT = Math.max(0, slowT - dt * 2); }
    /* Still "slow" at the bottom of the ladder: nothing we do changes the
       pace, so it is the display's (a 30 Hz panel, a phone in low-power
       mode). Accept it as the budget; the climb back up then starts. */
    if (slow && rung === ladder.length - 1) { floorT += dt; if (floorT > 3) { display = Math.max(display, Math.min(ema, 34)); floorT = 0; } } else floorT = 0;
    if (fast) fastT += dt; else if (!slow) fastT = Math.max(0, fastT - dt);
    if (probeT > 0) {
      probeT -= dt;
      /* the step up did not hold: undo it and wait twice as long next time */
      if (slowT > cfg.downAfter * 0.5) {
        probeT = 0; held = -1;
        upAfter = Math.min(cfg.maxUpAfter, upAfter * 2);
        if (rung < ladder.length - 1) go(rung + 1, 'probe-failed');
        return;
      }
    }
    if (held >= 0 && (held += dt) > cfg.proven) { held = -1; upAfter = Math.max(cfg.upAfter, upAfter / 2); }
    if (slowT > cfg.downAfter && rung < ladder.length - 1) {
      /* it survived probation but not for long: that is a failed step too */
      if (held >= 0) { held = -1; upAfter = Math.min(cfg.maxUpAfter, upAfter * 2); }
      go(rung + 1, 'slow'); return;
    }
    if (fastT > upAfter && rung > 0 && probeT <= 0) { probeT = cfg.probation; held = 0; go(rung - 1, 'headroom'); }
  }

  return q;
}

/* A starting rung from what the browser tells us about the device. */
export function guessStartRung(env) {
  env = env || {};
  const r = String(env.renderer || '').toLowerCase();
  if (/swiftshader|llvmpipe|software|basic render/.test(r)) return QUALITY_LADDER.length - 1;
  if (env.lowPower) return 3;
  const cores = env.cores || 8, mem = env.memory || 8;
  if (env.touch && (cores <= 4 || mem <= 3)) return 3;
  if (env.touch || cores <= 4 || mem <= 4) return 2;
  return 0;
}
