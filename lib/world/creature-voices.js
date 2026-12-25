/* Animal and bird voices, synthesised through the shared sound toolkit.
 *
 *   const voices = createCreatureVoices(sfx, () => clock);
 *   voices.say('moo', x, z);                  // spatialised, rate-limited
 *   voices.say('bark', x, z, { vol: 1.2, pitch: 1.1 });
 *   voices.step(x, z, weight);                // a hoof or paw hitting the ground
 *
 * Every call is cheap to make and safe to over-make: a call is dropped when
 * the same voice spoke too recently, when too many voices spoke in the last
 * moment, when the source is out of earshot, or when audio is off. A herd can
 * ask for twenty moos in one frame and the player hears one.
 */

const rand = (a, b) => a + Math.random() * (b - a);

/* name: [earshot in metres, loudness, seconds before the same voice may speak again] */
export const VOICES = {
  moo: [60, 0.5, 2.6],
  baa: [48, 0.4, 1.6],
  cluck: [26, 0.3, 0.7],
  squawk: [34, 0.42, 1.2],
  bark: [60, 0.5, 0.5],
  whine: [30, 0.3, 2],
  meow: [34, 0.36, 2.2],
  purr: [8, 0.3, 3],
  neigh: [70, 0.5, 3],
  snort: [30, 0.38, 0.9],
  howl: [170, 0.55, 5],
  growl: [42, 0.5, 1.4],
  roar: [150, 0.75, 4],
  croak: [34, 0.3, 0.35],
  song: [46, 0.22, 0.45],
  gull: [90, 0.3, 1.8],
  trumpet: [130, 0.6, 4],
  hiss: [18, 0.4, 1.6],
  honk: [40, 0.36, 1.1],
  yip: [44, 0.36, 1],
  groan: [44, 0.4, 3],
  bellow: [90, 0.6, 2.5],
  hoot: [80, 0.26, 4],
  plop: [28, 0.4, 0.12],
  splash: [40, 0.45, 0.25],
  flap: [22, 0.3, 0.2],
  hey: [30, 0.3, 1.5],
};

export function createCreatureVoices(sfx, now) {
  const last = {};
  for (const k in VOICES) last[k] = -99;
  let lastAny = -99;
  let recent = 0;
  let stepAt = -99;
  /* how often each voice was asked for and how often it was actually started (steps included) */
  const stats = { asked: 0, played: 0, steps: 0, by: {}, ask: {} };
  for (const k in VOICES) { stats.by[k] = 0; stats.ask[k] = 0; }
  const clock = now || (() => (typeof performance !== 'undefined' ? performance.now() / 1000 : 0));

  /* each voice is a few tones and noise bursts; v = loudness, pn = pan, k = pitch factor */
  const make = {
    moo(v, pn, k) {
      const f = rand(118, 138) * k, d = rand(0.9, 1.4);
      sfx.tone({ type: 'sawtooth', freq: f * 0.82, to: f, dur: d * 0.3, vol: v * 0.7, pan: pn, filter: 'lowpass', cutoff: 480, q: 3, attack: 0.08, release: 0.05 });
      sfx.tone({ type: 'sawtooth', freq: f, to: f * 0.78, dur: d, delay: d * 0.26, vol: v, pan: pn, filter: 'lowpass', cutoff: 620, q: 4, attack: 0.05, release: d * 0.45, vibrato: { rate: 5.5, depth: 3 } });
      sfx.tone({ type: 'triangle', freq: f * 2.02, to: f * 1.6, dur: d, delay: d * 0.26, vol: v * 0.3, pan: pn, attack: 0.08, release: d * 0.5 });
    },
    baa(v, pn, k) {
      const f = rand(380, 470) * k, d = rand(0.5, 0.85);
      sfx.tone({ type: 'sawtooth', freq: f, to: f * 0.9, dur: d, vol: v, pan: pn, filter: 'bandpass', cutoff: 1150, q: 1.6, attack: 0.03, release: d * 0.4, vibrato: { rate: 11, depth: f * 0.06 } });
    },
    cluck(v, pn, k) {
      const n = 1 + Math.floor(Math.random() * 3);
      for (let i = 0; i < n; i++) {
        const f = rand(460, 620) * k;
        sfx.tone({ type: 'triangle', freq: f, to: f * 0.62, dur: 0.055, delay: i * rand(0.13, 0.2), vol: v, pan: pn, attack: 0.004, release: 0.04 });
      }
    },
    squawk(v, pn, k) {
      const f = rand(820, 1050) * k;
      sfx.tone({ type: 'sawtooth', freq: f, to: f * 0.55, dur: 0.26, vol: v, pan: pn, filter: 'bandpass', cutoff: 1900, q: 2, attack: 0.01, release: 0.16, vibrato: { rate: 28, depth: 60 } });
      sfx.tone({ type: 'sawtooth', freq: f * 1.1, to: f * 0.7, dur: 0.16, delay: 0.3, vol: v * 0.8, pan: pn, filter: 'bandpass', cutoff: 1900, q: 2, attack: 0.01, release: 0.1, vibrato: { rate: 28, depth: 60 } });
    },
    bark(v, pn, k) {
      const n = Math.random() < 0.55 ? 2 : 1;
      for (let i = 0; i < n; i++) {
        const dl = i * rand(0.2, 0.28), f = rand(280, 360) * k;
        sfx.tone({ type: 'sawtooth', freq: f, to: f * 0.55, dur: 0.13, delay: dl, vol: v, pan: pn, filter: 'lowpass', cutoff: 1400, q: 2, attack: 0.006, release: 0.09 });
        sfx.noise({ dur: 0.1, delay: dl, vol: v * 0.55, pan: pn, filter: 'bandpass', freq: 800, q: 1.2, attack: 0.004, release: 0.07 });
      }
    },
    whine(v, pn, k) {
      const f = rand(700, 880) * k;
      sfx.tone({ type: 'triangle', freq: f, to: f * 1.25, dur: 0.35, vol: v, pan: pn, attack: 0.05, release: 0.2, vibrato: { rate: 7, depth: 14 } });
    },
    meow(v, pn, k) {
      const f = rand(520, 640) * k;
      sfx.tone({ type: 'sawtooth', freq: f, to: f * 1.45, dur: 0.2, vol: v * 0.8, pan: pn, filter: 'bandpass', cutoff: 1500, q: 2.4, attack: 0.03, release: 0.04 });
      sfx.tone({ type: 'sawtooth', freq: f * 1.45, to: f * 0.8, dur: 0.42, delay: 0.18, vol: v, pan: pn, filter: 'bandpass', cutoff: 1300, q: 2.4, attack: 0.02, release: 0.3, vibrato: { rate: 6, depth: 10 } });
    },
    purr(v, pn) {
      sfx.tone({ type: 'sawtooth', freq: 27, dur: 1.4, vol: v, pan: pn, filter: 'lowpass', cutoff: 180, q: 1, attack: 0.2, release: 0.5, vibrato: { rate: 24, depth: 5 } });
    },
    neigh(v, pn, k) {
      const f = rand(820, 980) * k, d = rand(0.9, 1.25);
      sfx.tone({ type: 'sawtooth', freq: f * 0.7, to: f, dur: 0.14, vol: v * 0.8, pan: pn, filter: 'bandpass', cutoff: 1500, q: 1.4, attack: 0.02, release: 0.03 });
      sfx.tone({ type: 'sawtooth', freq: f, to: f * 0.42, dur: d, delay: 0.12, vol: v, pan: pn, filter: 'bandpass', cutoff: 1300, q: 1.2, attack: 0.02, release: d * 0.5, vibrato: { rate: 12, depth: f * 0.09 } });
      sfx.noise({ dur: d * 0.7, delay: 0.2, vol: v * 0.25, pan: pn, filter: 'bandpass', freq: 2200, q: 0.8, attack: 0.1 });
    },
    snort(v, pn) {
      sfx.noise({ dur: 0.2, vol: v, pan: pn, filter: 'bandpass', freq: rand(380, 560), q: 0.9, attack: 0.01, release: 0.14 });
      sfx.tone({ type: 'sawtooth', freq: 70, to: 52, dur: 0.16, vol: v * 0.5, pan: pn, filter: 'lowpass', cutoff: 260, attack: 0.01 });
    },
    howl(v, pn, k) {
      const f = rand(330, 400) * k, d = rand(1.8, 2.6);
      sfx.tone({ type: 'triangle', freq: f * 0.72, to: f, dur: 0.5, vol: v * 0.8, pan: pn, attack: 0.15, release: 0.05, filter: 'lowpass', cutoff: 1300 });
      sfx.tone({ type: 'triangle', freq: f, to: f * 0.86, dur: d, delay: 0.46, vol: v, pan: pn, attack: 0.05, release: d * 0.55, filter: 'lowpass', cutoff: 1300, vibrato: { rate: 4.5, depth: 5 } });
      sfx.tone({ type: 'sine', freq: f * 2, to: f * 1.72, dur: d, delay: 0.46, vol: v * 0.22, pan: pn, attack: 0.1, release: d * 0.6 });
    },
    growl(v, pn, k) {
      const d = rand(0.6, 0.95);
      sfx.tone({ type: 'sawtooth', freq: 78 * k, to: 60 * k, dur: d, vol: v, pan: pn, filter: 'lowpass', cutoff: 340, q: 2, attack: 0.06, release: d * 0.4, vibrato: { rate: 27, depth: 9 } });
      sfx.noise({ dur: d, vol: v * 0.35, pan: pn, filter: 'lowpass', freq: 420, q: 0.8, attack: 0.08 });
    },
    roar(v, pn, k) {
      const d = rand(1.2, 1.7);
      sfx.noise({ dur: d, vol: v, pan: pn, filter: 'lowpass', freq: 520, to: 170, q: 1.4, attack: 0.12, release: d * 0.5 });
      sfx.tone({ type: 'sawtooth', freq: 98 * k, to: 58 * k, dur: d, vol: v * 0.9, pan: pn, filter: 'lowpass', cutoff: 420, q: 2, attack: 0.1, release: d * 0.5, vibrato: { rate: 23, depth: 12 } });
      sfx.tone({ type: 'sawtooth', freq: 196 * k, to: 110 * k, dur: d * 0.8, vol: v * 0.3, pan: pn, filter: 'bandpass', cutoff: 700, q: 1.5, attack: 0.1, vibrato: { rate: 23, depth: 18 } });
    },
    croak(v, pn, k) {
      const f = rand(150, 210) * k, n = 1 + Math.floor(Math.random() * 2);
      for (let i = 0; i < n; i++) {
        sfx.tone({ type: 'square', freq: f, to: f * 1.5, dur: 0.11, delay: i * 0.2, vol: v, pan: pn, filter: 'bandpass', cutoff: 620, q: 3, attack: 0.01, release: 0.05, vibrato: { rate: 42, depth: 26 } });
      }
    },
    /* birdsong: every call picks one of a few phrase shapes, so a flock is not one sound repeated */
    song(v, pn, k) {
      const base = rand(2300, 3900) * k, shape = Math.floor(Math.random() * 4), n = 2 + Math.floor(Math.random() * 4);
      for (let i = 0; i < n; i++) {
        const dl = i * (shape === 1 ? 0.055 : rand(0.09, 0.15));
        const f = shape === 2 ? base * (i % 2 ? 1.28 : 1) : shape === 3 ? base * (1 + i * 0.09) : base * rand(0.9, 1.15);
        sfx.tone({ type: 'sine', freq: f, to: f * (shape === 0 ? rand(1.15, 1.5) : shape === 1 ? 1.03 : rand(0.75, 0.95)), dur: shape === 1 ? 0.04 : rand(0.06, 0.12), delay: dl, vol: v, pan: pn, attack: 0.008, release: 0.04 });
      }
    },
    gull(v, pn, k) {
      const f = rand(900, 1150) * k, n = 2 + Math.floor(Math.random() * 3);
      for (let i = 0; i < n; i++) {
        const dl = i * rand(0.3, 0.42);
        sfx.tone({ type: 'sawtooth', freq: f, to: f * 1.4, dur: 0.1, delay: dl, vol: v * 0.8, pan: pn, filter: 'bandpass', cutoff: 2000, q: 3, attack: 0.02, release: 0.02 });
        sfx.tone({ type: 'sawtooth', freq: f * 1.4, to: f * 0.85, dur: 0.22, delay: dl + 0.09, vol: v, pan: pn, filter: 'bandpass', cutoff: 1800, q: 3, attack: 0.01, release: 0.15 });
      }
    },
    trumpet(v, pn, k) {
      const f = rand(420, 500) * k;
      sfx.tone({ type: 'sawtooth', freq: f * 0.7, to: f * 1.35, dur: 0.3, vol: v * 0.8, pan: pn, filter: 'bandpass', cutoff: 1000, q: 1, attack: 0.04, release: 0.03, vibrato: { rate: 21, depth: 30 } });
      sfx.tone({ type: 'sawtooth', freq: f * 1.35, to: f, dur: 0.8, delay: 0.27, vol: v, pan: pn, filter: 'bandpass', cutoff: 1100, q: 1, attack: 0.02, release: 0.5, vibrato: { rate: 21, depth: 36 } });
      sfx.noise({ dur: 0.9, delay: 0.1, vol: v * 0.3, pan: pn, filter: 'bandpass', freq: 1700, q: 0.8, attack: 0.1 });
    },
    hiss(v, pn) {
      sfx.noise({ dur: rand(0.5, 0.8), vol: v, pan: pn, filter: 'highpass', freq: 3600, q: 0.7, attack: 0.08, release: 0.3 });
    },
    honk(v, pn, k) {
      const f = rand(270, 330) * k;
      for (let i = 0; i < 2; i++) sfx.tone({ type: 'sawtooth', freq: f, to: f * 0.88, dur: 0.24, delay: i * 0.3, vol: v, pan: pn, filter: 'bandpass', cutoff: 900, q: 1.6, attack: 0.02, release: 0.12, vibrato: { rate: 33, depth: 36 } });
    },
    yip(v, pn, k) {
      const f = rand(1500, 1900) * k;
      for (let i = 0; i < 3; i++) sfx.tone({ type: 'triangle', freq: f, to: f * 1.3, dur: 0.06, delay: i * 0.11, vol: v, pan: pn, attack: 0.005, release: 0.03 });
    },
    groan(v, pn, k) {
      const f = rand(150, 180) * k;
      sfx.tone({ type: 'sawtooth', freq: f, to: f * 0.7, dur: 1.1, vol: v, pan: pn, filter: 'lowpass', cutoff: 700, q: 3, attack: 0.1, release: 0.5, vibrato: { rate: 15, depth: 12 } });
    },
    bellow(v, pn, k) {
      const f = rand(88, 104) * k;
      sfx.tone({ type: 'sawtooth', freq: f, to: f * 1.22, dur: 0.35, vol: v * 0.8, pan: pn, filter: 'lowpass', cutoff: 520, q: 3, attack: 0.06, release: 0.04 });
      sfx.tone({ type: 'sawtooth', freq: f * 1.22, to: f * 0.72, dur: 0.9, delay: 0.32, vol: v, pan: pn, filter: 'lowpass', cutoff: 560, q: 3, attack: 0.03, release: 0.5, vibrato: { rate: 19, depth: 7 } });
      sfx.noise({ dur: 0.8, delay: 0.2, vol: v * 0.3, pan: pn, filter: 'lowpass', freq: 380, attack: 0.1 });
    },
    hoot(v, pn, k) {
      const f = rand(310, 360) * k;
      sfx.tone({ type: 'sine', freq: f, dur: 0.22, vol: v, pan: pn, attack: 0.04, release: 0.1 });
      sfx.tone({ type: 'sine', freq: f, to: f * 0.94, dur: 0.6, delay: 0.42, vol: v, pan: pn, attack: 0.05, release: 0.35, vibrato: { rate: 6, depth: 3 } });
    },
    plop(v, pn) {
      sfx.tone({ type: 'sine', freq: rand(380, 480), to: 110, dur: 0.13, vol: v, pan: pn, attack: 0.004, release: 0.1 });
      sfx.noise({ dur: 0.09, vol: v * 0.5, pan: pn, filter: 'lowpass', freq: 1100, attack: 0.004 });
    },
    splash(v, pn) {
      sfx.noise({ dur: 0.38, vol: v, pan: pn, filter: 'bandpass', freq: 1700, to: 520, q: 0.8, attack: 0.01, release: 0.28 });
    },
    flap(v, pn) {
      for (let i = 0; i < 3; i++) sfx.noise({ dur: 0.06, delay: i * 0.085, vol: v, pan: pn, filter: 'bandpass', freq: 900, q: 0.9, attack: 0.01, release: 0.04 });
    },
    hey(v, pn, k) {
      const f = rand(170, 240) * k;
      sfx.tone({ type: 'sawtooth', freq: f * 1.25, to: f, dur: 0.22, vol: v, pan: pn, filter: 'bandpass', cutoff: 900, q: 1.2, attack: 0.02, release: 0.14 });
    },
  };

  /* Returns true when the sound was actually started. opts: { vol, pitch, force } */
  function say(name, x, z, opts) {
    const d = VOICES[name];
    if (!d) return false;
    stats.asked++;
    stats.ask[name]++;
    const t = clock();
    const force = opts && opts.force;
    if (t - last[name] < d[2] && !force) return false;
    /* never more than a few voices inside any half second, whatever asks */
    if (t - lastAny > 0.5) recent = 0;
    if (recent >= 3 && !force) return false;
    const s = sfx.at(x, z, d[0], d[1] * ((opts && opts.vol) || 1));
    if (!s) return false;
    if (!sfx.audio()) return false;
    last[name] = t;
    stats.played++;
    stats.by[name]++;
    if (recent === 0) lastAny = t;
    recent++;
    try {
      make[name](s.vol, s.pan, (opts && opts.pitch) || 1);
    } catch (_) {
      return false;
    }
    return true;
  }

  /* one footfall: a soft thud whose weight sets how deep and loud it is */
  function step(x, z, weight) {
    const t = clock();
    if (t - stepAt < 0.07) return false;
    const s = sfx.at(x, z, 12 + weight * 22, 0.1 + weight * 0.32);
    if (!s || !sfx.audio()) return false;
    stepAt = t;
    stats.steps++;
    sfx.noise({ dur: 0.07 + weight * 0.05, vol: s.vol, pan: s.pan, filter: 'lowpass', freq: 240 - weight * 120, q: 1.2, attack: 0.004, release: 0.05 });
    return true;
  }

  return { say, step, stats, names: Object.keys(VOICES) };
}
