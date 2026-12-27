// The sheet of an entry: fine paper that lies on the cloth beside the map. It
// glides in from its side and out again; from one entry to the next the paper
// stays and the words on it change. Nothing waits for a movement: a sheet is
// open, closed or another one at once, and what leaves is only a picture of it
// that nobody can touch, focus or find.
import { $$, SETTLE, moves } from "../core.js";

const narrow = matchMedia("(max-width: 900px)");
/** sheet → the picture of it that is still on its way out */
const going = new WeakMap();
const play = (el, frames, duration, options) => el.animate(frames, { duration, easing: SETTLE, ...options });

/** How a sheet looks right now, also in the middle of a movement. */
const pose = (el) => { const { transform, opacity } = getComputedStyle(el); return { transform, opacity }; };
/** Where it comes from: its side of the window, a second one from the map; on a phone from the end of the thumb. */
const outside = (el) => (narrow.matches ? { transform: `translateY(${el.offsetHeight + 24}px)`, opacity: 1 } : { transform: `translateX(${el.matches("#beside, .second") ? -40 : 64}px)`, opacity: 0 });

/** By these the app and a screen reader find a control. */
const NAMES = "id for role aria-label data-act data-id data-vw data-viewer data-link-card data-link-read data-text-of data-source data-task".split(" "), NAMED = NAMES.map((name) => `[${name}]`).join();

/** Takes what a sheet shows out of it before something else is drawn there. Null where nothing shows or nothing may move. */
export function lift(sheet) {
  if (sheet.hidden || !sheet.firstElementChild || !moves()) return null;
  const { offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height } = sheet;
  if (!width) return null;
  const from = pose(sheet), scrolled = $$(".ed-scroll, .vw-body", sheet).map((el) => [el, { scrollTop: el.scrollTop, scrollLeft: el.scrollLeft }]);
  const picture = Object.assign(document.createElement("div"), { className: `sheet leaving${sheet.id === "beside" ? " second" : ""}`, inert: true, ariaHidden: "true" });
  picture.dataset.kind = sheet.dataset.kind ?? "";
  picture.style.cssText = sheet.style.cssText;
  Object.assign(picture.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` }, from);
  picture.append(...sheet.childNodes);
  for (const el of $$(NAMED, picture)) {
    for (const name of NAMES) el.removeAttribute(name);
    el.classList.remove("wide", "large", "closing");
  }
  sheet.after(picture);
  for (const [el, place] of scrolled) Object.assign(el, place);
  return { picture, from, width };
}

/** Moves the paper to what the sheet has become since `lift`: gone, new, or another entry. */
export function settle(sheet, left) {
  const before = going.get(sheet);
  going.delete(sheet);
  if (sheet.hidden) return left && leave(sheet, left);
  if (left) change(sheet, left);
  // Closed a moment ago and opened again it turns round where it is.
  else if (moves()) play(sheet, [before?.isConnected ? pose(before) : outside(sheet), { opacity: 1, offset: .45 }, { transform: "none", opacity: 1 }], narrow.matches ? 460 : 420);
  before?.remove();
}
function leave(sheet, { picture, from }) {
  going.set(sheet, picture);
  const movement = play(picture, [from, outside(picture)], narrow.matches ? 340 : 260, { fill: "forwards" });
  movement.onfinish = movement.oncancel = () => { picture.remove(); if (going.get(sheet) === picture) going.delete(sheet); };
}
/** Where the next entry needs more room or less, the sheet is drawn out or pushed back. */
function change(sheet, { picture, width }) {
  const more = sheet.offsetWidth - width;
  picture.classList.toggle("words", more >= 0);
  const fade = more < 0 ? play(picture, { transform: `translateX(${-more}px)`, opacity: 0 }, 300, { fill: "forwards" }) : play(picture, { opacity: 0 }, 150, { easing: "ease-out", fill: "forwards" });
  fade.onfinish = fade.oncancel = () => picture.remove();
  if (more > 0) play(sheet, [{ transform: `translateX(${more}px)` }, { transform: "none" }], 460, { composite: "add" });
  for (const child of sheet.children) play(child, [{ opacity: 0 }, { opacity: 1 }], 260, { easing: "ease-out" });
}

/** On a phone a sheet is closed by drawing it down by its grip; let go before that, it springs back. */
export function drawable(sheet, close) {
  let hand = null;
  sheet.addEventListener("pointerdown", (e) => {
    if (!narrow.matches || !e.target.closest(".ed-grip")) return;
    hand = { id: e.pointerId, y: e.clientY, at: e.timeStamp, by: 0 };
    sheet.setPointerCapture(e.pointerId);
  });
  sheet.addEventListener("pointermove", (e) => {
    if (hand?.id !== e.pointerId) return;
    hand.by = Math.max(0, e.clientY - hand.y);
    sheet.style.transform = `translateY(${hand.by}px)`;
  });
  const release = (e) => {
    if (hand?.id !== e.pointerId) return;
    const { by, at } = hand, closes = e.type === "pointerup" && (by > 110 || (by > 24 && by / Math.max(1, e.timeStamp - at) > .5));
    hand = null;
    // The picture that leaves starts where the finger let go.
    if (closes) close();
    sheet.style.removeProperty("transform");
    if (!closes && by && moves()) play(sheet, [{ transform: `translateY(${by}px)` }, { transform: "none" }], 380);
  };
  sheet.addEventListener("pointerup", release);
  sheet.addEventListener("pointercancel", release);
}
