// What grows on the map, drawn from fixed numbers: the core, the silk of the
// cards, the threads between them, and the light that runs along a thread. New
// data never reshuffles a single line.
import { $, moves, raw } from "../core.js";
import { connector, vein } from "./geometry.js";

const TURN = Math.PI * 2, two = (value) => Math.round(value * 100) / 100, pt = ({ x, y }) => `${two(x)} ${two(y)}`;
/** The point at t on the curve through the first four of these points. */
export function on([a, b, c, d], t) {
  const u = 1 - t, at = (k) => a[k] * u ** 3 + 3 * b[k] * t * u ** 2 + 3 * c[k] * u * t ** 2 + d[k] * t ** 3;
  return { x: at("x"), y: at("y") };
}

// ── The core ────────────────────────────────────────────────

/** An uneven ring about (150, 150) that closes without a seam. */
export function ring(radius, phase, swell) {
  const points = Array.from({ length: 96 }, (_, k) => {
    const a = (k * TURN) / 96, r = radius + swell * (5.2 * Math.sin(3 * a + phase) + 2.7 * Math.cos(5 * a - phase) + 1.6 * Math.sin(8 * a + phase));
    return pt({ x: 150 + Math.cos(a) * r, y: 150 + Math.sin(a) * r });
  });
  return `M${points.join("L")}Z`;
}

const HORIZON = raw(`<svg class="horizon" aria-hidden="true" viewBox="-50 -50 400 400"><defs>
  <linearGradient id="silk" x2=".12" y2="1"><stop class="silk-light"/><stop class="silk-calm" offset=".46"/><stop class="silk-shade" offset="1"/></linearGradient>
  <radialGradient id="candle" cx="0" cy=".5" r=".78"><stop class="candle-near"/><stop class="candle-far" offset=".5"/><stop class="candle-out" offset="1"/></radialGradient>
  <radialGradient id="root" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="230"><stop class="root-core" offset=".38"/><stop class="root-own" offset="1"/></radialGradient>
</defs><path class="ring" d="${ring(143, .4, .42)}"/><path class="ring far" d="${ring(186, 1.3, .6)}"/></svg>`);
/** What lies behind the core: two rings, a hint of the years a tree has grown, and the light all cards of the map share. */
export const horizon = () => HORIZON;

const loops = Array.from({ length: 7 }, (_, i) => `<path d="${ring(103 + i * 1.5, i * .9, .3 + i * .05)}" opacity="${two(.62 - i * .075)}"/>`);
const tide = (name, ...part) => `<g class="tide${name}">${loops.slice(...part).join("")}</g>`;
const SPOOL = raw(`<svg class="membrane" aria-hidden="true" viewBox="0 0 300 300" fill="none" stroke="currentColor">${tide("", 0, 3)}${tide(" reverse", 3, 5)}${tide(" late", 5)}</svg>`);
/** The core itself is wound from a few fine threads, like silk on a spool. They drift in three groups. */
export const nucleus = () => SPOOL;

// ── The cards ───────────────────────────────────────────────

/**
 * A card is a piece of silk gathered by its thread. The outline leaves the joint along the thread, opens like a calyx and
 * ends round: `gather` is how far the folds reach into the cloth, `round` how early its far end begins to bend.
 */
function silk(name, w, h, gather, round) {
  const m = h / 2, flat = w - round - gather;
  const upper = [[0, m], [gather * .17, m * .985], [gather * .28, m * .73], [gather * .4, m * .49], [gather * .54, m * .2], [gather * .72, .8], [gather, .8],
    [gather + flat * .32, -.5], [gather + flat * .68, 1.6], [w - round, .8], [w - round * .39, .3], [w, m * .42], [w, m]].map(([x, y]) => ({ x, y }));
  const lower = upper.map(({ x, y }) => ({ x, y: h - y }));
  const outline = `${[...upper, ...lower.toReversed().slice(1)].map((p, k) => (k ? (k % 3 === 1 ? "C" : " ") : "M") + pt(p)).join("")}Z`;
  // The thread runs on into the hem and thins out on its way around.
  const hem = (edge, reach, inward) => {
    const line = Array.from({ length: reach }, (_, k) => on(edge.slice(3 * Math.floor(k / 14)), (k % 14) / 14));
    const inner = line.map(({ x, y }, k) => {
      const next = line[Math.min(reach - 1, k + 1)], last = line[Math.max(0, k - 1)], dx = next.x - last.x, dy = next.y - last.y;
      const depth = (inward * 1.9 * (1 - k / (reach - 1)) ** 1.25) / Math.hypot(dx, dy);
      return { x: x - dy * depth, y: y + dx * depth };
    });
    return `M${[...line, ...inner.reverse()].map(pt).join("L")}Z`;
  };
  const cloth = (lit) => raw(`<svg class="${name}" aria-hidden="true" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><path class="husk" d="${outline}"/><path class="sheen" fill="url(#silk) none" d="${outline}"/>${
    lit ? `<path class="warmth" fill="url(#candle) none" d="${outline}"/>` : ""}<path class="hem" d="${hem(upper, 41, 1) + hem(lower, 36, -1)}"/></svg>`);
  const plain = cloth(false), warm = cloth(true);
  return (lit) => (lit ? warm : plain);
}
/** The silk of a topic and, in a smaller piece, that of an entry. `lit` lets candlelight shine through. */
export const family = silk("family", 260, 80, 64, 46), petal = silk("petal", 320, 56, 40, 32);

/** One pearl for each child of a topic, up to eight. They show when somebody comes near; the number beside them is exact. */
export function buds(total) {
  const n = Math.min(8, total), step = Math.min(.42, 2.2 / Math.max(1, n - 1));
  return raw(`<svg class="buds" aria-hidden="true" viewBox="0 0 44 44">${Array.from({ length: n }, (_, i) => {
    const a = (i - (n - 1) / 2) * step;
    return `<circle cx="${two(22 + 19.5 * Math.cos(a))}" cy="${two(22 + 19.5 * Math.sin(a))}" r="1.6" style="--i:${i}"/>`;
  }).join("")}</svg>`);
}

// ── The threads ─────────────────────────────────────────────

/** A thread as a shape, strong at the core and fine where it meets the hem of its card. `share` draws only its beginning. */
function sheath(from, to, share = 1) {
  const way = vein(from, to), [rim] = way, [body, tip] = to.leaf ? [2.3, .5] : [3.9, .75], left = [], right = [];
  const put = (curve, t, ahead, width) => {
    const at = on(curve, t), next = on(curve, t + ahead), dx = next.x - at.x, dy = next.y - at.y;
    // The arm of a room grows towards whoever looks at it.
    const f = (width * (to.curve ? .5 + (1.4 * at.x) / to.x : 1)) / Math.max(.0001, Math.hypot(dx, dy));
    left.push(pt({ x: at.x + dy * f, y: at.y - dx * f }));
    right.push(pt({ x: at.x - dy * f, y: at.y + dx * f }));
  };
  if (!to.curve) {
    // It has grown out of the core and is not stuck to its rim: the last stretch opens like the foot of a branch, turns towards the middle and runs on beneath the disc.
    const next = on(way, .02), dx = next.x - rim.x, dy = next.y - rim.y, back = (Math.hypot(rim.x, rim.y) * .13) / Math.hypot(dx, dy);
    const bend = { x: rim.x - dx * back, y: rim.y - dy * back }, foot = [{ x: rim.x * .72, y: rim.y * .72 }, bend, bend, rim];
    for (let j = 0; j < 12; j += 1) put(foot, j / 12, .01, (body + tip) * (1 + 1.15 * (1 - j / 12) ** 2.6));
  }
  for (let j = 0; j <= 30 * share; j += 1) {
    const t = j / 30;
    put(way, t, .001, tip + body * (1 - t) ** 2.3 + Math.sin(t * TURN * 1.3 + to.id) * .2 * (1 - t));
  }
  return `M${[...left, ...right.reverse()].join("L")}Z`;
}

/** One shoot with one leaf on the outer side of the bend is enough to see that this has grown. */
function shoot(from, to) {
  if (to.vertical) return "";
  const way = vein(from, to), t = .4 + ((to.id * 7) % 5) * .045, root = on(way, t), next = on(way, t + .02), l = Math.hypot(next.x - root.x, next.y - root.y);
  const ux = (next.x - root.x) / l, uy = (next.y - root.y) / l, side = to.id % 2 ? 1 : -1, reach = 25 + ((to.id * 13) % 11);
  const at = (along, out) => pt({ x: root.x + ux * along - uy * out * side, y: root.y + uy * along + ux * out * side }), tip = at(reach, 15);
  return `<path class="shoot" d="M${pt(root)}Q${at(reach * .55, 2.5)} ${tip}"/><path class="leaflet" d="M${tip}Q${at(reach + 1, 22)} ${at(reach + 8.5, 23.5)}Q${at(reach + 8, 16.5)} ${tip}Z"/>`;
}

/**
 * The thread from the core to a node. A topic has the full one, with a second ply, a shoot and an end that lights up, as long
 * as its `index` is among the first; an entry has a twig. With a `delay` it grows out of the core, `lit` it ends in candlelight.
 */
export function branch(from, to, hue, index, delay, id = to.id, lit = false) {
  const path = connector(from, to), whole = !to.leaf && index < 14, line = (name) => `<path class="${name}" pathLength="100" d="${path}"/>`;
  const { x, y } = vein(from, to)[3];
  return raw(`<g class="medge${whole ? " primary" : ""}${to.leaf ? " twig" : ""}${delay == null ? "" : " growing"}${lit ? " candlelit" : ""}" data-id="${id}" style="--h:${hue};--delay:${delay ?? 0}ms;--phase:-${two((to.id * 1.7) % 9)}s">${
    whole || to.leaf ? `<path class="aura" d="${path}"/><g class="fibres"><path class="sheath" d="${sheath(from, to)}"/>${to.curve ? "" : `<path class="root" fill="url(#root) none" d="${sheath(from, to, .5)}"/>`}${
      whole ? `<path class="ply" d="${connector(from, to, 21)}"/>${shoot(from, to)}` : ""}</g>` : ""}${line("nerve")}${line("signal")}${
    whole ? `${line("spark")}<circle class="echo" cx="${two(x + 2 * to.side)}" cy="${y}" r="8"/>` : ""}</g>`);
}

// ── Light ───────────────────────────────────────────────────

/** A card and its thread are one: whoever comes near the card lifts both, for as long as the pointer, the finger or the keyboard stays. */
function bindNear(stage) {
  const threadOf = (card) => $(`.medge[data-id="${card.dataset.id}"]`, stage), cardAt = (el) => el.closest(".mnode:not(.root), .mleaf");
  let near = null;
  const approach = (card) => {
    if (card === near) return;
    for (const [el, on] of [[near, false], [card, true]]) for (const part of el ? [el, threadOf(el)] : []) part?.classList.toggle("near", on);
    near = card;
  };
  stage.addEventListener("pointerover", (e) => { if (e.pointerType !== "touch" && !e.buttons) approach(cardAt(e.target)); });
  stage.addEventListener("pointerdown", (e) => { if (e.pointerType === "touch") approach(cardAt(e.target)); });
  for (const type of ["pointerup", "pointercancel"]) stage.addEventListener(type, (e) => { if (e.pointerType === "touch") approach(null); });
  stage.addEventListener("focusin", (e) => { if (e.target.matches(":focus-visible")) approach(cardAt(e.target)); });
  for (const type of ["pointerleave", "focusout"]) stage.addEventListener(type, () => approach(null));
}

/** The light in the core follows the pointer, and its eye a little. Returns what puts it out. */
export function bindLight(stage) {
  bindNear(stage);
  const [cores, origins, plinths] = ["nucleus", "workspace-origin", "plinth"].map((name) => stage.getElementsByClassName(name));
  const lean = (el, name, x, y) => { for (const [axis, by] of [["x", x], ["y", y]]) if (by === undefined) el?.style.removeProperty(`--${name}-${axis}`); else el.style.setProperty(`--${name}-${axis}`, `${two(by)}px`); };
  // What lies on the ground stays where it is, only the shadows move.
  const cast = (x, y) => { for (const el of plinths) el.style.translate = x || y ? `${two(x * .56)}px ${two(y * .42)}px` : ""; };
  let frame = 0, at;
  const rest = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    lean(origins[0], "look");
    lean(cores[0], "eye");
    cast(0, 0);
    $(".lens > i", cores[0]).style.opacity = "0";
  };
  const follow = () => {
    frame = 0;
    if (!moves() || stage.matches("[data-room], .arranging, .moving")) return rest();
    if (origins[0] && stage.dataset.framing === "landscape") {
      const { left, top, width, height } = stage.getBoundingClientRect();
      return lean(origins[0], "look", (.5 - (at.clientX - left) / width) * 260, (.5 - (at.clientY - top) / height) * 220);
    }
    // The housing does not move with the eye, so measuring it here never feeds back into the next frame.
    const [core] = cores, { left, top, width, height } = core.getBoundingClientRect(), dx = at.clientX - left - width / 2, dy = at.clientY - top - height / 2, far = Math.hypot(dx, dy);
    if (width < 48 || far > 1050) return rest();
    // The eye has settled before the pointer reaches a button in the core.
    const eye = (103 / Math.max(far, 410)) * Math.max(0, Math.min(1, (1050 - far) / 300, (far - width / 2) / 160)), reach = 78 / Math.max(far, 115), glow = $(".lens > i", core);
    lean(core, "eye", dx * eye * .4, dy * eye * .4);
    if (stage.dataset.atLimit === "true") cast(dx * eye, dy * eye);
    glow.style.transform = `translate(${two(dx * reach)}px,${two(dy * reach)}px)`;
    glow.style.opacity = two(Math.max(0, Math.min(1, (520 - far) / 280)));
  };
  stage.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch" || e.buttons || !moves()) return;
    at = e;
    frame ||= requestAnimationFrame(follow);
  });
  for (const type of ["pointerleave", "pointerdown"]) stage.addEventListener(type, rest);
  return rest;
}

// ── What has changed ────────────────────────────────────────

/** What an AI has just brought, by the card that shows it, until its light has been carried there. */
const news = new Map();

/** The cards closest to what has changed since `before`, at most six: many files in one topic make a single pulse. */
export function changes(before, items, points) {
  const active = new Set(), known = new Map(before?.map((entry) => [entry.id, entry])), parents = new Map(items.map(({ id, parent }) => [id, parent]));
  news.clear();
  if (!before || before === items) return active;
  for (const entry of items) {
    const old = known.get(entry.id);
    if (entry.kind === "task" || (old && ["updated", "parent", "status"].every((name) => old[name] === entry[name]))) continue;
    let { id } = entry;
    while (id != null && !points.has(id)) id = parents.get(id);
    const point = points.get(id);
    if (!point) continue;
    const card = point.row ? point.parent : id;
    active.add(card);
    if (entry.review && !old?.review) news.set(card, [...(news.get(card) ?? []), ...(point.row ? [id] : [])]);
    if (active.size === 6) break;
  }
  return active;
}

/**
 * Light runs along the thread to the card of `id`, and a ring goes out from there; nothing else moves. What an AI has brought
 * comes as candlelight, once: the silk opens and the wick begins to burn. `preview` is the small one for a pointer coming near.
 */
export function pulse(stage, points, id, preview = false) {
  const brought = preview ? undefined : news.get(id);
  if (!preview) news.delete(id);
  let point = points.get(id);
  if (point?.row) point = points.get(point.parent);
  if (!point || !moves() || document.hidden) return;
  const node = `.mnode[data-id="${point.id ?? ""}"]`, time = preview ? 460 : brought ? 900 : 560, arrival = point.nucleus ? 0 : time * .65;
  const flash = (selector, frames, delay, duration, timing) => {
    const el = $(selector, stage);
    // Safari cannot afford more than what is inside an SVG (`.flat`, board.css).
    if (!el || (stage.matches(".flat") && !el.ownerSVGElement)) return;
    for (const running of el.getAnimations()) if (running.id === "pulse") running.cancel();
    el.animate(frames, { id: "pulse", duration, delay, easing: "ease-in-out", ...timing });
  };
  const candle = brought && { stroke: "var(--candle-glow)" };
  const run = (key, delay) => flash(`.medge[data-id="${key}"] .signal`, [{ strokeDashoffset: "11px", opacity: 0, ...candle }, { opacity: 1, offset: .17 }, { opacity: .95, offset: .76 }, { strokeDashoffset: "-100px", opacity: 0, ...candle }], delay, time);
  if (!point.nucleus) run(point.id, 0);
  flash(`${node} .ripple`, [{ opacity: 0, transform: "scale(.94)" }, { opacity: preview ? .48 : .95, offset: .22 }, { opacity: 0, transform: `scale(${point.nucleus ? 1.25 : 4.5})` }], arrival, preview ? 480 : 780);
  if (!brought) return;
  const light = (where, delay) => {
    const soft = { easing: "cubic-bezier(.22, .8, .2, 1)", fill: "backwards" };
    flash(`${where} .flame`, [{ opacity: 0, transform: "scale(.2)" }, { opacity: 1, transform: "none" }], delay, 700, soft);
    for (const glow of [".halo", ".warmth"]) flash(`${where} ${glow}`, [{ opacity: 0 }, { opacity: 1 }], delay, 1100, soft);
  };
  if (!point.nucleus) {
    light(node, arrival);
    flash(`${node} > .paper-head`, [{ transform: "none" }, { transform: "scale(1.03)", offset: .34 }, { transform: "none" }], arrival, 1000);
  }
  brought.slice(0, 6).forEach((key, k) => {
    run(key, 90 + k * 110);
    light(`.mleaf[data-id="${key}"]`, 90 + k * 110 + time * .6);
  });
}
