/* Where a player appears: joining a room, or back on its feet.
 *
 * Everybody used to appear on the very same spot, inside whoever stood there.
 * The usual spot is still the first choice; when somebody is on it, the next
 * free one around it is taken, shoulder to shoulder first and in front last,
 * so nobody appears in the middle of somebody's view. */
export const SPAWN = { x: 0, z: 6, r: 3 }; /* every spot lies within r of (x, z) */
/* a respawn may be told late: by then the player has walked a step or two on */
export const SPAWN_ACCEPT = SPAWN.r + 2.5;
export const SPAWN_GAP = 1.5; /* closer than this, one body fills the other's view */

const SPOTS = [
  [0, 0], [2.4, 0], [-2.4, 0], [1.7, 1.7], [-1.7, 1.7], [0, 2.4],
  [1.7, -1.7], [-1.7, -1.7], [0, -2.4],
];

/* `others`: things with x and z. `blocked(x, z)`: a wall, a tree, water.
 * With every spot taken, the one with the most room around it. */
export function pickSpawn(others, blocked) {
  let best = null, room = -1;
  for (const [dx, dz] of SPOTS) {
    const x = SPAWN.x + dx, z = SPAWN.z + dz;
    if (blocked && blocked(x, z)) continue;
    let near = Infinity;
    for (const o of others) near = Math.min(near, Math.hypot(o.x - x, o.z - z));
    if (near >= SPAWN_GAP) return { x, z };
    if (near > room) { room = near; best = { x, z }; }
  }
  return best || { x: SPAWN.x, z: SPAWN.z };
}

/* a spot the host sent: used only if it is one (an older host sends none) */
export function readSpawn(at) {
  if (!Array.isArray(at) || !Number.isFinite(at[0]) || !Number.isFinite(at[1])) return null;
  return Math.hypot(at[0] - SPAWN.x, at[1] - SPAWN.z) <= SPAWN.r ? { x: at[0], z: at[1] } : null;
}
