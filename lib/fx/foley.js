/* Foley: the sounds the player's own body and actions make.
 *
 * Every sound is a couple of short voices on the shared synth (lib/fx/sfx.js),
 * so mute, the voice budget and the master limiter all apply. Nothing here
 * keeps nodes alive: a sound is fired and forgotten.
 *
 *   const foley = createFoley(sfx);
 *   foley.step('snow', speedK, foot);   // 'grass' | 'sand' | 'snow' | 'savanna' |
 *                                       // 'dirt' | 'stone' | 'wood' | 'water'
 *   foley.jump(kind); foley.land(kind, impact); foley.swim(); foley.splash(power);
 *   foley.whoosh(power); foley.impact(power, kill); foley.hurt(power);
 *   foley.eat(); foley.pickup(); foley.chest(); foley.heartbeat(k);
 *   foley.gun(power); foley.thunder(power); foley.ding(up); foley.horn();
 *   foley.hoof(k); foley.skid(k); foley.bump(k); foley.respawn(); foley.death();
 *
 * Levels are deliberately low: this is the bed under the game, not the lead.
 */
const r = (a, b) => a + Math.random() * (b - a);

export function createFoley(sfx) {
  /* filtered noise loses most of its energy in the filter, so it needs more
     gain than a tone to sit at the same loudness */
  const N = 3.2;
  let level = 1;
  const tone = (o) => sfx.tone(o);
  const noise = (o) => sfx.noise(o);

  function step(kind, speedK, foot) {
    const k = Math.max(0.4, Math.min(1.7, speedK || 1));
    const pan = foot === 1 ? 0.16 : -0.16;
    const v = (0.042 + 0.03 * k) * level;
    switch (kind) {
      case 'sand':
        noise({ dur: 0.14, vol: v * N * 0.8, pan, filter: 'lowpass', freq: r(1500, 2100), to: 520, q: 0.5, attack: 0.014 });
        break;
      case 'snow':
        /* a dry crunch, then the squeak of packed snow */
        noise({ dur: 0.1, vol: v * N * 0.9, pan, filter: 'bandpass', freq: r(1900, 2500), to: r(900, 1200), q: 2.4, attack: 0.003 });
        noise({ dur: 0.07, delay: 0.05, vol: v * N * 0.5, pan, filter: 'bandpass', freq: r(3000, 3800), to: 2200, q: 3, attack: 0.005 });
        tone({ freq: r(70, 84), to: 50, dur: 0.06, vol: v * 0.7, pan, attack: 0.003 });
        break;
      case 'wood':
        /* a hollow knock on the bridge deck */
        tone({ freq: r(150, 190), to: r(92, 108), dur: 0.1, vol: v * 1.9, pan, type: 'triangle', attack: 0.002 });
        tone({ freq: r(310, 380), to: 220, dur: 0.045, vol: v * 0.7, pan, type: 'sine', attack: 0.001 });
        noise({ dur: 0.03, vol: v * N * 0.5, pan, filter: 'bandpass', freq: r(1500, 2300), q: 1.4, attack: 0.001 });
        break;
      case 'stone':
        noise({ dur: 0.035, vol: v * N * 0.75, pan, filter: 'bandpass', freq: r(2300, 3300), q: 1.8, attack: 0.001 });
        tone({ freq: r(118, 140), to: 82, dur: 0.05, vol: v * 1.3, pan, attack: 0.002 });
        break;
      case 'dirt':
        tone({ freq: r(84, 100), to: 56, dur: 0.075, vol: v * 1.5, pan, attack: 0.003 });
        noise({ dur: 0.07, vol: v * N * 0.55, pan, filter: 'bandpass', freq: r(1000, 1500), to: 650, q: 0.8, attack: 0.004 });
        break;
      case 'savanna':
        /* dry grass: brighter and more brittle than a meadow */
        noise({ dur: 0.085, vol: v * N * 0.8, pan, filter: 'bandpass', freq: r(1500, 2200), to: r(800, 1000), q: 1.3, attack: 0.003 });
        tone({ freq: r(80, 94), to: 56, dur: 0.06, vol: v * 0.9, pan, attack: 0.003 });
        break;
      case 'water':
        noise({ dur: 0.22, vol: v * N * 0.9, pan, filter: 'bandpass', freq: r(900, 1400), to: r(320, 480), q: 1.1, attack: 0.012 });
        tone({ freq: r(260, 330), to: 520, dur: 0.07, delay: 0.03, vol: v * 0.5, pan, attack: 0.01 });
        break;
      default:
        /* meadow grass: a soft swish over a padded thump */
        noise({ dur: 0.09, vol: v * N * 0.75, pan, filter: 'bandpass', freq: r(700, 1100), to: r(380, 520), q: 0.9, attack: 0.005 });
        tone({ freq: r(76, 92), to: 54, dur: 0.07, vol: v * 1.2, pan, attack: 0.003 });
    }
  }

  function jump(kind) {
    const v = 0.05 * level;
    noise({ dur: 0.13, vol: v * N * 0.6, filter: 'bandpass', freq: 520, to: 1500, q: 0.8, attack: 0.02 });
    if (kind === 'water') noise({ dur: 0.2, vol: v * N * 0.8, filter: 'bandpass', freq: 1100, to: 420, q: 1, attack: 0.01 });
    else step(kind, 1.2, 1);
  }

  function land(kind, impact) {
    const k = Math.max(0.3, Math.min(2.4, (impact || 7) / 7));
    const v = (0.05 + 0.05 * k) * level;
    if (kind === 'water') {
      splash(k);
      return;
    }
    /* the body's weight, then the surface answering */
    tone({ freq: 96 + 14 * k, to: 44, dur: 0.14 + 0.04 * k, vol: v * 1.7, attack: 0.002 });
    step(kind, 1.5, 1);
    step(kind, 1.3, 2);
    if (k > 1.5) noise({ dur: 0.2, vol: v * N * 0.6, filter: 'lowpass', freq: 500, q: 0.6, attack: 0.002 });
  }

  function swim() {
    const v = 0.09 * level;
    noise({ dur: 0.34, vol: v * N, pan: r(-0.3, 0.3), filter: 'bandpass', freq: r(650, 900), to: r(260, 360), q: 0.9, attack: 0.07 });
    noise({ dur: 0.12, delay: 0.16, vol: v * N * 0.4, pan: r(-0.3, 0.3), filter: 'bandpass', freq: r(1800, 2400), to: 1100, q: 1.6, attack: 0.02 });
  }

  function splash(power) {
    const k = Math.max(0.3, Math.min(2.5, power == null ? 1 : power));
    const v = (0.052 + 0.03 * k) * level;
    noise({ dur: 0.42, vol: v * N, filter: 'bandpass', freq: 1500, to: 380, q: 0.7, attack: 0.006 });
    noise({ dur: 0.25, delay: 0.05, vol: v * N * 0.5, filter: 'highpass', freq: 2600, q: 0.6, attack: 0.02 });
    tone({ freq: 150, to: 62, dur: 0.16, vol: v * 1.2, attack: 0.003 });
  }

  /* an arm or a blade cutting the air */
  function whoosh(power) {
    const p = power == null ? 1 : power;
    const v = 0.09 * level * (0.8 + 0.3 * p);
    noise({ dur: 0.15, vol: v * N, pan: 0.15, filter: 'bandpass', freq: p > 1.2 ? 900 : 500, to: p > 1.2 ? 3200 : 1700, q: p > 1.2 ? 2.2 : 1.2, attack: 0.03, release: 0.06 });
  }

  /* a blow landing: flesh thud, with a sharper crack when it finishes the job */
  function impact(power, kill) {
    const p = Math.max(0.5, Math.min(2, power == null ? 1 : power));
    const v = 0.09 * level * (0.8 + 0.25 * p);
    tone({ freq: 150, to: 52, dur: 0.11, vol: v * 1.5, attack: 0.001 });
    noise({ dur: 0.06, vol: v * N * 0.7, filter: 'lowpass', freq: 1300, to: 500, q: 0.7, attack: 0.001 });
    if (kill) {
      noise({ dur: 0.09, delay: 0.02, vol: v * N * 0.6, filter: 'bandpass', freq: 2200, to: 900, q: 1.2, attack: 0.001 });
      tone({ freq: 90, to: 38, dur: 0.22, delay: 0.03, vol: v * 1.3, attack: 0.004 });
    }
  }

  function hurt(power) {
    const p = Math.max(0.4, Math.min(2, power == null ? 1 : power));
    const v = 0.1 * level * (0.7 + 0.3 * p);
    tone({ freq: 120, to: 45, dur: 0.2, vol: v * 1.6, attack: 0.002 });
    noise({ dur: 0.1, vol: v * N * 0.6, filter: 'lowpass', freq: 900, to: 300, q: 0.8, attack: 0.001 });
    tone({ freq: 310, to: 170, dur: 0.16, delay: 0.02, vol: v * 0.5, type: 'triangle', attack: 0.01 });
  }

  /* lub-dub; k rises as health falls */
  function heartbeat(k) {
    const v = (0.042 + 0.036 * (k || 0)) * level;
    tone({ freq: 58, to: 40, dur: 0.11, vol: v * 1.9, attack: 0.006 });
    tone({ freq: 66, to: 44, dur: 0.1, delay: 0.17, vol: v * 1.4, attack: 0.006 });
  }

  function eat() {
    const v = 0.06 * level;
    for (let i = 0; i < 3; i++) {
      noise({ dur: 0.06, delay: i * 0.13 + r(0, 0.02), vol: v * N * 0.7, filter: 'bandpass', freq: r(1300, 2100), to: r(600, 800), q: 1.8, attack: 0.002 });
      tone({ freq: r(150, 190), to: 100, dur: 0.05, delay: i * 0.13, vol: v * 0.8, attack: 0.002 });
    }
  }

  function pickup() {
    const v = 0.055 * level;
    tone({ freq: 520, to: 780, dur: 0.07, vol: v, type: 'triangle', attack: 0.004 });
    tone({ freq: 780, to: 1040, dur: 0.09, delay: 0.055, vol: v * 0.8, type: 'triangle', attack: 0.004 });
    noise({ dur: 0.05, vol: v * N * 0.3, filter: 'bandpass', freq: 2400, q: 1.5, attack: 0.002 });
  }

  /* the lid creaks open, the latch knocks, the loot glitters */
  function chest() {
    const v = 0.06 * level;
    tone({ freq: 96, to: 168, dur: 0.3, vol: v * 0.9, type: 'sawtooth', filter: 'lowpass', cutoff: 700, q: 3, attack: 0.03, vibrato: { rate: 19, depth: 9 } });
    tone({ freq: 132, to: 88, dur: 0.07, delay: 0.3, vol: v * 1.6, type: 'triangle', attack: 0.002 });
    [1047, 1319, 1568, 2093].forEach((f, i) => tone({ freq: f, dur: 0.16, delay: 0.36 + i * 0.07, vol: v * 0.55, type: 'sine', attack: 0.004 }));
  }

  /* a shot: crack, body and a short tail (replaces a per-shot noise buffer) */
  function gun(power) {
    const p = Math.max(0.3, Math.min(2.2, power == null ? 1 : power));
    const v = level * (0.5 + 0.5 * Math.min(1, p));
    noise({ dur: 0.16, vol: Math.min(1, 0.5 * v * (0.8 + 0.3 * p)), filter: 'lowpass', freq: 2400, to: 500, q: 0.6, attack: 0.001, release: 0.14 });
    noise({ dur: 0.04, vol: 0.3 * v, filter: 'highpass', freq: 2800, q: 0.7, attack: 0.001 });
    tone({ freq: 150, to: 38, dur: 0.16, vol: Math.min(1, 0.4 * v * (0.8 + 0.25 * p)), type: 'triangle', attack: 0.001 });
    noise({ dur: 0.35, delay: 0.05, vol: 0.09 * v * p, filter: 'lowpass', freq: 700, to: 200, q: 0.5, attack: 0.03 });
  }

  /* a strike in the distance: crack, then rolling claps that fade */
  function thunder(power) {
    const p = Math.max(0.2, Math.min(1, power == null ? 1 : power));
    const v = level * p;
    if (p > 0.6) noise({ dur: 0.22, vol: 0.4 * v, filter: 'bandpass', freq: 1700, to: 380, q: 0.6, attack: 0.002 });
    for (let i = 0; i < 4; i++) {
      noise({ dur: r(0.5, 0.9), delay: i * r(0.22, 0.38), vol: Math.min(1, 0.85 * v * (1 - i * 0.2)), filter: 'lowpass', freq: r(150, 260), to: 70, q: 0.7, attack: 0.05, rate: r(0.5, 0.8) });
    }
    tone({ freq: 55, to: 26, dur: 1.5, vol: 0.14 * v, attack: 0.04 });
  }

  function ding(up) {
    tone({ freq: up ? 620 : 480, to: up ? 980 : 360, dur: 0.26, vol: 0.14 * level, attack: 0.02, release: 0.1 });
  }

  function horn() {
    const v = 0.07 * level;
    tone({ freq: 392, dur: 0.19, vol: v, type: 'square', filter: 'lowpass', cutoff: 1800, attack: 0.012, release: 0.02 });
    tone({ freq: 494, dur: 0.19, vol: v * 0.6, type: 'square', filter: 'lowpass', cutoff: 1800, attack: 0.012, release: 0.02 });
    tone({ freq: 330, dur: 0.22, delay: 0.18, vol: v, type: 'square', filter: 'lowpass', cutoff: 1800, attack: 0.008, release: 0.07 });
    tone({ freq: 415, dur: 0.22, delay: 0.18, vol: v * 0.6, type: 'square', filter: 'lowpass', cutoff: 1800, attack: 0.008, release: 0.07 });
  }

  /* a hoof on the ground under the rider */
  function hoof(k) {
    const v = (0.04 + 0.03 * Math.min(1.5, k || 1)) * level;
    tone({ freq: r(105, 125), to: 60, dur: 0.07, vol: v * 1.6, pan: r(-0.2, 0.2), attack: 0.002 });
    noise({ dur: 0.04, vol: v * N * 0.5, pan: r(-0.2, 0.2), filter: 'bandpass', freq: r(900, 1400), q: 1.2, attack: 0.001 });
  }

  /* tyres letting go under a hard brake */
  function skid(k) {
    const v = 0.085 * level * Math.max(0.3, Math.min(1.4, k || 1));
    noise({ dur: 0.28, vol: v * N, filter: 'bandpass', freq: r(1700, 2100), to: 1300, q: 5, attack: 0.03 });
  }

  /* metal meeting something solid */
  function bump(k) {
    const v = 0.1 * level * Math.max(0.3, Math.min(1.5, k || 1));
    tone({ freq: 110, to: 42, dur: 0.18, vol: v * 1.6, attack: 0.001 });
    noise({ dur: 0.12, vol: v * N * 0.7, filter: 'bandpass', freq: 1500, to: 500, q: 0.8, attack: 0.001 });
  }

  function respawn() {
    const v = 0.06 * level;
    [392, 494, 587].forEach((f, i) => tone({ freq: f, dur: 0.22, delay: i * 0.09, vol: v, type: 'triangle', attack: 0.01 }));
  }

  function death() {
    const v = 0.1 * level;
    tone({ freq: 196, to: 82, dur: 0.7, vol: v, type: 'triangle', attack: 0.01 });
    tone({ freq: 98, to: 41, dur: 0.9, vol: v * 1.3, attack: 0.02 });
  }

  return {
    step, jump, land, swim, splash, whoosh, impact, hurt, heartbeat, eat, pickup, chest,
    gun, thunder, ding, horn, hoof, skid, bump, respawn, death,
    setLevel(l) {
      level = Math.max(0, Math.min(2, Number(l) || 0));
    },
  };
}
