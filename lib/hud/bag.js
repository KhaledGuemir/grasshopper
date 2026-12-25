/* The food a player carries. Pure: no DOM, no scene. The host keeps one of
 * these for every guest (lib/net/actions.js), so a guest cannot eat what it
 * never picked up. A bag is a plain {kind: count}. */
export const BAG_MAX = 12;
export const FOOD_KINDS = ['meat', 'fish', 'apple', 'strawberry', 'blackberry', 'blueberry', 'berry', 'oak'];

export const bagCount = (bag) => FOOD_KINDS.reduce((n, k) => n + (bag[k] || 0), 0);
export const bagHasRoom = (bag) => bagCount(bag) < BAG_MAX;

export function bagAdd(bag, kind) {
  if (!FOOD_KINDS.includes(kind) || !bagHasRoom(bag)) return false;
  bag[kind] = (bag[kind] || 0) + 1;
  return true;
}
export function bagTake(bag, kind) {
  if (!FOOD_KINDS.includes(kind) || !(bag[kind] > 0)) return false;
  if (--bag[kind] === 0) delete bag[kind];
  return true;
}
/* what came over the network, or nothing */
export function readBag(raw) {
  const bag = {};
  if (raw && typeof raw === 'object') {
    let left = BAG_MAX;
    for (const k of FOOD_KINDS) {
      const n = Math.min(left, Math.max(0, Math.floor(Number(raw[k])) || 0));
      if (n) { bag[k] = n; left -= n; }
    }
  }
  return bag;
}
/* What to eat next: the food that fills the gap best without waste; when all of
 * it is too much, the smallest. `value(kind)` is the hunger it stills. */
export function bestFood(bag, gap, value) {
  let fit = null, least = null;
  for (const k of FOOD_KINDS) {
    if (!bag[k]) continue;
    const v = value(k);
    if (v <= gap && (!fit || v > value(fit))) fit = k;
    if (!least || v < value(least)) least = k;
  }
  return fit || least;
}
