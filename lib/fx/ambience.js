/* Ambience: the bed of sound under the world.
 *
 * A handful of long-lived nodes built once, then steered with slow gain
 * automation a few times a second: wind (gustier in a storm), surf near the
 * coast, river babble, rain, night crickets and the engine of the car you
 * drive. Gusts, waves, babble and cricket trills are made by LFO oscillators
 * wired into gains and filters, so they cost nothing per frame. Sparse
 * one-shots (birdsong by day, an owl at night, gulls on the shore) ride on
 * the shared synth and its voice budget.
 *
 *   const amb = createAmbience(sfx);
 *   amb.update(dt, env);   // every frame; does real work ~6 times a second
 *
 *   env = { day (0..1 daylight), night (bool), storm (0..1), rain (0..1),
 *           surf (0..1 nearness to a shore), river (0..1 nearness to a river
 *           or lake), biome ('desert'|'snow'|'savanna'|null), indoors (bool),
 *           cave (0..1 deep in one: the world outside falls silent, water drips),
 *           high (0..1 up a mountain: more wind), swim (0..1), rush (0..1 air rushing past: sprint, drive, fall),
 *           engine (0..1 throttle/speed, -1 when not driving), active (bool) }
 *
 * Everything goes through one 'amb' bus into the master gain, so mute and the
 * limiter apply. The whole bed sits far below the game's one-shots.
 */
const r = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function createAmbience(sfx) {
  let G = null; /* the node graph, built on first use */
  let failed = false;
  let tick = 0;
  let birdT = 3;
  let owlT = 20;
  let gullT = 12;
  let dripT = 1;
  const last = {}; /* last value sent to each automated param */
  const levels = { wind: 0, surf: 0, river: 0, rain: 0, crickets: 0, engine: 0 };

  function lfo(AC, freq, depth, param, t0) {
    const o = AC.createOscillator();
    const g = AC.createGain();
    o.type = 'sine';
    o.frequency.value = freq;
    g.gain.value = depth;
    o.connect(g);
    g.connect(param);
    o.start(t0);
    return g;
  }
  function band(AC, type, freq, q) {
    const f = AC.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    return f;
  }
  function loop(AC, rate, t0) {
    const s = AC.createBufferSource();
    s.buffer = sfx.sharedNoise(AC);
    s.loop = true;
    s.playbackRate.value = rate;
    s.start(t0, Math.random());
    return s;
  }

  function build(a) {
    const AC = a.AC;
    const t0 = AC.currentTime;
    const bus = sfx.bus('amb', 1);
    if (!bus) return null;
    const g = { AC, bus, nodes: 0 };
    const gain = (v) => {
      const n = AC.createGain();
      n.gain.value = v;
      return n;
    };
    const srcA = loop(AC, 1, t0);
    const srcB = loop(AC, 0.83, t0);

    /* wind: a body and a thin whistle; two slow LFOs make uneven gusts */
    g.windF = band(AC, 'bandpass', 480, 0.7);
    g.windMod = gain(1); /* gust shape, 1 +- depth */
    g.wind = gain(0);
    srcA.connect(g.windF);
    g.windF.connect(g.windMod);
    g.windMod.connect(g.wind);
    g.wind.connect(bus);
    g.gustA = lfo(AC, 0.11, 0.25, g.windMod.gain, t0);
    g.gustB = lfo(AC, 0.29, 0.15, g.windMod.gain, t0);
    lfo(AC, 0.07, 140, g.windF.frequency, t0);
    g.whistleF = band(AC, 'bandpass', 1500, 5);
    g.whistle = gain(0);
    srcB.connect(g.whistleF);
    g.whistleF.connect(g.whistle);
    g.whistle.connect(g.windMod);
    lfo(AC, 0.17, 380, g.whistleF.frequency, t0);

    /* surf: low wash that swells and drains like waves on a beach */
    g.surfF = band(AC, 'lowpass', 620, 0.4);
    g.surfMod = gain(0.6);
    g.surf = gain(0);
    srcB.connect(g.surfF);
    g.surfF.connect(g.surfMod);
    g.surfMod.connect(g.surf);
    g.surf.connect(bus);
    lfo(AC, 0.13, 0.28, g.surfMod.gain, t0);
    lfo(AC, 0.21, 0.12, g.surfMod.gain, t0);
    lfo(AC, 0.13, 260, g.surfF.frequency, t0);

    /* river: two narrow bands whose centres wobble quickly = babble */
    g.river = gain(0);
    const rv1 = band(AC, 'bandpass', 1500, 2.2);
    const rv2 = band(AC, 'bandpass', 2500, 3.2);
    srcA.connect(rv1);
    srcB.connect(rv2);
    rv1.connect(g.river);
    rv2.connect(g.river);
    g.river.connect(bus);
    lfo(AC, 3.3, 380, rv1.frequency, t0);
    lfo(AC, 5.1, 520, rv2.frequency, t0);
    lfo(AC, 0.9, 200, rv1.frequency, t0);

    /* rain: bright hiss; indoors it loses its top */
    const rnH = band(AC, 'highpass', 1700, 0.5);
    g.rainL = band(AC, 'lowpass', 7500, 0.5);
    g.rain = gain(0);
    srcA.connect(rnH);
    rnH.connect(g.rainL);
    g.rainL.connect(g.rain);
    g.rain.connect(bus);

    /* crickets: two detuned tones, trilled at 31 Hz, in pulses of ~2 a second */
    g.crickets = gain(0);
    const trill = gain(0.5);
    const pulse = gain(0.5);
    [4250, 4630].forEach((f, i) => {
      const o = AC.createOscillator();
      o.type = 'sine';
      o.frequency.value = f;
      const og = gain(i ? 0.6 : 1);
      o.connect(og);
      og.connect(trill);
      o.start(t0);
    });
    trill.connect(pulse);
    pulse.connect(g.crickets);
    g.crickets.connect(bus);
    lfo(AC, 31, 0.5, trill.gain, t0);
    lfo(AC, 2.1, 0.5, pulse.gain, t0);

    /* engine: saw + sub through a low-pass that opens with the revs */
    g.engine = gain(0);
    g.engF = band(AC, 'lowpass', 300, 1.2);
    g.engA = AC.createOscillator();
    g.engA.type = 'sawtooth';
    g.engA.frequency.value = 52;
    g.engB = AC.createOscillator();
    g.engB.type = 'square';
    g.engB.frequency.value = 26;
    const eb = gain(0.5);
    g.engA.connect(g.engF);
    g.engB.connect(eb);
    eb.connect(g.engF);
    const engMod = gain(1); /* a little lumpiness, relative to the level */
    g.engF.connect(engMod);
    engMod.connect(g.engine);
    g.engine.connect(bus);
    g.engA.start(t0);
    g.engB.start(t0);
    lfo(AC, 13, 0.12, engMod.gain, t0);
    return g;
  }

  /* glide a param to a new value, but only when it really changed */
  function set(key, param, value, tc) {
    const prev = last[key];
    if (prev != null && Math.abs(prev - value) < Math.max(0.0008, Math.abs(prev) * 0.03)) return;
    last[key] = value;
    try {
      param.setTargetAtTime(value, G.AC.currentTime, tc || 0.7);
    } catch (_) {}
  }

  /* ---- sparse one-shots ---- */
  function bird() {
    const pan = r(-0.8, 0.8);
    const vol = r(0.022, 0.05);
    const kind = Math.random();
    const dest = G.bus;
    if (kind < 0.4) {
      /* tweet-tweet: short upward chirps */
      const f = r(2600, 3900);
      const n = 2 + ((Math.random() * 3) | 0);
      for (let i = 0; i < n; i++) sfx.tone({ freq: f * r(0.96, 1.04), to: f * r(1.18, 1.4), dur: 0.07, delay: i * r(0.1, 0.14), vol, pan, dest, attack: 0.008 });
    } else if (kind < 0.7) {
      /* a warbled phrase */
      const f = r(2100, 3000);
      sfx.tone({ freq: f, to: f * 0.85, dur: r(0.28, 0.45), vol, pan, dest, attack: 0.02, vibrato: { rate: r(18, 26), depth: f * 0.07 } });
    } else if (kind < 0.88) {
      /* two falling notes, far off */
      const f = r(1500, 1900);
      sfx.tone({ freq: f, to: f * 0.92, dur: 0.2, vol: vol * 0.9, pan, dest, attack: 0.02 });
      sfx.tone({ freq: f * 0.8, to: f * 0.74, dur: 0.26, delay: 0.26, vol: vol * 0.9, pan, dest, attack: 0.02 });
    } else {
      /* a dove: soft and low */
      for (let i = 0; i < 3; i++) sfx.tone({ freq: 470, to: 430, dur: i === 1 ? 0.34 : 0.18, delay: i * 0.3, vol: vol * 1.2, pan, dest, attack: 0.05, release: 0.1 });
    }
  }
  function owl() {
    const pan = r(-0.7, 0.7);
    const dest = G.bus;
    const v = r(0.035, 0.055);
    sfx.tone({ freq: 370, to: 340, dur: 0.22, vol: v, pan, dest, attack: 0.05, release: 0.1 });
    sfx.tone({ freq: 345, to: 300, dur: 0.5, delay: 0.34, vol: v, pan, dest, attack: 0.06, release: 0.25 });
  }
  function gull() {
    const pan = r(-0.8, 0.8);
    const dest = G.bus;
    const v = r(0.02, 0.04);
    const n = 2 + ((Math.random() * 2) | 0);
    for (let i = 0; i < n; i++) sfx.tone({ freq: r(1500, 1750), to: r(950, 1100), dur: 0.26, delay: i * 0.34, vol: v, pan, dest, type: 'triangle', attack: 0.03, vibrato: { rate: 30, depth: 60 } });
  }

  function update(dt, env) {
    if (failed) return;
    const a = sfx.audio(); /* null while muted or before the first input */
    if (!a) return;
    if (!G || G.AC !== a.AC) {
      try {
        G = build(a);
      } catch (_) {
        G = null;
      }
      if (!G) {
        failed = true;
        return;
      }
    }
    tick -= dt;
    birdT -= dt;
    owlT -= dt;
    gullT -= dt;
    dripT -= dt;
    if (tick > 0) return;
    tick = 0.16;
    const on = env.active === false ? 0 : 1;
    const cave = clamp(env.cave || 0, 0, 1), out = 1 - cave * 0.92;
    const storm = clamp(env.storm || 0, 0, 1);
    const rain = clamp(env.rain == null ? storm : env.rain, 0, 1);
    const day = clamp(env.day == null ? 1 : env.day, 0, 1);
    const inside = env.indoors ? 1 : 0;
    const swim = clamp(env.swim || 0, 0, 1);
    const rush = clamp(env.rush || 0, 0, 1);
    const open = env.biome === 'desert' || env.biome === 'snow' ? 1 : env.biome === 'savanna' ? 0.6 : 0.3;

    const wind = on * (0.085 + 0.05 * open + 0.17 * storm + 0.14 * rush + 0.1 * clamp(env.high || 0, 0, 1)) * (inside ? 0.35 : 1) * out;
    const surf = on * 0.38 * clamp(env.surf || 0, 0, 1) * (inside ? 0.3 : 1) * out;
    const river = on * 0.16 * Math.max(clamp(env.river || 0, 0, 1), swim * 0.5) * (inside ? 0.2 : 1) * out;
    const rainG = on * 0.09 * rain * (inside ? 0.5 : 1) * out;
    const crickets = on * 0.034 * (1 - day) * (1 - storm * 0.85) * (env.biome === 'snow' ? 0.15 : 1) * (inside ? 0.25 : 1) * (1 - swim * 0.7) * out;
    levels.wind = wind;
    levels.surf = surf;
    levels.river = river;
    levels.rain = rainG;
    levels.crickets = crickets;

    set('wind', G.wind.gain, wind, 0.9);
    set('whistle', G.whistle.gain, 0.12 + 0.5 * storm + 0.25 * rush, 1.2);
    set('gustA', G.gustA.gain, 0.22 + 0.4 * storm, 1.5);
    set('gustB', G.gustB.gain, 0.12 + 0.3 * storm, 1.5);
    set('windF', G.windF.frequency, 430 + 330 * storm + 500 * rush, 0.8);
    set('surf', G.surf.gain, surf, 1.1);
    set('river', G.river.gain, river, 0.8);
    set('rain', G.rain.gain, rainG, 1.2);
    set('rainL', G.rainL.frequency, inside ? 1400 : 7500, 0.5);
    set('crickets', G.crickets.gain, crickets, 2);

    const eng = env.engine == null ? -1 : env.engine;
    const engG = on && eng >= 0 ? 0.02 + 0.03 * eng : 0;
    levels.engine = engG;
    set('engine', G.engine.gain, engG, 0.12);
    if (eng >= 0) {
      const f = 46 + 96 * eng;
      set('engA', G.engA.frequency, f, 0.1);
      set('engB', G.engB.frequency, f * 0.5, 0.1);
      set('engF', G.engF.frequency, 240 + 900 * eng, 0.15);
    }

    /* birds sing by day (most at dawn and dusk), never in a storm or indoors */
    if (on && birdT <= 0) {
      const daylight = day > 0.35 && storm < 0.4 && !inside && env.biome !== 'snow';
      birdT = daylight ? r(1.6, 5.5) * (env.biome === 'desert' ? 2.5 : 1) * (day < 0.8 ? 0.6 : 1) : r(3, 6);
      if (daylight && swim < 0.5 && sfx.voices < sfx.maxVoices - 8) bird();
    }
    if (on && owlT <= 0) {
      owlT = r(14, 34);
      if (day < 0.15 && storm < 0.3 && !inside && !env.biome) owl();
    }
    /* drops falling somewhere in the dark; the echo is the mix's (lib/fx/cave-fx.js) */
    if (on && dripT <= 0) {
      dripT = r(0.7, 3.4);
      if (cave > 0.3) { const f = r(900, 1900); sfx.tone({ freq: f, to: f * 1.7, dur: 0.06, vol: r(0.03, 0.07) * cave, pan: r(-0.8, 0.8), dest: G.bus, attack: 0.002 }); }
    }
    if (on && gullT <= 0) {
      gullT = r(9, 22);
      if (day > 0.5 && (env.surf || 0) > 0.35 && storm < 0.5 && !inside) gull();
    }
  }

  return {
    update,
    levels,
    get built() {
      return !!G;
    },
  };
}
