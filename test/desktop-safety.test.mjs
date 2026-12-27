import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openApp } from "../src/server/app.mjs";
import { exportFolder, exportZip, importZip } from "../src/server/archives.mjs";
import { changeRoot, createBackup } from "../src/server/backups.mjs";
import { digestOf, readBlob } from "../src/server/blobs.mjs";
import { browserChat } from "../src/server/browser-chat.mjs";
import { aiCaller, invoke } from "../src/server/calls.mjs";
import { attach, saveFile } from "../src/server/capture.mjs";
import { applyChanges } from "../src/server/changes.mjs";
import { connector } from "../src/server/connect.mjs";
import { WEB, allow, change, grantOf, prepareGrant, revoke } from "../src/server/connections.mjs";
import { exportProject, importProject } from "../src/server/exchange.mjs";
import { MAX_UPLOAD, readLocalFile, stageUpload } from "../src/server/file-input.mjs";
import { boardHandler } from "../src/server/http.mjs";
import { addItem, items, link, updateItem } from "../src/server/items.mjs";
import { OPERATIONS } from "../src/server/operations.mjs";
import { createProject, updateProject } from "../src/server/projects.mjs";
import { restoreCopy } from "../src/server/restore.mjs";
import { readTextFile, saveTextFile } from "../src/server/text-files.mjs";
import { verify } from "../src/server/timeline.mjs";
import { delegationFor, saveState, saveWork, taskBasis, workState } from "../src/server/work.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";
import { byPosition } from "../src/shared/vocabulary.mjs";

process.env.ASTWERK_ENV = "test";

function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-safety-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const db = openWorkspace(path.join(home, "data"));
  t.after(() => db.close());
  const { id } = createProject(db, "One");
  const apps = connector(db, { options: { home, env: { PATH: home }, platform: "linux" }, start: { command: "fake", args: [] } });
  return { db, home, id, apps };
}

test("R09: rejected reconnect does not widen existing permission", async t => {
  const { db, home, id, apps } = setup(t);
  allow(db, "cursor", { write: false, projects: [id] });
  const read = grantOf(db, "cursor"), before = read();
  fs.mkdirSync(path.join(home, ".cursor"));
  fs.writeFileSync(path.join(home, ".cursor/mcp.json"), "invalid");
  await assert.rejects(apps.connect({ app: "cursor", access: { write: true, history: true, projects: null } }), { status: 409 });
  assert.deepEqual(read(), before);
});

test("R08/R09: failing CLI preserves old config and never sees wider access", { skip: process.platform === "win32" }, async t => {
  const { db, apps, home } = setup(t);
  const old = '[mcp_servers.astwerk]\ncommand = "old"\nargs = []\n';
  const file = path.join(home, ".codex/config.toml");
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, old);
  allow(db, "codex", { write: false, projects: null });
  fs.writeFileSync(path.join(home, "codex"), `#!/bin/sh
if [ "$2" = remove ]; then
  : > "$CODEX_HOME/config.toml"
  exit 0
fi
cp "$HOME/data/verbindungen/codex.json" "$HOME/observed"
exit 1
`, { mode: 0o700 });
  await assert.rejects(apps.connect({ app: "codex", access: { write: true, projects: null } }), { status: 502 });
  assert.equal(fs.readFileSync(file, "utf8"), old);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, "observed"))).write, false);
});

test("R01: a foreign entry and a missing entry give the same response", t => {
  const { db, id } = setup(t), other = createProject(db, "Other");
  const entry = addItem(db, other.id, { title: "Hidden" });
  for (const key of [entry.id, entry.id + 1]) {
    assert.throws(() => applyChanges(db, id, { operations: [{ op: "trash", id: key }] }, { actor: "Test" }),
      { status: 404, message: `Eintrag #${key} nicht gefunden` });
  }
  assert.equal(items(db, other.id).length, 1);
});

test("X08: a clock rollback cannot prune the new daily backup", async t => {
  const { db } = setup(t);
  for (let month = 1; month <= 9; month++) await createBackup(db.dir, { kind: "daily", at: new Date(Date.UTC(2026, month, 5)) });
  const copy = await createBackup(db.dir, { kind: "daily", at: new Date("2025-01-01") });
  assert.ok(fs.existsSync(path.join(copy.path, "manifest.json")));
});

test("X07: default Markdown ZIP keeps age order independent of filenames", async t => {
  const { db, home, id } = setup(t);
  for (const title of ["Z", "A", "B"]) addItem(db, id, { title });
  const zip = path.join(home, "order.zip");
  for await (const chunk of exportZip(db, id)) fs.appendFileSync(zip, chunk);
  const { projects: [copy] } = await importZip(db, zip);
  assert.deepEqual(items(db, copy.id).sort(byPosition).map(x => x.title), ["Z", "A", "B"]);
});

test("F15: editing a CSV preserves LF inside a cell and CRLF between rows", t => {
  const { db, id } = setup(t), csv = 'id,text\r\n1,"first\nsecond"\r\n';
  const [entry] = attach(db, id, { name: "test.csv", bytes: Buffer.from(csv) });
  const { file, text } = readTextFile(db, entry.id);
  const result = saveTextFile(db, entry.id, { file, text: text.replace("first", "new") });
  assert.equal(readBlob(db, result).toString(), csv.replace("first", "new"));
});

test("P12: reject newer workspaces without changing their SQLite header", t => {
  const { home } = setup(t), dir = path.join(home, "future"), file = path.join(dir, "astwerk.db");
  fs.mkdirSync(dir);
  const sql = new DatabaseSync(file);
  sql.exec("CREATE TABLE future (id INTEGER); PRAGMA user_version=999");
  sql.close();
  const before = fs.readFileSync(file);
  assert.throws(() => openWorkspace(dir), /Schema/);
  assert.ok(before.equals(fs.readFileSync(file)));
});

test("R13: refuse a different file opened after path validation", t => {
  const { db, home } = setup(t), file = path.join(home, "note.txt"), other = path.join(db.dir, "private.txt");
  fs.writeFileSync(file, "ok");
  fs.writeFileSync(other, "private");
  const open = fs.openSync;
  t.mock.method(fs, "openSync", (target, flags) => open(target === file ? other : target, flags));
  assert.throws(() => readLocalFile(file, { roots: [home], closed: db.dir, limit: 100 }), { status: 403 });
});

test("R09: a pending connection cannot undo a revocation", async t => {
  const { db, home } = setup(t);
  const apps = connector(db, { options: { home, env: {}, platform: "linux" }, start: { command: "fake", args: [] },
    open: async () => { revoke(db, "claude-desktop"); return true; } });
  fs.mkdirSync(path.join(home, ".config/Claude"), { recursive: true });
  allow(db, "claude-desktop", { write: false, projects: null });
  await assert.rejects(apps.connect({ app: "claude-desktop", access: { write: true, projects: null } }), { status: 409 });
  assert.throws(grantOf(db, "claude-desktop"), { status: 403 });
});

test("P10: unavailable attachments are named, partial folder recovery is explicit", t => {
  const { db, home, id } = setup(t), name = "important.pdf";
  const [entry] = attach(db, id, { name, bytes: Buffer.from("%PDF-1.4 test") });
  addItem(db, id, { title: "Keep", body: "Unique content" });
  const target = path.join(home, "export"), file = path.join(db.files, entry.file);
  for (const corrupt of [true, false]) {
    if (corrupt) fs.writeFileSync(file, "broken");
    else fs.unlinkSync(file);
    assert.throws(() => exportProject(db, id, { json: true }), /important\.pdf/);
    assert.throws(() => exportFolder(db, id, target), /important\.pdf/);
    assert.equal(fs.existsSync(target), false);
  }
  assert.throws(() => exportFolder(db, id, target, { allowDamaged: true }), /Unvollständig.*important\.pdf/);
  const files = fs.readdirSync(target, { recursive: true });
  assert.equal(files.some(f => f.endsWith(".astwerk.json")), false);
  assert.match(fs.readFileSync(path.join(target, "Keep.md"), "utf8"), /Unique content/);
  assert.match(fs.readFileSync(path.join(target, "_Astwerk/FEHLENDE-DATEIEN.txt"), "utf8"), /important\.pdf/);
});

test("X06: exact JSON round trip preserves original dates", t => {
  const { db, id } = setup(t);
  addItem(db, id, { title: "Earlier" });
  const at = "2021-01-02T03:04:05.000Z";
  for (const table of ["items", "projects"]) db.run(`UPDATE ${table} SET created_at=?, updated_at=?`, at, at);
  const copy = importProject(db, exportProject(db, id));
  for (const row of [copy, ...items(db, copy.id)]) assert.deepEqual([row.created, row.updated], [at, at]);
});

test("P11: moving a placed entry records a move despite position reset", t => {
  const { db, id } = setup(t), topic = addItem(db, id, { kind: "topic", title: "Topic" });
  const entry = addItem(db, id, { title: "Move" });
  db.write(() => { db.run("UPDATE items SET position=1 WHERE id=?", entry.id); db.touch(id, "Du", "Position"); });
  updateItem(db, entry.id, { parent: topic.id });
  assert.equal(db.get("SELECT op FROM history_changes ORDER BY id DESC LIMIT 1").op, "moved");
});

test("P12: damaged database names available backup without replacing anything", async t => {
  const { db, home } = setup(t), copy = await createBackup(db.dir);
  const dir = path.join(home, "damaged");
  fs.mkdirSync(dir);
  fs.copyFileSync(path.join(db.dir, ".astwerk-backup-series"), path.join(dir, ".astwerk-backup-series"));
  fs.cpSync(path.join(db.dir, "backups"), path.join(dir, "backups"), { recursive: true });
  fs.writeFileSync(path.join(dir, "astwerk.db"), "damaged");
  assert.throws(() => openWorkspace(dir), error => error.message.includes(path.basename(copy.path)) && error.status === 409);
  assert.equal(fs.readFileSync(path.join(dir, "astwerk.db"), "utf8"), "damaged");
});

test("M5: only the new exclusive board clears an orphaned analysis", t => {
  const { db, id } = setup(t), options = { start: { command: "fake", args: [] } };
  const reserve = () => db.run("INSERT OR REPLACE INTO assistant_state(project_id, lease, expires) VALUES (?, 'running', ?)", id, Date.now() + 120000);
  const lease = () => db.get("SELECT lease FROM assistant_state").lease;
  reserve();
  const app = openApp(db.dir, options);
  try {
    assert.equal(lease(), null);
    reserve();
    assert.throws(() => openApp(db.dir, options), /bereits geöffnet/);
    assert.equal(lease(), "running");
  } finally { app.close(); }
});

test("R12: a single owner cannot occupy every upload slot or byte", t => {
  const begin = (db, id, owner, size) => db.write(() => stageUpload(db, owner,
    { op: "begin", project: id, size, sha256: "a".repeat(64) }, () => id));
  for (const [size, count] of [[1, 10], [MAX_UPLOAD, 1]]) {
    const { db, id } = setup(t);
    for (let i = 0; i < count; i++) begin(db, id, "first", size);
    assert.throws(() => begin(db, id, "first", size), { status: 409 });
    assert.ok(begin(db, id, "second", size).token);
  }
});

test("F15: mixed endings with ambiguous edits cannot silently change the original", t => {
  // Two different record separators, in addition to the LF in the cell.
  const { db, id } = setup(t), csv = 'id,text\r\n1,"first\nsecond"\r';
  const [entry] = attach(db, id, { name: "test.csv", bytes: Buffer.from(csv) });
  const { file, text } = readTextFile(db, entry.id);
  assert.throws(() => saveTextFile(db, entry.id, { file, text: text + "2,new\n" }), { status: 409 });
  assert.equal(readBlob(db, items(db, id)[0]).toString(), csv);
});

test("P07: only a fully verifiable history checksum can be repaired on write", async t => {
  const { db, id } = setup(t);
  const a = addItem(db, id, { title: "Keep" }), b = addItem(db, id, { title: "Edit" });
  db.run("UPDATE history_objects SET hash='broken' WHERE id=(SELECT min(id) FROM history_objects)");
  const second = openWorkspace(db.dir);
  t.after(() => second.close());
  updateItem(second, b.id, { title: "Changed" });
  assert.deepEqual(verify(second, id), []);
  assert.equal(items(second, id).find(entry => entry.id === a.id).title, "Keep");
  assert.match(db.get("SELECT summary FROM history_log WHERE summary LIKE '%Prüfsumme%'").summary, /Prüfsumme/);
  await createBackup(db.dir);
});

test("P07: altered content must not be blessed by a backup or a later write", async t => {
  const { db, id } = setup(t);
  addItem(db, id, { title: "Keep" });
  db.run("UPDATE history_objects SET json = replace(json,'Keep','Lost')");
  await assert.rejects(createBackup(db.dir), /Historie/);
  const second = openWorkspace(db.dir);
  t.after(() => second.close());
  assert.throws(() => addItem(second, id, { title: "Next" }), { status: 409 });
  assert.deepEqual(items(second, id).map(row => row.title), ["Keep"]);
});

test("R10: malformed permission files never grant access or hide other connections", t => {
  const { db, apps } = setup(t);
  allow(db, "cursor", { write: false, projects: null });
  for (const content of ["", "{}", '{"write":"false","projects":null}', '{"write":true,"history":false}']) {
    fs.writeFileSync(path.join(db.dir, "verbindungen/codex.json"), content);
    assert.throws(grantOf(db, "codex"), { status: 403 });
    assert.deepEqual(apps.state().grants.map(grant => grant.app), ["cursor"]);
    assert.match(apps.state().apps.find(app => app.id === "codex").problem, /Freigabe/);
  }
  revoke(db, "codex");
  assert.equal(apps.state().apps.find(app => app.id === "codex").problem, null);
});

test("R10: a directory instead of a settings file refuses setup without a grant", async t => {
  const { home, apps, db } = setup(t);
  fs.mkdirSync(path.join(home, ".cursor/mcp.json"), { recursive: true });
  await assert.rejects(apps.connect({ app: "cursor", access: { write: true, projects: null } }), { status: 409 });
  assert.throws(grantOf(db, "cursor"), { status: 403 });
});

test("R09: reconnect without access cannot widen an existing choice", async t => {
  const { db, apps, id } = setup(t);
  allow(db, "cursor", { write: false, projects: [id] });
  const read = grantOf(db, "cursor"), before = read();
  await apps.connect({ app: "cursor" });
  assert.deepEqual(read(), before);
});

test("R10: unreadable local file yields a permission error", t => {
  const { db, home } = setup(t), file = path.join(home, "note.txt");
  fs.writeFileSync(file, "text");
  const open = fs.openSync;
  t.mock.method(fs, "openSync", (target, flags) => {
    if (target === file) throw Object.assign(new Error("denied"), { code: "EACCES" });
    return open(target, flags);
  });
  assert.throws(() => readLocalFile(file, { roots: [home], closed: db.dir }), { status: 403 });
});

test("P07: legacy backup with valid outer digest but invalid history is refused", async t => {
  const { db, id, home } = setup(t);
  addItem(db, id, { title: "Keep" });
  const copy = await createBackup(db.dir), file = path.join(copy.path, "astwerk.db");
  const sql = new DatabaseSync(file);
  sql.exec("UPDATE history_versions SET manifest='bad' WHERE version=1");
  sql.close();
  copy.manifest.database.sha256 = digestOf(file);
  copy.manifest.database.bytes = fs.statSync(file).size;
  fs.writeFileSync(path.join(copy.path, "manifest.json"), JSON.stringify(copy.manifest));
  const destination = path.join(home, "restore");
  assert.throws(() => restoreCopy(copy.path, destination), /Historie/);
  assert.equal(fs.existsSync(destination), false);
});

test("R09: cancelling a first setup invalidates its pending consent", async t => {
  const { db, home } = setup(t);
  const apps = connector(db, { options: { home, env: {}, platform: "linux" }, start: { command: "fake", args: [] },
    open: async () => { revoke(db, "claude-desktop"); return true; } });
  fs.mkdirSync(path.join(home, ".config/Claude"), { recursive: true });
  await assert.rejects(apps.connect({ app: "claude-desktop", access: { write: true, projects: null } }), { status: 409 });
  assert.throws(grantOf(db, "claude-desktop"), { status: 403 });
});

test("R08: failed Claude setup does not overwrite intervening configuration edits", { skip: process.platform === "win32" }, async t => {
  const { apps, home } = setup(t);
  const file = path.join(home, ".claude.json");
  const old = '{"mcpServers":{"astwerk":{"command":"old","args":[]}}}';
  fs.writeFileSync(file, old);
  fs.writeFileSync(path.join(home, "claude"), `#!/bin/sh
if [ "$2" = remove ]; then
  echo '{}' > "$HOME/.claude.json"
  exit 0
fi
echo '{"user":42}' > "$HOME/.claude.json"
exit 1
`, { mode: 0o700 });
  await assert.rejects(apps.connect({ app: "claude-code", access: { write: true, projects: null } }), { status: 502, message: /Vorherige Fassung/ });
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { user: 42 });
  const backup = fs.readdirSync(home).find(name => name.startsWith(".claude.json.vor-astwerk-"));
  assert.equal(fs.readFileSync(path.join(home, backup), "utf8"), old);
});

test("P12: a shared backup target must not suggest a different workspace", async t => {
  const { db, home } = setup(t), shared = path.join(home, "shared");
  const other = openWorkspace(path.join(home, "other"));
  t.after(() => other.close());
  for (const workspace of [db, other]) changeRoot(workspace.dir, shared);
  const own = await createBackup(db.dir, { at: new Date("2026-01-02") });
  const foreign = await createBackup(other.dir, { at: new Date("2026-01-03") });
  const broken = path.join(home, "broken");
  fs.mkdirSync(broken);
  for (const name of ["backup-settings.json", ".astwerk-backup-series"]) fs.copyFileSync(path.join(db.dir, name), path.join(broken, name));
  fs.writeFileSync(path.join(broken, "astwerk.db"), "damaged");
  assert.throws(() => openWorkspace(broken), error => error.message.includes(own.path) && !error.message.includes(foreign.path));
});

test("K03: only a deliberate Board completion can release held work without certifying it", async t => {
  const { db, id } = setup(t);
  for (const extra of [{ claim: { expires: Date.now() + 600000 } }, { claim: { expires: 1 }, critical: true }, {}]) {
    const task = addItem(db, id, { kind: "task", title: "Check" }).id;
    const state = { ...workState(db, task), work_revision: 1, criteria: ["Review"], ...extra };
    db.write(() => saveWork(db, { task, project: id, action: "claim" }, state));
    db.write(() => saveState(db, id, { delegations: [{ task, epoch: 0, merge: true, deploy: true, basis: taskBasis(db, task) }] }));
    assert.deepEqual(delegationFor(db, id, task).release, { merge: true, deploy: true });
    const done = previous => boardHandler(db)({
      method: "PATCH", headers: {},
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ status: "done", previous: { status: previous } })); },
    }, { writeHead() {}, end() {} }, new URL("/api/items/" + task, "http://localhost"));
    assert.throws(() => updateItem(db, task, { status: "done", ownerCompletion: true }, { actor: "Du" }), /task_progress/);
    await assert.rejects(done("done"), { status: 409 });
    assert.deepEqual(workState(db, task), state);
    await done("open");
    assert.deepEqual(delegationFor(db, id, task).release, { merge: false, deploy: false });
    assert.equal(items(db, id).find(entry => entry.id === task).status, "done");
    assert.equal(workState(db, task).claim, undefined);
    assert.deepEqual(workState(db, task).criteria, ["Review"]);
    assert.equal(workState(db, task).stage, "open");
  }
});

test("K04: block cycles fail atomically, unrelated links are allowed", t => {
  const { db, id } = setup(t);
  const [a, b, c] = ["A", "B", "C"].map(title => addItem(db, id, { title, kind: "task" }).id);
  link(db, a, b, "blocks");
  link(db, b, c, "blocks");
  link(db, c, a);
  const before = db.all("SELECT * FROM links");
  for (const from of [b, c]) assert.throws(() => link(db, from, a, "blocks"), /Kreis/);
  assert.deepEqual(db.all("SELECT * FROM links"), before);
});

test("F13: BibTeX capture keeps untitled entries alongside titled ones", t => {
  const { db, id } = setup(t);
  const bytes = Buffer.from("@misc{din,year=2018,note={DIN 4109}}\n@book{a,title={Title}}");
  const entries = attach(db, id, { name: "sources.bib", bytes });
  assert.deepEqual(entries.map(row => row.title), ["Ohne Titel", "Title"]);
  assert.equal(entries[0].bibliography.note, "DIN 4109");
});

test("K02: a second connection can write during a search, a concurrent revocation withholds results", async t => {
  const { db, id } = setup(t), other = openWorkspace(db.dir);
  t.after(() => other.close());
  other.sql.exec("PRAGMA busy_timeout=0");
  const search = OPERATIONS.find(op => op.name === "search");
  const read = during => invoke(aiCaller(db), { ...search, run(call, args) {
    const value = search.run(call, args);
    during();
    return value;
  } }, { project: id }, { actor: "Audit" });
  await read(() => other.sql.exec("BEGIN IMMEDIATE; ROLLBACK"));
  await assert.rejects(read(() => updateProject(other, id, { aiAccess: "none" })), { status: 403 });
  assert.equal(db.get("SELECT calls FROM clients WHERE name='Audit'").calls, 2);
});

test("R06/R13: a second directory identity and a hard link cannot expose closed files", { skip: process.platform !== "linux" }, t => {
  const { db, home } = setup(t), alias = path.join(home, "DATA"), file = path.join(alias, "note");
  fs.mkdirSync(alias);
  fs.writeFileSync(file, "synthetic");
  const read = target => readLocalFile(target, { roots: [home], closed: db.dir });
  const stat = fs.statSync;
  // Simulate aliasing of directory names on a case-insensitive volume.
  const mock = t.mock.method(fs, "statSync", (target, ...args) => stat(target === alias ? db.dir : target, ...args));
  assert.throws(() => read(file), { status: 403 });
  mock.mock.restore();
  assert.equal(read(file).toString(), "synthetic");
  fs.linkSync(file, path.join(db.dir, "private"));
  assert.throws(() => read(file), { status: 403 });
});

test("K02/R01: revocation during asynchronous file extraction withholds the result", async t => {
  const { db, id } = setup(t);
  const bytes = Buffer.from("synthetic");
  const file = saveFile(db, id, { name: "test.txt", bytes }, { limit: bytes.length });
  const operation = OPERATIONS.find(op => op.name === "read_files");
  const pending = invoke(aiCaller(db), operation, { ids: [file.id] }, { actor: "Audit" });
  updateProject(db, id, { aiAccess: "none" });
  await assert.rejects(pending, { status: 403 });
});

test("K02/R01: a failed asynchronous read cannot disclose attachment errors after revocation", async t => {
  const { db, id } = setup(t), bytes = Buffer.from("synthetic");
  const file = saveFile(db, id, { name: "test.txt", bytes }, { limit: bytes.length });
  const operation = OPERATIONS.find(op => op.name === "read_files");
  const interrupted = { ...operation, run(...args) {
    fs.unlinkSync(path.join(db.files, file.file));
    const pending = operation.run(...args);
    updateProject(db, id, { aiAccess: "none" });
    return pending;
  } };
  await assert.rejects(invoke(aiCaller(db), interrupted, { ids: [file.id] }, { actor: "Audit" }),
    { status: 403, message: "Freigabe oder Bestand wurde während des Lesens geändert." });
});

test("R13: local attachment changing during the read is refused", t => {
  const { db, home } = setup(t), file = path.join(home, "growing");
  fs.writeFileSync(file, "old");
  const read = fs.readSync;
  let changed = false;
  t.mock.method(fs, "readSync", (...args) => {
    const bytes = read(...args);
    if (!changed) fs.appendFileSync(file, "new");
    changed = true;
    return bytes;
  });
  assert.throws(() => readLocalFile(file, { roots: [home], closed: db.dir }), { status: 409 });
});

test("P09: full disk at startup identifies the affected folder and preserves the workspace", t => {
  const { home } = setup(t), dir = path.join(home, "other");
  const first = openWorkspace(dir);
  const { id } = createProject(first, "Kept");
  addItem(first, id, { title: "Keep" });
  first.close();
  const mkdir = fs.mkdirSync;
  const mock = t.mock.method(fs, "mkdirSync", (target, options) => {
    if (target === path.join(dir, "files")) throw Object.assign(new Error("full"), { code: "ENOSPC" });
    return mkdir(target, options);
  });
  assert.throws(() => openWorkspace(dir), error => error.status === 507 && error.message.includes(dir));
  mock.mock.restore();
  const next = openWorkspace(dir);
  assert.equal(items(next, id)[0].title, "Keep");
  next.close();
});

test("K02: a read cannot be logged as successful against a newer project revision", async t => {
  const { db, id } = setup(t), other = openWorkspace(db.dir);
  t.after(() => other.close());
  const search = OPERATIONS.find(op => op.name === "search");
  await assert.rejects(invoke(aiCaller(db), { ...search, run(call, args) {
    const value = search.run(call, args);
    addItem(other, id, { title: "Concurrent" });
    return value;
  } }, { project: id }, { actor: "Audit" }), { status: 409 });
  assert.equal(items(db, id)[0].title, "Concurrent");
  assert.equal(db.get("SELECT outcome FROM history_events WHERE operation = 'search'").outcome, "error");
});

test("R09: first setup and permission changes require an explicit project scope", async t => {
  const { db, id, apps } = setup(t);
  await assert.rejects(apps.connect({ app: "cursor" }), { status: 400 });
  assert.throws(grantOf(db, "cursor"), { status: 403 });
  allow(db, "cursor", { write: false, projects: [id] });
  const read = grantOf(db, "cursor"), previous = read();
  assert.throws(() => change(db, "cursor", { write: true }), { status: 400 });
  assert.deepEqual(read(), previous);
});

test("R09: a pending browser approval cannot survive cancellation or restore", t => {
  const { db, id } = setup(t);
  const pending = () => prepareGrant(db, WEB, { write: true, projects: [id] });
  const cancelled = pending();
  revoke(db, WEB);
  assert.throws(cancelled, { status: 409 });
  const stale = pending();
  db.write(() => db.run("INSERT OR REPLACE INTO id_floor(kind, floor) VALUES ('restore', ?)", db.generation() + 1));
  assert.throws(stale, { status: 409 });
  assert.throws(grantOf(db, WEB), { status: 403 });
});

function syntheticBrowser(t, respond) {
  const { db, id } = setup(t), closing = new AbortController();
  const old = process.env.ASTWERK_RELAY_URL;
  process.env.ASTWERK_RELAY_URL = "https://relay.invalid";
  t.after(() => {
    closing.abort();
    if (old === undefined) delete process.env.ASTWERK_RELAY_URL;
    else process.env.ASTWERK_RELAY_URL = old;
  });
  t.mock.method(globalThis, "fetch", async (url, options) => respond(url.split("/").pop(), options));
  const browser = browserChat(db, closing.signal, () => false);
  return { browser, pair: () => browser.pair({ access: { write: false, projects: [id] } }) };
}
const pairing = now => Response.json({ secret: "s".repeat(43), code: "ABCD-EFGH-JKLM", expires: now + 300000 },
  { headers: { Date: new Date(now).toUTCString() } });

test("N08/N13: clock skew uses relay time and a conflicting poll stops locally", async t => {
  const { browser, pair } = syntheticBrowser(t, route => route === "start" ? pairing(Date.now() + 75000) : new Response(null, { status: 409 }));
  const result = await pair();
  assert.ok(result.expires > Date.now() + 290000 && result.expires <= Date.now() + 300000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(browser.state().browser.status, "inactive");
});

test("N04: retry only the same reply, never the request", async t => {
  const replies = [];
  let polls = 0;
  const { pair } = syntheticBrowser(t, (route, options) => {
    if (route === "start") return pairing(Date.now());
    if (route === "poll" && !polls++) return Response.json({ active: true, write: false, request: {
      id: "x".repeat(43), body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    } });
    if (route === "reply") {
      replies.push(options.body);
      if (replies.length === 1) throw new Error("transport interrupted");
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 409 });
  });
  await pair();
  for (let i = 0; i < 50 && replies.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(replies.length, 2);
  assert.equal(replies[0], replies[1]);
  assert.equal(JSON.parse(replies[0]).status, 200);
});

test("R09/R2: a stale settings dialog cannot broaden a narrowed grant or reuse a restored project ID", t => {
  const { db, id, apps } = setup(t);
  allow(db, "cursor", { write: true, projects: null });
  const old = apps.state().grants.find(g => g.app === "cursor");
  const access = { write: true, history: true, projects: [id], expectedGrant: old.revision, generation: db.generation() };
  change(db, "cursor", { write: false, projects: [id] });
  assert.throws(() => change(db, "cursor", access), { status: 409 });
  const current = apps.state().grants.find(g => g.app === "cursor");
  db.write(() => db.run("INSERT OR REPLACE INTO id_floor(kind, floor) VALUES ('restore', ?)", db.generation() + 1));
  assert.throws(() => change(db, "cursor", { ...access, expectedGrant: current.revision }), { status: 409 });
  assert.equal(grantOf(db, "cursor")().writes, false);
});

test("R2: restore during the request body blocks non-SQL permission changes", async t => {
  const { db, id, apps } = setup(t);
  allow(db, "cursor", { write: false, projects: [id] });
  const req = { method: "PATCH", headers: {}, async *[Symbol.asyncIterator]() {
    db.write(() => db.run("INSERT OR REPLACE INTO id_floor(kind, floor) VALUES ('restore', ?)", db.generation() + 1));
    yield Buffer.from(JSON.stringify({ write: true, projects: null }));
  } };
  await assert.rejects(boardHandler(db, { connections: apps })(req, { writeHead() {}, end() {} },
    new URL("http://localhost/api/connect/grants/cursor")), { status: 409 });
  assert.equal(grantOf(db, "cursor")().writes, false);
});

test("U03: temporary receipts retain no text and never recreate expired entries", async t => {
  const { db, id } = setup(t), url = new URL("/api/projects/" + id + "/temporary", "http://localhost");
  const post = () => boardHandler(db)({ method: "POST", headers: {},
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ body: "private draft", request_id: "temp-one" })); },
  }, { writeHead() {}, end() {} }, url);
  await post();
  await post();
  assert.equal(db.get("SELECT count(*) AS n FROM temporary_items").n, 1);
  const receipt = db.get("SELECT * FROM write_receipts WHERE request='temp-one'");
  assert.ok(receipt && !JSON.stringify(receipt).includes("private draft"));
  db.write(() => db.run("UPDATE temporary_items SET expires_at = '2000-01-01T00:00:00Z'"));
  await assert.rejects(post(), { status: 404 });
  assert.equal(db.get("SELECT count(*) AS n FROM temporary_items").n, 1);
});

test("U03: reusing a temporary upload ID with different bytes fails", async t => {
  const { db, id } = setup(t), url = new URL("/api/projects/" + id + "/temporary/files?name=x.txt&request_id=temp-file", "http://localhost");
  const post = text => boardHandler(db)({ method: "POST", headers: { "content-type": "text/plain" },
    async *[Symbol.asyncIterator]() { yield Buffer.from(text); },
  }, { writeHead() {}, end() {} }, url);
  await post("one");
  await assert.rejects(post("two"), { status: 409 });
  assert.equal(db.get("SELECT count(*) AS n FROM temporary_items").n, 1);
});

test("R11/N08: pairing rejects oversized bodies and disconnect cancels an unfinished poll", async t => {
  let large = true, cancelled = false, begun;
  const reading = new Promise(resolve => { begun = resolve; });
  const { browser, pair } = syntheticBrowser(t, route => {
    if (route === "start") return large ? Response.json({ secret: "s".repeat(43), code: "ABCD-EFGH-JKLM", expires: Date.now() + 300000, padding: " ".repeat(128 * 1024) }) : pairing(Date.now());
    if (route === "poll") return new Response(new ReadableStream({
      pull() { begun(); },
      cancel() { cancelled = true; },
    }));
    return new Response(null, { status: 204 });
  });
  await assert.rejects(pair(), { status: 503 });
  large = false;
  await pair();
  await reading;
  await browser.disconnect();
  assert.ok(cancelled);
  assert.equal(browser.state().browser.status, "idle");
});

function connected(db, app = "cursor") {
  const grant = grantOf(db, app), initial = grant();
  return aiCaller(db, { ...initial, grantChanged: () => JSON.stringify(grant()) !== JSON.stringify(initial) });
}

test("R09/P01: a pending MCP write does not survive revocation, even with a matching receipt", async t => {
  const { db, id } = setup(t), full = { write: true, projects: null };
  allow(db, "cursor", full);
  const c = connected(db), add = OPERATIONS.find(op => op.name === "add_items");
  const input = { project: id, items: [{ parent: null, title: "Kept" }], request_id: "one" };
  await invoke(c, add, input, { actor: "Audit" });
  change(db, "cursor", { write: false, projects: [id] });
  for (const request_id of ["one", "two"]) {
    await assert.rejects(invoke(c, add, { ...input, request_id }, { actor: "Audit" }), { status: 403 });
  }
  assert.equal(items(db, id).length, 1);
  assert.equal(db.get("SELECT count(*) n FROM write_receipts").n, 1);
});

test("R09/R13: revocation during a file write rolls back the attachment and the receipt", async t => {
  const { db, id } = setup(t);
  allow(db, "cursor", { write: true, projects: [id] });
  const c = connected(db), save = OPERATIONS.find(op => op.name === "save_files");
  const args = { project: id, parent: null, files: [{ name: "test.txt", text: "shield" }], request_id: "file" };
  const before = db.get("SELECT rev FROM projects WHERE id=?", id).rev;
  await assert.rejects(invoke(c, { ...save, run(call, fields) {
    const value = save.run(call, fields);
    revoke(db, "cursor");
    return value;
  } }, args, { actor: "Audit" }), { status: 403 });
  assert.equal(db.get("SELECT rev FROM projects WHERE id=?", id).rev, before);
  assert.equal(items(db, id).length, 0);
  assert.equal(db.get("SELECT count(*) n FROM write_receipts").n, 0);
  assert.deepEqual(fs.readdirSync(path.join(db.dir, "files")), []);
});

test("R09: disconnecting and reconnecting identical rights invalidates the old caller", async t => {
  const { db, id } = setup(t), choice = { write: true, projects: [id] };
  allow(db, "cursor", choice);
  const c = connected(db), search = OPERATIONS.find(op => op.name === "search");
  revoke(db, "cursor");
  allow(db, "cursor", choice);
  await assert.rejects(invoke(c, search, { project: id }, { actor: "Audit" }), { status: 403 });
  assert.deepEqual(await invoke(connected(db), search, { project: id }, { actor: "Audit" }), []);
});

test("P01/R09: a restore between MCP preparation and a write invalidates the whole call", async t => {
  const { db, id } = setup(t), add = OPERATIONS.find(op => op.name === "add_items");
  const input = { project: id, items: [{ parent: null, title: "Alt" }] };
  const pending = { ...add, io: true, run(call, fields) {
    db.run("INSERT INTO id_floor VALUES ('restore', 1) ON CONFLICT(kind) DO UPDATE SET floor=floor+1");
    return call.write(() => add.run(call, fields));
  } };
  await assert.rejects(invoke(aiCaller(db), pending, input, { actor: "Audit" }), { status: 409 });
  assert.equal(items(db, id).length, 0);
});

test("R09/R01: permission changes hide revision hints and errors from unfinished requests", async t => {
  const { db, id } = setup(t), entry = addItem(db, id, { title: "Kept" });
  allow(db, "cursor", { write: true, projects: null });
  const op = OPERATIONS.find(op => op.name === "update_item"), caller = connected(db);
  revoke(db, "cursor");
  const noDetails = error => error.status === 403 && !error.details;
  await assert.rejects(invoke(caller, op, { id: entry.id, body: "old" }, { actor: "Audit" }), noDetails);

  allow(db, "cursor", { write: true, projects: null });
  const running = connected(db);
  await assert.rejects(invoke(running, { ...op, run(call, fields) {
    revoke(db, "cursor");
    return op.run(call, fields);
  } }, { id: entry.id, body: "old", expected_revision: 100 }, { actor: "Audit" }), noDetails);
  assert.equal(items(db, id)[0].title, "Kept");
});

test("K02: a single concurrent edit refreshes numeric searches outside the writer lock", async t => {
  const { db, id } = setup(t), other = openWorkspace(db.dir);
  t.after(() => other.close());
  other.sql.exec("PRAGMA busy_timeout=0");
  const original = addItem(db, id, { title: "Alt", body: "same" });
  for (const name of ["search", "find_duplicates"]) {
    const op = OPERATIONS.find(op => op.name === name);
    let tries = 0;
    const value = await invoke(aiCaller(db), { ...op, run(c, args) {
      const result = op.run(c, args);
      other.sql.exec("BEGIN IMMEDIATE; ROLLBACK");
      if (!tries++) {
        if (name === "search") updateItem(other, original.id, { title: "Neu" });
        else addItem(other, id, { title: "Neu", body: "same" });
      }
      return result;
    } }, { project: id }, { actor: "Audit" });
    assert.equal(tries, 2);
    assert.equal(name === "search" ? value[0].title : value[0].level, name === "search" ? "Neu" : "exact");
    const log = db.all("SELECT outcome,revision FROM history_events WHERE operation=?", name);
    assert.equal(log.length, 1);
    assert.equal(log[0].outcome, "ok");
    assert.equal(log[0].revision, db.get("SELECT rev FROM projects WHERE id=?", id).rev);
  }
  assert.equal(db.get("SELECT calls FROM clients WHERE name='Audit'").calls, 2);
});

test("K02/R01: retry only while rights and the numeric target stay the same, then stop", async t => {
  const { db, id } = setup(t), other = openWorkspace(db.dir), op = OPERATIONS.find(op => op.name === "find_duplicates");
  t.after(() => other.close());
  let tries = 0;
  const read = (project, during) => invoke(aiCaller(db), { ...op, run(c, args) {
    const result = op.run(c, args);
    during(++tries);
    return result;
  } }, { project }, { actor: "Audit" });
  await assert.rejects(read("One", () => updateProject(other, id, { name: "Two" })), { status: 409 });
  assert.equal(tries, 1);
  tries = 0;
  await assert.rejects(read(id, n => addItem(other, id, { title: "Concurrent " + n })), { status: 409 });
  assert.equal(tries, 3);
  tries = 0;
  await assert.rejects(read(id, () => updateProject(other, id, { aiAccess: "none" })), { status: 403 });
  assert.equal(tries, 1);
  assert.equal(db.get("SELECT calls FROM clients WHERE name='Audit'").calls, 3);
  assert.equal(db.get("SELECT count(*) n FROM history_events WHERE operation='find_duplicates' AND outcome='error'").n, 3);
});

test("R09/N13: an obsolete browser approval cannot delete a later grant or device", async t => {
  const { db, id } = setup(t), closing = new AbortController();
  const old = process.env.ASTWERK_RELAY_URL;
  process.env.ASTWERK_RELAY_URL = "https://relay.invalid";
  t.after(() => {
    closing.abort();
    if (old === undefined) delete process.env.ASTWERK_RELAY_URL;
    else process.env.ASTWERK_RELAY_URL = old;
  });
  const result = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", async url => {
    if (url.endsWith("/start")) return pairing(Date.now());
    if (url.endsWith("/poll")) return result.promise;
    return new Response(null, { status: 204 });
  });
  const browser = browserChat(db, closing.signal, () => false);
  await browser.pair({ access: { write: true, projects: [id] } });
  allow(db, WEB, { write: false, projects: [id] });
  const device = path.join(db.dir, "verbindungen", WEB + ".device");
  fs.writeFileSync(device, "new device");
  result.resolve(Response.json({ active: true, write: true }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(grantOf(db, WEB)().writes, false);
  assert.equal(fs.readFileSync(device, "utf8"), "new device");
  assert.notEqual(browser.state().browser.status, "connected");
});

for (const duringRemoval of [false, true]) test("N13/R09: a replaced active browser device cannot send a write or erase its successor " +
  (duringRemoval ? "during removal" : "during polling"), async t => {
  const { db, id } = setup(t), closing = new AbortController();
  const old = process.env.ASTWERK_RELAY_URL;
  process.env.ASTWERK_RELAY_URL = "https://relay.invalid";
  t.after(() => {
    closing.abort();
    if (old === undefined) delete process.env.ASTWERK_RELAY_URL;
    else process.env.ASTWERK_RELAY_URL = old;
  });
  const result = Promise.withResolvers(), replies = [];
  let polls = 0;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url.endsWith("/start")) return pairing(Date.now());
    if (url.endsWith("/poll")) {
      if (++polls === 1) return Response.json({ active: true, write: true });
      if (polls === 2) return result.promise;
      return new Response(null, { status: 401 });
    }
    if (url.endsWith("/reply")) replies.push(opts.body);
    return new Response(null, { status: 204 });
  });
  const browser = browserChat(db, closing.signal, () => false);
  await browser.pair({ access: { write: true, projects: [id] } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(browser.state().browser.status, "connected");
  const file = path.join(db.dir, "verbindungen", WEB + ".device");
  const newer = JSON.stringify({ ...JSON.parse(fs.readFileSync(file)), identity: "another", secret: "y".repeat(43) });
  if (duringRemoval) {
    let replaced = false;
    const remove = fs.rmSync, mock = t.mock.method(fs, "rmSync", (target, options) => {
      remove(target, options);
      if (path.basename(target) === WEB + ".json") {
        replaced = true;
        fs.writeFileSync(file, newer);
        allow(db, WEB, { write: false, projects: [id] });
      }
    });
    try { await browser.disconnect(); }
    finally { mock.mock.restore(); result.resolve(new Response(null, { status: 401 })); }
    assert.ok(replaced);
    assert.equal(grantOf(db, WEB)().writes, false);
    assert.equal(fs.readFileSync(file, "utf8"), newer);
    return;
  }
  fs.writeFileSync(file, newer);
  result.resolve(Response.json({ active: true, write: true, request: {
    id: "x".repeat(43), write: true, body: { jsonrpc: "2.0", id: 2, method: "tools/call",
      params: { name: "add_items", arguments: { project: id, items: [{ parent: null, title: "Stray write" }] } } },
  } }));
  for (let n = 0; n < 30 && browser.state().browser.status === "connected"; n++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(items(db, id).length, 0);
  assert.equal(replies.length, 0);
  assert.equal(browser.state().browser.status, "inactive");
  assert.equal(fs.readFileSync(file, "utf8"), newer);
  assert.ok(grantOf(db, WEB)().writes);
});

test("F15: quoted line breaks follow their cells when records are inserted, removed or moved", t => {
  const { db, id } = setup(t);
  for (const [separator, filename] of [[",", "test.csv"], [";", "test.csv"], ["\t", "test.tsv"]]) {
    const row = value => value.replaceAll(",", separator);
    const before = row('id,description\r\n1,"first ""quoted""\nnext"\r\n2,plain\r\n');
    const changed = [
      before + row("3,last\r\n"),
      row('id,description\r\n2,plain\r\n1,"first ""quoted""\nnext"\r\n'),
      row('id,description\r\n1,"first ""quoted""\nnext\nlast"\r\n'),
      row('id,description\r\n1,"first ""quoted""\nnext"'),
    ];
    for (const value of changed) {
      const [entry] = attach(db, id, { name: filename, bytes: Buffer.from("\ufeff" + before) });
      const { file } = readTextFile(db, entry.id);
      const result = saveTextFile(db, entry.id, { file, text: value.replaceAll("\r\n", "\n") });
      assert.deepEqual(readBlob(db, result), Buffer.from("\ufeff" + value));
      assert.throws(() => saveTextFile(db, entry.id, { file, text: "late" }), { status: 409 });
    }
  }
});

test("F15: CR-only records with quoted LF and sep hints keep both kinds when a new cell is added", t => {
  const { db, id } = setup(t);
  const old = 'sep=;\rid;title\r1;"a\nb"\r', next = old + '2;"c\nd"\r';
  const [entry] = attach(db, id, { name: "test.csv", bytes: Buffer.from(old) });
  const result = saveTextFile(db, entry.id, { file: entry.file, text: next.replaceAll("\r", "\n") });
  assert.equal(readBlob(db, result).toString(), next);
});

test("F15/P02: an invalid text edit leaves the original attachment intact", t => {
  const { db, id } = setup(t);
  const original = 'a,b\r\n1,"x\ny"\r\n';
  for (const text of ["bad\ud800text", "bad\0text"]) {
    const [entry] = attach(db, id, { name: "test.csv", bytes: Buffer.from(original) });
    assert.throws(() => saveTextFile(db, entry.id, { file: entry.file, text }), { status: 400 });
    assert.equal(readBlob(db, items(db, id).find(value => value.id === entry.id)).toString(), original);
  }
});

test("F02/F15: a BOM cannot fall back to a different encoding, legacy table conversion is identified", t => {
  const { db, id } = setup(t);
  const bytes = Buffer.from([0xef, 0xbb, 0xbf, 65, 44, 66, 10, 49, 44, 0xff]);
  for (const data of [bytes, Buffer.from([255, 254, 0x34, 0x56]), Buffer.from([254, 255, 0x56, 0x34])])
    assert.throws(() => attach(db, id, { name: "broken.csv", bytes: data }), { status: 415 });
  const [entry] = attach(db, id, { name: "legacy.csv", bytes: Buffer.from("a,b\r\n1,Köln", "latin1") });
  const { text, file, conversion } = readTextFile(db, entry.id);
  assert.equal(conversion, "windows-1252");
  assert.equal(text, "a,b\n1,Köln");
  const changed = saveTextFile(db, entry.id, { text: text.replace("1", "2"), file });
  assert.deepEqual(readBlob(db, changed), Buffer.from("\ufeffa,b\r\n2,Köln"));
});

test("P01/X01: a decision successor cannot be inferred by coercing a malformed ID", t => {
  const { db, id } = setup(t);
  const old = addItem(db, id, { title: "Old", kind: "decision" }), next = addItem(db, id, { title: "New", kind: "decision" });
  for (const successor of [[next.id], next.id + "e0", { toString: null }, "0x" + next.id.toString(16)])
    assert.throws(() => updateItem(db, old.id, { successor }), { status: 400 });
  assert.equal(items(db, id).find(entry => entry.id === old.id).successor, old.successor);
});
