/* How big the screen furniture is, and how wide the eye opens, for any window:
 * from a small phone held upright to a 4K monitor. Pure. */
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function hudLayout(w, h, touch) {
  const short = Math.min(w, h);
  return {
    /* one CSS pixel of the design; fonts have their own floor in the stylesheet */
    ui: touch ? clamp(short / 390, 0.82, 1.4) : clamp(Math.min(w / 1280, h / 720), 0.8, 2.2),
    /* menus never shrink below their design size, they scroll */
    card: touch ? clamp(short / 620, 1, 1.35) : clamp(Math.min(w / 1440, h / 900), 1, 2),
    compact: w < 760 || h < 480,
    portrait: h > w,
  };
}

/* Vertical field of view. 70 degrees on ordinary screens; an upright phone
 * needs more, or it looks through a letterbox slot; a very wide one less, or
 * the edges stretch. */
const RAD = Math.PI / 180;
export function viewFov(aspect, base = 70, minWide = 62, maxWide = 118) {
  if (!(aspect > 0)) return base;
  const forWide = (deg) => (2 * Math.atan(Math.tan((deg * RAD) / 2) / aspect)) / RAD;
  return clamp(Math.min(Math.max(base, forWide(minWide)), forWide(maxWide)), 50, 92);
}
