// The camera over the whiteboard: a point of the board and a scale, kept for
// every project as long as the tab is open. When it moves, only the transform
// of #world changes; a new scale also writes the few numbers of optics.js.
// What hands do to it is in gestures.js.
import { $, drawnSite, hydrate, moves, refitMenu, scoped, touchApp } from "../core.js";
import { LIMIT, WIDTH, between, branchBounds, extent, fit, frameOf, target } from "./geometry.js";
import { apparent, atRest, growth, level, optics, scaleFor } from "./optics.js";

export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// ── What is remembered ──────────────────────────────────────

const KEY = scoped("astwerk:boards:canvas-v5"), OLDER = ["canvas-v4", "canvas-v3", "canvas-v2", "studio"].map((name) => scoped(`astwerk:boards:${name}`));
const KEPT = ["x", "y", "z", "last", "portrait", "stacked", "shallow", "size", "section", "framing", "fromLandscape"];
const sessions = new Map();
try {
  const now = sessionStorage.getItem(KEY), saved = now ?? OLDER.map((key) => sessionStorage.getItem(key)).find(Boolean);
  for (const [id, state] of JSON.parse(saved ?? "[]")) {
    if (![state.x, state.y, state.z].every(Number.isFinite) || state.z <= 0) continue;
    // On an older board a free camera may look into empty space: it is fitted once, its path and its pages stay.
    sessions.set(id, { ...state, fresh: now === null, section: state.section === "media" ? "documents" : state.section, pages: new Map(state.pages), collections: new Map(state.collections) });
  }
} catch { /* without storage a view lasts as long as the page */ }

/**
 * How somebody left the board of a project: { x, y, z } and either `framing`, which follows the window, or `section`, an open room.
 * `pages` holds the page of each topic, `collections` what the rooms remember, `fresh` says that nothing has been fitted yet.
 */
export function session(id) {
  const state = sessions.get(id) ?? { x: 0, y: 0, z: 1, fresh: true, pages: new Map(), collections: new Map() };
  sessions.delete(id);
  sessions.set(id, state);
  return state;
}
let saving;
function save() {
  clearTimeout(saving);
  const recent = [...sessions].slice(-30).map(([id, state]) => [id, { ...Object.fromEntries(KEPT.map((name) => [name, state[name]])), pages: [...state.pages].slice(-60), collections: [...state.collections] }]);
  try { sessionStorage.setItem(KEY, JSON.stringify(recent)); } catch { /* full or forbidden */ }
}
export function rememberView() { clearTimeout(saving); saving = setTimeout(save, 180); }
// A reload may come before the next saving.
addEventListener("pagehide", save);

// ── Views ───────────────────────────────────────────────────

/** Down to this scale a topic is shown with its whole family. */
export const LEAST = .36;
/** The pages of a topic stand at the foot of the map on a phone. */
const foot = (map) => (map.portrait && map.cards[0].pager ? 88 : 0);

/** How a whole map lies in a window of this size, for the camera and for whatever has to know before it gets there. */
export function mapFrame(map, w, h, least = 0, cap = Infinity) {
  // Topics alone may fill a wide window, still without a preview or a step into one of them.
  const most = map.cards.length > 1 && !map.leaves.length ? 1.3 : 1.12, limit = (z) => Math.max(map.portrait ? 0 : least, Math.min(cap, z));
  const frame = (far) => fit(extent(map, far), w, h - foot(map), most);
  // The cards grow with the distance, and the distance with the cards.
  let view = frame(0);
  for (let round = 0; round < 4; round++) view = frame(optics(limit(view.z)).far);
  return { ...view, z: atRest(limit(view.z)) };
}

const around = (boxes) => ({ left: Math.min(...boxes.map((box) => box.left)), right: Math.max(...boxes.map((box) => box.right)), top: Math.min(...boxes.map((box) => box.top)), bottom: Math.max(...boxes.map((box) => box.bottom)) });
// The camera counts the growth of the areas in, `inside` is the plain board that all of them share.
const inside = ({ x, y, z }) => { const g = growth(z); return { x: x / g, y: y / g, z: z * g }; };
const outside = ({ x, y, z: e }) => { const z = scaleFor(e), g = growth(z); return { x: x * g, y: y * g, z }; };

/** How far the camera lags behind the wheel, and how long a map glides that was let go, in milliseconds. */
const LAG = 55, GLIDE = 230;

/**
 * Mounts the camera of a stage. `state` comes from session(), `map` from layout() and arrange().
 * `on` hears about it: `view(now, before)` when another room or framing shows, both { framing, room, reading, flying };
 * `form(w, h, kept)` when the window may suit another arrangement of the rooms;
 * `zoomed(z, host, area, atEnd)` when somebody zoomed on purpose, onto `host` or out.
 * `arrive` { least, cap } frames a centre that somebody just went to.
 */
export function mountCamera(stage, state, map, on, { width, height, arrive = null }) {
  const world = $("#world", stage), listening = new AbortController(), written = {};
  // The window with the height an open room has below its bar, the areas, and what they cover.
  let w, h, deep, areas, centre, todo, box, rooms, smallest;
  // Where a flight ends, the view that the key for fitting returns to, and the wheel somebody still turns.
  let destination = null, previous = null, wheel = null, gliding = false;
  let frame = 0, painting = 0, settling = 0, approach = null, painted, shown = {};

  const openRoom = () => state.section ?? (state.framing === "todo" && todo && !todo.closed ? "todo" : "");
  /** The area in the middle of a view, or the closest one. */
  function areaAt(view) {
    const { x, y } = inside(view), away = ({ zone }) => Math.hypot(Math.max(0, zone.left - x, x - zone.right), Math.max(0, zone.top - y, y - zone.bottom));
    return areas.reduce((best, area) => (away(area) < away(best) ? area : best));
  }
  /** The room whose surface an element belongs to, if it can be entered. */
  const roomAt = (el) => { const key = el?.closest("[data-scroll-zone]")?.dataset.zone; return areas.find((area) => area.key === key && !area.closed); };

  // The map has coordinates of its own, because it can be moved and scaled on the board.
  const ofMap = ({ x, y, z }) => outside({ x: centre.dx + x * centre.scale, y: centre.dy + y * centre.scale, z: z / centre.scale });
  const onMap = () => { const { x, y, z } = inside(state); return { x: (x - centre.dx) / centre.scale, y: (y - centre.dy) / centre.scale, z: z * centre.scale }; };
  function family(least, cap) {
    const view = mapFrame(map, w, h - 48, least, cap);
    return { ...view, y: view.y + (foot(map) ? -24 : 24) / view.z };
  }
  const close = (area) => outside(fit(area.box, w + (w > 640 ? 32 : 8), h + 40));
  /** An open room fills the window by laying out its inside anew. It never covers its neighbours, not even on a phone. */
  function reading(room) {
    if (room.closed) return close(room);
    const z = Math.min(apparent(LIMIT), Math.max(w / room.width, deep / room.height));
    return outside({ x: room.x + room.width / 2, y: room.y + room.height / 2 - (h - deep) / (2 * z), z });
  }
  /** The views that follow the window, by the name of their framing. */
  const views = {
    map: () => ofMap(family()),
    todo: () => reading(todo),
    board() {
      // The raised title takes up to 12 of the outer pixels on a phone, and a bar floats at the foot.
      const pad = w <= 640 ? 20 : 22, bar = stage.classList.contains("arranging") ? 68 : 56;
      const z = Math.min(apparent(LIMIT), Math.max(1, w - 2 * pad) / (box.right - box.left), Math.max(1, h - 2 * pad - bar) / (box.bottom - box.top));
      return outside({ x: (box.left + box.right) / 2, y: (box.top + box.bottom + bar / z) / 2, z });
    },
    landscape() {
      if (areas.length === 1) return views.map();
      // A folded list keeps the place of the open one, so its sign and its name stay where they are.
      const bounds = around(areas.slice(1).map(({ zone, tall, height }) => ({ ...zone, top: zone.top - (tall - height) / 2, bottom: zone.bottom + (tall - height) / 2 })));
      const bar = map.shallow ? 44 : 56, names = map.shallow || map.stacked ? 0 : clamp(760 - h, 0, 50), view = fit(bounds, w, h - bar - names);
      return outside({ ...view, y: view.y + bar / 2 / view.z });
    },
  };

  /** A point on the sheet follows the pointer, or the moving midpoint of two fingers. */
  function zoomOn(base, to, point = { x: 0, y: 0 }, fingers) {
    const z = clamp(to, Math.min(smallest, base.z), LIMIT), f = growth(z) / growth(base.z);
    const { x, y } = fingers ?? point;
    const view = { x: (base.x + point.x / base.z) * f - x / z, y: (base.y + point.y / base.z) * f - y / z, z };
    return !fingers && to < base.z ? gather(view, base.z) : view;
  }
  /** Zooming out ends with the whole board, wherever it began: on the last stretch the canvas glides into the middle. */
  function gather({ x, y, z }, before) {
    if (z <= smallest) return views.board();
    const rest = (scale) => clamp(Math.log(scale / smallest) / Math.log(1.25), 0, 1), k = rest(before) && rest(z) / rest(before);
    if (k === 1) return { x, y, z };
    const g = growth(z), narrow = w <= 640, pull = (at, low, high, size, pad, more = 0) => {
      const a = high * g - (size / 2 - pad - more) / z, b = low * g + (size / 2 - pad) / z, to = clamp(at, Math.min(a, b), Math.max(a, b));
      return to + (at - to) * k;
    };
    return { x: pull(x, box.left, box.right, w, narrow ? 16 : 40), y: pull(y, box.top, box.bottom, h, narrow ? 62 : 78, foot(map)), z };
  }

  // ── Drawing ──

  const mark = (name, value) => { if (stage.dataset[name] !== String(value)) stage.dataset[name] = value; };
  function paint() {
    painting = 0;
    // An edge of the sheet stays in sight after a long drag or a deletion.
    const edge = Math.min(42, w / 4, h / 4), g = growth(state.z), right = (w / 2 - edge) / state.z, down = (h / 2 - edge) / state.z;
    state.x = clamp(state.x, box.left * g - right, box.right * g + right);
    state.y = clamp(state.y, box.top * g - down, box.bottom * g + down);
    const { x, y, z } = state;
    // The illustrated portrait map has a single drawing plane while it fills the frame.
    // Keep board coordinates for hit testing, zooming and travel between rooms.
    const view = drawnSite && map.portrait && !destination && !state.section && state.framing === "map" ? onMap() : state;
    world.style.transform = `translate(${w / 2 - view.x * view.z}px,${h / 2 - view.y * view.z}px) scale(${view.z})`;
    if (painted !== z) magnify(painted = z, g);
    // The middle between the rooms and its arms are left out as long as they are far away.
    const remote = rooms.left > (x + w / (2 * z)) / g + 1000 || rooms.top > (y + h / (2 * z)) / g + 1000;
    stage.classList.toggle("remote-hub", remote);
    if (approach && (!remote || openRoom())) { const mount = approach; approach = null; mount(); }
    mark("focus", areaAt(state).key);
    mark("atLimit", z <= smallest + 1e-8);
    // Who reaches the end by hand sees the whole board, which then follows the window. Moved aside at that scale it stays free.
    if (!destination && !state.framing && !state.section && z === smallest) { const end = views.board(); if (x === end.x && y === end.y) state.framing = "board"; }
    const room = openRoom(), now = { framing: destination ? "" : state.section ? "section" : state.framing ?? "", room: destination ? "" : room, reading: room, flying: !!destination };
    if (Object.keys(now).some((name) => now[name] !== shown[name])) { const before = shown; on.view(shown = now, before); }
    rememberView();
  }
  /** Every element grows within its own place. That depends on the scale alone, so moving touches nothing but the transform. */
  function magnify(z, g) {
    const e = z * g, seen = optics(e * centre.scale), depth = level(e * centre.scale);
    world.classList.toggle("show-inside", seen.open > 0);
    // `unit` is one pixel of the screen, measured inside an area.
    for (const [name, value] of Object.entries({ area: g, unit: 1 / e, ...seen })) {
      const text = value.toFixed(4);
      if (written[name] !== text) world.style.setProperty(`--o-${name}`, written[name] = text);
    }
    if (world.dataset.level === depth) return;
    world.dataset.level = depth;
    if (depth === "detail") hydrate(world);
  }

  // ── Moving ──

  const place = ({ x, y, z }) => Object.assign(state, { x, y, z });
  function run(step) {
    frame = requestAnimationFrame(function tick(now) {
      const on = step(now);
      paint();
      if (on) frame = requestAnimationFrame(tick);
    });
  }
  function halt() {
    clearTimeout(settling);
    cancelAnimationFrame(frame);
    destination = wheel = null;
    gliding = false;
    stage.classList.remove("wheel-zoom");
  }
  /** Goes to a view, at once or in flight. Whatever moved before gives way; `keep` leaves the view that a key returns to. */
  function move(next, fly = false, keep = false) {
    for (const name of ["editorReturn", "section", "framing"]) delete state[name];
    if (!keep) previous = null;
    halt();
    if (fly && moves()) return cross(next);
    place(next);
    painting ||= requestAnimationFrame(paint);
  }
  /** Between distant areas a flight rises first, until both ends and the way between them are in view. */
  function cross(next) {
    const from = inside(state), to = inside(next), there = areaAt(next), low = Math.min(from.z, to.z), far = Math.max(Math.abs(from.x - to.x) / w, Math.abs(from.y - to.y) / h);
    // Between the map and the rooms it needs only that way. The farthest view is left to the overview.
    const transfer = { map: there !== centre, landscape: there === centre }[stage.dataset.framing] && far > 0, height = transfer ? low * .75 : there !== areaAt(state) && far * low > 1 && 1 / far;
    const via = height && Math.max(apparent(smallest), height), time = via ? 480 : Math.min(380, 210 + 110 * Math.abs(Math.log(to.z / from.z))), dip = via && Math.log(Math.sqrt(from.z * to.z) / via);
    const start = performance.now();
    destination = next;
    run((now) => {
      const t = clamp((now - start) / time, 0, 1), u = t * t * (3 - 2 * t);
      if (t === 1) { destination = null; place(next); return false; }
      place(outside(via ? { x: from.x + (to.x - from.x) * u, y: from.y + (to.y - from.y) * u, z: from.z * (to.z / from.z) ** u * Math.exp(-4 * dip * u * (1 - u)) } : between(from, to, 1 - (1 - t) ** 3)));
      return true;
    });
  }
  /** A step that the same key takes back. */
  function step(next) {
    const { x, y, z, framing } = state;
    if (Math.abs(z - next.z) > .001 || Math.hypot(x - next.x, y - next.y) * z > 1) previous = { x, y, z, framing };
    move(next, true, true);
  }
  /** Once a zoom rests it leads into the room or the topic it was meant for. A fit or a resize never changes what it fits. */
  function settled(z, host) {
    clearTimeout(settling);
    settling = setTimeout(() => {
      if (camera.fingers.size || !stage.isConnected || openRoom()) return;
      const room = roomAt(host);
      if (room) camera.enter(room);
      else on.zoomed(z, host, areaAt(state).key, z <= smallest);
    }, 170);
  }

  // ── The window ──

  function take(next) {
    map = next;
    ({ areas } = map);
    [centre] = areas;
    todo = areas.find(({ key }) => key === "todo");
  }
  function measure() {
    [box, rooms] = [areas, areas.slice(1)].map((list) => around(list.map(({ zone }) => zone)));
    smallest = views.board().z;
    painted = undefined;
  }
  /** Takes over the size of the window or a map drawn anew, and fits again what was fitted before. */
  function settle({ width = stage.clientWidth, height = stage.clientHeight, anew = false, arrive = null } = {}) {
    const changed = anew || w !== width || h !== height;
    // On a free mobile canvas the top stays put when the browser reveals or hides its bars.
    if (touchApp && w === width && h !== height && !state.framing && !state.section && !destination) state.y += (height - h) / (2 * state.z);
    [w, h] = [width, height];
    // A free camera keeps the arrangement it looks at.
    if (changed) on.form(w, h, state.fresh || state.section || state.framing ? {} : { stacked: state.stacked, shallow: state.shallow });
    Object.assign(state, { stacked: map.stacked, shallow: map.shallow });
    // The names of the rooms share a line with the tools of the open one where both fit. Else they have a line above it.
    const roomy = w >= 1040 && h > 520;
    deep = Math.max(1, h - (roomy ? 0 : h <= 480 ? 40 : 52));
    stage.classList.toggle("roomy", roomy);
    stage.style.setProperty("--read-width", `${w}px`);
    stage.style.setProperty("--read-height", `${deep}px`);
    measure();
    const room = state.framing === "todo" ? todo : areas.find(({ key }) => key === state.section);
    if (changed && destination && (room || state.framing)) { cancelAnimationFrame(frame); destination = null; }
    if (arrive) {
      // The title stays readable, and still no closer than a step into the next topic.
      delete state.section;
      delete state.framing;
      place(ofMap(map.portrait ? family(arrive.least, arrive.cap) : mapFrame(map, w, h, arrive.least, arrive.cap)));
    } else if (!destination) {
      if (room) place(reading(room));
      else if (state.fresh || views[state.framing]) place((views[state.framing] ?? views[state.framing = "map"])());
      else if (state.z < smallest) place(views.board());
    }
    state.fresh = false;
    paint();
    refitMenu(stage);
  }
  /** Opening the editor narrows the board before the browser says so. */
  const followWindow = () => { if (stage.clientWidth !== w || stage.clientHeight !== h) settle(); };

  const camera = {
    /** Ends with the camera; every listener on its behalf hangs on it. */
    signal: listening.signal,
    /** The pointers that hold the canvas, by their id. */
    fingers: new Map(),
    get flying() { return !!destination; },
    get height() { return h; },
    get width() { return w; },
    get smallest() { return smallest; },
    /** Whether fitting leads back to the view before it. */
    get returns() { return !!previous; },
    /** The room that is open, or "". */
    get room() { return openRoom(); },
    get area() { return areaAt(state); },
    /** The room that fills most of the view and holds its middle. */
    get filled() {
      const area = areaAt(state), { x, y, z } = inside(state), { box, width, height } = area;
      return area !== centre && !area.closed && Math.min((width * z) / w, (height * z) / h) >= .65 && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom && area;
    },
    roomAt, settled, zoomOn, move,

    /** A map drawn anew, in a window that is still as large if `sized`. Without `fitting` the view stays, as after moving a room by hand. */
    update(next, fitting = true, sized = false) {
      take(next);
      if (fitting) return settle({ ...(sized && { width: w, height: h }), anew: true });
      previous = null;
      delete state.framing;
      measure();
      paint();
    },
    /** Runs once the rooms come close enough to be seen. */
    onApproach(mount) { if (stage.classList.contains("remote-hub")) approach = mount; else mount(); },
    snapshot() { const { x, y, z } = destination ?? state; return { x, y, z, framing: state.framing }; },
    restore(view) {
      followWindow();
      move(views[view.framing]?.() ?? view, true);
      if (view.framing) state.framing = view.framing;
    },

    pan(dx, dy) { move({ x: state.x + dx / state.z, y: state.y + dy / state.z, z: state.z }); },
    /** A pinch scales the visible drawing from its starting span, independent of how the two pointers report their moves. */
    pinch(base, to) {
      const { from } = base;
      const z = from.wide === to.wide ? base.z : scaleFor(apparent(base.z) * to.wide / from.wide);
      move(zoomOn(base, z, from, to));
    },
    /** A key zooms about the middle. Presses add up, also in flight. */
    zoom(factor) {
      const base = destination ?? state, next = zoomOn(base, base.z * factor), { left, top } = stage.getBoundingClientRect();
      move(next, true);
      settled(next.z, factor > 1 ? document.elementFromPoint(left + w / 2, top + h / 2) : null);
    },
    /**
     * A wheel asks for a scale, and the camera follows with a short lag that no frame rate changes. `act` hears the
     * scale on the screen, not the one asked for: a threshold counts when it is seen.
     */
    follow(factor, point, act) {
      const last = wheel, to = (last?.z ?? state.z) * factor;
      if (!moves()) { move(zoomOn(state, to, point)); return act?.(state.z); }
      if (!last) move(state);
      if (state.z <= smallest && to < state.z) { move(views.board()); return act?.(state.z); }
      wheel = { z: clamp(to, Math.min(smallest, state.z), LIMIT), point, act, time: last?.time ?? performance.now() };
      if (last) return;
      stage.classList.add("wheel-zoom");
      frame = requestAnimationFrame(function tick(now) {
        const { z, point: at, act: tell, time } = wheel, rest = Math.log(z / state.z) * Math.exp(-clamp(now - time, 1, 50) / LAG), there = Math.abs(rest) < .0015;
        wheel.time = now;
        place(zoomOn(state, there ? z : z * Math.exp(-rest), at));
        paint();
        if (there) halt();
        else frame = requestAnimationFrame(tick);
        tell?.(state.z);
      });
    },
    /** Another part took the wheel: nothing goes on by itself. */
    rest() { clearTimeout(settling); if (wheel) move(state); },
    /** A map that is let go glides on and settles, like cloth pushed across a table. The speed is in pixels per millisecond. */
    glide(vx, vy) {
      const speed = Math.hypot(vx, vy), f = Math.min(1, 2.6 / speed), { x, y, z } = state, start = performance.now();
      if (speed < .12 || !moves()) return;
      gliding = true;
      run((now) => {
        const rest = Math.exp(-Math.max(0, now - start) / GLIDE), way = (f * GLIDE * (1 - rest)) / z;
        place({ x: x - vx * way, y: y - vy * way, z });
        return (gliding = rest * speed * f * GLIDE > .4);
      });
    },
    catch() { if (gliding) { cancelAnimationFrame(frame); gliding = false; } },

    /** Into a room, by its key. */
    enter({ key }) {
      const room = areas.find((area) => area.key === key);
      if (!room || stage.classList.contains("arranging")) return;
      stage.classList.remove("hand-mode");
      if (!openRoom()) state.fromLandscape = state.framing === "landscape";
      // From one room to the next nothing flies, so the names above them stay where they are.
      move(reading(room), !stage.dataset.room);
      if (key === "todo") state.framing = "todo";
      else state.section = key;
    },
    /** Out of a room to where it was entered from, or out to the whole board. Says whether there was a way. */
    leave() {
      if (state.framing === "board" || stage.classList.contains("arranging")) return false;
      if (openRoom() && state.fromLandscape) camera.landscape();
      else camera.board(false);
      return true;
    },
    /** The whole board. The key for fitting leads back from there, but not into a room: leaving one is final. */
    board(back = true) {
      if (back && !openRoom()) step(views.board());
      else move(views.board(), true);
      state.framing = "board";
    },
    landscape() {
      move(views.landscape(), true);
      state.framing = "landscape";
    },
    /** The whole map. On the way out of a topic the view never comes closer. */
    overview(out = false) {
      const view = views.map();
      move(out && state.z < view.z ? { ...view, z: Math.max(state.z, smallest) } : view, true);
      if (!out) state.framing = "map";
    },
    /** Fits a branch, or what lies in the middle of the view. The next time it leads back. */
    fit(id = null) {
      if (openRoom()) return camera.leave();
      if (id !== null) return move(id === map.center ? views.map() : ofMap(fit(branchBounds(map, id), w, h)), true);
      if (previous) {
        const { framing, ...view } = previous;
        move(view, true);
        if (framing) state.framing = framing;
        return;
      }
      const area = areaAt(state);
      if (area !== centre && !area.closed) return camera.enter(area);
      step(area === centre ? views.map() : close(area));
    },
    /** To a card of the map: the family around the centre, or one branch. `out` never comes closer. */
    focus(id, fly, out) {
      const card = map.cards.find((each) => each.id === id), core = id === map.center;
      if (!card) return;
      const view = core ? family() : fit(branchBounds(map, id), w, h);
      if (out) return move(ofMap({ ...view, z: Math.min(view.z, onMap().z) }), fly);
      if (map.portrait || view.z >= (core ? LEAST : .72)) return move(ofMap(view), fly);
      // A narrow window shows one readable column. What it hangs on stays in the path above.
      const next = map.cards.find(({ id: child, parent }) => parent === id && child !== null) ?? map.leaves.find(({ parent }) => parent === id), z = clamp((w - 36) / WIDTH, .1, 1);
      move(ofMap({ x: next && (Math.abs(next.x - card.x) + WIDTH) * z > w - 36 ? next.x : view.x, y: card.y, z }), fly);
    },
    /** Brings a card into view, with as little movement as it takes or, with `center`, into the middle. */
    reveal(id, center = false, fly = true) {
      followWindow();
      const point = map.points.get(id);
      if (!point) return;
      const now = onMap(), next = target(now, point, w, h, center), child = !center && id !== null && !point.row && map.cards.find(({ parent }) => parent === id);
      // Where the next column fits as well, enough of it shows to follow the branch.
      if (child && (Math.abs(child.x - point.x) + WIDTH) * next.z <= w - 44) next.x = target(next, child, w, h).x;
      // What the conversion between the units leaves over is no movement.
      if (Math.hypot(now.x - next.x, now.y - next.y) * now.z < 1e-6 && Math.abs(now.z - next.z) < 1e-9) return;
      move(ofMap(next), fly);
    },
    /** The map beside an open entry: all of it, or else the entry with the topic it hangs on. */
    beside(id, fly) {
      followWindow();
      const { z } = onMap(), whole = family(0, Math.max(.8, z));
      if (whole.z >= .3) return move(ofMap(whole), fly);
      const cap = clamp(z, .8, 1.1);
      let view = { z: cap };
      for (let round = 0; round < 4; round++) {
        const frames = [map.points.get(id), map.cards[0]].map((point) => frameOf(map, point, optics(view.z).far));
        view = fit(around(frames.map(({ left, top, width, height }) => ({ left, top, right: left + width, bottom: top + height }))), w, h, cap);
      }
      // Where both together become too small to read, the entry goes first.
      if (view.z < .6) return camera.reveal(id, true, fly);
      move(ofMap({ ...view, z: atRest(view.z) }), fly);
    },
    destroy() {
      listening.abort();
      watching.disconnect();
      cancelAnimationFrame(painting);
      halt();
    },
  };
  const watching = new ResizeObserver(followWindow);
  take(map);
  settle({ width, height, arrive });
  watching.observe(stage);
  return camera;
}
