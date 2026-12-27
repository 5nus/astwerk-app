// What hands do to the canvas: the wheel, a pointer that drags, two fingers,
// one that rests, and the space bar. Each becomes a wish to the camera.
import { $, publicView } from "../core.js";
import { routeWheel } from "./scroll.js";

/** A finger that rests this long opens a menu; from this way on a pointer drags. Both in the units of the browser. */
const REST = 500, DRAG = 5;

/**
 * `hold(target, point)` opens the menu of a resting finger, `zoomed` is that of the camera. With `arriving` somebody has just
 * gone to another centre: the rest of the gesture that led there must not zoom on through it.
 */
export function bindGestures(stage, state, camera, { hold, zoomed, arriving }) {
  const { signal, fingers } = camera, has = (name) => stage.classList.contains(name);
  let dragged = false, direct = false, origin, resting = 0, pinch = null, path = [], quiet = arriving ? performance.now() + 650 : 0;
  const latest = quiet + 900;
  /** Counted from the middle of the window, as the camera does. */
  const at = ({ clientX, clientY }, { left, top } = stage.getBoundingClientRect()) => ({ x: clientX - left - camera.width / 2, y: clientY - top - camera.height / 2 });

  stage.addEventListener("wheel", (e) => {
    const { deltaX, deltaY, deltaMode, shiftKey } = e, command = e.ctrlKey || e.metaKey, space = has("hand-mode");
    // Momentum from the room somebody has left neither moves the canvas nor opens what passes below.
    if (has("moving") || (camera.flying && ["board", "landscape"].includes(state.framing))) return e.preventDefault();
    const hit = document.elementFromPoint(e.clientX, e.clientY);
    // Within a room all of it belongs to the room, never to the camera behind.
    if (camera.room) { if (camera.flying || !routeWheel(stage, e, hit)) e.preventDefault(); return; }
    const room = deltaY && !shiftKey && !space && !has("arranging") && (!command || deltaY < 0) && camera.roomAt(hit);
    if (room) { e.preventDefault(); e.stopPropagation(); return camera.enter(room); }
    if (routeWheel(stage, e, hit)) return camera.rest();
    e.preventDefault();
    const now = performance.now(), unit = [1, 16, camera.height][deltaMode], delta = deltaY * unit;
    if (now < quiet) { quiet = Math.min(latest, now + 180); return; }
    if (!command && (shiftKey || deltaX || space)) return camera.pan((deltaX || (shiftKey ? deltaY : 0)) * unit, shiftKey ? 0 : delta);
    // It goes into a topic or out of it the moment it crosses the threshold, before it gets any further. It keeps the area it began in.
    const host = delta < 0 ? e.target : null, { key } = camera.area;
    camera.follow(Math.exp(-delta * (e.ctrlKey ? .006 : .0018)), at(e), shiftKey ? null : (z) => zoomed(z, host, key, z <= camera.smallest));
  }, { passive: false });

  const grasp = () => {
    const [a, b] = fingers.values();
    const middle = at({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 }, origin);
    return { ...middle, wide: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
  };
  stage.addEventListener("pointerdown", (e) => {
    const { target, button, pointerId, clientX: x, clientY: y } = e, mouse = e.pointerType === "mouse";
    if (camera.room || fingers.size >= 2) return;
    camera.catch();
    path = [];
    // A new touch or click counts again, wherever it lands.
    if (!fingers.size) dragged = false;
    if (button > 1 || target.closest(`.board-ui, .todo-grip, .node-tools [data-act="add-menu"]${mouse && !button ? ", button, .board-scroll, .board-todos, .board-temp, .collection" : ""}`)) return;
    if (!fingers.size) {
      direct = !publicView && e.pointerType === "touch";
      if (direct) camera.rest();
    }
    fingers.set(pointerId, { x, y });
    clearTimeout(resting);
    // The rest of a touch that opened a menu neither pans nor clicks.
    if (hold && !mouse && fingers.size === 1) resting = setTimeout(() => { fingers.delete(pointerId); dragged = true; hold(target, { x, y }); }, REST);
    if (fingers.size === 2) {
      origin = stage.getBoundingClientRect();
      const from = grasp(), { left, top } = origin;
      dragged = true;
      pinch = { x: state.x, y: state.y, z: state.z, from };
      if (!direct) pinch.host = document.elementFromPoint(left + camera.width / 2 + from.x, top + camera.height / 2 + from.y);
    }
    if (!target.closest("button, [data-scroll-zone]")) stage.setPointerCapture(pointerId);
  });
  stage.addEventListener("pointermove", (e) => {
    const last = fingers.get(e.pointerId);
    if (!last) return;
    const { clientX: x, clientY: y } = e;
    if (!dragged && Math.hypot(x - last.x, y - last.y) < DRAG) return;
    clearTimeout(resting);
    dragged = true;
    if (!has("panning")) stage.classList.add("panning");
    if (!stage.hasPointerCapture(e.pointerId)) stage.setPointerCapture(e.pointerId);
    if (fingers.size === 1) {
      fingers.set(e.pointerId, { x, y });
      if (!direct) path = [...path, { x, y, time: performance.now() }].slice(-12);
      return camera.pan(last.x - x, last.y - y);
    }
    const from = !direct && grasp();
    fingers.set(e.pointerId, { x, y });
    const to = grasp();
    if (direct) return camera.pinch(pinch, to);
    const view = camera.zoomOn(state, (state.z * to.wide) / from.wide, from);
    camera.move({ x: view.x - (to.x - from.x) / view.z, y: view.y - (to.y - from.y) / view.z, z: view.z });
  });
  /** The map keeps the speed it had in the last tenth of a second. */
  function letGo() {
    const now = performance.now(), recent = path.filter(({ time }) => now - time < 100), first = recent[0], last = recent.at(-1), time = last?.time - first?.time;
    path = [];
    if (recent.length > 2 && time >= 12) camera.glide((last.x - first.x) / time, (last.y - first.y) / time);
  }
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) stage.addEventListener(type, (e) => {
    if ((type === "lostpointercapture" && e.target !== stage) || !fingers.delete(e.pointerId)) return;
    clearTimeout(resting);
    // Lifting a finger ends its movement. Only a deliberate tap opens another view.
    if (direct || type !== "pointerup") pinch = null;
    if (fingers.size) return;
    if (pinch) camera.settled(state.z, state.z > pinch.z ? pinch.host : null);
    else if (!direct && dragged && type === "pointerup" && !has("hand-mode") && !has("arranging")) {
      const room = camera.filled;
      if (room) camera.enter(room);
      else letGo();
    }
    pinch = null;
    stage.classList.remove("panning");
    setTimeout(() => { if (!fingers.size) dragged = false; });
  });
  stage.addEventListener("click", (e) => { if (dragged && e.detail) { e.preventDefault(); e.stopPropagation(); } }, true);

  // While the space bar is held, the pointer drags the canvas wherever it lands.
  addEventListener("keydown", (e) => {
    const { target } = e;
    if (e.code !== "Space" || camera.room || e.altKey || e.metaKey || e.ctrlKey || e.defaultPrevented || $("dialog[open]")) return;
    if ((target !== document.body && !stage.contains(target)) || target.closest("input, textarea, select, [contenteditable], a, button:focus-visible")) return;
    e.preventDefault();
    stage.classList.add("hand-mode");
  }, { signal });
  addEventListener("keyup", (e) => { if (e.code === "Space") stage.classList.remove("hand-mode"); }, { signal });
  addEventListener("blur", () => { fingers.clear(); pinch = null; clearTimeout(resting); stage.classList.remove("panning", "hand-mode"); }, { signal });
  signal.addEventListener("abort", () => clearTimeout(resting));
}
