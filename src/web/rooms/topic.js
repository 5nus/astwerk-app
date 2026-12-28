// The page of a topic: everything filed there in one list, and beside it where
// the topic is in the map, its tasks, its links and what kinds of content it
// holds. The way back leads to the dashboard or the map that opened it.
import { $, ACTIONS, FOLDER, S, todoSaver, ask, contentsOf, domain, downloadUrl, draw, entriesIn, excerpt, fileUrl, guard, html, hueOf, icon, inside, isImage, isTopic, item, kindIcon, kindName, linkStrip, markdown, paged, publicView, shortDate, subtree, t, tasksOfTopic, tn, topicsIn, trail, watch, withoutTitle } from "../core.js";
import { part } from "../parts.js";
import { NAME } from "./folders.js";
import { carryOn, createTask, setupAction, stroke, tick } from "./todos.js";
import "./assign.js";

/** A row of the list. `menu` is the action behind its last button. */
const row = (id, classes, act, sign, title, detail, badge, date, menu) => html`<div class="ct-row ${classes}" data-key="c${id}"><button type="button" class="ct-main" data-act="${act}" data-id="${id}">${sign}<span class="ct-text"><span class="ct-title">${title}</span>${detail && html`<span class="ct-sub">${detail}</span>`}</span></button>
  ${badge}<span class="ct-date">${date}</span><button type="button" class="btn ghost small icon-only" data-act="${menu}" data-id="${id}" title="${t("Actions")}" aria-label="${t("Actions for {title}", { title })}">${icon("more", 17)}</button></div>`;
function entryRow(entry) {
  const { id, title, kind, url, file, fileName, mime, body, updated } = entry, text = (length) => excerpt(withoutTitle(entry), length);
  const sign = isImage(entry) ? html`<img class="ct-thumb" src="${/\/(png|jpeg|webp|gif)$/.test(mime) ? downloadUrl(`/api/items/${id}/preview?width=160`) : fileUrl(entry)}" alt="" loading="lazy">` : html`<span class="ct-icon k-${kind}">${icon(kindIcon(entry), 18)}</span>`;
  return row(id, S.open === id && "active", "open", sign, title, url ? domain(url) + (body && ` – ${text(90)}`) : file && !body ? fileName : text(120), html`<span class="badge k-${kind}">${kindName(entry)}</span>`, shortDate(updated), "item-menu");
}
function topicRow({ id, title, body }) {
  const below = topicsIn(id).length, inner = [below > 0 && tn(below, "{n} subtopic", "{n} subtopics"), tn(entriesIn(id), "{n} entry", "{n} entries")].filter(Boolean).join(" · ");
  return row(id, "sub", "topic-open", html`<span class="ct-icon">${FOLDER}</span>`, title, inner + (body && ` – ${excerpt(body, 80)}`), html`<span class="badge">${t("Topic")}</span>`, "", "topic-menu");
}

/** Where the topic is: everything above it, itself and what is directly below. */
function whereabouts(topic) {
  const way = trail(topic.id);
  const line = ({ id, title }, depth) => html`<button type="button" class="tt-row ${id === topic.id && "on"}" style="--d:${depth}" data-act="${id === topic.id ? "node" : "topic-open"}" data-id="${id}" ${id === topic.id && html`aria-current="page"`}>${FOLDER}<span>${title}</span>${depth === way.length && html`<em>${entriesIn(id) || ""}</em>`}</button>`;
  return html`<section class="panel tp-card"><h3>${t("Topic")}</h3><div class="tt">${way.map(line)}${topicsIn(topic.id).map((below) => line(below, way.length))}</div>
    <button type="button" class="link tt-add" data-act="new-topic" data-parent="${topic.id}">${icon("plus", 13)} ${t("Subtopic")}</button></section>`;
}
/** The tasks of exactly this topic, open ones first, to be ticked off right here. */
function tasks({ id }) {
  const isDone = ({ status }) => status === "done", list = tasksOfTopic(id).sort((a, b) => isDone(a) - isDone(b));
  return html`<section class="panel tp-card tp-tasks" aria-label="${t("Tasks")}"><h3>${t("Tasks")} <small>${t("{n} open", { n: list.filter((task) => !isDone(task)).length })}</small></h3>
    ${list.length ? html`<ul>${list.map((task) => html`<li class="todo ${isDone(task) && "done"} ${stroke(task.id)}" data-key="t${task.id}">${tick(task, isDone(task) ? undefined : t("{title} check off", task))}
      <button type="button" class="todo-title" ${setupAction(task) || html`data-act="open"`} data-id="${task.id}"><bdi class="ink">${task.title}</bdi></button></li>`)}</ul>` : html`<p class="muted">${t("No tasks yet.")}</p>`}
    <div class="tp-task-add"><button type="button" class="link" data-act="topic-task-new" data-id="${id}">${icon("plus", 13)} ${t("New task")}</button><button type="button" class="link" data-act="topic-tasks-pick" data-id="${id}">${t("Assign an existing task")}</button></div></section>`;
}
function kinds(list) {
  const groups = [...Map.groupBy(list, kindName)].sort(([, a], [, b]) => b.length - a.length);
  return html`<section class="panel tp-card"><h3>${t("Content types")} <small>${tn(list.length, "{n} entry", "{n} entries")}</small></h3>${groups.length ? html`<ul class="kinds">${groups.map(([name, [first, ...more]]) => html`<li><span class="k-${first.kind}">${icon(kindIcon(first), 15)}</span>${name}<b>${more.length + 1}</b></li>`)}</ul>`
    : html`<p class="muted">${t("No content yet.")}</p>`}</section>`;
}

export function render(view) {
  // Tasks have a list of their own at the side.
  const topic = item(S.topic), { id, title, body } = topic, all = contentsOf(id), list = all.filter(({ kind }) => kind !== "task"), below = topicsIn(id), deeper = entriesIn(id) - all.length;
  draw(view, html`<div class="topic-page" data-key="topic-${id}" style="--h:${hueOf(id)}"><header class="tp-hero"><span class="tp-folder">${FOLDER}</span><div class="tp-head"><h1>${title}</h1>
      ${body ? html`<div class="tp-desc md" data-id="${id}" ${!publicView && html`title="${t("Click to edit")}"`}>${markdown(body, inside(topic))}</div>` : html`<button type="button" class="tp-desc add" data-act="topic-describe" data-id="${id}">${t("Add description")}</button>`}</div>
      ${S.topicHome === "dashboard"
        ? html`<button type="button" class="btn" data-act="topic-back" title="${t("Back to dashboard")} (Esc)" aria-keyshortcuts="Escape Alt+ArrowUp">${icon("back", 16)} ${t("Back to dashboard")}</button>`
        : html`<button type="button" class="btn tp-map" data-act="topic-back">${icon("tree", 16)} ${t("On the whiteboard")}</button>`}</header>
    <div class="tp-grid"><section class="panel tp-contents" aria-label="${t("Contents")}"><header class="panel-head"><h2>${t("Contents")} <span>${list.length}</span>${deeper > 0 && html`<small class="ct-more">${t("+ {n} in subtopics", { n: deeper })}</small>`}</h2>
        <div class="split"><button type="button" class="btn small accent" data-act="quick-note" data-parent="${id}">${icon("plus", 15)} ${t("Add content")}</button><button type="button" class="btn small accent icon-only" data-act="add-menu" data-parent="${id}" title="${t("Choose type")}" aria-label="${t("Choose type")}">${icon("down", 15)}</button></div></header>
        <div class="ct-list" data-scroll-key="topic-${id}">${below.map(topicRow)}${paged(`topic-${id}`, list, entryRow)}${!list.length && !below.length && html`<div class="ct-empty">${icon("folder", 26)}<p>${t("Nothing filed here yet.")}</p><p class="muted">${t("Write a note, add a source or drag a file here.")}</p></div>`}</div></section>
      <aside class="tp-side">${whereabouts(topic)}${tasks(topic)}<button class="btn small" data-act="topic-development">${t("View changes in journal")}</button>${linkStrip(id)}${kinds(subtree(id).filter((entry) => !isTopic(entry)))}</aside></div></div>`);
  const page = $(".topic-page", view), text = $(".tp-desc.md", page);
  text?.classList.toggle("clipped", text.scrollHeight > text.clientHeight + 1);
  // A click in the description writes in it, except on what it leads to and while somebody marks words.
  page.onclick = guard(async ({ target }) => {
    if (publicView || !target.closest(".tp-desc.md") || target.closest("a, button, .embed") || String(getSelection()).trim()) return;
    await part("board");
    await ACTIONS["topic-describe"]({ dataset: { id } });
  });
  carryOn(page);
  watch(page, () => render(view));
}

ACTIONS["topic-task-new"] = guard(({ dataset }) => {
  const save = todoSaver();
  return ask(t("New task"), html`<p class="hint">${t("Belongs to the topic “{title}”.", item(dataset.id))}</p><input id="tp-task-title" ${NAME} placeholder="${t("Task")}" aria-label="${t("Task")}" autocomplete="off">`, t("Create"),
  { save: () => createTask($("#tp-task-title").value, "", undefined, Number(dataset.id), save) });
});
