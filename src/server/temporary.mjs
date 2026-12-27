// The temporary workspace: prompts, drafts, files and scraps that are not
// knowledge (yet). It has its own table, so nothing here reaches the tree,
// search, history or export, and its own counter, so it never invalidates an
// undo. Every entry expires: readers leave expired ones out, the sweep deletes them.
import { readBlob, release, storeBytes } from "./blobs.mjs";
import { now } from "./database.mjs";
import { UserError, conflict, missing } from "./errors.mjs";
import { identify, isMarkdown } from "./file-types.mjs";
import { PERSON, addItem } from "./items.mjs";
import { MiB } from "./limits.mjs";
import { noteFields } from "./notes.mjs";
import { project as projectOf } from "./projects.mjs";
import { identifier, importedText, prefix, text, webUrl } from "./values.mjs";
import { KINDS } from "../shared/vocabulary.mjs";

export const DEFAULT_MINUTES = 7 * 24 * 60;
const MAX_MINUTES = 10 * 366 * 24 * 60, MINUTE = 60_000;
const STAMP = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2})(?:\.\d+)?)?(?:(Z)|([+-]\d{2}):?(\d{2}))?$/i;

/** The instant at which the clock in `timeZone` shows `local`, which is written as if it were UTC. */
function fromLocal(local, timeZone) {
  const format = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "medium" });
  const offset = (instant) => Date.parse(`${format.format(instant).replace(" ", "T")}Z`) - instant;
  return local - offset(local - offset(local));
}
/** The expiry as ISO time: minutes from now, or a date with time, read in `timeZone` unless it names an offset. */
export function resolveExpiry({ expiresAt, expiresInMinutes }, timeZone, from = Date.now()) {
  if (expiresAt !== undefined && expiresInMinutes !== undefined) throw new UserError("Entweder eine Dauer oder einen Zeitpunkt angeben.");
  let time;
  if (expiresAt === undefined) {
    const minutes = expiresInMinutes === undefined ? DEFAULT_MINUTES : expiresInMinutes;
    if (!Number.isSafeInteger(minutes) || minutes < 1) throw new UserError("Die Dauer muss mindestens eine Minute betragen.");
    time = from + minutes * MINUTE;
  } else {
    const [, day, clock, seconds = "00", utc, hours, rest] = STAMP.exec(text(expiresAt, "Löschzeitpunkt", 100).trim()) ?? [];
    const stated = `${day}T${clock}:${seconds}`, local = Date.parse(`${stated}Z`);
    // 31 April would silently become May; such a date is a mistake, not a wish.
    if (Number.isNaN(local) || new Date(local).toISOString().slice(0, 19) !== stated)
      throw new UserError("Löschzeitpunkt als Datum mit Uhrzeit angeben, z. B. 2026-05-12T14:53 oder 2026-05-12T14:53:00+02:00.");
    time = utc ? local : hours ? Date.parse(`${stated}${hours}:${rest}`) : fromLocal(local, timeZone);
  }
  if (!Number.isFinite(time)) throw new UserError("Ungültiger Löschzeitpunkt.");
  if (time <= from) throw new UserError("Der Löschzeitpunkt muss in der Zukunft liegen.");
  if (time > from + MAX_MINUTES * MINUTE) throw new UserError("Temporäre Inhalte lassen sich höchstens zehn Jahre aufbewahren.");
  return new Date(time).toISOString();
}

export const timeZoneOf = (db, project) => db.get("SELECT zone FROM journal_settings WHERE project_id = ?", project)?.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
export const temporaryRevision = (db, project) => db.get("SELECT temp_rev AS rev FROM projects WHERE id = ?", Number(project))?.rev ?? 0;
const toEntry = (row) => ({ id: row.id, revision: row.revision, title: row.title, body: row.body, url: row.url, file: row.file, fileName: row.file_name, mime: row.mime,
  origin: row.origin, created: row.created_at, updated: row.updated_at, expires: row.expires_at });

/** The entries of a project, the newest first. */
export function listTemporary(db, project) {
  const { id } = projectOf(db, project), at = now();
  return { revision: temporaryRevision(db, id), now: at, timeZone: timeZoneOf(db, id),
    items: db.all("SELECT * FROM temporary_items WHERE project_id = ? AND expires_at > ? ORDER BY created_at DESC, id DESC", id, at).map(toEntry) };
}
function live(db, project, id) {
  const row = db.get("SELECT * FROM temporary_items WHERE id = ? AND project_id = ? AND expires_at > ?", identifier(id), projectOf(db, project).id, now());
  if (!row) throw missing(`Temporärer Eintrag #${id} nicht gefunden oder abgelaufen.`);
  return row;
}
export const temporaryEntry = (db, project, id) => toEntry(live(db, project, id));

/** The entry in the state the caller read. */
function read(db, project, id, expected) {
  const row = live(db, project, id);
  if (expected !== row.revision) throw conflict("Der temporäre Eintrag wurde inzwischen geändert. Stand neu lesen.", row.revision, { project: row.project_id, temporary: row.id });
  return row;
}
const changed = (db, project) => db.run("UPDATE projects SET temp_rev = temp_rev + 1 WHERE id = ?", project);
function remove(db, row) {
  db.run("DELETE FROM temporary_items WHERE id = ?", row.id);
  release(db, row.file);
  changed(db, row.project_id);
}

/** Title, text, address and `file` ({ name, mime, bytes }) are optional, but one of them is needed. */
export function addTemporary(db, project, fields, { actor = PERSON, limit = Infinity } = {}) {
  return db.write(() => {
    const { id } = projectOf(db, project), body = text(fields.body ?? "", "Text"), url = webUrl(fields.url);
    let file = null, type = null, heading = null;
    if (fields.file) {
      const { bytes, name, mime } = fields.file;
      if (bytes.length > limit) throw new UserError(`Die Datei ist größer als ${Math.floor(limit / MiB)} MiB.`, 413);
      type = identify(bytes, { name, mime });
      file = storeBytes(db, bytes);
      heading = isMarkdown(type.name, type.mime) ? noteFields(new TextDecoder().decode(bytes.subarray(0, 64 * 1024)), type.name).title : type.name;
    }
    const line = body.split("\n").map((each) => each.replace(/^\s*(#+|[-*>]|\d+\.)\s*/, "").trim()).find(Boolean);
    const title = text(fields.title ?? "", "Titel", 500).trim() || heading || (line?.length > 80 ? `${prefix(line, 79)}…` : line) || (url && prefix(url, 500));
    if (!title) throw new UserError("Zum Ablegen braucht es Text, eine Adresse oder eine Datei.");
    const at = now();
    const { lastInsertRowid } = db.run(`INSERT INTO temporary_items(project_id, title, body, url, file, file_name, mime, origin, created_at, updated_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      id, title, body, url, file, type?.name ?? null, type?.mime ?? null, text(actor, "Herkunft", 200), at, at, resolveExpiry(fields, timeZoneOf(db, id)));
    changed(db, id);
    return toEntry(live(db, id, lastInsertRowid));
  });
}

export function updateTemporary(db, project, id, fields, expected) {
  return db.write(() => {
    const row = read(db, project, id, expected);
    const next = [
      fields.title === undefined ? row.title : text(fields.title, "Titel", 500).trim(),
      fields.body === undefined ? row.body : text(fields.body, "Text"),
      fields.url === undefined ? row.url : webUrl(fields.url),
      fields.expiresAt === undefined && fields.expiresInMinutes === undefined ? row.expires_at : resolveExpiry(fields, timeZoneOf(db, row.project_id)),
    ];
    if (!next[0]) throw new UserError("Titel fehlt");
    if ([row.title, row.body, row.url, row.expires_at].every((value, index) => value === next[index])) return toEntry(row);
    db.run("UPDATE temporary_items SET title = ?, body = ?, url = ?, expires_at = ?, updated_at = ?, revision = revision + 1 WHERE id = ?", ...next, now(), row.id);
    changed(db, row.project_id);
    return toEntry(live(db, row.project_id, row.id));
  });
}

export function deleteTemporary(db, project, id, expected) {
  return db.write(() => {
    db.change.frees = true;
    const row = read(db, project, id, expected);
    remove(db, row);
    return { id: row.id };
  });
}

/** Makes a lasting entry of it. Text files become editable documents, as an upload would. */
export function keepTemporary(db, project, id, { parent = "auto", kind, title }, expected, { actor = PERSON, review = false } = {}) {
  return db.write(() => {
    const row = read(db, project, id, expected);
    if (kind !== undefined && (!KINDS.includes(kind) || kind === "topic")) throw new UserError(`Unbekannte Art: ${kind}`);
    const fields = { title: text(title ?? "", "Titel", 500).trim() || row.title, body: row.body, url: row.url, parent, origin: row.origin };
    if (!row.file) fields.kind = row.url && !row.body ? "source" : "document";
    else if (isMarkdown(row.file_name, row.mime)) {
      const note = noteFields(importedText(readBlob(db, row)), row.file_name, fields.title);
      Object.assign(fields, { body: [row.body, note.body].filter(Boolean).join("\n\n"), url: row.url ?? note.url, kind: note.kind, status: note.status });
    } else Object.assign(fields, { file: row.file, fileName: row.file_name, mime: row.mime, kind: row.mime.startsWith("image/") ? "source" : "document" });
    if (kind !== undefined && kind !== fields.kind) Object.assign(fields, { kind, status: undefined });
    const entry = addItem(db, row.project_id, fields, { actor, log: false, review });
    remove(db, row);
    // Text imports join the personal note and file. Only the file can be
    // evidence for a new task. SQLite counts Unicode code points in substr.
    const skip = row.file && !fields.file && row.body ? Array.from(row.body).length + 2 : 0;
    db.touch(row.project_id, actor, `„${entry.title}“ aus dem temporären Bereich übernommen`, entry.id, { upload: !!row.file, skip });
    return entry;
  });
}

/** Deletes every expired entry with its file. Costs one read when there is none. */
export function sweepTemporary(db, at = now()) {
  if (!db.get("SELECT 1 FROM temporary_items WHERE expires_at <= ? LIMIT 1", at)) return 0;
  return db.write(() => {
    db.change.frees = true;
    const rows = db.all("SELECT id, project_id, file FROM temporary_items WHERE expires_at <= ?", at);
    for (const row of rows) remove(db, row);
    return rows.length;
  });
}
/** Sweeps while a server runs, so entries also go when nobody opens Astwerk. Returns how to stop. */
export function keepSwept(sweep, interval = MINUTE) {
  const timer = setInterval(() => { try { sweep(); } catch (error) { console.error(`Temporäre Inhalte: ${error.message}`); } }, interval);
  timer.unref();
  return () => clearInterval(timer);
}
