// Where somebody has put the areas of the whiteboard. All projects share one
// arrangement, and a project can keep its own. Each holds the places for a
// wide window and for a phone held upright, as surfaces.js reads them.
import { scoped, stored } from "../core.js";

const SHARED = scoped("astwerk:areas"), own = (project) => scoped(`astwerk:areas:${project}`);
const side = (portrait) => (portrait ? "portrait" : "wide");
/** An arrangement that is given up leaves nothing behind. */
function write(key, all) {
  stored.write(key, all);
  if (!all) try { localStorage.removeItem(key); } catch { /* it lasts as long as the page anyway */ }
}

/** Whether the project keeps an arrangement of its own. */
export const keepsOwn = (project) => stored.read(own(project)) !== null;
const followed = (project) => (keepsOwn(project) ? own(project) : SHARED);

/** The places in force for a project, by the key of the area. */
export const arrangement = (project, portrait) => stored.read(followed(project), {})[side(portrait)] ?? {};

/** Puts one area at `place`, in the arrangement the project follows. */
export function placeArea(project, portrait, key, place) {
  const all = stored.read(followed(project), {});
  write(followed(project), { ...all, [side(portrait)]: { ...all[side(portrait)], [key]: place } });
}

/** Its own arrangement begins as a copy of the shared one, so nothing moves. Without it the project follows the shared one again. */
export function keepOwn(project, on) {
  if (on !== keepsOwn(project)) write(own(project), on ? stored.read(SHARED, {}) : null);
}

/** Back to the places Astwerk chooses, in the arrangement the project follows. */
export function resetArrangement(project, portrait) {
  const { [side(portrait)]: _, ...rest } = stored.read(followed(project), {});
  write(followed(project), keepsOwn(project) || Object.keys(rest).length ? rest : null);
}
