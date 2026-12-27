// What the person has read and knows. It is about them, not the project: it
// has a file of its own, makes no version and never reaches a chat app.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { databaseFile, now } from "./database.mjs";
import { UserError } from "./errors.mjs";
import { item as itemOf } from "./items.mjs";
import { project as projectOf } from "./projects.mjs";
import { sha } from "./timeline.mjs";
import { isObject } from "./values.mjs";
import { GRADES, cardsOf, schedule } from "../shared/learning.mjs";

export const LEARNING = "learning.db";
const FORMAT = 1, CARD = /^([1-9]\d{0,15})-[a-z0-9]{2,20}(?:\+{0,50}|\+(?:5[1-9]|[6-9]\d|[1-9]\d{2,5}))$/;
const SCHEMA = `
CREATE TABLE cards (project INTEGER NOT NULL, card TEXT NOT NULL, item INTEGER NOT NULL, ease REAL NOT NULL, days INTEGER NOT NULL,
  reps INTEGER NOT NULL, lapses INTEGER NOT NULL, due TEXT NOT NULL, last TEXT NOT NULL, PRIMARY KEY (project, card)) WITHOUT ROWID;
CREATE TABLE reads (project INTEGER NOT NULL, item INTEGER NOT NULL, at TEXT NOT NULL, PRIMARY KEY (project, item)) WITHOUT ROWID;
PRAGMA user_version = ${FORMAT};`;

/** Only a complete, supported learning database may be saved or installed. */
export function checkLearning(sql) {
  try {
    if (sql.prepare("PRAGMA user_version").get().user_version !== FORMAT ||
        sql.prepare("PRAGMA integrity_check(1)").get().integrity_check !== "ok" ||
        sql.prepare("SELECT 1 FROM sqlite_schema WHERE type IN ('trigger','view')").get()) throw new Error();
    sql.prepare("SELECT project, card, item, ease, days, reps, lapses, due, last FROM cards LIMIT 0").get();
    sql.prepare("SELECT project, item, at FROM reads LIMIT 0").get();
  } catch { throw new UserError("Der Lernstand ist beschädigt oder hat ein unbekanntes Format.", 409); }
}

/** Opens the file for one piece of work. Reading a missing one gives null and does not create it. */
function open(db, id, work, write = true) {
  const file = path.join(db.dir, LEARNING);
  if (!databaseFile(file)) {
    if (!write) return null;
    fs.closeSync(fs.openSync(file, "a", 0o600));
  }
  const sql = new DatabaseSync(file), version = () => sql.prepare("PRAGMA user_version").get().user_version;
  try {
    sql.exec("PRAGMA busy_timeout = 2000; PRAGMA journal_mode = WAL");
    if (version() > FORMAT) throw new UserError("Der Lernstand stammt aus einer neueren Astwerk-Version.", 409);
    sql.exec(write || !version() ? "BEGIN IMMEDIATE" : "BEGIN");
    if (!version()) sql.exec(SCHEMA);
    // SQLite permits text keys in the existing non-STRICT project column. Numeric
    // legacy rows can only be attributed before this workspace has been restored.
    const key = keyOf(db, id);
    let owner = key;
    for (const table of ["cards", "reads"]) {
      if (!sql.prepare(`SELECT 1 FROM ${table} WHERE project = ? LIMIT 1`).get(id)) continue;
      if (db.generation()) throw new UserError("Alter Lernstand kann nach Wiederherstellung nicht sicher zugeordnet werden.", 409);
      if (write) sql.prepare(`UPDATE ${table} SET project = ? WHERE project = ?`).run(key, id);
      else owner = id;
    }
    const result = work(sql, owner);
    sql.exec("COMMIT");
    return result;
  } catch (error) {
    if (sql.isTransaction) sql.exec("ROLLBACK");
    throw error;
  } finally { sql.close(); }
}

const changed = () => new UserError("Der Lernstand hat sich geändert. Bitte erneut prüfen.", 409, "REVISION_CONFLICT");
const columns = "ease, days, reps, lapses, due, last";
function progress(sql, owner) {
  return {
    cards: Object.fromEntries(sql.prepare(`SELECT card, ${columns} FROM cards WHERE project = ? ORDER BY card`).all(owner).map(({ card, ...state }) => [card, state])),
    read: Object.fromEntries(sql.prepare("SELECT item, at FROM reads WHERE project = ? ORDER BY item").all(owner).map(({ item, at }) => [item, at])),
  };
}
// Learning lives outside the project revision. A reset also depends on the
// workspace, entry selection and the personal progress visible at confirmation.
const stamp = (db, project, data) => sha(JSON.stringify([db.generation(), keyOf(db, project.id), project.rev, data]));
export function readLearning(db, id, { revision = false } = {}) {
  const project = projectOf(db, id), data = open(db, project.id, progress, false) ?? { cards: {}, read: {} };
  return revision ? { ...data, revision: stamp(db, project, data), project_revision: project.rev, generation: db.generation() } : data;
}
function own(db, project, id) {
  const item = itemOf(db, id);
  if (item.project !== project) throw new UserError("Der Eintrag gehört zu einem anderen Projekt.");
  return item.id;
}

export function gradeCard(db, id, { card, grade, previous, item_revision }) {
  const { id: project } = projectOf(db, id), entry = typeof card === "string" ? CARD.exec(card)?.[1] : null;
  if (!entry || !GRADES.includes(grade)) throw new UserError("Ungültige Bewertung");
  const item = own(db, project, entry), source = itemOf(db, item);
  if ((item_revision !== undefined && item_revision !== source.item_revision) || !cardsOf(source).cards.some(each => each.key === card)) throw changed();
  return open(db, project, (sql, owner) => {
    const current = sql.prepare(`SELECT ${columns} FROM cards WHERE project = ? AND card = ?`).get(owner, card) ?? null;
    if (previous !== undefined && (current ? !isObject(previous) || Object.keys(current).some(key => current[key] !== previous[key]) : previous !== null)) throw changed();
    const next = schedule(current, grade, now());
    sql.prepare("INSERT OR REPLACE INTO cards VALUES (?,?,?,?,?,?,?,?,?)").run(owner, card, item, next.ease, next.days, next.reps, next.lapses, next.due, next.last);
    return next;
  });
}
export function markRead(db, id, { item, read, previous }) {
  const { id: project } = projectOf(db, id), entry = own(db, project, item), at = read ? now() : null;
  if (typeof read !== "boolean") throw new UserError("Ungültige Angabe");
  return open(db, project, (sql, owner) => {
    if (previous !== undefined && previous !== (sql.prepare("SELECT at FROM reads WHERE project = ? AND item = ?").get(owner, entry)?.at ?? null)) throw changed();
    if (read) sql.prepare("INSERT OR REPLACE INTO reads VALUES (?,?,?)").run(owner, entry, at);
    else sql.prepare("DELETE FROM reads WHERE project = ? AND item = ?").run(owner, entry);
    return { item: entry, at };
  });
}
/** Starts over with a project, or with some of its entries. */
export function forgetLearning(db, id, request) {
  const project = projectOf(db, id), invalid = () => new UserError("Ungültige Auswahl");
  if (!isObject(request) || Object.keys(request).some(name => !["items", "all", "expected_progress"].includes(name))) throw invalid();
  const { items, all, expected_progress: expected } = request;
  if (typeof expected !== "string" || !/^[a-f0-9]{64}$/.test(expected)) throw invalid();
  if (all === true) {
    if (Object.hasOwn(request, "items")) throw invalid();
  } else {
    if (Object.hasOwn(request, "all") || !Array.isArray(items) || !items.length || items.length > 20_000 ||
        !items.every(item => Number.isSafeInteger(item) && item > 0) || new Set(items).size !== items.length) throw invalid();
    const count = db.get("SELECT count(*) AS n FROM items WHERE project_id = ? AND deleted IS NULL AND id IN (SELECT value FROM json_each(?))",
      project.id, JSON.stringify(items)).n;
    if (count !== items.length) throw invalid();
  }
  return open(db, project.id, (sql, owner) => {
    if (expected !== stamp(db, projectOf(db, id), progress(sql, owner))) throw changed();
    const remove = (table) => Number(sql.prepare(`DELETE FROM ${table} WHERE project = ?1 AND (?2 IS NULL OR item IN (SELECT value FROM json_each(?2)))`).run(owner, all ? null : JSON.stringify(items)).changes);
    return { cards: remove("cards"), read: remove("reads") };
  });
}

/** Names the project for its own copies; one imported with new numbers is another. */
function keyOf(db, project) {
  const { key } = db.get("SELECT remote_key AS key FROM projects WHERE id = ?", project);
  if (!key) throw new UserError("Lernstand ohne eindeutigen Projektschlüssel nicht verfügbar.", 409);
  return sha(`learning:${key}`);
}
export function exportLearning(db, id) {
  const { id: project, name } = projectOf(db, id);
  return { format: FORMAT, project: name, key: keyOf(db, project), saved: now(), ...readLearning(db, project) };
}

const instant = (value) => typeof value === "string" && value.length === 24 && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const counter = (value) => Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;
const validCard = (state, saved) => isObject(state) && Number.isFinite(state.ease) && state.ease >= 1.3 && state.ease <= 10_000 && [state.days, state.reps, state.lapses].every(counter) && state.days <= 365
  && instant(state.due) && instant(state.last) && Date.parse(state.due) - Date.parse(state.last) === state.days * 86_400_000 && state.last <= saved;

/** Takes over what is newer, for questions and entries the project still has. */
export function importLearning(db, id, data, { allowLegacy = false } = {}) {
  const { id: project, name } = projectOf(db, id), check = (valid) => { if (!valid) throw new UserError("Ungültige Lernstandsdatei."); };
  check(isObject(data) && isObject(data.cards) && isObject(data.read) && instant(data.saved) && Date.parse(data.saved) <= Date.now() + 5 * 60_000);
  // The first exports named only the project.
  const first = !Object.hasOwn(data, "format") && !Object.hasOwn(data, "key");
  if (first && allowLegacy !== true) throw new UserError("Lernstand ohne Projektschlüssel. Bitte die Zuordnung ausdrücklich bestätigen.", 409);
  if (first ? data.project !== name : data.format !== FORMAT || data.key !== keyOf(db, project)) throw new UserError("Der Lernstand gehört nicht zu diesem Projekt.");
  const cards = Object.entries(data.cards), reads = Object.entries(data.read), questions = new Map(), total = cards.length + reads.length;
  check(total <= 100_000);
  check(cards.every(([key, state]) => CARD.test(key) && validCard(state, data.saved)));
  check(reads.every(([key, at]) => /^[1-9]\d*$/.test(key) && Number.isSafeInteger(Number(key)) && instant(at) && at <= data.saved));
  const entry = (item) => db.get("SELECT id, kind, title, status, file, body FROM items WHERE project_id = ? AND id = ? AND deleted IS NULL", project, item);
  return open(db, project, (sql, owner) => {
    const card = sql.prepare(`INSERT INTO cards VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(project, card) DO UPDATE SET ease = excluded.ease, days = excluded.days, reps = excluded.reps,
      lapses = excluded.lapses, due = excluded.due, last = excluded.last WHERE excluded.last > cards.last`);
    const read = sql.prepare("INSERT INTO reads VALUES (?,?,?) ON CONFLICT(project, item) DO UPDATE SET at = excluded.at WHERE excluded.at > reads.at");
    let restored = 0;
    for (const [key, { ease, days, reps, lapses, due, last }] of cards) {
      const item = Number(CARD.exec(key)[1]);
      if (!questions.has(item)) { const found = entry(item); questions.set(item, new Set(found && cardsOf(found).cards.map((each) => each.key))); }
      if (questions.get(item).has(key)) restored += Number(card.run(owner, key, item, ease, days, reps, lapses, due, last).changes);
    }
    for (const [key, at] of reads) if (entry(Number(key))) restored += Number(read.run(owner, Number(key), at).changes);
    return { restored, skipped: total - restored };
  });
}
