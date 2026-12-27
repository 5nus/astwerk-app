// The person's own templates: the structure of a project (or, only when asked,
// its entries) and the text of a document. They belong to the account, so they
// outlast their source. An AI connection sees a template only while it may see
// the project it came from; `allowed(project)` decides that, without it the
// person asks and sees all.
import { now } from "./database.mjs";
import { UserError, conflict, missing } from "./errors.mjs";
import { addItem, item as itemOf, items as itemsOf, link, links as linksOf } from "./items.mjs";
import { fieldNames } from "./metadata.mjs";
import { project as projectOf } from "./projects.mjs";
import { importTodos, liveTodos } from "./todos.mjs";
import { withoutBasis } from "../shared/basis.mjs";
import { identifier, text } from "./values.mjs";
import { remapMentions } from "../shared/references.mjs";
import { branches } from "../shared/tree.mjs";
import { byPosition } from "../shared/vocabulary.mjs";

export const TEMPLATE_LIMITS = { templates: 100, name: 100, entries: 500, content: 1_000_000 };

function nameOf(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw new UserError("Name fehlt");
  if (name.length > TEMPLATE_LIMITS.name) throw new UserError(`Name ist länger als ${TEMPLATE_LIMITS.name} Zeichen`);
  return text(name, "Name", TEMPLATE_LIMITS.name);
}
const visible = (row, allowed) => !allowed || allowed(row.source_project);
/** Two of one kind with the same name could not be told apart. Only names this caller sees count: a refusal must not reveal another. */
function checkFree(db, kind, name, allowed, except = 0) {
  const lower = name.toLocaleLowerCase("de");
  if (db.all("SELECT name, source_project FROM templates WHERE kind = ? AND id <> ?", kind, except).some((row) => visible(row, allowed) && row.name.toLocaleLowerCase("de") === lower))
    throw new UserError(`Eine Vorlage „${name}“ gibt es bereits`, 409);
}
function describe(row) {
  const { entries, contents, metadata } = JSON.parse(row.content);
  const fields = entries ? entries.flatMap((entry) => entry.metadata ?? []) : metadata ?? [];
  return { id: row.id, kind: row.kind, name: row.name, revision: row.revision, project: row.source_project, ...(entries && { entries: entries.length, contents: !!contents }),
    fields: [...new Set(fields.map((field) => field.name))], created: row.created_at, updated: row.updated_at };
}
function rowOf(db, id) {
  id = identifier(id, "Ungültige Vorlagen-ID.");
  const row = db.get("SELECT * FROM templates WHERE id = ?", id);
  if (!row) throw missing("Vorlage nicht gefunden");
  return row;
}

export const listTemplates = (db, { kind, allowed } = {}) => db.all("SELECT * FROM templates ORDER BY name COLLATE NOCASE, id")
  .filter((row) => (!kind || row.kind === kind) && visible(row, allowed)).map(describe);
export function getTemplate(db, id, { kind, allowed } = {}) {
  const row = rowOf(db, id);
  // One of a hidden project answers like one that does not exist.
  if (!visible(row, allowed)) throw missing("Vorlage nicht gefunden");
  if (kind && row.kind !== kind) throw new UserError(kind === "project" ? "Keine Projektvorlage" : "Keine Dokumentvorlage");
  return { ...describe(row), content: JSON.parse(row.content) };
}

function insert(db, kind, name, project, content, allowed) {
  const json = JSON.stringify(content);
  if (json.length > TEMPLATE_LIMITS.content) throw new UserError("Die Vorlage ist zu groß. Ohne Inhalte oder aus einem kleineren Stand speichern.", 413);
  if (db.get("SELECT count(*) AS n FROM templates").n >= TEMPLATE_LIMITS.templates)
    throw new UserError(`Höchstens ${TEMPLATE_LIMITS.templates} eigene Vorlagen. Zuerst eine nicht mehr benötigte löschen.`);
  checkFree(db, kind, name, allowed);
  const at = now();
  return describe(rowOf(db, db.run("INSERT INTO templates(kind, name, source_project, content, created_at, updated_at) VALUES (?,?,?,?,?,?)", kind, name, project, json, at, at).lastInsertRowid));
}

/** Topics in their order with the names of their fields; with `contents` every entry with its text, but never attachments, review marks or assessments. */
export function saveProjectTemplate(db, { project, name, contents = false }, { allowed } = {}) {
  name = nameOf(name);
  return db.write(() => {
    const { id: source } = projectOf(db, project);
    const all = itemsOf(db, source), byId = new Map(all.map((entry) => [entry.id, entry]));
    const chosen = contents ? all : all.filter((entry) => entry.kind === "topic"), kept = new Set(chosen.map((entry) => entry.id));
    // A topic below an entry that stays behind moves up to the next one that comes along.
    const above = ({ parent }) => { while (parent !== null && !kept.has(parent)) parent = byId.get(parent)?.parent ?? null; return parent; };
    const below = Map.groupBy(chosen.sort(byPosition), above), entries = [];
    if (!chosen.length) throw new UserError("Das Projekt hat noch keine Themen, die eine Struktur bilden.");
    if (chosen.length > TEMPLATE_LIMITS.entries) throw new UserError(`Eine Vorlage fasst höchstens ${TEMPLATE_LIMITS.entries} Einträge`, 413);
    for (const { entry, parent } of branches(below)) {
      const { id, kind, title, position, body, url, bibliography, metadata } = entry, names = fieldNames(metadata);
      entries.push({ id, parent, kind, title, ...(position !== undefined && { position }),
        ...(contents ? { body, url, ...(bibliography && { bibliography }), ...(metadata && { metadata }) } : names && { metadata: names }) });
    }
    const { folders, assignments } = liveTodos(db, source);
    return insert(db, "project", name, source, { contents: !!contents, entries,
      links: contents ? linksOf(db, source).map(({ from, to, relation }) => ({ from, to, relation })) : [],
      todos: { folders, assignments: contents ? assignments : {} } }, allowed);
  });
}
/** A document's text to start from, and the names of its fields. What it rested on belongs to that one document. */
export function saveDocumentTemplate(db, { id, name }, { allowed } = {}) {
  name = nameOf(name);
  return db.write(() => {
    const entry = itemOf(db, id), metadata = fieldNames(entry.metadata);
    if (entry.kind !== "document") throw new UserError("Als Vorlage lässt sich nur ein Dokument sichern");
    return insert(db, "document", name, entry.project, { body: withoutBasis(entry.body), ...(metadata && { metadata }) }, allowed);
  });
}

function checked(db, id, expected) {
  const row = rowOf(db, id);
  if (expected !== row.revision) throw conflict("Die Vorlage wurde inzwischen geändert. Liste neu lesen.", row.revision);
  return row;
}
/** A repeated save may confirm the original, never a renamed or deleted copy. */
export const confirmedTemplate = (db, id, revision) => describe(checked(db, id, revision));
export function renameTemplate(db, id, name, expected, { allowed } = {}) {
  name = nameOf(name);
  return db.write(() => {
    const row = checked(db, id, expected);
    checkFree(db, row.kind, name, allowed, row.id);
    db.run("UPDATE templates SET name = ?, revision = revision + 1, updated_at = ? WHERE id = ?", name, now(), row.id);
    return describe(rowOf(db, row.id));
  });
}
export function deleteTemplate(db, id, expected) {
  return db.write(() => {
    const row = checked(db, id, expected);
    db.change.frees = true;
    db.run("DELETE FROM templates WHERE id = ?", row.id);
    return { id: row.id, deleted: true };
  });
}

/** The fields of a new entry from a document template; what the caller gives wins. */
export function fromDocumentTemplate(db, fields, id) {
  const { content } = getTemplate(db, id, { kind: "document" });
  return { ...fields, kind: fields.kind ?? "document", body: fields.body || content.body, metadata: fields.metadata ?? content.metadata };
}
/** Fills a new, empty project inside its creating transaction. Its tasks start over, filed where they were. */
export function applyProjectTemplate(db, project, id, { actor, review = false }) {
  const { entries, links, todos } = getTemplate(db, id, { kind: "project" }).content, ids = new Map();
  for (const { id: old, parent, position, ...fields } of entries) {
    const entry = addItem(db, project, { ...fields, parent: parent === null ? null : ids.get(parent), origin: actor }, { actor, log: false, review });
    if (position !== undefined) db.run("UPDATE items SET position = ? WHERE id = ?", position, entry.id);
    ids.set(old, entry.id);
  }
  for (const { id: old, body = "" } of entries) {
    const next = text(remapMentions(body, ids, true), "Text");
    if (next !== body) db.run("UPDATE items SET body = ? WHERE id = ?", next, ids.get(old));
  }
  for (const { from, to, relation } of links) if (ids.has(from) && ids.has(to)) link(db, ids.get(from), ids.get(to), relation, { actor, log: false });
  const assignments = Object.fromEntries(Object.entries(todos.assignments).filter(([task]) => ids.has(Number(task))));
  db.run("UPDATE projects SET todos = ? WHERE id = ?", JSON.stringify(importTodos({ folders: todos.folders, assignments }, ids, entries)), project);
  db.touch(project, actor, "Projekt aus einer Vorlage angelegt");
}
