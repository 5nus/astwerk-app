// To-do folders of a project: { folders: [{ id, name, parent }], assignments:
// { task: [folder, …] } }. Siblings keep the order of the list. Only manual
// filing is stored here. Tasks in the trash keep their place.
import { randomUUID } from "node:crypto";
import { UserError, missing } from "./errors.mjs";
import { item } from "./items.mjs";
import { isObject, prefix, quoted } from "./values.mjs";
import { fold } from "../shared/lexical.mjs";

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

// ── As an AI application names them ─────────────────────────

const NAMED = 30, LEVELS = 5;
/** What a name consists of for a person: "UX/UI" and "ux ui" are the same folder, "App › 🚲" and "App" are not. */
const wordsOf = (name) => fold(name).match(/[\p{L}\p{N}]+|[\p{So}\p{Sc}!?#%*@]/gu) ?? [], lettersOf = (name) => wordsOf(name).filter((word) => /[\p{L}\p{N}]/u.test(word));
/** The way to a folder as a person reads it: "App › Fehler". */
function wayTo(byId, folder) {
  const way = [];
  for (let at = folder; at; at = byId.get(at.parent)) { way.unshift(prefix(at.name, 80)); if (way.length === LEVELS && at.parent) { way.unshift("…"); break; } }
  return quoted(way.join(" › "), LEVELS * 90);
}
/** Whether these words are the name of a folder, or the way to it from any folder above. */
function isCalled(byId, folder, wanted, partsOf) {
  let left = wanted.length;
  for (let at = folder; at; at = byId.get(at.parent)) {
    const name = partsOf(at.name), start = left - name.length;
    if (!name.length || start < 0 || name.some((word, index) => word !== wanted[start + index])) return false;
    if (!(left = start)) return true;
  }
  return false;
}
/** The folders of a project for a message to an AI application, or "" without any. */
export function folderNames({ folders }, some = folders, id = false) {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  return some.slice(0, NAMED).map((folder) => `${wayTo(byId, folder)}${id ? ` (${folder.id})` : ""}`).join(", ") + (some.length > NAMED ? ` und ${some.length - NAMED} weitere` : "");
}
/** For a hint: the names of the folders, or "", in which of them a task lies, and under which ID one of this name stands or could be made. */
export function todoList(db, project) {
  const todos = todosOf(db, project), { folders } = todos;
  const idFor = (name) => { const plain = lettersOf(name).join("-").replace(/[^a-z0-9-]+/g, "").replace(/^-+/, "").slice(0, 60) || "ordner"; for (let n = 1; ; n++) { const id = n > 1 ? `${plain}-${n}` : plain; if (!folders.some((folder) => folder.id === id)) return id; } };
  return { names: folderNames(todos), of: (task) => todos.assignments[task] ?? [], folder: (name) => { const known = folders.find((folder) => wordsOf(folder.name).join() === wordsOf(name).join()); return { id: known?.id ?? idFor(name), known: !!known }; } };
}
/** The folder with this ID, name or way, or null. */
function folderNamed(todos, wanted) {
  const { folders } = todos, byId = new Map(folders.map((folder) => [folder.id, folder])), words = wordsOf(wanted);
  if (byId.has(wanted)) return byId.get(wanted);
  const called = (partsOf) => folders.filter((folder) => isCalled(byId, folder, words, partsOf));
  let found = words.length ? called(wordsOf) : folders.filter(({ name }) => name.trim() === wanted.trim());
  // An emoji in a name is easily left out.
  if (!found.length && words.length && words.length === lettersOf(wanted).length) found = called(lettersOf);
  if (found.length > 1) throw new UserError(`Den To-do-Ordner ${quoted(wanted)} gibt es mehrmals: ${folderNames(todos, found, true)}. Nenne die ID.`);
  return found[0] ?? null;
}

/**
 * Files tasks in the folder an application named for each. `wanted`: a list of
 * { task, folder, new_folder }; `folder` has to exist, null means none, and
 * `new_folder` is made unless there is one of that name. `made` takes the names
 * of new folders. → task → its folders
 */
export function fileTasks(db, project, wanted, actor, { log = true, made = [] } = {}) {
  const todos = todosOf(db, project), { folders, assignments } = todos, stored = folderNames(todos);
  for (const { task, folder, new_folder: fresh } of wanted) {
    if (task.kind !== "task") throw new UserError(`Nur Aufgaben liegen in einem To-do-Ordner, ${quoted(task.title)} ist keine. Setze kind=task oder lass den Ordner weg.`);
    if (folder && fresh !== undefined && wordsOf(folder).join() !== wordsOf(fresh).join()) throw new UserError("Entweder folder oder new_folder angeben.");
    const name = folder ?? fresh;
    let target = name === undefined ? null : folderNamed(todos, name);
    if (!target && fresh !== undefined) {
      // Folders are named to an application with the way to them, so it may well name a new one like that.
      const at = fresh.lastIndexOf("›"), inside = at > 0 ? folderNamed(todos, fresh.slice(0, at)) : null, own = inside ? fresh.slice(at + 1) : fresh;
      if (!folderName(own)) invalid();
      folders.push(target = { id: randomUUID(), name: own.trim(), parent: inside?.id ?? null });
      made.push(target.name);
      db.touch(project, actor, `Ordner angelegt: ${target.name}`);
    }
    if (!target && folder) throw new UserError(stored ? `Den To-do-Ordner ${quoted(folder)} gibt es nicht. Vorhanden sind: ${stored}. Nimm den, der passt. Nur wenn keiner passt, lege mit new_folder einen neuen an.`
      : `In diesem Projekt gibt es noch keine To-do-Ordner. Gehören mehrere Aufgaben zusammen, lege mit new_folder einen an, sonst lass folder weg.`);
    if (target) assignments[task.id] = [target.id]; else delete assignments[task.id];
    if (log) db.touch(project, actor, `Aufgabe zugeordnet: ${task.title}`);
  }
  db.run("UPDATE projects SET todos = ? WHERE id = ?", JSON.stringify({ folders, assignments }), project);
  return new Map(wanted.map(({ task }) => [task.id, assignments[task.id] ?? []]));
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

/** An entry of another project is as good as none: who may not see that project learns nothing of what is in it. */
function entryIn(db, project, id) {
  const entry = item(db, id);
  if (entry.project !== project) throw missing(`Eintrag #${id} nicht gefunden`);
  return entry;
}

const CHANGE = {
  file_task(db, project, { assignments, byId }, { id, folders }) {
    if (!Array.isArray(folders) || new Set(folders).size !== folders.length) invalid();
    const task = entryIn(db, project, id);
    if (task.kind !== "task" || !folders.every((folder) => byId.has(folder))) invalid();
    if (folders.length) assignments[task.id] = [...folders];
    else delete assignments[task.id];
    return `Aufgabe zugeordnet: ${task.title}`;
  },
  /** Many tasks at once, which stay where they are filed already. */
  add_to_folder(db, project, { assignments, byId }, { folder, ids }) {
    if (!byId.has(folder)) throw new UserError(`Den To-do-Ordner ${quoted(String(folder))} gibt es nicht. Lege ihn vorher mit create_folder an.`);
    for (const id of ids) {
      const task = entryIn(db, project, id);
      if (task.kind !== "task") throw new UserError(`Nur Aufgaben liegen in einem To-do-Ordner, ${quoted(task.title)} (#${id}) ist keine.`);
      assignments[id] = [...new Set([...(assignments[id] ?? []), folder])];
    }
    return `${ids.length === 1 ? "Aufgabe" : `${ids.length} Aufgaben`} in den Ordner ${byId.get(folder).name} gelegt`;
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
