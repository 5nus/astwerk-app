// The keys of the board: from card to card, closer and further away, and into
// the menu of the canvas. What works everywhere is in shell/input.js.
import { $, $$, ACTIONS, isTopic, item, publicView } from "../core.js";
import { board, changePage, focusOn, showInTree } from "./board.js";
import { contextAt } from "./topics.js";

const STEPS = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };

/** Where an arrow leads on the map. Sideways goes along the threads, up and down through all that is on it. */
function neighbour(key, id, { cards, order, points }) {
  const step = STEPS[key], point = points.get(id), card = cards.find((each) => each.id === id);
  if (key === "ArrowUp" || key === "ArrowDown") return order[order.indexOf(id) + step];
  if (point.row || point.side === -step) return point.parent;
  // Both topics and notes have a side. On a one-card page either arrow can reach it.
  if (point.nucleus) return order.find(child => points.get(child).side === step) ?? order[1];
  // Outwards from a topic at the rim: into it.
  if (card.closed && card.children.length + card.entries.length) showInTree(id);
}

/** What a key does on the map, or nothing. */
function command(key, id) {
  const { map, camera } = board, { pager } = map.cards[0], page = pager && pager.page + (key === "PageUp" ? -1 : 1);
  if (STEPS[key]) return () => focusOn(neighbour(key, id, map));
  return { Home: () => focusOn(map.center), "+": () => camera.zoom(1.2), "=": () => camera.zoom(1.2), "-": () => camera.zoom(1 / 1.2), 0: () => camera.fit(), f: () => camera.fit(id), F: () => camera.fit(id),
    F2: () => { if (!publicView && isTopic(item(id))) ACTIONS["topic-rename"]({ dataset: { id } }); },
    ...(pager && { PageUp: () => { if (page >= 0) changePage(page); }, PageDown: () => { if (page < pager.pages) changePage(page); } }) }[key];
}

document.addEventListener("keydown", (e) => {
  const { key, target } = e;
  if (!board || e.altKey || e.ctrlKey || e.metaKey || $("#dialog").open) return;
  const { stage, map, camera, state } = board, { room } = stage.dataset, within = (selector) => target.closest?.(selector);
  // Some browsers send no event of its own for the menu key.
  if (target === stage && (key === "ContextMenu" || (e.shiftKey && key === "F10"))) {
    const { left, top, width, height } = stage.getBoundingClientRect();
    e.preventDefault();
    return contextAt(stage, { x: left + width / 2, y: top + height / 2 });
  }
  const search = key === "/" && room && !e.defaultPrevented && $("#menu").hidden && !within("input, textarea, select, [contenteditable], #editor, #beside") && $(".reading input[type=search]", stage);
  if (search) { e.preventDefault(); search.focus({ preventScroll: true }); return search.select(); }
  // Also right after a project has been opened, before anything has the focus.
  if ((target !== document.body && !within("#stage")) || within(".collection, .board-temp, .room-nav, select, input")) return;
  let run;
  if (room || within(".board-todos")) run = key === "0" && (() => camera.fit());
  else if (state.framing === "landscape" && STEPS[key]) run = () => {
    const doors = $$(".area:not(.map-area) .zone [data-key]", stage), at = doors.indexOf(target), step = STEPS[key];
    doors.at(at < 0 ? Math.min(0, step) : (at + step) % doors.length)?.focus({ preventScroll: true });
  };
  // A map that is out of sight neither turns its pages nor renames anything.
  else if (state.framing !== "landscape" || "+=-0".includes(key)) {
    const at = within("[data-key]"), id = at ? Number(at.dataset.key) || null : board.focus;
    run = map.points.has(id) && command(key, id);
  }
  if (!run) return;
  e.preventDefault();
  run();
});
