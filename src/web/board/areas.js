// The frames of the areas around the map: their names, their places and what
// leads from one to the next. What is inside them is drawn by rooms/.
import { $, $$, html, icon, publicView, t, tc } from "../core.js";
import { here } from "../parts.js";
import { roomInk } from "./ink.js";
import { drawRoutes } from "./relief.js";

const place = ({ left, right, top, bottom }) => `left:${left}px;top:${top}px;width:${right - left}px;height:${bottom - top}px`;
/** The surface itself, in the words board.css counts with. */
export function surfaceStyle({ key, x, y, width, height, scale, field }) {
  if (key === "map") return `transform:translate(${x - field.left * scale}px,${y - field.top * scale}px) scale(${scale})`;
  if (key !== "todo" && key !== "temp") return `left:${x + width / 2}px;top:${y + height / 2}px;width:${width}px;height:${height}px;--source-scale:${width / 800};--max-reading:${Math.min(width / 320, height / 220)}`;
  return `left:${x}px;top:${y}px;width:${width}px;${key === "temp" ? `height:${height}px;` : ""}--max-reading:${Math.min(width / 320, height / 230)};--wide:${width}px;--tall:${height}px`;
}

/** The frame of an area with its name, a door into it. While the areas are arranged, each lies under grips of its size. */
export function frame({ key, zone, closed }, { label, sign, count, summary }, arranging) {
  const name = { label: key === "todo" ? t("To-do list") : label };
  const grips = arranging && html`<button type="button" class="arrange-grip" data-area="${key}" style="${place(zone)}" aria-label="${t("Move {label} · drag or arrow keys", name)}" title="${name.label}"></button>
    <button type="button" class="size-grip" data-size="${key}" style="left:${zone.right}px;top:${zone.bottom}px" ${closed && "hidden"} aria-label="${t("Resize {label} · drag or arrow keys", name)}" title="${t("Resize")}"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 14L14 2M8 14L14 8" stroke="currentColor" stroke-width="2" fill="none"/></svg></button>`;
  const door = html`<div class="zone" style="${place(zone)}">${key !== "map" && html`<i class="plinth" aria-hidden="true"></i>`}<button type="button" data-act="zone" data-key="${key}" title="${t("Open {name}", { name: label })}">${
    key === "map" ? icon(sign, 18) : here.rooms.roomMark(key)}<span>${label}</span>${count !== undefined && html`<small>${count}</small>`}${summary && html`<em>${summary}</em>`}${icon("expand", 16)}</button>${
    key === "todo" && !publicView && html`<button type="button" class="landmark-grip todo-grip" title="${t("Move to-dos")}" aria-label="${t("Move to-dos")}">${icon("move", 16)}</button>`}</div>`;
  return [door, grips];
}

const last = ({ key }) => key === "temp";
/** The rooms in the order they are read in: the temporary one comes last. */
export const inOrder = ({ areas }) => areas.slice(1).sort((a, b) => last(a) - last(b));
/** The shells of all rooms. */
export const shells = (map, arranging) => inOrder(map).map((room) => {
  const { key, closed, progress, list } = room, [door, grips] = frame(room, room, arranging);
  if (["todo", "sources", "documents"].includes(key)) room.ink = roomInk(key, list);
  return html`<div class="area${key === "todo" ? " todo-area" : key === "temp" ? " temp-area" : ""}" ${key === "todo" && html`style="--completion:${progress}"`} ${!closed && "data-scroll-zone"} data-zone="${key}">${door}${here.rooms.surface(room, { style: surfaceStyle(room) })}${grips}</div>`;
});

/** Puts an area where it lies now. What is inside stays as it is, also for somebody who is writing there. */
export function layArea(el, area) {
  const { key, zone, width, height } = area;
  for (const part of el.children) part.style.cssText = part.matches(".zone, .arrange-grip") ? place(zone) : part.matches(".size-grip") ? `left:${zone.right}px;top:${zone.bottom}px` : surfaceStyle(area);
  if (key === "temp") for (const [name, value] of [["wide", width], ["tall", height]]) el.style.setProperty(`--${name}`, `${value}px`);
}
export function lay(stage, map) {
  stage.classList.toggle("stacked", map.stacked);
  stage.classList.toggle("shallow", map.shallow);
  for (const el of $$(".area", stage)) { const area = map.areas.find(({ key }) => key === el.dataset.zone); if (area) layArea(el, area); }
  // The arms reach for rooms that are there.
  if ($(".area + .workspace-depth + .area", stage)) drawRoutes(stage, map);
}

/** The switch at the foot of the board. */
export function compass({ areas }, framing) {
  // Known by their names: one never becomes the other under somebody's finger.
  const choice = (act, view, sign, label) => html`<button type="button" id="to-${act}" data-act="${act}" aria-pressed="${framing === view}">${sign}${label}</button>`;
  return html`${choice("map-home", "map", icon("tree", 16), t("Mind map"))}${areas.length === 1 ? choice("configure-areas", "landscape", icon("plus", 16), t("Add area"))
    : choice("landscape", "landscape", html`<svg width="20" height="16" viewBox="0 0 24 16" aria-hidden="true"><g fill="currentColor"><circle cx="4" cy="8" r="2.4"/><circle cx="12" cy="3" r="2.4"/><circle cx="12" cy="13" r="2.4"/><circle cx="20" cy="8" r="2.4"/></g></svg>`, tc("feature", "Workspaces"))}`;
}

/** The way between the rooms, as one line of names in front of the tools of the open one. */
export function roomNav(map, open) {
  const rooms = inOrder(map), link = ({ key, label, sign }, count) => html`<button type="button" data-act="zone" data-key="${key}" title="${label}" aria-label="${label}" aria-current="${key === open}">${icon(sign, 16)}<span>${label}</span>${count !== undefined && html`<small aria-hidden="true">${count}</small>`}</button>`;
  return html`<button type="button" data-act="leave-workspace" title="${t("Back to overview (Esc)")}" aria-label="${t("Back to the overview")}">${icon("back", 17)}<span>${tc("workspace", "Overview")}</span><kbd>Esc</kbd></button>
    <div>${link({ key: "map", label: t("Mind map"), sign: "tree" })}<span class="room-sign" aria-hidden="true">${rooms.map(({ key }) => html`<i data-sign="${key}">${here.rooms.roomMark(key)}</i>`)}</span>${rooms.map((room) => link(room, room.open ?? room.count))}</div>`;
}

/** The tools while the areas are arranged. */
export const arrangeBar = (own) => html`<button type="button" data-act="arrange-settings" aria-haspopup="menu">${icon("settings", 16)} ${own ? t("This project only") : t("All projects")}</button><button type="button" class="btn arrange-done" data-act="arrange-done">${icon("check", 16)} ${tc("arrange", "Done")}</button>`;
