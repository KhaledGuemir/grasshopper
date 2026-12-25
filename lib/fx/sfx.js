/* Procedural sound toolkit shared by every system that makes noise.
 *
 * The game ships no audio files: every sound is synthesised with WebAudio.
 * This module gives all systems one way to do that, so positional falloff,
 * panning, the mute switch and the voice budget behave the same everywhere.
 *
 *   const sfx = createSfx(() => (AC ? { AC, master, muted } : null));
 *   sfx.setListener(P.x, P.z, yaw);                  // once per frame
 *   const s = sfx.at(x, z, 30, .5);                  // null when out of earshot
 *   if (s) sfx.tone({ freq: 440, to: 660, dur: .12, vol: s.vol, pan: s.pan });
 *   if (s) sfx.noise({ dur: .2, vol: s.vol, pan: s.pan, filter: 'bandpass', freq: 1800, q: 4 });
 *
 * getAudio() returns { AC, master, muted } or null until the player's first
 * input has created the AudioContext. Every call is a silent no-op until then.
 *
 * Also here, for anything that triggers sound from game events:
 *   if (sfx.every('moo', .4)) ...        // rate limiter: true at most once per gap (s)
 *   const bus = sfx.bus('amb', .5);      // a long-lived gain into master, for { dest }
 *   sfx.noise({ ..., rate: 1.3 });       // noise starts at a random point of the buffer
 */
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function createSfx(getAudio, options) {
  const maxVoices = (options && options.maxVoices) || 28;
  const listener = { x: 0, z: 0, yaw: 0 };
  let voices = 0;
  let noiseBuf = null;
  let noiseRate = 0;

  function audio() {
    const a = getAudio ? getAudio() : null;
    if (!a || !a.AC || !a.master || a.muted) return null;
    return a;
  }

  /* True at most once every `gap` seconds per key: a herd, a hail of pellets or
     a held button must never start a pile of voices in one frame. */
  const lastAt = new Map();
  function every(key, gap) {
    const now = typeof performance !== 'undefined' ? performance.now() / 1000 : Date.now() / 1000;
    const last = lastAt.get(key);
    if (last != null && now - last < gap) return false;
    lastAt.set(key, now);
    return true;
  }

  /* A named, long-lived gain feeding master: a submix for a family of sounds.
     Returns null until audio exists; safe to call every time it is needed. */
  const buses = new Map();
  function bus(name, vol) {
    const a = getAudio ? getAudio() : null;
    if (!a || !a.AC || !a.master) return null;
    let b = buses.get(name);
    if (!b || b.context !== a.AC) {
      try {
        b = a.AC.createGain();
        b.gain.value = vol == null ? 1 : vol;
        b.connect(a.master);
        buses.set(name, b);
      } catch (_) {
        return null;
      }
    }
    return b;
  }

  function setListener(x, z, yaw) {
    listener.x = x;
    listener.z = z;
    listener.yaw = yaw;
  }

  /* Distance falloff and stereo pan for a sound at world (x, z).
     Returns null when it is out of earshot, so callers can skip the work. */
  function at(x, z, maxDist, vol) {
    const dx = x - listener.x;
    const dz = z - listener.z;
    const d = Math.hypot(dx, dz);
    if (d >= maxDist) return null;
    const k = 1 - d / maxDist;
    const v = (vol == null ? 1 : vol) * k * k;
    if (v < 0.004) return null;
    const pan = d < 0.001 ? 0 : (dx * Math.cos(listener.yaw) - dz * Math.sin(listener.yaw)) / d;
    return { vol: v, pan: clamp(pan, -1, 1), dist: d };
  }

  function sharedNoise(AC) {
    if (noiseBuf && noiseRate === AC.sampleRate) return noiseBuf;
    const len = Math.floor(AC.sampleRate * 2);
    noiseBuf = AC.createBuffer(1, len, AC.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    noiseRate = AC.sampleRate;
    return noiseBuf;
  }

  /* Route source -> envelope gain -> (pan) -> master and keep the voice count. */
  function play(a, src, o, stopAt, offset) {
    const AC = a.AC;
    const t0 = AC.currentTime + (o.delay || 0);
    const dur = Math.max(0.01, o.dur || 0.1);
    const vol = clamp(o.vol == null ? 0.2 : o.vol, 0, 1);
    const attack = Math.min(dur * 0.5, o.attack == null ? 0.008 : o.attack);
    const release = Math.min(dur - attack, o.release == null ? dur * 0.6 : o.release);
    const g = AC.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + attack);
    g.gain.setValueAtTime(vol, t0 + dur - release);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    let tail = g;
    if (o.pan && AC.createStereoPanner) {
      const p = AC.createStereoPanner();
      p.pan.value = clamp(o.pan, -1, 1);
      g.connect(p);
      tail = p;
    }
    tail.connect(o.dest || a.master);
    voices++;
    src.onended = () => {
      voices = Math.max(0, voices - 1);
      try {
        tail.disconnect();
        if (tail !== g) g.disconnect();
      } catch (_) {}
    };
    if (offset != null) src.start(t0, offset);
    else src.start(t0);
    src.stop(stopAt == null ? t0 + dur + 0.02 : stopAt);
    return g;
  }

  /* A pitched voice. o = { freq, to, type, dur, vol, pan, attack, release, delay,
       vibrato: { rate, depth }, filter, cutoff, q, dest }
     `to` glides the pitch over the note; `vibrato.depth` is in Hz. */
  function tone(o) {
    const a = audio();
    if (!a || voices >= maxVoices || !(o.vol > 0.004)) return false;
    try {
      const AC = a.AC;
      const t0 = AC.currentTime + (o.delay || 0);
      const dur = Math.max(0.01, o.dur || 0.1);
      const osc = AC.createOscillator();
      osc.type = o.type || 'sine';
      const f0 = Math.max(20, o.freq || 440);
      osc.frequency.setValueAtTime(f0, t0);
      if (o.to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), t0 + dur);
      let lfo = null;
      if (o.vibrato) {
        lfo = AC.createOscillator();
        const lg = AC.createGain();
        lfo.frequency.value = o.vibrato.rate || 6;
        lg.gain.value = o.vibrato.depth || 8;
        lfo.connect(lg);
        lg.connect(osc.frequency);
        lfo.start(t0);
        lfo.stop(t0 + dur + 0.02);
      }
      let head = osc;
      if (o.filter) {
        const f = AC.createBiquadFilter();
        f.type = o.filter;
        f.frequency.value = o.cutoff || 1200;
        f.Q.value = o.q || 1;
        osc.connect(f);
        head = f;
      }
      const g = play(a, osc, o);
      head.connect(g);
      return true;
    } catch (_) {
      return false;
    }
  }

  /* A burst of filtered noise. o = { dur, vol, pan, attack, release, delay,
       filter ('lowpass' | 'bandpass' | 'highpass'), freq, to, q, rate, dest } */
  function noise(o) {
    const a = audio();
    if (!a || voices >= maxVoices || !(o.vol > 0.004)) return false;
    try {
      const AC = a.AC;
      const t0 = AC.currentTime + (o.delay || 0);
      const dur = Math.max(0.01, o.dur || 0.1);
      const src = AC.createBufferSource();
      src.buffer = sharedNoise(AC);
      src.loop = true;
      src.playbackRate.value = o.rate || 1;
      const f = AC.createBiquadFilter();
      f.type = o.filter || 'lowpass';
      const f0 = Math.max(20, o.freq || 1200);
      f.frequency.setValueAtTime(f0, t0);
      if (o.to) f.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), t0 + dur);
      f.Q.value = o.q || 0.7;
      src.connect(f);
      /* start somewhere new each time, so repeats never sound stamped out */
      const g = play(a, src, o, null, o.offset == null ? Math.random() * 1.6 : o.offset);
      f.connect(g);
      return true;
    } catch (_) {
      return false;
    }
  }

  return {
    setListener,
    at,
    tone,
    noise,
    audio,
    sharedNoise,
    every,
    bus,
    maxVoices,
    listener,
    get voices() {
      return voices;
    },
  };
}
