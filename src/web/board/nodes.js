// What stands on the map: the topic in the middle, those around it and their
// entries, and how their words are set. All of it is markup and nothing is
// measured on the page, so the map can be drawn anew at any time.
import { S, connectionsAvailable, descriptionKey, drawnSite, entryLead, entryLine, entryVisual, excerpt, flame, html, hueOf, icon, item, kindIcon, kindName, publicView, sourceDescription, sourceDomain, t, tc, tn } from "../core.js";
import { CORE, LEAF_H, LEAF_W, PILL, WIDTH } from "./geometry.js";
import * as standard from "./living.js";
import { CEILING } from "./optics.js";

// On the illustrated website the same pen draws the journey and the live map.
const { branch, buds, family, horizon, nucleus, petal } = drawnSite
  ? await import("/site/drawn/map.js").catch(() => standard)
  : standard;

// ── How words are set ───────────────────────────────────────

const pen = document.createElement("canvas").getContext("2d"), widths = new Map();
// A width measured before its typeface was here is wrong.
document.fonts.addEventListener("loadingdone", () => widths.clear());
/** How wide a text is in the hand of the titles. */
function measure(text, size = 20) {
  const key = `${size} ${text}`;
  if (!widths.has(key)) {
    if (widths.size > 2048) widths.clear();
    pen.font = `600 ${size}px "Klee One", "Hanken Grotesk", system-ui, sans-serif`;
    widths.set(key, pen.measureText(text).width);
  }
  return widths.get(key);
}

/** The title of a topic: its size, the column it runs in, and how far it may grow when the map is seen from afar. The measures are those of board.css. */
function setTitle(title, core, full, counted) {
  const words = title.trim().split(/\s+/), longest = Math.max(...words.map((word) => measure(word)));
  const natural = core ? 20 : 17, fits = ((core ? 172 : 208) * 20) / longest, size = fits < 16 ? natural : Math.min(natural, fits), scale = size / 20;
  const wide = (from, to) => measure(words.slice(from, to).join(" ")) * scale, text = wide();
  // Two even lines instead of one and a bit, if a gap between two words allows that.
  const even = !core && longest * scale <= 158 && text < 289 && (text <= 158 || words.some((_, k) => k > 0 && wide(0, k) <= 158 && wide(k) <= 158));
  const width = even ? 158 : core ? CORE - 28 : WIDTH - 64, height = size * (1.2 * (text <= width ? 1 : core ? 3 : 2) + .07), ink = Math.min(width, text + 2);
  const cap = Math.min(CEILING, ...(core ? [(CORE * full.core * .88) / Math.hypot(ink, height)] : [(full.width - 76 * full.topic) / ink, (full.header * full.topic * .77) / height]));
  return {
    frame: `--rise:${((height * (cap / (core ? full.core : full.topic) - 1)) / 2).toFixed(1)}px;--cap:${Math.max(1, cap).toFixed(3)}${counted ? `;--drop:${core ? 11.5 : 10.5}px` : ""}`,
    line: [size < natural && `--size:${size.toFixed(2)}px`, even && "max-width:158px", !core && (text > 2 * width || longest * scale > width) && "text-align:left"].filter(Boolean).join(";"),
  };
}
/** The title of an entry. The silk is gathered at the joint: a sign or the menu can go in there, words keep clear of it. */
function setLine(title, west, pictured, site, full) {
  const left = (west ? 17 : 25) + (pictured ? 30 : 17) + 9, room = LEAF_W - left - (west ? 10 : 8) - (publicView ? 0 : 31), text = measure(title, 14.5) + 2;
  const cap = Math.min(CEILING * .86, ((LEAF_W - left - (west ? 34 : 18)) * full.leaf) / Math.min(room, text), (PILL * full.leaf - 20) / (14.5 * (text <= room ? 1.27 : 2.47)));
  return `--cap:${Math.max(1, cap).toFixed(3)}${site && ";--drop:7px"}`;
}
/** The full sizes of a map, for the stylesheet. */
export function fullSizes({ style }, { full }) {
  const inside = full.header * (full.topic - 1) - 4;
  for (const [name, value] of Object.entries({ topic: full.topic.toFixed(4), leaf: full.leaf, core: full.core })) style.setProperty(`--k-${name}`, value);
  style.setProperty("--widen", `${(full.width / full.topic - WIDTH).toFixed(2)}px`);
  // Where that leaves no line below the title, the names inside a topic stay hidden.
  style.setProperty("--inside", `${inside < 34 ? 0 : Math.min(40, inside).toFixed(1)}px`);
}

// ── Pieces ──────────────────────────────────────────────────

export const tool = (act, label, sign, more) => html`<button type="button" data-act="${act}" ${more} aria-label="${label}" title="${label}">${icon(sign, 16)}</button>`;
/** The end of the thread burns where an AI has left something nobody has looked at yet. */
const candle = () => html`<span class="unseen wick" role="img" aria-label="${t("Unreviewed change")}" title="${t("Unreviewed change")}">${flame}</span>`;
/** The core never burns: it says what waits with a dot. */
const lit = ({ id, nucleus: core, pending }) => !core && (pending > 0 || !!item(id).review);

/** An entry shows two faces in one place: a line, and from close by a card with a picture and its first words. */
function leaf(p, { full }, delay) {
  const entry = item(p.id), { id, title, kind, body, fileName, review } = entry, west = p.side < 0, site = sourceDomain(entry), key = descriptionKey(entry);
  const lead = entryLead(entry, icon(kindIcon(entry), 17)), warm = lit(p);
  return html`<section class="mleaf k-${kind} ${west ? "west" : "east"}${warm && " candlelit"}${delay !== null && " budding"}" data-id="${id}" data-key="${id}" data-topic="${p.parent}"
    style="left:${p.x - LEAF_W / 2}px;top:${p.y - LEAF_H / 2}px;width:${LEAF_W}px;height:${LEAF_H}px;--h:${hueOf(p.parent)};--delay:${delay ?? 0}ms">
    ${warm && html`<i class="halo" aria-hidden="true"></i>`}
    <div class="leaf-pill">${petal(warm)}${lead}<button type="button" class="board-key" draggable="${!publicView}" data-act="open" data-id="${id}" title="${[kindName(entry), title, site].filter(Boolean).join(" · ")}" style="${
      setLine(title, west, String(lead).includes("src-thumb"), site, full)}">${title}</button>${site && html`<span class="src-domain" aria-hidden="true">${site}</span>`}
      ${review && candle()}${!publicView && tool("item-menu", t("Actions for {title}", { title }), "more", html`data-id="${id}"`)}</div>
    <button type="button" class="leaf-card" data-act="open" data-id="${id}" tabindex="-1" aria-hidden="true">${entryVisual(entry, icon(kindIcon(entry), 30))}
      <span class="leaf-text"><b>${title}</b><small>${[kindName(entry), site || fileName].filter(Boolean).join(" · ")}</small><span class="leaf-desc" ${key && html`data-src-desc="${key}"`}>${excerpt(body?.replace(/```[^]*?```/g, " "), 220) || sourceDescription(entry)}</span></span></button>
  </section>`;
}

/** The names of what lies inside a topic, as many as two lines take, and how many more there are. */
function contents(ids) {
  const names = [];
  for (const id of ids) {
    const { title } = item(id);
    if (names.length && [...names, title].join(" · ").length > 52) break;
    names.push(title);
  }
  return names.join("\u00a0· ") + (ids.length > names.length ? ` +${ids.length - names.length}` : "");
}
const SEED = html`<svg class="seed-mark" aria-hidden="true" width="32" height="28" viewBox="0 0 32 28"><path d="M5 10C5 20 16 15 16 25C16 16 27 16 27 10M16 24V4" stroke="currentColor" fill="none" stroke-width="1.5"/><circle cx="5" cy="10" r="2.6"/><circle cx="16" cy="4" r="3.2"/><circle cx="27" cy="10" r="2.6"/></svg>`;

/** The pages of the topic in the middle. On a phone they stand at the foot of the board. */
export function pages({ id, pager: { page, pages: count } }) {
  const turn = (to, label, sign) => tool("board-page", label, sign, html`data-id="${id}" data-page="${to}" ${(to < 0 || to >= count) && "disabled"}`);
  return html`${turn(page - 1, tc("page", "Previous"), "back")}<button type="button" class="page-jump" data-act="page-jump" aria-label="${t("Choose page, {page} of {pages}", { page: page + 1, pages: count })}">${page + 1} / ${count}</button>${turn(page + 1, tc("page", "More"), "chevron")}`;
}

/** What a topic says about its inside. What nobody has looked at yet comes first; where the line is full, whole counts give way behind it, never a part of a word. */
function meta({ id, nucleus: core, children, count, pending }, caption, warm) {
  const counts = caption ? [caption] : [children.length > 0 && tn(children.length, "{n} branch", "{n} branches"), count > 0 && entryLine(count)].filter(Boolean);
  if (warm) return html`<span class="waiting">${t("{n} unreviewed", { n: pending + Number(!!item(id).review) })}</span>${counts.reverse().map((each) => html`<span>${each}</span>`)}`;
  return html`${core && item(id)?.review && html`<span class="unseen" role="img" aria-label="${t("Unreviewed change")}"></span>`}${counts.length > 0 && html`<span>${counts.join(" · ")}</span>`}`;
}

function card(p, { full, mobilePages }, delay) {
  const { id, nucleus: core, header, pager } = p, entry = item(id), title = entry?.title ?? S.data.project.name, west = p.side < 0, warm = lit(p);
  // The chapters of a published guide bring a line of their own.
  const caption = !core && S.data.guide?.chapters.find(([key]) => key === id)?.[1], said = meta(p, caption, warm);
  const inner = [...p.children.map((child) => child.id), ...p.entries], total = inner.length, set = setTitle(title, core, full, String(said) !== "");
  const work = !core && p.open > 0 && tn(p.open, "Show {n} open task in “{title}”", "Show {n} open tasks in “{title}”", { title });
  const menu = [entry && tool("quick-note", t("Write a note in {title}", { title }), "note", html`data-parent="${id}"`),
    tool("add-menu", t("Add in “{title}” · drag for a new branch", { title }), "plus", html`data-parent="${id}" aria-haspopup="menu"`),
    tool(entry ? "topic-menu" : "project-menu", t("Menu for {title}", { title }), "more", html`data-id="${id}"`)];
  return html`<section class="mnode ${core ? "center root nucleus" : west ? "west" : "east"}${core ? entry && " topic-core" : " folded"}${warm && " candlelit"}${delay !== null && " budding"}" data-id="${id}" data-target="${id}"
    style="left:${p.x - (core ? CORE : WIDTH) / 2}px;top:${p.top}px;${core && `width:${CORE}px;`}--h:${hueOf(id)};--header:${header}px;--delay:${delay ?? 0}ms">
    <div class="paper-head" data-key="${id}">
      ${warm && html`<i class="halo" aria-hidden="true"></i>`}${core ? html`${horizon()}${nucleus()}<span class="lens" aria-hidden="true"><i></i></span><span class="ripple" aria-hidden="true"></span>`
    : html`${family(warm)}<span class="synapse${warm && " wick"}" aria-hidden="true"><span class="ripple"></span>${warm && flame}</span>`}
      <div class="paper-content" style="${set.frame}">${core && SEED}<button type="button" class="board-key" ${!core && !publicView && html`draggable="true"`} data-act="${entry ? "node" : "focus-root"}" data-id="${id}" title="${title}${!core && total > 0 && ` · ${t("Go inside")}`}"><span class="mn-title" style="${set.line}">${title}</span></button>
        <span class="mn-meta">${said}</span>${!core && total > 0 && !caption && html`<span class="mn-inside" aria-hidden="true"><span>${contents(inner)}</span></span>`}</div>
      ${work && html`<button type="button" class="mn-tasks" data-act="branch-tasks" data-id="${id}" title="${work}" aria-label="${work}">${icon("task", 15)}${p.open}</button>`}
      ${!publicView && html`<div class="node-tools">${menu}</div>`}
    </div>
    ${!core && total > 0 && html`<button class="fold${west && " west"}" type="button" data-act="fold" data-id="${id}" title="${t("Expand")}" aria-label="${t("Expand {title}", { title })}" aria-expanded="false">${buds(total)}${total}</button>`}
    ${pager && !mobilePages && html`<div class="topic-pages">${pages(p)}</div>`}
  </section>`;
}

/** What an empty project offers to begin with. */
function firstSteps() {
  const start = (act, label, sign, more) => html`<button type="button" class="connect-start" data-act="${act}" ${more}>${icon(sign, 15)} ${label}</button>`;
  return html`<div class="first-branch"><button class="btn primary" type="button" data-act="new-topic">${icon("plus")} ${t("First topic")}</button>${start("capture", t("Import files or text"), "upload", html`data-parent=""`)}${
    connectionsAvailable && start("page", t("Connect AI"), "plug", html`data-page="integrations"`)}<div class="first-more">${start("todo-new", t("Add task"), "task")}${start("scratchpad", t("Scratchpad"), "note")}</div></div>`;
}

/** The whole map. What `arrives` says is new steps out of the dark, one after the other. */
export function mapMarkup(map, arrives) {
  const threads = [];
  let steps = 0, rank = 0;
  const nodes = [...map.cards, ...map.leaves].map((p) => {
    const { id, parent, nucleus: core, leaf: entry } = p, delay = !arrives(id) ? null : core ? 0 : Math.min(180, steps++ * 18);
    if (!core) threads.push(branch(map.points.get(parent), p, hueOf(entry ? parent : id), entry ? 99 : rank++, delay, id, lit(p)));
    return (entry ? leaf : card)(p, map, delay === null || core ? delay : delay + (entry ? 90 : 80));
  });
  return html`<div class="well" aria-hidden="true"></div><svg class="medges" aria-hidden="true">${threads}</svg>${nodes}${map.empty && firstSteps()}`;
}
