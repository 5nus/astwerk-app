// What the person allowed each AI app on this computer. An app is started with
// its own name (`--app`), and Astwerk looks up the permission with every call:
// narrowing or withdrawing it counts at once, whatever the app has stored.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { inside } from "./archive-paths.mjs";
import { UserError } from "./errors.mjs";
import { parseSettings } from "./json.mjs";
import { place, rename } from "./rename.mjs";
import { isObject } from "./values.mjs";

export const WEB = "chatgpt-web";
const inaccessible = () => new UserError("Freigabe nicht lesbar. Bitte die Verbindung trennen und neu einrichten.", 403);
const validFile = info => info?.isFile() && info.nlink === 1;
export function connectionFolder(db) {
  const dir = path.join(db.dir, "verbindungen");
  const info = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (info && !info.isDirectory()) throw inaccessible();
  return dir;
}
/** Empty files whose time says when the app last opened its connection (start) and last asked for something (call). */
const traceOf = (db, app, what) => path.join(connectionFolder(db), `${app}.${what}`), TRACES = ["start", "call"];
const validApp = app => typeof app === "string" && /^[a-z][a-z-]{1,30}$/.test(app);
function timeOf(file) {
  try {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    return validFile(stat) ? stat.mtime.toISOString() : null;
  } catch { return null; }
}

// Even cancellation before a first grant exists must invalidate the pending
// consent. Only the exclusive board accepts connection changes.
const pending = new WeakMap();
function pendingFor(db) {
  if (!pending.has(db)) pending.set(db, new Map());
  return pending.get(db);
}

/** Permissions, extensions and browser credentials are private regular files. */
function readPrivateBytes(db, name) {
  const file = path.join(connectionFolder(db), name);
  const expected = fs.lstatSync(file, { bigint: true });
  if (!expected.isFile() || expected.nlink !== 1n) throw inaccessible();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    if (stat.dev !== expected.dev || stat.ino !== expected.ino || stat.nlink !== 1n || stat.size > 4_194_304n) throw inaccessible();
    const data = Buffer.alloc(Number(stat.size));
    for (let offset = 0; offset < data.length;) {
      const n = fs.readSync(fd, data, offset, data.length - offset);
      if (!n) throw inaccessible();
      offset += n;
    }
    const current = fs.lstatSync(path.join(connectionFolder(db), name), { bigint: true, throwIfNoEntry: false });
    if (current?.dev !== stat.dev || current.ino !== stat.ino || current.ctimeNs !== stat.ctimeNs ||
        fs.fstatSync(fd, { bigint: true }).ctimeNs !== stat.ctimeNs) throw inaccessible();
    return data;
  } finally { fs.closeSync(fd); }
}
export function readConnectionFile(db, name) {
  if (!/^[a-z][a-z-]{1,30}\.(?:device|json)$/.test(name)) throw inaccessible();
  return parseSettings(new TextDecoder("utf-8", { fatal: true }).decode(readPrivateBytes(db, name)));
}
export const readSkillUpdate = db => readPrivateBytes(db, "skills.bundle");
export const readExtension = db => readPrivateBytes(db, "Astwerk.mcpb");

function read(db, app) {
  try {
    const grant = readConnectionFile(db, `${app}.json`);
    if (typeof grant?.write === "boolean" && typeof grant.history === "boolean" &&
        (grant.projects === null || (Array.isArray(grant.projects) && grant.projects.length &&
          grant.projects.every(key => typeof key === "string" && key.length)))) return grant;
  } catch (error) { if (error.code === "ENOENT") return null; }
  throw inaccessible();
}
const changed = () => new UserError("Die Zugriffsrechte haben sich geändert. Bitte erneut verbinden.", 409);
const identity = file => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
const sameFile = (a, b) => a?.dev === b?.dev && a?.ino === b?.ino;
/** On FAT and exFAT Windows derives the number of a file from its place in the folder, so a new name changes it. There the contents decide. */
function holds(file, bytes) {
  const info = process.platform === "win32" ? fs.lstatSync(file, { throwIfNoEntry: false }) : null;
  return validFile(info) && info.size === bytes.length && fs.readFileSync(file).equals(bytes);
}

// On Linux all steps, including cleanup, use the same open directory.
// Check the user-visible name as well before confirming any change.
function withConnections(db, use, create = false) {
  const folder = connectionFolder(db);
  if (create) fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const dir = identity(folder);
  if (!dir && !create) return;
  if (!dir?.isDirectory()) throw inaccessible();
  const here = () => sameFile(dir, identity(folder));
  return inside(fs.realpathSync.native(folder), dir, ".", anchored => {
    if (!here()) throw changed();
    const result = use(anchored, here);
    if (!here()) throw changed();
    return result;
  });
}

/** The AppImage launchers and extension share the same private directory as grants. */
export function writeConnectionFile(db, name, bytes, validate) {
  const device = name === WEB + ".device";
  if (!device && !["start.mjs", "start.sh", "Astwerk.mcpb", "skills.bundle"].includes(name) && !/^[a-z][a-z-]{1,30}\.json$/.test(name)) throw inaccessible();
  const file = path.join(connectionFolder(db), name);
  withConnections(db, (dir, here) => {
    const place = path.join(dir, name), target = identity(place);
    if (target && (device || !target.isFile() || target.nlink !== 1n))
      throw new UserError(`${file} hat einen unbekannten Aufbau. Astwerk ändert die Datei deshalb nicht.`, 409);
    publishFile(place, bytes, target, here, { validate, withdraw: true });
  }, true);
  return file;
}

/** Both local grants and client settings need an exclusive first write.
 * A displaced grant must be withdrawn. A client's existing file, however,
 * must not be deleted on a late change of its parent directory. */
export function publishFile(file, bytes, target, here, { validate, mode = 0o600, conflict = changed, withdraw = false }) {
  const stage = `${file}.${randomUUID()}.neu`, value = Buffer.from(bytes);
  let fd, created;
  try {
    fd = fs.openSync(stage, "wx+", mode);
    created = fs.fstatSync(fd, { bigint: true });
    if (!here()) throw conflict();
    fs.writeFileSync(fd, value);
    fs.fsyncSync(fd);
    const written = fs.fstatSync(fd, { bigint: true }), saved = Buffer.alloc(value.length);
    if (written.size !== BigInt(value.length) || written.nlink !== 1n || fs.readSync(fd, saved, 0, saved.length, 0) !== saved.length || !saved.equals(value)) throw conflict();
    fs.closeSync(fd);
    fd = undefined;
    const staged = identity(stage);
    if (!sameFile(created, staged) || written.ctimeNs !== staged.ctimeNs) throw conflict();
    // What lies there now is still what was read. Asked again if the file was in use and somebody may have saved meanwhile.
    const ready = () => {
      validate?.();
      const current = identity(file);
      if (!here() || !sameFile(target, current) || target?.ctimeNs !== current?.ctimeNs) throw conflict();
    };
    if (target) rename(stage, file, { ready });
    else { ready(); place(stage, file); }
    if (!here() || !(sameFile(created, identity(file)) || holds(file, value))) {
      if ((!target || withdraw) && process.platform === "linux" && sameFile(created, identity(file))) fs.unlinkSync(file);
      throw conflict();
    }
  } catch (error) {
    if (error.code === "EEXIST") throw conflict();
    throw error;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    if (created && (process.platform === "linux" || here()) && sameFile(created, identity(stage))) fs.unlinkSync(stage);
  }
}

/** What a person chose: { write, history, projects: [id] | null }. Missing or unclear choices are an error, never a wider access. */
function chosen(db, { write: writes, history = false, projects }) {
  if (typeof writes !== "boolean" || typeof history !== "boolean" || (projects !== null && (!Array.isArray(projects) || !projects.length))) throw new UserError("Zugriffsrechte ausdrücklich auswählen.");
  const keys = new Map(db.all("SELECT id, remote_key FROM projects WHERE trashed_at IS NULL").map((row) => [row.id, row.remote_key]));
  if (projects?.some((id) => !keys.get(id))) throw new UserError("Unbekanntes Projekt in der Auswahl.");
  return { write: writes, history, projects: projects?.map((id) => keys.get(id)) ?? null };
}

/** Freeze the selected project keys at consent time. A pending browser link
 * holds this in memory and saves nothing until OAuth has actually succeeded. */
export function prepareGrant(db, app, choice, { reuse = false, extension, verifyClient } = {}) {
  if (!validApp(app)) throw new UserError("Unbekannte Anwendung", 404);
  const previous = read(db, app), generation = db.generation();
  if ((choice?.generation !== undefined && choice.generation !== generation) ||
      (choice?.expectedGrant !== undefined && choice.expectedGrant !== (previous ? previous.revision ?? "legacy" : null)))
    throw new UserError("Die Zugriffsrechte haben sich geändert. Bitte erneut verbinden.", 409);
  const grant = reuse && choice === undefined && previous
    ? previous
    : { ...chosen(db, isObject(choice) ? choice : {}), revision: randomUUID() };
  const selected = choice?.projects ? [...choice.projects] : null;
  // The dialog describes effective access, including blocked and archived
  // projects. Do not approve a different description after a refresh or OAuth.
  const expected = JSON.stringify(choice?.expectedProjects);
  const scope = selected && new Set(selected);
  const checkProjects = () => {
    if (expected === undefined) return;
    const shown = db.all("SELECT id, name, ai_access, archived_at FROM projects WHERE trashed_at IS NULL ORDER BY id")
      .filter(({ id }) => !scope || scope.has(id))
      .map(({ id, name, ai_access, archived_at }) => [id, name, ai_access, !!archived_at]);
    if (JSON.stringify(shown) !== expected) throw changed();
  };
  checkProjects();
  const attempt = Symbol(app);
  pendingFor(db).set(app, attempt);
  const validate = () => {
    checkProjects();
    verifyClient?.();
    const current = read(db, app);
    if (pendingFor(db).get(app) !== attempt || generation !== db.generation() || JSON.stringify(previous) !== JSON.stringify(current) ||
        selected?.some((id, i) => db.get("SELECT remote_key FROM projects WHERE id=? AND trashed_at IS NULL", id)?.remote_key !== grant.projects[i]))
      throw changed();
  };
  return () => {
    try {
      validate();
      const saved = { created: previous?.created ?? new Date().toISOString(), ...grant };
      if (app === "claude-desktop") saved.extension = extension ?? previous?.extension;
      writeConnectionFile(db, app + ".json", JSON.stringify(saved), validate);
    } finally {
      if (pendingFor(db).get(app) === attempt) pendingFor(db).delete(app);
    }
  };
}
export function allow(db, app, choice) {
  prepareGrant(db, app, choice)();
}
export function change(db, app, choice) {
  if (!validApp(app) || !read(db, app)) throw new UserError("Verbindung nicht gefunden", 404);
  allow(db, app, choice);
}
/** Match the exact grant shown before removal, including a broken grant
 * the owner explicitly chose to disconnect. */
export function checkRemoval(db, app, expected, pendingRevision) {
  if (expected === undefined) return;
  if (!validApp(app)) throw new UserError("Unbekannte Anwendung", 404);
  let current = pendingRevision;
  if (!current) {
    try {
      const grant = read(db, app);
      current = grant ? grant.revision ?? "legacy" : "absent";
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      current = "unreadable";
    }
  }
  if (expected !== current) throw changed();
}
export function revoke(db, app) {
  if (!validApp(app)) throw new UserError("Unbekannte Anwendung", 404);
  pendingFor(db).delete(app);
  withConnections(db, (dir, here) => {
    for (const ending of ["json", "skills", ...TRACES]) {
      if (!here()) throw changed();
      fs.rmSync(path.join(dir, app + "." + ending), { force: true });
    }
  });
}
export function removeDevice(db, expected) {
  withConnections(db, (dir, here) => {
    const name = WEB + ".device";
    if (expected !== undefined) {
      try { if (readConnectionFile(db, name).identity !== expected) return; }
      catch { return; } // A missing or unreadable replacement is not ours.
    }
    if (!here()) throw changed();
    fs.rmSync(path.join(dir, name), { force: true });
  });
}

/** All permissions as the board shows them, with when the app last opened its connection (`started`) and last asked for something (`used`). */
export function grants(db, problems = new Map()) {
  const byKey = new Map();
  let files;
  try { files = fs.readdirSync(connectionFolder(db)).filter(name => name.endsWith(".json")).sort(); }
  catch (error) {
    if (error.code !== "ENOENT") problems.set("*", inaccessible().message);
    return [];
  }
  if (files.length) for (const { id, name, key } of db.all("SELECT id, name, remote_key AS key FROM projects WHERE trashed_at IS NULL")) byKey.set(key, { id, name });
  return files.flatMap((name) => {
    const app = name.slice(0, -5);
    if (!validApp(app)) return [];
    let grant;
    try { grant = read(db, app); } catch (error) { problems.set(app, error.message); return []; }
    if (!grant) return [];
    const { projects, created, write, history } = grant;
    return { app, created, write, history, ...(typeof grant.extension === "boolean" && { extension: grant.extension }),
      revision: grant.revision ?? "legacy", projects: projects?.flatMap((key) => byKey.get(key) ?? []) ?? null, started: timeOf(traceOf(db, app, "start")), used: timeOf(traceOf(db, app, "call")) };
  });
}

/** Like the call timestamps, these receipts are local to the permission.
 * Neither project data nor an app's own name or text goes into the file. */
export function sentSkills(db, app) {
  if (!validApp(app)) return {};
  try { return JSON.parse(readPrivateBytes(db, app + ".skills").toString("utf8")); }
  catch { return {}; }
}
export function recordSkills(db, app, revision, sent) {
  if (!validApp(app)) return;
  const validate = () => {
    const grant = read(db, app);
    if (!grant || (grant.revision ?? grant.created) !== revision) throw changed();
  };
  withConnections(db, (dir, here) => {
    validate();
    const file = path.join(dir, app + ".skills"), target = identity(file);
    if (target && (target.nlink !== 1n || !target.isFile())) return;
    const entries = sentSkills(db, app);
    if (sent.every(({ name, revision }) => entries[name]?.revision === revision)) return;
    for (const { name, version, revision } of sent) entries[name] = { version, revision };
    publishFile(file, JSON.stringify(entries), target, here, { validate });
  });
}

/** The rights of an app, asked anew for every call. */
export function grantOf(db, app) {
  if (!validApp(app)) throw new Error("--app benötigt den Namen einer Anwendung.");
  return () => {
    const grant = read(db, app);
    if (!grant) throw new UserError("Diese Verbindung wurde in Astwerk getrennt. In Astwerk unter „Deine KI“ erneut verbinden.", 403);
    return { connection: app, grantRevision: grant.revision ?? grant.created, writes: grant.write, creates: grant.write && !grant.projects, history: grant.history, only: grant.projects };
  };
}
/** Until the app opens its connection anew, what it did before proves nothing: it may be starting another Astwerk by now. */
export function forgetStart(db, app) { fs.rmSync(traceOf(db, app, "start"), { force: true }); }
/** The app opened its connection ("start"), which proves that it is set up before any project is read, or used it ("call"). */
export function trace(db, app, what) {
  if (!validApp(app) || !TRACES.includes(what)) return;
  try {
    withConnections(db, (dir, here) => {
      if (!fs.existsSync(path.join(dir, app + ".json"))) return;
      const file = path.join(dir, app + "." + what), now = new Date();
      const before = fs.lstatSync(file, { throwIfNoEntry: false });
      if ((before && !validFile(before)) || !here()) return;
      const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0), 0o600);
      try { if (here() && validFile(fs.fstatSync(fd))) fs.futimesSync(fd, now, now); }
      finally { fs.closeSync(fd); }
    });
  } catch { /* A missing timestamp must never affect access. */ }
}
