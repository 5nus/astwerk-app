// Arranging the areas. While it lasts each of them lies under a grip that
// moves it and one that sizes it. The to-do list has a grip of its own in the
// overview. Dragging and the arrow keys lead to the same places.
import { $, $$, ACTIONS, popMenu, scoped, stored, t, toast } from "../core.js";
import { layArea, lay } from "./areas.js";
import { board, redraw } from "./board.js";
import { apparent, growth } from "./optics.js";
import { keepOwn, keepsOwn, placeArea, resetArrangement } from "./places.js";
import { MAP_SCALE, dimensions, freePosition, moveSurface } from "./surfaces.js";

export let arranging = false;
let arranged = false;
export const stopArranging = () => { arranging = false; };

// ── The to-do list ──────────────────────────────────────────

const todoKey = (project, portrait) => scoped(`astwerk:tasks:${project}:${portrait ? "phone" : "wide"}`);
/** What the list remembers of itself: the place somebody gave it, and whether it is folded. */
export function savedTodo(project, { portrait, todo }) {
  const key = todoKey(project, portrait);
  return todo?.storageKey === key ? todo : stored.read(key);
}
/** Remembers it as it is, for this page or for good. */
export function keepTodo(project, state, { x, y, closed, pinned, width }, lasting = true) {
  const key = todoKey(project, state.portrait);
  state.todo = { storageKey: key, version: 2, x, y, closed, pinned, width };
  if (lasting) stored.write(key, state.todo);
}
/** Drops the list somewhere. The view stays: what was just let go lies under the pointer. */
function dropTodo(todo, dx, dy) {
  const { project, state, stage, map, camera } = board, { width } = todo;
  moveSurface(todo, proposal(todo, dx, dy));
  Object.assign(todo, { pinned: true, preferred: { x: todo.x, y: todo.y }, standardWidth: width, stackedWidth: width });
  keepTodo(project, state, todo);
  lay(stage, map);
  camera.update(map, false);
}

// ── All areas ───────────────────────────────────────────────

/** Where an area comes to lie, or how large it gets, when a grip is pulled this far. The way is in pixels of the screen, and nothing ever covers another area. */
function proposal(area, dx, dy, sizing = false) {
  const scale = apparent(board.state.z), size = sizing && dimensions(area, area.width + dx / scale, area.tall + dy / scale), by = sizing ? 0 : 1 / scale;
  return { ...freePosition({ ...area, ...size }, area.x + dx * by, area.y + dy * by, board.map.areas), ...size };
}
function place(area, dx, dy, sizing) {
  const { project, state } = board, { key, field, width, tall } = area, at = proposal(area, dx, dy, sizing), scale = at.scale ?? area.scale;
  placeArea(project, state.portrait, key, key === "map" ? { version: 2, scale: scale / MAP_SCALE, x: at.x - field.left * scale, y: at.y - field.top * scale } : { width, height: tall, ...at, version: 2 });
  if (area.pinned) keepTodo(project, state, { ...area, pinned: false });
  delete state.framing;
  arranged = true;
  redraw();
}

const GRIPS = ".landmark-grip, .arrange-grip, .size-grip", WAYS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
/** An edge catches at that of another area from this distance on, in pixels at any zoom. */
const CATCH = 10;

export function bindGrips(stage) {
  let drag = null;
  const guide = (edge, at) => { if (at === null) stage.style.removeProperty(`--guide-${edge}`); else stage.style.setProperty(`--guide-${edge}`, `${at}px`); };
  const about = (el) => {
    const grip = el.closest(GRIPS), host = grip?.closest(".area"), landmark = !!grip?.matches(".landmark-grip");
    return grip && !(landmark && stage.dataset.room) && { grip, host, landmark, sizing: grip.matches(".size-grip"), area: board.map.areas.find(({ key }) => key === host.dataset.zone) };
  };
  const drop = ({ landmark, area, sizing }, dx, dy) => (landmark ? dropTodo(area, dx, dy) : place(area, dx, dy, sizing));
  /** Measured once, so the way an edge has to come stays the same however far the canvas is away. */
  function catching(host, grip) {
    const box = grip.getBoundingClientRect(), origin = stage.getBoundingClientRect(), others = $$(".zone", stage).filter((zone) => !host.contains(zone)).map((zone) => zone.getBoundingClientRect());
    return (edge, way) => {
      const at = box[edge] + way, near = others.map((other) => other[edge]).sort((a, b) => Math.abs(a - at) - Math.abs(b - at))[0], caught = Math.abs(near - at) <= CATCH;
      guide(edge, caught ? near - origin[edge] : null);
      return caught ? near - box[edge] : way;
    };
  }
  function end() {
    const last = drag;
    drag = null;
    stage.classList.remove("moving");
    guide("left", null);
    guide("top", null);
    if (last) last.host.style.translate = "";
    return last;
  }
  stage.addEventListener("pointerdown", (e) => {
    const next = !drag && !e.button && e.isPrimary && about(e.target);
    if (!next) return;
    const { grip, host, landmark, sizing } = next;
    // Neither the camera nor a resting finger takes this touch.
    if (!landmark) e.stopPropagation();
    drag = { ...next, pointer: e.pointerId, x: e.clientX, y: e.clientY, way: [0, 0], catching: landmark || sizing ? (_, way) => way : catching(host, grip) };
    grip.setPointerCapture(e.pointerId);
    stage.classList.add("moving");
  }, true);
  stage.addEventListener("pointermove", (e) => {
    if (e.pointerId !== drag?.pointer) return;
    const { area, host, sizing } = drag, { z } = board.state, g = growth(z), [dx, dy] = drag.way = [drag.catching("left", e.clientX - drag.x), drag.catching("top", e.clientY - drag.y)];
    const at = proposal(area, dx, dy, sizing), x = (at.x - area.x) * g, y = (at.y - area.y) * g;
    // Where another area is in the way, the line it would have met says nothing.
    if (Math.abs(x * z - dx) > 1) guide("left", null);
    if (Math.abs(y * z - dy) > 1) guide("top", null);
    host.style.translate = `${x}px ${y}px`;
    if (!sizing) return;
    const shown = { ...area, ...at };
    moveSurface(shown, area);
    layArea(host, shown);
  });
  stage.addEventListener("pointercancel", (e) => { if (e.pointerId === drag?.pointer) { end(); lay(stage, board.map); } });
  stage.addEventListener("lostpointercapture", (e) => {
    if (e.pointerId !== drag?.pointer) return;
    const last = end(), [dx, dy] = last.way;
    if (dx || dy) drop(last, dx, dy);
  });
  stage.addEventListener("keydown", (e) => {
    const way = WAYS[e.key], at = way && about(e.target);
    if (!at) return;
    e.preventDefault();
    e.stopPropagation();
    const step = at.landmark ? 24 * apparent(board.state.z) : 40;
    drop(at, way[0] * step, way[1] * step);
  });
}

/** The menu of the canvas while the areas are arranged: what the arrangement applies to, and the way out. */
export function arrangeMenu(point) {
  const own = keepsOwn(board.project), scope = (label, to) => ({ label, icon: own === (to === "own") ? "check" : "none", act: "arrange-scope", data: { scope: to } });
  popMenu(board.stage, [scope(t("For all projects"), "shared"), scope(t("Only for this project"), "own"), "-",
    { label: t("Original arrangement"), icon: "back", act: "arrange-reset" }, { label: t("Finish arranging"), icon: "x", act: "arrange-done" }], point);
}

Object.assign(ACTIONS, {
  arrange: () => {
    const { state } = board;
    delete state.section;
    state.framing = "board";
    [arranging, arranged] = [true, false];
    redraw();
  },
  "arrange-done": () => {
    arranging = false;
    redraw();
    if (arranged) toast(keepsOwn(board.project) ? t("This arrangement applies only to this project.") : t("This arrangement applies to all projects."));
  },
  "arrange-settings": (el) => { const { left: x, top: y } = el.getBoundingClientRect(); arrangeMenu({ x, y }); },
  "arrange-scope": ({ dataset: { scope } }) => { keepOwn(board.project, scope === "own"); redraw(); },
  "arrange-reset": () => {
    const { project, state, map } = board, todo = map.areas.find(({ pinned }) => pinned);
    resetArrangement(project, state.portrait);
    if (todo) keepTodo(project, state, { ...todo, pinned: false });
    arranged = true;
    redraw();
  },
  "toggle-todos": () => {
    const { project, state, map, camera } = board, todo = map.areas.find(({ key }) => key === "todo"), { closed } = todo, focused = document.activeElement?.dataset.act === "toggle-todos";
    keepTodo(project, state, { ...todo, closed: !closed });
    if (!closed) state.framing = "board";
    redraw();
    if (closed) camera.enter(todo);
    else camera.board();
    if (focused) $('[data-act="toggle-todos"]', board.stage)?.focus({ preventScroll: true });
  },
});
