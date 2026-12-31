// The whiteboard: the mind map and the rooms beside it on one canvas. A stage
// stays for as long as the map keeps its middle. News, another entry or
// another page are drawn into it, so the camera, the focus and every movement
// go on; only another middle, language or orientation brings a new one.
import { byPosition } from "../../shared/vocabulary.mjs";
import { $, $$, ACTIONS, S, SETTLE, actions, assignments, draw, fill, go, guard, html, hueOf, hydrate, isTopic, item, kids, language, lightChoice, loadThumbnails, moves, openDialog, publicView, references, t, touchApp, trail } from "../core.js";
import { here, openItem, part } from "../parts.js";
import { showPlace } from "../shell/header.js";
import { arrangeBar, compass, frame, inOrder, lay, roomNav, shells } from "./areas.js";
import { arranging, bindGrips, keepTodo, savedTodo, stopArranging } from "./arranging.js";
import { LEAST, mountCamera, rememberView, session } from "./camera.js";
import { indexHierarchy, layout } from "./geometry.js";
import { bindGestures } from "./gestures.js";
import { mountInk, relinkInk, rememberInkFocus, showBoardInk } from "./ink.js";
import { bindLight, changes, pulse } from "./living.js";
import { bindMoves } from "./moves.js";
import { fullSizes, mapMarkup, pages } from "./nodes.js";
import { apparent, growth } from "./optics.js";
import { pass } from "./passage.js";
import { arrangement, keepsOwn } from "./places.js";
import { bindSprout } from "./sprout.js";
import { arrange, placeWorkspaces } from "./surfaces.js";
import { addEntries, hold, newTopic, topicMenu } from "./topics.js";
import "./keys.js";

export { addEntries, newTopic, topicMenu };

/**
 * What is on the table, or null: the open project with its `data`, `state` of the camera, `map` and `hierarchy`, the `stage`
 * with its `camera`, the filled `rooms`, `id` the chosen entry and `focus` what the map stands on, `editing` whether an entry
 * is open beside it. `passing` ends the way to a new middle, `calm` is when gestures may lead on again.
 */
export let board = null;
/** Where showInTree() leads, until it is drawn. */
let spot = null;

/** Zooming onto a topic goes into it from the first scale on, zooming out leaves it below the second. */
const DIVE = 1.35, RISE = .68, ARRIVE = { least: LEAST, cap: .96 };
/** In Safari every element that moves gets a layer of its own, at its full size before the canvas is scaled: gigabytes. Nothing on the canvas moves by itself there except drawings. */
const FLAT = navigator.vendor.startsWith("Apple");
/** Browser bars and the keyboard can cross both height and orientation breakpoints without turning the phone. */
function pageSize() {
  if (document.body.classList.contains("starting")) return 12;
  if (touchApp && board?.map.portrait && board.windowWidth === innerWidth) return board.state.size;
  // Read both dimensions together. During resize a media query can still describe the previous orientation.
  return innerWidth > 640 || innerWidth > innerHeight ? 12 : innerHeight <= 640 ? 2 : 6;
}

/** The children of a topic as the map shows them. A published project begins with its chapters. */
const ordered = (parent) => (parent === null && S.data.guide ? kids(null).filter(isTopic) : kids(parent)).toSorted(byPosition);
const centreOf = (id) => trail(id).findLast(isTopic)?.id ?? null;
const idOf = (el) => Number(el.dataset.id) || null;
const areaOf = (name) => board.map.areas.find(({ key }) => key === name);

// ── Drawing ─────────────────────────────────────────────────

const redrawn = (view) => { if (board) render(view ?? board.stage.parentElement); };
/** Draws the board again after a change that is not one of the project. */
export const redraw = () => redrawn();
addEventListener("resize", () => {
  if (!board) return;
  if (board.state.size !== pageSize()) redraw();
  else board.windowWidth = innerWidth;
});
// A typeface that came late has other widths.
document.fonts.addEventListener("loadingdone", redraw);

export function render(view) {
  const { data } = S, project = data.project.id, state = session(project), same = board?.project === project, size = pageSize(), portrait = size < 12;
  const turned = !!state.portrait !== portrait || (state.size ?? size) !== size, to = spot;
  if (turned) for (const [id, page] of state.pages) state.pages.set(id, Math.floor((page * (state.size ?? size)) / size));
  Object.assign(state, { size, portrait, fresh: state.fresh || turned });
  spot = null;
  if (to) S.cursor = to.id;
  const id = S.cursor, task = item(id)?.kind === "task", focus = !task ? id ?? S.focus : same ? board.focus : null, changed = !same || !!to || id !== board.id;
  const center = task && same ? board.map.center : centreOf(focus), stays = same && !turned && board.map.center === center;
  // News on the way to a new middle waits until that is reached.
  if (stays && !changed && board.passing && board.data !== data) { board.waiting = true; return; }
  // The new camera already fits the map on a turn. Keep it fitted while the browser settles
  // the new height instead of starting another move to the centre.
  const inMap = !state.section && !["board", "landscape", "todo"].includes(state.framing), jump = !!to || (turned && inMap && id !== center) || (!same && (state.last ?? null) !== id);

  // An entry opened from the map narrows the view to it. The view before that comes back once the entry is closed.
  const plain = stays && !to && !task && !state.section && state.framing !== "todo", opening = plain && !board.editing && S.open === id && !!board.map.points.get(id)?.leaf;
  const back = plain && (state.editorReturn ?? (opening && board.camera.snapshot()));
  delete state.editorReturn;

  // Read the actual keyboard target just before drawing. An earlier focusin may already have been
  // followed by a move to the editor, search or pager. A turn alone never replaces the anchor.
  const keeping = same && !to && center === board.map.center && (!changed || (id === null && !item(board.id)));
  const key = keeping && $(".board-key:focus-visible", board.stage), held = key ? idOf(key) : undefined;
  const restoreInkFocus = keeping && rememberInkFocus(board.stage);
  // Search can skip the parent's page entirely. Find the topic we are leaving before laying it out.
  const returning = same && id === center && center !== board.map.center && board.map.cards[0].parent === center;
  const mark = to?.mark ?? (returning ? board.map.center : !changed ? board.mark : null);
  const previous = keeping ? board.map.anchor : undefined;
  const anchor = held != null && held !== center ? held : changed ? mark ?? undefined : turned ? previous : undefined;
  const known = same && board.data === data, hierarchy = known ? board.hierarchy : indexHierarchy(ordered, assignments()), map = layout(ordered, focus, portrait, state.pages, size, hierarchy, anchor);
  // Keep the reference through incidental redraws. Once the keyboard has left the card,
  // a background edit must not follow it onto another page.
  if (!anchor && map.points.has(previous)) map.anchor = previous;
  map.mobilePages = portrait || touchApp;
  map.empty = data.items.every(({ kind }) => kind === "task");
  if (map.empty) Object.assign(map.bounds, { left: -150, right: 150, top: -136, bottom: 318 });
  if (map.cards[0].pager) state.pages.set(center, map.cards[0].pager.page);
  // arrange() sizes the objects it is given.
  const index = known && !turned && board.temporary === S.temporary && board.language === language() ? board.index : here.rooms.rooms({ portrait }), rooms = index.map((room) => ({ ...room })), missing = (name) => !rooms.some(({ key }) => key === name);
  if (state.section ? missing(state.section) : state.framing === "todo" && missing("todo")) { delete state.section; state.framing = "board"; }
  const reveal = (task && changed) || to?.tasks;
  arrange(map, rooms, { places: arrangement(project, portrait), saved: savedTodo(project, state), reveal });
  if (reveal) keepTodo(project, state, rooms.find(({ key }) => key === "todo"), false);

  // The chosen entry stays where it is when others come before it.
  const at = held ?? id, last = same ? board.map.points : null, was = same && !changed && !turned && last.get(at), is = map.points.get(at);
  if (was && is) for (const axis of ["x", "y"]) state[axis] += (is[axis] - was[axis]) * growth(state.z) * map.areas[0].scale;
  const active = same ? changes(board.data.items, data.items, map.points) : new Set();
  // What is new unfolds, and goes on doing so when the map is drawn again meanwhile.
  const born = stays ? board.born : new Map(), now = performance.now(), arrives = (key) => {
    if (!last?.has(key) && (!same || board.map.center === center)) born.set(key, now);
    return moves() && now - born.get(key) < 1000;
  };
  const next = { project, data, state, map, hierarchy, index, focus, mark, born, windowWidth: innerWidth, temporary: S.temporary, language: language() };
  if (stays && board.language === next.language) update(next, arrives);
  else build(view, next, arrives, to?.speed);

  const { stage, camera } = board, editing = S.open !== null;
  state.last = board.id = id;
  if (task && changed) furnished().task(id);
  select(mark && map.points.has(mark) ? mark : id);
  if (mark && changed) active.add(mark);
  for (const key of active) pulse(stage, map.points, key);
  if (same && changed && !active.has(id)) pulse(stage, map.points, id);

  board.editing = editing;
  if (to?.tasks && to.keyboard) board.focusTasks = true;
  if (back && !editing && !changed) camera.restore(back);
  else if (to?.tasks || (task && (jump || changed))) camera.enter({ key: "todo" });
  // A new middle has just been framed.
  else if ((jump || (same && changed) || opening) && (opening || board.calm < performance.now())) {
    if (id === null || (id === center && map.mobilePages && map.cards[0].pager)) camera.overview(to?.zoomOut);
    else if (isTopic(item(id))) camera.focus(id, same, to?.zoomOut);
    else if (S.open === id && map.points.get(id)?.leaf) camera.beside(id, same);
    else camera.reveal(id, true, same);
  }
  relinkInk();
  // It outlasts saving, and going from one entry of the map to the next.
  if (back && editing) state.editorReturn = back;
  if (to?.keyboard && !to.tasks && mark) focusOn(mark);
  else if (key && (document.activeElement === stage || document.activeElement === document.body)) {
    focusOn(map.points.has(held) ? held : center);
  } else if (restoreInkFocus) restoreInkFocus();
}

/** Draws the map as it is now. What others have put on it stays. Says whether anything was different. */
function drawMap(arrives) {
  const { stage, map } = board, world = $("#world", stage), centre = $(".map-area", world), [door, grips] = frame(map.areas[0], { label: t("Mind map"), sign: "tree" }, arranging);
  draw(centre, html`${door}${grips}<div class="map-content"></div>`);
  const content = $(".map-content", centre), near = $$(".near", content);
  fullSizes(world, map);
  if (!draw(content, mapMarkup(map, arrives))) {
    // A changed source can lie behind an unchanged folded card.
    mountInk({ stage, map, data: board.data }, false);
    return false;
  }
  for (const el of near) if (el.isConnected) el.classList.add("near");
  if (world.dataset.level === "detail") hydrate(content);
  loadThumbnails(stage);
  mountInk({ stage, map, data: board.data });
  return true;
}
/** Something that floats above the canvas for as long as it has something to say. */
function float(tag, name, markup, position = "beforeend") {
  const { stage } = board, there = $(`:scope > .${name.split(" ")[0]}`, stage);
  if (!markup) return there?.remove();
  const el = there ?? stage.insertAdjacentElement(position, document.createElement(tag));
  el.className = `${name} board-ui`;
  draw(el, markup);
  return el;
}

function update(next, arrives) {
  const { stage, camera } = board, doors = ({ areas }) => areas.map(({ key, closed }) => `${key}${closed}`).join();
  const others = doors(board.map) !== doors(next.map) || stage.classList.contains("arranging") !== arranging, stale = board.data !== next.data || board.temporary !== next.temporary;
  const focused = stage.contains(document.activeElement) && document.activeElement.matches(":focus-visible");
  Object.assign(board, next);
  stage.classList.toggle("arranging", arranging);
  // A way that is still going on moves the cards of the map it began with.
  if (drawMap(arrives) && board.passing) { board.passing(); arrived(); }
  camera.update(next.map, true, board.editing === (S.open !== null));
  if (others) furnish();
  else if (stale) refurnish();
  dress();
  if (focused && document.activeElement === document.body) stage.focus({ preventScroll: true });
}

function build(view, next, arrives, speed) {
  const old = board, { state, map, project } = next, same = old?.project === project, moved = same && old.map.center !== map.center, focused = same && old.stage.contains(document.activeElement) && document.activeElement.matches(":focus-visible");
  const travels = moved && moves() && old.stage.isConnected && !document.hidden, sized = same && old.state.size === state.size && old.editing === (S.open !== null) && old.map.portrait === map.portrait;
  // A way that is broken off leaves the map where the next one begins.
  old?.passing?.(travels);
  if (same) dismantle(old);
  else leave();
  const { width, height } = sized ? old.camera : { width: view.clientWidth, height: view.clientHeight }, holder = document.createElement("div");
  fill(holder, html`<div id="stage" class="stage${FLAT && " flat"}${arranging && " arranging"}" role="region" aria-label="Whiteboard" tabindex="0"><nav class="board-ui space-switch" aria-label="${t("View on the whiteboard")}"></nav><div class="world${map.portrait && " portrait"}" id="world"></div></div>`);
  const stage = holder.firstElementChild;
  board = { ...next, stage, rooms: null, again: same, editing: false, calm: moved ? performance.now() + 700 : 0 };
  drawWorld([]);
  draw($(".workspace-depth", stage), html`<div class="workspace-origin"></div>`);
  drawMap(arrives);
  still();
  // The camera knows its first view before the stage is on the page, so nothing has to be measured and nothing slides into place.
  board.camera = mountCamera(stage, state, map, { view: dress, form, zoomed }, { width, height, arrive: moved ? ARRIVE : null });
  bindGestures(stage, state, board.camera, { hold: publicView ? null : hold, zoomed, arriving: moved });
  board.light = bindLight(stage);
  if (!publicView) {
    board.sprout = bindSprout(stage, guard(newTopic));
    bindGrips(stage);
    bindMoves(stage);
  }
  bindStage(stage);
  if (travels) {
    for (const el of [old.stage, ...$$("[id]", old.stage)]) el.removeAttribute("id");
    old.stage.classList.add("departing");
    old.stage.inert = true;
    old.stage.before(stage);
  } else {
    fill(view, "");
    view.append(stage);
  }
  if (focused) stage.focus({ preventScroll: true });
  if (moved && S.cursor !== map.center) board.camera.reveal(S.cursor, true, false);
  board.camera.onApproach(furnished);
  if (travels) board.passing = pass({ old: old.stage, stage, speed, ...shared(old, board), done: arrived });
  // On initial load, prepare the rooms after the map. A topic switch can leave
  // distant rooms to onApproach, including when reduced motion skips the flight.
  else if (!moved) requestAnimationFrame(() => setTimeout(() => { if (board?.stage === stage) furnished(); }));
}
function arrived() {
  board.passing = null;
  furnished();
  const key = $(".board-key:focus-visible", board.stage);
  if (key) board.camera.reveal(idOf(key));
  if (board.waiting) { board.waiting = false; redraw(); }
}
function dismantle({ sprout, light, rooms, camera }) {
  sprout?.();
  light();
  rooms?.close();
  camera.destroy();
}
/** Another view or another project takes the place of the board. */
export function leave() {
  if (!board) return;
  board.passing?.();
  dismantle(board);
  board = null;
  mountInk(null);
  stopArranging();
  document.body.classList.remove("immersive");
}

// ── Rooms ───────────────────────────────────────────────────

/** The areas on the canvas; the map and the middle between the rooms are drawn on their own. */
const drawWorld = (rooms) => draw($("#world", board.stage), html`<div class="area map-area" data-zone="map"></div><div class="workspace-depth" aria-hidden="true"></div>${rooms}`);
function furnish() {
  const { stage, map, state, camera, again } = board;
  board.rooms?.close();
  drawWorld(shells(map, arranging));
  lay(stage, map);
  board.rooms = here.rooms.furnish(stage, inOrder(map), { state, frame: (room) => camera.enter(room), remember: rememberView, again });
  board.again = true;
  dress();
}
const furnished = () => { if (!board.rooms) furnish(); return board.rooms; };
/** What rooms hold has changed. Out of sight they are cleared away until somebody comes closer again, so saving costs only the map. */
function refurnish() {
  const { stage, camera, rooms } = board;
  if (arranging || !stage.classList.contains("remote-hub") || $("[data-scroll-zone]:focus-within", stage)) return furnish();
  rooms?.close();
  board.rooms = null;
  drawWorld([]);
  $(".workspace-origin", stage).replaceChildren();
  camera.onApproach(furnished);
}

/** The window may ask for another arrangement: a narrow one has the rooms below the map, a very low one closer to one line. A free camera keeps the one it looks at. */
function form(w, h, kept) {
  const { stage, map } = board, company = map.areas.some(({ key }) => !["map", "todo", "temp"].includes(key));
  if (stage.classList.contains("moving")) return;
  const stacked = map.portrait || (company && (kept.stacked ?? w < h * 1.15)), shallow = !stacked && (kept.shallow ?? (h < 360 || w > h * 2.15));
  if (map.stacked !== stacked || map.shallow !== shallow) placeWorkspaces(map, stacked, shallow);
  lay(stage, map);
}

/** Says what is in view: to the stylesheet, to whoever cannot see it, and to the line above the board. */
function dress(now = board.shown, before = now) {
  const { stage, map } = board, { framing, room, reading, flying } = board.shown = now, bar = arranging && arrangeBar(keepsOwn(board.project));
  if (stage.dataset.framing !== framing) stage.dataset.framing = framing;
  draw($(".space-switch", stage), compass(map, framing));
  float("div", "arrange-bar", bar);
  float("div", "topic-pages mobile-pages", map.mobilePages && map.cards[0].pager && pages(map.cards[0]));
  const nav = float("nav", "room-nav", room && roomNav(map, room), "afterbegin");
  nav?.setAttribute("aria-label", t("Workspaces"));
  nav?.style.setProperty("--completion", areaOf("todo")?.progress ?? 0);
  if (!room) delete stage.dataset.room;
  else if (stage.dataset.room !== room) stage.dataset.room = room;
  showBoardInk(stage);
  for (const area of $$(".area", stage)) {
    const { zone } = area.dataset, open = zone === reading;
    area.inert = !!room && zone !== room;
    // On the way from one to the next both are laid out for reading.
    area.classList.toggle("reading", open || (flying && area.classList.contains("reading")));
    for (const piece of area.children) piece.inert = arranging && !piece.matches(".arrange-grip, .size-grip");
    // In the overview the name of a room is the one way in for the keyboard.
    for (const body of $$(".library, .td-browser, .temp-spaces, .temp-list", area)) body.inert = arranging || !open;
  }
  if (board.focusTasks && reading === "todo" && !flying) {
    board.focusTasks = false;
    if (document.activeElement === stage || document.activeElement === document.body) {
      $(".reading .todo-title", stage)?.focus({ preventScroll: true });
    }
  }
  if (room && room !== before.room && (before.room || before.flying) && moves()) turnTo(room, before.room);
  showPlace({ room: room || null, center: map.center, whole: !room && ["board", "landscape"].includes(framing), label: areaOf(room)?.label ?? "" });
}
/** Going to a room is seen once: its lists come from the side it lies on, and its sign turns into place. */
function turnTo(room, from) {
  const { stage, map } = board, panel = $(`.area[data-zone="${room}"]`, stage), at = (name) => map.areas.findIndex(({ key }) => key === name), easing = "cubic-bezier(.2, .8, .2, 1)", turn = [{ rotate: "-18deg", scale: .8, opacity: 0 }, { rotate: "0deg", scale: 1, opacity: 1 }];
  $(`.room-sign [data-sign="${room}"] .room-mark`, stage)?.animate(turn, { duration: 440, easing });
  if (FLAT) return;
  $(".room-title .room-mark", panel)?.animate(turn, { duration: 440, easing });
  if (from) $(".lib-body, .td-track", panel)?.animate([{ translate: `${at(room) > at(from) ? 14 : -14}px 0`, opacity: .55 }, { translate: "none", opacity: 1 }], { duration: 260, easing });
}

// ── On the map ──────────────────────────────────────────────

/** Marks the entry somebody chose, the way that leads to it and what it is linked with. */
function select(id) {
  const { stage, focus } = board, peers = new Set(id ? references(id).map(({ peer }) => String(peer.id)) : []), chosen = String(id ?? "");
  for (const el of $$(".selected, .spot, .lit, .linked", stage)) el.classList.remove("selected", "spot", "lit", "linked");
  const way = new Set(trail(item(id)?.kind === "task" ? focus : id).map(step => String(step.id)));
  for (const edge of $$(".medge[data-id]", stage)) if (way.has(edge.dataset.id)) edge.classList.add("lit");
  $(".nucleus", stage).style.setProperty("--influence", `hsl(${hueOf(id)} 94% 70%)`);
  for (const el of $$("[data-key]", stage)) {
    if (peers.has(el.dataset.key)) el.classList.add("linked");
    if (el.dataset.key !== chosen) continue;
    el.classList.add("selected");
    el.closest(".mnode, .mleaf")?.classList.add("spot");
  }
}
/** Moves the keyboard to a card and brings that into view. */
export function focusOn(id) {
  const key = id !== undefined && $(`[data-key="${id ?? ""}"] .board-key`, board.stage);
  if (!key) return;
  key.focus({ preventScroll: true });
  // Both maps share the same path until arrival. A second camera move would separate them.
  if (!board.passing) board.camera.reveal(id);
}
export function changePage(page) {
  const { state, map: { center } } = board;
  state.pages.set(center, page);
  showInTree(center);
  $(".page-jump", board.stage)?.focus({ preventScroll: true });
}

/** Shows an entry on the map, in the topic it belongs to. `out` never comes closer, `mark` lights up another entry, `speed` is what a gesture brings along. */
export function showInTree(id, out = false, { mark, speed = 0, keyboard = false, tasks = false } = {}) {
  spot = { id, zoomOut: out, mark, speed, keyboard, tasks };
  return go("tree", item(id)?.kind === "task" ? S.focus : centreOf(id));
}
/** Somebody zoomed onto a topic, or far out of the one in the middle. Only a gesture changes what the map stands on. */
function zoomed(z, host, area, atEnd) {
  const { map, stage, calm } = board, scale = apparent(z) * map.areas[0].scale, card = host?.closest(".mnode:not(.center)");
  if (calm > performance.now() || stage.classList.contains("moving")) return;
  if (card && scale >= DIVE) showInTree(idOf(card), false, { speed: 1.1 });
  else if (!host && area === "map" && map.center !== null && (atEnd || scale < RISE)) showInTree(map.cards[0].parent, true, { speed: 1.1 });
}
/** The topic two maps have in common, and where it is on each: gone into it is a card of the outer one and the core of the inner one. Over several levels the branch that leads there takes its place. */
function shared(before, after) {
  const branch = (inner, outer) => { const path = [null, ...trail(inner.map.center).map(({ id }) => id)], at = path.indexOf(outer.map.center), id = path[at + 1]; return at >= 0 && outer.map.cards.some((card) => card.id === id) ? id : undefined; };
  const head = ({ stage }, id) => $(`.mnode[data-target="${id ?? ""}"] > .paper-head`, stage), into = branch(after, before), out = into === undefined && branch(before, after);
  if (into !== undefined) return { into: true, from: head(before, into), to: head(after, after.map.center) };
  return out === undefined ? {} : { into: false, from: head(before, before.map.center), to: head(after, out) };
}

/** Calm holds everything where it is; what runs already ends at once. */
function still() {
  if (!board) return;
  const { stage, light } = board, calm = !moves();
  stage.classList.toggle("lights-off", lightChoice() === "off");
  stage.classList.toggle("still", calm);
  if (!calm) return;
  light?.();
  for (const el of $$(".budding, .growing", stage)) el.classList.remove("budding", "growing");
  for (const animation of stage.getAnimations({ subtree: true })) if (animation.id === "pulse") animation.cancel();
}
document.addEventListener("astwerk:motion", still);
matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", still);

function bindStage(stage) {
  stage.addEventListener("pointerover", ({ target, relatedTarget, buttons, pointerType }) => {
    const node = target.closest(".mnode");
    if (node && !buttons && pointerType !== "touch" && !node.contains(relatedTarget)) pulse(stage, board.map.points, idOf(node), true);
  });
  stage.addEventListener("focusin", ({ target }) => {
    const card = target.matches(":focus-visible") && target.closest(".mleaf[data-key], .paper-head[data-key]"), id = card && (Number(card.dataset.key) || null);
    if (!card) return;
    board.camera.reveal(id);
    pulse(stage, board.map.points, id, true);
  });
  // The first click on a room opens it: nobody ticks off a task or changes a file on the way in.
  stage.addEventListener("click", (e) => {
    const room = !arranging && !stage.dataset.room && !e.target.closest(".todo-grip, .zone, .board-ui") && e.target.closest("[data-scroll-zone]");
    if (!room) return;
    e.stopPropagation();
    e.preventDefault();
    ACTIONS.zone({ dataset: { key: room.dataset.zone } });
  }, true);
}

Object.assign(ACTIONS, {
  node: (el) => showInTree(idOf(el)), fold: (el) => showInTree(idOf(el)), "topic-open": (el) => go("topic", idOf(el)),
  "focus-root": () => showInTree(null), "go-out": ({ dataset }) => showInTree(board.map.cards[0].parent, false, { keyboard: dataset.keyboard }),
  fit: () => board.camera.fit(), "map-home": () => board.camera.overview(), landscape: () => board.camera.landscape(), "board-all": () => board.camera.board(),
  "board-focus": () => { document.body.classList.toggle("immersive"); },
  "board-page": (el) => changePage(Number(el.dataset.page)),
  "branch-tasks": (el) => {
    const id = idOf(el);
    Object.assign(board.state, { taskTopicOff: null, taskQuery: "", taskFamily: null, taskStatus: "open", taskView: { topic: id, mode: "list" } });
    return showInTree(id, false, { tasks: true, keyboard: el.matches(":focus-visible") });
  },
  "page-jump": guard(async () => {
    const { page, pages: count } = board.map.cards[0].pager, { stage } = board;
    const answer = await openDialog(html`<h2>${t("Choose page")}</h2><label class="field">${t("Page 1 to {pages}", { pages: count })}<input type="number" id="jump-number" min="1" max="${count}" required value="${page + 1}"></label>${actions(t("Show"))}`);
    if (answer === "go" && board?.stage === stage) changePage(Number($("#jump-number").value) - 1);
  }),
  zone: ({ dataset: { key } }) => (key === "map" ? board.camera.overview() : key === "todo" ? ACTIONS["find-todos"]() : key === "temp" ? board.camera.enter({ key }) : furnished().show(key)),
  area: (el) => { const { section, filter } = (el.dataset.section ? el : el.closest("[data-section]")).dataset; furnished().show(section, filter); },
  // Without a to-do list its first task brings it about.
  "find-todos": () => { const todo = areaOf("todo"); return !todo ? ACTIONS["todo-new"]() : todo.closed ? ACTIONS["toggle-todos"]() : board.camera.enter(todo); },
  "leave-workspace": () => { if (arranging) ACTIONS["arrange-done"](); else if (board.camera.leave()) board.stage.focus({ preventScroll: true }); },
  "collection-open": (el) => openItem(idOf(el), { keepPlace: true }),
  scratchpad: guard(async () => (await part("scratchpad")).openScratchpad()),
});
