// The dashboard shows notes and sources by topic, web links across the
// project and the to-do list. It reads the same entries as the mind map.
import { $, $$, ACTIONS, FOLDER, S, area, create, quickAdd, domain, draw, families, fileSign, go, html, hueOf, icon, isTopic, item, kids, kindLabel, kindPlural, markdown, msg, paged, placeSibling, publicView, safeUrl, scoped, shortDate, subtree, t, tc, topicsIn, trail } from "../core.js";
import { openItem, topicMenu } from "../parts.js";
import { bindTodos } from "./todos.js";

/** Of each tab the kind it adds, what the button for that says, and what stands there while it is empty. */
const TABS = {
  notes: ["note", msg("New note"), msg("No notes yet. The first one needs no topic; you can file it later.")],
  sources: ["source", msg("New source"), msg("No sources yet. Add a link or drag a file into the window.")],
  links: ["source", msg("New source"), msg("No web links here yet. Add a source with an address or paste a link into an entry.")],
};
const tabTitle = (name) => name === "links" ? tc("web", "Links") : kindPlural(TABS[name][0]);
let ui = null;
/** What somebody has open, for each project and this session: `tab`, `scope`, the one main topic shown, `open`, the folders, and `selected`, the one chosen last. */
function state() {
  const key = scoped(`astwerk:dash:${S.data.project.id}`);
  if (ui?.key !== key) {
    let saved = {};
    try { saved = JSON.parse(sessionStorage.getItem(key)) ?? {}; } catch { /* begins anew */ }
    const { scope = null, selected = null, open, position } = saved;
    const tab = Object.hasOwn(TABS, saved.tab) ? saved.tab : "notes";
    // At first the way to the latest entry is open.
    const latest = () => S.data.items.filter((entry) => area(entry) === tab && item(entry.parent)).sort((a, b) => b.updated.localeCompare(a.updated))[0];
    ui = { key, tab, scope, selected, position, open: new Set(Array.isArray(open) ? open : trail(latest()?.parent).map(({ id }) => id)) };
  }
  if (!item(ui.scope)) ui.scope = null;
  return ui;
}
function save() {
  try { sessionStorage.setItem(ui.key, JSON.stringify({ ...ui, open: [...ui.open] })); } catch { /* lasts as long as the page */ }
}
function change(run) {
  run(state());
  save();
  render($("#view"));
}
/** On small screens the whole page scrolls, on larger ones the folder list does. */
export function rememberPosition(view) {
  const page = view.firstElementChild;
  if (page?.dataset.key !== `dash-${S.data.project.id}`) return;
  const opener = document.activeElement?.closest(".outline [data-act=ol-topic]");
  state().position = { page: page.scrollTop, list: $(".outline", page).scrollTop, opener: opener?.dataset.id };
  save();
}
/** Only an explicit return hands focus back to the folder. Switching tabs keeps it in the tab strip. */
export async function backToDashboard() {
  const opener = state().position?.opener;
  await go("dashboard");
  if (opener && document.activeElement === document.body) $(`.outline [data-act=ol-topic][data-id="${Number(opener)}"]`)?.focus();
}
/** The topic a new entry goes to: the folder chosen last. */
export const dashboardTopic = () => (S.data ? item(state().selected)?.id : undefined);

// ── Drawing ─────────────────────────────────────────────────

const WEEK = 7 * 864e5;
function figures(lists) {
  const { notes = [], sources = [], todo = [] } = lists, open = todo.filter(({ status }) => status !== "done").length, topics = families();
  const recent = (list) => { const n = list.filter(({ created }) => Date.now() - Date.parse(created) < WEEK).length; return n > 0 && t("+{n} this week", { n }); };
  const figure = (action, label, value, detail) => html`<button type="button" class="stat" data-act="${action}><span class="stat-row"><b>${value}</b></span><span class="stat-label"><span class="stat-label-text">${label}</span></span><span class="stat-chip">${detail}</span></button>`;
  return html`<div class="stats">${figure(html`dash-tab" data-tab="notes"`, t("Notes"), notes.length, recent(notes))}${figure(html`dash-tab" data-tab="sources"`, t("Sources"), sources.length, recent(sources))}${
    figure(html`todo-focus"`, t("To-dos"), todo.length, todo.length > 0 && html`<i class="td-progress" style="--pct:${(1 - open / todo.length) * 100}%"></i>${t("{n} open", { n: open })}`)}${
    figure(html`view" data-view="tree"`, tc("dashboard figure", "Main topics"), topics.length, html`<span class="stat-hues">${topics.slice(0, 14).map(({ id }) => html`<i style="--h:${hueOf(id)}"></i>`)}</span>`)}</div>`;
}
/** Render expanded rows in reading order. aria-level carries the actual
 * depth without requiring matching DOM nesting or unbounded indentation. */
function outlineRows(counts) {
  const { key, tab, scope, selected, open } = state(), rows = [];
  const stack = [{ parent: null, depth: 0 }];
  while (stack.length) {
    const next = stack.pop();
    if (next.entry) { rows.push(next); continue; }
    const { parent, depth } = next, topics = [], entries = [], pending = [...kids(parent)].reverse();
    while (pending.length) {
      const entry = pending.pop();
      if (isTopic(entry)) { topics.push(entry); continue; }
      if (area(entry) === tab) entries.push(entry);
      const children = kids(entry.id);
      for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
    }
    if (depth || scope === null) for (const entry of entries.reverse()) stack.push({ entry, depth });
    for (const entry of topics.reverse()) {
      if (!depth && scope !== null && entry.id !== scope) continue;
      if (open.has(entry.id)) stack.push({ parent: entry.id, depth: depth + 1 });
      stack.push({ entry, depth });
    }
  }
  return paged(`dash-${key}-${tab}-${scope}`, rows, ({ entry, depth }) => {
    if (!isTopic(entry)) return html`<div class="ol-row file" data-key="e${entry.id}" role="treeitem" aria-level="${depth + 1}" style="--d:${Math.min(depth, 7)}">
    <button type="button" class="ol-main" data-act="open" data-id="${entry.id}"><span class="ol-chev"></span>${fileSign(entry)}<span class="ol-name">${entry.title}</span><span class="ol-date">${entry.kind === "source" && entry.url ? domain(entry.url) : shortDate(entry.updated)}</span></button></div>`;
    const { id, title } = entry, count = counts.get(id), on = open.has(id);
    return html`<div class="ol-row folder ${on && "open"} ${selected === id && "sel"}" data-key="t${id}" draggable="${!publicView}" data-topic="${id}" role="treeitem" aria-expanded="${on}" aria-level="${depth + 1}" style="--d:${Math.min(depth, 7)};--h:${hueOf(id)}">
      <button type="button" class="ol-main" data-act="ol-folder" data-id="${id}"><span class="ol-chev">${(count || topicsIn(id).length > 0) && icon("chevron", 14)}</span>${FOLDER}<span class="ol-name">${title}</span>${count && html`<span class="ol-count">${count}</span>`}</button>
      <button type="button" class="ol-go" data-act="ol-topic" data-id="${id}" title="${t("Open topic “{title}”", { title })}" aria-label="${t("Open topic")}">${icon("external", 14)}</button></div>`;
  });
}
// Link destinations are independent of the entry kind and of which folders
// happen to be open. Read the text only in this tab, using the editor's parser.
const addresses = new WeakMap();
function webLinksOf(entry) {
  const saved = addresses.get(entry);
  if (saved && saved.url === entry.url && saved.body === entry.body) return saved.links;
  const webLinks = new Set(), url = safeUrl(entry.url);
  if (url && /^https?:/i.test(url)) webLinks.add(url);
  if (/https?:\/\/|www\./i.test(entry.body)) markdown(entry.body, { webLinks });
  const links = [...webLinks];
  addresses.set(entry, { body: entry.body, url: entry.url, links });
  return links;
}
function linkRows() {
  const { key, scope } = state(), entries = scope === null ? S.data.items : subtree(scope, [item(scope)]);
  const withLinks = entries.filter(entry => webLinksOf(entry).length).sort((a, b) => b.updated.localeCompare(a.updated));
  if (!withLinks.length) return null;
  return paged(`links-${key}-${scope}`, withLinks, entry => html`<div class="ol-row file ol-links" data-key="e${entry.id}" role="listitem" style="--d:0">
    <button type="button" class="ol-main" data-act="${isTopic(entry) ? "ol-topic" : "open"}" data-id="${entry.id}">${fileSign(entry)}<span class="ol-name">${entry.title}</span></button>
    ${paged(`links-${key}-entry-${entry.id}`, webLinksOf(entry), url => html`<a href="${url}" target="_blank" rel="noopener noreferrer" title="${url}"><bdi>${url}</bdi>${icon("external", 14)}</a>`)}
  </div>`);
}
function browser(list) {
  const { tab, scope, selected } = state(), [kind, add, empty] = TABS[tab], topics = families(), target = item(selected), counts = new Map();
  if (tab !== "links") for (const entry of subtree(null).reverse()) {
    const n = (counts.get(entry.id) ?? 0) + Number(area(entry) === tab);
    if (n) counts.set(entry.parent, (counts.get(entry.parent) ?? 0) + n);
  }
  const rows = tab === "links" ? linkRows() : (topics.length || list.length) && outlineRows(counts);
  return html`<section class="panel browser" aria-label="${t("Notes, sources and links")}"><header class="br-head">
      <div class="tabs" role="tablist">${Object.keys(TABS).map(name => html`<button type="button" role="tab" aria-selected="${name === tab}" class="${name === tab && "on"}" data-act="dash-tab" data-tab="${name}">${tabTitle(name)}</button>`)}</div><span class="gap"></span>
      ${topics.length > 0 && html`<select id="dash-scope" class="scope" aria-label="${t("Main topic")}"><option value="">${t("All topics")}</option>${topics.map(({ id, title }) => html`<option value="${id}" ${id === scope && "selected"}>${title}</option>`)}</select>`}
      <button type="button" class="btn small" data-act="dash-new" title="${target ? t("{action} in “{title}”", { action: t(add), title: target.title }) : t(add)}">${icon("plus", 14)} ${kindLabel(kind)}</button></header>
    <div class="outline" data-key="${tab}" role="${tab === "links" ? "list" : "tree"}" aria-label="${tab === "links" ? tabTitle(tab) : t("{title} by topic", { title: tabTitle(tab) })}" data-scroll-key="outline-${tab}">${rows || html`<div class="br-empty">${icon(kind, 26)}<p>${t(empty)}</p></div>`}</div></section>`;
}
// A row near the viewport stays in normal flow, including on resize and when
// reached by keyboard. Only the distant part of a long outline defers layout.
const watchers = new WeakMap();
function deferRows(outline) {
  watchers.get(outline)?.disconnect();
  const rows = $$(".ol-row.file:nth-child(n + 25)", outline);
  if (!rows.length) return;
  const near = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) if (isIntersecting) {
      target.classList.remove("unseen");
      near.unobserve(target);
    }
  }, { root: outline, rootMargin: "360px 0px" });
  watchers.set(outline, near);
  for (const row of rows) { row.classList.add("unseen"); near.observe(row); }
}
export function render(view) {
  const lists = Object.fromEntries(Map.groupBy(S.data.items, area)), round = (act, label, glyph) => html`<button class="round-add" data-act="${act}" title="${label}" aria-label="${label}">${icon(glyph)}</button>`;
  const changed = draw(view, html`<div class="dash" data-key="dash-${S.data.project.id}">
    <div class="dash-top"><header class="page-head"><h1>${t("Project overview")}</h1></header><button type="button" class="link" data-act="cc-journal">${t("Open project journal")} ${icon("chevron", 14)}</button></div>
    ${S.data.items.length > 0 && figures(lists)}
    <div class="dash-grid">${browser(lists[state().tab] ?? [])}<section class="panel todo-panel" aria-label="${t("To-do list")}"><header class="panel-head"><h2>${t("To-do list")}</h2>${round("td-folder", t("New to-do folder"), "folder")}${round("todo-new", t("Add task"), "plus")}</header><div class="td-browser"></div></section></div></div>`);
  if (changed) deferRows($(".outline", view));
  highlight(view);
  Object.assign($(".dash", view), HANDLERS);
  bindTodos($(".td-browser", view));
  if (ui.position) {
    $(".dash", view).scrollTop = ui.position.page;
    $(".outline", view).scrollTop = ui.position.list;
    ui.position = undefined;
    save();
  }
}
/** Switching sheets only moves the highlight. The lists keep their focus and scroll positions. */
export function highlight(view) {
  const active = $(".ol-row.file.active", view), next = S.open === null ? null : $(`.ol-row[data-key="e${S.open}"]`, view);
  if (active !== next) {
    active?.classList.remove("active");
    next?.classList.add("active");
  }
}

// ── Pointer and keyboard ────────────────────────────────────

/** The topic that is dragged. Topics of one level can change places, and their order holds everywhere. */
let dragged = null;
function landing({ target, clientY }) {
  const row = dragged !== null && target.closest(".outline .ol-row.folder"), topic = row && item(row.dataset.topic);
  if (!topic || topic.id === dragged || topic.parent !== item(dragged)?.parent) return null;
  const { top, height } = row.getBoundingClientRect();
  return { row, id: topic.id, after: clientY > top + height / 2 };
}
function mark(place) {
  for (const row of $$(".outline [data-drop]")) delete row.dataset.drop;
  if (place) place.row.dataset.drop = place.after ? "after" : "before";
}
const HANDLERS = {
  onchange({ target }) {
    if (target.id === "dash-scope") change((now) => { now.scope = Number(target.value) || null; if (now.scope !== null) { now.open.add(now.scope); now.selected = now.scope; } });
  },
  /** Like in a list of files: → opens a folder, ← closes it, ↑ and ↓ move between the rows. */
  onkeydown(e) {
    const rows = $$(".outline .ol-main", this), at = rows.indexOf(e.target), id = Number(e.target.dataset.id), step = { ArrowDown: 1, ArrowUp: -1 }[e.key], wanted = { ArrowRight: true, ArrowLeft: false }[e.key];
    if (at < 0 || e.altKey || e.ctrlKey || e.metaKey) return;
    if (step) rows[Math.max(0, Math.min(rows.length - 1, at + step))].focus();
    else if (wanted === undefined || e.target.dataset.act !== "ol-folder" || state().open.has(id) === wanted) return;
    else change(({ open }) => { if (wanted) open.add(id); else open.delete(id); });
    e.preventDefault();
  },
  oncontextmenu(e) {
    const row = !publicView && e.target.closest(".outline .ol-row.folder");
    if (!row) return;
    e.preventDefault();
    e.stopPropagation();
    topicMenu(row, Number(row.dataset.topic));
  },
  ondragstart(e) {
    const row = e.target.closest?.(".outline .ol-row.folder");
    if (!row) return;
    dragged = Number(row.dataset.topic);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", item(dragged).title);
    row.classList.add("dragging");
  },
  ondragover(e) {
    const place = landing(e);
    mark(place);
    if (!place) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  },
  ondrop(e) {
    const place = landing(e);
    mark();
    if (!place) return;
    e.preventDefault();
    placeSibling(dragged, place.id, place.after);
  },
  ondragend() {
    dragged = null;
    mark();
    $(".outline .dragging")?.classList.remove("dragging");
  },
};
Object.assign(ACTIONS, {
  "dash-tab": ({ dataset: { tab } }) => change((now) => { now.tab = tab; }),
  /** An open folder that was not chosen yet is chosen first; the next press closes it. */
  "ol-folder": ({ dataset }) => change((now) => {
    const id = Number(dataset.id);
    if (!now.open.has(id)) now.open.add(id);
    else if (now.selected === id) now.open.delete(id);
    now.selected = id;
  }),
  "ol-topic": ({ dataset }) => go("topic", Number(dataset.id)),
  "dash-new": quickAdd(async () => {
    const [kind, title] = TABS[state().tab], parent = dashboardTopic() ?? null;
    if (parent) change(({ open }) => { for (const { id } of trail(parent)) open.add(id); });
    const { id } = await create({ kind, title: t(title), parent });
    if (item(id)) openItem(id, { select: true });
  }),
  "todo-focus": () => $('[data-act="todo-new"]')?.focus(),
});
