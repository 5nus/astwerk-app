// What the beta on a person's own computer relies on: a data folder of its own, dialogs before there is a page, updates
// where the system cannot replace the app, and the way here from an account of the online board.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { recoverAtStartup, showFailure } from "../src/desktop/recovery.mjs";
import { dataFolder, diverted, folderProblem, openApp, serveApp } from "../src/server/app.mjs";
import { importZip } from "../src/server/archives.mjs";
import { createBackup } from "../src/server/backups.mjs";
import { attach } from "../src/server/capture.mjs";
import { connector } from "../src/server/connect.mjs";
import { platformFolder, refuseReleased } from "../src/server/database.mjs";
import { exportProject } from "../src/server/exchange.mjs";
import { addItem, link, updateItem } from "../src/server/items.mjs";
import { createProject, project, projects, saveScratchpad, setArchived, trashProject } from "../src/server/projects.mjs";
import { addTemporary } from "../src/server/temporary.mjs";
import { changeTodos } from "../src/server/todos.mjs";
import { updater } from "../src/server/updates.mjs";
import { RELEASES } from "../src/server/version.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";
import { zipWrite } from "../src/server/zip.mjs";
import { english } from "../src/web/lang/server.js";

const temp = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-beta-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
/** Pretends to be another system with another home folder until the test ends. */
function pretend(t, { platform, home, env = {} }) {
  const real = Object.getOwnPropertyDescriptor(process, "platform"), names = ["ASTWERK_DATA", "XDG_DATA_HOME", "APPDATA"], before = names.map((name) => [name, process.env[name]]);
  const set = (name, value) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
  Object.defineProperty(process, "platform", { ...real, value: platform });
  const mocked = t.mock.method(os, "homedir", () => home);
  for (const name of names) set(name, env[name]);
  return () => { Object.defineProperty(process, "platform", real); mocked.mock.restore(); for (const [name, value] of before) set(name, value); };
}

test("a fresh installation keeps its data in a folder of its own on every system", (t) => {
  const home = temp(t);
  for (const [platform, env, own, board] of [
    ["linux", {}, ".local/share/astwerk-desktop", ".local/share/astwerk-board"],
    ["darwin", {}, "Library/Application Support/Astwerk Desktop", "Library/Application Support/Astwerk Board"],
    ["win32", { APPDATA: path.join(home, "AppData", "Roaming") }, "Astwerk Desktop", "AppData/Roaming/Astwerk Board"],
  ]) {
    const restore = pretend(t, { platform, home, env });
    try {
      assert.equal(dataFolder(), path.join(home, own));
      assert.equal(platformFolder(), path.join(home, board), "the released board stays where it was");
      assert.throws(() => refuseReleased(platformFolder()), /bisherigen Astwerk Board/);
      refuseReleased(dataFolder());
    } finally { restore(); }
  }
});

test("whoever tried an earlier package keeps the folder it made, and nothing switches unnoticed", (t) => {
  const home = temp(t), share = path.join(home, "share"), own = path.join(share, "astwerk-desktop"), earlier = path.join(share, "astwerk-board-neubau");
  t.after(pretend(t, { platform: "linux", home, env: { XDG_DATA_HOME: share } }));
  assert.equal(dataFolder(), own);
  fs.mkdirSync(earlier, { recursive: true });
  assert.equal(dataFolder(), own, "an empty folder holds nothing to go on with");
  openWorkspace(earlier).close();
  assert.equal(dataFolder(), earlier);
  // The browser engine writes its profile first, so a start that failed may leave the new folder behind without data.
  fs.mkdirSync(path.join(own, "fenster"), { recursive: true });
  assert.equal(dataFolder(), earlier);
  // The new folder may lie on a drive that is missing right now. Then Astwerk must say so instead of showing other data.
  fs.rmSync(own, { recursive: true });
  const drive = path.join(home, "drive");
  fs.symlinkSync(drive, own);
  assert.equal(dataFolder(), own);
  fs.mkdirSync(drive);
  assert.equal(dataFolder(), own, "nor when only an empty mount point is left of it");
  fs.unlinkSync(own);
  openWorkspace(own).close();
  assert.equal(dataFolder(), own);
  if (process.getuid?.()) {
    fs.chmodSync(own, 0);
    try { assert.equal(dataFolder(), own, "nor when it cannot be read right now"); } finally { fs.chmodSync(own, 0o700); }
  }
  for (const dir of [own, earlier]) fs.rmSync(dir, { recursive: true });
  fs.symlinkSync(path.join(home, "missing-drive"), earlier);
  assert.equal(dataFolder(), earlier, "a link in the earlier place counts just the same");
  assert.equal(dataFolder("chosen"), path.resolve("chosen"));
  process.env.ASTWERK_DATA = path.join(home, "named");
  assert.equal(dataFolder(), path.join(home, "named"));
  assert.equal(dataFolder(path.join(home, "chosen")), path.join(home, "chosen"), "the argument comes before the environment");
});

test("on Windows the data lie outside of AppData, unless an earlier package has begun them there", (t) => {
  const home = temp(t), roaming = path.join(home, "AppData", "Roaming"), own = path.join(home, "Astwerk Desktop"), earlier = path.join(roaming, "Astwerk Desktop"), first = path.join(roaming, "Astwerk Board-neubau");
  t.after(pretend(t, { platform: "win32", home, env: { APPDATA: roaming } }));
  // Claude Desktop is a package. What it starts can get files of its own in AppData, but not here.
  const written = t.mock.method(fs, "writeFileSync");
  assert.equal(dataFolder(), own);
  fs.mkdirSync(own);
  assert.deepEqual([diverted(own), written.mock.callCount()], [false, 0]);
  for (const dir of [first, earlier, own]) {
    openWorkspace(dir).close();
    assert.equal(dataFolder(), dir);
  }
});

test("an empty or relative setting counts as none, and the released board stays closed", (t) => {
  const home = temp(t), share = path.join(home, ".local", "share");
  for (const [platform, env, own, board] of [
    ["linux", { ASTWERK_DATA: "" }, path.join(share, "astwerk-desktop"), path.join(share, "astwerk-board")],
    ["linux", { XDG_DATA_HOME: "" }, path.join(share, "astwerk-desktop"), path.join(share, "astwerk-board")],
    ["linux", { XDG_DATA_HOME: "daten" }, path.join(share, "astwerk-desktop"), path.join(share, "astwerk-board")],
    ["win32", { APPDATA: "" }, path.join(home, "Astwerk Desktop"), path.join(home, "Astwerk Board")],
  ]) {
    const restore = pretend(t, { platform, home, env });
    try {
      assert.equal(dataFolder(), own);
      assert.equal(dataFolder(""), own);
      assert.throws(() => refuseReleased(board), /bisherigen Astwerk Board/);
    } finally { restore(); }
  }
});

test("the released board stays closed under another spelling where the system makes no difference", { skip: process.platform === "win32" }, (t) => {
  const home = temp(t), share = path.join(home, "share"), other = path.join(share, "Astwerk-Board");
  t.after(pretend(t, { platform: "linux", home, env: { XDG_DATA_HOME: share } }));
  fs.mkdirSync(platformFolder(), { recursive: true });
  // Stands in for such a system: both names lead to one folder, and each keeps its spelling. A Mac is one.
  if (!fs.existsSync(other)) fs.symlinkSync(platformFolder(), other);
  t.mock.method(fs, "realpathSync", (dir) => dir);
  assert.throws(() => refuseReleased(other), /bisherigen Astwerk Board/);
  refuseReleased(share);
  refuseReleased(path.join(share, "not-there-yet"));
});

test("a folder that cannot hold the data is refused before anything is written there", { skip: process.platform === "win32" }, (t) => {
  const root = temp(t), at = (name) => path.join(root, name), unreachable = "Der Datenordner ist nicht erreichbar oder schreibgeschützt. Bitte Laufwerk und Zugriffsrechte prüfen.";
  assert.equal(folderProblem(at("new"), "fenster"), null);
  assert.deepEqual(fs.readdirSync(at("new")), ["fenster"]);
  openWorkspace(at("direct")).close();
  for (const name of ["new", "direct"]) assert.equal(fs.statSync(at(name)).mode & 0o777, 0o700, `nobody else on this computer can look into ${name}`);
  fs.mkdirSync(at("released"));
  fs.writeFileSync(at("released/.astwerk-produktiv"), "");
  assert.match(folderProblem(at("released"), "fenster").message, /bisherigen Astwerk Board/);
  assert.deepEqual(fs.readdirSync(at("released")), [".astwerk-produktiv"]);
  fs.symlinkSync(at("missing-drive/data"), at("link"));
  fs.writeFileSync(at("file"), "");
  fs.mkdirSync(at("locked"), { mode: 0o555 });
  for (const name of ["link", "file", ...(process.getuid() ? ["locked/data"] : [])]) {
    const problem = folderProblem(at(name), "fenster");
    assert.equal(problem?.message, unreachable, name);
    assert.notEqual(english(problem.message), problem.message);
  }
  assert.ok(!fs.existsSync(at("missing-drive")) && !fs.existsSync(at("locked/data")));
  // Without room there is a rescue, which has to see the reason itself.
  const full = Object.assign(new Error("full"), { code: "ENOSPC" }), mocked = t.mock.method(fs, "mkdirSync", () => { throw full; });
  try { assert.equal(folderProblem(at("full"), "fenster"), full); } finally { mocked.mock.restore(); }
});

test("an AI app never begins a new stock where the data have gone missing", (t) => {
  const root = temp(t), dir = path.join(root, "drive", "data"), away = path.join(root, "link");
  fs.symlinkSync(dir, away, "junction");
  for (const place of [dir, away])
    assert.throws(() => serveApp(place, { app: "cursor" }), (error) => error.message === `Hier liegen keine Astwerk-Daten: ${place}` && english(error.message) === `There are no Astwerk data here: ${place}`);
  assert.deepEqual(fs.readdirSync(root), ["link"]);
});

/** A Windows with data in AppData, and beside them the folder that Claude's package has for the same place. */
function windows(t) {
  const home = temp(t), appData = path.join(home, "AppData"), roaming = path.join(appData, "Roaming"), local = path.join(appData, "Local"), dir = path.join(roaming, "Astwerk Desktop");
  const before = process.env.LOCALAPPDATA, box = path.join(local, "Packages", "Claude_pzs8sxrjxfjjc", "LocalCache", "Roaming", "Astwerk Desktop");
  openWorkspace(dir).close();
  t.after(pretend(t, { platform: "win32", home, env: { APPDATA: roaming } }));
  process.env.LOCALAPPDATA = local;
  t.after(() => { if (before === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = before; });
  return { home, dir, box };
}
/** Does what Windows 11 did in the package of Claude: what is new in `dir` lands in `box`, what was there stays shared. */
function divert(t, dir, box) {
  const { writeFileSync, rmSync, existsSync } = fs, { native } = fs.realpathSync, landed = [];
  const at = (file) => (path.dirname(String(file)) === dir && !existsSync(file) ? path.join(box, path.basename(file)) : file);
  t.mock.method(fs, "writeFileSync", (file, ...rest) => { const place = at(file); if (place !== file) { fs.mkdirSync(box, { recursive: true }); landed.push(place); } return writeFileSync(place, ...rest); });
  t.mock.method(fs, "rmSync", (file, ...rest) => rmSync(at(file), ...rest));
  t.mock.method(fs.realpathSync, "native", (file, ...rest) => native(at(file), ...rest));
  return landed;
}
const shape = (dir) => fs.readdirSync(dir).sort().map((name) => [name, fs.statSync(path.join(dir, name)).isFile() ? fs.readFileSync(path.join(dir, name)).toString("base64") : "folder"]);

test("an AI app that Windows gives files of its own never opens the data", (t) => {
  const { dir, box } = windows(t), before = shape(dir), landed = divert(t, dir, box);
  const refused = (error) => /^Windows legt neue Dateien von Programmen, die diese App startet, getrennt ab\. .+ Claude Code, Codex und Kopieren und Einfügen funktionieren\.$/.test(error.message)
    && /^Windows keeps new files of programs started by this app in a separate place\. .+ Claude Code, Codex and copy and paste work\.$/.test(english(error.message));
  assert.throws(() => serveApp(dir, { app: "claude-desktop" }), refused);
  assert.throws(() => serveApp(dir, { reviewProject: 1 }), refused);
  assert.equal(landed.length, 2);
  assert.notEqual(landed[0], landed[1], "two apps at once do not get in each other's way");
  assert.deepEqual(shape(dir), before, "neither the database nor anything beside it has changed");
  // This folder alone would make Windows 11 divert the files of an app it leaves alone otherwise.
  assert.ok(!fs.existsSync(box), "nothing of the probe stays in the package");
  fs.mkdirSync(box);
  fs.writeFileSync(path.join(box, "astwerk.db-wal"), "from an earlier start");
  assert.throws(() => serveApp(dir, { app: "claude-desktop" }), refused);
  assert.deepEqual(fs.readdirSync(box), ["astwerk.db-wal"], "what others left there stays");
});

test("data that lie in the package as a whole count as put elsewhere, too", (t) => {
  const { dir, box } = windows(t), seen = path.join(path.dirname(dir), "Only in the package");
  fs.mkdirSync(path.dirname(box), { recursive: true });
  fs.renameSync(dir, box);
  fs.symlinkSync(box, seen, "junction");
  assert.equal(diverted(seen), true);
  assert.equal(diverted(box), false, "unless somebody named this very place");
  assert.ok(fs.existsSync(path.join(box, "astwerk.db")));
});

test("an AI app goes on where new files stay beside the data, and the probe leaves no trace", (t) => {
  const { home, dir, box } = windows(t), before = shape(dir), linked = path.join(home, "link"), outside = path.join(home, "Documents", "Astwerk");
  assert.equal(diverted(dir), false);
  fs.symlinkSync(dir, linked, "junction");
  assert.equal(diverted(linked), false, "a link into AppData leads to the same files");
  assert.deepEqual(shape(dir), before);
  // Outside of AppData Windows never does this, so nothing is written there.
  fs.mkdirSync(outside, { recursive: true });
  const written = t.mock.method(fs, "writeFileSync", () => { throw Object.assign(new Error("closed"), { code: "EPERM", syscall: "open" }); });
  assert.equal(diverted(outside), false);
  assert.equal(written.mock.callCount(), 0);
  // Whoever cannot write learns the reason from the database, as before.
  assert.equal(diverted(dir), false);
  assert.equal(written.mock.callCount(), 1);
  written.mock.restore();
  assert.equal(diverted(path.join(dir, "missing")), false);
  // A drive without a name of its own cannot say where a file lies.
  const { native } = fs.realpathSync, asked = t.mock.method(fs.realpathSync, "native", (file) => { if (path.basename(file).startsWith(".probe-")) throw new Error("unknown"); return native(file); });
  assert.equal(diverted(dir), false);
  assert.equal(asked.mock.callCount(), 2);
  asked.mock.restore();
  assert.deepEqual([shape(dir), fs.existsSync(box)], [before, false]);
  // Other systems have no such packages.
  Object.defineProperty(process, "platform", { ...Object.getOwnPropertyDescriptor(process, "platform"), value: "linux" });
  const untouched = t.mock.method(fs, "writeFileSync", () => assert.fail("no probe"));
  assert.equal(diverted(dir), false);
  untouched.mock.restore();
});

test("a start that fails says why in the language of the system", async (t) => {
  const root = temp(t), dir = path.join(root, "data"), other = path.join(root, "other"), start = { command: "x", args: [] }, shown = [];
  t.after(openApp(dir, { start }).close);
  openWorkspace(other).close();
  const sql = new DatabaseSync(path.join(other, "astwerk.db"));
  sql.exec("PRAGMA user_version = 99");
  sql.close();
  const dialog = { showErrorBox: (title, text) => shown.push([title, text]) };
  for (const [fail, german, said] of [
    [() => openApp(dir, { start }), "Dieser Datenordner ist bereits geöffnet.", "This data folder is already open."],
    [() => openApp(platformFolder(), { start }), /^Dieser Ordner gehört zum bisherigen Astwerk Board \(.+\)\./, /^This folder belongs to the earlier Astwerk Board \(.+\)\./],
    [() => openApp(other, { start }), /^Die Daten in .+ gehören zu einer anderen Astwerk-Version \(Schema 99, lesbar ist 23\)\.$/, /^The data in .+ belong to a different version of Astwerk \(schema 99, readable is 23\)\.$/],
  ]) {
    let error;
    try { fail(); } catch (problem) { error = problem; }
    for (const [locale, title, message] of [["de", "Astwerk konnte nicht starten", german], ["en-US", "Astwerk could not start", said], ["", "Astwerk could not start", said]]) {
      await showFailure(dir, error, dialog, locale, "1.2.3");
      const [[head, text]] = shown.splice(0), [reason, details] = text.split("\n\n");
      assert.equal(head, title);
      if (typeof message === "string") assert.equal(reason, message); else assert.match(reason, message);
      assert.equal(details, `${dir}\nAstwerk 1.2.3`);
    }
  }
});

test("the way back to a backup is offered in English, too", async (t) => {
  const root = temp(t), dir = path.join(root, "data"), target = path.join(root, "target"), db = openWorkspace(dir), { id } = createProject(db, "Garten");
  fs.mkdirSync(target);
  await createBackup(dir);
  db.close();
  fs.writeFileSync(path.join(dir, "astwerk.db"), "damaged");
  let error;
  try { openWorkspace(dir); } catch (problem) { error = problem; }
  const seen = [], answers = ["Verified backup…", "Create copy", "Open copy"];
  const result = await recoverAtStartup(dir, error, {
    async showMessageBox({ message, detail, buttons }) { seen.push(message, detail, ...buttons); return { response: buttons.indexOf(answers.shift()) }; },
    async showOpenDialog({ title }) { seen.push(title); return { canceled: false, filePaths: [target] }; },
  }, "en-US");
  assert.match(result.open, /Astwerk-Recovery-/);
  assert.match(seen[1], /^.+\n\nDamaged database in .+\. Check the backup and restore to a new folder: .+\n\nVerified backup from /);
  // The paths are those of this computer; everything else has to be English.
  const text = seen.join("\n").replaceAll(root, "");
  assert.doesNotMatch(text, /[äöüß]|\b(?:der|die|das|und|nicht|Sicherung|Kopie|Ordner|Schließen|Abbrechen)\b/i);
  const copy = openWorkspace(result.open);
  try { assert.equal(project(copy, id).name, "Garten"); } finally { copy.close(); }
});

test("a system that cannot replace the app only says that there is a new version", (t) => {
  const { publicKey } = generateKeyPairSync("ed25519"), keys = { a: publicKey.export({ format: "der", type: "spki" }).toString("base64") };
  const source = { feed: "https://example.org/updates/stable.json", downloads: "https://example.org/", keys }, run = async () => assert.fail("nothing may be installed");
  const state = (kind, manual) => updater({ source: { ...source, ...(manual && { manual }) }, folder: path.join(temp(t), "updates"), install: kind && { kind, run } }).state();
  for (const [kind, manual, replaces] of [["zip", ["darwin"], false], ["zip", [], true], ["zip", undefined, true], ["exe", ["darwin"], true], ["AppImage", ["darwin"], true], [null, ["darwin"], false]])
    assert.deepEqual([state(kind, manual).state, state(kind, manual).replaces], ["idle", replaces], `${kind} ${manual}`);
  // The packages of the beta carry no signature from Apple.
  assert.ok(RELEASES.manual.includes("darwin"));
});

// ── From an account of the online board ─────────────────────

const TABLES = ["projects", "items", "links", "workspace_layout", "temporary_items", "templates", "history_versions", "history_events", "task_work", "work_rules", "journal_editions", "project_reviews", "project_suggestions", "assistant_ink"];
/** The files of “Download account data”: rows as the online board writes them, which has the same tables. `alter` may damage them. */
function accountArchive(db, file, alter = () => {}) {
  const parts = new Map(), counts = {}, files = new Set();
  for (const table of TABLES) {
    const rows = db.all(table === "projects" ? "SELECT id, name, created_at, updated_at, rev, ai_access, trashed_at, scratchpad, todos, vision, archived_at, temp_rev FROM projects" : `SELECT * FROM ${table}`);
    counts[table] = rows.length;
    for (const row of rows) if (row.file) files.add(row.file);
    parts.set(`${table}.jsonl`, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
  }
  for (const sha of files) parts.set(`files/${sha}`, fs.readFileSync(path.join(db.files, sha)));
  const manifest = { format: "astwerk-account", version: 1, captured: new Date(), account: { id: "a", name: "b" }, counts, sha256: [...files] };
  parts.set("manifest.json", () => JSON.stringify(manifest));
  alter(parts, manifest);
  fs.writeFileSync(file, zipWrite([...parts].map(([name, bytes]) => [name, typeof bytes === "function" ? bytes() : bytes])));
  return file;
}
/** An account with everything that has to find its way, and with what must not come along. */
function account(t) {
  const root = temp(t), online = openWorkspace(path.join(root, "online")), local = openWorkspace(path.join(root, "local"));
  t.after(() => { online.close(); local.close(); });
  const { id: garden } = createProject(online, "Garten"), { id: bees } = createProject(online, "Bienen"), { id: old } = createProject(online, "Alt"), { id: gone } = createProject(online, "Weg");
  const beds = addItem(online, garden, { title: "Beete", kind: "topic", parent: null }), soil = addItem(online, garden, { title: "Boden", kind: "topic", parent: beds.id });
  const note = addItem(online, garden, { title: "Lehm", body: "schwer", kind: "note", parent: soil.id });
  const choice = addItem(online, garden, { title: "Hochbeet", body: `Wegen [[#${note.id}]].`, kind: "decision", status: "done", certainty: "confirmed", parent: beds.id });
  const task = addItem(online, garden, { title: "Erde bestellen", kind: "task", status: "active", parent: beds.id }), lost = addItem(online, garden, { title: "Gelöscht", kind: "note", parent: beds.id });
  const [plan] = attach(online, garden, { name: "plan.csv", mime: "text/csv", bytes: Buffer.from("a;b\n1;2\n"), parent: beds.id });
  updateItem(online, note.id, { body: "schwer und nass" });
  link(online, note.id, choice.id, "supports");
  link(online, lost.id, choice.id, "relates");
  const folder = "einkauf";
  online.write(() => {
    changeTodos(online, garden, { op: "create_folder", folder, name: "Einkauf", container: null }, "Du");
    changeTodos(online, garden, { op: "file_task", id: task.id, folders: [folder] }, "Du");
  });
  saveScratchpad(online, garden, { body: "Kritzelei", previous: "" });
  online.run("UPDATE projects SET vision = 'Essbar' WHERE id = ?", garden);
  addItem(online, bees, { title: "Standort", body: `Neben [[#${choice.id}]].`, kind: "note", parent: null });
  addTemporary(online, garden, { title: "Entwurf", body: "nur kurz" });
  online.run("UPDATE items SET deleted = ? WHERE id = ?", new Date().toISOString(), lost.id);
  setArchived(online, old, true);
  trashProject(online, gone);
  // Something is already here, so no number can stay what it was.
  const { id: here } = createProject(local, "Bienen");
  for (let k = 0; k < 7; k++) addItem(local, here, { title: `Notiz ${k}`, kind: "note", parent: null });
  return { root, online, local, garden, bees, note, choice, task, plan, folder };
}

test("the download of an online account becomes local projects with their structure, files and dates", async (t) => {
  const { root, online, local, garden, plan, folder } = account(t), file = accountArchive(online, path.join(root, "Astwerk.zip")), before = projects(local);
  const preview = await importZip(local, file, { preview: true });
  assert.deepEqual(projects(local), before, "a preview changes nothing");
  assert.deepEqual(fs.readdirSync(local.files), [], "nor does it leave a file behind");
  assert.deepEqual([preview.account, preview.restorable, preview.projects.map(({ name }) => name)],
    [["Frühere Fassungen", "Projekte im Papierkorb (1)", "Gelöschte Einträge (1)", "Temporäre Inhalte (1)"], false, ["Garten", "Bienen (2)", "Alt"]]);
  assert.deepEqual((({ notes, topics, attachments, links }) => ({ notes, topics, attachments, links }))(preview.projects[0]), { notes: 4, topics: 2, attachments: 1, links: 1 });
  const [warnings, renamed] = preview.projects.map((each) => each.warnings);
  assert.deepEqual(warnings, []);
  assert.match(renamed.join(), /Es gibt schon ein Projekt „Bienen“/);
  for (const text of [...preview.account, ...renamed]) assert.notEqual(english(text), text);

  const { projects: [first, second, third] } = await importZip(local, file);
  const was = exportProject(online, garden), now = exportProject(local, first.id), title = (data, id) => data.items.find((entry) => entry.id === id)?.title ?? null;
  const shape = (data) => ({ items: data.items.map(({ id, item_revision, parent, body, position, ...entry }) => ({ ...entry, parent: title(data, parent), body: body.replace(/#(\d+)/g, (_, id) => title(data, Number(id))) })).sort((a, b) => a.title.localeCompare(b.title)),
    links: data.links.map(({ from, to, relation }) => [title(data, from), relation, title(data, to)]), folders: data.todos.folders, assignments: Object.entries(data.todos.assignments).map(([id, folders]) => [title(data, Number(id)), folders]), files: data.files });
  assert.deepEqual(shape(now), shape(was));
  assert.deepEqual(shape(now).assignments, [["Erde bestellen", [folder]]]);
  assert.equal(Buffer.from(now.files[plan.file], "base64").toString(), "a;b\n1;2\n");
  assert.deepEqual([now.project.vision, now.project.scratchpad, now.project.created], ["Essbar", "Kritzelei", was.project.created]);
  assert.deepEqual([first, second, third].map(({ id }) => project(local, id).aiAccess), ["none", "none", "none"], "no app on this computer has been allowed anything yet");
  assert.ok(project(local, third.id).archived);
  // The note of the second project points into the first one, under the number it has here.
  const [{ body }] = exportProject(local, second.id).items;
  assert.equal(title(now, Number(/#(\d+)/.exec(body)[1])), "Hochbeet");
  assert.equal(projects(local).length, before.length + 3, "what was in the trash stays there");
});

test("one entry the online board allowed and this one does not holds up nothing else", async (t) => {
  const { root, online, local, garden, bees, task, note, folder } = account(t), file = path.join(root, "Astwerk.zip");
  const source = addItem(online, garden, { title: "Aufsatz", kind: "source", parent: null }), second = addItem(online, garden, { title: "Umgraben", kind: "task", parent: null }), third = addItem(online, garden, { title: "Säen", kind: "task", parent: null });
  // Written the way the online board could: a list where text belongs, a circle of tasks and a former task that kept its folder.
  online.run("UPDATE items SET bibliography = ? WHERE id = ?", JSON.stringify({ publisher: "Acker", ISSN: ["0028-0836", 14764687], keyword: ["Boden", "Lehm"], volume: { from: 1 } }), source.id);
  for (const [from, to] of [[task.id, second.id], [second.id, third.id], [third.id, task.id]]) online.run("INSERT INTO links(project_id, from_id, to_id, relation, created_at) VALUES (?, ?, ?, 'blocks', ?)", garden, from, to, new Date().toISOString());
  online.run("UPDATE projects SET todos = json_set(todos, ?, json(?)) WHERE id = ?", `$.assignments."${note.id}"`, JSON.stringify([folder]), garden);
  // One project holds a kind nobody knows. It alone stays behind, and the preview says so.
  const alter = (parts) => parts.set("items.jsonl", parts.get("items.jsonl").split("\n").map((line) => (line.includes(`"project_id":${bees},`) ? line.replace('"kind":"note"', '"kind":"befehl"') : line)).join("\n"));
  accountArchive(online, file, alter);
  const preview = await importZip(local, file, { preview: true }), request = { request_id: "umzug-1" }, made = await importZip(local, file, { request }), again = await importZip(local, file, { request });
  const refused = "Projekt „Bienen“. Unbekannte Art: befehl";
  for (const { account: notes, projects: found } of [preview, made, again]) {
    assert.deepEqual(found.map(({ name }) => name), ["Garten", "Alt"]);
    assert.equal(notes[0], refused);
    assert.deepEqual(found[0].warnings, ["Nicht übernommen: Literaturangabe „volume“ von „Aufsatz“.", "Nicht übernommen: „Säen“ blockiert „Erde bestellen“. Die Aufgaben würden im Kreis aufeinander warten."]);
  }
  assert.match(english(refused), /^Project “Bienen”\. Unknown /);
  for (const text of made.projects[0].warnings) assert.match(english(text), /^Not imported: /);
  assert.deepEqual(again.projects.map(({ id }) => id), made.projects.map(({ id }) => id), "a repeated request creates nothing twice");
  const data = exportProject(local, made.projects[0].id), title = (id) => data.items.find((entry) => entry.id === id).title;
  assert.deepEqual(data.items.find((entry) => entry.title === "Aufsatz").bibliography, { publisher: "Acker", ISSN: "0028-0836, 14764687", keyword: "Boden, Lehm" });
  assert.deepEqual(data.links.filter(({ relation }) => relation === "blocks").map(({ from, to }) => [title(from), title(to)]), [["Erde bestellen", "Umgraben"], ["Umgraben", "Säen"]]);
  assert.deepEqual(Object.keys(data.todos.assignments).map((id) => title(Number(id))), ["Erde bestellen"]);
});

test("whatever stays in the archive of an account is named with its number", async (t) => {
  const { root, online, local, garden, bees, task } = account(t), at = new Date().toISOString();
  online.run("INSERT OR REPLACE INTO workspace_layout(id, rev, layout) VALUES (1, 1, ?)", JSON.stringify({ root: ["f-a", "f-b"], folders: ["f-a", "f-b"].map((key) => ({ key, name: key, children: [] })) }));
  for (const [id, version] of [[garden, 1], [garden, 2], [bees, 1]]) online.run("INSERT INTO work_rules(project_id, version, at, body) VALUES (?, ?, ?, 'Regel')", id, version, Date.now());
  for (const [day, entry, revision] of [["2026-12-01", "a", 1], ["2026-12-01", "a", 2], ["2026-12-02", "a", 1]])
    online.run("INSERT INTO journal_editions(project_id, day, entry, revision, stamp, at, markdown, protected, sources) VALUES (?, ?, ?, ?, ?, ?, 'Text', 1, '[]')", garden, day, entry, revision, `${day}${entry}${revision}`, at);
  for (const rev of [1, 2]) online.run("INSERT INTO task_work(task, rev, project_id, at, action, worker, state) VALUES (?, ?, ?, ?, 'claim', 'w', '{}')", task.id, rev, garden, Date.now());
  online.run("INSERT INTO project_suggestions(id, project_id, normalized, status, data) VALUES ('v', ?, 'kompost', 'open', '{}')", garden);
  online.run("INSERT INTO assistant_ink(project_id, created_at, text, refs, status) VALUES (?, ?, 'Randnotiz', '[]', 'visible')", garden, at);
  // Every project has a row for its assistant, also where nobody ever asked it anything. Before it kept requests, only its last answer stayed.
  for (const [id, state] of [[garden, { assistant: { prompt: "Achte auf torffreie Erde." }, delegations: [{ task: task.id, note: "Bitte vergleichen." }], requests: [{ focus: "Was fehlt?", assessment: "Ein Plan." }, { focus: "Und jetzt?" }], last: { assessment: "Ein Plan." } }],
    [bees, { assistant: { prompt: "" }, last: { assessment: "Der Standort passt." } }]]) online.run("INSERT OR REPLACE INTO project_reviews(project_id, state) VALUES (?, ?)", id, JSON.stringify(state));
  // Neither a call that failed nor one that only mentions the name led to anything.
  for (const [operation, outcome] of [["record_project_outcome", "ok"], ["record_project_outcome", "ok"], ["record_project_outcome", "error"], ["search", "ok"]])
    online.run("INSERT INTO history_events(project_id, at, operation, outcome, changed, data) VALUES (?, ?, ?, ?, 1, ?)", garden, at, operation, outcome, JSON.stringify({ purpose: '"operation":"record_project_outcome","outcome":"ok"' }));
  const file = accountArchive(online, path.join(root, "Astwerk.zip"), (parts, { counts }) => { counts["learning.reads"] = 1; parts.set("learning.reads.jsonl", '{"project":1,"item":1}\n'); });
  const { account: notes } = await importZip(local, file, { preview: true });
  assert.deepEqual(notes, ["Frühere Fassungen", "Projekte im Papierkorb (1)", "Gelöschte Einträge (1)", "Temporäre Inhalte (1)", "Projektordner (2)", "Tagebucheinträge (2)", "Gesprächsergebnisse (2)", "Arbeitsregeln (2)",
    "Arbeitsstände von Aufgaben (1)", "Vorschläge aus dem Kontrollzentrum (1)", "Aufträge an Assistent und Agenten samt Antworten (5)", "Randnotizen des Assistenten (1)", "Lernstand"]);
  for (const text of notes) assert.notEqual(english(text), text);
  // The events of a very busy account may be too large to be read at all. That holds up nothing.
  const { account: fewer, projects: found } = await importZip(local, accountArchive(online, path.join(root, "Ohne.zip"), (parts) => parts.delete("history_events.jsonl")), { preview: true });
  assert.deepEqual([fewer, found.length], [notes.filter((text) => !/^(?:Gesprächsergebnisse|Lernstand)/.test(text)), 3]);
});

test("whether tasks wait for each other in a circle is asked by their own links, not by all links of the project", (t) => {
  const db = openWorkspace(path.join(temp(t), "data")), { id } = createProject(db, "Garten");
  t.after(() => db.close());
  const [first, second, third] = ["Bestellen", "Umgraben", "Säen"].map((title) => addItem(db, id, { title, kind: "task", parent: null }).id);
  link(db, second, third, "blocks");
  const asked = t.mock.method(db, "get");
  link(db, first, second, "blocks");
  const [question, ...values] = asked.mock.calls.map((call) => call.arguments).find(([sql]) => /RECURSIVE/.test(sql));
  asked.mock.restore();
  // An archive of a few kilobytes with a long row of tasks held up the app for minutes.
  assert.match(db.all(`EXPLAIN QUERY PLAN ${question}`, ...values).map(({ detail }) => detail).join("\n"), /SEARCH links USING COVERING INDEX \S+ \(from_id=\?/);
  assert.throws(() => link(db, third, first, "blocks"), /würde einen Kreis bilden/);
  link(db, third, first, "relates");
});

test("an account archive packed again as a folder is read, other archives with a manifest stay what they are", async (t) => {
  const { root, online, local } = account(t);
  // Safari unpacks downloads by itself; compressing the folder again puts its name in front.
  const again = accountArchive(online, path.join(root, "Astwerk 2.zip"), (parts) => { for (const [name, bytes] of [...parts]) { parts.delete(name); parts.set(`Astwerk/${name}`, bytes); } });
  assert.equal((await importZip(local, again, { preview: true })).projects.length, 3);
  for (const content of ['{"name":"Mein Plugin","version":"1.0.0"}', "kein JSON", "null"]) {
    fs.writeFileSync(path.join(root, "vault.zip"), zipWrite([["manifest.json", content], ["Notiz.md", "Hallo"], ["projects.jsonl", ""]]));
    const { account, projects: found } = await importZip(local, path.join(root, "vault.zip"), { preview: true });
    assert.deepEqual([account, found.length], [undefined, 1]);
  }
});

test("a server whose clock runs ahead holds up nothing, and no date here lies in the future", async (t) => {
  const { root, online, local } = account(t), ahead = new Date(Date.now() + 120_000).toISOString(), here = new Set(projects(local).map(({ id }) => id));
  const later = (text) => text.replace(/"(created_at|updated_at|archived_at)":"[^"]+"/g, (_, field) => `"${field}":"${ahead}"`);
  const file = accountArchive(online, path.join(root, "Astwerk.zip"), (parts) => { for (const name of ["projects.jsonl", "items.jsonl"]) parts.set(name, later(parts.get(name))); });
  const { projects: made } = await importZip(local, file), now = new Date().toISOString();
  assert.equal(made.length, 3);
  const dates = projects(local).filter(({ id }) => !here.has(id)).flatMap(({ id }) => { const { project: { created, updated, archived }, items } = exportProject(local, id); return [created, updated, archived, ...items.flatMap((item) => [item.created, item.updated])]; }).filter(Boolean);
  assert.ok(dates.length > 10 && dates.every((date) => date <= now), JSON.stringify(dates));
});

test("a damaged or unknown account archive creates nothing", async (t) => {
  const { root, online, local, plan } = account(t), file = path.join(root, "Astwerk.zip"), before = projects(local);
  const attachment = `files/${plan.file}`, damaged = /beschädigt oder unvollständig/;
  for (const [what, alter, message] of [
    ["a table is missing", (parts) => parts.delete("links.jsonl"), damaged],
    ["a row is missing", (parts) => parts.set("items.jsonl", parts.get("items.jsonl").split("\n").slice(1).join("\n")), damaged],
    ["a row is cut off", (parts) => parts.set("items.jsonl", parts.get("items.jsonl").slice(0, -20)), damaged],
    ["a row is no object", (parts) => parts.set("links.jsonl", parts.get("links.jsonl").replace(/^.*$/m, "7")), damaged],
    ["the outcome of a conversation is cut off", (parts) => parts.set("history_events.jsonl", '{"operation":"record_project_outcome"'), damaged],
    ["the state of the assistant is cut off", (parts, { counts }) => { counts.project_reviews = 1; parts.set("project_reviews.jsonl", '{"state":"{"}\n'); }, damaged],
    ["a value has the wrong form", (parts) => parts.set("projects.jsonl", parts.get("projects.jsonl").replace(/"todos":"[^]*?[^\\]"/, '"todos":"{"')), damaged],
    ["an attachment is missing", (parts) => parts.delete(attachment), damaged],
    ["an attachment was changed", (parts) => parts.set(attachment, "a;b\n9;9\n"), /ist beschädigt/],
    ["no project passes", (parts) => parts.set("projects.jsonl", parts.get("projects.jsonl").replaceAll('"name":"', '"name":"\\u0000')), /Name enthält ungültige Zeichen/],
    ["more rows than the manifest admits", (parts) => parts.set("links.jsonl", `${parts.get("links.jsonl")}{}\n`), damaged],
    ["more rows than an account can hold", (parts, { counts }) => { counts.links = 2_000_000; }, damaged],
    ["a later format", (_, manifest) => { manifest.version = 2; }, /unbekanntes Format/],
    ["only the trash", (parts) => parts.set("projects.jsonl", parts.get("projects.jsonl").replaceAll('"trashed_at":null', '"trashed_at":"2026-12-01T00:00:00.000Z"')), /keine Projekte/],
  ]) {
    accountArchive(online, file, alter);
    await assert.rejects(importZip(local, file).then(() => assert.fail(`${what}: was imported`)), (error) => { assert.match(error.message, message, what); assert.ok(error.status < 500, what); assert.notEqual(english(error.message), error.message, what); return true; });
    assert.deepEqual(projects(local), before, what);
  }
});

test("a Mac connects an AI app only to an Astwerk that stays where it is", async (t) => {
  const home = temp(t), db = openWorkspace(path.join(temp(t), "data"));
  t.after(() => db.close());
  const board = (command, platform = "darwin") => connector(db, { start: { command, args: ["astwerk.mjs", "mcp"], env: {} }, open: async () => false, options: { home, env: {}, platform } });
  const connect = (...args) => board(...args).connect({ app: "cursor", access: { write: false, projects: null } });
  const program = "Astwerk.app/Contents/MacOS/Astwerk", entry = path.join(home, ".cursor", "mcp.json");
  for (const place of ["/Volumes/Astwerk/", "/Volumes/Astwerk 1/", "/Volumes/Astwerk 0.4.0-beta.1/", "/private/var/folders/x1/T/AppTranslocation/6D1B/d/"]) {
    await assert.rejects(connect(place + program), (error) => {
      assert.equal(error.status, 409);
      assert.match(error.message, /Ordner „Programme“/);
      assert.match(english(error.message), /Applications folder, open it there and then connect Cursor\.$/);
      return true;
    });
    assert.ok(!fs.existsSync(entry), "nothing is written");
    assert.equal(board(place + program).state().start, null, "nor offered for copying into another app");
  }
  for (const [command, platform] of [[`/Applications/${program}`], [`/Users/anna/Applications/${program}`], [`/Volumes/Extern/Programme/${program}`], ["/Volumes/Astwerk/astwerk", "linux"]]) {
    await connect(command, platform);
    assert.equal(Object.values(JSON.parse(fs.readFileSync(entry, "utf8")).mcpServers)[0].command, command);
    assert.equal(board(command, platform).state().start.command, command);
  }
});
