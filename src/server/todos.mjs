// To-do folders of a project: { folders: [{ id, name, parent }], assignments:
// { task: [folder, …] } }. Siblings keep the order of the list; a task without
// a folder is in the inbox. Tasks in the trash keep their place.
import { UserError } from "./errors.mjs";
import { item } from "./items.mjs";
import { isObject } from "./values.mjs";

export const FOLDER_ID = "^[a-zA-Z0-9_-]{1,80}$";
const validId = new RegExp(FOLDER_ID);
const folderId = id => typeof id === "string" && validId.test(id);
const folderName = name => typeof name === "string" && name.length <= 500 && name.trim() && name.isWellFormed() && !name.includes("\0");
const invalid = () => { throw new UserError("Ungültige To-do-Ordner oder Zuordnungen"); };

export const todosOf = (db, project) => JSON.parse(db.get("SELECT todos FROM projects WHERE id = ?", project).todos);
/** Without the assignments of tasks in the trash. */
export function liveTodos(db, project) {
  const { folders, assignments } = todosOf(db, project);
  const tasks = new Set(db.all("SELECT id FROM items WHERE project_id = ? AND kind = 'task' AND deleted IS NULL", project).map((row) => String(row.id)));
  return { folders, assignments: Object.fromEntries(Object.entries(assignments).filter(([task]) => tasks.has(task))) };
}

/** Exports from before the folders existed: every topic above a task was one. */
export function legacyTodos(items) {
  const byId = new Map(items.map((entry) => [entry.id, entry])), folders = new Map(), assignments = {};
  // Every entry has just one nearest topic. Share that result between
  // tasks while retaining the original order of first encounter.
  const nearest = new Map();
  for (const task of items.filter(entry => entry.kind === "task")) {
    const path = [], seen = new Set();
    let above = byId.get(task.parent);
    while (above && !nearest.has(above.id)) {
      if (seen.has(above.id)) invalid();
      seen.add(above.id);
      path.push(above);
      above = byId.get(above.parent);
    }
    let parent = nearest.get(above?.id) ?? null;
    for (const { id, title, kind } of path.reverse()) {
      if (kind === "topic") {
        folders.set(`topic-${id}`, { id: `topic-${id}`, name: title, parent });
        parent = `topic-${id}`;
      }
      nearest.set(id, parent);
    }
    if (parent) assignments[task.id] = [parent];
  }
  return { folders: [...folders.values()], assignments };
}

/** Checks folders from outside and points their assignments at the new task numbers. */
export function importTodos(data, ids, items) {
  if (!Array.isArray(data?.folders) || !isObject(data.assignments)) invalid();
  const folders = data.folders.map((folder) => {
    if (!folderId(folder?.id) || !folderName(folder.name)) invalid();
    return { id: folder.id, name: folder.name, parent: folder.parent };
  });
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  if (byId.size !== folders.length) invalid();
  const checked = new Set();
  for (const folder of folders) {
    const path = new Set();
    for (let id = folder.id; id !== null && !checked.has(id); id = byId.get(id).parent) {
      if (!byId.has(id) || path.has(id)) invalid();
      path.add(id);
    }
    for (const id of path) checked.add(id);
  }
  const tasks = new Set(items.filter((entry) => entry.kind === "task").map((entry) => String(entry.id)));
  const assignments = {};
  for (const [task, list] of Object.entries(data.assignments)) {
    if (!tasks.has(task) || !ids.has(Number(task)) || !Array.isArray(list) || !list.every((id) => byId.has(id))) invalid();
    assignments[ids.get(Number(task))] = [...new Set(list)];
  }
  return { folders, assignments };
}

const CHANGE = {
  file_task(db, project, { assignments, byId }, { id, folders }) {
    if (!Array.isArray(folders) || new Set(folders).size !== folders.length) invalid();
    const task = item(db, id);
    if (task.project !== project || task.kind !== "task" || !folders.every((folder) => byId.has(folder))) invalid();
    if (folders.length) assignments[task.id] = [...folders];
    else delete assignments[task.id];
    return `Aufgabe zugeordnet: ${task.title}`;
  },
  remove_folder(db, project, { folders, assignments, byId }, { folder }) {
    const old = byId.get(folder);
    if (!old || folders.some(({ parent }) => parent === folder)) throw new UserError("Zuerst Unterordner verschieben");
    folders.splice(folders.indexOf(old), 1);
    for (const [task, list] of Object.entries(assignments)) {
      assignments[task] = list.filter((id) => id !== folder);
      if (!assignments[task].length) delete assignments[task];
    }
    return `Ordner entfernt: ${old.name}`;
  },
  create_folder(db, project, todos, op) {
    if (todos.byId.has(op.folder)) invalid();
    return `Ordner angelegt: ${place(todos, null, op)}`;
  },
  edit_folder(db, project, todos, op) {
    const old = todos.byId.get(op.folder);
    if (!old) invalid();
    return `Ordner geändert: ${place(todos, old, op)}`;
  },
};
function place({ folders, byId }, old, { folder, container = old?.parent, name = old?.name, position }) {
  for (let id = container; id !== null; id = byId.get(id).parent)
    if (id === folder || !byId.has(id)) throw new UserError("Ungültiger Zielordner");
  if (!folderId(folder) || !folderName(name) || (position !== undefined && (!Number.isSafeInteger(position) || position < 0))) invalid();
  name = name.trim();
  const next = { id: folder, name, parent: container };
  if (old && old.parent === container && position === undefined) Object.assign(old, next);
  else {
    if (old) folders.splice(folders.indexOf(old), 1);
    const before = folders.filter(({ parent }) => parent === container)[position];
    folders.splice(before ? folders.indexOf(before) : folders.length, 0, next);
  }
  return name;
}

/** Applies one folder operation of a change set; call inside its transaction. */
export function changeTodos(db, project, op, actor) {
  const { folders, assignments } = todosOf(db, project);
  const summary = CHANGE[op.op](db, project, { folders, assignments, byId: new Map(folders.map((folder) => [folder.id, folder])) }, op);
  db.run("UPDATE projects SET todos = ? WHERE id = ?", JSON.stringify({ folders, assignments }), project);
  db.touch(project, actor, summary, null, op.op === "file_task" ? { filed: op.id } : {});
  return op.op === "file_task" ? { id: op.id, folders: op.folders } : { folder: op.folder };
}
