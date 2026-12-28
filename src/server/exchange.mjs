// A project as one document: `{ format: "astwerk", version: 1, … }` with its
// files as base64, and back as a new project.
import fs from "node:fs";
import path from "node:path";
import { board } from "./board.mjs";
import { blobSize, readBlob, storeBytes } from "./blobs.mjs";
import { now } from "./database.mjs";
import { UserError } from "./errors.mjs";
import { identify, nameForMime } from "./file-types.mjs";
import { CERTAINTY, keepNotes, settled } from "./former-kinds.mjs";
import { PERSON, addItem, link, separatePositions } from "./items.mjs";
import { IMPORT_LIMIT, JSON_LIMIT, MiB, alpha, checkEntries, checkFile, checkLinks, checkQuota } from "./limits.mjs";
import { createProject, project as projectOf, saveScratchpad, scratchpad } from "./projects.mjs";
import { sha } from "./timeline.mjs";
import { importTodos, legacyTodos } from "./todos.mjs";
import { isObject, text } from "./values.mjs";
import { remapMentions } from "../shared/references.mjs";

const PAD_LENGTH = 100_000, VISION_LENGTH = 16_000;
/** The type of a file as an import may name it. Applications read it, so it holds nothing else. */
const MIME = /^[\w.+-]+\/[\w.+-]+$/, UNKNOWN = "application/octet-stream";
export function visionText(value) {
  if (typeof value !== "string" || value.length > VISION_LENGTH || value.includes("\0") || !value.isWellFormed()) throw new UserError("Vision muss gültiger Text mit maximal 16000 Zeichen sein.");
  return value;
}

/** A project as a document, still without the contents of its files. */
export const projectData = (db, id) => db.read(() => {
  const { project, todos, ...content } = board(db, id), current = settled(content);
  // Only if on-disk conversion failed and new IDs are needed. Keep the
  // original records for the importer, which can allocate the extra notes.
  const { items, links } = current.notes?.length ? content : current;
  const { vision } = db.get("SELECT vision FROM projects WHERE id = ?", project.id), { body } = scratchpad(db, project.id);
  return { format: "astwerk", version: 1, exported: now(), project: { name: project.name, created: project.created, updated: project.updated, aiAccess: project.aiAccess, ...(project.archived && { archived: project.archived }), ...(vision && { vision }), ...(body && { scratchpad: body }) }, items, links, todos };
});

export function withAttachment(entry, read) {
  try { return read(); }
  catch (error) {
    if (![404, 500].includes(error.status) && error.code !== "ENOENT") throw error;
    throw new UserError(`Anhang „${entry.fileName ?? entry.title}“ von #${entry.id} fehlt oder ist beschädigt.`, 409);
  }
}

/** Bind a checked export to its workspace and project, including after a restore. */
export function exportVersion(db, id, expected) {
  const { rev } = projectOf(db, id);
  const version = sha(JSON.stringify([db.generation(), Number(id), rev]));
  if (expected && expected !== version) throw new UserError("Das Projekt hat sich geändert. Bitte den Export erneut starten.", 409);
  return version;
}
export function checkJsonSize(db, data, attachments = new Map(data.items.filter(entry => entry.file).map(entry => [entry.file, entry]))) {
  const size = attachments.keys().reduce((sum, file) => sum + 4 * Math.ceil(withAttachment(attachments.get(file), () => blobSize(db, file)) / 3), 0);
  if (alpha() && size > 16 * MiB) throw new UserError("Zu viele Anhänge für einen JSON-Export. Bitte Dateien einzeln abrufen.", 413);
  // Include indentation, UTF-8 bytes and digest keys as written by the board.
  const empty = { ...data, files: Object.fromEntries(attachments.keys().map((key) => [key, ""])) };
  if (size > JSON_LIMIT || size + Buffer.byteLength(JSON.stringify(empty, null, 1)) > JSON_LIMIT)
    throw new UserError("JSON-Export zu groß für den Import. Bitte den ZIP-Export verwenden.", 413);
}

/** `json`: the result has to fit into one text, so impossible sizes are refused before any file is read. */
export function exportProject(db, id, { json = false, expected } = {}) {
  if (expected) exportVersion(db, id, expected);
  const data = projectData(db, id), attachments = new Map(data.items.filter((entry) => entry.file).map((entry) => [entry.file, entry]));
  if (json || alpha()) checkJsonSize(db, data, attachments);
  return { ...data, files: Object.fromEntries(Array.from(attachments, ([file, entry]) => [file, withAttachment(entry, () => readBlob(db, entry)).toString("base64")])) };
}

/** The files of an export as sha → bytes. A function in place of the content is read when needed, so a large restore holds one at a time. */
export function filesOf(files) {
  const invalid = () => new UserError("Ungültige Dateidaten im Export.");
  if (files !== undefined && !isObject(files)) throw invalid();
  const read = (digest, content) => {
    if (typeof content !== "string" && !Buffer.isBuffer(content)) throw invalid();
    const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, "base64");
    if (typeof content === "string" && bytes.toString("base64") !== content) throw invalid();
    if (sha(bytes) !== digest) throw new UserError(`Datei ${digest.slice(0, 8)}… ist beschädigt`);
    return bytes;
  };
  return new Map(Object.entries(files ?? {}).map(([digest, content]) => {
    if (typeof content === "function") return [digest, () => read(digest, content())];
    const bytes = read(digest, content);
    return [digest, () => bytes];
  }));
}

/** A hosted account checks what an export may cost, and what its files really are. */
function checkHosted(data, files, notes = []) {
  checkEntries(data.items.length + notes.length);
  checkLinks(data.links.length + notes.length);
  const { files: contents, ...rest } = data;
  const size = Object.values(contents ?? {}).reduce((sum, file) => sum + (Buffer.isBuffer(file) ? file.length : Buffer.byteLength(String(file))), Buffer.byteLength(JSON.stringify(rest)) + (notes.length ? Buffer.byteLength(JSON.stringify(notes)) : 0));
  if (size > IMPORT_LIMIT) throw new UserError("Ein Projektimport darf höchstens 10 MiB groß sein.", 413);
  const types = new Map();
  for (const { file, fileName, mime } of data.items.filter((entry) => entry?.file != null && !types.has(entry.file))) {
    if (!files.has(file)) throw new UserError("Datei fehlt im Export.");
    if (types.has(file)) continue;
    const bytes = files.get(file)();
    checkFile(bytes.length);
    types.set(file, identify(bytes, { name: fileName, mime, stored: true }).mime);
  }
  if (types.size !== files.size) throw new UserError("Export enthält nicht zugeordnete Dateien.");
  return types;
}

function checkTree(entries) {
  const parents = new Map(entries.map((entry) => [entry.id, entry.parent ?? null])), done = new Set();
  for (const entry of entries) {
    if (entry.parent != null && !parents.has(entry.parent)) throw new UserError(`Übergeordneter Eintrag von „${entry.title}“ fehlt`);
    const path = new Set();
    for (let id = entry.id; id !== null && !done.has(id); id = parents.get(id)) {
      if (path.has(id)) throw new UserError("Export enthält eine zirkuläre Struktur");
      if (!parents.has(id)) break; // its own entry says so
      path.add(id);
    }
    for (const id of path) done.add(id);
  }
}

/** Resolve only text references across projects. Parents, tasks and links stay local. */
export function finishBatch(db, { ids, bodies }) {
  for (const [id, body] of bodies) {
    const mapped = text(remapMentions(body, ids), "Text");
    if (mapped !== body) db.run("UPDATE items SET body = ? WHERE id = ?", mapped, id);
  }
}

// Exact exports use canonical UTC timestamps. Imported content from an AI
// receives local timestamps regardless of any dates supplied by the caller.
const timestamp = value => typeof value === "string" && Date.parse(value) <= Date.now() && new Date(value).toISOString() === value;
function checkDates({ created, updated }) {
  if (created === undefined && updated === undefined) return;
  if (!timestamp(created) || !timestamp(updated) || Date.parse(created) > Date.parse(updated))
    throw new UserError("Ungültige Zeitangabe im Export.");
}
function restoreDates(db, table, id, { created, updated }) {
  if (created === undefined) return;
  db.run(`UPDATE ${table} SET created_at=?, updated_at=? WHERE id=?`, created, updated, id);
}

// Check each field that would otherwise be coerced or bound directly, before
// writing attachments. A malformed record must not become a different one.
function checkRecords(data, fromAI) {
  const invalid = () => new UserError("Ungültige Angaben im Projektexport.");
  if (data.project !== undefined && !isObject(data.project)) throw invalid();
  const given = data.project ?? {};
  if (given.name !== undefined) text(given.name, "Name", 200);
  if (given.scratchpad !== undefined) text(given.scratchpad, "Kritzelblock", PAD_LENGTH);
  if (given.archived != null && !timestamp(given.archived)) throw invalid();
  if (!fromAI) checkDates(given);
  for (const entry of data.items) {
    if (!isObject(entry)) throw invalid();
    text(entry.title, "Titel", 500);
    if (entry.body !== undefined) text(entry.body, "Text");
    if (entry.fileName != null) text(entry.fileName, "Dateiname", 300);
    if (entry.mime != null) text(entry.mime, "MIME", 200);
    if (entry.file != null && (typeof entry.file !== "string" || !/^[a-f0-9]{64}$/.test(entry.file))) throw invalid();
    if (entry.position != null && (!Number.isSafeInteger(entry.position) || entry.position < 0)) throw invalid();
    if (entry.certainty != null && !CERTAINTY.includes(entry.certainty)) throw invalid();
    if (entry.successor != null && (!Number.isSafeInteger(entry.successor) || entry.successor < 1)) throw invalid();
    if (entry.review !== undefined && typeof entry.review !== "boolean") throw invalid();
    if (!fromAI) checkDates(entry);
  }
}

/** The very same conversion for the archive preview, its receipt and the import. */
export function importContent(data, fromAI = false) {
  if (data?.format !== "astwerk" || data.version !== 1 || !Array.isArray(data.items) || !Array.isArray(data.links)) throw new UserError("Keine Astwerk-Exportdatei (Version 1)");
  checkRecords(data, fromAI);
  return settled(data);
}

export function importProject(db, data, { actor = PERSON, grant = null, fromAI = false, batch = null } = {}) {
  const { items, links, notes } = importContent(data, fromAI);
  data = { ...data, items, links };
  const files = filesOf(data.files), types = alpha() ? checkHosted(data, files, notes) : new Map(), given = data.project ?? {};
  const referenced = new Set(data.items.map((entry) => entry?.file).filter(Boolean));
  if (files.keys().some((key) => !referenced.has(key))) throw new UserError("Export enthält nicht zugeordnete Dateien.");
  const pad = text(given.scratchpad ?? "", "Kritzelblock", PAD_LENGTH), ids = new Map();
  return db.write(() => {
    // Files are written inside of the transaction, so deleting another project cannot remove them meanwhile.
    // Room for all of them is checked once; counting the folder for each would make imports quadratic.
    if (alpha()) checkQuota(db, { add: files.entries().reduce((sum, [digest, read]) => sum + (fs.existsSync(path.join(db.files, digest)) ? 0 : read().length), 0) });
    for (const read of files.values()) storeBytes(db, read(), { reserved: true });
    const { id: project } = createProject(db, text(given.name ?? "Import", "Name", 200), { actor, grant });
    // The exported access level describes the original project. It says
    // nothing about the owner's consent to apps on this computer.
    const access = given.aiAccess === undefined ? "none" : given.aiAccess;
    if (!["none", "read", "write"].includes(access)) throw new UserError("Unbekannte Berechtigung");
    db.run("UPDATE projects SET ai_access = 'none' WHERE id = ?", project);
    if (given.archived) db.run("UPDATE projects SET archived_at = ? WHERE id = ?", fromAI ? now() : given.archived, project);
    if (given.vision !== undefined) db.run("UPDATE projects SET vision = ? WHERE id = ?", visionText(given.vision), project);
    if (pad) saveScratchpad(db, project, { body: pad, previous: "" }, { actor });
    for (const entry of data.items) {
      if (!isObject(entry) || !Number.isSafeInteger(entry.id) || entry.id < 1 || ids.has(entry.id)) throw new UserError("Export enthält ungültige oder doppelte Eintrags-IDs");
      const { file } = entry;
      if (file != null && !files.has(file)) throw new UserError(data.fileRefs
        ? "Diese Datei verweist auf Anhänge im ZIP-Export. Bitte die ganze ZIP-Datei importieren." : `Datei zu „${entry.title}“ fehlt im Export`);
      const { title, body, kind, status, url, origin, review, bibliography, metadata, mime = null, fileName } = entry, type = types.get(file);
      const created = addItem(db, project, { title, body, kind, status, url, file, fileName: type ? nameForMime(fileName, type) : fileName, mime: type ?? (mime === null || MIME.test(mime) ? mime : UNKNOWN),
        bibliography, metadata, parent: null, origin: fromAI ? actor : origin ?? "Import" }, { actor, log: false, review: fromAI || !!review });
      if (!fromAI) restoreDates(db, "items", created.id, entry);
      ids.set(entry.id, created.id);
      if (batch) {
        if (batch.ids.has(entry.id)) throw new UserError("Export enthält ungültige oder doppelte Eintrags-IDs");
        batch.ids.set(entry.id, created.id);
        batch.bodies.push([created.id, text(body === undefined ? "" : body, "Text")]);
      }
    }
    checkTree(data.items);
    for (const { id, parent, position, body = "" } of data.items) {
      db.run("UPDATE items SET parent_id = ?, position = ?, body = ? WHERE id = ?", ids.get(parent) ?? null,
        Number.isSafeInteger(position) && position >= 0 ? position : null, batch ? body : text(remapMentions(text(body, "Text"), ids), "Text"), ids.get(id));
    }
    for (const edge of data.links) {
      if (!ids.has(edge?.from) || !ids.has(edge?.to)) throw new UserError("Verbindung verweist auf fehlenden Eintrag");
      link(db, ids.get(edge.from), ids.get(edge.to), edge.relation, { actor, log: false });
    }
    db.run("UPDATE projects SET todos = ? WHERE id = ?", JSON.stringify(importTodos(data.todos ?? legacyTodos(data.items), ids, data.items)), project);
    separatePositions(db, project);
    keepNotes(db, project, notes, id => ids.get(id));
    db.touch(project, actor, `${data.items.length + (notes?.length ?? 0)} Einträge importiert`);
    if (!fromAI) restoreDates(db, "projects", project, given);
    return projectOf(db, project);
  });
}
