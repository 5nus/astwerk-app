// Annotations follow their own project. Published notes are part of the static
// edition. Only those returned by the local assistant can be edited.
import { $, $$, ACTIONS, S, api, closeMenu, draw, fill, formatDay, go, guard, html, icon, isTopic, item, kindIcon, moves, openDialog, popMenu, publicView, reload, replaceMenuAnchor, t, tn, toast, topicsOfTask, trail } from "../core.js";
import { here, openItem } from "../parts.js";
import { frameOf } from "./geometry.js";

const published = () => S.data?.annotations?.filter(n => n.status === "visible") ?? [];
const pen = document.createElement("canvas").getContext("2d");
const font = "500 26px Caveat";
function wrap(text, width) {
  pen.font = font;
  const rows = [];
  let row = "";
  for (const word of text.split(/\s+/)) {
    if (row && pen.measureText(row + " " + word).width > width) { rows.push(row); row = ""; }
    for (const letter of (row ? " " : "") + word) {
      if (row && pen.measureText(row + letter).width > width) { rows.push(row); row = ""; }
      row += letter;
    }
  }
  if (row) rows.push(row);
  return rows;
}

function writing(note, rows) {
  let marked = false;
  return rows.map((row, i) => {
    const slope = Math.sin(note.id + i * 3.8), key = !marked && /\b[A-ZÄÖÜ][\p{L}-]{6,17}\b/u.exec(row);
    if (key) marked = true;
    const line = key ? html`${row.slice(0, key.index)}<span>${key[0]}<svg aria-hidden="true" viewBox="0 0 100 32" preserveAspectRatio="none"><path pathLength="1" d="M1 28 Q65 21 99 27 Q70 25 31 30"/></svg></span>${row.slice(key.index + key[0].length)}` : row;
    return html`<span class="ink-line" style="margin-left:${6 + slope * 5}px;rotate:${1.2 * slope}deg">${line}</span> `;
  });
}
const arrow = () => html`<svg class="ink-arrow" aria-hidden="true" viewBox="0 0 25 20"><path pathLength="1" d="${publicView ? "M1 15Q7 4 22 9l-7-6M22 9l-7 5" : "M2 16Q6 5 22 9L15 3M22 9L15 15"}"/></svg>`;
export function roomInk(key, entries) {
  const note = published().find(n => n.refs.some(id => key === "todo" ? item(id)?.kind === "task" : entries.some(e => e.id === id)));
  return note ? html`<div class="ink room-ink" role="note">${writing(note, [note.text])}</div>` : "";
}

// ── Saved notes of the assistant ────────────────────────────

let board = null, project = null, generation, fresh, notes = [], seen;
const dismissing = new Set();
const dismissal = id => `${generation}:${project}:${id}`;
const follows = () => project != null && S.data?.project.id === project && generation === S.data.generation;
const own = () => follows() ? notes.filter(note => !dismissing.has(dismissal(note.id))) : [];

function publishInk() {
  showInkHeader();
  if (board) paintPins();
  // A local reply can include another window's edit. Keep a reopened
  // menu and its selection only while all of its rows still match.
  const rows = $$('#menu:not([hidden]) [data-act="ink-open"]');
  if (!rows.length) return;
  const group = $('.ink-pin[data-inks][aria-expanded="true"]');
  const ids = group?.dataset.inks ?? own().map(n => n.id).join(",");
  if (rows.map(row => row.dataset.ink).join(",") !== ids) closeMenu(true);
}

export function setInk(id, state) {
  const { annotations = [], newId = null, inkRevision = null } = state ?? {};
  project = id;
  generation = S.data?.generation;
  // An unknown list on opening is different from a confirmed empty one.
  // A poll can already have seen the last note disappear in another window.
  seen = state ? inkRevision : undefined;
  notes = annotations.filter(note => note.status === "visible").sort((a, b) => b.id - a.id).slice(0, 3);
  fresh = newId;
  publishInk();
}

// A response belongs to the exact list that asked for it. Even with the
// same project revision, a newer list or another opening takes precedence.
export function beginInkUpdate() {
  const before = notes;
  return state => {
    if (notes !== before || !follows()) return false;
    setInk(project, state);
    return true;
  };
}

// A source may change while this project is open. An edit in another
// window may even add the first note or remove the last one. Only read
// saved results, and never replace a menu, dialog or pen in use.
let refresh, checking;
export function refreshInk(busy, inkRevision) {
  if (!follows()) return;
  if (inkRevision === undefined) {
    if (!own().some(note => note.kind)) return;
    seen = undefined;
  } else if (inkRevision === seen) return;
  if (checking === notes) return;
  clearTimeout(refresh);
  const before = notes, revision = S.data.project.rev;
  const ready = () => before === notes && follows() && revision === S.data.project.rev && !busy();
  refresh = setTimeout(async () => {
    if (!ready()) return;
    checking = before;
    try {
      const state = await api("GET", `/api/assistant/${project}`);
      // The read may still contain a note the person is hiding locally.
      if (ready() && !state.annotations.some(n => dismissing.has(dismissal(n.id)))) setInk(project, state);
    } catch { /* The next revision poll retries the read. */ }
    finally { if (checking === before) checking = null; }
  }, 300);
}

// ── List, actions and sources ───────────────────────────────

const dockOf = stage => $(stage.dataset.room ? ".room-nav" : ".space-switch", stage);
const activeList = () => document.body.classList.contains("immersive") ? board && dockOf(board.stage) : $("#top-right");
export const showInkHeader = () => showButton($("#top-right"), $("#top-more"));
export function showBoardInk(stage) {
  const dock = dockOf(stage);
  // Move the existing button. An inactive switch must not retain an old count.
  if (dock) showButton(dock, null, stage);
}
function showButton(parent, before, scope = parent) {
  const count = own().length, button = $(".ink-list", scope);
  if (!count) return button?.remove();
  const label = tn(count, "One assistant note", "{n} assistant notes");
  const trigger = button ?? document.createElement("button");
  trigger.className = before ? "btn ghost ink-list" : "ink-list";
  trigger.type = "button";
  trigger.dataset.act = "ink-list";
  trigger.title = label;
  trigger.setAttribute("aria-label", label);
  trigger.setAttribute("aria-haspopup", count === 1 ? "dialog" : "menu");
  draw(trigger, html`${icon("edit", 17)}<span>${count}</span>`);
  if (trigger.parentElement !== parent) parent.insertBefore(trigger, before);
}

const heading = note => note.kind === "error" ? t("Possible error") : note.kind === "conflict" ? t("Conflict")
  : note.kind === "idea" ? t("Idea") : t("Margin note");
const shorten = (text, limit) => text.length > limit ? text.slice(0, limit - 1).toWellFormed().trimEnd() + "…" : text;
// The server checks when a project opens. Local edits can also outdate a note
// before the next opening, even when its branch is folded.
const outdated = note => note.stale || note.refs.some((id, i) => {
  const ref = item(id), revision = note.revisions?.[i];
  return !ref || (revision != null && revision !== ref.item_revision);
});

function topicOf(id) {
  const ancestor = trail(id).findLast(isTopic);
  if (item(id)?.kind !== "task") return ancestor;
  // As in the board's task counter, a task nested below a note belongs to
  // its closest topic as well as any topics assigned through links.
  const topics = new Set(topicsOfTask(id));
  if (ancestor) topics.add(ancestor);
  if (topics.size === 1) return topics.values().next().value;
}

// Even without a primary entry, all sources may belong to exactly the
// same topic. Resolve this from the whole project, never the visible page.
function subject(note) {
  if (!note.noPrimary) return item(note.refs[0]);
  if (note.vision || note.refs.length < 2) return;
  const [first, ...rest] = note.refs.map(topicOf);
  if (first && rest.every(topic => topic === first)) return first;
}

/** Also reachable from the header and Areas, even when the map cannot show a pin. */
function entry(note) {
  const title = note.refs.length ? subject(note)?.title : note.vision && t("Project vision");
  const text = note.observation || note.text;
  const type = outdated(note) || note.unchecked || !note.kind ? t("Earlier note") : heading(note);
  const label = title ? shorten(title, 36) + " · " + type : type;
  return { label: label + "\n" + text, icon: "edit", act: "ink-open", data: { ink: note.id } };
}
export const inkEntries = () => own().map(entry);

const options = () => ({ todo: t("Turn into a to-do"), note: t("Keep as a note"), hide: t("Hide"), discard: t("Discard") });

const change = guard(async (id, action, point = {}) => {
  if (!own().some(note => note.id === id)) return;
  const owner = project, started = generation, apply = beginInkUpdate();
  const key = action === "move" ? null : dismissal(id);
  // A second click can reopen the list before the response arrives.
  // Exclude the pending row from both the counter and the menu.
  if (key) { dismissing.add(key); publishInk(); }
  const path = `/api/assistant/${owner}`;
  const stillHere = () => follows() && owner === project && started === generation;
  // A conflict or two overlapping edits can leave the delivery order
  // ambiguous. Re-read the list, without retrying the write or analysis.
  const reconcile = async () => {
    if (!stillHere()) return;
    const current = beginInkUpdate();
    try { current(await api("GET", path)); }
    catch { /* The next poll reconciles the list once the board is reachable. */ }
  };
  try {
    const state = await api("PATCH", `${path}/${id}`, { action, ...point });
    if (stillHere() && !apply(state) && key && notes.some(n => n.id === id)) await reconcile();
  } catch (error) {
    if (key || error.status === 409) await reconcile();
    throw error;
  } finally {
    if (key) {
      dismissing.delete(key);
      if (stillHere() && notes.some(n => n.id === id)) publishInk();
    }
  }
  if (stillHere() && (action === "todo" || action === "note")) {
    await reload();
    toast(action === "todo" ? t("Added to your to-dos") : t("Kept as a note"));
  }
});

function sources(note) {
  const link = (value, sign, title, path = "") => html`<button value="${value}">${icon(sign)}
    <span>${title}${path && html`<small>${path}</small>`}</span>${icon("chevron", 14)}</button>`;
  const rows = [];
  for (const id of note.refs) {
    const source = item(id);
    if (!source) continue;
    const path = trail(source.parent).map(parent => parent.title).join(" › ");
    rows.push(link("source-" + source.id, kindIcon(source), source.title, path || (source.kind === "task" ? t("To-dos") : "")));
  }
  if (rows.length !== note.refs.length) rows.push(html`<p class="hint">${t("A linked entry is no longer available.")}</p>`);
  if (note.vision) rows.push(link("vision", "compass", t("Project vision")));
  return rows.length ? html`<section class="ink-sources"><h3>${t("Based on")}</h3>${rows}</section>` : "";
}

function focusInkList() {
  activeList()?.querySelector(".ink-list")?.focus({ preventScroll: true });
}
function focusInk(id) {
  if (id) {
    const pen = [...(board?.stage.querySelectorAll(".ink-pin") ?? [])].find(el =>
      (el.dataset.inks ?? el.dataset.ink).split(",").includes(id));
    pen?.focus({ preventScroll: true });
    if (document.activeElement === pen) return;
  }
  focusInkList();
}

// Keep the selected note across card recreation or a change of layout.
// Only remember the control that actually owns the keyboard.
export function rememberInkFocus(stage) {
  const active = document.activeElement;
  if (!stage.contains(active) || !active.matches(".ink-pin:focus-visible, .ink-list:focus-visible")) return;
  const id = active.getAttribute("data-ink") ?? active.getAttribute("data-inks")?.split(",")[0];
  return () => focusInk(id);
}

Object.assign(ACTIONS, {
  "ink-list"(el) {
    const list = inkEntries();
    if (list.length === 1) return ACTIONS["ink-open"]({ dataset: list[0].data });
    if (list.length) popMenu(el, list);
  },
  "ink-group"(el) {
    const ids = el.dataset.inks.split(",").map(Number);
    popMenu(el, own().filter(note => ids.includes(note.id)).map(entry));
  },
  async "ink-open"(el) {
    const owner = project, started = generation, note = own().find(n => n.id === Number(el.dataset.ink));
    if (!note) return;
    const opener = document.activeElement;
    const reason = outdated(note) ? t("The sources have changed since this note was written.")
      : note.unchecked ? t("The assistant is off for this project. The sources have not been checked again.") : "";
    const answer = await openDialog(html`<header class="ink-heading">
      <h2>${icon("edit", 20)}${heading(note)}</h2>
      <button value="close" class="btn icon-only ghost" aria-label="${t("Close")}" autofocus>${icon("x", 18)}</button></header>
      ${reason && html`<p class="hint">${reason}</p>`}<div class="ink-read">${note.observation && note.action
        ? html`<strong>${note.observation}</strong><p><b>${t("Next step")}</b> ${note.action}</p>`
        : note.text}</div>
      ${sources(note)}
      <p class="hint">${Number.isFinite(Date.parse(note.createdAt)) && `${formatDay(note.createdAt)} · `}${t("Written by your assistant. It can be wrong.")}</p>
      <div class="actions ink-actions">${Object.entries(options()).map(([action, label]) => html`<button class="btn small ${action === "discard" && "danger"}" value="${action}">${label}</button>`)}</div>`);
    if (owner !== project || started !== generation || !own().some(current => current.id === note.id)) return;
    if (answer === "vision" && note.vision) {
      here.editor?.closeEditor(false);
      return go("control", "vision");
    }
    const source = note.refs.find(id => answer === "source-" + id);
    if (source) return openItem(source);
    if (Object.hasOwn(options(), answer)) return change(note.id, answer);
    // A resize can replace the opener while the dialog holds focus.
    if (!opener?.isConnected && document.activeElement?.matches("body, dialog:not([open]) *")) {
      focusInk(opener?.classList.contains("ink-pin") ? String(note.id) : null);
    }
  },
});

// ── The map ────────────────────────────────────────────────

/** Never move a pen to supporting evidence when the relevant branch is off the page. */
function anchorOf(map, note) {
  const source = subject(note);
  if (!source) return;
  if (map.points.has(source.id)) return map.points.get(source.id);
  // A shared topic is already a fallback. Don't move it another level up.
  if (note.noPrimary) return;
  const topic = topicOf(source.id);
  if (!topic) return;
  // Tasks live in the to-do list, so their own topic remains the anchor
  // when opened. Entries on a different page must not use that shortcut.
  if (source.kind === "task" && topic.id === map.center) return map.points.get(topic.id);
  const visible = trail(topic.id).reverse().find(i => isTopic(i) && i.id !== map.center && map.points.has(i.id));
  if (visible) return map.points.get(visible.id);
}

/** Slide a single pen along its card's lower edge. Persist its position in
 * unzoomed coordinates. A new layout never strands it on a different card. */
function bindDrag(el, note, map, point) {
  const frame = frameOf(map, point, 0), side = point.side;
  const x = point.x + side * (frame.width / 2 - 24), y = point.y + frame.height / 2;
  // A folded topic shares its bottom edge with the open task count.
  // Leave room for its touch target even after zooming or adding tasks.
  const tasks = map.cards.find(card => card.id === point.id)?.open ?? 0;
  const inward = tasks >= 1000 ? 6 : tasks ? 16 : 38;
  const fits = dx => dx * side >= -inward && dx * side <= 20;
  const saved = note.y === y && Number.isFinite(note.x) && fits(note.x - x) ? note.x - x : 0;
  const shift = dx => { el.style.translate = `${dx}px`; };
  shift(saved);
  let drag = null;
  el.onpointerdown = event => {
    if (event.button || !event.isPrimary || event.pointerType === "touch") return;
    el.setPointerCapture(event.pointerId);
    el.classList.add("dragging");
    // A compact pen can be larger than its footprint on the card. Its
    // CSS translation is in the card's coordinates, before its own scale.
    const host = el.parentElement;
    drag = { x: event.clientX, y: event.clientY, scale: host.getBoundingClientRect().width / host.offsetWidth || 1 };
  };
  el.onpointermove = event => {
    if (!drag || !event.isPrimary) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (Math.hypot(dx, dy) < 5 && !drag.moved) return;
    drag.moved = true;
    drag.dx = saved + Math.round(dx / drag.scale);
    drag.valid = fits(drag.dx) && Math.abs(dy / drag.scale) <= 24;
    if (drag.valid) shift(drag.dx);
  };
  el.onlostpointercapture = () => {
    el.classList.remove("dragging");
    if (drag) { drag = null; shift(saved); }
  };
  el.onpointerup = event => {
    if (!drag || !event.isPrimary) return;
    const { moved, dx, valid } = drag;
    drag = null;
    if (!moved) return;
    const swallow = click => click.stopPropagation();
    el.addEventListener("click", swallow, { once: true });
    setTimeout(() => el.removeEventListener("click", swallow), 0);
    if (!valid) {
      shift(saved);
      return toast(t("Keep the pen next to its entry."));
    }
    change(note.id, "move", { x: x + dx, y }).finally(() => shift(saved));
  };
}

/** The board can be drawn while still detached. Reconnect popups after
 * the stage and its current navigation have taken their places. */
export function relinkInk() {
  replaceMenuAnchor("ink-list", activeList()?.querySelector(".ink-list"));
  replaceMenuAnchor("ink-group", board && $(".ink-pin[data-inks]", board.stage), focusInkList);
}

function paintPins() {
  const { stage, map } = board;
  const restoreFocus = rememberInkFocus(stage);
  showBoardInk(stage);
  $$(".ink-pin", stage).forEach(el => el.remove());
  // Keep the same anchors when a split window switches to portrait. Only
  // the label shrinks away. Off-page entries stay available in the list.
  const groups = new Map();
  for (const note of own()) {
    const point = note.kind && !note.unchecked && !outdated(note) && anchorOf(map, note);
    if (!point) continue;
    if (!groups.has(point)) groups.set(point, []);
    groups.get(point).push(note);
  }
  for (const [point, group] of groups) {
    const host = $(`.map-content > :is(.mnode,.mleaf)[data-id="${point.id}"]`, stage);
    if (!host) continue;
    const [note] = group, many = group.length > 1;
    const label = many ? String(group.length) : note.kind === "error" ? t("Review") : heading(note);
    const title = many ? tn(group.length, "One margin note for “{title}”", "{n} margin notes for “{title}”", { title: item(point.id).title })
      : shorten(entry(note).label.replace("\n", " · "), 110);
    const action = many ? html`data-act="ink-group" data-inks="${group.map(n => n.id).join(",")}" aria-haspopup="menu"`
      : html`data-act="ink-open" data-ink="${note.id}" aria-haspopup="dialog"`;
    host.insertAdjacentHTML("beforeend", html`<button type="button" class="ink-pin board-ui${note.id === fresh && moves() && " writing"}"
      title="${title}" aria-label="${title}" ${action}>${icon("edit", 15)}<span>${label}</span></button>`);
    if (!many && !point.nucleus) bindDrag(host.lastElementChild, note, map, point);
  }
  if (stage.isConnected) relinkInk();
  restoreFocus?.();
  fresh = null;
}

/** Only curated handwriting needs font metrics. The tree can restore
 * keyboard focus to a newly drawn pen immediately. */
export async function mountInk(next, changed = true) {
  if (!changed && board?.stage === next.stage && board.data === next.data) return;
  board = next;
  if (!next) return;
  const { stage, map } = next, root = $(".map-content", stage);
  paintPins();
  $(".ink-layer", root)?.remove();
  const fixed = published().find(n => map.center == null ? !n.refs.length : n.refs.includes(map.center));
  if (!fixed) return;
  await document.fonts.load(font).catch(() => {});
  if (board !== next || !root.isConnected) return;
  const layer = root.appendChild(document.createElement("div"));
  layer.className = "ink-layer";
  fill(layer, html`<div class="ink">${writing(fixed, wrap(fixed.text, map.portrait ? 114 : 278))}${arrow()}</div>`);
}
