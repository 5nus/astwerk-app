// Attachments, stored under the SHA-256 of their bytes. They are written inside
// the transaction that refers to them and removed again if it fails; a file
// nothing refers to any more goes after the commit, under a new write lock.
import { createHash, hash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { UserError, missing } from "./errors.mjs";
import { verify } from "./timeline.mjs";
import { alpha, checkFile, checkQuota, filesChanged } from "./limits.mjs";
import { rename } from "./rename.mjs";

const SHA = /^[a-f0-9]{64}$/, DAY = 86_400_000;
const PART = /^[a-f0-9]{64}\.\d+\.[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.tmp$/;
const ISOLATED = /^([a-f0-9]{64})\.(\d{13})\.[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const regular = info => info?.isFile() && info.nlink === 1;
export function requireFiles(files) {
  if (!stat(files)?.isDirectory()) throw new UserError("Ungültiger Eintrag im Dateiordner.", 409);
}

const digest = (bytes) => hash("sha256", bytes, "hex");
export function digestOf(file) {
  const sum = createHash("sha256"), buffer = Buffer.allocUnsafe(1024 * 1024), fd = fs.openSync(file, "r");
  try { for (let size; (size = fs.readSync(fd, buffer)) > 0;) sum.update(buffer.subarray(0, size)); } finally { fs.closeSync(fd); }
  return sum.digest("hex");
}
const remove = (file) => {
  try { fs.unlinkSync(file); return 1; } catch (error) {
    if (error.code !== "ENOENT") console.error(error.message);
    return 0;
  }
};

export function storeBytes(db, bytes, { reserved = false } = {}) {
  checkFile(bytes.length);
  const sha = digest(bytes), target = path.join(db.files, sha);
  requireFiles(db.files);
  const old = stat(target);
  if (old && !old.isFile()) throw new UserError("Ungültiger Eintrag im Dateiordner.", 409);
  const size = old?.size;
  if (size === bytes.length && digestOf(target) === sha) return sha;
  if (!reserved) checkQuota(db, { add: Math.max(0, bytes.length - (size ?? 0)) });
  // A damaged copy is replaced, never written into: a backup may hold a hard link to it.
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, bytes, { flag: "wx", mode: 0o600, flush: true });
    rename(temporary, target);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
  filesChanged(db.files);
  if (size === undefined) db.change.stored.push(sha);
  try {
    const fd = fs.openSync(db.files, "r");
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  } catch { /* Some platforms cannot flush a folder. */ }
  return sha;
}

export function blobPath(db, sha) {
  const file = path.join(db.files, String(sha));
  if (!/^[a-f0-9]{64}$/.test(sha)) throw missing("Ungültige Datei");
  requireFiles(db.files);
  if (!stat(file)?.isFile()) throw missing("Datei nicht gefunden");
  return file;
}
export const blobSize = (db, sha) => fs.statSync(blobPath(db, sha)).size;

/** The bytes of an entry's attachment, checked against their hash. */
export function readBlob(db, { id, file }) {
  if (!file) throw missing(`Eintrag #${id} hat keinen Dateianhang.`);
  const target = blobPath(db, file);
  if (alpha()) checkFile(fs.statSync(target).size);
  const bytes = fs.readFileSync(target);
  if (digest(bytes) !== file) throw new UserError(`Der Dateianhang ${id ? `von #${id} ` : ""}ist beschädigt (Prüfsumme stimmt nicht).`, 500, "INTERNAL_ERROR");
  return bytes;
}

/** Asks for a file to be removed after the commit, if nothing refers to it by then. `report.files` counts it. */
export const release = (db, sha, report = { files: 0 }) => { if (SHA.test(sha)) db.change.garbage.push([sha, report]); };

const inUse = (db, sha) => db.get(`SELECT EXISTS(SELECT 1 FROM items WHERE file = ?1) OR EXISTS(SELECT 1 FROM temporary_items WHERE file = ?1)
  OR EXISTS(SELECT 1 FROM history_log WHERE instr(summary, '(' || substr(?1, 1, 12) || ')')) OR EXISTS(SELECT 1 FROM history_objects WHERE json_extract(json, '$.file') = ?1) AS used`, sha).used;

function managed(files) {
  try { return stat(files)?.isDirectory(); } catch { return false; }
}

export function discardStored(db, { stored }) {
  if (!stored.length || !managed(db.files)) return;
  for (const sha of stored) remove(path.join(db.files, sha));
  filesChanged(db.files);
}
export function collectGarbage(db, { garbage }) {
  if (!garbage.length || !managed(db.files)) return;
  try {
    db.write(() => {
      db.change.frees = true;
      for (const [sha, report] of garbage) if (!inUse(db, sha)) report.files += remove(path.join(db.files, sha));
      filesChanged(db.files);
    });
  } catch (error) { console.error(error.message); }
}

/** Older logs mention only a prefix, so protect every possible match. */
export function attachmentReferences(sql, names) {
  const refs = new Map(sql.prepare(`SELECT file, max(name) AS name FROM (
    SELECT file, coalesce(file_name, title) AS name FROM items
    UNION ALL SELECT file, coalesce(file_name, title) FROM temporary_items
    UNION ALL SELECT json_extract(json, '$.file'), json_extract(json, '$.title') FROM history_objects
    ) WHERE file IS NOT NULL GROUP BY file`).all().map(row => [row.file, row.name]));
  if (!names.length) return refs;
  const prefixes = new Set();
  for (const { summary } of sql.prepare("SELECT summary FROM history_log WHERE summary LIKE '%(____________)%'").iterate())
    for (const match of summary.matchAll(/\(([a-f0-9]{12})\)/g)) prefixes.add(match[1]);
  for (const name of names) if (prefixes.has(name.slice(0, 12)) && !refs.has(name)) refs.set(name, name);
  return refs;
}

/**
 * Crash recovery. First rule out live references and hash the few candidates
 * without holding a lock. Check the names and references again under the
 * writer lock. After a restore only files in the verified safety copy qualify.
 */
export function sweepFiles(sql, dir, { at = Date.now(), saved } = {}) {
  if (sql.isTransaction || alpha()) return;
  const files = path.join(dir, "files"), isolated = path.join(dir, "orphaned-attachments");
  if (!stat(files)?.isDirectory()) return;
  let names = saved ?? fs.readdirSync(files);
  const old = saved ? [] : (stat(isolated)?.isDirectory() ? fs.readdirSync(isolated) : []);
  if (!names.length && !old.length) return;
  const revision = () => sql.prepare("PRAGMA data_version").get().data_version;
  const start = revision();
  // Usually every file is a current attachment. Avoid parsing the whole
  // history on each startup in that case, especially for stdio clients.
  const active = new Set(sql.prepare("SELECT file FROM items WHERE file IS NOT NULL UNION SELECT file FROM temporary_items WHERE file IS NOT NULL").all().map(row => row.file));
  names = names.filter(name => !active.has(name));
  if (!names.length && !old.length) return;
  const pending = [], refs = attachmentReferences(sql, names);
  const consider = (file, sha, discard) => {
    const info = stat(file);
    if (!regular(info) || (!saved && at - info.mtimeMs < DAY)) return;
    const digest = digestOf(file);
    if (!sha || digest === sha) pending.push({ file, sha: digest, info, discard });
  };
  for (const name of names) {
    if (SHA.test(name) && !refs.has(name)) consider(path.join(files, name), name, !!saved);
    else if (!saved && PART.test(name)) consider(path.join(files, name), null, false);
  }
  for (const name of old) {
    const match = ISOLATED.exec(name);
    if (match && at - Number(match[2]) >= 30 * DAY) consider(path.join(isolated, name), match[1], true);
  }
  if (!pending.length) return;
  // Do not discard a possible last copy based on a damaged history.
  const source = { all: (query, ...values) => sql.prepare(query).iterate(...values) };
  if (sql.prepare("PRAGMA quick_check(1)").get().quick_check !== "ok" ||
      sql.prepare("SELECT id FROM projects").all().some(({ id }) => verify(source, id).length)) return;
  const timeout = sql.prepare("PRAGMA busy_timeout").get().timeout;
  try {
    sql.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
    // If any writer committed during the scan, leave it for the next run.
    if (revision() !== start) return;
    const current = attachmentReferences(sql, pending.map(entry => entry.sha));
    for (const { file, sha, info, discard } of pending) {
      if (current.has(sha) || !stat(path.dirname(file))?.isDirectory()) continue;
      const check = stat(file);
      if (!regular(check) || info.dev !== check.dev || info.ino !== check.ino || info.ctimeMs !== check.ctimeMs || info.size !== check.size) continue;
      if (discard) remove(file);
      else {
        if (!stat(isolated)) fs.mkdirSync(isolated, { mode: 0o700 });
        if (!stat(isolated).isDirectory()) continue;
        rename(file, path.join(isolated, `${sha}.${at}.${randomUUID()}`));
      }
    }
    filesChanged(files);
  } catch (error) {
    if ((error.errcode & 255) !== 5) throw error;
  } finally {
    if (sql.isTransaction) sql.exec("ROLLBACK");
    sql.exec(`PRAGMA busy_timeout = ${timeout}`);
  }
}
