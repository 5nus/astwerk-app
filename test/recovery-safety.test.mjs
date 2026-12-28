// Regressions for the two desktop audits. Each case owns every folder it touches.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { backupRoot, changeRoot, createBackup, fingerprint, listBackups, previewBackup, readManifest, recoverySource } from "../src/server/backups.mjs";
import { digestOf } from "../src/server/blobs.mjs";
import * as blobs from "../src/server/blobs.mjs";
import { attach } from "../src/server/capture.mjs";
import { addTemporary, deleteTemporary, updateTemporary } from "../src/server/temporary.mjs";
import { deleteTemplate } from "../src/server/templates.mjs";
import { addItem, item, updateItem } from "../src/server/items.mjs";
import { markRead, readLearning } from "../src/server/learning.mjs";
import { createProject, project, purgeProject, setArchived, trashProject, updateProject } from "../src/server/projects.mjs";
import { restoreCopy, restoreLive } from "../src/server/restore.mjs";
import * as recovery from "../src/server/restore.mjs";
import { checkBoard, openApp } from "../src/server/app.mjs";
import { frozen } from "../src/server/database.mjs";
import { prepareRecoveryProfile } from "../src/desktop/recovery.mjs";
import { checkItem } from "../src/server/errors.mjs";
import { find } from "../src/server/search.mjs";
import { claimed, endClaim, readyTasks, saveWork, stateOf, workState } from "../src/server/work.mjs";
import * as archives from "../src/server/archives.mjs";
import { openZip, zipStream } from "../src/server/zip-files.mjs";
import { zipEnd, zipEntries, zipRead, zipRecords, zipWrite } from "../src/server/zip.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";

process.env.ASTWERK_ENV = "test";
function setup(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-recovery-")), dir = path.join(temp, "data");
  const db = openWorkspace(dir), { id } = createProject(db, "Garten"), entry = addItem(db, id, { title: "Lernkarte" });
  t.after(() => { if (db.sql.isOpen) db.close(); fs.rmSync(temp, { recursive: true, force: true }); });
  return { db, id, dir, temp, item: entry.id, dest: path.join(temp, "copy") };
}
const live = (dir, backup) => restoreLive(dir, path.basename(backup.path), fingerprint(backup.manifest));
const modify = (copy, manifest) => fs.writeFileSync(path.join(copy.path, "manifest.json"), JSON.stringify(manifest));

test("X09/E7: a new folder gets the checked personal snapshot including its WAL, live restore keeps today's learning", async t => {
  const { db, id, dir, item, dest } = setup(t);
  markRead(db, id, { item, read: true });
  const sql = new DatabaseSync(path.join(dir, "learning.db"));

  sql.exec("PRAGMA wal_autocheckpoint = 0; UPDATE reads SET at = '2026-01-03T00:00:00.000Z'");
  const expected = readLearning(db, id), pending = createBackup(dir);
  markRead(db, id, { item, read: false });
  sql.close();
  const copy = await pending, file = path.join(copy.path, "learning.db");
  assert.ok(copy.manifest.learning);
  assert.deepEqual(copy.manifest.learning, { bytes: fs.statSync(file).size, sha256: digestOf(file) });
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(previewBackup(dir, path.basename(copy.path)).learning, true);
  restoreCopy(copy.path, dest);
  const restored = openWorkspace(dest);
  try { assert.deepEqual(readLearning(restored, id), expected); } finally { restored.close(); }
  await live(dir, copy);
  assert.deepEqual(readLearning(db, id).read, {});
});

test("X09/X04: a missing, corrupt or unlisted learning file cannot enter a restore or pass a daily check", async t => {
  const { db, id, dir, item, dest } = setup(t);
  const legacy = await createBackup(dir);
  markRead(db, id, { item, read: true });
  fs.copyFileSync(path.join(dir, "learning.db"), path.join(legacy.path, "learning.db"));
  restoreCopy(legacy.path, dest);
  assert.ok(!fs.existsSync(path.join(dest, "learning.db")));
  const copy = await createBackup(dir, { kind: "daily" }), target = dest + "-bad";
  fs.writeFileSync(path.join(copy.path, "learning.db"), "broken");
  await assert.rejects(createBackup(dir, { kind: "daily" }), /Tagessicherung/);
  assert.throws(() => restoreCopy(copy.path, target), /learning.db/);
  await assert.rejects(live(dir, copy), /learning.db/);
  assert.equal(fs.existsSync(target), false);
  fs.unlinkSync(path.join(copy.path, "learning.db"));
  assert.throws(() => restoreCopy(copy.path, target), /learning.db/);
  modify(copy, { ...copy.manifest, learning: null });
  assert.throws(() => readManifest(copy.path), /Manifest|manifest/);
  assert.equal(listBackups(dir).backups.length, 1);
  assert.ok(readLearning(db, id).read[item]);
});

test("X09: a damaged personal database is never silently omitted from a successful backup", async t => {
  const { dir } = setup(t);
  const file = path.join(dir, "learning.db"), sql = new DatabaseSync(file);
  sql.exec("CREATE TABLE other (id); PRAGMA user_version=1");
  sql.close();
  await assert.rejects(createBackup(dir), /Lernstand/);
  assert.equal(listBackups(dir).backups.length, 0);
});

test("P01/R01: a restored folder starts with AI and unfinished operations closed, without changing its source", async t => {
  const { db, id, dir, dest } = setup(t);
  db.sql.exec(`UPDATE projects SET ai_access = 'write';
    INSERT INTO project_grants VALUES (${id}, 'old', '2026-01-01');
    INSERT INTO assistant_state(project_id, enabled) VALUES (${id}, 1);
    INSERT INTO assistant_config VALUES (1, '{"enabled":true,"read":true}', '{}', 7);
    INSERT INTO staged_uploads VALUES ('t', 'o', NULL, 1, '', 9e12, 0);
    INSERT INTO clients VALUES ('old', '', '', 1);`);
  const copy = await createBackup(dir);
  restoreCopy(copy.path, dest);
  const restored = openWorkspace(dest);
  try {
    assert.equal(project(restored, id).aiAccess, "none");
    for (const table of ["project_grants", "assistant_state", "assistant_config", "staged_uploads", "clients"])
      assert.deepEqual(restored.all(`SELECT * FROM ${table}`), [], table);
    assert.equal(project(db, id).aiAccess, "write");
    assert.equal(db.get("SELECT enabled FROM assistant_state").enabled, 1);
    assert.equal(digestOf(path.join(copy.path, "astwerk.db")), copy.manifest.database.sha256);
  } finally { restored.close(); }
});

test("P01/R01: restoring active content cannot override a current archive, trash or a saved AI block", async t => {
  const { db, id, dir } = setup(t);
  const old = createProject(db, "Gesperrt").id, gone = createProject(db, "Entfernt").id, unchanged = createProject(db, "Weiter").id;
  updateProject(db, old, { aiAccess: "none" });
  const copy = await createBackup(dir);
  updateProject(db, old, { aiAccess: "write" });
  setArchived(db, id, true);
  trashProject(db, gone);
  await live(dir, copy);
  assert.deepEqual([id, old, gone, unchanged].map(id => project(db, id).aiAccess), ["read", "none", "none", "write"]);
});

test("R01/X09: matching keys from another backup series never inherit local AI grants", async t => {
  const { db, id, dir, temp } = setup(t);
  const other = path.join(temp, "other");
  db.run("INSERT INTO project_grants VALUES (?, 'app', '2026')", id);
  const original = await createBackup(dir);
  restoreCopy(original.path, other);
  const clone = openWorkspace(other);
  updateProject(clone, id, { aiAccess: "write" });
  clone.close();
  const foreign = await createBackup(other, { root: path.dirname(original.path) });
  assert.equal(listBackups(dir).latest, original.manifest.createdAt);
  assert.equal(previewBackup(dir, path.basename(foreign.path)).differentSource, true);
  await live(dir, foreign);
  assert.equal(project(db, id).aiAccess, "none");
  assert.deepEqual(db.all("SELECT * FROM project_grants"), []);
});

test("R4/R5/R6: a damaged backup cannot displace the last complete one or conceal unreadable candidates", async t => {
  const { dir } = setup(t), copy = await createBackup(dir);
  const root = path.dirname(copy.path), bad = await createBackup(dir, { at: new Date(Date.now() + 1000) });
  modify(bad, { ...bad.manifest, damaged: [{ sha256: "1".repeat(64), name: "lost.pdf" }] });
  for (const [i, damaged] of [null, {}, [null], "bad"].entries()) {
    const folder = path.join(root, "bad-" + i);
    fs.cpSync(copy.path, folder, { recursive: true });
    if (i === 3) fs.writeFileSync(path.join(folder, "manifest.json"), "{");
    else modify({ path: folder }, { ...copy.manifest, damaged });
  }
  fs.writeFileSync(path.join(root, "notes"), "ignored");
  fs.mkdirSync(path.join(root, "ordinary"));
  const catalog = listBackups(dir);
  assert.equal(catalog.latest, copy.manifest.createdAt);
  assert.equal(catalog.backups.length, 2);
  assert.deepEqual(catalog.skipped.sort(), ["bad-0", "bad-1", "bad-2", "bad-3"]);
});

const DAY = 86_400_000;
const pdf = text => ({ name: text + ".pdf", mime: "application/pdf", bytes: Buffer.from("%PDF-1.4 " + text) });
function loose(db, text, age = 2 * DAY) {
  const sha = hash("sha256", text, "hex"), file = path.join(db.files, sha);
  fs.writeFileSync(file, text);
  const old = new Date(Date.now() - age);
  fs.utimesSync(file, old, old);
  return file;
}

test("P05/X13/R3: old crash remnants are isolated under a lock, current and legacy references survive", async t => {
  const { dir, db, id } = setup(t), stale = loose(db, "aborted upload"), recent = loose(db, "fresh", 0);
  const legacy = loose(db, "legacy attachment"), old = new Date(Date.now() - 3 * DAY);
  const unfinished = stale + ".20." + randomUUID() + ".tmp";
  fs.writeFileSync(unfinished, "partial");
  fs.utimesSync(unfinished, old, old);
  const strange = loose(db, "wrong hash");
  fs.writeFileSync(strange, "unexpected");
  fs.utimesSync(strange, old, old);
  const note = path.join(db.files, "personal.tmp");
  fs.writeFileSync(note, "keep");
  fs.utimesSync(note, old, old);
  const [entry] = attach(db, id, pdf("current"));
  addTemporary(db, id, { title: "temp", file: pdf("temporary") });
  const temp = db.get("SELECT file FROM temporary_items").file;
  db.run("INSERT INTO history_log(project_id, at, actor, summary) VALUES (?, 'then', 'Test', ?)", id, "Anhang von „Alt“ entfernt (" + path.basename(legacy).slice(0, 12) + ")");
  for (const sha of [entry.file, temp]) fs.utimesSync(path.join(db.files, sha), old, old);
  db.close();
  const next = openWorkspace(dir);
  try {
    assert.equal(fs.existsSync(stale), false);
    assert.equal(fs.existsSync(unfinished), false);
    for (const file of [recent, strange, legacy, note, ...[entry.file, temp].map(sha => path.join(db.files, sha))]) assert.ok(fs.existsSync(file), file);
    const quarantine = path.join(dir, "orphaned-attachments");
    assert.deepEqual(fs.readdirSync(quarantine).map(name => fs.readFileSync(path.join(quarantine, name), "utf8")).sort(), ["aborted upload", "partial"]);
    fs.writeFileSync(path.join(quarantine, "readme"), "keep");
    blobs.sweepFiles(next.sql, dir, { at: Date.now() + 31 * DAY });
    assert.equal(fs.readFileSync(path.join(quarantine, "readme"), "utf8"), "keep");
    assert.deepEqual(fs.readdirSync(quarantine).filter(name => name !== "readme").map(name => fs.readFileSync(path.join(quarantine, name), "utf8")), ["fresh"]);
  } finally { next.close(); }
});

test("R3/X13: a log-only legacy file stays recoverable and an unrelated orphan is excluded", async t => {
  const { dir, db, id, dest } = setup(t), legacy = loose(db, "legacy");
  loose(db, "unused");
  db.run("INSERT INTO history_log(project_id, at, actor, summary) VALUES (?, 'then', 'Test', ?)", id, "Anhang von „Alt“ entfernt (" + path.basename(legacy).slice(0, 12) + ")");
  const copy = await createBackup(dir);
  assert.deepEqual(copy.manifest.files.map(f => f.sha256), [path.basename(legacy)]);
  restoreCopy(copy.path, dest);
  assert.equal(fs.readFileSync(path.join(dest, "files", path.basename(legacy)), "utf8"), "legacy");
});

test("X13/R3: live restore retires only replaced attachments after their safety copy is durable", async t => {
  const { db, dir, id } = setup(t);
  const [kept] = attach(db, id, pdf("kept")), copy = await createBackup(dir);
  const [newer] = attach(db, id, pdf("later"));
  const { previous } = await live(dir, copy);
  assert.equal(fs.existsSync(path.join(db.files, newer.file)), false);
  assert.equal(digestOf(path.join(previous, "files", newer.file)), newer.file);
  assert.equal(digestOf(path.join(db.files, kept.file)), kept.file);
});

test("P05: a concurrent writer, a symbolic link and a hard link are left alone", t => {
  const { dir, db, temp } = setup(t), old = loose(db, "old"), linked = loose(db, "link");
  const outside = path.join(temp, "safe");
  fs.linkSync(linked, outside);
  const symbolic = path.join(db.files, "1".repeat(64));
  fs.symlinkSync(outside, symbolic);
  db.sql.exec("BEGIN IMMEDIATE");
  const next = openWorkspace(dir);
  try {
    assert.equal(fs.existsSync(old), true);
    db.sql.exec("ROLLBACK");
    blobs.sweepFiles(next.sql, dir);
    assert.equal(fs.existsSync(old), false);
    assert.ok(fs.lstatSync(symbolic).isSymbolicLink());
    assert.equal(fs.readFileSync(linked, "utf8"), "link");
    assert.equal(fs.readFileSync(outside, "utf8"), "link");
  } finally { next.close(); }
});

test("X12/P08: a purge upgrades schema 23 in place to use a parent index for FK checks", t => {
  const { db, id } = setup(t);
  db.sql.exec("DROP INDEX IF EXISTS items_by_parent");
  trashProject(db, id);
  purgeProject(db, id);
  assert.match(db.get("EXPLAIN QUERY PLAN SELECT id FROM items WHERE parent_id = ?", 1).detail, /SEARCH items USING .*INDEX items_by_parent/);
  assert.equal(db.get("PRAGMA user_version").user_version, 23);
});

test("P05/R3: a process that dies before commit leaves no recoverable entry or future backup payload", async t => {
  const { dir, db, id } = setup(t);
  db.close();
  const moduleURL = name => new URL("../src/server/" + name + ".mjs", import.meta.url).href;
  const program = `import { openWorkspace } from "${moduleURL("workspace")}";
    import { addTemporary } from "${moduleURL("temporary")}";
    const db = openWorkspace(process.argv[1]);
    db.write(() => {
      addTemporary(db, ${id}, { title: "never committed", file: { name: "lost.pdf", mime: "application/pdf", bytes: Buffer.from("%PDF-1.4 only temporary") } });
      process.kill(process.pid, "SIGKILL");
    });`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", program, dir], { timeout: 5000 });
  assert.ok(child.signal === "SIGKILL" || (process.platform === "win32" && child.status === 1 && !String(child.stderr)), String(child.stderr));
  const names = fs.readdirSync(db.files);
  assert.equal(names.length, 1);
  const old = new Date(Date.now() - 2 * DAY);
  fs.utimesSync(path.join(db.files, names[0]), old, old);
  const recovered = openWorkspace(dir);
  try {
    assert.equal(recovered.get("SELECT count(*) AS n FROM temporary_items").n, 0);
    assert.deepEqual(fs.readdirSync(db.files), []);
    assert.deepEqual((await createBackup(dir)).manifest.files, []);
  } finally { recovered.close(); }
});

test("P05/P07: a damaged history prevents permanent file cleanup", t => {
  const { dir, db } = setup(t), file = loose(db, "preserve");
  db.sql.exec("UPDATE history_objects SET hash = 'invalid' WHERE id = (SELECT min(id) FROM history_objects)");
  blobs.sweepFiles(db.sql, dir);
  assert.equal(fs.readFileSync(file, "utf8"), "preserve");
});

test("P05/R06: managed attachment paths never follow links or remove a file through a substituted directory", async t => {
  const { db, id, temp, dir } = setup(t), [entry] = attach(db, id, pdf("linked"));
  const file = path.join(db.files, entry.file), outside = path.join(temp, "safe.pdf");
  fs.renameSync(file, outside);
  fs.symlinkSync(outside, file);
  assert.throws(() => blobs.readBlob(db, entry), /Datei|Anhang/);
  fs.unlinkSync(file);
  fs.renameSync(outside, file);
  const aside = path.join(temp, "away");
  fs.renameSync(db.files, aside);
  fs.symlinkSync(aside, db.files, "dir");
  assert.throws(() => blobs.readBlob(db, entry), /Datei|Anhang/);
  await assert.rejects(createBackup(dir), /Datei|Anhang/);
  assert.throws(() => attach(db, id, pdf("never")), /Datei|Anhang/);
  trashProject(db, id);
  purgeProject(db, id);
  assert.equal(digestOf(path.join(aside, entry.file)), entry.file);
  db.close();
  assert.throws(() => openWorkspace(dir), /Datei|Anhang/);
});

test("P06: even a text-only workspace cannot be silently reinitialized after a missing, empty or replaced database", t => {
  for (const kind of ["missing", "empty", "blank SQLite"]) {
    const { db, dir } = setup(t), file = path.join(dir, "astwerk.db");
    db.close();
    fs.unlinkSync(file);
    if (kind === "empty") fs.writeFileSync(file, "");
    if (kind === "blank SQLite") {
      const blank = new DatabaseSync(file);
      blank.exec("VACUUM");
      blank.close();
    }
    const before = fs.existsSync(file) && digestOf(file);
    assert.throws(() => openWorkspace(dir).close(), error => error.status === 409 && /Datenbank fehlt|beschädigt/.test(error.message), kind);
    assert.equal(fs.existsSync(file) && digestOf(file), before);
  }
});

test("P06/R06: opening, learning and backup refuse substituted database files", async t => {
  const { db, dir, temp, item, id } = setup(t);
  markRead(db, id, { item, read: true });
  const personal = path.join(dir, "learning.db"), moved = path.join(temp, "personal");
  fs.renameSync(personal, moved);
  fs.symlinkSync(moved, personal);
  assert.throws(() => markRead(db, id, { item, read: false }), /Datei|Lernstand|Datenbank/);
  await assert.rejects(createBackup(dir), /Datei|Lernstand|Datenbank/);
  fs.unlinkSync(personal);
  db.close();
  const file = path.join(dir, "astwerk.db"), outside = path.join(temp, "outside");
  fs.renameSync(file, outside);
  fs.linkSync(outside, file);
  const old = digestOf(outside);
  assert.throws(() => openWorkspace(dir).close(), /Datei|Datenbank/);
  await assert.rejects(createBackup(dir), /Datei|Datenbank/);
  assert.equal(digestOf(outside), old);
});

test("P12/X04: a recovery suggestion skips damaged databases, damaged files and incomplete manifests", async t => {
  const { db, id, dir } = setup(t);
  const [entry] = attach(db, id, pdf("current"));
  const at = day => new Date(Date.UTC(2026, 11, day));
  const kept = await createBackup(dir, { at: at(1) });
  const file = await createBackup(dir, { at: at(2) });
  fs.writeFileSync(path.join(file.path, "files", entry.file), "bad");
  const incomplete = await createBackup(dir, { at: at(3) });
  modify(incomplete, { ...incomplete.manifest, files: [] });
  const newer = await createBackup(dir, { at: at(4) });
  fs.writeFileSync(path.join(newer.path, "astwerk.db"), "damaged");
  assert.equal(recoverySource(dir), kept.path);
  fs.unlinkSync(path.join(kept.path, "files", entry.file));
  assert.equal(recoverySource(dir), path.join(dir, "backups"));
});

test("R6: a daily copy must still list every reference and carry its original size", async t => {
  const { db, id, dir } = setup(t);
  attach(db, id, pdf("test"));
  const copy = await createBackup(dir, { kind: "daily" });
  modify(copy, { ...copy.manifest, files: [] });
  await assert.rejects(createBackup(dir, { kind: "daily" }), /Tagessicherung/);
  modify(copy, { ...copy.manifest, files: copy.manifest.files.map(f => ({ ...f, bytes: f.bytes + 1 })) });
  await assert.rejects(createBackup(dir, { kind: "daily" }), /Tagessicherung/);
});

const snapshot = dir => Object.fromEntries(fs.readdirSync(dir, { recursive: true }).filter(name =>
  fs.lstatSync(path.join(dir, name)).isFile()).map(name => [name, digestOf(path.join(dir, name))]));

const startBoard = dir => openApp(dir, { start: { command: "unused", args: [] } });
test("P06/P12: failed startup leaves no board lock or replacement database even with only one remaining trace", t => {
  for (const trace of ["astwerk.db", "astwerk.db-shm", "learning.db-wal", "verbindungen/cursor.json", "fenster/lage.json", "backups", "damaged", "blank SQLite"]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-startup-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, ["damaged", "blank SQLite"].includes(trace) ? "astwerk.db" : trace);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (trace === "blank SQLite") {
      const empty = new DatabaseSync(file);
      empty.exec("VACUUM");
      empty.close();
    } else if (trace === "backups") fs.mkdirSync(file);
    else fs.writeFileSync(file, trace === "astwerk.db" ? "" : "bad");
    const before = snapshot(dir), entries = fs.readdirSync(dir);
    assert.throws(() => startBoard(dir).close(), e => e.status === 409 && e.details?.recovery === "backup", trace);
    assert.deepEqual(fs.readdirSync(dir), entries, trace);
    assert.deepEqual(snapshot(dir), before, trace);
    assert.throws(() => openWorkspace(dir).close(), e => e.status === 409 && e.details?.recovery === "backup", trace);
    assert.deepEqual(snapshot(dir), before, trace);
  }
});

test("P06/R13: the board never opens linked lock files or a redirected window profile", { skip: process.platform === "win32" }, t => {
  for (const name of [".board-lock", ".board-lock-journal", ".board-lock-wal", "fenster"]) {
    const { db, dir, temp } = setup(t), target = path.join(temp, "elsewhere");
    db.close();
    if (name === "fenster") fs.mkdirSync(target); else fs.writeFileSync(target, "");
    fs.symlinkSync(target, path.join(dir, name));
    const before = snapshot(temp);
    assert.throws(() => startBoard(dir).close(), /Verknüpfung|Fenster/, name);
    assert.deepEqual(snapshot(temp), before);
  }
});

test("P06/P12: the desktop preflight never creates a WAL and respects an active one", t => {
  const { dir, db, temp } = setup(t);
  const live = snapshot(dir);
  assert.ok(live["astwerk.db-wal"]);
  checkBoard(dir);
  assert.deepEqual(snapshot(dir), live);
  db.close();
  const renamed = path.join(temp, "Ä #1 %20");
  fs.renameSync(dir, renamed);
  const before = snapshot(renamed);
  assert.ok(!before["astwerk.db-wal"]);
  checkBoard(renamed);
  assert.deepEqual(snapshot(renamed), before);
  const board = startBoard(renamed);
  try { assert.equal(board.db.get("SELECT name FROM projects").name, "Garten"); }
  finally { board.close(); }
});

test("P09: recover a consistent copy with uncheckpointed WAL and learning without writing into the original folder", t => {
  const { dir, db, id, item, dest } = setup(t);
  markRead(db, id, { item, read: true });
  const sql = new DatabaseSync(path.join(dir, "learning.db"));
  try {
    sql.exec("PRAGMA wal_autocheckpoint = 0; UPDATE reads SET at = '2026-03-01T00:00:00.000Z'");
    db.sql.exec("PRAGMA wal_autocheckpoint = 0");
    const [entry] = attach(db, id, pdf("current")), before = snapshot(dir);
    assert.ok(before["astwerk.db-wal"] && before["learning.db-wal"]);
    recovery.rescueCopy(dir, dest);
    assert.deepEqual(snapshot(dir), before);
    const copy = openWorkspace(dest);
    try {
      assert.equal(project(copy, id).aiAccess, "none");
      assert.equal(copy.get("SELECT file FROM items WHERE id = ?", entry.id).file, entry.file);
      assert.equal(digestOf(path.join(copy.files, entry.file)), entry.file);
      assert.equal(readLearning(copy, id).read[item], "2026-03-01T00:00:00.000Z");
    } finally { copy.close(); }
  } finally { sql.close(); }
});

test("P09: no rescue over a source, existing folder, missing file or changing WAL", t => {
  const { dir, db, id, temp, dest } = setup(t), [entry] = attach(db, id, pdf("required"));
  const file = path.join(db.files, entry.file), bytes = fs.readFileSync(file);
  const alias = path.join(temp, "alias");
  fs.symlinkSync(dir, alias, "dir");
  assert.throws(() => recovery.rescueCopy(dir, temp), /existiert bereits/);
  assert.throws(() => recovery.rescueCopy(dir, path.join(alias, "inside")), /außerhalb/);
  assert.equal(fs.existsSync(path.join(dir, "inside")), false);
  fs.unlinkSync(file);
  assert.throws(() => recovery.rescueCopy(dir, dest), /required.pdf/);
  assert.ok(!fs.existsSync(dest));
  fs.writeFileSync(file, bytes);
  const original = fs.copyFileSync;
  let changed = false;
  const mock = t.mock.method(fs, "copyFileSync", (...args) => {
    original(...args);
    if (!changed && args[0] === path.join(dir, "astwerk.db")) {
      changed = true;
      addItem(db, id, { title: "Later" });
    }
  });
  try { assert.throws(() => recovery.rescueCopy(dir, dest), /geändert/); } finally { mock.mock.restore(); }
  assert.ok(changed && !fs.existsSync(dest));
  assert.deepEqual(fs.readdirSync(temp).sort(), ["alias", "data"]);
});

test("P09: no writes or empty initialization on a full disk, even before the board lock", t => {
  const { dir, db } = setup(t);
  db.close();
  const before = snapshot(dir);
  const mock = t.mock.method(fs, "statfsSync", () => ({ bavail: 0, blocks: 2048 }));
  try {
    assert.throws(() => openWorkspace(dir).close(), error => error.status === 507 && error.details.recovery === "disk");
    assert.throws(() => openApp(dir, { start: { command: "unused", args: [] } }).close(), { status: 507 });
  } finally { mock.mock.restore(); }
  assert.deepEqual(snapshot(dir), before);
});

test("P09: a first start that breaks off on a full disk leaves nothing that looks like lost data", t => {
  const { temp } = setup(t), dir = path.join(temp, "first"), original = DatabaseSync.prototype.exec;
  const mock = t.mock.method(DatabaseSync.prototype, "exec", function (sql) {
    if (/CREATE TABLE/.test(sql)) throw Object.assign(new Error("database or disk is full"), { errcode: 13 });
    return original.call(this, sql);
  });
  assert.throws(() => openWorkspace(dir));
  mock.mock.restore();
  assert.ok(!fs.existsSync(path.join(dir, "astwerk.db")));
  openWorkspace(dir).close();
});

test("P12: a folder that cannot even be looked at gets its message in a place outside of it", { skip: process.platform === "win32" || !process.getuid() }, t => {
  const { temp } = setup(t), closed = path.join(temp, "closed"), loop = path.join(temp, "loop"), paths = [];
  fs.mkdirSync(closed, { mode: 0 });
  fs.symlinkSync(loop, loop);
  const app = Object.assign(new EventEmitter(), { setPath: (name, value) => paths.push([name, value]) });
  for (const dir of [path.join(closed, "data"), path.join(loop, "data")]) assert.equal(prepareRecoveryProfile(dir, app), true, dir);
  app.emit("quit");
  assert.deepEqual(paths.map(([name]) => name), ["userData", "userData"]);
  if (process.platform === "linux") for (const [, value] of paths) fs.closeSync(Number(path.basename(value)));
  fs.chmodSync(closed, 0o700); // or a Mac cannot clear it away
});

test("P09/P12: a database can be read as it is from every place, also from a network path of Windows", t => {
  for (const [file, address] of [["\\\\server\\home$\\Astwerk Desktop\\astwerk.db", "%5C%5Cserver%5Chome$%5CAstwerk%20Desktop%5Castwerk.db"], ["/home/me/100% what?/astwerk.db", "/home/me/100%25%20what%3F/astwerk.db"]])
    assert.equal(frozen(file), `file:${address}?immutable=1`);
  const { temp } = setup(t), dir = path.join(temp, "Größe #1 & 100%");
  openWorkspace(dir).close();
  const before = fs.readdirSync(dir);
  checkBoard(dir);
  assert.deepEqual(fs.readdirSync(dir), before);
});

test("P09: rescue to a separate volume from a private full 8 MiB disk leaves the source readable", t => {
  const { dir, db, temp, dest, id, item } = setup(t);
  markRead(db, id, { item, read: true });
  db.close();
  const room = path.join(temp, "volume");
  fs.mkdirSync(room);
  const probe = spawnSync("unshare", ["-Urm", "mount", "-t", "tmpfs", "-o", "size=8m", "tmpfs", room]);
  if (probe.status !== 0) return t.skip("no private tmpfs here");
  const source = path.join(room, "data");
  const script = `import fs from "node:fs";
    import assert from "node:assert/strict";
    import { openWorkspace } from "${new URL("../src/server/workspace.mjs", import.meta.url).href}";
    import { rescueCopy } from "${new URL("../src/server/restore.mjs", import.meta.url).href}";
    const [volume, dir, source, dest] = process.argv.slice(1);
    fs.cpSync(dir, source, { recursive: true });
    const { blocks, bsize, bavail } = fs.statfsSync(volume);
    assert.ok(blocks * bsize <= 8 * 1024 * 1024 && bavail > 0);
    fs.writeFileSync(volume + "/ballast", Buffer.alloc(bavail * bsize), { flag: "wx" });
    assert.equal(fs.statfsSync(volume).bavail, 0);
    assert.throws(() => openWorkspace(source), { status: 507 });
    rescueCopy(source, dest);
    fs.unlinkSync(volume + "/ballast");
    const again = openWorkspace(source);
    assert.equal(again.get("SELECT name FROM projects").name, "Garten");
    again.close();`;
  const child = spawnSync("unshare", ["-Urm", "sh", "-c",
    'mount -t tmpfs -o size=8m tmpfs "$1" && exec "$2" --input-type=module -e "$3" "$1" "$4" "$5" "$6"',
    "sh", room, process.execPath, script, dir, source, dest], { encoding: "utf8", timeout: 15000 });
  assert.equal(child.status, 0, child.stderr);
  const copy = openWorkspace(dest);
  try { assert.ok(readLearning(copy, id).read[item]); } finally { copy.close(); }
});

test("P10/X04: a bad late attachment blocks ZIP output before the first byte, partial rescue lists all losses", async t => {
  const { dir, db, id, temp } = setup(t);
  const [good] = attach(db, id, pdf("keep")), [bad] = attach(db, id, pdf("damaged")), [gone] = attach(db, id, pdf("absent"));
  fs.writeFileSync(path.join(db.files, bad.file), "broken");
  fs.unlinkSync(path.join(db.files, gone.file));
  await assert.rejects(archives.exportZip(db, id).next(), error => error.status === 409 && /damaged.pdf/.test(error.message) && /absent.pdf/.test(error.message));
  const file = path.join(temp, "partial.zip");
  const child = spawnSync(process.execPath, ["bin/astwerk.mjs", "export-markdown", "--project", String(id), "--out", file, "--data", dir, "--allow-damaged"], { encoding: "utf8" });
  assert.equal(child.status, 1);
  assert.match(child.stderr, /Unvollständig.*damaged.pdf/);
  const zip = openZip(file);
  try {
    const names = [...zip.entries.keys()];
    assert.equal(names.some(name => name.endsWith(".astwerk.json")), false);
    assert.deepEqual(zip.read(names.find(name => name.endsWith("keep.pdf"))), pdf("keep").bytes);
    const report = zip.read(names.find(name => name.endsWith("FEHLENDE-DATEIEN.txt"))).toString();
    for (const entry of [bad, gone]) assert.ok(report.includes(entry.file) && report.includes(entry.fileName));
    assert.ok(!report.includes(good.file));
    assert.ok(names.some(name => name.endsWith("Lernkarte.md")));
  } finally { zip.close(); }
});

test("P07/P10: an export check distinguishes history damage, detects changed files and refuses stale consent", async t => {
  const { db, id } = setup(t);
  const [entry] = attach(db, id, pdf("report"));
  db.run("UPDATE history_objects SET hash = 'invalid' WHERE id = (SELECT min(id) FROM history_objects)");
  const check = () => archives.checkExport(db, id);
  const first = await check();
  assert.equal(first.historyDamage, true);
  assert.deepEqual(first.lost, []);
  fs.unlinkSync(path.join(db.files, entry.file));
  const second = await check();
  assert.notEqual(first.confirmation, second.confirmation);
  assert.match(second.lost[0], /report.pdf/);
  await assert.rejects(archives.exportZip(db, id, { confirmation: first.confirmation, allowDamaged: true }).next(), { status: 409 });
  fs.writeFileSync(path.join(db.files, entry.file), pdf("report").bytes);
  await assert.rejects(archives.exportZip(db, id, { confirmation: second.confirmation, allowDamaged: true }).next(), { status: 409 });
});

test("X04/P10: changing a large file between hashing and streaming cannot produce a complete ZIP", async t => {
  const { temp } = setup(t), file = path.join(temp, "large"), bytes = Buffer.alloc(5 * 1024 * 1024, 97);
  fs.writeFileSync(file, bytes);
  const stream = zipStream([{ file, path: "entry.pdf", sha: digestOf(file) }]);
  assert.equal((await stream.next()).value.readUInt32LE(0), 0x04034b50);
  fs.writeFileSync(file, bytes.fill(98));
  await assert.rejects(Array.fromAsync(stream), /beschädigt|geändert/);
});

test("X05: the 66,536 entry audit case cannot be imported as 1,000 entries, even with a shortened directory length", async t => {
  const { db, temp } = setup(t), local = [], central = [];
  let offset = 0;
  for (let i = 0; i < 66536; i++) {
    const [head, directory] = zipRecords(Buffer.from("n" + i + ".md"), { at: offset, crc: 0, size: 0, packed: 0, method: 0 });
    local.push(head);
    central.push(directory);
    offset += head.length;
  }
  const end = zipEnd(central.slice(0, 1000), offset).subarray(-22);
  const file = path.join(temp, "many.zip"), length = end.readUInt32LE(12);
  for (const size of [central.reduce((n, entry) => n + entry.length, 0), length]) {
    end.writeUInt32LE(size, 12);
    fs.writeFileSync(file, Buffer.concat([...local, ...central, end]));
    await assert.rejects(archives.importZip(db, file), { status: 415 });
    assert.equal(db.get("SELECT count(*) AS n FROM projects").n, 1);
  }
});

test("X05/F10: damaged or truncated Office content cannot pass as a healthy document", () => {
  const archive = zipWrite([["word/document.xml", "<p>text</p>"]]);
  const start = archive.readUInt32LE(archive.length - 6);
  archive.writeUInt32LE(42, start + 16);
  assert.throws(() => zipRead(archive, zipEntries(archive), "word/document.xml"), { status: 415 });
  archive.writeUInt32LE(1, archive.length - 10);
  assert.throws(() => zipEntries(archive), { status: 415 });
});

test("X02/R1: a long-lived second search client sees the restored body after every purge and restore", async t => {
  const { dir, db, id, item: entry } = setup(t);
  updateItem(db, entry, { body: "alter Text" });
  const reader = openWorkspace(dir), copy = await createBackup(dir);
  const hits = query => find(reader, id, { query }).total;
  try {
    for (let i = 0; i < 12; i++) {
      const newer = updateItem(db, entry, { body: "neuer Preis" });
      assert.deepEqual([hits("neuer"), hits("alter")], [1, 0]);
      const rev = project(reader, id).rev;
      trashProject(db, id);
      purgeProject(db, id);
      await live(dir, copy);
      assert.deepEqual([hits("neuer"), hits("alter")], [0, 1]);
      assert.ok(project(reader, id).rev > rev);
      assert.throws(() => checkItem(item(reader, entry), newer.item_revision), { status: 409 });
    }
  } finally { reader.close(); }
});

test("X02/R1: a purged review epoch cannot return after restore", async t => {
  const { dir, db, id } = setup(t);
  db.run("UPDATE project_reviews SET state = json_set(state, '$.epoch', 3) WHERE project_id = ?", id);
  const copy = await createBackup(dir);
  db.run("UPDATE project_reviews SET state = json_set(state, '$.epoch', 30) WHERE project_id = ?", id);
  trashProject(db, id);
  const before = stateOf(db, id).epoch;
  purgeProject(db, id);
  await live(dir, copy);
  assert.ok(stateOf(db, id).epoch > before);
});

test("K03/R1: restoring a backup expires previous claims and handoffs, critical work still requires recovery", async t => {
  const { dir, db, id, dest } = setup(t);
  const tasks = [false, true].map(critical => {
    const task = addItem(db, id, { title: "Work", kind: "task" }).id;
    const claim = { worker: "prior", generation: 1, target: "another", expires: Date.now() + 600000 };
    db.write(() => saveWork(db, { task, project: id, action: "claim" }, { ...workState(db, task), critical, claim, work_revision: 1 }));
    return task;
  });
  const copy = await createBackup(dir);
  const expected = db.all("SELECT * FROM task_work ORDER BY task");
  for (const task of tasks) db.write(() => endClaim(db, task, "Du"));
  await live(dir, copy);
  restoreCopy(copy.path, dest);
  const other = openWorkspace(dest);
  try {
    for (const current of [db, other]) {
      assert.deepEqual(current.all("SELECT * FROM task_work ORDER BY task"), expected, "immutable work journal");
      for (const task of tasks) {
        const work = workState(current, task);
        assert.equal(claimed(work, Date.now()), false);
        assert.equal(work.claim.target, undefined);
      }
      assert.deepEqual(readyTasks(current, id).map(row => row.id), tasks.slice(0, 1));
      const renewed = { ...workState(current, tasks[0]), work_revision: 2, claim: { worker: "new", generation: 2, expires: Date.now() + 600000 } };
      current.write(() => saveWork(current, { task: tasks[0], project: id, action: "claim" }, renewed));
      assert.ok(claimed(workState(current, tasks[0]), Date.now()));
    }
  } finally { other.close(); }
});

test("P07: another connection changing a cached history object blocks the next edit", t => {
  const { db, dir, id, item: entry } = setup(t);
  const writer = new DatabaseSync(path.join(dir, "astwerk.db"));
  writer.exec("UPDATE history_objects SET json = replace(json, 'Lernkarte', 'Fehler')");
  writer.close();
  assert.throws(() => addItem(db, id, { title: "Do not commit" }), /Historie/);
  assert.equal(item(db, entry).title, "Lernkarte");
  assert.equal(db.get("SELECT count(*) AS n FROM items").n, 1);
});

test("R1: stale deletes of restored templates and temporary entries conflict on a second connection", async t => {
  const { dir, db, id } = setup(t), reader = openWorkspace(dir);
  try {
    addItem(db, id, { kind: "topic", title: "Branch" });
    const draft = addTemporary(db, id, { title: "before" });
    db.run("INSERT INTO templates(kind, name, source_project, content, created_at, updated_at) VALUES ('project','Original',?,'{}','x','x')", id);
    const copy = await createBackup(dir);
    const edited = updateTemporary(reader, id, draft.id, { title: "changed" }, draft.revision);
    const copyId = reader.get("SELECT id FROM templates").id;
    reader.run("UPDATE templates SET name = 'Changed', revision = 2 WHERE id = ?", copyId);
    const removeDraft = () => deleteTemporary(reader, id, draft.id, edited.revision);
    const removeTemplate = () => deleteTemplate(reader, copyId, 2);
    removeDraft();
    removeTemplate();
    await live(dir, copy);
    assert.throws(removeDraft, { status: 409 });
    assert.throws(removeTemplate, { status: 409 });
    assert.equal(reader.get("SELECT title FROM temporary_items").title, "before");
    assert.equal(reader.get("SELECT name FROM templates").name, "Original");
  } finally { reader.close(); }
});

test("X04/X09: explicitly partial restoration still rescues notes if learning or the entire files folder is gone", async t => {
  const { dir, db, id, item, dest } = setup(t);
  markRead(db, id, { item, read: true });
  attach(db, id, pdf("missing"));
  const copy = await createBackup(dir);
  fs.renameSync(path.join(copy.path, "files"), path.join(copy.path, "aside"));
  fs.unlinkSync(path.join(copy.path, "learning.db"));
  assert.throws(() => restoreCopy(copy.path, dest));
  const result = restoreCopy(copy.path, dest, { allowDamaged: true });
  assert.deepEqual(result.damaged.sort(), ["learning.db", "missing.pdf"]);
  const current = openWorkspace(dest);
  try { assert.equal(current.get("SELECT count(*) AS n FROM items").n, 2); } finally { current.close(); }
});

test("X04: a bad destination cannot be mistaken for an already missing source file", async t => {
  const { dir, db, id, dest } = setup(t), [entry] = attach(db, id, pdf("good"));
  const copy = await createBackup(dir), original = fs.copyFileSync;
  const mock = t.mock.method(fs, "copyFileSync", (from, to, ...args) => {
    original(from, to, ...args);
    if (path.basename(to) === entry.file) fs.writeFileSync(to, "broken");
  });
  try { assert.throws(() => restoreCopy(copy.path, dest, { allowDamaged: true }), /good.pdf/); }
  finally { mock.mock.restore(); }
  assert.ok(!fs.existsSync(dest));
});

test("X08/R06: backup destination markers cannot overwrite unrelated data or redirect writes", async t => {
  const { dir, temp } = setup(t), root = path.join(temp, "disk"), other = path.join(temp, "notes");
  const marker = path.join(root, ".astwerk-backup-target-" + fs.readFileSync(path.join(dir, ".astwerk-backup-series"), "utf8"));
  fs.mkdirSync(root);
  for (const kind of ["symlink", "link", "file"]) {
    fs.writeFileSync(other, "keep");
    if (kind === "file") fs.writeFileSync(marker, "keep");
    else if (kind === "link") fs.linkSync(other, marker);
    else fs.symlinkSync(other, marker);
    assert.throws(() => changeRoot(dir, root), { status: 400 });
    assert.equal(fs.readFileSync(other, "utf8"), "keep");
    assert.equal(fs.readFileSync(marker, "utf8"), "keep");
    fs.unlinkSync(marker);
  }
  changeRoot(dir, root);
  changeRoot(dir, root);
  assert.equal(backupRoot(dir), root);
  fs.unlinkSync(marker);
  fs.symlinkSync(other, marker);
  await assert.rejects(createBackup(dir), { status: 503 });
  assert.equal(backupRoot(dir, { reachable: true }), path.join(dir, "backups"));
});

test("X08/P05: old lookalike folders on a shared disk survive backup cleanup", async t => {
  const { dir, temp } = setup(t), root = path.join(temp, "disk");
  changeRoot(dir, root);
  const old = new Date(Date.now() - 3 * 86400000);
  const folders = [".astwerk-backup-archive", ".astwerk-retired-summer", ".astwerk-write-test-XZa456",
    ".astwerk-live-restore-Abc321", ".astwerk-backup-pins-" + randomUUID() + "-abc123"].map(name => path.join(root, name));
  for (const folder of folders) {
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, "notes"), "mine");
    fs.utimesSync(folder, old, old);
  }
  await createBackup(dir);
  for (const folder of folders) assert.equal(fs.readFileSync(path.join(folder, "notes"), "utf8"), "mine");
});

test("X08: renamed pre-update backups and folders with user additions survive retention", async t => {
  const { dir } = setup(t);
  const next = day => createBackup(dir, { kind: "before-update", at: new Date(Date.UTC(2026, 2, day)) });
  const a = await next(1), kept = path.join(path.dirname(a.path), "meine-kopie");
  fs.renameSync(a.path, kept);
  const b = await next(2), mine = path.join(b.path, "mine.md");
  fs.writeFileSync(mine, "keep");
  const c = await next(3), nested = path.join(c.path, "files", "other.txt");
  fs.writeFileSync(nested, "keep");
  const d = await next(4), renamed = d.path + "-cafebabe";
  fs.renameSync(d.path, renamed);
  for (let day = 5; day <= 8; day++) await next(day);
  assert.ok(fs.existsSync(kept));
  assert.ok(fs.existsSync(renamed));
  for (const name of [mine, nested]) assert.equal(fs.readFileSync(name, "utf8"), "keep");
});

test("R06/P05: linked attachment parents cannot acquire backup subfolders", t => {
  const { dir, temp } = setup(t), alias = path.join(temp, "alias");
  fs.symlinkSync(path.join(dir, "files"), alias, "dir");
  assert.throws(() => changeRoot(dir, path.join(alias, "nested", "more")), { status: 400 });
  assert.ok(!fs.existsSync(path.join(dir, "files", "nested")));
});

test("X09/R10: malformed backup settings never switch to a different directory silently", t => {
  const { dir } = setup(t);
  for (const root of [null, 0, "relative", [], { toString: "x" }]) {
    fs.writeFileSync(path.join(dir, "backup-settings.json"), JSON.stringify({ root }));
    assert.throws(() => backupRoot(dir), { status: 400 });
  }
});

test("X04/R5/R6: a later loss or equal-size corruption cannot become the latest healthy backup", async t => {
  const { dir, db, id } = setup(t), [file] = attach(db, id, pdf("label"));
  const at = day => new Date(Date.UTC(2026, 2, day)), copy = day => createBackup(dir, { at: at(day) });
  const healthy = await copy(1), gone = await copy(2), changed = await copy(3), broken = await copy(4);
  fs.unlinkSync(path.join(gone.path, "files", file.file));
  const destination = path.join(changed.path, "files", file.file);
  const bytes = fs.readFileSync(destination);
  bytes[bytes.length - 1] ^= 1;
  fs.writeFileSync(destination, bytes);
  fs.writeFileSync(path.join(broken.path, "astwerk.db"), "damaged");
  const result = listBackups(dir);
  assert.equal(result.latest, healthy.manifest.createdAt);
  for (const bad of [changed, gone]) {
    const key = path.basename(bad.path);
    assert.deepEqual(result.backups.find(entry => entry.id === key).damaged, ["label.pdf"]);
    assert.throws(() => previewBackup(dir, key), /label\.pdf/);
  }
  assert.equal(previewBackup(dir, path.basename(healthy.path)).confirmation, fingerprint(healthy.manifest));
  fs.unlinkSync(path.join(healthy.path, "files", file.file));
  assert.equal(listBackups(dir).latest, null);
});

for (const kind of ["daily", "before-update"]) test("X04/X08: " + kind + " retention keeps enough intact backups, even after unnoticed damage", async t => {
  const { dir, db, id } = setup(t), [file] = attach(db, id, pdf("needed"));
  const next = day => createBackup(dir, { kind, at: new Date(Date.UTC(2026, 2, day + 1)) });
  const oldest = await next(1), bad = await next(2), limit = kind === "daily" ? 7 : 3;
  fs.unlinkSync(path.join(bad.path, "files", file.file));
  for (let day = 3; day <= limit + 1; day++) await next(day);
  assert.ok(fs.existsSync(oldest.path), "a damaged backup does not count towards retention");
  await next(limit + 2);
  assert.ok(!fs.existsSync(oldest.path), "normal pruning resumes after enough intact copies");
  assert.ok(fs.existsSync(bad.path), "leave partial recovery to the owner");
});

test("X08/R06: an extra file matching an internal name is not consent to remove it", async t => {
  const { dir } = setup(t);
  const next = day => createBackup(dir, { kind: "before-update", at: new Date(Date.UTC(2026, 2, day)) });
  const a = await next(1), b = await next(2);
  const extras = [path.join(a.path, "files", "1".repeat(64)), path.join(b.path, "learning.db")];
  for (const file of extras) fs.writeFileSync(file, "mine", { flag: "wx" });
  for (let day = 3; day <= 6; day++) await next(day);
  for (const file of extras) assert.equal(fs.readFileSync(file, "utf8"), "mine");
});
