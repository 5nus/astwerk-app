// How large things look at a scale z, and which of them are shown. The camera
// moves the whole canvas; this says how far each element has grown within the
// place the layout keeps for it. Pure functions, so a zoom changes a few
// numbers and nothing else.

/** How often a title may grow at most, and the sign above a room. */
export const CEILING = 2.9;
const SIGN = 5;
/** From this scale on an entry is a preview card. */
export const DETAIL = 1.2;
/** The map counts from a scale of its own. */
const BASE = 1.5;
/** One unit of the map takes six of the canvas, and up to 4.2 times as many from afar. Growing begins below NEAR. */
const UNIT = 6, FAR = 4.2, NEAR = .9;

/** The integral of a smooth step: level before 0, a slope of 1 from 1 on. */
const bend = (t) => (t <= 0 ? 0 : t >= 1 ? t - .5 : t ** 3 - t ** 4 / 2);
const RAMP = .3;
/**
 * What an element gains against the zoom. Below `start` it gives back the share `power` of the shrinking, up to
 * `ceiling`, with a soft bend at both ends. So on the screen everything still gets smaller, only more slowly.
 */
export function gain(z, ceiling = CEILING, start = 1.15, power = .78) {
  const slope = power * RAMP, t = Math.log(start / z) / RAMP;
  return Math.min(ceiling, Math.exp(slope * (bend(t) - bend(t - Math.log(ceiling) / slope))));
}

/** The growth of a whole area with its gaps, the scale its content appears at, and the way back from there. */
export const growth = (z) => UNIT * gain(z, FAR, NEAR, .68);
export const apparent = (z) => z * growth(z);
export function scaleFor(e) {
  if (e >= NEAR * UNIT) return e / UNIT;
  let low = Math.log(e / (UNIT * FAR)), high = Math.log(NEAR);
  for (let k = 0; k < 48; k += 1) {
    const middle = (low + high) / 2;
    if (apparent(Math.exp(middle)) < e) low = middle;
    else high = middle;
  }
  return Math.exp((low + high) / 2);
}

/** Progress from one scale to another, without a kink at either end. */
export function ease(z, from, to) {
  const t = Math.min(1, Math.max(0, Math.log(z / from) / Math.log(to / from)));
  return t * t * (3 - 2 * t);
}

/** Between these scales counts and tools fade in. No view comes to rest in there, it stays a little smaller. */
const FADE = [.64, .74];
export const atRest = (z) => (z > FADE[0] && z < FADE[1] ? FADE[0] : z);

/** What the stylesheet has to know, each from 0 to 1. */
export const optics = (z) => ({
  // Nodes, titles and threads grow towards the full size each of them has; the names of the areas go on for longer.
  far: (gain(z / BASE) - 1) / (CEILING - 1), sign: (gain(z / BASE, SIGN) - 1) / (SIGN - 1),
  // Counts and domains; threads as fine as they are drawn; what lies inside a topic; entries as preview cards.
  meta: ease(z, ...FADE), fine: ease(z, .26, .88), open: ease(z, 1, 1.11), near: ease(z, 1.12, 1.21),
});

/** What can be clicked and which layers are left out. Whatever changes here is invisible at these scales. */
export const level = (z) => (z < .26 ? "outline" : z < .5 ? "compact" : z < DETAIL ? "full" : "detail");
