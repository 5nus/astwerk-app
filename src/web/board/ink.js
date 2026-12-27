// Annotations follow their own project. Published notes are part of the static
// edition. Only those returned by the local assistant can be edited.
import { $, ACTIONS, S, api, fill, guard, html, item, moves, openDialog, popMenu, publicView, reload, t, toast, trail } from "../core.js";
import { mapFrame } from "./camera.js";
import { frameOf } from "./geometry.js";

let board, owner, pending, sequence = 0, visible = [];
const current = () => owner != null && owner === S.data?.project.id ? visible : [];
const published = () => S.data?.annotations?.filter(n => n.status === "visible") ?? [];
const options = () => ({ todo: t("Turn into a to-do"), note: t("Keep as a note"), hide: t("Hide"), discard: t("Discard") });
export const inkEntries = () => current().map(({ id, text }) => ({
  act: "ink-open", icon: "edit", data: { ink: id }, label: text.length > 44 ? text.slice(0, 43) + "…" : text,
}));

export function setInk(project, notes = [], fresh) {
  owner = project;
  visible = notes.filter(n => n.status === "visible").sort((a, b) => b.id - a.id).slice(0, 3);
  pending = fresh;
  paint();
}

async function change(project, id, action, point) {
  if (project !== owner || !current().some(n => n.id === id)) return;
  const data = await api("PATCH", `/api/assistant/${project}/${id}`, { action, ...point });
  if (owner !== project || S.data?.project.id !== project) return;
  setInk(project, data.annotations);
  if (action === "todo" || action === "note") {
    await reload();
    toast(action === "note" ? t("Kept as a note") : t("Added to your to-dos"));
  }
}

Object.assign(ACTIONS, {
  "ink-menu"(button) {
    popMenu(button, Object.entries(options()).map(([action, label]) => ({
      act: "ink-change", data: { action, ink: button.dataset.ink, project: owner }, label, danger: action === "discard",
    })));
  },
  "ink-change": guard(({ dataset }) => change(+dataset.project, +dataset.ink, dataset.action)),
  "ink-open"({ dataset }) {
    const project = owner, note = current().find(n => n.id === +dataset.ink);
    if (!note) return;
    return openDialog(html`<h2>${t("Margin note")}</h2><p class="ink ink-read">${note.text}</p>
      <p class="set-note">${t("Written by your assistant. It can be wrong.")}</p>
      <div class="actions">${Object.entries(options()).map(([key, label]) => html`<button value="${key}" class="btn ${key === "discard" && "danger"}">${label}</button>`)}
      <button value="close" class="btn primary">${t("Close")}</button></div>`, false,
    action => action === "close" ? undefined : change(project, note.id, action));
  },
});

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
  const pace = Math.min(380, 2400 / rows.length);
  let marked = false;
  return rows.map((row, i) => {
    const slope = Math.sin(note.id + i * 3.8), key = !marked && /\b[A-ZÄÖÜ][\p{L}-]{6,17}\b/u.exec(row);
    if (key) marked = true;
    const line = key ? html`${row.slice(0, key.index)}<span>${key[0]}<svg aria-hidden="true" viewBox="0 0 100 32" preserveAspectRatio="none"><path pathLength="1" d="M1 28 Q65 21 99 27 Q70 25 31 30"/></svg></span>${row.slice(key.index + key[0].length)}` : row;
    return html`<span class="ink-line" style="--pace:${pace}ms;--delay:${i * pace}ms;margin-left:${6 + slope * 5}px;rotate:${1.2 * slope}deg">${line}</span> `;
  });
}
const arrow = (style = "") => html`<svg class="ink-arrow" aria-hidden="true" viewBox="0 0 25 20" style="${style}"><path pathLength="1" d="${publicView ? "M1 15Q7 4 22 9l-7-6M22 9l-7 5" : "M2 16Q6 5 22 9L15 3M22 9L15 15"}"/></svg>`;
export function roomInk(key, entries) {
  const note = published().find(n => n.refs.some(id => key === "todo" ? item(id)?.kind === "task" : entries.some(e => e.id === id)));
  return note ? html`<div class="ink room-ink" role="note">${writing(note, [note.text])}</div>` : "";
}

const overlaps = (a, b) => a.x < b.x + b.w + 16 && b.x < a.x + a.w + 16 && a.y < b.y + b.h + 16 && b.y < a.y + a.h + 16;
const position = ({ x, y, w }) => `left:${x}px;top:${y}px;width:${w}px`;

// Search a grid inside the opening view. Prefer the handwritten position,
// then the space nearest a visible ancestor of the referenced entry.
function arrange(stage, map, notes) {
  const width = stage.clientWidth, height = stage.clientHeight, view = mapFrame(map, width, height - 48);
  const dx = (width / 2 - 22) / view.z, dy = (height / 2 - 58) / view.z;
  const blocks = [...map.points.values()].map(point => {
    const { left: x, top: y, width: w, height: h } = frameOf(map, point, 0);
    return { x, y, w, h };
  });
  if (map.empty) blocks.push({ x: -215, y: 100, w: 430, h: 225 });
  const result = [];
  for (const note of notes) {
    const rows = wrap(note.text, 244), w = 260, h = rows.length * 30;
    const target = note.refs.flatMap(trail).map(e => map.points.get(e.id)).filter(Boolean).at(-1) ?? map.cards[0];
    const ideal = Number.isFinite(note.x) && Number.isFinite(note.y) ? { x: note.x, y: note.y } : { x: target.x - w / 2, y: target.y - h / 2 };
    let best, score = Infinity;
    const consider = (x, y) => {
      const cost = (x - ideal.x) ** 2 + (y - ideal.y) ** 2, box = { x, y, w, h };
      if (cost < score && !blocks.some(b => overlaps(b, box))) { best = box; score = cost; }
    };
    if (Number.isFinite(note.x) && Number.isFinite(note.y)) consider(note.x, note.y);
    for (let y = view.y - dy; score && y + h <= view.y + dy; y += 14)
      for (let x = view.x - dx; x + w <= view.x + dx; x += 16) consider(x, y);
    if (!best) continue;
    blocks.push(best);
    const angle = Math.atan2(target.y - best.y - h / 2, target.x - best.x - w / 2);
    const distance = Math.min(w / Math.abs(Math.cos(angle)), h / Math.abs(Math.sin(angle))) / 2;
    result.push({ note, box: best, content: html`${writing(note, rows)}${arrow(`transform:rotate(${angle}rad) translateX(${distance}px)`)}` });
  }
  return result;
}

function movable(button, note, box) {
  const project = owner;
  button.onpointerdown = e => {
    if (e.button || !e.isPrimary) return;
    const scale = button.parentElement.getBoundingClientRect().width / 1000;
    let point;
    button.setPointerCapture(e.pointerId);
    button.onpointermove = next => {
      if (next.pointerId !== e.pointerId) return;
      const x = next.clientX - e.clientX, y = next.clientY - e.clientY;
      if (!point && Math.hypot(x, y) < 4) return;
      point = { x: box.x + x / scale, y: box.y + y / scale };
      button.style.cssText = position({ ...box, ...point });
    };
    button.onlostpointercapture = () => { button.onpointermove = null; button.style.cssText = position(box); };
    button.onpointerup = end => {
      if (end.pointerId !== e.pointerId) return;
      button.onpointermove = button.onlostpointercapture = null;
      if (!point) return;
      const swallow = ev => ev.stopImmediatePropagation();
      button.addEventListener("click", swallow, { once: true });
      setTimeout(() => button.removeEventListener("click", swallow), 0);
      guard(async () => {
        try { await change(project, note.id, "move", point); }
        catch (error) { button.style.cssText = position(box); throw error; }
      })();
    };
  };
}

const resize = new ResizeObserver(() => {
  if (board && board.size !== dimensions()) paint();
});
const dimensions = () => [board.stage.clientWidth, board.stage.clientHeight].join("/");
export function mountInk(next) {
  resize.disconnect();
  board = next;
  if (board) resize.observe(board.stage);
  paint();
}

async function paint() {
  const turn = ++sequence;
  if (!board) return;
  const { stage, map } = board, root = $(".map-content", stage);
  board.size = dimensions();
  root.querySelectorAll(".ink-layer, .margin-notes").forEach(layer => layer.remove());
  const fixed = published().find(n => map.center == null ? !n.refs.length : n.refs.includes(map.center));
  const notes = current().filter(n => map.center == null || n.refs.some(id => trail(id).some(e => e.id === map.center)));
  if (!fixed && !notes.length) return;
  await document.fonts.load(font).catch(() => {});
  if (turn !== sequence || !root.isConnected) return;
  const layer = root.appendChild(document.createElement("div"));
  if (fixed) {
    layer.className = "ink-layer";
    fill(layer, html`<div class="ink">${writing(fixed, wrap(fixed.text, map.portrait ? 114 : 278))}${arrow()}</div>`);
  } else if (!publicView) {
    layer.className = "margin-notes";
    const placed = map.portrait ? [] : arrange(stage, map, notes);
    if (!placed.length) placed.push({ note: notes[0], box: { x: map.portrait && !map.empty ? -52 : -115, y: map.empty ? -159 : map.portrait ? 113 : 127, w: 230 } });
    fill(layer, html`${placed.map(({ note, box, content }) => html`<button type="button" class="ink board-ui ${!content && "ink-teaser"} ${pending === note.id && moves() && "writing"}"
      style="${position(box)}" data-ink="${note.id}" data-act="${content ? "ink-menu" : "ink-open"}" title="${t("Margin note")}" ${content && html`aria-haspopup="menu"`}>
      ${content ?? html`<span class="ink-line">${note.text}</span>`}</button>`)}`);
    placed.forEach(({ note, box, content }, i) => { if (content) movable(layer.children[i], note, box); });
    pending = null;
  }
}
