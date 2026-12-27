// The arms to the rooms: branches like those of the map, each on a plane that
// rises from the recessed middle between the rooms towards the sign of one.
import { $, draw, html, raw } from "../core.js";
import { branch, nucleus } from "./living.js";

// The plane is projected once, when the rooms are laid out. A perspective in CSS would paint large layers anew on every frame of a zoom.
const TILT = Math.PI / 3, REACH = 400, LENS = (REACH * Math.sin(TILT)) / .6;
const project = (x, y) => { const near = LENS / (LENS - x * Math.sin(TILT)); return { x: x * Math.cos(TILT) * near, y: y * near }; };
const TIP = project(REACH, 0), ROOT = { x: 0, y: 0, nucleus: true };
const SHAFT = raw(Array.from({ length: 11 }, (_, i) => `<circle r="${180 + 370 * (i / 10) ** 1.5}" cy="${76 * (1 - i / 10)}" opacity="${.08 + .27 * (i / 10)}"/>`).join(""));

/** Draws the middle between the rooms and an arm to each of them, as they lie now. */
export function drawRoutes(stage, { areas, shallow }) {
  const origin = $(".workspace-origin", stage), rooms = areas.slice(1).map(({ key, zone }) => ({ key, x: (zone.left + zone.right) / 2, y: (zone.top + zone.bottom) / 2 }));
  if (!rooms.length) return draw(origin, "");
  const [x, y] = ["x", "y"].map((axis) => { const all = rooms.map((room) => room[axis]); return (Math.min(...all) + Math.max(...all)) / 2; });
  const arms = rooms.map(({ key, ...room }) => ({ key, turn: Math.atan2(room.y - y, room.x - x), length: Math.hypot(room.x - x, room.y - y) }));
  const bow = shallow ? 52 : 100, to = { ...TIP, side: 1, curve: [project(0, 0), project(138, bow), project(275, -bow * .23), TIP] };
  Object.assign(origin.style, { left: `${x}px`, top: `${y}px` });
  // A room in the middle covers the recess; its rim would look like a mark on that room.
  origin.classList.toggle("covered", arms.some(({ length }) => length < 740));
  draw(origin, html`<div class="shaft"><svg viewBox="-560 -560 1120 1120">${SHAFT}</svg></div><div class="depth-plane"><svg class="medges">${
    arms.map(({ key, turn, length }, i) => html`<g class="rising-arm" data-route="${key}" transform="rotate(${(turn * 180) / Math.PI}) scale(${length / TIP.x})">${branch(ROOT, { ...to, id: i + 1 }, 260, i, null, `workspace-${key}`)}</g>`)
  }</svg><div class="seed">${nucleus()}</div></div>`);
}
