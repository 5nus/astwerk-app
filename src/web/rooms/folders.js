// The folders of the to-do list, the place a person has in them, and every way
// to change what lies there. Folders only sort the list; which topics a task
// belongs to is a question of its own (assign.js).
import { $, $$, ACTIONS, S, ask, todoSaver, deletionBasis, guard, html, isTopic, item, patchEntry, pathLabel, popMenu, publicView, reload, remove, scoped, stored, t, toast } from "../core.js";
import { branches } from "../../shared/tree.mjs";
import { openItem } from "../parts.js";
import { assignDialog } from "./assign.js";

/** Where tasks without a folder are. It looks like a folder and is none. */
export const INBOX = "@inbox";

let own = null;
/**
 * Where the person is in the list, the same on the board and on the dashboard: `folder`, the open one, null for the
 * first column alone; `task`, the one chosen last; `off`, the topic for which they asked for all tasks; `left` and
 * `tops`, how far the columns are scrolled, `left` null for their end; `expanded`, the topic groups opened or closed
 * in the inbox; `fresh`, a new task has not been shown yet.
 */
export function spot() {
  const { project: { id }, todos: { folders } } = S.data, key = scoped(`astwerk:todo-folder:${id}`);
  if (own?.id !== id) own = { id, key, folder: stored.get(key) || null, task: null, off: null, left: null, tops: new Map(), expanded: new Map(), visited: false, fresh: false };
  if (own.folder !== INBOX && !folders.some((folder) => folder.id === own.folder)) own.folder = null;
  return own;
}
/** The topic the list on the board is limited to, and a new task belongs to: the one somebody is in, until they ask for all tasks. */
export const limit = () => (S.view === "tree" && isTopic(item(S.focus)) && S.focus !== spot().off ? S.focus : null);
/** Opens a folder; after a reload it is open again. */
export function enter(folder, task = null) {
  const here = Object.assign(spot(), { folder, task, left: null });
  stored.set(here.key, folder ?? "");
  return here;
}

/** The folders as they are now, the inbox first: the way to one, those below it, a label for it, and those of a task. */
export function filing() {
  const { folders, assignments } = S.data.todos, all = new Map([{ id: INBOX, name: t("Inbox"), parent: null }, ...folders].map((folder) => [folder.id, folder]));
  const children = Map.groupBy(all.values(), folder => folder.parent);
  const way = (id) => {
    const path = [];
    for (let folder = all.get(id); folder && path.length < all.size; folder = all.get(folder.parent)) path.push(folder);
    return path.reverse();
  };
  const named = id => pathLabel(id, key => all.get(key), folder => folder.name).join(" › ");
  return { all, way, children, below: id => children.get(id) ?? [], named, of: (task) => assignments[task]?.length ? assignments[task] : [INBOX] };
}

// ── Asking and saving ───────────────────────────────────────

/** A name is more than spaces. The browser says so before anything else that was typed is gone. */
export const NAME = html`required autofocus maxlength="500" pattern=".*\\S.*"`;

function choices(chosen) {
  const { folders } = S.data.todos, { named } = filing();
  return folders.length > 0 && html`<fieldset class="td-choices"><legend>${t("Folders · inbox if none is selected")}</legend>${
    folders.map(({ id }) => html`<label><input type="checkbox" value="${id}" ${chosen.includes(id) && "checked"}> ${named(id)}</label>`)}</fieldset>`;
}
const ticked = () => $$(".td-choices input:checked").map(({ value }) => value);
/** Where a new task goes, for a dialog that makes one. */
export const taskChoices = () => choices([spot().folder]) || html`<p class="hint">${t("Filed in the inbox of the to-do list")}</p>`;

// ── Tasks ───────────────────────────────────────────────────

/** Makes a task in the folders ticked in the dialog, shows it there, in `folder` if it is one of them, and returns its number. */
export async function createTask(title, body = "", folder = spot().folder, topic = limit(), save = todoSaver()) {
  const folders = ticked();
  let id;
  if (!title.trim()) return;
  await save([{ op: "create", ref: "@task", parent: null, fields: { kind: "task", title: title.trim(), status: "open", body } },
    ...(folders.length ? [{ op: "file_task", id: "@task", folders }] : []),
    ...(topic ? [{ op: "assign_task", id: "@task", topics: [topic], add_only: true }] : [])], ({ refs }) => {
    id = refs["@task"];
    const shown = folders.includes(folder) ? folder : folders[0] ?? INBOX, here = enter(shown, id);
    here.fresh = true;
    // It stands at the end of its column, however long that is.
    here.tops.set(String(topic ?? shown), 1e9);
  }).catch(error => {
    // Once the server gave us an id, a failure concerns filing or reloading.
    // Retrying creation would duplicate the task.
    if (!id) throw error;
    toast(error.message, "error");
  });
  return id;
}
function newTask(folder = spot().folder) {
  const topic = item(limit()), save = todoSaver();
  return ask(t("New task"), html`${topic && html`<p class="hint">${t("Belongs to the topic “{title}”.", topic)}</p>`}<label class="field"><span>${t("Task")}</span><input id="todo-new-title" ${NAME}></label>
    <label class="field"><span>${t("Description (Markdown)")}</span><textarea rows="4" id="todo-body"></textarea></label>${choices([folder])}`, t("Create"), { save: () => createTask($("#todo-new-title").value, $("#todo-body").value, folder, topic?.id ?? null, save) });
}
function fileTask({ id }) {
  const { folders, assignments } = S.data.todos, save = todoSaver();
  return folders.length ? ask(t("Assign folders"), choices(assignments[id] ?? []), t("Save"), { save: () => save([{ op: "file_task", id, folders: ticked() }]) }) : editFolder(null, null, id);
}
const renameTask = ({ id, title }) => ask(t("Rename task"), html`<label class="field">${t("Title")}<input id="todo-edit" ${NAME} value="${title}"></label>`, t("Save"), { save: async () => {
  // Only the title is compared, so a task that was ticked off meanwhile can still be renamed.
  const { known } = await patchEntry(id, { title: $("#todo-edit").value.trim(), previous: { title } });
  await reload(undefined, known);
} });

// ── Folders ─────────────────────────────────────────────────

/** Makes a folder below `parent`, for the task it is made for if there is one, or changes the name and the place of an existing one. */
function editFolder(folder, parent, task) {
  const save = todoSaver(), { children, named } = filing(), id = folder?.id ?? crypto.randomUUID(), excluded = new Set([id]);
  if (folder) for (const { entry } of branches(children, id)) excluded.add(entry.id);
  const places = S.data.todos.folders.filter(each => !excluded.has(each.id));
  return ask(folder ? t("Edit folder") : t("New folder"), html`<label class="field"><span>${t("Name")}</span><input id="td-name" ${NAME} value="${folder?.name}"></label>
    <label class="field"><span>${t("Parent folder")}</span><select id="td-parent"><option value="">${t("Top level")}</option>${places.map((each) => html`<option value="${each.id}" ${each.id === parent && "selected"}>${named(each.id)}</option>`)}</select></label>`, t("Save"),
  { save: () => save([{ op: folder ? "edit_folder" : "create_folder", folder: id, name: $("#td-name").value.trim(), container: $("#td-parent").value || null },
    ...(task ? [{ op: "file_task", id: task, folders: [id] }] : [])], () => { enter(id, task); }) });
}
const removeFolder = ({ id, name, parent }, save) => ask(t("Remove folder"), t("Remove “{name}”? Tasks without another folder stay in the inbox.", { name }), t("Remove"),
  { save: () => save([{ op: "remove_folder", folder: id }], () => { if (spot().folder === id) enter(parent); }) });

// ── Menus ───────────────────────────────────────────────────

let steps = [];
/** A menu of things to do: { label, run, icon, danger }. */
export function offer(anchor, entries, point) {
  steps = entries.map(({ run }) => run);
  popMenu(anchor, entries.map(({ label, icon, danger }, n) => ({ label, icon, danger, act: "td-action", data: { n } })), point);
}
/** The menu of a task, of a folder or, beside both, of the column. */
export function menuOf(row, anchor, point) {
  if (publicView) return;
  const { all, below } = filing(), task = item(row.dataset.task), folder = all.get(row.dataset.folder);
  const save = todoSaver(), basis = task && deletionBasis(task.id);
  if (task) return offer(anchor, [
    { label: t("Open"), run: () => openItem(task.id, { keepPlace: true }) }, { label: t("Rename"), run: () => renameTask(task) },
    { label: t("Assign folders …"), run: () => fileTask(task) }, { label: t("Assign topics…"), run: () => assignDialog(task.id) },
    { label: t("Delete task"), run: () => remove(task.id, basis), danger: true }], point);
  if (!folder) return offer(anchor, [{ label: t("New folder"), run: () => editFolder(null, row.dataset.col || null) }], point);
  const siblings = below(folder.parent).filter(({ id }) => id !== INBOX), at = siblings.indexOf(folder), move = (position) => () => save([{ op: "edit_folder", folder: folder.id, position }]);
  offer(anchor, [{ label: t("New task"), run: () => newTask(folder.id) }, ...(folder.id === INBOX ? [] : [
    { label: t("New subfolder"), run: () => editFolder(null, folder.id) }, { label: t("Rename or move …"), run: () => editFolder(folder, folder.parent) },
    at > 0 && { label: t("Move up"), run: move(at - 1) }, at < siblings.length - 1 && { label: t("Move down"), run: move(at + 1) },
    !below(folder.id).length && { label: t("Remove folder"), run: () => removeFolder(folder, save), danger: true }].filter(Boolean))], point);
}

/** The list on the board unfolds first, so that what is new can be seen. */
const unfold = () => { if ($('.board-todos [aria-expanded="false"][data-act="toggle-todos"]')) ACTIONS["toggle-todos"](); };
Object.assign(ACTIONS, {
  "todo-new": guard(() => { unfold(); return newTask(); }),
  "td-folder": guard(() => { unfold(); const { folder } = spot(); return editFolder(null, folder === INBOX ? null : folder); }),
  "td-assign": guard(({ dataset }) => fileTask(item(dataset.id))),
  "td-action": guard(({ dataset }) => steps[dataset.n]()),
});
