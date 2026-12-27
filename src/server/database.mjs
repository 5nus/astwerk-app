// One data folder: the SQLite file, its transactions and what each of them
// changed. Rules about entries live in items.mjs, the record of changes in
// timeline.mjs.
//
// Temporary triggers note every entry and link a transaction touches, whatever
// statement did it. The timeline therefore reads only those rows again instead
// of the whole project, and no write can slip past it.
import { UserError } from "./errors.mjs";
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const SCHEMA_VERSION = 23;
const PRODUCTION_MARKER = ".astwerk-produktiv";
const schema = fs.readFileSync(new URL("./schema.sql", import.meta.url), "utf8");

const WATCH = `
CREATE TEMP TRIGGER protect_text BEFORE UPDATE ON items
  WHEN instr(OLD.title, char(0)) OR instr(OLD.body, char(0)) OR instr(OLD.url, char(0)) OR instr(OLD.origin, char(0))
  BEGIN SELECT RAISE(ABORT, 'astwerk_invalid_text'); END;
${[["projects", "max(OLD.rev, OLD.temp_rev)"], ["items", "OLD.item_revision"], ["templates", "OLD.revision"], ["temporary_items", "OLD.revision"]].map(([table, revision]) =>
  `CREATE TEMP TRIGGER floor_${table} BEFORE DELETE ON main.${table} BEGIN
    INSERT INTO id_floor VALUES ('revision', ${revision}) ON CONFLICT(kind) DO UPDATE SET floor=max(floor, excluded.floor);
  END;`).join("\n")}
CREATE TEMP TRIGGER floor_reviews BEFORE DELETE ON main.project_reviews BEGIN
  INSERT INTO id_floor VALUES ('review', coalesce(json_extract(OLD.state, '$.epoch'), 0))
    ON CONFLICT(kind) DO UPDATE SET floor=max(floor, excluded.floor);
END;
CREATE TEMP TABLE touched (project INTEGER NOT NULL, item INTEGER NOT NULL, PRIMARY KEY (project, item)) WITHOUT ROWID;
${["INSERT", "UPDATE", "DELETE"].map((event) => ["items", "links"].map((table) => {
    // Entry 0 stands for the links of a project.
    const rows = (event === "INSERT" ? ["NEW"] : event === "DELETE" ? ["OLD"] : ["OLD", "NEW"])
      .map((row) => `INSERT OR IGNORE INTO touched VALUES (${row}.project_id, ${table === "items" ? `${row}.id` : 0});`).join(" ");
    return `CREATE TEMP TRIGGER watch_${table}_${event} AFTER ${event} ON main.${table} BEGIN ${rows} END;`;
  }).join("\n")).join("\n")}`;

const realpath = (dir) => { try { return fs.realpathSync.native(dir); } catch { return path.resolve(dir); } };
/** Where this system keeps the data of apps. The folder of the board that was released before this app is the default. */
export function platformFolder(name = "Astwerk Board") {
  // An empty or relative setting counts as none, as the specification of these folders asks.
  const { APPDATA, XDG_DATA_HOME } = process.env, set = (dir) => (dir && path.isAbsolute(dir) ? dir : null);
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", name);
  if (process.platform === "win32") return path.join(set(APPDATA) ?? os.homedir(), name);
  return path.join(set(XDG_DATA_HOME) ?? path.join(os.homedir(), ".local", "share"), name.toLowerCase().replaceAll(" ", "-"));
}

/** Whether both names lead to one folder. macOS and Windows make no difference between upper and lower case. */
function sameFolder(...names) {
  const [one, other] = names.map((dir) => { try { return fs.statSync(dir, { bigint: true }); } catch { return null; } });
  return realpath(names[0]) === realpath(names[1]) || (!!one?.ino && one.ino === other?.ino && one.dev === other.dev);
}
/** This app has not been accepted for the data of the board released before it, and never opens them. */
export function refuseReleased(dir) {
  const released = platformFolder();
  // Before the folder exists, only its name can tell, and upper or lower case makes no difference then either.
  const reserved = !fs.existsSync(dir) && path.basename(dir).toLowerCase() === path.basename(released).toLowerCase() && sameFolder(path.dirname(dir), path.dirname(released));
  if (reserved || fs.lstatSync(path.join(dir, PRODUCTION_MARKER), { throwIfNoEntry: false }) || sameFolder(dir, released))
    throw new Error(`Dieser Ordner gehört zum bisherigen Astwerk Board (${dir}). Bitte eine Kopie öffnen.`);
}

/** SQLite may update its journal and shared memory as soon as it opens a file. */
export function databaseFile(file) {
  let main;
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const stat = fs.lstatSync(file + suffix, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new UserError("Unzulässige Verknüpfung im Datenbankordner.", 409);
    if (!suffix) main = stat;
  }
  return main;
}
/** The address that reads a database file as it is and creates nothing beside it. SQLite takes a network path of Windows only in this form, not as file://server/. */
export const frozen = (file) => `file:${encodeURI(file).replace(/[?#]/g, encodeURIComponent)}?immutable=1`;
export const otherVersion = (dir, found) => new Error(`Die Daten in ${dir} gehören zu einer anderen Astwerk-Version (Schema ${found}, lesbar ist ${SCHEMA_VERSION}).`);
const missingDatabase = () => new UserError("Datenbank fehlt oder ist leer. Bitte den Datenordner prüfen und eine Sicherung wiederherstellen.", 409, "INVALID_INPUT", { recovery: "backup" });

/** Inspect without creating a database, WAL, lock or attachment directory. */
export function workspaceFiles(dir) {
  refuseReleased(dir);
  const files = path.join(dir, "files"), file = path.join(dir, "astwerk.db");
  const folder = fs.lstatSync(files, { throwIfNoEntry: false });
  if (folder && !folder.isDirectory()) throw new UserError("Ungültiger Eintrag im Dateiordner.", 409);
  const stat = databaseFile(file);
  if (!stat?.size) {
    const exists = name => fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false });
    const connections = exists("verbindungen"), profile = exists("fenster");
    // The launchers and Chromium can run before the first database opens.
    // An actual grant or saved window placement, however, requires a past session.
    if (stat || (folder && fs.readdirSync(files).length) ||
        (connections && (!connections.isDirectory() || fs.readdirSync(path.join(dir, "verbindungen")).some(name => !["start.mjs", "start.sh"].includes(name)))) ||
        (profile && (!profile.isDirectory() || exists("fenster/lage.json"))) ||
        ["backups", ".astwerk-backup-series", "backup-settings.json", "orphaned-attachments", "learning.db", "learning.db-wal",
          "learning.db-shm", "learning.db-journal", "astwerk.db-wal", "astwerk.db-shm", "astwerk.db-journal"].some(exists)) throw missingDatabase();
  }
  return { file, stat, files };
}

export const now = () => new Date().toISOString();

export class Database {
  #statements = new Map();
  /** What the running write did so far; null outside of one. */
  change = null;
  #request = new AsyncLocalStorage();
  generation() { return this.get("SELECT floor FROM id_floor WHERE kind='restore'")?.floor ?? 0; }
  // Pin a request before reading its body, check it again under the writer lock.
  checkGeneration() {
    const expected = this.#request.getStore();
    if (expected !== undefined && expected !== this.generation()) throw new UserError("Bestand wiederhergestellt. Bitte neu laden.", 409, "REVISION_CONFLICT");
  }
  withinGeneration(fn) { return this.#request.run(this.generation(), fn); }

  /** `hooks`: record(db, change) before a commit, committed(db, change) after it, failed(db, change) before a rollback. */
  constructor(dir, hooks) {
    const { file, stat, files } = workspaceFiles(dir);
    this.dir = dir;
    this.files = files;
    this.hooks = hooks;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.sql = new DatabaseSync(file);
    try {
      this.sql.exec("PRAGMA busy_timeout = 5000");
      this.#prepare(!!stat);
      this.sql.exec("PRAGMA journal_mode = WAL");
      this.sql.exec(`PRAGMA foreign_keys = ON; ${WATCH}`);
      fs.mkdirSync(files, { recursive: true, mode: 0o700 });
    } catch (error) {
      this.sql.close();
      // A first start that breaks off, as on a full disk, must not look like lost data to the next one.
      if (!stat && fs.statSync(file, { throwIfNoEntry: false })?.size === 0) fs.rmSync(file, { force: true });
      throw error;
    }
  }

  #prepare(previous) {
    const version = () => this.sql.prepare("PRAGMA user_version").get().user_version;
    if (version() === SCHEMA_VERSION) {
      if (!this.sql.prepare("SELECT 1 FROM sqlite_schema WHERE name='projects' AND type='table'").get()) throw missingDatabase();
      return;
    }
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      // Another process may have created the schema while this one waited.
      if (version() !== SCHEMA_VERSION) {
        if (this.sql.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get())
          throw otherVersion(this.dir, version());
        if (previous) throw missingDatabase();
        this.sql.exec(schema);
      }
      this.sql.exec("COMMIT");
    } catch (error) {
      if (this.sql.isTransaction) this.sql.exec("ROLLBACK");
      throw error;
    }
  }

  #statement(sql) {
    let statement = this.#statements.get(sql);
    if (!statement) this.#statements.set(sql, statement = this.sql.prepare(sql));
    return statement;
  }
  all(sql, ...values) { return this.#statement(sql).all(...values); }
  get(sql, ...values) { return this.#statement(sql).get(...values); }
  run(sql, ...values) {
    if (values.some((value) => typeof value === "string" && value.includes("\0"))) throw new UserError("Nullzeichen sind nicht zulässig.");
    try { return this.#statement(sql).run(...values); }
    catch (error) {
      if (error.message === "astwerk_invalid_text") throw new UserError("Eintrag enthält Nullzeichen. Vor der Bearbeitung aus einer Sicherung wiederherstellen.", 409);
      throw error;
    }
  }

  /** Several reads that see the same state. */
  read(fn) { return this.sql.isTransaction ? fn() : this.#transaction("BEGIN", fn); }

  /**
   * One logical change. Nested calls join the outer one; it commits as a whole
   * or not at all. `audit` describes the call of an AI application, which is
   * recorded even if it only read.
   */
  write(fn, { audit = null } = {}) {
    if (this.sql.isTransaction) {
      if (audit || !this.change) throw new Error("This write needs a transaction of its own.");
      return fn();
    }
    this.change = { started: now(), projects: new Map(), audit, stored: [], garbage: [], frees: false };
    return this.#transaction("BEGIN IMMEDIATE", () => {
      this.checkGeneration();
      this.run("DELETE FROM temp.touched");
      const result = fn();
      this.hooks.record(this, this.change);
      audit?.beforeCommit?.();
      return result;
    });
  }

  #transaction(begin, fn) {
    let result, change;
    try {
      this.sql.exec(begin);
      result = fn();
      if (result instanceof Promise) throw new Error("Transactions are synchronous.");
      this.sql.exec("COMMIT");
      ({ change } = this);
    } catch (error) {
      // SQLite may already have rolled back, e.g. when the disk is full. Without the write lock nothing may be cleaned up.
      if (this.sql.isTransaction) {
        if (this.change) this.hooks.failed(this, this.change);
        this.sql.exec("ROLLBACK");
      }
      throw error;
    } finally { this.change = null; }
    if (change) this.hooks.committed(this, change);
    return result;
  }

  /** Runs a change to see its result, then takes it back. */
  preview(fn) {
    const { projects } = this.change;
    this.change.projects = new Map(Array.from(projects, ([id, info]) => [id, { ...info, actors: new Set(info.actors), lines: [...info.lines] }]));
    this.sql.exec("SAVEPOINT preview");
    try { return fn(); }
    finally {
      if (this.sql.isTransaction) this.sql.exec("ROLLBACK TO preview; RELEASE preview");
      this.change.projects = projects;
    }
  }

  /** Raises the project's revision. Only the item and summary go into the
   * activity log. Commit hooks can also see upload, filing and undo flags. */
  touch(project, actor, summary = "", item = null, flags = {}) {
    const at = now();
    this.run("UPDATE projects SET rev = rev + 1, updated_at = ? WHERE id = ?", at, project);
    const { projects } = this.change;
    if (!projects.has(project)) projects.set(project, { touches: 0, actors: new Set(), lines: [] });
    const info = projects.get(project);
    info.touches++;
    info.actors.add(actor);
    if (summary) info.lines.push({ ...flags, at, actor, summary, item });
  }

  /** Entries this transaction touched so far; 0 stands for the project's links. */
  touched(project) { return this.all("SELECT item FROM temp.touched WHERE project = ?", project).map((row) => row.item); }

  close() { this.sql.close(); }
}
