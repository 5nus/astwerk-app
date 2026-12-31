// Puts the local app together: the data folder, the AI apps of this computer,
// updates and the server. The command line and the desktop app both start here.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { backupKeeper } from "./backups-api.mjs";
import { browserChat } from "./browser-chat.mjs";
import { appName, connector, openWithSystem } from "./connect.mjs";
import { grantOf, recordSkills, trace } from "./connections.mjs";
import { databaseFile, frozen, otherVersion, platformFolder, SCHEMA_VERSION, workspaceFiles } from "./database.mjs";
import { UserError } from "./errors.mjs";
import { createExample } from "./demo.mjs";
import { createServer } from "./http.mjs";
import { serveOverStdio } from "./mcp.mjs";
import { packageCatalog, publishSkills } from "./skill-update.mjs";
import { support } from "./support.mjs";
import { keepSwept, sweepTemporary } from "./temporary.mjs";
import { updater } from "./updates.mjs";
import { RELEASES } from "./version.mjs";
import { checkSpace, openWorkspace } from "./workspace.mjs";

/** Whether data are kept here. A folder that cannot be read right now counts as well. */
const holdsData = (dir) => ["astwerk.db", "files", "backups"].some((name) => {
  try { fs.statSync(path.join(dir, name)); return true; } catch (error) { return !["ENOENT", "ENOTDIR"].includes(error.code); }
});
/** Whether this place has been chosen. Someone put a link here on purpose, even if its drive is missing. No other data may open instead unnoticed. */
const inUse = (dir) => { try { return holdsData(dir) || fs.lstatSync(dir).isSymbolicLink(); } catch { return false; } };
/**
 * Everything this app keeps lies in one folder of its own, apart from the released board ("Astwerk Board") and the older
 * local edition ("Astwerk"). On Windows it lies outside of AppData. There, Windows can give Claude Desktop files of its own (`diverted`).
 * The first test packages used other places: whoever has data only there keeps working in them.
 */
export function dataFolder(chosen) {
  const named = chosen || process.env.ASTWERK_DATA;
  if (named) return path.resolve(named);
  const usual = platformFolder("Astwerk Desktop"), own = process.platform === "win32" ? path.join(os.homedir(), "Astwerk Desktop") : usual;
  return [own, usual, `${platformFolder()}-neubau`].find(inUse) ?? own;
}
/** Why the desktop app cannot open this folder, or null. `inside`: what it writes there before anything of Astwerk is opened, though never where the data have to be rescued. */
export function folderProblem(dir, inside) {
  try {
    checkBoard(dir);
    // Nobody else on this computer reads along, as in openApp.
    fs.mkdirSync(path.join(dir, inside), { recursive: true, mode: 0o700 });
    fs.accessSync(path.join(dir, inside), fs.constants.W_OK);
    return null;
  } catch (error) {
    // A full disk has a way out of its own (desktop/recovery.mjs). Whatever Astwerk says itself is clear enough; the system, and SQLite about a file it may not open, are not.
    if (["ENOSPC", "EDQUOT"].includes(error.code) || !(error.syscall || (error.errcode & 255) === 14)) return error;
    return new Error("Der Datenordner ist nicht erreichbar oder schreibgeschützt. Bitte Laufwerk und Zugriffsrechte prüfen.", { cause: error });
  }
}

/** Electron needs the result before its single-instance lock and profile
 * create files. Leave detailed validation, including a live WAL, to SQLite. */
export function checkBoard(dir) {
  checkSpace(dir);
  const { file, stat } = workspaceFiles(dir);
  const profile = fs.lstatSync(path.join(dir, "fenster"), { throwIfNoEntry: false });
  if (profile && !profile.isDirectory()) throw new UserError("Unzulässige Verknüpfung im Fensterprofil.", 409);
  databaseFile(path.join(dir, ".board-lock"));
  if (!stat || ["-wal", "-journal"].some(suffix => fs.lstatSync(file + suffix, { throwIfNoEntry: false })?.size)) return;
  // Even a read-only WAL connection can create -shm and -wal. Only probe a
  // standalone file without journals, then let the regular open check again.
  let probe;
  try {
    probe = new DatabaseSync(frozen(file), { readOnly: true });
    const version = probe.prepare("PRAGMA user_version").get().user_version;
    if (probe.prepare("SELECT 1 FROM sqlite_schema WHERE name='projects' AND type='table'").get()) {
      if (version !== SCHEMA_VERSION) throw otherVersion(dir, version);
      return;
    }
  } catch (error) {
    if (![11, 26].includes(error.errcode & 255)) throw error;
  } finally { probe?.close(); }
  throw new UserError("Datenbank beschädigt oder leer. Bitte den Datenordner prüfen und eine Sicherung wiederherstellen.", 409, "INVALID_INPUT", { recovery: "backup" });
}

/**
 * `start`: the command an AI app runs to reach this Astwerk. `real`: whether it may change the settings of real apps;
 * otherwise a folder stands in for the home folder. `install`: how the desktop app replaces itself. `demo`: an empty folder starts with the example.
 * `problems`: where the desktop app keeps its defects (shared/problems.mjs).
 */
export function openApp(dir, { start, real = false, chatgpt, install = null, request, host, demo = false, problems = null } = {}) {
  // An OS-backed lock outlives no process. MCP clients never take this board lock.
  checkBoard(dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(path.join(dir, ".board-lock"));
  try {
    lock.exec("BEGIN EXCLUSIVE");
    return startBoard(dir, { start, real, chatgpt, install, request, host, demo, problems }, lock);
  } catch (error) {
    lock.close();
    if ((error.errcode & 255) === 5) throw new Error("Dieser Datenordner ist bereits geöffnet.");
    throw error;
  }
}

function startBoard(dir, { start, real, chatgpt, install, request, host, demo, problems }, lock) {
  const db = openWorkspace(dir), backups = backupKeeper(db), home = process.env.ASTWERK_CONNECT_HOME ?? (real ? undefined : path.join(db.dir, "app-konfiguration")), closing = new AbortController();
  // Only the exclusive board can start an analysis. A lease left at this
  // point belongs to an earlier board, even if its deadline is in the future.
  db.run("UPDATE assistant_state SET lease = NULL, expires = NULL WHERE lease IS NOT NULL");
  const serve = ["mcp", "--data", db.dir], connections = connector(db, { browser: browserChat(db, closing.signal, backups.restoring), sandbox: home, options: home ? { home, env: {} } : {}, open: home ? async () => false : openWithSystem,
    chatgpt: home ? null : chatgpt, start: { ...start, args: [...start.args, ...serve], unpacked: start.unpacked && [...start.unpacked, ...serve] } });
  connections.keepUp().catch((error) => console.error(error)); // nobody waits for it
  const updates = updater({ source: RELEASES, folder: path.join(db.dir, "updates"), install, before: backups.beforeUpdate, onInstalledRelease: (text, digests) => publishSkills(db, text, digests), request });
  const server = createServer(db, { connections, updates, backups, host, support: support(problems), assistant: { home, closing: closing.signal } });
  // A test neither asks the published addresses for a new version nor keeps backups.
  const testing = ["test", "eval"].includes(process.env.ASTWERK_ENV), stop = testing ? () => {} : updates.start();
  // The page would say its language. From the command line there is only that of the system.
  if (demo && !db.get("SELECT 1 FROM projects")) createExample(db, /^de\b/.test(Intl.DateTimeFormat().resolvedOptions().locale) ? "de" : "en");
  if (!demo && !testing) backups.start();
  return { db, server, updates, close() { closing.abort(); stop(); backups.stop(); server.close(() => { db.close(); lock.close(); }); server.closeAllConnections(); } };
}

/** Where Windows keeps what the programs of a packaged app create in AppData. */
const PACKAGE = /[\\/]Packages[\\/][^\\/]+[\\/]LocalCache[\\/]/i;
const within = (base, place) => { const way = path.relative(base, place); return way !== ".." && !way.startsWith(".." + path.sep) && !path.isAbsolute(way); };
/**
 * Whether Windows puts new files somewhere else than into this folder. In AppData it can do so for all programs that a
 * packaged app starts, as Claude Desktop does, while it shares the files that were there before. SQLite would then write
 * a journal beside the database that nobody else sees, and the next one to open it damages the data. Not every package
 * is treated like that, and the same one differs between versions of Windows and with what it has stored already.
 * So its name proves nothing, but a new file does: Windows itself says where it lies.
 */
export function diverted(dir) {
  if (process.platform !== "win32") return false;
  const { native } = fs.realpathSync, { APPDATA, LOCALAPPDATA } = process.env;
  let probe, place;
  try {
    const folder = native(dir), bases = [APPDATA, LOCALAPPDATA, path.join(os.homedir(), "AppData")].filter(Boolean);
    if (!bases.some((base) => within(base, dir) || within(base, folder))) return false;
    probe = path.join(dir, `.probe-${randomUUID()}`);
    fs.writeFileSync(probe, "", { flag: "wx", mode: 0o600 });
    place = path.dirname(native(probe));
    return place !== folder || (PACKAGE.test(place + path.sep) && !PACKAGE.test(dir + path.sep));
  } catch { return false; } // Whoever cannot write or read here learns that from the database.
  finally {
    try { if (probe) fs.rmSync(probe, { force: true }); } catch { /* empty, and nothing reads it */ }
    // The probe has made this folder in the package. If it stayed, Windows would divert every later file because of it,
    // even where it leaves the folder of Astwerk alone otherwise. Whatever else is in there keeps it.
    try { if (place && PACKAGE.test(place + path.sep) && !PACKAGE.test(dir + path.sep)) fs.rmdirSync(place); } catch { /* not empty */ }
  }
}

/** Serves one AI app over stdio, with the rights given to it at the board, or a companion that may only review one project. */
export function serveApp(dir, { app, test = false, reviewProject = null }) {
  // What the desktop app has set up belongs to its data. Where they have gone missing, no AI app begins a new, empty stock.
  if ((app || process.versions.electron) && !holdsData(dir)) throw new Error(`Hier liegen keine Astwerk-Daten: ${dir}`);
  if (diverted(dir)) throw new Error("Windows legt neue Dateien von Programmen, die diese App startet, getrennt ab. Astwerk öffnet deine Daten deshalb von hier aus nicht, sie könnten sonst beschädigt werden. Claude Code, Codex und Kopieren und Einfügen funktionieren.");
  const db = openWorkspace(dir);
  // The connection test of the board (--test) is no use by the app.
  serveOverStdio(db, {
    catalogOf: process.versions.electron ? packageCatalog(db) : undefined, localFiles: !reviewProject, reviewProject,
    ...(app && { grant: grantOf(db, app), signs: appName(app) }),
    ...(app && !test && {
      onConnect: () => trace(db, app, "start"), onUse: () => trace(db, app, "call"),
      onSkills: (sent, revision) => recordSkills(db, app, revision, sent),
    }),
  });
  const stop = keepSwept(() => sweepTemporary(db));
  process.stdin.once("end", () => { stop(); db.close(); });
}
