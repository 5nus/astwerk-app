// The name of a button without words, on a small piece of cloth beside it. A
// browser shows a title late and in the look of the system. Here it comes
// after a moment, and at once when the pointer goes on to the next button.
// The code keeps writing titles; one is only taken off while it is shown.
import { moves } from "../core.js";

const WAIT = 520, NEXT = 350, EDGE = 8;
let owner = null, words = "", gone = -Infinity, coming, watching;
const cloth = document.createElement("div");
// Screen readers know the name of the button already.
Object.assign(cloth, { id: "hint", popover: "manual", ariaHidden: "true" });

function hide() {
  clearTimeout(coming);
  clearInterval(watching);
  if (!cloth.isConnected || !cloth.matches(":popover-open")) return;
  cloth.hidePopover();
  gone = performance.now();
}
function release() {
  hide();
  if (owner && !owner.title) owner.title = words;
  owner = null;
}
const soon = () => performance.now() - gone < NEXT;

function show(x) {
  if (!owner.isConnected) return release();
  if (!cloth.isConnected) document.body.append(cloth);
  cloth.textContent = words;
  cloth.classList.toggle("quick", soon() || !moves());
  cloth.showPopover();
  const at = owner.getBoundingClientRect(), { offsetWidth: width, offsetHeight: height } = cloth, below = at.bottom + EDGE + height < innerHeight - 6;
  // Beside a wide row it stands where the pointer is, not somewhere in the middle.
  const middle = at.width > 220 && x ? x : at.left + at.width / 2;
  cloth.style.left = `${Math.round(Math.max(EDGE, Math.min(innerWidth - width - EDGE, middle - width / 2)))}px`;
  cloth.style.top = `${Math.round(below ? at.bottom + EDGE : at.top - height - EDGE)}px`;
  cloth.style.setProperty("--rise", below ? "-4px" : "4px");
  // What it names can be drawn anew without the pointer noticing.
  watching = setInterval(() => { if (!owner?.isConnected) release(); }, 250);
}
function take(el, x) {
  release();
  // Where the title is the only name, it stays for screen readers.
  if (!el?.title.trim() || !(el.ariaLabel || el.textContent.trim())) return;
  [owner, words] = [el, el.title];
  el.removeAttribute("title");
  coming = setTimeout(show, soon() ? 0 : WAIT, x);
}

if ("popover" in cloth) {
  document.addEventListener("pointerover", ({ pointerType, buttons, target, clientX }) => {
    if (pointerType !== "touch" && !buttons && !owner?.contains(target)) take(target.closest?.("[title]"), clientX);
  });
  // Drawn anew meanwhile, the button has its title again.
  document.addEventListener("pointermove", () => owner?.removeAttribute("title"), { passive: true });
  // The keyboard gets the same help, but only at buttons that show no words.
  document.addEventListener("focusin", ({ target }) => { if (target.matches("button[title]:focus-visible") && !target.textContent.trim()) take(target); });
  for (const event of ["focusout", "mouseleave"]) document.addEventListener(event, release);
  for (const event of ["pointerdown", "keydown", "wheel", "scroll", "dragstart"]) document.addEventListener(event, hide, { capture: true, passive: true });
  addEventListener("blur", release);
}
