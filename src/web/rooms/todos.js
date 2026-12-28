// The to-do list as columns of folders, a room on the board and a panel on the
// dashboard. One task can lie in several folders, and the board can show only
// what matches a search, a status or the topic somebody is in.
import { $, $$, ACTIONS, S, ask, assignments, draw, familyOf, guard, highlight, html, hueOf, icon, isTopic, item, moves, publicView, subtree, t, tc, todoSaver, trail, update } from "../core.js";
import { matchingFolders, taskIndex } from "../core/task-index.js";
import { taskFolders } from "../../shared/task-topics.mjs";
import { openItem } from "../parts.js";
import { enter, filing, limit, menuOf, offer, spot } from "./folders.js";
import { roomMark } from "./rooms.js";
import { organizeButton } from "./organize.js";
export { createTask, taskChoices } from "./folders.js";

const allTasks = () => S.data.items.filter(({ kind }) => kind === "task");

// ── The room on the board ───────────────────────────────────

export function todoRoom() {
  const list = allTasks(), count = list.length, open = list.filter(({ status }) => status !== "done").length, done = count - open;
  return { key: "todo", label: t("To-dos"), sign: "task", count, open, progress: count && 100 * done / count, summary: count ? t("{open} Open · {done} Completed", { open, done }) : t("Add task"), list };
}
const tool = (act, label, glyph, more) => html`<button type="button" data-act="${act}" ${more} aria-label="${label}" title="${label}">${icon(glyph, 16)}</button>`;
export function todoSurface({ count, open, progress, closed, ink }, { style }) {
  const label = t("To-do list"), left = t("{n} open", { n: open }), done = t("{n} done", { n: count - open });
  return html`<section class="board-todos" aria-label="${label}" style="${style}"><div class="task-surface"><header>
    <div class="room-title">${roomMark("todo")}<div><h2>${t("To-dos")}</h2><span>${left} <i>·</i> ${done}</span></div></div>
    ${!publicView && html`<button type="button" class="todo-grip" title="${t("Move {label} · drag or arrow keys", { label })}" aria-label="${t("Move to-do list")}">
      <svg width="12" height="18" viewBox="0 0 12 18" aria-hidden="true" fill="currentColor">${[3, 9, 15].map((y) => html`<circle cx="3" cy="${y}" r="1.5"/><circle cx="9" cy="${y}" r="1.5"/>`)}</svg>
      <i class="td-progress" style="--pct:${progress}%"></i><span>${left}</span></button>`}
    ${ink}
    ${!closed && html`<label class="td-search">${icon("search", 16)}<input type="search" aria-keyshortcuts="/" aria-label="${t("Search all tasks")}" placeholder="${t("Search tasks")}"><kbd>/</kbd></label>`}
    ${!publicView && html`${tool("td-folder", t("New to-do folder"), "folderPlus")}<button data-act="todo-new" aria-label="${t("Add task")}" title="${t("Add task")}">${icon("plus", 17)}<span>${t("Task")}</span></button>`}
    ${tool("toggle-todos", closed ? t("Expand tasks") : t("Collapse tasks"), closed ? "down" : "up", html`aria-expanded="${!closed}"`)}
  </header>${!closed && html`<div class="td-browser"></div>`}</div></section>`;
}

// ── Ticking off ─────────────────────────────────────────────

/** The steps a new project begins with are tasks as well: pressing one starts the step. */
export function setupAction({ id, body }) {
  const { setup } = S.data.project, step = setup && Object.keys(setup).find((name) => setup[name] === id);
  return step && html`data-act="setup-step" data-step="${step}" aria-description="${body}"`;
}
export function tick(task, label = task.status === "done" ? t("{title} Reopen task", task) : t("{title} Mark as done", task)) {
  const setup = setupAction(task);
  return html`<button class="todo-check" ${setup || html`data-act="todo-toggle"`} data-id="${task.id}" role="checkbox" aria-checked="${task.status === "done"}" aria-label="${setup ? task.title : label}">${icon("check", 14)}</button>`;
}

/** task → when it was ticked off. For this long the pen draws the tick and the line (pages.css). */
const saving = new Set(), strokes = new Map(), STROKE = 640, elapsed = (id) => performance.now() - (strokes.get(id) ?? -STROKE);
/** A revision check may redraw the task just after a slow save. Keep the
 * finished stroke through that redraw without restarting the animation. */
export const stroke = (id) => (strokes.has(id) ? "ticked" : "");
/** Rows drawn anew in the middle of the stroke carry on where the hand has come to. */
export function carryOn(root) {
  for (const check of $$(".ticked > .todo-check", root)) for (const animation of check.parentNode.getAnimations({ subtree: true })) if (animation.animationName) animation.currentTime = elapsed(Number(check.dataset.id));
}
ACTIONS["todo-toggle"] = async ({ dataset }) => {
  const { id, status } = item(dataset.id), done = status !== "done";
  const mark = (ticked, is) => { for (const { parentNode: { classList } } of $$(`.todo > .todo-check[data-id="${id}"]`)) { classList.toggle("ticked", ticked); classList.toggle("done", is); } };
  if (saving.has(id)) return;
  saving.add(id);
  const start = performance.now();
  if (done) strokes.set(id, start); else strokes.delete(id);
  // The hand is quicker than the save: until then the row is ticked, but not yet done. Only the status is compared, whatever an AI app writes into the task meanwhile.
  mark(done, false);
  try {
    if (!await update(id, { status: done ? "done" : "open", previous: { status }, expected_revision: undefined })) { strokes.delete(id); mark(false, !done); }
  } finally {
    saving.delete(id);
    if (strokes.has(id)) setTimeout(() => {
      if (strokes.get(id) === start) strokes.delete(id);
    }, STROKE);
  }
};

// ── Keyboard ────────────────────────────────────────────────

/** Where the keyboard is in the list `shown`. A change draws the rows anew, on the board with everything around them; the person stays there. */
let held = null, shown = null;
const rowsOf = (column) => $$(`.td-column[data-key="${column}"] .td-row`, shown);
document.addEventListener("pointerdown", () => { held = null; }, true);
document.addEventListener("focusin", ({ target }) => {
  // Menus and dialogs give the focus back, and the stage only takes what was lost.
  if (target.id === "stage" || target.closest("#menu, #dialog")) return;
  const key = target.closest(".td-row")?.dataset.key, column = target.closest(".td-column")?.dataset.key;
  held = target.matches(".td-browser :focus-visible") ? { view: S.view, column, key, at: rowsOf(column).findIndex(({ dataset }) => dataset.key === key), part: target.classList[0] } : null;
});
function hold() {
  const { activeElement } = document;
  if (held?.view !== S.view || (activeElement !== document.body && activeElement?.id !== "stage")) return;
  const rows = rowsOf(held.column), row = [...rows, ...$$(".td-row", shown)].find(({ dataset }) => dataset.key === held.key) ?? rows[Math.min(held.at, rows.length - 1)];
  (row ? $(`.${held.part}`, row) ?? $(".td-main", row) : $(".td-column:last-child :is(.td-main, .td-empty)", shown))?.focus({ preventScroll: true });
}
$("#dialog").addEventListener("close", hold);

// ── The columns ─────────────────────────────────────────────

const DRAGGED = "application/x-astwerk-todo";
/** What is dragged: `task` or `folder`, and the column it comes `from`. */
let drag = null, follow = () => {};
const resize = new ResizeObserver(() => follow());
/** Fills `root`. `state` is the one of the board, which can search and filter; the dashboard has none. Returns the function that shows a task. */
export function bindTodos(root, state = null) {
  shown = root;
  const here = spot(), search = state && $(".td-search input", root.closest(".board-todos"));
  const everyTask = allTasks(), assigned = assignments();
  let topic, list, of, all, way, below, named, tasks, progress, visible, words, family, track, width;
  // Filter the tasks before counting folders. A link and a place in the tree can lead
  // to the same task, and the same task may contribute to several folder paths.
  function scope(id) {
    topic = id;
    const view = taskFolders(everyTask, subtree(topic), topic, assigned, S.data.todos, t("Topic"));
    const directory = filing(view.folders);
    ({ list, of } = view);
    ({ all, way, below, named } = directory);
    ({ tasks, progress } = taskIndex(list, { children: directory.children, of }));
    visible = topic === null ? all : matchingFolders(all, S.data.todos.assignments, progress);
    // Filtering can shorten a path. Only an explicit choice replaces it.
    const chosen = here.filteredOut ?? here.folder;
    const folder = !chosen || visible.has(chosen) ? chosen : way(chosen).findLast(each => visible.has(each.id))?.id ?? null;
    here.filteredOut = topic === null || chosen === folder ? null : chosen;
    if (here.folder !== folder) { here.folder = folder; here.left = null; }
    if (search) search.setAttribute("aria-label", topic === null ? t("Search all tasks") : t("Search tasks in “{title}”", item(topic)));
  }
  if (state) {
    here.off = state.taskTopicOff = state.taskTopicOff === S.focus ? S.focus : null;
    if (state.taskView?.topic !== S.focus || here.showFolder) state.taskView = null;
    if (here.showFolder) Object.assign(state, { taskQuery: "", taskFamily: null });
  }
  scope(limit());
  const flat = () => topic !== null && state.taskView?.topic === topic && state.taskView.mode === "list";
  const status = () => state?.taskStatus ?? "all", matches = (task) => status() === "all" || (task.status === "done") === (status() === "done");
  // A new task does not hide behind a filter.
  if (state && here.fresh) Object.assign(state, { taskQuery: "", taskFamily: null }, status() === "done" && { taskStatus: "all" });
  Object.assign(here, { fresh: false, showFolder: false });

  // ── Rows ──
  const more = (name) => !publicView && html`<button class="td-more" aria-label="${t("Actions for {name}", { name })}">${icon("more", 17)}</button>`;
  const link = (topic) => isTopic(topic) && html`<button class="room-origin" data-act="node" data-id="${topic.id}" style="--h:${hueOf(topic.id)}" title="${t("Show in the mind map")}" aria-label="${t("Show topic {title} in the mind map", topic)}">${topic.title}</button>`;
  const ring = ([done, total] = []) => total && html`<small title="${t("{done} of {total} done", { done, total })}"><i style="--pct:${done / total * 100}%"></i>${done}/${total}</small>`;
  function folderRow({ id, name, topic: source }, open) {
    return html`<div class="td-row ${open && "td-active"}" data-key="f${id}" data-folder="${id}" draggable="${!publicView && topic === null && !source}"><button class="td-main" aria-expanded="${open}" title="${name}">${icon("folder", 20)}<span>${name}</span>${
      ring(progress.get(id))}${icon("chevron", 14)}</button>${source
        ? html`<button class="td-more" data-act="node" data-id="${source}" title="${t("Show in the mind map")}" aria-label="${t("Show topic {title} in the mind map", { title: name })}">${icon("external", 14)}</button>`
        : more(name)}</div>`;
  }
  /** `note` says where else a task is, `origin` is its topic. */
  function taskRow(task, note, origin) {
    const { id, title } = task, active = here.task === id;
    return html`<div class="td-row todo ${task.status === "done" && "done"} ${stroke(id)} ${active && "td-active"}" data-key="t${id}" data-task="${id}" draggable="${!publicView && !words.length && topic === null}">${tick(task)}
      <button class="td-main todo-title" ${setupAction(task)} aria-current="${active}" title="${title}"><span><bdi class="ink">${highlight(title, words)}</bdi>${note && html`<small>${note}</small>`}</span></button>${link(origin)}${
      (words.length > 0 || (flat() && all.size > 0)) && html`<button class="td-locate" data-locate="${id}" title="${t("Show in folder")}" aria-label="${t("Show in folder")}">${icon("folder", 16)}</button>`}${more(title)}</div>`;
  }
  const unmatched = html`<div class="td-void">${t("No matching tasks")}</div>`;
  /** An empty column says so and offers what fits there. */
  const empty = (glyph, title, detail, other) => html`<div class="td-void" role="note">${icon(glyph, 26)}<p><strong>${title}</strong>${detail}</p>
    <div>${!publicView && html`<button class="td-empty" data-act="todo-new">${t("＋ Add task")}</button>`}${other}</div></div>`;

  // ── Columns ──
  function found() {
    const rows = list.filter((task) => {
      const topics = new Set(assigned.get(task.id));
      if (task.parent) topics.add(task.parent);
      const text = [task.title, task.body, ...of(task.id).flatMap(id => way(id).map(folder => folder.name)), ...[...topics].flatMap(id => trail(id).map(({ title }) => title))].join(" ").toLocaleLowerCase("de");
      return matches(task) && words.every((word) => text.includes(word));
    });
    return html`<section class="td-column td-results" data-key="?" data-scroll-column aria-label="${t("Search results")}"><div class="board-scroll">${rows.length ? rows.map((task) => taskRow(task, of(task.id).map(named).filter(Boolean).join(" · "))) : unmatched}</div></section>`;
  }
  /** The tasks of one topic as one list. A task in several topics says where else it is. */
  function ofTopic(id) {
    const { title } = item(id), rows = list.filter(matches);
    const note = (task) => {
      const others = [...assigned.get(task.id) ?? []].filter(place => place !== id).map(place => item(place).title).join(", ");
      return [S.data.todos.assignments[task.id]?.map(named).join(" · "), others && (assigned.get(task.id).has(id) ? t("also in {topics}", { topics: others }) : others)].filter(Boolean).join(" · ");
    };
    return html`<section class="td-column td-results td-of-topic" data-key="@list:${id}" data-scroll-column data-col="" aria-label="${t("Tasks for {title}", { title })}"><h3 style="--h:${hueOf(id)}"><span>${title}</span><small>${rows.length}</small></h3>
      <div class="board-scroll">${rows.map(task => taskRow(task, note(task)))}${!rows.length && empty("task", !list.length ? t("No tasks yet") : status() === "open" ? t("No open tasks") : t("No completed tasks"),
        !list.length && t("No tasks assigned to this topic."), html`<button class="td-empty-alt" data-all-tasks>${t("All tasks")}</button>`)}</div></section>`;
  }
  /** The content of a folder, null for the first column. `next` is the folder open beside it, `topics` are the main topics of the tasks in the last one. */
  function inFolder(folder, next, topics) {
    const id = folder?.id ?? null, name = folder?.name ?? t("Folders"), every = tasks.get(id) ?? [];
    const folders = below(id).filter(each => visible.has(each.id));
    const rows = every.filter((task) => matches(task) && (!family || id !== here.folder || familiesOf(task).has(family.id)));
    // Tasks of one and the same topic name it once, in the head.
    const shared = folder && state && rows.length > 1 && rows.every(({ parent }) => parent === rows[0].parent);
    const nothing = () => {
      const open = status() === "open";
      if (every.length) return html`<div class="td-void" role="note"><p>${family ? (open ? t("No open tasks for this topic.") : t("No completed tasks for this topic.")) : open ? t("No open tasks in this folder.") : t("No completed tasks in this folder.")}</p><button class="td-empty" data-status="all">${t("Show all")}</button></div>`;
      if (publicView) return unmatched;
      return id === null ? empty("task", t("No tasks yet"), "", html`<button class="td-empty-alt" data-act="td-folder">${t("New folder")}</button>`)
        : empty("folder", t("The folder is empty"), t("There are no tasks or subfolders here yet."), html`<button class="td-empty-alt" data-act="td-folder">${t("Create subfolder")}</button>`);
    };
    return html`<section class="td-column" data-key="${id}" data-scroll-column data-col="${id}" aria-label="${name}">
      ${(folder || next) && html`<h3 title="${name}"><span>${name}</span><small>${folders.length + rows.length}</small>${shared && link(item(rows[0].parent))}</h3>`}
      <div class="board-scroll">${folders.map((each) => folderRow(each, each === next))}${rows.map((task) => taskRow(task, "", state && !shared && item(task.parent)))}${
        !id && topics.size > 1 && html`<div class="td-families" role="group" aria-label="${t("Filter by main topic")}"><h4>${t("Topics in this folder")}</h4>${[...topics].map(([topic, n]) => html`<button class="td-main" data-family="${topic}" aria-pressed="${
          family?.id === topic}" style="--h:${hueOf(topic)}" title="${item(topic).title}"><span>${item(topic).title}</span><small>${n}</small></button>`)}</div>`}${!folders.length && !rows.length && nothing()}</div></section>`;
  }

  // ── Drawing ──
  /** Whole folders of the way go into a menu rather than cutting through a name; the open one stays, and what else fits. */
  let earlier = [];
  function fitPath() {
    const path = $(".td-path", root), crumbs = $$("span:has(> [data-go])", path);
    for (const crumb of crumbs) crumb.hidden = false;
    const widths = crumbs.map((crumb) => $("button", crumb).scrollWidth + ($("svg", crumb)?.clientWidth ?? 0));
    let used = widths.reduce((sum, each) => sum + each), first = earlier.length ? 1 : 0;
    if (first) used -= widths[0];
    while (first < crumbs.length - 1 && used + (first && 32) > path.clientWidth) used -= widths[first++];
    $(".td-ancestors", path).hidden = !first;
    crumbs.forEach((crumb, k) => { crumb.hidden = k < first; });
  }
  function edges() {
    const [back, next] = $$("[data-step]", root), end = track.scrollWidth - track.clientWidth;
    back.parentNode.hidden = end < 2;
    back.disabled = track.scrollLeft < 1;
    next.disabled = end - track.scrollLeft < 1;
    here.left = next.disabled ? null : track.scrollLeft;
  }
  function settle() {
    width = track.clientWidth;
    track.scrollLeft = here.left ?? track.scrollWidth;
    edges();
    fitPath();
  }
  // A sheet beside the list changes the number of columns and where lines wrap. The chosen task stays in sight.
  follow = () => {
    if (track.clientWidth === width) return;
    settle();
    const row = $(".td-column:last-child .todo.td-active", root), scroller = row?.closest(".board-scroll");
    if (row) scroller.scrollTop = Math.max(Math.min(scroller.scrollTop, row.offsetTop), Math.min(row.offsetTop, row.offsetTop + row.offsetHeight - scroller.clientHeight));
  };
  const familiesOf = task => new Set(Array.from(assigned.get(task.id) ?? [], familyOf));
  function show(moving = false) {
    const chain = way(here.folder), topics = new Map(), before = track?.scrollLeft, choices = [["all", t("All")], ["open", tc("status", "Open")], ["done", tc("status", "Done")]];
    const tail = chain.slice(-8);
    earlier = chain.slice(0, chain.length - tail.length);
    words = (state?.taskQuery ?? "").toLocaleLowerCase("de").split(/\s+/).filter(Boolean);
    family = null;
    if (state && topic === null && !words.length) {
      for (const task of tasks.get(here.folder) ?? []) for (const id of familiesOf(task)) {
        if (isTopic(item(id))) topics.set(id, (topics.get(id) ?? 0) + Number(matches(task)));
      }
      if (topics.size > 1 && topics.has(state.taskFamily)) family = item(state.taskFamily);
      state.taskFamily = family?.id ?? null;
    }
    draw(root, html`<div class="td-toolbar">
      ${topic !== null && html`<div class="td-scope">
        <button class="td-unfilter" data-all-tasks title="${t("All tasks")}" aria-label="${t("All tasks")}"><span>${item(topic).title}</span> ×</button>
        <div class="td-mode" role="group" aria-label="${t("Task view")}">
          <button data-task-view="folders" aria-pressed="${!flat()}">${t("Folders")}</button>
          <button data-task-view="list" aria-pressed="${flat()}">${t("List")}</button>
        </div></div>`}
      <div class="td-arrows"><button data-step="-1" aria-label="${t("Previous column")}">${icon("chevron")}</button><button data-step="1" aria-label="${t("Next column")}">${icon("chevron")}</button></div>
      <nav class="td-path" aria-label="${t("Folder path")}" ${flat() && "hidden"}><button class="td-ancestors" aria-label="${t("Parent folders")}" aria-haspopup="menu">${icon("more", 17)}</button>
        <span><button data-go="">${t("Folders")}</button></span>${tail.map(({ id, name }) => html`<span>${icon("chevron", 13)}<button data-go="${id}" title="${name}">${name}</button></span>`)}</nav>
      ${words.length ? html`<button class="td-clear" data-clear-search>${t("All folders ×")}</button>`
        : family && html`<button class="td-unfilter" title="${t("Remove topic filter")}" data-family="">${family.title} ×</button>`}
      ${organizeButton()}
      ${state && html`<div class="td-filter" role="group" aria-label="${t("Task status")}">${choices.map(([id, label]) => html`<button data-status="${id}" aria-pressed="${status() === id}">${label}</button>`)}
        <select aria-label="${t("Task status")}">${choices.map(([id, label]) => html`<option value="${id}" ${status() === id && "selected"}>${label}</option>`)}</select></div>`}</div>
      <div class="td-track" data-scroll-track>${words.length ? found() : flat() ? ofTopic(topic) : [inFolder(null, chain[0], topics), ...tail.map((folder, i) => inFolder(folder, tail[i + 1], topics))]}</div>`);
    track = $(".td-track", root);
    track.onscroll = edges;
    for (const scroller of $$(".board-scroll", track)) {
      const { key } = scroller.parentNode.dataset;
      scroller.scrollTop = here.tops.get(key) ?? 0;
      scroller.onscroll = () => { if (scroller.isConnected) here.tops.set(key, scroller.scrollTop); };
    }
    settle();
    carryOn(track);
    hold();
    if (!moving || !moves()) return;
    track.lastElementChild.animate([{ opacity: 0.45, transform: "translateX(10px)" }, { opacity: 1, transform: "none" }], 150);
    if (before < track.scrollLeft) { track.scrollLeft = before; track.scrollTo({ left: track.scrollWidth, behavior: "smooth" }); }
  }

  // ── Ways through it ──
  function look(text) {
    if (search) Object.assign(state, { taskQuery: search.value = text, taskFamily: null });
    here.tops.delete("?");
  }
  const leaveTopic = () => { here.off = state.taskTopicOff = S.focus; scope(null); };
  function go(folder, moving) {
    look("");
    enter(folder || null);
    show(moving);
  }
  function reveal(id) {
    look("");
    if (!matches(item(id))) state.taskStatus = "all";
    if (topic !== null && !list.includes(item(id))) leaveTopic();
    if (topic !== null) state.taskView = { topic, mode: "folders" };
    const folders = of(id);
    enter(folders.includes(here.folder) ? here.folder : folders[0], id);
    show();
    const row = $(`.td-column:last-child [data-task="${id}"]`, root);
    if (row) row.closest(".board-scroll").scrollTop = row.offsetTop - 60;
  }
  /** What the buttons without an action do, by the name of their data. What a pointer pressed may move. */
  const uses = {
    clearSearch() { look(""); show(); },
    allTasks(_, moving) { leaveTopic(); show(moving); },
    taskView(mode, moving) {
      look("");
      state.taskView = { topic, mode };
      here.left = null;
      show(moving);
      if (!moving) $(".td-mode [aria-pressed=true]", root).focus({ preventScroll: true });
    },
    locate: (id) => reveal(Number(id)),
    go,
    status(value) { state.taskStatus = value; here.tops.clear(); show(); },
    family(id, moving) {
      state.taskFamily = Number(id) === state.taskFamily ? null : Number(id) || null;
      here.tops.delete(here.folder ?? "");
      here.left = null;
      show(moving);
    },
    step(by) {
      const starts = $$(".td-column", track).map(({ offsetLeft }) => offsetLeft);
      track.scrollTo({ left: (by > 0 ? starts.find((x) => x > track.scrollLeft + 1) : starts.findLast((x) => x < track.scrollLeft - 1)) ?? 0, behavior: moves() ? "smooth" : "instant" });
    },
  };
  if (search) {
    search.value = state.taskQuery ?? "";
    search.oninput = () => { look(search.value); show(); };
    search.onkeydown = (e) => {
      if (e.key === "Escape" && search.value) uses.clearSearch();
      else if (e.key === "ArrowDown" || e.key === "Enter") $(".todo-title", root)?.focus({ preventScroll: true });
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
  }
  root.onchange = ({ target }) => { if (target.matches(".td-filter select")) uses.status(target.value); };
  root.onclick = (e) => {
    const button = e.target.closest("button"), row = button?.closest(".td-row");
    if (!button || button.dataset.act) return;
    const use = Object.keys(button.dataset).find((name) => uses[name]);
    if (use) uses[use](button.dataset[use], !!e.detail);
    else if (button.matches(".td-main") && row.dataset.folder) {
      go(row.dataset.folder, !!e.detail);
      if (!e.detail) $(".td-column:last-child :is(.td-main, .td-empty)", root)?.focus();
    } else if (button.matches(".td-main")) {
      here.task = Number(row.dataset.task);
      show();
      openItem(here.task, { keepPlace: true });
    } else {
      e.stopPropagation();
      if (row) menuOf(row, button);
      else if (earlier.length) {
        const path = way(here.folder).slice(0, -1);
        ask(t("Parent folders"), html`<label class="field">${t("Folder path")}<select id="td-ancestor">
          <option value="">${t("Folders")}</option>${path.map(({ id, name }, n) => html`<option value="${id}">${n + 1} · ${name}</option>`)}</select></label>`,
          t("Open"), { save: () => go($("#td-ancestor").value, true) });
      } else offer(button, $$("span[hidden] > button", button.parentNode).map(({ dataset, textContent }) => ({ label: textContent, icon: "folder", run: () => go(dataset.go, true) })));
    }
  };
  root.oncontextmenu = (e) => {
    const row = e.target.closest(".td-row, .td-column");
    e.stopPropagation();
    e.preventDefault();
    if (row) menuOf(row, row, { x: e.clientX, y: e.clientY });
  };
  root.onkeydown = (e) => {
    const { key, target } = e, column = target.closest(".td-column"), folder = column?.dataset.col;
    if (!column || e.altKey || e.ctrlKey || e.metaKey) return;
    const rows = $$(".td-main", column), at = rows.indexOf(target), above = rows.slice(0, Math.max(at, 0)), under = rows.slice(at + 1);
    /** Within the height of the column, for turning a page. */
    const near = (row) => Math.abs(row.parentNode.offsetTop - target.parentNode.offsetTop) < target.closest(".board-scroll").clientHeight;
    const ways = {
      ArrowRight: () => target.click(),
      ArrowLeft: () => { go(all.get(folder).parent); $(`[data-folder="${folder}"] .td-main`, root)?.focus(); },
      ArrowDown: () => under[0]?.focus(), ArrowUp: () => above.at(-1)?.focus(), Home: () => rows[0].focus(), End: () => rows.at(-1).focus(),
      PageDown: () => (under.findLast(near) ?? under[0])?.focus(), PageUp: () => (above.find(near) ?? above.at(-1))?.focus(),
      ContextMenu: () => menuOf(target.closest(".td-row") ?? column, target), " ": target.matches(".todo-title") && (() => $(".todo-check", target.parentNode).click()),
    };
    const run = key === "ArrowLeft" ? folder && ways.ArrowLeft : at >= 0 && ways[e.shiftKey && key === "F10" ? "ContextMenu" : key];
    if (!run) return;
    run();
    e.preventDefault();
    e.stopPropagation();
  };

  // ── Dragging ──
  const mark = (target, aim) => { $("[data-aim]", root)?.removeAttribute("data-aim"); if (target) target.dataset.aim = aim; };
  /** What dropping here means: where it is marked, how, and the operation. */
  function landing({ target: at, clientY, altKey }) {
    const target = at.closest("[data-folder], .td-column"), { task, folder, from } = drag, into = target?.dataset.folder ?? (target?.dataset.col || null);
    if (!target || all.get(into)?.topic) return [];
    // Only saved folder IDs go to the server. Alt keeps the original filing too.
    if (task) {
      const folders = new Set(S.data.todos.assignments[task] ?? []);
      if (into === from || (!into && (altKey || !folders.has(from)))) return [];
      if (!altKey) folders.delete(from);
      if (into) folders.add(into);
      return [target, "into", { op: "file_task", id: task, folders: [...folders] }];
    }
    if (way(into).some(({ id }) => id === folder)) return [];
    const { top, height } = target.getBoundingClientRect(), part = target.dataset.folder ? (clientY - top) / height : 0.5, aim = part < 0.28 ? "before" : part > 0.72 ? "after" : "into";
    if (aim === "into") return [target, aim, { op: "edit_folder", folder, container: into }];
    const { parent } = all.get(into), beside = below(parent).filter(({ id, topic }) => !topic && id !== folder).findIndex(({ id }) => id === into);
    return [target, aim, { op: "edit_folder", folder, container: parent, position: beside + Number(aim === "after") }];
  }
  root.ondragstart = (e) => {
    const row = e.target.closest?.(".td-row[draggable=true]");
    if (!row) return;
    drag = { save: todoSaver(), task: Number(row.dataset.task), folder: row.dataset.folder, from: row.closest(".td-column").dataset.col };
    e.stopPropagation();
    e.dataTransfer.setData(DRAGGED, "move");
    e.dataTransfer.effectAllowed = "copyMove";
  };
  root.ondragend = () => { drag = null; mark(); };
  root.ondragleave = (e) => { if (!root.contains(e.relatedTarget)) mark(); };
  root.ondragover = root.ondrop = guard(async (e) => {
    if (!drag || !e.dataTransfer.types.includes(DRAGGED)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragover") {
      // A folder further up or out of sight comes closer at the edges.
      const edge = (at, from, to) => Number(at > to - 28) - Number(at < from + 28), sides = track.getBoundingClientRect(), scroller = e.target.closest(".board-scroll"), ends = scroller?.getBoundingClientRect();
      track.scrollLeft += edge(e.clientX, sides.left, sides.right) * 44;
      if (scroller) scroller.scrollTop += edge(e.clientY, ends.top, ends.bottom) * 32;
    }
    const [target, aim, operation] = landing(e);
    if (e.type === "drop") { const { save } = drag; drag = null; mark(); if (target) await save([operation]); return; }
    mark(target, aim);
    if (target) e.dataTransfer.dropEffect = drag.task && e.altKey ? "copy" : "move";
  });

  resize.disconnect();
  show();
  resize.observe(track);
  return reveal;
}
