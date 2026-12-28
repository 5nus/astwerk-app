// Change sets: several operations on one project as one step, tried out as a
// preview or stored so that the last one can be taken back.
import { randomUUID } from "node:crypto";
import { now } from "./database.mjs";
import { UserError, conflict, missing } from "./errors.mjs";
import { settleProject } from "./former-kinds.mjs";
import { versionContent } from "./history.mjs";
import { addItem, deleteItem, descendants, item as itemOf, items as itemsOf, link, links as linksOf, restoreItems, unlink, updateItem } from "./items.mjs";
import { mergeMetadata } from "./metadata.mjs";
import { project as projectOf, saveScratchpad, updateProject } from "./projects.mjs";
import { outline } from "./structure.mjs";
import { newest, sha, stateOf } from "./timeline.mjs";
import { changeTodos, todoList, todosOf } from "./todos.mjs";
import { quoted, text } from "./values.mjs";
import { hasWork } from "./work.mjs";
import { remapMentions } from "../shared/references.mjs";

function entryOf(db, project, id) {
  const entry = itemOf(db, id);
  if (entry.project !== project) throw missing(`Eintrag #${id} nicht gefunden`);
  return entry;
}
const relationOf = (db, project, id) => {
  const found = db.get("SELECT id FROM links WHERE id = ? AND project_id = ?", id, project);
  if (!found) throw missing("Verbindung nicht gefunden");
  return found;
};

/** What lies in the trash of a project: each batch by its topmost entries. */
export const deletedEntries = (db, project) => db.all(`SELECT i.id, i.parent_id AS parent, i.title, i.kind, i.deleted AS token,
  (SELECT count(*) FROM items other WHERE other.project_id = i.project_id AND other.deleted = i.deleted) AS count FROM items i
  WHERE i.project_id = ? AND i.deleted IS NOT NULL AND NOT EXISTS (SELECT 1 FROM items p WHERE p.id = i.parent_id AND p.deleted = i.deleted) ORDER BY i.id`, project);

// ── Taking a change set back ────────────────────────────────

/**
 * The state of a project before a change: the version that holds its content,
 * and what versions do not hold. Whole rows are only kept for entries the
 * version does not show as they are, such as those in the trash.
 */
function undoBase(db, project) {
  const { name, todos, scratchpad, rev } = db.get("SELECT name, todos, scratchpad, rev FROM projects WHERE id = ?", project), last = newest(db, project);
  // While the version belongs to this very revision, every live entry is as it says.
  const tracked = last.rev === rev && !db.touched(project).length;
  const meta = {}, rows = [];
  for (const row of db.all(`SELECT ${tracked ? "id, review, updated_at" : "*"} FROM items WHERE project_id = ? AND deleted IS NULL`, project)) {
    if (tracked || last.items.get(row.id)?.[0] === sha(JSON.stringify(stateOf(row)))) meta[row.id] = [row.review, row.updated_at];
    else rows.push(row);
  }
  rows.push(...db.all("SELECT * FROM items WHERE project_id = ? AND deleted IS NOT NULL", project));
  return { version: last.version, rest: { ...(name !== last.project.name && { name }), todos, scratchpad, meta, rows: rows.sort((a, b) => a.id - b.id), links: db.all("SELECT * FROM links WHERE project_id = ? ORDER BY id", project) } };
}

const STORED = ["id", "parent_id", "kind", "title", "body", "status", "origin", "url", "file", "file_name", "mime", "created_at", "position", "bibliography", "metadata", "review", "updated_at", "deleted", "certainty", "successor_id"];
const fromState = ({ parent, fileName, created, successor, ...state }, [review, updated_at]) => ({ ...state, parent_id: parent, file_name: fileName, created_at: created, successor_id: successor, review, updated_at, deleted: null });

/** Entries added since then go to the trash. */
function restoreBase(db, project, version, rest) {
  const base = versionContent(db, project, version, { verify: true }), removed = randomUUID();
  const rows = new Map(base.items.filter(({ state }) => rest.meta[state.id]).map(({ state }) => [state.id, fromState(state, rest.meta[state.id])]));
  for (const row of rest.rows) rows.set(row.id, row);
  // Only what differs is written, so that untouched entries keep their place in the timeline.
  for (const current of db.all("SELECT * FROM items WHERE project_id = ?", project)) {
    const row = rows.get(current.id);
    if (!row) db.run("UPDATE items SET deleted = ? WHERE id = ?", removed, current.id);
    else {
      const changed = STORED.filter((column) => (row[column] ?? null) !== current[column]);
      if (changed.length) db.run(`UPDATE items SET ${changed.map((column) => `${column} = ?`).join(", ")} WHERE id = ?`, ...changed.map((column) => row[column] ?? null), current.id);
    }
  }
  db.run("DELETE FROM links WHERE project_id = ?", project);
  for (const { id, from_id, to_id, relation, created_at } of rest.links)
    db.run("INSERT INTO links(id, project_id, from_id, to_id, relation, created_at) VALUES (?,?,?,?,?,?)", db.get("SELECT 1 FROM links WHERE id = ?", id) ? null : id, project, from_id, to_id, relation, created_at);
  db.run("UPDATE projects SET todos = coalesce(?, todos), name = ?, scratchpad = ? WHERE id = ?", rest.todos ?? null, rest.name ?? base.project.name, rest.scratchpad, project);
  // It may be from before the former kinds went.
  settleProject(db, project);
}

/** Runs `change` as one step on the revision the caller saw; the result names a token to take it back. */
export function changeProject(db, id, expected, change, { preview = false } = {}) {
  return db.write(() => {
    const { id: project, rev } = projectOf(db, id);
    if (expected !== undefined && expected !== rev) throw conflict("Projekt wurde geändert. Aktuelle Revision lesen und Änderung neu planen.", rev, { project });
    if (preview) return db.preview(() => ({ ...change(), preview: true, revision: rev }));
    const base = undoBase(db, project), result = change(), { rev: revision } = projectOf(db, project);
    if (revision === rev) return { ...result, revision };
    const token = randomUUID();
    db.change.projects.get(project).changeSet = true;
    db.run("INSERT OR REPLACE INTO history_undo(project_id, token, rev, version, rest) VALUES (?,?,?,?,?)", project, token, revision, base.version, JSON.stringify(base.rest));
    return { ...result, revision, undo_token: token };
  });
}
/** Ties change sets of several projects together, so that no half of them is taken back alone. */
export function groupUndo(db, root, related) {
  for (const { project, undo_token: token } of [root, ...related]) {
    const group = project === root.project ? { related } : { parent: root.undo_token };
    if (!db.run("UPDATE history_undo SET rest = json_set(rest, '$.group', json(?)) WHERE project_id = ? AND token = ?", JSON.stringify(group), project, token).changes) throw new UserError("Ungültige Auswahl", 409);
  }
}
export function undoChange(db, id, token, actor, group) {
  return db.write(() => {
    const { id: project, rev } = projectOf(db, id), undo = db.get("SELECT rev, version, rest FROM history_undo WHERE project_id = ? AND token = ?", project, token);
    if (!undo) throw missing("Dieser Änderungssatz ist nicht rückgängig zu machen");
    const rest = JSON.parse(undo.rest);
    if (JSON.stringify(rest.group) !== JSON.stringify(group)) throw new UserError("Ungültige Auswahl", 409);
    if (undo.rev !== rev) throw conflict("Neuere Änderungen würden überschrieben. Rückgängig verweigert.", rev, { project });
    restoreBase(db, project, undo.version, rest);
    db.run("DELETE FROM history_undo WHERE project_id = ?", project);
    db.touch(project, actor, "Änderungssatz rückgängig gemacht", null, { undone: token });
    return { revision: projectOf(db, project).rev, undone: true };
  });
}

// ── The operations ──────────────────────────────────────────

/** Moves entries as one step: an order that would pass through a loop is fine as long as the result has none. */
function moveEntries({ db, project, by, changes }, moves) {
  const parents = new Map(db.all("SELECT id, parent_id FROM items WHERE project_id = ? AND deleted IS NULL", project).map((row) => [row.id, row.parent_id])), moved = new Map();
  for (const { id, parent } of moves) {
    if (!parents.has(id) || (parent !== null && !parents.has(parent))) throw new UserError("Verschieben ist nur innerhalb des Projekts möglich.");
    if (moved.has(id)) throw new UserError(`Eintrag #${id} wurde mehrfach zum Verschieben angegeben.`);
    if (parents.get(id) !== parent) moved.set(id, parent);
    parents.set(id, parent);
  }
  const done = new Set();
  for (const id of moved.keys()) {
    const path = new Set();
    for (let node = id; node !== null && !done.has(node); node = parents.get(node)) {
      if (path.has(node)) throw new UserError("Der geplante Baum enthält eine Schleife.");
      path.add(node);
    }
    for (const node of path) done.add(node);
  }
  const before = new Map(Array.from(moved.keys(), (id) => [id, itemOf(db, id)]));
  for (const id of moved.keys()) db.run("UPDATE items SET parent_id = NULL, position = NULL WHERE id = ?", id);
  for (const [id, parent] of moved) {
    db.run("UPDATE items SET parent_id = ?, updated_at = ?, review = max(review, ?) WHERE id = ?", parent, now(), Number(by.review), id);
    db.touch(project, by.actor, `„${before.get(id).title}“ verschoben`, id);
    changes.updated.push({ before: before.get(id), after: itemOf(db, id) });
  }
  return { moved: [...moved.keys()] };
}

function sortEntries({ db, project, by }, parent, ids, topicsOnly) {
  if (parent !== null) entryOf(db, project, parent);
  const siblings = new Map(db.all("SELECT id, position, kind FROM items WHERE project_id = ? AND parent_id IS ? AND deleted IS NULL", project, parent).map((row) => [row.id, row]));
  if (ids.length !== siblings.size || new Set(ids).size !== ids.length || !ids.every((id) => siblings.has(id))) throw new UserError("Zum Sortieren alle Einträge derselben Ebene genau einmal angeben.");
  // Dragging a folder must not pin notes that still follow their update time; places they already have stay theirs.
  const stays = (row) => topicsOnly && row.kind !== "topic";
  const reserved = new Set([...siblings.values()].filter(stays).map((row) => row.position));
  let place = 0, changed = false;
  for (const row of ids.map((id) => siblings.get(id)).filter((each) => !stays(each))) {
    while (reserved.has(place)) place++;
    if (row.position !== place) { db.run("UPDATE items SET position = ? WHERE id = ?", place, row.id); changed = true; }
    place++;
  }
  if (changed) db.touch(project, by.actor, "Einträge sortiert", parent);
  return { ordered: ids };
}

function copyBranch({ db, project, by, changes }, source, id, parent, mode) {
  const root = entryOf(db, source, id), same = project === source;
  if (parent !== null) entryOf(db, project, parent);
  const below = Map.groupBy(itemsOf(db, source), (entry) => entry.parent), ids = new Map(), originals = [[root, parent]];
  for (const [entry, under] of originals) {
    const copy = addItem(db, project, { ...entry, parent: under }, { actor: by.actor, review: true });
    ids.set(entry.id, copy.id);
    changes.created.push({ ...copy, copied: true });
    if (entry !== root && entry.position !== undefined) db.run("UPDATE items SET position = ? WHERE id = ?", entry.position, copy.id);
    if (mode === "subtree") originals.push(...(below.get(entry.id) ?? []).map((child) => [child, copy.id]));
  }
  for (const [entry] of originals) {
    // Entry numbers hold across projects: what was left behind is still referred to, not lost.
    const body = text(remapMentions(entry.body, ids, true), "Text");
    if (body !== entry.body) db.run("UPDATE items SET body = ? WHERE id = ?", body, ids.get(entry.id));
  }
  let omitted = 0;
  for (const { from, to, relation } of linksOf(db, source)) {
    if (!ids.has(from) && !ids.has(to)) continue;
    if (same || (ids.has(from) && ids.has(to))) link(db, ids.get(from) ?? from, ids.get(to) ?? to, relation, { actor: by.actor, log: false });
    else omitted++;
  }
  return { id: ids.get(root.id), copied: Object.fromEntries(ids), omitted_external_links: omitted };
}

function mergeEntries(context, sourceId, targetId) {
  const { db, project, by, changes } = context, source = entryOf(db, project, sourceId), target = entryOf(db, project, targetId);
  if (source.id === target.id || descendants(db, source.id).includes(target.id)) throw new UserError("Das Ziel liegt im zu verschmelzenden Ast.");
  const isText = ({ kind }) => kind === "note" || kind === "document";
  if (source.kind !== target.kind && !(isText(source) && isText(target))) throw new UserError("Zusammenführen setzt kompatible Eintragsarten voraus.");
  if (source.status !== target.status) throw new UserError("Vor dem Zusammenführen den gewünschten Status festlegen.");
  // How far somebody got, and that they are at it right now, belongs to the task itself and would stay behind in the trash.
  if (source.kind === "task" && hasWork(db, source.id)) throw new UserError(hasWork(db, target.id)
    ? "Zu beiden Aufgaben ist ein Arbeitsstand gespeichert, und einer davon ginge beim Zusammenführen verloren. Verbinde sie stattdessen."
    : "Zu der Aufgabe, die aufgehen soll, ist ein Arbeitsstand gespeichert, der dabei verloren ginge. Führe die andere Aufgabe in diese zusammen.");
  const connected = linksOf(db, project).filter(({ from, to }) => from === source.id || to === source.id), touches = ({ from, to }) => from === target.id || to === target.id;
  const children = db.all("SELECT id FROM items WHERE parent_id = ? AND deleted IS NULL ORDER BY id", source.id);
  // Line endings and outer space alone are no second text.
  const plain = ({ body }) => body.replace(/\r\n/g, "\n").trim();
  const body = plain(source) && plain(source) !== plain(target) ? [target.body, `## ${source.title}\n\n${source.body}`].filter(Boolean).join("\n\n") : target.body;
  const literatureDiffers = Object.entries(source.bibliography ?? {}).some(([key, value]) => target.bibliography?.[key] !== undefined && JSON.stringify(target.bibliography[key]) !== JSON.stringify(value));
  const fields = mergeMetadata(target.metadata, source.metadata);
  updateItem(db, target.id, { body, url: target.url ?? source.url, bibliography: source.bibliography && { ...source.bibliography, ...target.bibliography }, metadata: fields.metadata }, by);
  const redirect = new Map([[source.id, target.id]]);
  for (const row of db.all("SELECT id, body FROM items WHERE project_id = ? AND deleted IS NULL AND id <> ? AND instr(body, ?)", project, source.id, `[[#${source.id}`)) {
    const next = remapMentions(row.body, redirect, true);
    if (next === row.body) continue;
    const before = itemOf(db, row.id), after = updateItem(db, row.id, { body: next }, by);
    if (row.id !== target.id) changes.updated.push({ before, after, copied: true });
  }
  if (!target.file && source.file) {
    db.run("UPDATE items SET file = ?, file_name = ?, mime = ?, review = max(review, ?), updated_at = ? WHERE id = ?", source.file, source.fileName, source.mime, Number(by.review), now(), target.id);
    db.touch(project, by.actor, "Anhang aus dem zusammengeführten Eintrag übernommen", target.id);
  }
  changes.updated.push({ before: target, after: itemOf(db, target.id), copied: true });
  moveEntries(context, children.map(({ id }) => ({ id, parent: target.id })));
  // A merged task stays in every folder either of the two was in.
  const { assignments } = todosOf(db, project), folders = [...new Set([...assignments[target.id] ?? [], ...assignments[source.id] ?? []])];
  if (source.kind === "task" && folders.length > (assignments[target.id]?.length ?? 0)) changeTodos(db, project, { op: "file_task", id: target.id, folders }, by.actor);
  // One entry has a single file and address. What the target cannot take stays as an entry below it. A link between the two says nothing any more once they are one.
  const both = (key) => source[key] && target[key] && source[key] !== target[key];
  let retained = null;
  if (literatureDiffers || fields.conflicting || both("file") || both("url")) {
    retained = addItem(db, project, { ...source, parent: target.id }, by);
    changes.created.push({ ...retained, copied: true });
  }
  for (const edge of connected) {
    if (touches(edge) && !retained) continue;
    const instead = touches(edge) ? retained.id : target.id;
    link(db, edge.from === source.id ? instead : edge.from, edge.to === source.id ? instead : edge.to, edge.relation, { actor: by.actor });
  }
  return { id: target.id, merged: source.id, retained: retained?.id ?? null, restore_token: deleteItem(db, source.id, by).token };
}

function removeAttachment({ db, project, by, changes }, id) {
  const before = entryOf(db, project, id);
  if (before.file) {
    db.run("UPDATE items SET file = NULL, file_name = NULL, mime = NULL, review = 1, updated_at = ? WHERE id = ?", now(), id);
    db.touch(project, by.actor, `Anhang von „${before.title}“ entfernt (${before.file.slice(0, 12)})`, id);
    changes.updated.push({ before, after: itemOf(db, id) });
  }
  return { id };
}

/** Only a topic parent or a "relates" link to a topic assigns a task.
 * Apply the complete selection inside the same guarded change as filing. */
function assignTask({ db, project, by, changes }, { id, topics, add_only }) {
  const task = entryOf(db, project, id);
  const invalid = () => { throw new UserError("Ungültige To-do-Änderung"); };
  if (task.kind !== "task" || typeof add_only !== "boolean" || !Array.isArray(topics) ||
      !topics.every(Number.isSafeInteger) || new Set(topics).size !== topics.length) invalid();
  for (const topic of topics) if (entryOf(db, project, topic).kind !== "topic") invalid();

  const wanted = new Set(topics), connected = new Set();
  if (task.parent !== null && entryOf(db, project, task.parent).kind === "topic") {
    if (!add_only && !wanted.has(task.parent))
      changes.updated.push({ before: task, after: updateItem(db, id, { parent: null }, by) });
    else connected.add(task.parent);
  }
  const peers = db.all(`SELECT l.id, i.id AS topic FROM links l
    JOIN items i ON i.id = CASE WHEN l.from_id = ? THEN l.to_id ELSE l.from_id END
    WHERE l.project_id = ? AND (l.from_id = ? OR l.to_id = ?) AND l.relation = 'relates'
      AND i.project_id = l.project_id AND i.deleted IS NULL AND i.kind = 'topic'`, id, project, id, id);
  for (const edge of peers) {
    if (!add_only && !wanted.has(edge.topic)) unlink(db, edge.id, by);
    else connected.add(edge.topic);
  }
  for (const topic of topics) if (!connected.has(topic)) link(db, id, topic, "relates", { actor: by.actor });
  return { id };
}

const NAMED = 10;
/** An AI application that dissolves a topic easily overlooks what still stands there, and nobody would hear of it. */
function stillThere(db, { title }, below, never) {
  const some = below.slice(0, NAMED).map((id) => `${quoted(itemOf(db, id).title)} (#${id})`).join(", "), more = below.length - NAMED;
  return `Unter ${quoted(title)} ${below.length === 1 ? "steht noch ein Eintrag" : `stehen noch ${below.length} Einträge`}: ${some}${more > 0 ? ` und ${more} weitere` : ""}. Verschiebe zuerst, was bleiben soll.${never ? "" : " Soll der ganze Ast in den Papierkorb, gib with_content=true an."}`;
}

function folderChange({ db, project, by, changes }, op) {
  if (op.op === "create_folder") (changes.folders ??= []).push(op.name);
  return changeTodos(db, project, op, by.actor);
}
const APPLY = {
  create({ db, project, by, changes }, { parent, fields }) {
    if (parent != null) entryOf(db, project, parent);
    const entry = addItem(db, project, { ...fields, parent, origin: by.actor }, by);
    changes.created.push(entry);
    return { id: entry.id };
  },
  edit({ db, project, by, changes }, { id, fields }) {
    const before = entryOf(db, project, id);
    changes.updated.push({ before, after: updateItem(db, id, fields, by) });
    return { id };
  },
  move: (context, { entries }) => moveEntries(context, entries),
  sort: (context, { parent, ids, topicsOnly }) => sortEntries(context, parent, ids, topicsOnly),
  copy(context, { from_project: from, id, parent, mode }) {
    const source = from === undefined ? context.project : context.readProject(from), result = copyBranch(context, source, id, parent, mode);
    context.recordSource?.(source, Object.keys(result.copied).map(Number));
    return result;
  },
  merge: (context, { id, into }) => mergeEntries(context, id, into),
  trash({ db, project, by, changes, careful }, { id, with_content: whole }) {
    const entry = entryOf(db, project, id), below = careful && !whole ? descendants(db, id) : [];
    if (below.length) throw new UserError(stillThere(db, entry, below, careful === "always"));
    (changes.gone ??= []).push(entry);
    return deleteItem(db, id, by);
  },
  restore({ db, project, by }, { token }) {
    if (!db.get("SELECT 1 FROM items WHERE project_id = ? AND deleted = ?", project, token)) throw missing("Nichts wiederherzustellen");
    return restoreItems(db, token, by);
  },
  relate({ db, project, by }, { id, from, to, relation }) {
    for (const end of [from, to]) entryOf(db, project, end);
    if (id !== undefined) unlink(db, relationOf(db, project, id).id, by);
    return link(db, from, to, relation, { actor: by.actor });
  },
  unlink({ db, project, by }, { id }) { unlink(db, relationOf(db, project, id).id, by); return { id }; },
  assign_task: assignTask,
  create_folder: folderChange, edit_folder: folderChange, remove_folder: folderChange, file_task: folderChange, add_to_folder: folderChange,
  scratchpad: ({ db, project, by }, op) => saveScratchpad(db, project, op, by),
  remove_attachment: (context, { id }) => removeAttachment(context, id),
  rename: ({ db, project, by }, { name }) => updateProject(db, project, { name }, by),
};

/**
 * Applies the operations of a request in order. `@name` stands for the entry
 * an earlier operation created under that `ref`. `changes` collects what was
 * created and updated; `readProject` checks another project to copy from.
 * `careful`: a topic goes to the trash with what is in it only if that is said,
 * and with "always" not at all.
 */
export function applyChanges(db, project, { expected_revision: expected, operations, preview }, { actor, review = true, changes = { created: [], updated: [] }, readProject, recordSource, careful = false, onPreview }) {
  const names = new Map(), context = { db, project, by: { actor, review }, changes, readProject, recordSource, careful };
  const resolve = (id) => {
    if (typeof id === "string" && !names.has(id)) throw new UserError(`Unbekannter Verweis ${id}. Vor der Verwendung anlegen.`);
    return names.get(id) ?? id;
  };
  const resolved = (op) => {
    const next = { ...op };
    for (const key of ["id", "parent", "into", "from", "to"]) if (key in op) next[key] = resolve(op[key]);
    if (op.op === "move") next.entries = op.entries.map((move) => ({ id: resolve(move.id), parent: resolve(move.parent) }));
    if (op.op === "sort" || op.op === "add_to_folder") next.ids = op.ids.map(resolve);
    return next;
  };
  return changeProject(db, project, expected, () => {
    const done = operations.map((op) => {
      if (op.ref && names.has(op.ref)) throw new UserError(`Verweis ${op.ref} wurde bereits verwendet.`);
      if (!Object.hasOwn(APPLY, op.op)) throw new UserError("Unbekannte Änderung");
      const result = APPLY[op.op](context, resolved(op));
      if (op.ref) names.set(op.ref, result.id);
      return { op: op.op, ...result };
    });
    // How the project would look can only be seen before a preview is rolled back.
    if (preview) {
      Object.assign(changes, { outline: outline(db, project), todos: todoList(db, project) });
      onPreview?.();
    }
    return { operations: done, refs: Object.fromEntries(names) };
  }, { preview });
}
