// A room owns the wheel everywhere inside its outline: the list under the
// pointer scrolls, or the closest one, and nothing behind the room moves.
import { $, $$ } from "../core.js";

const away = ({ left, right, top, bottom }, x, y) => Math.hypot(Math.max(0, left - x, x - right), Math.max(0, top - y, y - bottom));
/** While the space bar lets the pointer through to the canvas, a room is found by its outline. */
const outlined = (stage, x, y) => stage.classList.contains("hand-mode") && $$("[data-scroll-zone] > :is(.zone, .board-todos, .board-temp, .collection)", stage)
  .findLast((el) => getComputedStyle(el).visibility !== "hidden" && !away(el.getBoundingClientRect(), x, y))?.parentElement;

/** Says whether a room took the wheel. `hit` is what lies under the pointer now: browsers keep a gesture where it began. */
export function routeWheel(stage, e, hit = document.elementFromPoint(e.clientX, e.clientY)) {
  if (stage.classList.contains("arranging")) return false;
  const { clientX: x, clientY: y, shiftKey } = e, zone = hit?.closest("[data-scroll-zone]") ?? outlined(stage, x, y);
  if (!zone) return false;
  e.preventDefault();
  e.stopPropagation();
  const track = $("[data-scroll-track]", zone), clip = track?.getBoundingClientRect(), dx = e.deltaX || (shiftKey ? e.deltaY : 0);
  if (track && dx) advance(track, dx, e.deltaMode, true);
  if (shiftKey || !e.deltaY) return true;
  // A heading, a gap and the margin belong to the closest column in sight. A list that is short or at its end keeps its share.
  let nearest, least = Infinity;
  for (const column of $$("[data-scroll-column]", zone)) {
    const box = column.getBoundingClientRect(), far = away(box, x, y);
    if (!box.width || !box.height || far >= least || (clip && track.contains(column) && (box.right <= clip.left + 1 || box.left >= clip.right - 1))) continue;
    [nearest, least] = [column, far];
  }
  const list = nearest && $(".board-scroll", nearest);
  if (list) advance(list, e.deltaY, e.deltaMode, false);
  return true;
}

/** What a browser rounds off a small step of a trackpad is kept for the next one. */
const owed = new WeakMap();
/** The wheel counts pixels of the screen, a list those of its own scale. */
function advance(el, amount, mode, sideways) {
  const box = el.getBoundingClientRect(), [at, size, seen, end] = sideways ? ["scrollLeft", el.offsetWidth, box.width, el.scrollWidth - el.clientWidth] : ["scrollTop", el.offsetHeight, box.height, el.scrollHeight - el.clientHeight];
  if (!seen) return;
  const step = amount * (mode === 2 ? size : ((mode === 1 ? 18 : 1) * size) / seen), next = Math.max(0, Math.min(end, el[at] + step + (owed.get(el) ?? 0)));
  el[at] = next;
  owed.set(el, next - el[at]);
}
