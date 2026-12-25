/* Snapshot interpolation.
 *
 * A guest receives the world 15 times a second but draws it 60 times a
 * second. Writing each snapshot straight to the screen makes everything tick;
 * this module turns the stream of snapshots into smooth motion instead.
 *
 * It is pure: no DOM, no three.js, no timers and no allocation after
 * construction. Every time is a number of milliseconds handed in by the
 * caller, so tests/interp.test.mjs drives it with a scripted clock.
 *
 *   createPlayout()  one per remote timeline (a guest has one for the host; the
 *                    host has one per guest). Decides which remote time should
 *                    be on screen right now: a little in the past, far enough
 *                    that two snapshots normally bracket it, and it measures
 *                    the snapshot interval and jitter to choose that distance.
 *
 *   createTrack()    one per entity. A small sorted ring of timestamped states,
 *                    sampled at the playout's playhead every frame.
 *
 * "Remote time" is whatever clock the sender stamped (`ts`); "local time" is
 * the receiver's clock. The two never have to agree, they only have to tick
 * at the same rate. */

export const INTERP_DEFAULTS = Object.freeze({
  /* playout */
  minDelay: 100,      // never draw closer to "now" than this (ms)
  maxDelay: 400,      // nor further in the past than this
  intervalFactor: 1.5, // delay is at least this many snapshot intervals
  window: 4000,       // how long a fastest-arrival estimate is remembered
  peakHalfLife: 3000, // how fast a latency spike is forgotten
  slew: 0.08,         // the playhead speeds up/slows down by at most 8 %
  snapDelay: 750,     // further off than this: jump instead of slewing
  rebaseLate: 5000,   // a remote clock that moved by more than this ...
  rebaseCount: 8,     // ... for this many snapshots in a row is a new timeline
  /* track */
  capacity: 12,
  maxExtrap: 150,     // keep moving this long past the newest state, then hold
  velWindow: 400,     // only extrapolate from two states this close together
  snapDist: 3,        // metres an entity may always move between two states
  snapSpeed: 40,      // plus this many m/s; anything beyond is a teleport
  maxGap: 1000,       // a state this much newer than the last is a fresh start
  blend: 90,          // ms to ease out the error after an extrapolation miss
  staleRestart: 5000, // a state this much older than the newest restarts the track
});

/* Merge overrides into a complete options object once and share it between
 * every track of the same kind, so a track costs no options object of its own. */
export function interpOptions(overrides) {
  return Object.freeze({ ...INTERP_DEFAULTS, ...(overrides || {}), _full: true });
}
function resolveOptions(opts) {
  if (!opts) return INTERP_DEFAULTS;
  return opts._full ? opts : interpOptions(opts);
}

export const MODE = Object.freeze({ NONE: 0, INTERP: 1, EXTRAP: 2, HOLD: 3 });
export const PUSH = Object.freeze({ REJECT: 0, OK: 1, SNAP: 2, OLD: 3, DUP: 4 });

const TAU = Math.PI * 2;

/* Shortest signed arc from a to b, in (-PI, PI]. */
export function angDelta(a, b) {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  else if (d <= -Math.PI) d += TAU;
  return d;
}

export function lerpAngle(a, b, k) {
  return a + angDelta(a, b) * k;
}

/* Has the sender stopped reporting an entity? Things at rest are only refreshed
 * every 8th snapshot, so time alone does not tell: after a pause of the sender,
 * or on a slow link, nothing has been heard for seconds and nothing is gone.
 * It takes three refresh rounds that did arrive without it as well. */
export function isForgotten(seconds, snapshots) {
  return seconds > 4 && snapshots > 24;
}

/* ------------------------------------------------------------------ */
/* Playout clock                                                       */
/* ------------------------------------------------------------------ */

const BUCKETS = 8;

class Playout {
  constructor(opts) {
    this.o = resolveOptions(opts);
    this.mins = new Float64Array(BUCKETS);
    this.epoch = 0;          // bumped whenever the remote timeline restarts
    this.reset();
  }

  reset() {
    this.count = 0;          // snapshots noted since the last reset
    this.lastLocal = 0;
    this.lastRemote = 0;     // newest remote time seen
    this.interval = 0;       // mean local gap between snapshots (ms)
    this.remoteInterval = 0; // mean remote gap between snapshots (ms)
    this.jitter = 0;         // mean deviation of the local gap (ms)
    this.base = 0;           // fastest recent (local - remote)
    this.peak = 0;           // slowest recent (local - remote), decaying
    this.applied = 0;        // playhead = local - applied
    this.started = false;
    this.lastHeadLocal = 0;
    this.lateRun = 0;
    this.bucketAt = 0;
    this.bucketI = 0;
    this.mins.fill(Infinity);
    this.underruns = 0;      // times the playhead ran past the newest snapshot
    this.underrun = false;
    this.rebases = 0;
  }

  /* Call once for every snapshot that is accepted, in any order. */
  note(remoteT, localT) {
    if (!Number.isFinite(remoteT) || !Number.isFinite(localT)) return;
    const o = this.o;
    const off = localT - remoteT;
    if (this.count === 0) {
      this.rebase(off, localT);
      this.lastLocal = localT;
      this.lastRemote = remoteT;
      this.count = 1;
      return;
    }
    this.count++;
    /* arrival statistics; a burst of snapshots in one poll counts as gaps of 0 */
    const gap = Math.max(0, localT - this.lastLocal);
    if (gap < 5000) {
      if (this.interval === 0) this.interval = gap;
      else this.interval += (gap - this.interval) * 0.1;
      this.jitter += (Math.abs(gap - this.interval) - this.jitter) / 16;
    }
    this.lastLocal = Math.max(this.lastLocal, localT);
    if (remoteT > this.lastRemote) {
      const rgap = remoteT - this.lastRemote;
      if (rgap < 5000) {
        if (this.remoteInterval === 0) this.remoteInterval = rgap;
        else this.remoteInterval += (rgap - this.remoteInterval) * 0.1;
      }
      this.lastRemote = remoteT;
    }
    /* A remote clock that is suddenly seconds away from where it was (the
     * sender reloaded, or its clock stood still while its tab was hidden) is a
     * new timeline, not a late packet. Until that is certain the odd samples
     * are left out of the estimate. */
    if (Math.abs(off - this.base) > o.rebaseLate) {
      if (++this.lateRun >= o.rebaseCount) {
        this.rebase(off, localT);
        this.rebases++;
        this.epoch++;
      }
      return;
    }
    this.lateRun = 0;
    this.roll(localT);
    if (off < this.mins[this.bucketI]) this.mins[this.bucketI] = off;
    let m = Infinity;
    for (let i = 0; i < BUCKETS; i++) if (this.mins[i] < m) m = this.mins[i];
    this.base = m;
    if (off > this.peak) this.peak = off;
    if (this.peak < this.base) this.peak = this.base;
  }

  rebase(off, localT) {
    this.mins.fill(Infinity);
    this.bucketI = 0;
    this.bucketAt = localT;
    this.mins[0] = off;
    this.base = off;
    this.peak = off;
    this.lateRun = 0;
    this.started = false; /* the next playhead() jumps to the new timeline */
  }

  /* Advance the sliding-minimum window to localT. */
  roll(localT) {
    const span = this.o.window / BUCKETS;
    let steps = Math.floor((localT - this.bucketAt) / span);
    if (steps <= 0) return;
    if (steps > BUCKETS) steps = BUCKETS;
    for (let i = 0; i < steps; i++) {
      this.bucketI = (this.bucketI + 1) % BUCKETS;
      this.mins[this.bucketI] = Infinity;
    }
    this.bucketAt += Math.floor((localT - this.bucketAt) / span) * span;
  }

  /* How far behind the fastest arrival the playhead should sit. */
  targetDelay() {
    const o = this.o;
    const spacing = this.remoteInterval || this.interval || 0;
    const want = Math.max(o.minDelay, spacing * o.intervalFactor) + (this.peak - this.base);
    return want < o.minDelay ? o.minDelay : want > o.maxDelay ? o.maxDelay : want;
  }

  /* The delay currently applied (ms behind the fastest recent arrival). */
  get delay() {
    return this.started ? this.applied - this.base : this.targetDelay();
  }

  /* Remote time to draw at local time `localT`. Call once per frame. Returns
   * NaN until the first snapshot has been noted. */
  playhead(localT) {
    if (this.count === 0) return NaN;
    const o = this.o;
    const dt = this.started ? Math.max(0, localT - this.lastHeadLocal) : 0;
    this.lastHeadLocal = localT;
    /* forget latency spikes gradually */
    if (dt > 0 && this.peak > this.base) {
      this.peak = this.base + (this.peak - this.base) * Math.pow(0.5, dt / o.peakHalfLife);
    }
    const target = this.base + this.targetDelay();
    if (!this.started) {
      this.applied = target;
      this.started = true;
    } else {
      const err = target - this.applied;
      if (Math.abs(err) > o.snapDelay) this.applied = target;
      else {
        const step = o.slew * dt;
        this.applied += err > step ? step : err < -step ? -step : err;
      }
    }
    const head = localT - this.applied;
    const dry = head > this.lastRemote;
    if (dry && !this.underrun) this.underruns++;
    this.underrun = dry;
    return head;
  }
}

export function createPlayout(opts) {
  return new Playout(opts);
}

/* ------------------------------------------------------------------ */
/* Per-entity track                                                    */
/* ------------------------------------------------------------------ */

const W = 5; /* t, x, y, z, yaw */

class Track {
  constructor(opts) {
    this.o = resolveOptions(opts);
    this.s = new Float64Array(this.o.capacity * W);
    this.n = 0;
    this.floorT = -Infinity; /* states at or before the last snap are stale */
    this.snaps = 0;
    this.fresh = false;      /* a snap happened since the last sample */
    /* last drawn position and the error still being eased out */
    this.rx = 0; this.ry = 0; this.rz = 0;
    this.ex = 0; this.ey = 0; this.ez = 0;
    this.lastT = NaN;
    this.mode = MODE.NONE;
  }

  reset() {
    this.n = 0;
    this.floorT = -Infinity;
    this.fresh = false;
    this.ex = this.ey = this.ez = 0;
    this.lastT = NaN;
    this.mode = MODE.NONE;
  }

  get newestT() {
    return this.n ? this.s[(this.n - 1) * W] : NaN;
  }

  /* Add a state. `teleport` forces a snap (respawn, first sight after a gap). */
  push(t, x, y, z, yaw, teleport) {
    if (!Number.isFinite(t) || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      return PUSH.REJECT;
    }
    if (!Number.isFinite(yaw)) yaw = 0;
    const s = this.s, o = this.o;
    if (this.n === 0) {
      this.set(0, t, x, y, z, yaw);
      this.n = 1;
      this.floorT = t;
      this.fresh = true;
      this.snaps++;
      return PUSH.SNAP;
    }
    const last = (this.n - 1) * W;
    /* far older than anything held: the sender's clock restarted */
    if (t < s[last] - o.staleRestart) return this.snapTo(t, x, y, z, yaw);
    if (t <= this.floorT) return PUSH.OLD;
    if (t > s[last]) {
      const gap = t - s[last];
      const dx = x - s[last + 1], dy = y - s[last + 2], dz = z - s[last + 3];
      const reach = o.snapDist + (o.snapSpeed * gap) / 1000;
      if (teleport || gap > o.maxGap || dx * dx + dy * dy + dz * dz > reach * reach) {
        return this.snapTo(t, x, y, z, yaw);
      }
      if (this.n === o.capacity) {
        s.copyWithin(0, W);
        this.n--;
      }
      this.set(this.n, t, x, y, z, yaw);
      this.n++;
      return PUSH.OK;
    }
    /* out of order: slot it in where it belongs, unless it is too old to matter */
    let i = this.n - 1;
    while (i >= 0 && s[i * W] > t) i--;
    if (i >= 0 && s[i * W] === t) return PUSH.DUP;
    if (this.n === o.capacity) {
      if (i < 0) return PUSH.OLD; /* older than everything we still hold */
      s.copyWithin(0, W, (i + 1) * W);
      this.set(i, t, x, y, z, yaw);
      return PUSH.OK;
    }
    s.copyWithin((i + 2) * W, (i + 1) * W, this.n * W);
    this.set(i + 1, t, x, y, z, yaw);
    this.n++;
    return PUSH.OK;
  }

  /* "It was still exactly where we last saw it at time t": repeat the newest
   * state at a later time. Used when the sender says an entity only just
   * started to move after a spell of sparse updates. */
  hold(t) {
    if (this.n === 0) return PUSH.REJECT;
    const s = this.s, k = (this.n - 1) * W;
    return this.push(t, s[k + 1], s[k + 2], s[k + 3], s[k + 4]);
  }

  set(i, t, x, y, z, yaw) {
    const s = this.s, k = i * W;
    s[k] = t; s[k + 1] = x; s[k + 2] = y; s[k + 3] = z; s[k + 4] = yaw;
  }

  snapTo(t, x, y, z, yaw) {
    this.set(0, t, x, y, z, yaw);
    this.n = 1;
    this.floorT = t;
    this.fresh = true;
    this.snaps++;
    return PUSH.SNAP;
  }

  /* Fill `out` with the state at remote time `t`:
   *   x y z yaw   position and heading
   *   vx vy vz    velocity in m/s, speed (horizontal m/s), turn (rad/s)
   *   mode        MODE.INTERP / EXTRAP / HOLD
   * Returns false (and leaves `out` alone) while the track is empty. */
  sample(t, out) {
    const n = this.n;
    if (n === 0 || !Number.isFinite(t)) return false;
    const s = this.s, o = this.o;
    let x, y, z, yaw, vx = 0, vy = 0, vz = 0, turn = 0, mode;
    const last = (n - 1) * W;
    if (t >= s[last]) {
      /* past the newest state: coast on the last known velocity, then stop */
      const over = t - s[last];
      x = s[last + 1]; y = s[last + 2]; z = s[last + 3]; yaw = s[last + 4];
      mode = MODE.HOLD;
      if (n >= 2 && over > 0) {
        const prev = last - W, span = s[last] - s[prev];
        if (span > 0 && span <= o.velWindow) {
          const k = 1000 / span;
          const ux = (x - s[prev + 1]) * k, uy = (y - s[prev + 2]) * k, uz = (z - s[prev + 3]) * k;
          const e = (over < o.maxExtrap ? over : o.maxExtrap) / 1000;
          x += ux * e; y += uy * e; z += uz * e;
          if (over <= o.maxExtrap) {
            mode = MODE.EXTRAP;
            vx = ux; vy = uy; vz = uz;
          }
        }
      } else if (over === 0) {
        mode = MODE.INTERP;
      }
    } else if (t <= s[0]) {
      x = s[1]; y = s[2]; z = s[3]; yaw = s[4];
      mode = MODE.HOLD;
    } else {
      let i = n - 2;
      while (i > 0 && s[i * W] > t) i--;
      const a = i * W, b = a + W, span = s[b] - s[a];
      const k = span > 0 ? (t - s[a]) / span : 1;
      x = s[a + 1] + (s[b + 1] - s[a + 1]) * k;
      y = s[a + 2] + (s[b + 2] - s[a + 2]) * k;
      z = s[a + 3] + (s[b + 3] - s[a + 3]) * k;
      const dyaw = angDelta(s[a + 4], s[b + 4]);
      yaw = s[a + 4] + dyaw * k;
      if (span > 0) {
        const r = 1000 / span;
        vx = (s[b + 1] - s[a + 1]) * r; vy = (s[b + 2] - s[a + 2]) * r; vz = (s[b + 3] - s[a + 3]) * r;
        turn = dyaw * r;
      }
      mode = MODE.INTERP;
    }
    /* A snapshot that arrives after we coasted past the last one rarely agrees
     * with the guess. Ease the difference out instead of popping. */
    if (this.fresh) {
      this.ex = this.ey = this.ez = 0;
      this.fresh = false;
    } else if (Number.isFinite(this.lastT)) {
      if (mode === MODE.INTERP && (this.mode === MODE.EXTRAP || this.mode === MODE.HOLD)) {
        const ex = this.rx - x, ey = this.ry - y, ez = this.rz - z;
        if (ex * ex + ey * ey + ez * ez < o.snapDist * o.snapDist) {
          this.ex = ex; this.ey = ey; this.ez = ez;
        }
      }
      if (this.ex !== 0 || this.ey !== 0 || this.ez !== 0) {
        const dt = t - this.lastT;
        const keep = dt > 0 ? Math.exp(-dt / o.blend) : 1;
        this.ex *= keep; this.ey *= keep; this.ez *= keep;
        if (Math.abs(this.ex) + Math.abs(this.ey) + Math.abs(this.ez) < 1e-4) {
          this.ex = this.ey = this.ez = 0;
        }
      }
    }
    x += this.ex; y += this.ey; z += this.ez;
    this.rx = x; this.ry = y; this.rz = z;
    this.lastT = t;
    this.mode = mode;
    out.x = x; out.y = y; out.z = z; out.yaw = yaw;
    out.vx = vx; out.vy = vy; out.vz = vz;
    out.speed = Math.sqrt(vx * vx + vz * vz);
    out.turn = turn;
    out.mode = mode;
    return true;
  }
}

export function createTrack(opts) {
  return new Track(opts);
}

/* A reusable result object for Track.sample(). */
export function createSample() {
  return { x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, vz: 0, speed: 0, turn: 0, mode: MODE.NONE };
}
