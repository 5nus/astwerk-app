// Projects: their life from creation over archive and trash to deletion, and
// what belongs to them as a whole.
import fs from "node:fs";
import { release } from "./blobs.mjs";
import { now } from "./database.mjs";
import { UserError, conflict, missing } from "./errors.mjs";
import { PERSON, addItem } from "./items.mjs";
import { applyProjectTemplate } from "./templates.mjs";
import { identifier, name as checkName, oneOf, text } from "./values.mjs";
import { branches } from "../shared/tree.mjs";
import { byPosition } from "../shared/vocabulary.mjs";

const PAD_LENGTH = 100_000;
// A new project with a structure is content, so it is written in the language of whoever asked.
const STARTER = {
  de: ["Ziele & Anforderungen", "Recherche & Quellen", "Entscheidungen", "Umsetzung", "Offene Fragen"],
  en: ["Goals & requirements", "Research & sources", "Decisions", "Implementation", "Open questions"],
};
const count = (what) => `(SELECT count(*) FROM items i WHERE i.project_id = p.id AND i.deleted IS NULL${what && ` AND ${what}`})`;

export const projects = (db, { remoteKeys = false } = {}) => db.all(`SELECT p.id, p.name, p.updated_at AS updated, p.rev, p.ai_access AS aiAccess, p.archived_at AS archived,
  ${remoteKeys ? "p.remote_key AS remoteKey," : ""} ${count("")} AS items, ${count("i.kind = 'task' AND i.status IS NOT 'done'")} AS openTasks, ${count("i.review = 1")} AS review,
  (SELECT max(version) FROM history_versions h WHERE h.project_id = p.id) AS versions FROM projects p WHERE p.trashed_at IS NULL ORDER BY p.name COLLATE NOCASE`);
export const trashedProjects = (db, { remoteKeys = false } = {}) => db.all(`SELECT p.id, p.name, p.rev, p.ai_access AS aiAccess, p.trashed_at AS trashed, p.archived_at AS archived,
  ${remoteKeys ? "p.remote_key AS remoteKey," : ""} ${count("")} AS items, ${count("i.file IS NOT NULL")} AS files FROM projects p WHERE p.trashed_at IS NOT NULL ORDER BY p.trashed_at DESC`);

/** A project in use, archived or not; with `trashed` one in the trash instead. */
export function project(db, id, { trashed = false } = {}) {
  id = identifier(id, "Ungültige Projekt-ID.");
  const found = db.get(`SELECT id, name, rev, ai_access AS aiAccess, created_at AS created, updated_at AS updated, trashed_at AS trashed, archived_at AS archived
    FROM projects WHERE id = ? AND (trashed_at IS NOT NULL) = ?`, id, Number(trashed));
  if (!found) throw missing(trashed ? "Projekt ist nicht im Papierkorb" : "Projekt nicht gefunden");
  if (found.id === db.welcome?.project) found.setup = JSON.parse(db.welcome.setup);
  return found;
}

/** Compare within the write transaction, after checking any saved reply. */
export function checkRevision(db, id, expected, options) {
  const { rev } = project(db, id, options);
  if (expected !== rev) throw conflict("Das Projekt wurde inzwischen geändert. Prüfe den neuen Stand.", rev, { project: Number(id) });
}

/** Runs a change against the state the person saw. */
export function onRevision(db, id, expected, fn, options) {
  return db.write(() => {
    checkRevision(db, id, expected, options);
    return fn();
  });
}

/** `grant` names the remote connection that created it and may see it from then on. */
export function createProject(db, name, { template = false, topicsFrom = null, templateId = null, review = false, lang = "de", actor = PERSON, grant = null } = {}) {
  name = checkName(name);
  return db.write(() => {
    const at = now();
    const id = Number(db.run(`INSERT INTO projects(id, name, created_at, updated_at, remote_key) VALUES
      ((SELECT max(floor, coalesce((SELECT max(id) FROM projects), 0)) + 1 FROM id_floor WHERE kind = 'projects'),?,?,?, lower(hex(randomblob(16))))`, name, at, at).lastInsertRowid);
    db.run("INSERT INTO journal_settings VALUES (?,?)", id, Intl.DateTimeFormat().resolvedOptions().timeZone);
    db.run("INSERT INTO project_reviews VALUES (?,?)", id, '{"areas":{"demand":true}}');
    db.touch(id, actor, `Projekt „${name}“ angelegt`);
    if (grant) db.run("INSERT INTO project_grants VALUES (?,?,?)", id, text(grant, "Verbindung", 300), at);
    if (template) for (const title of STARTER[lang]) addItem(db, id, { title, kind: "topic", parent: null }, { actor, log: false });
    if (topicsFrom !== null) copyTopics(db, topicsFrom, id, actor);
    if (templateId !== null) applyProjectTemplate(db, id, templateId, { actor, review });
    return project(db, id);
  });
}

/** The structure of another project: its topics in their order, without texts. */
function copyTopics(db, from, to, actor) {
  const rows = db.all("SELECT id, parent_id AS parent, kind, title, position FROM items WHERE project_id = ? AND deleted IS NULL", project(db, from).id);
  const byId = new Map(rows.map((row) => [row.id, row]));
  // A topic below something else moves up to the next topic.
  const above = ({ parent }) => { let row = byId.get(parent); while (row && row.kind !== "topic") row = byId.get(row.parent); return row?.id ?? null; };
  const below = Map.groupBy(rows.filter((row) => row.kind === "topic").sort(byPosition), above);
  const copies = new Map([[null, null]]);
  for (const { entry: topic, parent } of branches(below)) {
    const { id } = addItem(db, to, { title: topic.title, kind: "topic", parent: copies.get(parent) }, { actor, log: false });
    if (topic.position !== null) db.run("UPDATE items SET position = ? WHERE id = ?", topic.position, id);
    copies.set(topic.id, id);
  }
}

const ACCESS = { none: "gesperrt", read: "nur lesen", write: "lesen und ergänzen" };
export function updateProject(db, id, { name, aiAccess }, { actor = PERSON } = {}) {
  return db.write(() => {
    const { id: own } = project(db, id);
    if (name !== undefined) {
      name = checkName(name);
      db.run("UPDATE projects SET name = ? WHERE id = ?", name, own);
      db.touch(own, actor, `Projekt umbenannt in „${name}“`);
    }
    if (aiAccess !== undefined) {
      if (typeof aiAccess !== "string" || !Object.hasOwn(ACCESS, aiAccess)) throw new UserError("Unbekannte Berechtigung");
      db.run("UPDATE projects SET ai_access = ? WHERE id = ?", aiAccess, own);
      db.touch(own, actor, `KI-Zugriff: ${ACCESS[aiAccess]}`);
    }
    return project(db, own);
  });
}

/** An archived project stays readable and searchable; AI applications may no longer write to it. */
export function setArchived(db, id, archived, { actor = PERSON } = {}) {
  return db.write(() => {
    const { id: own, name, archived: already } = project(db, id);
    if (!!already !== archived) {
      db.run("UPDATE projects SET archived_at = ? WHERE id = ?", archived ? now() : null, own);
      db.touch(own, actor, `Projekt „${name}“ ${archived ? "archiviert" : "aus dem Archiv geholt"}`);
    }
    return project(db, own);
  });
}

export function trashProject(db, id, { actor = PERSON } = {}) {
  return db.write(() => {
    const { id: own, name } = project(db, id);
    db.change.frees = true;
    db.touch(own, actor, `Projekt „${name}“ in den Papierkorb gelegt`);
    db.run("UPDATE projects SET trashed_at = ? WHERE id = ?", now(), own);
    return { id: own, name };
  });
}
export function restoreProject(db, id, { actor = PERSON } = {}) {
  return db.write(() => {
    const { id: own, name } = project(db, id, { trashed: true });
    db.run("UPDATE projects SET trashed_at = NULL WHERE id = ?", own);
    db.touch(own, actor, `Projekt „${name}“ aus dem Papierkorb wiederhergestellt`);
    return project(db, own);
  });
}

/** Deletes a project in the trash for good, with the files nothing else uses. */
export function purgeProject(db, id) {
  return db.write(() => {
    const { id: own } = project(db, id, { trashed: true });
    const files = new Set(db.all(`SELECT file FROM items WHERE project_id = ?1 AND file IS NOT NULL
      UNION SELECT file FROM temporary_items WHERE project_id = ?1 AND file IS NOT NULL`, own).map((row) => row.file));
    // Of a replaced attachment only the activity log knows, by the first digits of its name.
    const replaced = new Set(db.all("SELECT summary FROM history_log WHERE project_id = ? AND summary LIKE 'Anhang von %'", own)
      .flatMap(({ summary }) => [...summary.matchAll(/\(([a-f0-9]{12})\)/g)].map((match) => match[1])));
    if (replaced.size) for (const name of fs.readdirSync(db.files)) if (name.length === 64 && replaced.has(name.slice(0, 12))) files.add(name);
    const saved = db.get("SELECT layout FROM workspace_layout WHERE id = 1");
    if (saved) {
      const others = (keys) => keys.filter((key) => key !== `p-${own}`);
      const { root, folders, ...rest } = JSON.parse(saved.layout);
      const layout = JSON.stringify({ ...rest, root: others(root), folders: folders.map((folder) => ({ ...folder, children: others(folder.children) })) });
      if (layout !== saved.layout) db.run("UPDATE workspace_layout SET layout = ?, rev = rev + 1 WHERE id = 1", layout);
    }
    // A repeated request must not bring deleted content back, so its receipt stays, emptied.
    db.run("UPDATE write_receipts SET result = 'null' WHERE EXISTS (SELECT 1 FROM json_each(targets, '$.projects') WHERE json_extract(value, '$[0]') = ?)", own);
    db.change.frees = true;
    // Schema 23 indexes (project_id, parent_id). SQLite checks parent_id
    // alone for each cascade. Upgrade existing folders on their first purge.
    db.run("CREATE INDEX IF NOT EXISTS items_by_parent ON items(parent_id)");
    // Flatten only inside the purge transaction to avoid recursive foreign-key cascades.
    db.run("UPDATE items SET parent_id = NULL WHERE project_id = ? AND parent_id IS NOT NULL", own);
    db.run("DELETE FROM projects WHERE id = ?", own);
    const report = { id: own, files: 0 };
    for (const sha of files) release(db, sha, report);
    return report;
  });
}

/** Projects a remote connection created itself. */
export const grantedProjects = (db, connection) => new Set(db.all("SELECT project_id AS id FROM project_grants WHERE connection = ?", String(connection)).map((row) => row.id));

export function scratchpad(db, id) {
  project(db, id);
  return { body: db.get("SELECT scratchpad AS body FROM projects WHERE id = ?", Number(id)).body };
}
export function saveScratchpad(db, id, fields, { actor = PERSON } = {}) {
  const body = text(fields?.body, "Kritzelblock", PAD_LENGTH), previous = text(fields?.previous, "Vorheriger Stand", PAD_LENGTH);
  return db.write(() => {
    const { id: own, rev } = project(db, id), current = scratchpad(db, own);
    if (current.body === body) return current;
    if (current.body !== previous) throw conflict("Der Kritzelblock wurde in einem anderen Fenster geändert. Kopiere deinen Text und öffne den Kritzelblock erneut.", rev, { project: own });
    db.run("UPDATE projects SET scratchpad = ? WHERE id = ?", body, own);
    db.touch(own, actor, "Kritzelblock bearbeitet");
    return { body };
  });
}
