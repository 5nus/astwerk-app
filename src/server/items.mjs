// Entries and the links between them. Every function takes the database first;
// `by` says who acts: { actor, review, log }. `review` marks what an AI
// application wrote until a person has looked at it.
import { randomUUID } from "node:crypto";
import { mergeBibliography } from "./bibliography.mjs";
import { guessKind, stripLabel, suggestParent } from "./classify.mjs";
import { now } from "./database.mjs";
import { UserError, conflict, missing } from "./errors.mjs";
import { describedFields } from "./descriptions.mjs";
import { kindNow } from "./former-kinds.mjs";
import { normalizeMetadata } from "./metadata.mjs";
import { project as projectOf } from "./projects.mjs";
import { identifier, isObject, oneOf, text, webUrl } from "./values.mjs";
import { endClaim, endDelegations, guardTask } from "./work.mjs";
import { taskTopics } from "../shared/task-topics.mjs";
import { KINDS, KIND_LABEL, RELATIONS, RELATION_LABEL, STATUS, byPosition, hasStatus, statusLabel } from "../shared/vocabulary.mjs";

export const PERSON = "Du";
const json = (value) => (value === null || value === undefined ? null : JSON.stringify(value));

export function toItem(row) {
  const item = { id: row.id, item_revision: row.item_revision, parent: row.parent_id, kind: row.kind, title: row.title, body: row.body, status: row.status,
    origin: row.origin, url: row.url, file: row.file, fileName: row.file_name, mime: row.mime, review: !!row.review, created: row.created_at, updated: row.updated_at };
  if (row.position !== null) item.position = row.position;
  if (row.bibliography !== null) item.bibliography = JSON.parse(row.bibliography);
  if (row.metadata !== null) item.metadata = JSON.parse(row.metadata);
  // Marks of an earlier version, as long as the project has not been brought up to date.
  if (row.certainty) item.certainty = row.certainty;
  if (row.successor_id) item.successor = row.successor_id;
  return item;
}

export function item(db, id) {
  id = identifier(id, "Die Eintrags-ID fehlt oder ist ungültig.");
  const row = db.get("SELECT i.* FROM items i JOIN projects p ON p.id = i.project_id AND p.trashed_at IS NULL WHERE i.id = ? AND i.deleted IS NULL", id);
  if (!row) throw missing(`Eintrag #${id} nicht gefunden`);
  return { ...toItem(row), project: row.project_id };
}
export const items = (db, project) => db.all("SELECT * FROM items WHERE project_id = ? AND deleted IS NULL ORDER BY id", project).map(toItem);
export const descendants = (db, id) => db.all(`WITH RECURSIVE below(id) AS (SELECT id FROM items WHERE parent_id = ? AND deleted IS NULL
  UNION SELECT i.id FROM items i JOIN below ON i.parent_id = below.id WHERE i.deleted IS NULL) SELECT id FROM below`, identifier(id)).map((row) => row.id);

/** null is the project level; anything else a live entry of the same project. */
function checkParent(db, project, parent) {
  if (parent === null || parent === undefined) return null;
  const above = item(db, parent);
  if (above.project !== project) throw new UserError("Übergeordneter Eintrag gehört zu einem anderen Projekt");
  return above.id;
}

/** The entries something can be filed under, with the words that describe them. */
export function topics(db, project) {
  const rows = db.all("SELECT id, parent_id, kind, title, substr(body, 1, 2000) AS body FROM items WHERE project_id = ? AND deleted IS NULL", project);
  const below = Map.groupBy(rows, (row) => row.parent_id);
  return rows.filter((row) => row.kind === "topic" || below.has(row.id))
    .map(({ id, title, body }) => ({ id, titleText: title, text: `${title} ${body} ${(below.get(id) ?? []).map((child) => child.title).join(" ")}` }));
}

/**
 * Adds one entry. Without a parent (or with "auto") it goes under the topic
 * that fits best. A new topic does not: descriptions sound alike, and nobody
 * expects a main topic to end up below another. links: [{ to, relation }] leaves the new entry, [{ from, relation }] reaches it.
 */
export function addItem(db, project, fields, { actor = PERSON, log = true, review = false, upload = false } = {}) {
  if (!isObject(fields)) throw new UserError("Ein Eintrag wird als Objekt angegeben.");
  const links = fields.links ?? [];
  if (!Array.isArray(links) || !links.every((link) => isObject(link) && (link.from ?? link.to) != null)) throw new UserError("links muss eine Liste mit from oder to sein.");
  return db.write(() => {
    const { id: owner } = projectOf(db, project);
    let title = text(fields.title ?? "", "Titel", 500).trim();
    const body = text(fields.body ?? "", "Text");
    const kind = oneOf(KINDS, kindNow(fields.kind, fields.status, body) ?? guessKind(title, body), "Unbekannte Art");
    if (!fields.kind) title = stripLabel(title);
    if (!title) throw new UserError("Titel fehlt");
    const placed = kind !== "topic" && (fields.parent === undefined || fields.parent === "auto") ? suggestParent({ title, body, kind }, topics(db, owner)) : null;
    const parent = placed?.id ?? (fields.parent === "auto" ? null : checkParent(db, owner, fields.parent));
    const status = hasStatus(kind) ? oneOf(STATUS, fields.status ?? "open", "Unbekannter Status") : null;
    const at = now();
    const id = Number(db.run(`INSERT INTO items(id, project_id, parent_id, kind, title, body, status, origin, url, file, file_name, mime, review, created_at, updated_at, bibliography, metadata)
      VALUES ((SELECT max(floor, coalesce((SELECT max(id) FROM items), 0)) + 1 FROM id_floor WHERE kind = 'items'),?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    owner, parent, kind, title, body, status, text(fields.origin ?? actor, "Herkunft", 200), webUrl(fields.url), fields.file ?? null, fields.fileName ?? null, fields.mime ?? null,
    Number(review || fields.review === true), at, at, json(mergeBibliography(null, fields.bibliography)), json(describedFields({ ...fields, kind, title, metadata: normalizeMetadata(fields.metadata) }, fields.description))).lastInsertRowid);
    for (const { from, to, relation = "relates" } of links) link(db, from ?? id, from ? id : to, relation, { actor, log: false });
    db.touch(owner, actor, log ? `${KIND_LABEL[kind]} „${title}“ hinzugefügt` : "", id, { upload });
    return { ...item(db, id), placedUnder: placed };
  });
}

/** Changes the fields `patch` names. `previous` holds what the editor saw; a field changed meanwhile is refused. */
export function updateItem(db, id, patch, { actor = PERSON, review = false, ownerCompletion = false } = {}) {
  return db.write(() => {
    const before = item(db, id);
    if (patch.previous !== undefined) for (const key of ["title", "body", "url", "parent", "status"]) {
      if (patch[key] !== undefined && patch.previous?.[key] !== before[key] && patch[key] !== before[key])
        throw conflict("Der Eintrag wurde inzwischen geändert. Vergleiche deinen Entwurf mit dem aktuellen Stand.", before.item_revision, { id: before.id, project: before.project });
    }
    const next = { ...before };
    // A draft may have edits to several independent fields. Identify a
    // rejected value explicitly so the editor never has to parse a message.
    let field = "title";
    try {
      if (patch.title !== undefined) next.title = text(patch.title, "Titel", 500).trim();
      if (!next.title) throw new UserError("Titel fehlt");
      field = "body";
      if (patch.body !== undefined) next.body = text(patch.body, "Text");
      field = "url";
      if (patch.url !== undefined) next.url = webUrl(patch.url);
    } catch (error) {
      if (patch.previous !== undefined && error instanceof UserError && error.status === 400) error.details = { field };
      throw error;
    }
    if (patch.kind !== undefined) next.kind = oneOf(KINDS, kindNow(patch.kind, patch.status ?? before.status, patch.body ?? before.body), "Unbekannte Art");
    next.status = !hasStatus(next.kind) ? null : patch.status !== undefined ? oneOf(STATUS, patch.status, "Unbekannter Status") : next.status ?? "open";
    if (ownerCompletion && before.kind === "task" && next.kind === "task" && before.status !== "done" && next.status === "done") endClaim(db, id, actor);
    else guardTask(db, before, next);
    const changes = [];
    if (patch.parent !== undefined && patch.parent !== before.parent) {
      next.parent = checkParent(db, before.project, patch.parent);
      if (next.parent !== null && [before.id, ...descendants(db, before.id)].includes(next.parent)) throw new UserError("Ein Eintrag kann nicht in sich selbst verschoben werden");
      next.position = undefined;
      changes.push("verschoben");
    }
    if (patch.bibliography !== undefined) next.bibliography = mergeBibliography(before.bibliography, patch.bibliography);
    if (patch.metadata !== undefined) next.metadata = normalizeMetadata(patch.metadata);
    if (patch.description !== undefined) next.metadata = describedFields(next, patch.description);
    const differs = (key) => json(next[key]) !== json(before[key]);
    if (["title", "body", "url"].some(differs)) changes.push("bearbeitet");
    if (differs("metadata")) changes.push("Angaben bearbeitet");
    if (differs("kind")) changes.push(`ist jetzt ${KIND_LABEL[next.kind]}`);
    if (differs("status") && next.status) changes.push(statusLabel(next));
    if (differs("bibliography")) changes.push("Angaben zur Quelle bearbeitet");
    if (!changes.length) return before;
    if (next.status === "done" && differs("status")) endDelegations(db, before.project, before.id);
    db.run("UPDATE items SET parent_id=?, kind=?, title=?, body=?, status=?, url=?, review=?, updated_at=?, position=?, bibliography=?, metadata=? WHERE id=?",
      next.parent, next.kind, next.title, next.body, next.status, next.url, Number(review || before.review), now(), next.position ?? null,
      json(next.bibliography), json(next.metadata), before.id);
    db.touch(before.project, actor, `„${next.title}“: ${changes.join(", ")}`, before.id);
    return item(db, before.id);
  });
}

/** A person has looked at what AI applications wrote: the entries named, or all of the project. */
export function accept(db, project, ids = null, { actor = PERSON } = {}) {
  return db.write(() => {
    const { id } = projectOf(db, project);
    const count = Number(db.run(`UPDATE items SET review = 0 WHERE project_id = ?1 AND review = 1
      AND CASE WHEN ?2 IS NULL THEN deleted IS NULL ELSE id IN (SELECT CAST(value AS INTEGER) FROM json_each(?2)) END`, id, json(ids)).changes);
    if (count) db.touch(id, actor, `${count} KI-${count === 1 ? "Änderung" : "Änderungen"} geprüft`);
    return count;
  });
}

/** Moves an entry with everything below it to the trash. The token brings all of it back. */
export function deleteItem(db, id, { actor = PERSON } = {}) {
  return db.write(() => {
    const entry = item(db, id), below = descendants(db, entry.id), token = randomUUID();
    db.run("UPDATE items SET deleted = ? WHERE id IN (SELECT value FROM json_each(?))", token, JSON.stringify([entry.id, ...below]));
    db.touch(entry.project, actor, `„${entry.title}“ gelöscht${below.length ? ` (mit ${below.length} Unterelementen)` : ""}`);
    return { token, count: below.length + 1 };
  });
}

export function restoreItems(db, token, { actor = PERSON } = {}) {
  return db.write(() => {
    const row = db.get("SELECT project_id, title FROM items WHERE deleted = ? ORDER BY id LIMIT 1", text(token, "Token", 100));
    if (!row) throw missing("Nichts wiederherzustellen");
    projectOf(db, row.project_id);
    if (db.get("SELECT 1 FROM items i JOIN items p ON p.id = i.parent_id WHERE i.deleted = ?1 AND p.deleted IS NOT NULL AND p.deleted <> ?1 LIMIT 1", token))
      throw new UserError("Zuerst den gelöschten übergeordneten Eintrag wiederherstellen", 409);
    db.run("UPDATE items SET deleted = NULL WHERE deleted = ?", token);
    separatePositions(db, row.project_id);
    db.touch(row.project_id, actor, `„${row.title}“ wiederhergestellt`);
    return { project: row.project_id };
  });
}

/** Entries that came back may share a place with another; only such levels are numbered anew. */
export function separatePositions(db, project) {
  for (const { parent_id } of db.all(`SELECT DISTINCT parent_id FROM items WHERE project_id = ? AND deleted IS NULL
    AND position IS NOT NULL GROUP BY parent_id, position HAVING count(*) > 1`, project))
    db.all("SELECT id, kind, position FROM items WHERE project_id = ? AND parent_id IS ? AND deleted IS NULL AND position IS NOT NULL", project, parent_id)
      .sort(byPosition).forEach(({ id }, place) => db.run("UPDATE items SET position = ? WHERE id = ?", place, id));
}

export const links = (db, project) => db.all(`SELECT l.id, l.from_id AS "from", l.to_id AS "to", l.relation FROM links l
  JOIN items a ON a.id = l.from_id AND a.deleted IS NULL JOIN items b ON b.id = l.to_id AND b.deleted IS NULL WHERE l.project_id = ? ORDER BY l.id`, project);

/** Where everything stands, by the rule the app follows: `byId`, `below` (entry → its children) and `topics` (task → all it belongs to). */
export function placesOf(db, project) {
  const rows = db.all("SELECT id, kind, parent_id AS parent, title FROM items WHERE project_id = ? AND deleted IS NULL", project), byId = new Map(rows.map((row) => [row.id, row]));
  const joined = db.all(`SELECT relation, from_id AS "from", to_id AS "to" FROM links WHERE project_id = ? AND relation = 'relates' ORDER BY id`, project);
  return { byId, below: Map.groupBy(rows, ({ parent }) => parent), topics: taskTopics(rows, joined) };
}

/** Connects two entries. A connection that already exists stays as it is and changes nothing. */
export function link(db, from, to, relation = "relates", { actor = PERSON, log = true } = {}) {
  oneOf(RELATIONS, relation, "Unbekannte Beziehung");
  return db.write(() => {
    const a = item(db, from), b = item(db, to);
    if (a.project !== b.project) throw new UserError("Verbindungen gibt es nur innerhalb eines Projekts");
    if (a.id === b.id) throw new UserError("Ein Eintrag kann nicht mit sich selbst verbunden werden");
    // UNION also terminates if an older project already contains cycles. Links never leave a project; asking for it here would read all of its links at every step.
    if (relation === "blocks" && db.get(`WITH RECURSIVE blocked(id) AS (
      SELECT ? UNION SELECT to_id FROM blocked JOIN links ON from_id = blocked.id AND relation = 'blocks'
    ) SELECT 1 FROM blocked WHERE id = ? LIMIT 1`, b.id, a.id))
      throw new UserError("Diese Abhängigkeit würde einen Kreis bilden.");
    const added = db.run("INSERT OR IGNORE INTO links(project_id, from_id, to_id, relation, created_at) VALUES (?,?,?,?,?)", a.project, a.id, b.id, relation, now()).changes;
    if (added) db.touch(a.project, actor, log ? `„${a.title}“ ${RELATION_LABEL[relation][0]} „${b.title}“` : "", a.id);
    return db.get('SELECT id, from_id AS "from", to_id AS "to", relation FROM links WHERE from_id = ? AND to_id = ? AND relation = ?', a.id, b.id, relation);
  });
}
export function unlink(db, id, { actor = PERSON } = {}) {
  return db.write(() => {
    const row = db.get("SELECT id, project_id FROM links WHERE id = ?", identifier(id));
    if (!row) throw missing("Verbindung nicht gefunden");
    db.run("DELETE FROM links WHERE id = ?", row.id);
    db.touch(row.project_id, actor, "Verbindung entfernt");
  });
}
