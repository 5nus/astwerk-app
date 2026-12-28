// Filing a task in the list and placing it on the map are two separate
// changes. Prepare both from the same project and commit them as one undo.
import { randomUUID } from "node:crypto";
import { fold, STOPWORDS } from "../shared/lexical.mjs";
import { taskTopics } from "../shared/task-topics.mjs";
import { applyChanges } from "./changes.mjs";
import { UserError } from "./errors.mjs";
import { links, PERSON } from "./items.mjs";
import { todosOf } from "./todos.mjs";

export const PAGE = 50;
const MAX_STEPS = 500;
const key = (name) => name.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
const words = (name) => (fold(name).match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");
const place = (parent, name) => JSON.stringify([parent, key(name)]);
const AMBIGUOUS = Symbol("ambiguous");
function index(rows, name) {
  const found = new Map();
  for (const row of rows) {
    const k = name(row);
    found.set(k, found.has(k) ? AMBIGUOUS : row);
  }
  return found;
}

/** Read no file contents here. Only the upload under review may be excerpted later. */
export function catalogue(db, project) {
  const items = db.all(`SELECT id, parent_id AS parent, kind, title, status, file, mime,
    CASE WHEN kind = 'task' THEN substr(body,1,320) ELSE '' END AS body
    FROM items WHERE project_id = ? AND deleted IS NULL ORDER BY id`, project);
  const byId = new Map(items.map(item => [item.id, item])), parents = new Set(items.map(item => item.parent));
  const membership = taskTopics(items, links(db, project)), { folders, assignments } = todosOf(db, project);
  const tasks = items.filter(item => item.kind === "task"), inbox = tasks.filter(task => task.status !== "done" && !assignments[task.id]?.length);
  const topics = items.filter(item => item.kind === "topic");
  const byName = index(topics, topic => key(topic.title)), siblings = index(topics, topic => place(topic.parent, topic.title));
  const dirs = index(folders, folder => place(folder.parent, folder.name));

  // A repeated name in two branches is not enough to pick one. Repeated
  // siblings in the folder list need a manual choice, not a third folder.
  function destination(topic) {
    if (!topic || topic.kind !== "topic") return null;
    const path = [], seen = new Set();
    for (let entry = topic; entry; entry = byId.get(entry.parent)) {
      if (seen.has(entry.id) || path.length >= 40) return null;
      seen.add(entry.id);
      if (entry.kind === "topic") path.push(entry.title);
    }
    return { topic: topic.id, path: path.reverse() };
  }
  function proposed(branch, name) {
    const parent = siblings.get(place(null, branch));
    if (parent === AMBIGUOUS) return null;
    const existing = (parent && siblings.get(place(parent.id, name))) ?? byName.get(key(name));
    if (existing) return destination(existing);
    if (key(branch) === key(name)) return parent ? destination(parent) : null;
    // A subtopic with this name is already a useful parent.
    const root = parent ?? byName.get(key(branch));
    const base = destination(root);
    if (root && !base) return null;
    return { branch: base?.topic ?? null, path: [...(base?.path ?? [branch]), name] };
  }
  function usable(target) {
    if (!target?.path?.length || target.path.length > 40 || target.path.some(name => name.length > 500)) return false;
    let parent = null;
    for (const name of target.path) {
      const folder = dirs.get(place(parent, name));
      if (!folder) break;
      if (folder === AMBIGUOUS) return false;
      parent = folder.id;
    }
    return true;
  }
  // Prefer an existing assignment. Only a clear, whole topic name in the
  // task title is matched locally. Ambiguity is left for the assistant.
  const phrases = topics.map(topic => [words(topic.title), topic]).filter(([phrase]) =>
    phrase.length >= 4 && !STOPWORDS.has(phrase) && !/^(?:tasks?|aufgaben|to dos?|todos?|sonstiges|other)$/.test(phrase));
  function matchTask(task) {
    const assigned = membership.get(task.id);
    if (assigned) {
      const targets = Array.from(assigned, id => destination(byId.get(id)));
      return { id: task.id, source: "assigned", targets: targets.every(usable) ? targets : [] };
    }
    const title = " " + words(task.title) + " ";
    const found = phrases.filter(([phrase]) => title.includes(" " + phrase + " "));
    const match = found.length === 1 && destination(found[0][1]);
    return { id: task.id, source: "title", targets: usable(match) ? [match] : [] };
  }
  return { byId, tasks, topics, inbox, folders, assignments, dirs, membership, parents, destination, proposed, usable, matchTask };
}

export const invalidPlan = () => { throw new UserError("Die Zuordnung ist nicht mehr möglich. Bitte die Aufgaben erneut prüfen.", 409); };

/** Count a shared folder only once. File the bounded model response first
 * so a deep tree can only postpone local work, never another paid request. */
export function automaticBatch(pool, rows) {
  const ready = [], deferred = new Set(), planned = new Set();
  const assisted = row => !!row.upload || row.source === "assistant";
  let room = MAX_STEPS;
  for (const row of rows.toSorted((a, b) => Number(assisted(b)) - Number(assisted(a)))) {
    if (!row.targets.length) { ready.push(row); continue; }
    const folders = new Set();
    for (const { path } of row.targets) {
      let parent = null, prefix = "";
      for (const name of path) {
        prefix += "\0" + key(name);
        if (parent !== undefined) parent = pool.dirs.get(place(parent, name))?.id;
        if (parent === undefined && !planned.has(prefix)) folders.add(prefix);
      }
    }
    const steps = folders.size + (row.upload ? 3 : 2) + (row.targets[0].topic ? 0 : 2);
    if (!assisted(row) && steps > MAX_STEPS) ready.push({ ...row, targets: [] });
    else if (!assisted(row) && steps > room) deferred.add(row.id);
    else {
      for (const folder of folders) planned.add(folder);
      ready.push(row);
      room -= steps;
    }
  }
  return { ready, deferred };
}

/** No operation supplied by a model or client is executed. New names are the
 * only free text. IDs, relationships, folders and the undo boundary are ours. */
export function filePlan(db, project, revision, pool, rows, sources = null) {
  const operations = [], moves = [], dirs = new Map(pool.dirs), branches = new Map();
  const incoming = new Set(pool.inbox.map(task => task.id));
  let filed = 0, created = 0;
  function topic(parent, title) {
    const k = place(parent, title);
    if (!branches.has(k)) {
      const ref = "@topic" + branches.size;
      operations.push({ op: "create", parent, ref, fields: { kind: "topic", title } });
      branches.set(k, ref);
    }
    return branches.get(k);
  }
  function resolve(target) {
    if (!pool.usable(target)) invalidPlan();
    if (target.topic) return target.topic;
    const root = target.branch ?? topic(null, target.path[0]);
    return topic(root, target.path.at(-1));
  }
  function folder(path) {
    let container = null;
    for (const name of path) {
      const k = place(container, name);
      if (!dirs.has(k)) {
        const id = randomUUID();
        operations.push({ op: "create_folder", folder: id, name, container });
        dirs.set(k, { id });
      }
      container = dirs.get(k).id;
    }
    return container;
  }
  for (const row of rows) {
    const { targets } = row;
    if (!targets.length) continue;
    const parent = resolve(targets[0]);
    let id = row.id;
    if (row.upload) {
      if (!sources?.has(row.upload) || !pool.byId.has(row.upload)) invalidPlan();
      id = "@task" + created++;
      operations.push({ op: "create", ref: id, parent, fields: { kind: "task", title: row.title } },
        { op: "relate", from: row.upload, to: id, relation: "supports" });
    } else {
      if (!incoming.delete(id)) invalidPlan();
      if (!pool.membership.has(id)) {
        // A task can itself be a branch. Keep it and any existing parent
        // in place, using the same link as "Assign topics".
        if (pool.byId.get(id).parent !== null || pool.parents.has(id)) operations.push({ op: "relate", from: id, to: parent, relation: "relates" });
        else moves.push({ id, parent });
      }
      filed++;
    }
    const folders = [...new Set(targets.map(target => folder(target.path)))];
    operations.push({ op: "file_task", id, folders });
  }
  if (moves.length) operations.push({ op: "move", entries: moves });
  if (!sources && operations.length > MAX_STEPS) throw new UserError("Bitte weniger Aufgaben auf einmal einsortieren.");
  if (!operations.length) return { revision, filed, created, createdTopics: 0, newTasks: [] };
  const { revision: after, undo_token, refs } = applyChanges(db, project, { expected_revision: revision, operations },
    { actor: sources ? "Projektassistent" : PERSON, review: !!sources });
  return { revision: after, undo_token, filed, created, createdTopics: branches.size,
    newTasks: Array.from({ length: created }, (_, n) => refs["@task" + n]) };
}
