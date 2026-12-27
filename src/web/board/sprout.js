// A new branch by hand: somebody pulls the plus of a card out into the open.
// The line is only a preview, the dialog for a new topic does the rest.
import { $, $$, fill, html, t } from "../core.js";

/** The line from the plus to the pointer, with the bend of a branch. */
function path(x, y, toX, toY) {
  const dx = toX - x, dy = toY - y, length = Math.hypot(dx, dy) || 1, bend = Math.min(42, length * .26) / length;
  return `M${x} ${y}C${x + dx * .38 + dy * bend} ${y + dy * .38 - dx * bend} ${toX - dx * .32 - dy * bend * .5} ${toY - dy * .32 + dx * bend * .5} ${toX} ${toY}`;
}

/** Returns what breaks off a pull that is under way. */
export function bindSprout(stage, createTopic) {
  let pull = null, pulled = false;
  const cancel = () => {
    if (!pull) return;
    const { button, pointer, layer, listening } = pull;
    pull = null;
    listening.abort();
    layer?.remove();
    stage.classList.remove("sprouting");
    button.classList.remove("pulling");
    if (button.hasPointerCapture(pointer)) button.releasePointerCapture(pointer);
  };
  /** Draws the line to the pointer and says whether a topic may grow there. */
  const reach = ({ clientX, clientY }) => {
    const { left, top, width, height } = stage.getBoundingClientRect(), x = clientX - left, y = clientY - top, below = document.elementFromPoint(clientX, clientY);
    const free = stage.contains(below) && !below.closest(".mnode, .board-todos, .board-temp, .board-ui, .first-branch");
    if (!pull.layer) {
      const layer = pull.layer = document.createElement("div");
      layer.className = "sprout";
      layer.ariaHidden = "true";
      layer.style.color = getComputedStyle(pull.button).getPropertyValue("--branch");
      fill(layer, html`<svg width="100%" height="100%" fill="none" stroke="currentColor"><path stroke-width="2.5"/><path class="light" pathLength="100" stroke-width="3"/><circle r="13"/><circle r="5" fill="currentColor"/></svg><span></span>`);
      stage.append(layer);
      stage.classList.add("sprouting");
      pull.button.classList.add("pulling");
    }
    const { layer } = pull, caption = $("span", layer), words = free ? t("New branch") : t("Drag onto empty space");
    for (const line of $$("path", layer)) line.setAttribute("d", path(pull.x - left, pull.y - top, x, y));
    for (const dot of $$("circle", layer)) { dot.setAttribute("cx", x); dot.setAttribute("cy", y); }
    if (caption.textContent !== words) caption.textContent = words;
    layer.classList.toggle("blocked", !free);
    Object.assign(caption.style, { left: `${Math.max(90, Math.min(width - 90, x))}px`, top: `${y < height - 60 ? y + 23 : y - 54}px` });
    return free;
  };
  stage.addEventListener("pointerdown", (down) => {
    pulled = false;
    // A second finger ends it.
    if (pull) return cancel();
    const button = down.target.closest('.node-tools [data-act="add-menu"]'), pointer = down.pointerId;
    if (!button || !down.isPrimary || down.button || stage.classList.contains("hand-mode")) return;
    const { left, top, width, height } = button.getBoundingClientRect(), listening = new AbortController(), { signal } = listening;
    pull = { button, pointer, listening, x: left + width / 2, y: top + height / 2 };
    button.setPointerCapture(pointer);
    addEventListener("blur", cancel, { signal });
    addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      pulled = true;
      cancel();
    }, { capture: true, signal });
    for (const type of ["lostpointercapture", "pointercancel"]) button.addEventListener(type, cancel, { signal });
    button.addEventListener("pointermove", (e) => {
      if (e.pointerId !== pointer || (!pull.layer && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 8)) return;
      pulled = true;
      reach(e);
    }, { signal });
    button.addEventListener("pointerup", (e) => {
      if (e.pointerId !== pointer) return;
      const grows = pull.layer && reach(e);
      cancel();
      if (grows) createTopic(Number(button.dataset.parent) || null);
    }, { signal });
  });
  // The plus gets a click after the pull as well.
  stage.addEventListener("click", (e) => {
    if (!pulled || !e.detail) return;
    e.preventDefault();
    e.stopPropagation();
    pulled = false;
  }, true);
  return cancel;
}
