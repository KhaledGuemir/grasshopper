/* Host-side plausibility check for the position a guest reports for itself.
 *
 * A guest moves its own player and tells the host where it is. The host does
 * not replay the guest's keys any more, it only has to decide whether the
 * reported position could have been reached by walking, sprinting, swimming,
 * riding or driving from the last accepted one - and, if not, how far along
 * the way the player is allowed to be.
 *
 * The rule is a leaky bucket measured on the HOST's clock:
 *
 *   between two reports a player may cover  speed * elapsed  metres, plus
 *   whatever is left in a small bank (half a second of travel + 1 m).
 *
 * The bank is what makes honest play pass under latency and jitter: packets
 * that were held up arrive bunched, so the distance of several reports is
 * claimed against almost no elapsed time. It is also the most a cheat can gain
 * in one step. Standing still only ever fills the bank, never beyond its cap,
 * while silence (a stalled connection) keeps earning movement for up to ten
 * seconds, because the player really could have walked that far meanwhile.
 *
 * A report that asks for more is not thrown away: the proxy moves as far
 * toward it as the budget allows, so after a legitimate but unannounced jump
 * the host catches up by itself within a moment instead of staying wrong.
 *
 * Pure: no DOM, no three.js. Times are milliseconds supplied by the caller. */

export const ENVELOPE = Object.freeze({
  walk: 5.8,       // m/s on foot
  sprint: 9.5,     // m/s with Shift
  swim: 0.55,      // factor on either while in water
  jumpV: 7,        // m/s take-off speed
  gravity: 20,     // m/s^2
  ride: 14,        // m/s: the fastest mount is a charging bull
  car: 27,         // m/s: top speed in the fast gear
  tornado: 24,     // m/s: swirl, pull and the funnel's own drift added up
  tolerance: 1.12, // rounding, frame timing, clock drift between two machines
  burst: 0.5,      // seconds of travel that may arrive at once
  slack: 1,        // metres that are always allowed (collision push-out, rounding)
  maxElapsed: 10,  // seconds of silence that still earn movement
  claims: 2,       // jumps a guest may announce itself (mount, step off, car) ...
  claimEvery: 1.5, // ... before it has to wait this long (s) for each further one
  world: 4000,     // |x| or |z| beyond this is never a position
});

export const MOVE = Object.freeze({ ACCEPT: 0, CLAMP: 1, TELEPORT: 2, REJECT: 3 });

/* The speed (m/s, before tolerance) the envelope allows for a player state. */
export function speedLimit(state, env = ENVELOPE) {
  if (state) {
    if (state.tornado) return env.tornado;
    if (state.car) return env.car;
    if (state.ride) return env.ride;
    const base = state.sprint ? env.sprint : env.walk;
    return state.swim ? base * env.swim : base;
  }
  return env.walk;
}

/* How high a jump can carry the player above the floor. */
export function maxJumpHeight(env = ENVELOPE) {
  return (env.jumpV * env.jumpV) / (2 * env.gravity);
}

/* Height above the floor a report may claim; anything else is clamped. */
export function clampJump(jy, env = ENVELOPE) {
  const v = Number(jy);
  if (!Number.isFinite(v) || v <= 0) return 0;
  const top = maxJumpHeight(env) * env.tolerance + 0.05;
  return v > top ? top : v;
}

/* The same for somebody who may have stepped off a cliff: the feet may be as
 * high as a jump from the last ground they touched (`topY`), less what gravity
 * has taken since (`air` seconds, with a second and a bit for latency). `ground`
 * is the land below the player now, so on flat ground this is clampJump(). */
export function clampFall(jy, ground, topY, air, env = ENVELOPE) {
  const v = Number(jy), low = clampJump(jy, env);
  if (!(v > low)) return low;
  const t = Math.max(0, (Number(air) || 0) - 1.2);
  const top = topY + maxJumpHeight(env) * env.tolerance + 0.05 - (t < 2 ? 0.5 * env.gravity * t * t : 40 * (t - 1));
  return Math.max(low, Math.min(v, top - ground));
}

class MoveCheck {
  constructor(env) {
    this.env = env || ENVELOPE;
    this.clamps = 0;     // reports that asked for more than the envelope allows
    this.teleports = 0;  // jumps accepted because the host had allowed them
    this.rejects = 0;    // NaN, infinite or out-of-world reports
    this.worst = 0;      // largest excess (m) ever asked for
    this.reset();
  }

  /* Forget the position: the next report is taken as the starting point. */
  reset() {
    this.ready = false;
    this.x = 0;
    this.z = 0;
    this.t = 0;
    this.bank = 0;
    this.grant = 0;
    this.grantR = 0;
    this.grantX = 0;
    this.grantZ = 0;
    this.claimsLeft = this.env.claims;
    this.claimT = 0;
    this.extra = 0;
    this.extraT = 0;
  }

  /* The next report may jump up to `dist` metres (mounting, stepping off,
   * getting into or out of a car). One report only. */
  allow(dist) {
    if (dist > this.grant) this.grant = dist;
  }

  /* The host threw this player: for the next `ms` its reports may cover `dist`
   * metres more than its own legs would, spread over as many reports as it
   * takes (a knock-back is a flight, not a jump). Pushes do not add up. */
  push(dist, now, ms) {
    const left = now < this.extraT ? this.extra : 0;
    this.extra = Math.max(left, dist);
    this.extraT = now + ms;
  }

  /* The same for a jump that only the guest vouches for (it says it mounted,
   * stepped off, took a car). Rationed, or flipping the riding flag on every
   * message would add up to a speed hack. Returns false when out of claims. */
  claim(dist, now) {
    const env = this.env;
    const earned = (now - this.claimT) / 1000 / env.claimEvery;
    this.claimsLeft = Math.min(env.claims, this.claimsLeft + (earned > 0 ? earned : 0));
    this.claimT = now;
    if (this.claimsLeft < 1) return false;
    this.claimsLeft--;
    this.allow(dist);
    return true;
  }

  /* The next report may be anywhere within `r` of (x, z): a respawn point. */
  allowAt(x, z, r) {
    this.grantX = x;
    this.grantZ = z;
    this.grantR = r;
  }

  /* The host itself moved the proxy (collision, world bounds, knock-back). */
  place(x, z) {
    this.x = x;
    this.z = z;
  }

  /* Judge a report that arrived at host time `now` (ms). `limit` is the speed
   * in m/s the player's state allows, from speedLimit(). Afterwards this.x and
   * this.z hold the accepted position. */
  report(now, x, z, limit) {
    const env = this.env;
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(now) ||
        Math.abs(x) > env.world || Math.abs(z) > env.world) {
      this.rejects++;
      this.grant = 0;
      this.grantR = 0;
      return MOVE.REJECT;
    }
    if (!(limit > 0)) limit = env.walk;
    const cap = limit * env.burst + env.slack;
    if (!this.ready) {
      this.ready = true;
      this.x = x;
      this.z = z;
      this.t = now;
      this.bank = cap;
      this.grant = 0;
      this.grantR = 0;
      return MOVE.ACCEPT;
    }
    let elapsed = (now - this.t) / 1000;
    if (elapsed < 0) elapsed = 0;
    else if (elapsed > env.maxElapsed) elapsed = env.maxElapsed;
    if (now > this.t) this.t = now;
    const bank = this.bank < cap ? this.bank : cap;
    const allow = limit * env.tolerance * elapsed + bank;
    const dx = x - this.x, dz = z - this.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    const grant = this.grant, grantR = this.grantR;
    this.grant = 0;
    this.grantR = 0;
    if (d <= allow) {
      this.x = x;
      this.z = z;
      const left = allow - d;
      this.bank = left < cap ? left : cap;
      return MOVE.ACCEPT;
    }
    if ((grant > 0 && d <= grant + allow) ||
        (grantR > 0 && Math.hypot(x - this.grantX, z - this.grantZ) <= grantR)) {
      this.x = x;
      this.z = z;
      this.bank = bank;
      this.teleports++;
      return MOVE.TELEPORT;
    }
    /* in flight: whatever the legs cannot explain comes out of the push */
    if (now < this.extraT && d - allow <= this.extra) {
      this.extra -= d - allow;
      this.x = x;
      this.z = z;
      this.bank = 0;
      return MOVE.ACCEPT;
    }
    /* too far: go as far as the budget reaches along the reported direction */
    const k = allow / d;
    this.x += dx * k;
    this.z += dz * k;
    this.bank = 0;
    this.clamps++;
    if (d - allow > this.worst) this.worst = d - allow;
    return MOVE.CLAMP;
  }
}

export function createMoveCheck(env) {
  return new MoveCheck(env);
}
