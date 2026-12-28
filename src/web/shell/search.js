// The search of the project, and the way to anything by name (Ctrl+K): entries,
// the commands of commands.js, pins and what was open last. Kinds can be wanted
// alone or left out, the search limited to one branch, kept out of another, or
// to titles. Chat apps search with the same filters and the same function.
//
// The field unfolds into a sheet that hangs where the field is.
import { $, $$, ACTIONS, S, SETTLE, brought, byline, depthOf, draw, entriesIn, fill, guard, highlight, html, icon, isTopic, item, kindPlural, matter, moves, pinned, place, publicView, recent, sign, splitView, subtree, t, tn, topicPaths, trail } from "../core.js";
import { rankItems, searchTree } from "../../shared/search.mjs";
import { KINDS } from "../../shared/vocabulary.mjs";
import { openItem, showInTree } from "../parts.js";
import { act } from "./input.js";
import { matchCommands } from "./commands.js";
import { searchScope } from "./field.js";

const BATCH = 9;
let scope = searchScope();
const unfiltered = () => ({ only: new Set(), without: new Set(), within: scope, exclude: null, titlesOnly: false });
let query = "", filter = unfiltered();

const isOpen = () => document.body.classList.contains("searching");
/** Filters chosen by hand, beyond the topic the search starts in. */
const narrowed = () => !!(filter.only.size || filter.without.size || filter.exclude !== null || filter.titlesOnly || (filter.within !== null && filter.within !== scope));
const filtered = () => narrowed() || filter.within !== null;
/** Worth listing results: words typed or a filter chosen. */
const asked = () => query || narrowed();
/** A leading ">" asks for commands alone. */
const onlyCommands = () => !publicView && query.startsWith(">");

// ── The sheet ───────────────────────────────────────────────

const hang = ({ right }) => $("#search-box").style.setProperty("--right", `${Math.round(innerWidth - right - 10)}px`);
/** Where the keyboard was before it went to the search: Escape leads back there. */
let before = null;

export function open(from = null) {
  if (from && !from.closest("#search-box")) before = from;
  if (!S.data) return;
  const box = $("#search-box"), field = box.getBoundingClientRect(), closed = !isOpen();
  // One that is still being drawn away makes room for the new one.
  if (closed) { hang(field); $(".search.leaving")?.remove(); }
  query = $("#search").value.trim();
  document.body.classList.add("searching");
  drawSheet({ keep: !closed });
  if (closed && field.width && moves()) unfold(box, field);
}
/** Out of the field, whose words travel along to the edge of the sheet. */
function unfold(box, field) {
  const to = box.getBoundingClientRect(), timing = { duration: 380, easing: SETTLE }, input = $("#search"), line = input.getBoundingClientRect();
  box.animate([{ clipPath: `inset(${field.top - to.top}px ${to.right - field.right}px ${to.bottom - field.bottom}px ${field.left - to.left}px round 17px)` }, { clipPath: "inset(-90px -90px -150px -90px round 90px)" }], timing);
  const from = `translate(${field.left - to.left}px, ${field.top + field.height / 2 - line.top - line.height / 2}px)`;
  for (const el of [$(".i", box), input]) el.animate([{ transform: from }, { transform: "none" }], timing);
  $("#search-pop").animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, delay: 70, fill: "backwards", easing: "ease-out" });
}
/** The sheet is drawn away like a cloth; what was chosen opens beneath it without waiting. */
function fold(box) {
  const { left, top, width, height } = box.getBoundingClientRect(), cloth = box.cloneNode(true), scrolled = $(".sp-results", box)?.scrollTop;
  for (const el of [cloth, ...$$("[id]", cloth)]) el.removeAttribute("id");
  // Its close button belongs to the one that is open.
  $(".search-close", cloth).remove();
  cloth.classList.add("leaving");
  cloth.inert = true;
  cloth.style.cssText = `left:${left}px; top:${top}px; width:${width}px; height:${height}px`;
  document.body.append(cloth);
  if (scrolled) $(".sp-results", cloth).scrollTop = scrolled;
  const away = cloth.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(-8px) scale(.985)" }], { duration: 170, easing: "ease-out", fill: "forwards" });
  away.onfinish = away.oncancel = () => cloth.remove();
}
export function close() {
  if (!isOpen()) return;
  if (moves()) fold($("#search-box"));
  document.body.classList.remove("searching");
  options = [];
  $("#search-pop").hidden = true;
  $("#search-pop").replaceChildren();
  $("#search").setAttribute("aria-expanded", "false");
  $("#search").removeAttribute("aria-activedescendant");
}
/** Escape: the field is empty again and the keyboard back where it was. */
export function leave() {
  query = $("#search").value = "";
  close();
  if (document.activeElement?.closest("#search-box")) document.activeElement.blur();
  if (before?.isConnected) before.focus({ preventScroll: true });
  if (document.activeElement === document.body) $("#top [data-act=home]")?.focus({ preventScroll: true });
  before = null;
}
/** Another project starts with an empty field. */
export function reset() { query = $("#search").value = ""; filter = unfiltered(); close(); }
/** The page was drawn anew: the place or the entries may be others now. */
export function refresh() {
  const next = searchScope();
  if (next !== scope) filter.within = scope = next;
  if (!S.data) close();
  else if (isOpen()) drawSheet({ keep: true });
}

// ── The filters: always there, never in front ───────────────

// Both menus and the spoken summary use the same names. Only repeated
// titles need a path. topicPaths also distinguishes identical paths by ID.
let branchNames = new Map();
function nameBranches() {
  const topics = subtree(null).filter(isTopic), byName = Map.groupBy(topics, topic => topic.title);
  const paths = new Map(topicPaths().map(({ id, path }) => [id, path]));
  branchNames = new Map(topics.map(({ id, title }) => [id, byName.get(title).length === 1 ? title : paths.get(id)]));
}
function branches(none, chosen) {
  const current = item(S.view === "tree" ? trail(S.cursor).findLast(isTopic)?.id : S.view === "topic" ? S.topic : null);
  const option = ([id, name]) => html`<option value="${id}" ${id === chosen && "selected"}>${name}</option>`;
  return html`<option value="">${none}</option>${current && html`<option value="${current.id}">${t("Current topic:")} ${branchNames.get(current.id)}</option><option disabled>──────────</option>`}${Array.from(branchNames, option)}`;
}
function chips() {
  return KINDS.map((kind) => {
    const only = filter.only.has(kind), without = filter.without.has(kind);
    const label = kindPlural(kind), mode = only ? t("only {kinds}", { kinds: label }) : without ? t("without {kinds}", { kinds: label }) : t("{kind}, filter off", { kind: label });
    return html`<button type="button" class="sp-chip${only && " only"}${without && " without"}" data-act="sp-kind" data-kind="${kind}" aria-label="${mode}" aria-pressed="${only || without}" title="${t("Click: only {kind} · again: without {kind} · again: reset", { kind: label })}">${label}</button>`;
  });
}
const sheet = () => html`<div class="sp-filters"><div class="sp-chips" role="group" aria-label="${t("Content types")}">${chips()}</div></div>
  <div class="sp-results" role="listbox" aria-label="${t("Results and commands")}"><span class="sp-glide" role="presentation" aria-hidden="true"></span><div class="sp-rows" role="presentation"></div></div>
  <footer class="sp-foot">
    <div class="sp-scope">
      <label><span>${t("Scope")}</span><select id="sp-within"></select></label>
      <label><span>${t("Exclude")}</span><select id="sp-exclude"></select></label>
      <label class="sp-check"><input type="checkbox" id="sp-titles" ${filter.titlesOnly && "checked"}> ${t("Titles only")}</label>
    </div>
    <div class="sp-summary" role="status"></div>
  </footer>`;
function summary({ total, results }) {
  const names = (kinds) => [...kinds].map(kindPlural).join(", "), title = (id) => ({ title: branchNames.get(id) });
  return [
    results.length && `${tn(total, "{n} result", "{n} results")}${total > results.length ? `, ${t("{n} shown", { n: results.length })}` : ""}`,
    filter.only.size && t("only {kinds}", { kinds: names(filter.only) }), filter.without.size && t("without {kinds}", { kinds: names(filter.without) }),
    filter.within !== null && t("in the branch “{title}”", title(filter.within)), filter.exclude !== null && t("without the branch “{title}”", title(filter.exclude)), filter.titlesOnly && t("titles only"),
  ].filter(Boolean).join(" · ");
}

// ── The rows ────────────────────────────────────────────────

/** `options` is everything the arrow keys walk, in the order shown: { item, hit } or { command }. */
let active = 0, options = [], hits = 0, shown = 0;
let tree, treeOf;
function find() {
  if (!item(filter.within)) filter.within = null;
  if (!item(filter.exclude)) filter.exclude = null;
  if (onlyCommands() || !asked()) return { total: 0, results: [] };
  if (treeOf !== S.data) { treeOf = S.data; tree = searchTree(S.data.items, S.data.links); }
  const { only, without, within, exclude, titlesOnly } = filter;
  return rankItems(S.data.items, { query, kinds: [...only], excludeKinds: [...without], titlesOnly, within: within === null ? [] : [within], exclude: exclude === null ? [] : [exclude], limit: Infinity }, tree);
}
/** What the sheet lists: { title, list }. Before the first word: what an AI brought last and what was open last. */
function groups(results) {
  const entries = (list) => list.map((entry) => ({ item: entry })), commands = (list) => list.map((command) => ({ command }));
  const found = { title: t("Results"), list: results.map((hit) => ({ item: hit.item, hit })) };
  if (publicView) return asked() ? [found] : [{ title: t("Topics"), list: entries(S.data.items.filter(isTopic)) }];
  if (onlyCommands()) return [{ title: t("Commands"), list: commands(matchCommands(query.slice(1)).list) }];
  if (asked()) {
    const { list, leading } = query && !narrowed() ? matchCommands(query) : { list: [], leading: false }, some = { title: t("Commands"), list: commands(list.slice(0, 5)) };
    return leading ? [some, found] : [found, some];
  }
  const news = brought(5), pins = pinned();
  return [
    { title: t("New from your AI"), list: entries(news) },
    { title: t("Recently opened"), list: entries(recent().filter((entry) => !pins.includes(entry) && !news.includes(entry) && entry.id !== S.open).slice(0, 5)) },
    { title: t("Pinned"), list: entries(pins) }, { title: t("Commands"), list: commands(matchCommands("").list) },
  ];
}

const button = (k, kind, id) => html`<button type="button" id="opt-${k}" class="sp-opt ${kind}" data-act="sp-pick" data-index="${k}" role="option" aria-selected="false"${id !== undefined && html` data-id="${id}"`}>`;
const entryRow = (entry, k) => html`${button(k, "sp-quick")}${sign(entry)}<span class="sp-name">${entry.title}</span>${place(entry)}${byline(entry)}</button>`;
export const commandRow = ({ label, icon: name, hint, keys }, size = 15) => html`<span class="kicon">${icon(name, size)}</span><span class="sp-name">${label}</span><span class="sp-kind">${keys ? html`<kbd>${keys}</kbd>` : hint}</span></button>`;
/** A hit: its title, the sentence that answers, and quietly where it lies, who brought it and when. */
function hitRow({ item: entry, hit }, k) {
  const { excerpt, marks, approximate, synonym, compound, partial } = hit.describe({ size: innerWidth > 640 ? 176 : 104, includePath: false }), topic = isTopic(entry), inside = topic ? entriesIn(entry.id) : 0;
  const how = partial ? t("Partial match: not everything found") : approximate ? t("Similar spelling") : synonym ? t("Found through a synonym") : compound && t("Found through word parts");
  const words = excerpt && !filter.titlesOnly ? highlight(excerpt, marks) : matter(entry);
  return html`${button(k, "sp-hit", entry.id)}${sign(entry)}<span class="sp-main"><span class="sp-title">${highlight(entry.title, marks)}</span>${(how || words) && html`<span class="sp-excerpt">${how && html`<span class="sp-how">${how}</span> `}${words}</span>`}</span>
    <span class="sp-side">${place(entry, "sp-path")}${topic ? html`<span class="byline">${depthOf(entry.id) === 1 ? t("Main topic") : t("Topic")}${inside > 0 && ` · ${tn(inside, "{n} entry", "{n} entries")}`}</span>` : byline(entry)}</span></button>
    <button type="button" class="sp-tree" data-act="sp-tree" data-index="${k}" tabindex="-1" title="${t("Show on mind map (Shift+Enter)")}" aria-label="${t("Show “{name}” on the mind map", { name: entry.title })}">${icon("tree", 16)}</button>`;
}
const row = (option, k) => (option.markup ??= option.hit ? hitRow(option, k) : option.command ? html`${button(k, "sp-cmd")}${commandRow(option.command)}` : entryRow(option.item, k));
const keyOf = ({ hit, command, item: entry }, group) => (hit ? `hit-${entry.id}` : command ? (command.project ? `project-${command.project}` : `command-${command.label}`) : `entry-${group}-${entry.id}`);

let listed = [];
function groupRows(list, group, start) {
  const visible = list[0].hit ? list.slice(0, shown) : list;
  return visible.map((option, n) => html`<div class="sp-row" role="presentation" data-key="${keyOf(option, group)}">${row(option, start + n)}</div>`);
}
/** The keyboard walks all hits, but only those in sight are written out. */
function rows() {
  const headings = !asked() || onlyCommands() || listed.length > 1, first = options.findIndex(({ hit }) => hit);
  shown = Math.min(hits, Math.max(shown, BATCH, active - first + 1));
  const nothing = onlyCommands() ? !options.length && t("No matching command.") : asked() && !hits
    && `${query ? t("No results for “{q}”.", { q: query }) : t("No results.")} ${filtered() ? t("Adjust the filters or try different words.") : t("Try different words.")}`;
  let k = 0;
  const content = listed.map(({ title, list }, group) => {
    const start = k;
    k += list.length;
    return html`${headings && html`<h3 class="sp-group" role="presentation" data-key="group-${group}">${title}</h3>`}${groupRows(list, group, start)}`;
  });
  return html`${nothing && html`<p class="sp-none" data-key="none">${nothing}</p>`}${content}${
    !asked() && !publicView && html`<p class="sp-tip" data-key="tip">${t("Search titles, text, file names and addresses. Put exact phrases in quotation marks.")} <kbd>&gt;</kbd> ${t("Show commands only")}</p>`}`;
}
/** Rows that stay glide to their new place, new ones fade in. Only what is in sight, and only one step at a time. */
function settle(place, change) {
  const seen = () => [...place.children].slice(0, 9), was = new Map(moves() ? seen().map((el) => [el, el.getBoundingClientRect().top]) : []);
  change();
  if (!moves()) return;
  const now = seen();
  for (const el of now) for (const running of el.getAnimations()) running.cancel();
  const tops = now.map((el) => el.getBoundingClientRect().top);
  now.forEach((el, k) => {
    const from = was.has(el) ? was.get(el) - tops[k] : null;
    if (from === null) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
    else if (Math.abs(from) > 1) el.animate([{ transform: `translateY(${from}px)` }, { transform: "none" }], { duration: 260, easing: SETTLE });
  });
}
/** The mark lies under the chosen row and glides to the next one. */
function mark(scroll) {
  const list = $(".sp-results"), glide = $(".sp-glide", list), on = $(`#opt-${active}`), input = $("#search");
  for (const el of $$(".sp-opt.on", list)) if (el !== on) { el.classList.remove("on"); el.setAttribute("aria-selected", "false"); }
  glide.classList.toggle("there", !!on);
  if (!on) return input.removeAttribute("aria-activedescendant");
  on.classList.add("on");
  on.setAttribute("aria-selected", "true");
  input.setAttribute("aria-activedescendant", on.id);
  const line = on.closest(".sp-row");
  glide.style.transform = `translateY(${line.offsetTop}px)`;
  glide.style.height = `${line.offsetHeight}px`;
  if (scroll) line.scrollIntoView({ block: "nearest", behavior: scroll === "soft" && moves() ? "smooth" : "instant" });
}

function drawSheet({ typing = false, keep = false } = {}) {
  const pop = $("#search-pop"), result = find();
  if (!pop.childElementCount) {
    fill(pop, sheet());
    for (const type of ["scroll", "focusin"]) $(".sp-results", pop).addEventListener(type, extend);
  } else if (!typing) draw($(".sp-chips", pop), html`${chips()}`);
  if (!typing) {
    nameBranches();
    draw($("#sp-within"), branches(t("Whole project"), filter.within));
    draw($("#sp-exclude"), branches(t("Nothing"), filter.exclude));
    $("#sp-titles").checked = filter.titlesOnly;
  }
  pop.hidden = false;
  pop.classList.toggle("commands", onlyCommands());
  $("#search").setAttribute("aria-expanded", "true");
  listed = groups(result.results).filter(({ list }) => list.length);
  options = listed.flatMap(({ list }) => list);
  active = keep ? Math.min(active, Math.max(0, options.length - 1)) : 0;
  hits = result.results.length;
  shown = 0;
  const list = $(".sp-results", pop), place = $(".sp-rows", list);
  if (!keep) list.scrollTop = 0;
  if (typing) settle(place, () => draw(place, rows()));
  else draw(place, rows());
  mark();
  if (shown < hits && list.scrollHeight <= list.clientHeight) extend();
  draw($(".sp-summary", pop), html`<span>${summary(result)}</span>${filtered() && html`<button type="button" class="link" data-act="sp-reset">${t("Reset filters")}</button>`}`);
}
/** Writes out more hits before the last one is reached, also when tabbing through them. */
function extend() {
  const list = $(".sp-results"), last = shown < hits && $$(".sp-hit", list).at(-1);
  if (!last || last.getBoundingClientRect().bottom > list.getBoundingClientRect().bottom + 180) return;
  shown += BATCH;
  draw($(".sp-rows", list), rows());
  mark();
}

function choose(k, { inTree = false, beside = false } = {}) {
  const chosen = options[k];
  if (!chosen) return;
  if (chosen.command) {
    // Restore the opener before the command shows a dialog. Its result
    // button is in the search popup and disappears as the popup closes.
    leave();
    return chosen.command.run();
  }
  close();
  $("#search").blur();
  const { id } = chosen.item;
  if (beside && !publicView && !isTopic(chosen.item) && splitView.matches) return guard(act)({ dataset: { act: "open-beside", id } });
  return inTree || isTopic(chosen.item) ? showInTree(id) : openItem(id);
}

Object.assign(ACTIONS, {
  "sp-kind": ({ dataset: { kind } }) => {
    const { only, without } = filter;
    if (only.delete(kind)) without.add(kind);
    else if (!without.delete(kind)) only.add(kind);
    drawSheet();
  },
  "sp-reset": () => { filter = unfiltered(); drawSheet(); $("#search").focus(); },
  "sp-pick": (el) => choose(Number(el.dataset.index)),
  "sp-tree": (el) => choose(Number(el.dataset.index), { inTree: true }),
  "sp-close": () => { close(); $("#search").blur(); },
});

const slot = $("#search-slot");
slot.addEventListener("input", ({ target }) => {
  if (target.id !== "search") return;
  query = target.value.trim();
  if (isOpen()) drawSheet({ typing: true }); else open();
});
slot.addEventListener("focusin", ({ target, relatedTarget }) => { if (target.id === "search") open(relatedTarget); });
// Tabbing on past the results leaves the search; its sheet does not stay over the page.
slot.addEventListener("focusout", ({ relatedTarget }) => { if (relatedTarget && !relatedTarget.closest("#search-box")) close(); });
slot.addEventListener("change", ({ target }) => {
  if (target.id === "sp-titles") filter.titlesOnly = target.checked;
  else if (["sp-within", "sp-exclude"].includes(target.id)) filter[target.id.slice(3)] = target.value ? Number(target.value) : null;
  else return;
  drawSheet();
});
slot.addEventListener("keydown", (e) => {
  if (e.target.id !== "search" || !isOpen()) return;
  if (e.key === "Enter") { e.preventDefault(); choose(active, { inTree: e.shiftKey, beside: e.ctrlKey || e.metaKey }); }
  if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
  e.preventDefault();
  if (!options.length) return;
  active = (active + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
  if (!$(`#opt-${active}`)) draw($(".sp-rows"), rows());
  mark(e.repeat ? "hard" : "soft");
});
// The mark follows the mouse too, but only a mouse that moves: rows gliding beneath it choose nothing.
let resting = "";
slot.addEventListener("pointermove", ({ target, clientX, clientY, pointerType }) => {
  const at = `${clientX} ${clientY}`, over = pointerType === "mouse" && at !== resting && target.closest(".sp-row")?.querySelector(".sp-opt")?.dataset.index;
  resting = at;
  if (!over || Number(over) === active) return;
  active = Number(over);
  mark();
});
document.addEventListener("pointerdown", ({ target }) => { if (!target.closest("#search-box")) close(); });
addEventListener("resize", () => { if (isOpen()) hang(slot.getBoundingClientRect()); });
