// Puts a backup back: as a new data folder, or in place of the data of the
// running app, whose earlier state is saved first. The database changes in one
// transaction, so whatever happens in between leaves the old or the new state.
import fs from "node:fs";
import path from "node:path";
import { DATABASE, backupStage, copyChecked, createBackup, fingerprint, flush, inspect, isFile, matchesEntry, locate, open, readManifest, requireComplete, requireReadable, verifyLearningFile } from "./backups.mjs";
import { digestOf, requireFiles, sweepFiles } from "./blobs.mjs";
import { checkLearning, LEARNING } from "./learning.mjs";
import { SCHEMA_VERSION, databaseFile, refuseReleased } from "./database.mjs";
import { UserError } from "./errors.mjs";
import { rename } from "./rename.mjs";

/** What an AI app was doing when the backup was made does not go on. `above`: an epoch no request may still hold. */
const calm = (table, above = 0) => `UPDATE ${table} SET state = json_set(json_remove(state, '$.policy', '$.pending', '$.armed', '$.started', '$.since', '$.assistant.relay', '$.companions'),
  '$.epoch', max(coalesce(json_extract(state, '$.epoch'), 0), ${above}) + 1);`;

/** What belongs to this computer stays as it is; what belongs to the moment is gone afterwards. All other tables come from the backup. */
const KEPT = ["clients", "id_floor", "write_receipts", "assistant_config"], EMPTIED = ["project_grants", "staged_uploads", "staged_upload_parts", "history_undo", "assistant_state", "assistant_requests"];

function take(from, to, { bytes, sha256 }, name = path.basename(from)) {
  if (!isFile(from) || (bytes !== undefined && fs.statSync(from).size !== bytes) || !copyChecked(from, to, sha256)) throw new UserError(`Die Prüfung der Sicherungsdatei ist fehlgeschlagen: ${name}`);
}
/** Copies the database of a backup, checked against its manifest. */
function takeDatabase(folder, manifest, target) {
  requireReadable(manifest.schema);
  take(path.join(folder, DATABASE), target, manifest.database);
  if (manifest.files.length && fs.lstatSync(path.join(folder, "files"), { throwIfNoEntry: false })) requireFiles(path.join(folder, "files"));
  const wanted = inspect(target, { names: manifest.files.map(file => file.sha256) });
  const known = new Set([...manifest.files, ...(manifest.damaged ?? [])].map(({ sha256 }) => sha256)), lost = wanted.find(({ file }) => !known.has(file));
  if (lost) throw new UserError(`Ein in der Datenbank referenzierter Anhang fehlt: ${lost.file}`);
  return new Map(wanted.map(({ file, name }) => [file, name]));
}

/** Resolve an existing parent before creating anything. An alias of the
 * source must not turn a recovery operation into a write to that source. */
export function outsideSource(source, destination) {
  let ancestor = path.resolve(destination);
  while (!fs.lstatSync(ancestor, { throwIfNoEntry: false })) ancestor = path.dirname(ancestor);
  const relative = path.relative(fs.realpathSync(source), fs.realpathSync(ancestor));
  if (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative))
    throw new UserError("Wähle einen Zielordner außerhalb des Quellordners.");
}

function newCopy(source, destination, fill) {
  refuseReleased(destination);
  const refuse = () => { if (fs.lstatSync(destination, { throwIfNoEntry: false })) throw new UserError(`Der Zielordner existiert bereits: ${destination}`); };
  refuse();
  outsideSource(source, destination);
  const parent = path.dirname(destination);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const stage = fs.mkdtempSync(path.join(parent, ".astwerk-restore-")), files = path.join(stage, "files"), database = path.join(stage, DATABASE);
  try {
    fs.mkdirSync(files, { mode: 0o700 });
    const result = fill(stage, files, database);
    const db = open(database);
    // A copy has no current grants of its own. Never reactivate a saved
    // assistant, staged request or connection on the recipient's machine.
    try {
      db.exec(`BEGIN;
        ${[...EMPTIED, "assistant_config", "clients"].map(table => `DELETE FROM ${table};`).join(" ")}
        INSERT INTO id_floor VALUES ('claims', 1) ON CONFLICT(kind) DO UPDATE SET floor = floor + 1;
        UPDATE write_receipts SET result = 'null';
        UPDATE projects SET ai_access = 'none';
        ${calm("project_reviews")}
        COMMIT;`);
    } finally { db.close(); }
    flush(database);
    for (const folder of [files, stage]) flush(folder, true);
    refuse();
    rename(stage, destination);
    flush(parent, true);
    return { path: destination, schema: SCHEMA_VERSION, ...result };
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}

/** Restores the backup in the folder `source` to a data folder that does not exist yet. */
export function restoreCopy(source, destination, { allowDamaged = false, confirmation, accepted } = {}) {
  const manifest = readManifest(source);
  if (confirmation !== undefined && fingerprint(manifest) !== confirmation) throw new UserError("Die Sicherung hat sich geändert. Öffne die Vorschau erneut.");
  if (!allowDamaged || manifest.historyDamage?.length) requireComplete({ path: source, manifest });
  return newCopy(source, destination, (stage, files, database) => {
    const names = takeDatabase(source, manifest, database), lost = [...manifest.damaged ?? []];
    const recover = (from, to, entry, name) => {
      // Only a missing or damaged source is eligible for partial recovery.
      // A failure writing or reading back the destination is always fatal.
      if (allowDamaged && !matchesEntry(from, entry)) {
        lost.push({ name, sha256: entry.sha256 });
        return false;
      }
      take(from, to, entry, name);
      return true;
    };
    if (manifest.learning && recover(path.join(source, LEARNING), path.join(stage, LEARNING), manifest.learning, LEARNING))
      verifyLearningFile(stage, manifest);
    let copied = 0;
    for (const file of manifest.files) {
      const sha = file.sha256;
      if (recover(path.join(source, "files", sha), path.join(files, sha), file, names.get(sha) ?? sha)) copied++;
    }
    if (accepted && fingerprint(lost) !== accepted) throw new UserError("Die Sicherung hat sich geändert. Öffne die Vorschau erneut.");
    const damaged = lost.map(entry => entry.name);
    if (lost.length) fs.writeFileSync(path.join(stage, "FEHLENDE-DATEIEN.txt"),
      lost.map(entry => `${entry.name} (${entry.sha256})`).join("\n"), { flag: "wx", mode: 0o600, flush: true });
    return { files: copied, ...(damaged.length && { damaged }) };
  });
}

// On a full volume even a read-only SQLite connection may need a new shared
// memory file. Read only regular files here. Rebuild the WAL index and open
// SQLite exclusively on the other volume, after checking for concurrent writes.
function snapshotFiles(dir) {
  const result = new Map();
  for (const name of [DATABASE, LEARNING]) {
    const file = path.join(dir, name), main = databaseFile(file);
    if (!main && name === DATABASE) throw new UserError(`In ${dir} liegt kein Datenbestand.`);
    if (fs.statSync(file + "-journal", { throwIfNoEntry: false })?.size || (!main && isFile(file + "-wal")))
      throw new UserError("Offenes Datenbankjournal. Bitte zuerst Speicherplatz freigeben.", 409);
    if (!main) continue;
    for (const suffix of ["", "-wal"]) {
      const stat = fs.lstatSync(file + suffix, { bigint: true, throwIfNoEntry: false });
      if (stat) result.set(name + suffix, [stat.dev, stat.ino, stat.ctimeNs, stat.size].join("/"));
    }
  }
  return result;
}

export function rescueCopy(dir, destination) {
  refuseReleased(dir);
  return newCopy(dir, destination, (stage, files, database) => {
    const before = snapshotFiles(dir);
    for (const name of before.keys()) {
      const from = path.join(dir, name);
      take(from, path.join(stage, name), { sha256: digestOf(from) });
    }
    const after = snapshotFiles(dir);
    if (before.size !== after.size || [...before].some(([name, stamp]) => after.get(name) !== stamp))
      throw new UserError("Der Datenbestand hat sich während der Rettung geändert. Bitte erneut versuchen.", 409);
    for (const name of [DATABASE, LEARNING]) if (before.has(name)) {
      const file = path.join(stage, name), sql = open(file);
      try {
        if (sql.prepare("PRAGMA journal_mode = DELETE").get().journal_mode !== "delete") throw new UserError("Die Sicherungsdatenbank ist beschädigt.");
        if (name === LEARNING) checkLearning(sql);
      } finally { sql.close(); }
      flush(file);
    }
    const folder = path.join(dir, "files");
    requireFiles(folder);
    const refs = inspect(database, { names: fs.readdirSync(folder).filter(name => /^[a-f0-9]{64}$/.test(name)) });
    for (const { file, name } of refs) {
      if (!/^[a-f0-9]{64}$/.test(file)) throw new UserError("Ungültiger Eintrag im Dateiordner.", 409);
      take(path.join(folder, file), path.join(files, file), { sha256: file }, name);
    }
    return { files: refs.length };
  });
}

/**
 * Puts the attached database `restored` in the place of `main`. Numbers, revisions and epochs only grow, so nothing
 * an app or a page still remembers is mistaken for the present; who may read or write stays as it is now.
 */
function replaceAll(db, sameSeries) {
  const names = db.prepare("SELECT name FROM main.sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map(({ name }) => name).filter((name) => !KEPT.includes(name));
  const copies = names.filter((name) => !EMPTIED.includes(name)).map((name) => {
    const columns = db.prepare("SELECT name FROM pragma_table_info(?)").all(name).map((column) => `"${column.name}"`).join(", ");
    return `INSERT INTO main."${name}" (${columns}) SELECT ${columns} FROM restored."${name}";`;
  });
  // The saved setting is also a ceiling. Bringing back an active copy of a
  // trashed or archived project must not revive rights disabled today.
  db.exec(`CREATE TEMP TABLE access AS SELECT remote_key, CASE
      WHEN p.ai_access = 'none' OR r.ai_access = 'none' OR (p.trashed_at IS NOT NULL AND r.trashed_at IS NULL) THEN 'none'
      WHEN p.ai_access = 'read' OR r.ai_access = 'read' OR (p.archived_at IS NOT NULL AND r.archived_at IS NULL) THEN 'read'
      ELSE 'write' END AS ai_access
      FROM main.projects p JOIN restored.projects r USING (remote_key) WHERE ${sameSeries ? 1 : 0};
    CREATE TEMP TABLE allowed AS SELECT remote_key, connection, g.created_at AS at FROM main.project_grants g JOIN main.projects p ON p.id = project_id;
    CREATE TEMP TABLE old AS SELECT (SELECT coalesce(max(rev), 0) FROM main.projects) AS project, (SELECT coalesce(max(temp_rev), 0) FROM main.projects) AS temporary,
      (SELECT coalesce(max(item_revision), 0) FROM main.items) AS item, (SELECT coalesce(max(revision), 0) FROM main.temporary_items) AS draft, (SELECT coalesce(max(revision), 0) FROM main.templates) AS template,
      (SELECT coalesce(max(rev), 0) FROM main.workspace_layout) AS layout, (SELECT coalesce(max(json_extract(state, '$.epoch')), 0) FROM main.project_reviews) AS epoch;
    INSERT INTO main.id_floor SELECT 'revision', max(project, temporary, item, draft, template) FROM old WHERE true
      ON CONFLICT(kind) DO UPDATE SET floor = max(floor, excluded.floor);
    INSERT INTO main.id_floor SELECT 'review', epoch FROM old WHERE true ON CONFLICT(kind) DO UPDATE SET floor = max(floor, excluded.floor);
    INSERT INTO main.id_floor SELECT kind, floor FROM restored.id_floor WHERE true ON CONFLICT(kind) DO UPDATE SET floor = max(floor, excluded.floor);
    INSERT INTO main.id_floor VALUES ('restore', 1), ('claims', 1) ON CONFLICT(kind) DO UPDATE SET floor = floor + 1;
    UPDATE main.assistant_config SET settings = NULL, tested = NULL, generation = generation + 1;
    ${names.map((name) => `DELETE FROM main."${name}";`).join(" ")}
    ${copies.join("\n")}
    INSERT OR IGNORE INTO main.write_receipts SELECT owner, request, digest, expires, targets, 'null' FROM restored.write_receipts;
    UPDATE main.write_receipts SET result = 'null';
    ${calm("main.project_reviews", "(SELECT floor FROM main.id_floor WHERE kind = 'review')")}
    UPDATE main.project_reviews SET state = json_set(state, '$.last.signal', -1) WHERE json_type(state, '$.last') = 'object';
    UPDATE main.project_suggestions SET data = json_set(data, '$.signal', -1) WHERE status IN ('open', 'later');
    UPDATE old SET project = max(project, floor), temporary = max(temporary, floor), item = max(item, floor),
      draft = max(draft, floor), template = max(template, floor)
      FROM main.id_floor WHERE kind = 'revision';
    UPDATE main.items SET item_revision = max(item_revision, (SELECT item FROM old)) + 1;
    UPDATE main.temporary_items SET revision = max(revision, (SELECT draft FROM old)) + 1;
    UPDATE main.templates SET revision = max(revision, (SELECT template FROM old)) + 1;
    UPDATE main.projects SET rev = max(rev, (SELECT project FROM old)) + 1, temp_rev = max(temp_rev, (SELECT temporary FROM old)) + 1, ai_access = coalesce((SELECT ai_access FROM access a WHERE a.remote_key = projects.remote_key), 'none');
    INSERT INTO main.project_grants SELECT id, connection, at FROM allowed JOIN main.projects USING (remote_key) JOIN access USING (remote_key) WHERE access.ai_access <> 'none';
    UPDATE main.history_versions SET rev = (SELECT rev FROM main.projects WHERE id = project_id) WHERE version = (SELECT max(version) FROM main.history_versions h WHERE h.project_id = history_versions.project_id);
    INSERT INTO main.workspace_layout SELECT 1, layout + 1, '{"root":[],"folders":[]}' FROM old WHERE true ON CONFLICT (id) DO UPDATE SET rev = max(rev, excluded.rev - 1) + 1;`);
  if (db.prepare("PRAGMA main.foreign_key_check").get()) throw new UserError("Die Sicherungsdatenbank verletzt Fremdschlüssel.");
}

/** Restores the backup `id` into the running app. `confirmation` comes from the preview the person has seen. */
export async function restoreLive(dir, id, confirmation) {
  if (!/^[a-f0-9]{64}$/.test(confirmation)) throw new UserError("Öffne zuerst die Vorschau der Sicherung.");
  const folder = locate(dir, id), manifest = readManifest(folder), files = path.join(dir, "files"), added = [];
  requireComplete({ path: folder, manifest });
  if (fingerprint(manifest) !== confirmation) throw new UserError("Die Sicherung hat sich geändert. Öffne die Vorschau erneut.");
  const stage = backupStage(dir, dir, "live-restore"), database = path.join(stage, DATABASE);
  let db;
  try {
    const names = takeDatabase(folder, manifest, database);
    verifyLearningFile(folder, manifest);
    // Following every reference while deleting would take minutes; they are checked together at the end.
    db = open(path.join(dir, DATABASE), { enableForeignKeyConstraints: false });
    db.prepare("ATTACH DATABASE ? AS restored").run(database);
    db.exec("BEGIN IMMEDIATE");
    const before = await createBackup(dir, { kind: "before-restore", writer: db }), sound = new Set(before.manifest.files.map(({ sha256 }) => sha256));
    requireFiles(files);
    for (const file of manifest.files) {
      const source = path.join(folder, "files", file.sha256), name = names.get(file.sha256) ?? file.sha256;
      if (sound.has(file.sha256)) {
        if (!matchesEntry(source, file)) throw new UserError(`Die Prüfung der Sicherungsdatei ist fehlgeschlagen: ${name}`);
        continue;
      }
      const ready = path.join(stage, file.sha256), target = path.join(files, file.sha256);
      take(source, ready, file, name);
      if (!fs.existsSync(target)) added.push(target);
      rename(ready, target);
    }
    flush(files, true);
    replaceAll(db, before.manifest.series === manifest.series);
    db.exec("COMMIT");
    // A cleanup problem after COMMIT must not invite the person to retry the restore.
    try { sweepFiles(db, dir, { saved: [...sound] }); } catch (error) { console.error(error.message); }
    return { previous: before.path };
  } catch (error) {
    // Without the lock someone may already use what was added.
    if (db?.isTransaction) { for (const file of added) fs.rmSync(file, { force: true }); db.exec("ROLLBACK"); }
    throw error;
  } finally {
    db?.close();
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
