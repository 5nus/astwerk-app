// The contents: every note, document, source and file of the project or of one
// branch, as a table, as cards or along a timeline. These are other ways to look at
// the entries of the map, so nothing is stored here but how somebody last looked.
// Tasks have a room of their own. The arithmetic is in rows.js.
import { $, $$, pathLabel, ACTIONS, S, api, area, cover, domain, draw, entryLine, excerpt, formatDate, formatNumber, go, guard, html, hueOf, icon, isTopic, item, kids, kindIcon, kindName, observeCovers, reload, scoped, shortDate, statusLabel, stored,
  t, tc, tn, toast, topicPaths, trail } from "../core.js";
import { pickTopic, startCompose } from "../parts.js";
import { SORTS, arrange, byDay, density, narrow, typeCounts } from "./rows.js";
import { session } from "./session.js";

/** How many entries are drawn at once; more follow as the end of the list comes near. */
const STEP = 120;
const MODES = { table: () => t("Table"), cards: () => t("Cards"), timeline: () => t("Timeline") };
const ORDERS = { topic: () => t("By topic"), updated: () => t("Last modified"), created: () => t("Recently created"), title: () => t("By title"), type: () => t("By type"), status: () => t("By status"), origin: () => t("By author") };

// ── What is shown ───────────────────────────────────────────

/** The way of looking stays for good, a filter only for this window: a list still narrowed days later looks like lost entries. */
let ui;
function state() {
  const key = scoped(`astwerk:contents:${S.data.project.id}`);
  if (ui?.key !== key) ui = { mode: "table", by: "updated", dir: -1, axis: "created", types: [], query: "", ...stored.read(key), ...session.read(key), key };
  if (ui.scope !== S.topic) Object.assign(ui, { scope: S.topic, shown: STEP, picked: new Set() });
  return ui;
}

const author = ({ origin }) => (!origin || ["Du", "Astwerk"].includes(origin) ? t("You") : origin);
/** The entries of the open branch with what the lists need to know. What lies under an entry belongs to its topic. */
function rowsIn(scope) {
  const rows = [], stack = [{ id: scope, topic: scope }];
  while (stack.length) {
    const { id, topic } = stack.pop(), entry = item(id);
    if (id !== scope && !isTopic(entry) && area(entry) !== "todo")
      rows.push({ entry, topic, path: pathLabel(topic), type: kindName(entry), origin: author(entry), order: rows.length });
    const children = kids(id);
    for (const folders of [true, false]) for (let at = children.length - 1; at >= 0; at--) {
      const child = children[at];
      if (isTopic(child) === folders) stack.push({ id: child.id, topic: folders ? child.id : topic });
    }
  }
  return rows;
}
/** Everything here, and what of it passes the filter, in order. A type that does not occur here must not hide the rest. */
function look() {
  const { mode, by, dir, axis, query } = state(), rows = rowsIn(S.topic), counts = typeCounts(rows), types = ui.types.filter((type) => counts.some((each) => each.type === type));
  return { rows, counts, types, found: arrange(narrow(rows, { types, query }), mode === "timeline" ? { by: axis, dir: -1 } : { by, dir }), filtered: types.length > 0 || !!query.trim() };
}

const pick = ({ entry: { id, title } }) => html`<label class="cn-pick"><input type="checkbox" data-pick="${id}" ${ui.picked.has(id) && "checked"} aria-label="${t("Select {name}", { name: title })}"></label>`;
/** The way to the topic of an entry, spelled out in its title. */
const place = ({ topic, path }) => (topic === null ? html`<span class="cn-none">${t("Project level")}</span>`
  : html`<button type="button" class="cn-topic" style="--h:${hueOf(topic)}" data-act="contents-topic" data-id="${topic}" title="${path.join(" › ")}"><i></i><span>${path.at(-1)}</span></button>`);
/** What marks a row, a card or a line as this entry, and as the one that is open. */
const marks = ({ entry: { id } }) => html`class="${S.open === id && "active"}" data-row="${id}" data-key="${id}"`;

// ── Table ───────────────────────────────────────────────────

function table(shown, found) {
  const columns = Object.entries({
    title: [t("Title"), ({ entry }) => html`<button type="button" class="cn-open" data-act="open" data-id="${entry.id}"><span class="k-${entry.kind}">${icon(kindIcon(entry), 16)}</span><span>${entry.title}</span></button>`],
    type: [t("Kind"), ({ type }) => type], topic: [t("Topic"), place],
    ...(found.some(({ entry }) => entry.status) && { status: [tc("feature", "Status"), ({ entry }) => statusLabel(entry)] }),
    updated: [t("Modified"), ({ entry }) => shortDate(entry.updated)], created: [t("Created"), ({ entry }) => shortDate(entry.created)],
    ...(found.some(({ origin }) => origin !== found[0].origin) && { origin: [t("From"), ({ origin }) => origin] }),
  });
  const head = ([key, [label]]) => {
    const on = ui.by === key;
    return html`<th scope="col" class="c-${key}" ${on && html`aria-sort="${ui.dir > 0 ? "ascending" : "descending"}"`}><button type="button" data-act="contents-sort" data-by="${key}">${label}${on && html`<span class="cn-dir ${ui.dir > 0 && "up"}">${icon("down", 13)}</span>`}</button></th>`;
  };
  return html`<table class="cn-table"><thead><tr><th class="c-pick"><label class="cn-pick"><input type="checkbox" data-pick-all ${ui.picked.size === found.length && "checked"} aria-label="${t("Select all")}"></label></th>${columns.map(head)}</tr></thead>
    <tbody>${shown.map((row) => html`<tr ${marks(row)}><td class="c-pick">${pick(row)}</td>${columns.map(([key, [, cell]]) => html`<td class="c-${key}">${cell(row)}</td>`)}</tr>`)}</tbody></table>`;
}

// ── Cards ───────────────────────────────────────────────────

/** The words of an entry without a first heading that repeats its title. */
function said({ title, body }) {
  const [, first, rest = ""] = /^\s*#{1,2} +(.*?) *(?:\n([\s\S]*))?$/.exec(body) ?? [];
  return excerpt(first === title.trim() ? rest : body, 260);
}
/** What is written shows its own words. Everything else shows the picture the board knows of it, which is only put in once. */
function card(row) {
  const { entry, type } = row, { id, kind, title, url, file } = entry, text = !file && !url && said(entry);
  return html`<article class="cn-card ${S.open === id && "active"}" data-row="${id}" data-key="${id}">${pick(row)}<button type="button" class="cn-open" data-act="open" data-id="${id}">
    <span class="cn-sheet" data-key="${entry.item_revision}">${text && html`<span class="cn-words">${text}</span>`}</span>
    <b>${title}</b><small><span class="k-${kind}">${icon(kindIcon(entry), 13)}</span>${(url && domain(url)) || type} · ${shortDate(entry.updated)}</small></button></article>`;
}
function cards(shown, found) {
  const grid = (rows) => html`<div class="cn-cards">${rows.map(card)}</div>`;
  if (ui.by !== "topic") return grid(shown);
  const total = Map.groupBy(found, ({ topic }) => topic);
  return Array.from(Map.groupBy(shown, ({ topic }) => topic), ([topic, rows]) => {
    const { path } = rows[0];
    return html`<section class="cn-group" data-key="group-${topic}"><h2 style="--h:${topic === null ? 230 : hueOf(topic)}">${topic === null ? t("Project level")
      : html`<button type="button" data-act="contents-topic" data-id="${topic}">${path.slice(0, -1).map((title) => html`<span>${title} › </span>`)}${path.at(-1)}</button>`}<small>${total.get(topic).length}</small></h2>${grid(rows)}</section>`;
  });
}

// ── Timeline ────────────────────────────────────────────────

const monthName = (date) => formatDate(date, { month: "long", year: "numeric" }), shortMonth = (date) => formatDate(date, { month: "short" });
function bars(days) {
  const list = density(days), most = Math.max(...list.map(({ count }) => count)), few = list.length <= 14;
  return list.length > 1 && html`<div class="cn-bars" role="group" aria-label="${list[0].yearly ? t("Entries per year") : t("Entries per month")}">${list.map(({ key, date, yearly, count }, k) => {
    const text = `${yearly ? key : monthName(date)}: ${entryLine(count)}`, month = date.getMonth(), dated = !month || (!k && (few || month < 10));
    // A year stands at its January and at the first month, unless both are too close; other months only if there are few.
    const mark = yearly ? key : dated ? html`${shortMonth(date)}<span> ${date.getFullYear()}</span>` : few && shortMonth(date);
    return html`<button type="button" data-act="contents-jump" data-key="${key}" title="${text}" aria-label="${text}" ${!count && "disabled"}><i style="--share:${count / most}"></i><small class="${k % Math.ceil(list.length / 10) > 0 && yearly && "rare"}">${mark}</small></button>`;
  })}</div>`;
}
const timeline = (shown, found) => html`${bars(byDay(found, ui.axis))}${byDay(shown, ui.axis).map(({ key, date, rows }, k, days) => {
  const month = key.slice(0, 7);
  return html`${!days[k - 1]?.key.startsWith(month) && html`<h2 data-month="${month}" data-key="${month}">${monthName(date)}</h2>`}<section class="cn-day" data-key="${key}">
    <h3><time datetime="${key}"><b>${date.getDate()}</b><span>${formatDate(date, { weekday: "short" })}</span></time></h3>
    <ul>${rows.map((row) => html`<li ${marks(row)} style="--h:${hueOf(row.entry.id)}">
      <button type="button" class="cn-open" data-act="open" data-id="${row.entry.id}"><i></i><span class="k-${row.entry.kind}">${icon(kindIcon(row.entry), 16)}</span><span>${row.entry.title}</span></button>${place(row)}</li>`)}</ul></section>`;
})}`;

// ── The page ────────────────────────────────────────────────

const LISTS = { table, cards, timeline };
/** One of several choices, as a button that says whether it is on. */
const choice = (on, act, name, value, label) => html`<button type="button" class="${on && "on"}" aria-pressed="${on}" data-act="${act}" data-${name}="${value}">${label}</button>`;
function order() {
  if (ui.mode === "timeline") return html`<div class="seg" role="group" aria-label="${t("Date")}">${[["created", t("Created")], ["updated", t("Modified")]].map(([axis, label]) => choice(ui.axis === axis, "contents-axis", "axis", axis, label))}</div>`;
  // The table can also order by these two; then the cards say so.
  const offered = Object.entries(ORDERS).filter(([key]) => key === ui.by || !["status", "origin"].includes(key));
  return ui.mode === "cards" && html`<select id="cn-sort" class="cn-choice" aria-label="${t("Order")}">${offered.map(([key, label]) => html`<option value="${key}" ${key === ui.by && "selected"}>${label()}</option>`)}</select>`;
}
const empty = (filtered) => html`<div class="ct-empty">${icon(filtered ? "search" : "folder", 26)}<p>${filtered ? t("No entry matches this filter.") : t("Nothing filed here yet.")}</p>
  ${filtered ? html`<button type="button" class="btn small" data-act="contents-clear">${t("Reset filters")}</button>` : html`<p class="muted">${t("Notes, documents, sources and files appear here automatically. You’ll find tasks under To-dos.")}</p>`}</div>`;
const selection = (count, all) => html`<b>${t("{n} Selected", { n: count })}</b>${count < all && html`<button type="button" class="btn ghost small" data-act="contents-pick-all" data-key="all">${t("Select all {n}", { n: all })}</button>`}<span class="gap"></span>
  <button type="button" class="btn small" data-act="contents-compose">${icon("document", 15)} ${t("Create document")}</button>
  <button type="button" class="btn small" data-act="contents-move">${icon("move", 15)} ${t("Move …")}</button>
  <button type="button" class="btn ghost small icon-only" data-act="contents-pick-none" title="${t("Clear selection")}" aria-label="${t("Clear selection")}">${icon("x", 15)}</button>`;

let page = null, covers, end;
// Column heads and months stop below the filter row, however many lines it takes.
const stuck = new ResizeObserver(([{ target }]) => page.parentElement?.style.setProperty("--stuck", `${target.offsetHeight - 15}px`));
export function render(view) {
  const { rows, counts, types, found, filtered } = look(), { mode, query } = ui, shown = found.slice(0, ui.shown), rest = found.length - shown.length, topics = topicPaths(), here = new Set(found.map(({ entry }) => entry.id));
  for (const id of ui.picked) if (!here.has(id)) ui.picked.delete(id);
  const { size } = ui.picked;
  draw(view, html`<div class="contents topic-page ${size > 0 && "picking"}" data-key="contents-${S.data.project.id}-${S.topic}">
    <header class="cn-head"><div class="page-head"><h1>${t("Contents")}</h1><p class="cn-count" role="status">${filtered ? tn(rows.length, "{found} of {n} Entry", "{found} of {n} Entries", { found: formatNumber(found.length) }) : entryLine(rows.length)}</p></div>
      <div class="seg cn-modes" role="group" aria-label="${t("Appearance")}">${Object.entries(MODES).map(([key, label]) => choice(mode === key, "contents-mode", "mode", key, label()))}</div></header>
    <div class="cn-filter">
      <label class="cn-find">${icon("search", 15)}<input id="cn-query" type="search" value="${query}" placeholder="${t("Filter")}" aria-label="${t("Filter contents")}" autocomplete="off"></label>
      ${topics.length > 0 && html`<select id="cn-topic" class="cn-choice" aria-label="${t("Topic")}"><option value="">${t("All topics")}</option>${topics.map(({ id, path }) => html`<option value="${id}" ${id === S.topic && "selected"}>${path}</option>`)}</select>`}
      <div class="cn-types" role="group" aria-label="${t("Kind")}">${counts.length > 1 && counts.map(({ type, count }) => choice(types.includes(type), "contents-type", "type", type, html`${type} <small>${count}</small>`))}</div><span class="cn-order">${order()}</span></div>
    <div class="cn-body">${found.length ? LISTS[mode](shown, found) : empty(filtered)}
      ${rest > 0 && html`<button type="button" class="link cn-more" data-act="contents-more">${t("Show {n} more", { n: Math.min(STEP, rest) })}</button>`}</div>
    <div class="cn-selection" role="region" aria-label="${t("Selection")}" ${!size && "hidden"}>${size > 0 && selection(size, found.length)}</div></div>`);

  if (page !== view.firstElementChild) {
    page = view.firstElementChild;
    for (const observer of [covers, end, stuck]) observer?.disconnect();
    covers = observeCovers(page);
    end = new IntersectionObserver((seen) => { if (seen.some(({ isIntersecting }) => isIntersecting)) grow(); }, { root: page, rootMargin: "600px" });
    stuck.observe($(".cn-filter", page));
  }
  for (const sheet of $$(".cn-sheet:empty", page)) { draw(sheet, cover(item(sheet.closest("[data-row]").dataset.row))); covers.observe(sheet.firstElementChild); }
  end.disconnect();
  for (const more of $$(".cn-more", page)) end.observe(more);
}

// ── What can be done ────────────────────────────────────────

/** Draws the list again, unless somebody has gone elsewhere meanwhile. */
const refresh = () => { if (S.view === "contents" && page?.isConnected) render(page.parentElement); };
function grow(until = ui.shown + STEP) { ui.shown = until; refresh(); }
/** Something else is looked for: the list begins again, and the choice is remembered. */
function choose(what) {
  const { key, mode, by, dir, axis, types, query } = Object.assign(ui, what, { shown: STEP });
  stored.write(key, { mode, by, dir, axis });
  session.write(key, { types, query });
  refresh();
}
const pickThese = (ids) => { ui.picked = new Set(ids); refresh(); };
const everything = () => look().found.map(({ entry }) => entry.id);

/** Files the chosen entries under one topic: one change, taken back in one step. */
async function move() {
  // What lies under a chosen entry comes along with it and keeps its place there.
  const ids = [...ui.picked].filter((id) => !trail(item(id).parent).some((above) => ui.picked.has(above.id))), { project: { id: project, rev }, generation } = S.data;
  const parent = await pickTopic(ids.length === 1 ? t("Move “{name}”", { name: item(ids[0]).title }) : t("Move {entries}", { entries: entryLine(ids.length) }));
  if (parent === undefined) return;
  const { undo_token } = await api("PUT", `/api/projects/${project}/place`, { ids, parent, expected_revision: rev }, undefined, generation).catch(async (error) => { if (error.status === 409) await reload(); throw error; });
  if (S.data?.project.id !== project || S.data.generation !== generation) return;
  ui.picked.clear();
  await reload();
  toast(t("Moved {entries} to “{name}”", { entries: entryLine(ids.length), name: item(parent)?.title ?? S.data.project.name }), "",
    undo_token && { label: t("Undo"), run: guard(async () => { await api("POST", `/api/projects/${project}/undo`, { undo_token }, undefined, generation); await reload(); }) });
}

Object.assign(ACTIONS, {
  "contents-mode": ({ dataset: { mode } }) => choose({ mode }),
  "contents-axis": ({ dataset: { axis } }) => choose({ axis }),
  "contents-type": ({ dataset: { type } }) => choose({ types: ui.types.includes(type) ? ui.types.filter((each) => each !== type) : [...ui.types, type] }),
  "contents-sort": ({ dataset: { by } }) => choose({ by, dir: ui.by === by ? -ui.dir : SORTS[by] }),
  "contents-clear": () => { choose({ types: [], query: "" }); $("#cn-query").focus(); },
  "contents-topic": ({ dataset: { id } }) => go("contents", Number(id)),
  "contents-more": () => grow(),
  "contents-jump": ({ dataset: { key } }) => {
    // The bar may lead to days that are not drawn yet.
    const days = byDay(look().found, ui.axis), last = days.findLastIndex((day) => day.key.startsWith(key));
    grow(Math.max(ui.shown, days.slice(0, last + 1).reduce((sum, day) => sum + day.rows.length, STEP)));
    $(`.cn-day[data-key^="${key}"]`, page).scrollIntoView();
  },
  "contents-pick-all": () => pickThese(everything()),
  "contents-pick-none": () => pickThese([]),
  "contents-move": guard(move),
  "contents-compose": () => startCompose({ scope: S.topic, ids: [...ui.picked] }),
});

let typing;
document.addEventListener("input", ({ target }) => {
  if (target.id !== "cn-query") return;
  clearTimeout(typing);
  ui.query = target.value;
  typing = setTimeout(choose, 120);
});
// With Shift, everything between the last two boxes follows the second one.
let last = null, range = false;
document.addEventListener("click", ({ target, shiftKey }) => { if (target.matches("[data-pick]")) range = shiftKey; }, true);
document.addEventListener("change", ({ target }) => {
  if (target.id === "cn-sort") choose({ by: target.value, dir: SORTS[target.value] });
  if (target.id === "cn-topic") go("contents", Number(target.value) || null).then(() => $("#cn-topic")?.focus());
  if (target.matches("[data-pick-all]")) pickThese(target.checked ? everything() : []);
  if (!target.matches("[data-pick]")) return;
  const ids = everything(), at = ids.indexOf(Number(target.dataset.pick)), from = range && ids.includes(last) ? ids.indexOf(last) : at;
  for (const id of ids.slice(Math.min(at, from), Math.max(at, from) + 1)) if (target.checked) ui.picked.add(id); else ui.picked.delete(id);
  last = ids[at];
  refresh();
});
document.addEventListener("keydown", (e) => {
  const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (!by || S.view !== "contents" || !e.target.matches(".cn-open")) return;
  const all = $$(".cn-open", page), next = all[all.indexOf(e.target) + by];
  if (next) { e.preventDefault(); next.focus(); }
});
