// Backups of a data folder. Each is a folder with the database, the attachments
// and a manifest of their checksums. It is prepared under another name and
// renamed when everything in it has been read back, so it is complete or not
// there. Runs beside the server (backup-worker.mjs) or from the command line.
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, backup } from "node:sqlite";
import { checkLearning, LEARNING } from "./learning.mjs";
import { verify } from "./timeline.mjs";
import { attachmentReferences, digestOf, requireFiles } from "./blobs.mjs";
import { SCHEMA_VERSION, databaseFile, refuseReleased } from "./database.mjs";
import { UserError } from "./errors.mjs";
import { rename } from "./rename.mjs";

export const DATABASE = "astwerk.db";
const MANIFEST = "manifest.json", SETTINGS = "backup-settings.json", SERIES = ".astwerk-backup-series";
const SHA = /^[a-f0-9]{64}$/, ID = /^[a-z0-9][a-z0-9-]{0,100}$/i, DAY = 86_400_000;
/** How the folder of a backup begins. */
const NAMES = { daily: "taeglich", manual: "manuell", "before-restore": "vor-wiederherstellung", "before-update": "vor-update" };
const UPDATES_KEPT = 3;

export const isFile = (file) => !!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile();
export function open(file, options = {}) {
  const db = new DatabaseSync(file, options);
  db.exec("PRAGMA busy_timeout = 5000");
  return db;
}
/** Makes sure that a file, or the names in a folder, are on the disk. */
export function flush(target, folder = false) {
  let fd;
  // Windows flushes only what is open for writing, and some platforms no folders at all.
  try { fs.fsyncSync(fd = fs.openSync(target, folder ? "r" : "r+")); } catch (error) { if (!folder) throw error; } finally { if (fd !== undefined) fs.closeSync(fd); }
}
function replaceFile(file, text) {
  const next = `${file}.${randomUUID()}.neu`;
  try {
    fs.writeFileSync(next, text, { mode: 0o600, flag: "wx", flush: true });
    rename(next, file);
  } catch (error) {
    if (error.code !== "EEXIST") fs.rmSync(next, { force: true });
    throw error;
  }
}

// ── Where backups lie ───────────────────────────────────────

/** Even a text-only folder without a first backup must be recognizable
 * after losing its database. Never replace a series another process created. */
export function markWorkspace(dir) {
  const file = path.join(dir, SERIES);
  if (fs.lstatSync(file, { throwIfNoEntry: false })) return;
  try { fs.writeFileSync(file, randomUUID(), { flag: "wx", mode: 0o600, flush: true }); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
}

/** Marks the backups of one data folder, as several may share a place. */
function seriesOf(dir) {
  const file = path.join(dir, SERIES);
  markWorkspace(dir);
  if (!isFile(file)) throw new UserError("Unbekannte Astwerk-Sicherungsreihe.");
  const series = fs.readFileSync(file, "utf8").trim();
  if (!/^[a-f0-9-]{36}$/.test(series)) throw new UserError("Unbekannte Astwerk-Sicherungsreihe.");
  return series;
}
/** A chosen folder carries a mark: the empty place of an unplugged disk is not taken for it. */
const markOf = (root, dir) => path.join(root, `.astwerk-backup-target-${seriesOf(dir)}`);

function validMark(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  return stat?.isFile() && stat.nlink === 1 && stat.size === 0;
}

/** `reachable`: rather the folder inside the data folder than none. */
export function backupRoot(dir, { reachable = false } = {}) {
  const settings = path.join(dir, SETTINGS), own = path.join(dir, "backups");
  if (!fs.lstatSync(settings, { throwIfNoEntry: false }))
    return path.resolve((!["test", "eval"].includes(process.env.ASTWERK_ENV) && process.env.ASTWERK_BACKUP_DIR) || own);
  let root;
  try {
    if (isFile(settings)) ({ root } = JSON.parse(fs.readFileSync(settings, "utf8")));
    if (typeof root !== "string" || !path.isAbsolute(root) || root.includes("\0")) throw new Error();
  } catch { throw new UserError("Die Angabe zum Sicherungsordner ist beschädigt. Wähle den Ordner neu."); }
  try {
    if (fs.realpathSync(root) === root && validMark(markOf(root, dir))) return root;
  } catch (error) { if (error instanceof UserError) throw error; }
  if (reachable) return own;
  throw new UserError(`Der gewählte Sicherungsordner ist nicht verfügbar: ${root}`, 503);
}

export function changeRoot(dir, wanted) {
  if (typeof wanted !== "string" || wanted.length > 4096 || !path.isAbsolute(wanted) || wanted.includes("\0")) throw new UserError("Gib einen absoluten Pfad zum Sicherungsordner an.");
  const data = fs.realpathSync(dir), files = path.join(data, "files");
  const check = (root) => {
    const relative = path.relative(files, root);
    if (!path.relative(data, root) || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep)))
      throw new UserError("Wähle einen eigenen Sicherungsordner außerhalb der Astwerk-Anhänge.");
    return root;
  };
  try {
    // Resolve the nearest existing parent before creating even the first missing folder.
    const absolute = check(path.resolve(wanted));
    let parent = absolute;
    while (!fs.lstatSync(parent, { throwIfNoEntry: false }) && parent !== path.dirname(parent)) parent = path.dirname(parent);
    const resolved = check(path.join(fs.realpathSync(parent), path.relative(parent, absolute)));
    fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
    const root = check(fs.realpathSync(resolved)), marker = markOf(root, dir);
    fs.rmdirSync(fs.mkdtempSync(path.join(root, ".astwerk-write-test-")));
    try { fs.writeFileSync(marker, "", { mode: 0o600, flag: "wx", flush: true }); }
    catch (error) { if (error.code !== "EEXIST" || !validMark(marker)) throw error; }
    replaceFile(path.join(dir, SETTINGS), `${JSON.stringify({ root })}\n`);
  } catch (error) { throw error instanceof UserError ? error : new UserError(`Der Sicherungsordner ist nicht beschreibbar: ${error.message}`); }
}

// ── What is there ───────────────────────────────────────────

/** An incomplete copy is kept for recovery, but cannot count as a successful backup. */
export function requireComplete({ path: folder, manifest }) {
  if (manifest.historyDamage?.length) throw new UserError(`Historie von Projekt #${manifest.historyDamage[0]} beschädigt. Bitte Sicherung prüfen.`, 409);
  if (manifest.damaged?.length) throw new UserError(`Unvollständige Sicherung in ${folder}. Fehlende Dateien: ${manifest.damaged.map(({ name }) => name).join(", ")}`, 409);
}

const isEntry = (entry) => typeof entry?.sha256 === "string" && SHA.test(entry?.sha256) && Number.isSafeInteger(entry.bytes) && entry.bytes >= 0;
/** The manifest of the backup in `folder`: { kind, createdAt, series, schema, database, files, damaged? }. */
export function readManifest(folder) {
  const file = path.join(folder, MANIFEST);
  let manifest = null;
  try { if (isFile(file)) manifest = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* reported below */ }
  if (typeof manifest?.createdAt !== "string" || typeof manifest.kind !== "string" || !Object.hasOwn(NAMES, manifest.kind) ||
    typeof manifest.series !== "string" || (manifest.damaged !== undefined && (!Array.isArray(manifest.damaged) ||
      !manifest.damaged.every((entry) => typeof entry?.name === "string" && typeof entry.sha256 === "string" && SHA.test(entry.sha256)))) ||
    (manifest.historyDamage !== undefined && (!Array.isArray(manifest.historyDamage) || !manifest.historyDamage.every(Number.isSafeInteger))) ||
    manifest?.format !== "astwerk-backup" || manifest.version !== 1 || !Number.isSafeInteger(manifest.schema) || !isEntry(manifest.database) ||
    (manifest.learning !== undefined && !isEntry(manifest.learning)) || !Array.isArray(manifest.files) || !manifest.files.every(isEntry) ||
    new Set(manifest.files.map(({ sha256 }) => sha256)).size !== manifest.files.length || !/^\d{4}-\d\d-\d\dT/.test(manifest.createdAt) || Number.isNaN(Date.parse(manifest.createdAt)))
    throw new UserError("Ungültiges Astwerk-Sicherungsmanifest.");
  return manifest;
}
/** What a person agreed to in the preview is this state of the backup. */
export const fingerprint = (manifest) => createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
export function locate(dir, id) {
  const folder = typeof id === "string" && ID.test(id) ? path.join(backupRoot(dir), id) : null;
  if (!folder || !fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new UserError("Unbekannte Sicherung.");
  return folder;
}

/** All backups in a folder, the newest first. Anything else in there, also a broken backup, is left out. */
function catalog(root, skipped) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && ID.test(entry.name)).flatMap(({ name: id }) => {
    const folder = path.join(root, id);
    try {
      if (isFile(path.join(folder, DATABASE))) return { ...readManifest(folder), id };
      if (isFile(path.join(folder, MANIFEST))) skipped?.push(id);
    } catch { skipped?.push(id); }
    return [];
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Recovery hints never create a series or suggest another workspace on a shared disk. */
export function recoveryInfo(dir) {
  const local = path.join(dir, "backups");
  if (!isFile(path.join(dir, SERIES))) return { root: local };
  try {
    const series = seriesOf(dir), root = backupRoot(dir);
    const latest = catalog(root).find(copy => copy.series === series && verifiedBackup(path.join(root, copy.id), copy));
    if (latest) {
      const { id, ...manifest } = latest;
      return { root, copy: { folder: path.join(root, id), confirmation: fingerprint(manifest), createdAt: manifest.createdAt } };
    }
    return { root };
  } catch { return { root: local }; }
}
export function recoverySource(dir) {
  const { root, copy } = recoveryInfo(dir);
  return copy?.folder ?? root;
}

const dayOf = (createdAt) => createdAt.slice(0, 10), dailyName = (day, series) => `${NAMES.daily}-${day}-${series}`;
function mondayOf(day) {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return dayOf(date.toISOString());
}
const PERIODS = [["daily", 7, (day) => day], ["weekly", 4, mondayOf], ["monthly", 6, (day) => day.slice(0, 7)]];
/** Which daily backups stay and as what: the newest of the last 7 days, 4 weeks and 6 months that have one. `backups` come newest first. */
export function retention(backups) {
  const seen = PERIODS.map(() => new Set()), plan = new Map();
  for (const { id, createdAt } of backups) {
    const periods = PERIODS.filter(([, most, key], i) => { const period = key(dayOf(createdAt)); return seen[i].size < most && !seen[i].has(period) && seen[i].add(period); });
    if (periods.length) plan.set(id, periods.map(([name]) => name));
  }
  return plan;
}
/** The daily backups of a series, unless someone gave them another name. */
const dailyOf = (backups, series) => backups.filter((entry) => entry.kind === "daily" && entry.series === series && entry.id === dailyName(dayOf(entry.createdAt), series));

const complete = entry => !entry.damaged?.length && !entry.historyDamage?.length;

export function listBackups(dir) {
  const root = backupRoot(dir), skipped = [], series = seriesOf(dir), backups = catalog(root, skipped);
  // The manifest describes creation time. Before advertising a latest
  // backup, check it on disk. Older choices are checked on preview.
  for (const entry of backups) {
    if (entry.series !== series || !complete(entry)) continue;
    try {
      const losses = backupLosses(path.join(root, entry.id), entry);
      if (!losses.length) break;
      entry.damaged = losses;
    } catch { entry.damaged = [{ name: DATABASE }]; }
  }
  const own = backups.filter(entry => entry.series === series && complete(entry));
  const plan = retention(dailyOf(own, series));
  return { root, latest: own[0]?.createdAt ?? null, ...(skipped.length && { skipped }),
    backups: backups.map(({ id, kind, createdAt, schema, files, series: source, damaged = [], historyDamage = [] }) =>
      ({ id, kind, createdAt, schema, differentSource: source !== series, files: files.length, periods: plan.get(id) ?? [],
        damaged: [...damaged.map(({ name }) => name), ...historyDamage.map(id => `Historie #${id}`)] })) };
}

/** Never remove an added document or an unrelated subdirectory. A crashed
 * SQLite backup can have a journal and a staging directory can have pins. */
function generatedFiles(folder, staging = false, expected) {
  let manifest, names;
  if (!staging) {
    try { manifest = readManifest(folder); } catch {
      // An interrupted retirement may have removed the manifest already.
      // Only empty directories are safe to finish in that case.
      return !expected && fs.readdirSync(folder, { withFileTypes: true }).every(entry =>
        entry.name === "files" && entry.isDirectory() && !fs.readdirSync(path.join(folder, entry.name)).length);
    }
    if (expected && fingerprint(manifest) !== fingerprint(expected)) return false;
    names = new Set(manifest.files.map(entry => entry.sha256));
  }
  return fs.readdirSync(folder, { withFileTypes: true }).every(entry => {
    if (entry.isDirectory() && entry.name === "files")
      return fs.readdirSync(path.join(folder, entry.name), { withFileTypes: true }).every(file => file.isFile() && (staging ? SHA.test(file.name) : names.has(file.name)));
    return entry.isFile() && ([DATABASE, MANIFEST].includes(entry.name) || (entry.name === LEARNING && (staging || manifest.learning)) ||
      (staging && (SHA.test(entry.name) || /^(astwerk|learning)\.db-(journal|wal|shm)$/.test(entry.name))));
  });
}

/** Only backups this Astwerk made by itself and only what the plan no longer needs. */
function prune(root, series, createdAt, kind) {
  // A manual or safety copy does not replace a daily or pre-update copy.
  if (kind !== "daily" && kind !== "before-update") return;
  const backups = catalog(root).filter(complete);
  const candidates = kind === "daily" ? dailyOf(backups, series) : backups.filter(entry => entry.kind === "before-update" && entry.series === series &&
    entry.id.slice(0, -8) === `${NAMES["before-update"]}-${entry.createdAt.replace(/[:.]/g, "-")}-` && /-[0-9a-f]{8}$/.test(entry.id));
  // With the clock behind, even the copy we just made may appear obsolete.
  if (candidates[0]?.createdAt > createdAt) return;
  const obsolete = copies => {
    if (kind === "before-update") return copies.slice(UPDATES_KEPT);
    const plan = retention(copies);
    return copies.filter(entry => !plan.has(entry.id));
  };
  // Read back replacements only when a deletion is due. Neither count
  // nor retire a copy whose contents have changed since it was written.
  if (!obsolete(candidates).length) return;
  const verified = candidates.filter(entry => verifiedBackup(path.join(root, entry.id), entry));
  for (const { id, ...manifest } of obsolete(verified)) try {
    const folder = path.join(root, id);
    if (!generatedFiles(folder, false, manifest)) continue;
    // Half of a backup must never look like one.
    const retired = path.join(root, `.astwerk-retired-${series}-${randomUUID()}`);
    rename(folder, retired);
    if (generatedFiles(retired, false, manifest)) fs.rmSync(retired, { recursive: true, force: true });
  } catch (error) { if (error.code !== "ENOENT") console.error(`Astwerk konnte eine alte Sicherung nicht entfernen: ${error.message}`); }
}

export function backupStage(dir, root, kind) {
  return fs.mkdtempSync(path.join(root, `.astwerk-${kind}-${seriesOf(dir)}-`));
}

/** A prefix alone does not establish ownership on a shared disk. Leave
 * unmarked legacy folders alone, even when they look like abandoned work. */
function sweep(folder, series) {
  const stage = new RegExp(`^\\.astwerk-(?:backup|backup-pins|live-restore)-${series}-[a-zA-Z0-9]{6}$`);
  const retired = new RegExp(`^\\.astwerk-retired-${series}-[a-f0-9-]{36}$`);
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isDirectory() || !(stage.test(entry.name) || retired.test(entry.name))) continue;
    const left = path.join(folder, entry.name);
    try {
      if (Date.now() - fs.lstatSync(left).mtimeMs > DAY && generatedFiles(left, stage.test(entry.name))) fs.rmSync(left, { recursive: true, force: true });
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
}

// ── Reading and checking ────────────────────────────────────

export function requireReadable(schema) {
  if (schema > SCHEMA_VERSION) throw new UserError("Diese Sicherung stammt aus einer neueren Astwerk-Version.");
  if (schema < SCHEMA_VERSION) throw new UserError(`Diese Sicherung hat ein älteres Format (Schema ${schema}). Diese Version von Astwerk liest nur Schema ${SCHEMA_VERSION}.`);
}

/** Checks a copied database. Returns the attachments that entries, their history and the temporary area refer to: [{ file, name }]. */
export function inspect(file, { onHistoryDamage, names = [] } = {}) {
  let db;
  try {
    db = open(file, { readOnly: true });
    if (db.prepare("PRAGMA integrity_check(1)").get().integrity_check !== "ok" || db.prepare("PRAGMA foreign_key_check").get()) throw new Error("damaged");
    requireReadable(db.prepare("PRAGMA user_version").get().user_version);
    const source = { all: (sql, ...args) => db.prepare(sql).iterate(...args) };
    for (const { id } of db.prepare("SELECT id FROM projects").all()) {
      if (!verify(source, id).length) continue;
      if (!onHistoryDamage) throw new UserError(`Historie von Projekt #${id} beschädigt. Bitte Sicherung prüfen.`, 409);
      onHistoryDamage(id);
    }
    return Array.from(attachmentReferences(db, names), ([file, name]) => ({ file, name }));
  } catch (error) { throw error instanceof UserError ? error : new UserError("Die Sicherungsdatenbank ist beschädigt."); } finally { db?.close(); }
}

export function previewBackup(dir, id) {
  const folder = locate(dir, id), manifest = readManifest(folder), file = path.join(folder, DATABASE);
  const losses = backupLosses(folder, manifest);
  if (losses.length) throw new UserError(`Die Prüfung der Sicherungsdatei ist fehlgeschlagen: ${losses.map(entry => entry.name).join(", ")}`, 409);
  const db = open(file, { readOnly: true });
  try { return { differentSource: manifest.series !== seriesOf(dir), learning: !!manifest.learning, confirmation: fingerprint(manifest), createdAt: manifest.createdAt, schema: manifest.schema, projects: db.prepare("SELECT name, trashed_at IS NOT NULL AS trashed FROM projects ORDER BY name COLLATE NOCASE").all() }; } finally { db.close(); }
}

// ── Making one ──────────────────────────────────────────────

/** Copies a file and reads the copy back. File systems that can share the blocks until one of the two changes. */
export function copyChecked(from, to, sha256) {
  fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
  fs.chmodSync(to, 0o600);
  flush(to);
  return digestOf(to) === sha256;
}
export const isSound = (file, sha256) => { try { return isFile(file) && digestOf(file) === sha256; } catch { return false; } };
export const matchesEntry = (file, entry) => isFile(file) && fs.statSync(file).size === entry.bytes && isSound(file, entry.sha256);
export function verifyLearningFile(folder, { learning }) {
  if (!learning) return;
  const file = path.join(folder, LEARNING);
  if (!matchesEntry(file, learning)) throw new UserError(`Die Prüfung der Sicherungsdatei ist fehlgeschlagen: ${LEARNING}`);
  const sql = open(file, { readOnly: true });
  try { checkLearning(sql); } finally { sql.close(); }
}
/** The primary database and its history must be intact even for a
 * partial copy. List each optional file precisely for the consent dialog. */
export function backupLosses(folder, manifest) {
  requireReadable(manifest.schema);
  const file = path.join(folder, DATABASE);
  if (!matchesEntry(file, manifest.database)) throw new UserError("Die Sicherungsdatenbank ist beschädigt oder stimmt nicht mit ihrem Manifest überein.", 409);
  if (manifest.historyDamage?.length) throw new UserError("Die Sicherung ist beschädigt oder unvollständig.", 409);
  const names = [...manifest.files, ...(manifest.damaged ?? [])].map(entry => entry.sha256), known = new Set(names);
  const refs = new Map(inspect(file, { names }).map(entry => [entry.file, entry.name]));
  for (const sha of refs.keys()) if (!known.has(sha)) throw new UserError(`Ein in der Datenbank referenzierter Anhang fehlt: ${sha}`, 409);
  const damaged = [...manifest.damaged ?? []], files = path.join(folder, "files");
  if (manifest.learning) {
    if (!matchesEntry(path.join(folder, LEARNING), manifest.learning)) damaged.push({ name: LEARNING, sha256: manifest.learning.sha256 });
    else verifyLearningFile(folder, manifest);
  }
  if (fs.lstatSync(files, { throwIfNoEntry: false })) requireFiles(files);
  for (const entry of manifest.files) if (!matchesEntry(path.join(files, entry.sha256), entry))
    damaged.push({ name: refs.get(entry.sha256) ?? entry.sha256, sha256: entry.sha256 });
  return damaged;
}
export function verifiedBackup(folder, manifest) {
  try { return complete(manifest) && !backupLosses(folder, manifest).length; } catch { return false; }
}

/** False if the data folder has lost the attachment. If the backup folder is at fault, there is no backup. */
function saveFile(from, to, sha256) {
  let problem = new UserError("Der Sicherungsordner gibt Dateien nicht unverändert zurück.", 503);
  try { if (copyChecked(from, to, sha256)) return true; } catch (error) { problem = error; }
  if (isSound(from, sha256)) throw problem;
  fs.rmSync(to, { force: true });
  return false;
}

/**
 * Copies the database and holds on to the attachments that belong to it by a second name. Nobody can write while
 * both are fixed, which takes moments; copying what was fixed then holds nobody up. `writer` already has the lock.
 */
async function capture(dir, database, pins, writer) {
  const source = path.join(dir, DATABASE), files = path.join(dir, "files"), lock = writer ?? open(source);
  let reader, personal;
  try {
    if (!writer) lock.exec("BEGIN IMMEDIATE");
    reader = open(source, { readOnly: true });
    reader.exec("BEGIN; SELECT 1 FROM sqlite_schema");
    // Pin both snapshots before releasing the workspace. A plain file copy
    // would miss marks that are still in learning.db-wal.
    const learning = path.join(dir, LEARNING);
    if (databaseFile(learning)) {
      personal = open(learning, { readOnly: true });
      personal.exec("BEGIN");
      // Reading the version fixes the point in time for the online backup.
      personal.prepare("PRAGMA user_version").get();
    }
    requireFiles(files);
    const names = fs.readdirSync(files, { withFileTypes: true }).filter((entry) => entry.isFile() && SHA.test(entry.name)).map(({ name }) => name).sort();
    for (const name of names) {
      const pin = path.join(pins, name);
      try { fs.linkSync(path.join(files, name), pin); } catch { fs.copyFileSync(path.join(files, name), pin, fs.constants.COPYFILE_FICLONE); }
    }
    if (!writer) lock.exec("ROLLBACK");
    await backup(reader, database, { rate: 1000 });
    if (personal) {
      const file = path.join(path.dirname(database), LEARNING);
      await backup(personal, file, { rate: 1000 });
      fs.chmodSync(file, 0o600);
      const sql = open(file);
      try { sql.exec("PRAGMA journal_mode = DELETE"); checkLearning(sql); } finally { sql.close(); }
      flush(file);
      return { names, learning: { bytes: fs.statSync(file).size, sha256: digestOf(file) } };
    }
    return { names };
  } finally {
    personal?.close();
    reader?.close();
    if (!writer) lock.close();
  }
}

/**
 * Makes a backup: { path, created, manifest }; `created` is false if there already is one of the day. An attachment
 * the data folder has lost cannot be saved, `manifest.damaged` names it; everything else is saved all the same.
 */
export async function createBackup(dir, { kind = "manual", at = new Date(), root = backupRoot(dir), writer } = {}) {
  refuseReleased(dir);
  if (!databaseFile(path.join(dir, DATABASE))) throw new UserError(`In ${dir} liegt kein Datenbestand.`);
  const createdAt = at.toISOString(), day = dayOf(createdAt), series = seriesOf(dir);
  const target = path.join(root, kind === "daily" ? dailyName(day, series) : `${NAMES[kind]}-${createdAt.replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`);
  const ofToday = () => {
    if (kind !== "daily" || !fs.existsSync(target)) return null;
    if (!dailyOf(catalog(root), series).some(({ id }) => id === path.basename(target))) throw new UserError(`Das Ziel enthält keine tägliche Astwerk-Sicherung für ${day}: ${target}`);
    const manifest = readManifest(target);
    if (!verifiedBackup(target, manifest)) throw new UserError("Die vorhandene Tagessicherung ist beschädigt.");
    return { path: target, created: false, manifest };
  };
  const existing = ofToday(); if (existing) return existing;
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const folder of [root, dir]) sweep(folder, series);
  const stage = backupStage(dir, root, "backup"), inStage = (...names) => path.join(stage, ...names);
  let pins;
  try {
    pins = backupStage(dir, dir, "backup-pins");
    const database = inStage(DATABASE), { names, learning } = await capture(dir, database, pins, writer);
    fs.chmodSync(database, 0o600);
    // The copy opens without files beside it.
    const copy = open(database);
    try { copy.exec("PRAGMA journal_mode = DELETE"); } finally { copy.close(); }
    // Preserve a damaged current workspace before restoring a sound one.
    // Mark that safety copy explicitly and keep it out of retention decisions.
    const historyDamage = [];
    const wanted = inspect(database, { names, onHistoryDamage: kind === "before-restore" ? id => historyDamage.push(id) : null });
    flush(database);
    fs.mkdirSync(inStage("files"), { mode: 0o700 });
    const referenced = new Set(wanted.map(({ file }) => file));
    const files = names.filter((sha256) => referenced.has(sha256) && saveFile(path.join(pins, sha256), inStage("files", sha256), sha256)).map((sha256) => ({ bytes: fs.statSync(inStage("files", sha256)).size, sha256 }));
    const saved = new Set(files.map(({ sha256 }) => sha256)), damaged = wanted.filter(({ file }) => !saved.has(file)).map(({ file, name }) => ({ sha256: file, name }));
    const manifest = { format: "astwerk-backup", version: 1, kind, createdAt, series, schema: SCHEMA_VERSION, database: { bytes: fs.statSync(database).size, sha256: digestOf(database) }, ...(learning && { learning }), files, ...(damaged.length && { damaged }), ...(historyDamage.length && { historyDamage }) };
    fs.writeFileSync(inStage(MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600, flush: true });
    for (const folder of [inStage("files"), stage]) flush(folder, true);
    // Another process may have been faster with the backup of the day.
    try { rename(stage, target); } catch (error) { const existing = ofToday(); if (existing) return existing; throw error; }
    flush(root, true);
    if (!damaged.length && !historyDamage.length) prune(root, series, createdAt, kind);
    return { path: target, created: true, manifest };
  } finally { for (const folder of [pins, stage]) if (folder) fs.rmSync(folder, { recursive: true, force: true }); }
}
