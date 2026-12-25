export const PROTOCOL_VERSION = 1;

export const INPUT = {
  JUMP: 1,
  SPRINT: 2,
  FIRE: 4,
  USE: 8,
};

export const SIGNAL = {
  JOIN: 'join',
  OFFER: 'offer',
  ANSWER: 'answer',
  ICE: 'ice',
  READY: 'ready',
  LEAVE: 'leave',
  ERROR: 'error',
  RELAY: 'relay',
};

export const CHANNEL = {
  CTRL: 'ctrl',
  STATE: 'state',
};

export const MSG = {
  WELCOME: 'welcome',
  INPUT: 'input',
  CMD: 'cmd',
  SNAP: 'snap',
  EV: 'ev',
  CHAT: 'chat',
  PING: 'ping',
  PONG: 'pong',
  READY: 'ready',
  BYE: 'bye',
};

/* Wire format notes. Every field below is OPTIONAL: both ends tolerate its
 * absence, so a peer on an older build (a rejoin that straddles a reload)
 * still plays, just without the smoothing it feeds.
 *
 * SNAP (host -> guest, state channel, ~15 Hz)
 *   ts            host wall clock (ms) when the snapshot was built; the time
 *                 base a guest interpolates on. Falls back to `tick`.
 *   ack           last input `seq` the host applied for THIS guest
 *   cx, cz        where the host holds THIS guest (its proxy position)
 *   cn            how often the host corrected THIS guest's reported position
 *   players[].l   look; sent about once a second and when somebody joins
 *   players[].tp  teleport counter; a change means "snap, do not slide" (respawn)
 *   players[].y   now the height the avatar is drawn at (saddle, swimming)
 *   ents[]        only entities that changed are sent every snapshot; the rest
 *                 are refreshed about twice a second
 *   ents[].tx/tz  tilt of the model (tumbling after a hit, lying where it fell)
 *   ents[].w      1 = it stood still until the previous snapshot
 *
 * INPUT (guest -> host, state channel, 20 Hz)
 *   ts            guest wall clock (ms); the host interpolates the avatar on it
 *   px, pz        the guest's own position. The host accepts it if it lies
 *                 inside the movement envelope (lib/net/movecheck.js) and
 *                 clamps it otherwise. Without it the host replays the keys.
 *   py, jy        height the avatar is drawn at, and the jump part of it
 *   mt {i,r,s}    the horse or camel the guest is riding: id, heading, speed
 *   g, l          gender and look; sent about once a second
 *   car {i,x,y,z,r,s}  unchanged, but now checked against the same envelope */
export function encode(msg) {
  return JSON.stringify(msg);
}

export const MAX_WIRE_BYTES = 64 * 1024;

export function decode(data, maxBytes = MAX_WIRE_BYTES) {
  if (typeof data !== 'string') return null;
  /* A peer should never be able to make us parse an unbounded message. */
  if (data.length > maxBytes) return null;
  try {
    const msg = JSON.parse(data);
    return msg && typeof msg.t === 'string' ? msg : null;
  } catch {
    return null;
  }
}
