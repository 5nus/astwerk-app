// Backups: what is in them, which stay, and that a restore ends in the old or
// the new state, whatever happens on the way.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { mock, test } from "node:test";
import { backupKeeper } from "../src/server/backups-api.mjs";
import { backupRoot, changeRoot, createBackup, listBackups, previewBackup, retention } from "../src/server/backups.mjs";
import { digestOf } from "../src/server/blobs.mjs";
import { aiCaller, invoke } from "../src/server/calls.mjs";
import { attach } from "../src/server/capture.mjs";
import { createExample } from "../src/server/demo.mjs";
import { addItem, item, link, updateItem } from "../src/server/items.mjs";
import { readLayout, saveLayout } from "../src/server/layout.mjs";
import { OPERATIONS } from "../src/server/operations.mjs";
import { createProject, project, purgeProject, saveScratchpad, trashProject, updateProject } from "../src/server/projects.mjs";
import { restoreCopy, restoreLive } from "../src/server/restore.mjs";
import { TASK_OPERATIONS } from "../src/server/task-work.mjs";
import { addTemporary, listTemporary } from "../src/server/temporary.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";
import { startInstance } from "../tools/instance.mjs";

process.env.ASTWERK_ENV = "test";
const ROOT = path.resolve(import.meta.dirname, "..");
const pdf = (name, text) => ({ name, mime: "application/pdf", bytes: Buffer.from(`%PDF-1.4 ${text}`) });
const space = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-backups-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const call = (db, name, input) => invoke(aiCaller(db), [...OPERATIONS, ...TASK_OPERATIONS].find((operation) => operation.name === name), input, { actor: "Test" });
const wait = async (check) => { for (let i = 0; i < 400; i++) { const found = await check(); if (found) return found; await new Promise((resolve) => setTimeout(resolve, 10)); } throw new Error("Nothing happened."); };

/** A data folder with something in every table a backup has to keep. */
async function filled(t) {
  const temp = space(t), dir = path.join(temp, "data"), db = openWorkspace(dir);
  t.after(() => { if (db.sql.isOpen) db.close(); });
  createExample(db, "de");
  const { id } = createProject(db, "Original"), topic = addItem(db, id, { kind: "topic", title: "Thema" }), task = addItem(db, id, { kind: "task", title: "Aufgabe" });
  const [file] = attach(db, id, { ...pdf("bericht.pdf", "Alte Fassung"), parent: topic.id });
  link(db, file.id, topic.id, "supports");
  saveScratchpad(db, id, { body: "Gedanke", previous: "" });
  const { workspace } = await call(db, "temporary_workspace", { op: "create_workspace", name: "Entwürfe", project: id, topic: topic.id, expected_revision: 0 });
  addTemporary(db, id, { workspace, title: "Entwurf", file: pdf("entwurf.pdf", "Nur für heute") });
  db.run("INSERT INTO templates(kind, name, source_project, content, created_at, updated_at) VALUES ('project','Muster',?,'{}','x','x')", id);
  saveLayout(db, { expected_revision: readLayout(db).revision, root: ["f-a"], folders: [{ key: "f-a", name: "Ordner", color: "teal", open: true, children: [`p-${id}`] }] });
  await call(db, "task_claim", { id: task.id, action: "claim", secret: "a".repeat(64), expected_revision: 1, expected_work_revision: 0 });
  await call(db, "update_work_rules", { project: id, expected_revision: project(db, id).rev, body: "Nur Tests" });
  return { temp, dir, db, id, topic, file, task };
}
/** Every row of a data folder. `plain`: without the counters a restore raises. */
const COUNTERS = ["rev", "temp_rev", "item_revision", "revision", "ai_access", "state", "floor", "generation"];
function rows(dir, { plain = false } = {}) {
  const db = new DatabaseSync(path.join(dir, "astwerk.db"));
  try {
    return Object.fromEntries(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(({ name }) =>
      [name, db.prepare(`SELECT * FROM "${name}"`).all().map((row) => JSON.stringify(row, (key, value) => (plain && COUNTERS.includes(key) ? undefined : value))).sort()]));
  } finally { db.close(); }
}
/** Files of entries that are not there or not what they should be. */
function broken(dir) {
  const db = new DatabaseSync(path.join(dir, "astwerk.db"));
  try { return db.prepare("SELECT file FROM items WHERE file IS NOT NULL UNION SELECT file FROM temporary_items WHERE file IS NOT NULL").all().map(({ file }) => file).filter((sha) => { try { return digestOf(path.join(dir, "files", sha)) !== sha; } catch { return true; } }); } finally { db.close(); }
}
const leftovers = (dir) => [dir, path.join(dir, "backups")].filter((folder) => fs.existsSync(folder)).flatMap((folder) => fs.readdirSync(folder)).filter((name) => /^\.astwerk-(?!backup-(series|target))/.test(name));
const nameOf = ({ path: folder }) => path.basename(folder), restoreNow = (dir, backup) => restoreLive(dir, nameOf(backup), previewBackup(dir, nameOf(backup)).confirmation);

// ── Making and reading ──────────────────────────────────────

test("a backup of a running app holds everything and becomes a data folder of its own", async (t) => {
  const { temp, dir, db, id, file } = await filled(t), before = rows(dir);
  const backup = await createBackup(dir, { root: path.join(temp, "elsewhere") }), mode = (...names) => fs.statSync(path.join(backup.path, ...names)).mode & 0o777;
  assert.deepEqual(fs.readdirSync(backup.path).sort(), ["astwerk.db", "files", "manifest.json"]);
  if (process.platform !== "win32") assert.deepEqual([mode(), mode("files"), mode("astwerk.db"), mode("manifest.json"), mode("files", file.file)], [0o700, 0o700, 0o600, 0o600, 0o600]);
  trashProject(db, id); purgeProject(db, id);
  assert.equal(fs.existsSync(path.join(dir, "files", file.file)), false);
  const target = path.join(temp, "restored");
  assert.deepEqual(restoreCopy(backup.path, target), { path: target, schema: 23, files: backup.manifest.files.length });
  assert.deepEqual([rows(target).items, rows(target).history_versions, broken(target)], [before.items, before.history_versions, []]);
  const again = openWorkspace(target);
  assert.equal(item(again, file.id).fileName, "bericht.pdf");
  const { workspaces, items: drafts } = listTemporary(again, id);
  assert.equal(workspaces[0].name, "Entwürfe");
  assert.equal(drafts[0].workspace, workspaces[0].id);
  assert.equal(item(again, workspaces[0].topic).title, "Thema");
  again.close();
  assert.throws(() => restoreCopy(backup.path, target), /existiert bereits/);
  assert.deepEqual([leftovers(dir), fs.readdirSync(temp).sort()], [[], ["data", "elsewhere", "restored"]]);
});

test("whoever writes during a backup is not held up, and the backup keeps to its moment", async (t) => {
  const { dir, db, id } = await filled(t);
  db.sql.exec("CREATE TABLE ballast AS WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 40000) SELECT randomblob(1000) AS bytes FROM n");
  let count = 0, slowest = 0, done = false;
  const pending = createBackup(dir).finally(() => { done = true; });
  while (!done) {
    await new Promise((resolve) => setTimeout(resolve, 2));
    const started = performance.now();
    addItem(db, id, { title: `Während ${++count}` });
    slowest = Math.max(slowest, performance.now() - started);
  }
  const copy = new DatabaseSync(path.join((await pending).path, "astwerk.db"), { readOnly: true }), written = copy.prepare("SELECT count(*) AS n FROM items WHERE title LIKE 'Während %'").get().n;
  copy.close();
  assert.ok(count > 3 && written < count && slowest < 1000, `${written} of ${count} entries, the slowest took ${Math.round(slowest)} ms`);
});

test("an attachment the data folder has lost does not prevent a backup, and an older one brings it back", async (t) => {
  const { temp, dir, db, id, file } = await filled(t), [other] = attach(db, id, { ...pdf("zweite.pdf", "Zweite Datei") });
  const whole = await createBackup(dir);
  fs.writeFileSync(path.join(dir, "files", file.file), "kaputt");
  fs.rmSync(path.join(dir, "files", other.file));
  const { path: folder, manifest } = await createBackup(dir);
  assert.deepEqual(manifest.damaged.map(({ sha256, name }) => [sha256, name]).sort(), [[file.file, "bericht.pdf"], [other.file, "zweite.pdf"]].sort());
  assert.deepEqual(listBackups(dir).backups.map(({ damaged }) => damaged.length), [2, 0]);
  assert.throws(() => restoreCopy(folder, path.join(temp, "restored")), /Unvollständige Sicherung/);
  const partial = restoreCopy(folder, path.join(temp, "restored"), { allowDamaged: true });
  assert.equal(partial.files, whole.manifest.files.length - 2);
  assert.deepEqual(partial.damaged.sort(), ["bericht.pdf", "zweite.pdf"]);
  await restoreNow(dir, whole);
  assert.deepEqual(broken(dir), []);
});

test("a changed, incomplete or foreign backup is refused and leaves nothing behind", async (t) => {
  const { temp, dir, file } = await filled(t), backup = await createBackup(dir), before = rows(dir);
  const variant = (name, change) => { const copy = path.join(dir, "backups", name); fs.cpSync(backup.path, copy, { recursive: true }); change(copy); return copy; };
  const flip = (target) => { const bytes = fs.readFileSync(target); bytes[bytes.length >> 1] ^= 1; fs.writeFileSync(target, bytes); };
  const manifest = (copy, change) => { const target = path.join(copy, "manifest.json"), value = JSON.parse(fs.readFileSync(target, "utf8")); change(value); fs.writeFileSync(target, JSON.stringify(value)); };
  const cases = [
    ["datei", /Prüfung der Sicherungsdatei/, (copy) => flip(path.join(copy, "files", file.file))], ["fehlt", /Prüfung der Sicherungsdatei/, (copy) => fs.rmSync(path.join(copy, "files", file.file))],
    ["verweis", /Prüfung der Sicherungsdatei/, (copy) => { fs.rmSync(path.join(copy, "files", file.file)); fs.symlinkSync(path.join(dir, "files", file.file), path.join(copy, "files", file.file)); }],
    ["datenbank", /Prüfung der Sicherungsdatei/, (copy) => flip(path.join(copy, "astwerk.db"))], ["verschwiegen", /referenzierter Anhang fehlt/, (copy) => manifest(copy, (value) => { value.files = value.files.filter(({ sha256 }) => sha256 !== file.file); })],
    ["neuer", /neueren Astwerk-Version/, (copy) => manifest(copy, (value) => { value.schema = 99; })], ["aelter", /älteres Format \(Schema 12\)/, (copy) => manifest(copy, (value) => { value.schema = 12; })],
    ["manifest", /Ungültiges/, (copy) => fs.writeFileSync(path.join(copy, "manifest.json"), "{")], ["doppelt", /Ungültiges/, (copy) => manifest(copy, (value) => value.files.push(value.files[0]))], ["pfad", /Ungültiges/, (copy) => manifest(copy, (value) => { value.files[0].sha256 = "../../astwerk.db"; })],
  ];
  // Exercise missing local copies as well as a bad backup next to a healthy local file.
  for (const [name, message, change] of cases) {
    const copy = variant(name, change);
    assert.throws(() => restoreCopy(copy, path.join(temp, "refused")), message, name);
    if (["datei", "fehlt"].includes(name)) fs.renameSync(path.join(dir, "files", file.file), path.join(temp, "aside"));
    await assert.rejects(async () => restoreNow(dir, { path: copy }), name === "datenbank" ? /stimmt nicht mit ihrem Manifest/ : message, name);
    if (fs.existsSync(path.join(temp, "aside"))) fs.renameSync(path.join(temp, "aside"), path.join(dir, "files", file.file));
    fs.rmSync(copy, { recursive: true });
  }
  assert.deepEqual([rows(dir), leftovers(dir), fs.existsSync(path.join(temp, "refused"))], [before, [], false]);
  for (const id of ["../data", "/etc", ".", "", "gibt-es-nicht", null, ["x"], 5]) assert.throws(() => previewBackup(dir, id), /Unbekannte Sicherung/);
  for (const confirmation of [undefined, "", "x", null]) await assert.rejects(restoreLive(dir, nameOf(backup), confirmation), /Vorschau/);
  await assert.rejects(restoreLive(dir, nameOf(backup), "0".repeat(64)), /geändert/);
});

// ── Restoring the running app ───────────────────────────────

test("a restore brings everything back, but no old permission, revision or request", async (t) => {
  const { temp, dir, db, id, file, task } = await filled(t), trashed = createProject(db, "Im Papierkorb").id;
  trashProject(db, trashed);
  db.write(() => db.run("INSERT INTO project_grants VALUES (?, 'old-app', '2026-01-01T00:00:00Z')", id));
  db.write(() => db.run(`INSERT INTO project_reviews VALUES (?, '{"epoch":2,"policy":{"a":1},"pending":{"b":1},"companions":[1],"last":{"signal":7},"kept":true}') ON CONFLICT (project_id) DO UPDATE SET state = excluded.state`, id));
  const write = () => call(db, "add_items", { project: id, request_id: "same", items: [{ title: "Einmal" }] });
  await write();
  const saved = rows(dir, { plain: true }), backup = await createBackup(dir), preview = previewBackup(dir, nameOf(backup));
  assert.deepEqual(preview.projects.map(({ name, trashed: gone }) => [name.split(":")[0], gone]), [["Beispiel", 0], ["Im Papierkorb", 1], ["Original", 0]]);
  updateItem(db, file.id, { title: "Später" }); updateItem(db, file.id, { title: "Noch später" });
  updateProject(db, id, { name: "Heute", aiAccess: "none" });
  db.write(() => { db.run("DELETE FROM project_grants"); db.run("UPDATE project_reviews SET state = json_set(state, '$.epoch', 9)"); });
  const later = createProject(db, "Danach"), epoch = () => JSON.parse(db.get("SELECT state FROM project_reviews WHERE project_id = ?", id).state);
  saveScratchpad(db, later.id, { body: "Neue Notiz", previous: "" });
  const { rev } = project(db, id), { item_revision: revision } = item(db, file.id), old = rows(dir);

  const { previous } = await restoreNow(dir, backup), now = rows(dir, { plain: true });
  for (const local of ["project_grants", "history_undo", "write_receipts", "id_floor", "clients"]) { delete saved[local]; delete now[local]; }
  assert.deepEqual(now, saved);
  assert.deepEqual([project(db, id).name, project(db, id).aiAccess, db.all("SELECT * FROM project_grants")], ["Original", "none", []]);
  assert.ok(project(db, id).rev > rev && item(db, file.id).item_revision > revision);
  assert.deepEqual([epoch().epoch > 9, epoch().policy, epoch().pending, epoch().companions, epoch().last.signal, epoch().kept], [true, undefined, undefined, undefined, -1, true]);
  assert.throws(() => project(db, later.id), /nicht gefunden/);
  assert.equal(project(db, trashed, { trashed: true }).name, "Im Papierkorb");
  assert.ok(createProject(db, "Nächstes").id > later.id, "a number is never given twice");
  await assert.rejects(write(), { code: "IDEMPOTENCY_CONFLICT" });
  assert.equal(db.get("SELECT action FROM task_work WHERE task = ?", task.id).action, "claim");
  // The state before is itself a backup, the newest one.
  assert.equal(listBackups(dir).backups[0].kind, "before-restore");
  restoreCopy(previous, path.join(temp, "previous"));
  assert.deepEqual(rows(path.join(temp, "previous")).items, old.items);
});

test("permissions of a project that is new to the data folder start closed", async (t) => {
  const { dir, db, id } = await filled(t), backup = await createBackup(dir);
  trashProject(db, id); purgeProject(db, id);
  await restoreNow(dir, backup);
  assert.equal(project(db, id).aiAccess, "none");
  assert.deepEqual(broken(dir), []);
});

test("every table of the database is either restored or named as belonging to this computer", async (t) => {
  const { dir, db } = await filled(t), restored = ["assistant_ink", "history_changes", "history_events", "history_log", "history_objects", "history_targets", "history_versions", "items", "journal_editions", "journal_settings", "links", "project_reviews", "project_suggestions",
    "projects", "task_work", "templates", "temporary_items", "work_rules", "workspace_layout"], own = ["assistant_config", "assistant_requests", "assistant_state", "clients", "history_undo", "id_floor", "project_grants", "staged_upload_parts", "staged_uploads", "write_receipts"];
  assert.deepEqual(db.all("SELECT name FROM main.sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map(({ name }) => name).sort(), [...restored, ...own].sort());
  db.sql.exec("DELETE FROM clients; INSERT INTO clients VALUES ('app', '', '', 1); INSERT INTO staged_uploads VALUES ('t', 'o', NULL, 1, '', 9e12, 0)");
  const backup = await createBackup(dir);
  db.sql.exec("UPDATE clients SET calls = 5; INSERT INTO clients VALUES ('newer', '', '', 1)");
  await restoreNow(dir, backup);
  assert.deepEqual([db.all("SELECT name, calls FROM clients").map(({ name, calls }) => [name, calls]), db.all("SELECT * FROM staged_uploads")], [[["app", 5], ["newer", 1]], []]);
});

// ── What can go wrong ───────────────────────────────────────

const STEPS = ["mkdirSync", "mkdtempSync", "copyFileSync", "linkSync", "writeFileSync", "renameSync", "fsyncSync"];
/** The old state, the backup and what a restore makes of both, for tests that repeat it. */
async function rehearsal(t) {
  const { temp, dir, db, id, file } = await filled(t), backup = await createBackup(dir);
  trashProject(db, id); purgeProject(db, id);
  createProject(db, "Danach");
  attach(db, project(db, db.get("SELECT max(id) AS id FROM projects").id).id, { ...pdf("neu.pdf", "Neue Datei") });
  db.close();
  let count = 0;
  const fresh = () => { const copy = path.join(temp, `round-${++count}`); fs.cpSync(dir, copy, { recursive: true }); return copy; };
  const { confirmation } = previewBackup(dir, nameOf(backup)), done = fresh();
  await restoreLive(done, nameOf(backup), confirmation);
  return { temp, dir, file, fresh, id: nameOf(backup), confirmation, old: rows(dir), restored: rows(done), files: fs.readdirSync(path.join(dir, "files")).sort() };
}

test("a restore that is killed at any step leaves the old or the new state, and the next one works", { timeout: 60_000 }, async (t) => {
  const { fresh, id, confirmation, old, restored } = await rehearsal(t);
  const program = `import fs from "node:fs"; import { DatabaseSync } from "node:sqlite"; import { syncBuiltinESMExports } from "node:module";
    let steps = 0; const at = Number(process.argv[1]);
    const watch = (owner, name) => { const own = owner[name]; owner[name] = function (...args) { if (++steps === at) process.kill(process.pid, "SIGKILL"); return own.apply(this, args); }; };
    for (const name of ${JSON.stringify([...STEPS, "rmSync"])}) watch(fs, name);
    watch(DatabaseSync.prototype, "exec"); syncBuiltinESMExports();
    const { restoreLive } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, "src/server/restore.mjs")).href)});
    await restoreLive(process.argv[2], ${JSON.stringify(id)}, ${JSON.stringify(confirmation)}); console.log(steps);`;
  const round = (at) => new Promise((resolve) => {
    const dir = fresh(), child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--input-type=module", "-e", program, String(at), dir], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.once("close", (code, signal) => resolve({ at, dir, killed: signal === "SIGKILL" || (process.platform === "win32" && code === 1 && !out), steps: Number(out) }));
  });
  const { steps } = await round(0), states = { old: 0, restored: 0 };
  assert.ok(steps > 30, `${steps} steps`);
  let next = 1;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next <= steps) {
      const { at, dir, killed } = await round(next++), state = rows(dir), name = JSON.stringify(state) === JSON.stringify(old) ? "old" : "restored";
      assert.ok(killed, `step ${at}`);
      if (name === "restored") assert.deepEqual(state, restored, `step ${at}`);
      assert.deepEqual(broken(dir), [], `step ${at}`);
      states[name]++;
      if (at % 7 === 0) { await restoreLive(dir, id, previewBackup(dir, id).confirmation); assert.deepEqual(broken(dir), []); }
      fs.rmSync(dir, { recursive: true });
    }
  }));
  assert.ok(states.old > 20 && states.restored > 0, JSON.stringify(states));
});

test("a disk that refuses any single write leaves the old state and nothing half done", async (t) => {
  const { fresh, id, confirmation, old, files } = await rehearsal(t);
  let steps = 0, failAt = 0;
  for (const name of STEPS) { const own = fs[name]; mock.method(fs, name, (...args) => { if (++steps === failAt) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" }); return own(...args); }); }
  t.after(() => mock.restoreAll());
  let refused = 0;
  for (failAt = 1; ; failAt++) {
    const dir = fresh();
    steps = 0;
    const problem = await restoreLive(dir, id, confirmation).then(() => null, (error) => error);
    if (steps < failAt) break;
    // A folder whose names cannot be flushed is no reason to stop.
    if (problem) { refused++; assert.deepEqual([rows(dir), fs.readdirSync(path.join(dir, "files")).sort()], [old, files], `step ${failAt}`); }
    assert.deepEqual([broken(dir), leftovers(dir)], [[], []], `step ${failAt}`);
    for (const { id: name } of listBackups(dir).backups) previewBackup(dir, name);
    fs.rmSync(dir, { recursive: true });
  }
  assert.ok(refused > 10, `${refused} steps`);
});

test("a disk that really is full while the database is replaced", async (t) => {
  const { temp, dir, id, confirmation, old } = await rehearsal(t), room = path.join(temp, "room");
  fs.mkdirSync(room);
  if (spawnSync("unshare", ["-Urm", "mount", "-t", "tmpfs", "tmpfs", room]).status !== 0) return t.skip("no file system of its own here");
  const size = Number(spawnSync("du", ["-sk", dir], { encoding: "utf8" }).stdout.split("\t")[0]), program = `const { restoreLive } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, "src/server/restore.mjs")).href)}); const { operational } = await import(${JSON.stringify(path.join(ROOT, "src/server/errors.mjs"))});
    const dir = ${JSON.stringify(path.join(room, "data"))}; let status = 200; try { await restoreLive(dir, ${JSON.stringify(id)}, ${JSON.stringify(confirmation)}); } catch (error) { ({ status } = operational(error)); }
    const { cpSync } = await import("node:fs"); cpSync(dir, process.argv[1], { recursive: true }); console.log(status);`;
  const outcomes = await Promise.all([60, 250, 500, 700, 850, 1000, 1200, 1500, 20_000].map((more) => new Promise((resolve) => {
    const out = path.join(temp, `out-${more}`), child = spawn("unshare", ["-Urm", "sh", "-c", `mount -t tmpfs -o size=${size + more}k tmpfs "$1" && cp -r "$2" "$1/data" && exec "$3" --disable-warning=ExperimentalWarning --input-type=module -e "$4" "$5"`, "sh", room, dir, process.execPath, program, out]);
    let text = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { text += chunk; });
    child.once("exit", () => resolve({ more, out, text: text.trim() }));
  })));
  for (const { more, out, text } of outcomes) {
    assert.match(text, /^(200|507)$/, `${more} KB: ${text}`);
    if (text === "507") assert.deepEqual([rows(out), leftovers(out)], [old, []], `${more} KB`);
    assert.deepEqual(broken(out), []);
  }
  assert.ok(new Set(outcomes.map(({ text }) => text)).size === 2, JSON.stringify(outcomes.map(({ more, text }) => [more, text])));
});

// ── Which stay, and where ───────────────────────────────────

test("7 days, 4 weeks from Monday and 6 months stay", () => {
  const backups = Array.from({ length: 231 }, (_, days) => ({ id: String(days), createdAt: new Date(Date.UTC(2026, 11, 12 - days)).toISOString() })), plan = retention(backups), periods = [...plan.values()].flat();
  assert.deepEqual(["daily", "weekly", "monthly"].map((name) => periods.filter((period) => period === name).length), [7, 4, 6]);
  // 12 December 2026 is a Saturday: the weeks end on it and on the three Sundays before.
  assert.deepEqual([...plan].map(([id, names]) => `${id}:${names.map(([letter]) => letter).join("")}`), ["0:dwm", "1:d", "2:d", "3:d", "4:d", "5:d", "6:dw", "12:m", "13:w", "20:w", "42:m", "73:m", "103:m", "134:m"]);
});

test("one backup a day; what the plan does not need goes, but only daily ones of the same data folder", async (t) => {
  const { temp, dir } = await filled(t), root = path.join(temp, "shared"), other = path.join(temp, "other"), at = (day, hour = 4) => new Date(Date.UTC(2026, 0, day, hour));
  openWorkspace(other).close();
  changeRoot(dir, root);
  const first = await createBackup(dir, { kind: "daily", at: at(1) }), again = await createBackup(dir, { kind: "daily", at: at(1, 23) });
  assert.deepEqual([first.created, again.created, again.path], [true, false, first.path]);
  const manual = await createBackup(dir, { at: at(1) }), foreign = await createBackup(other, { kind: "daily", root, at: at(1) }), kept = path.join(root, "mein-stand");
  fs.cpSync(first.path, kept, { recursive: true });
  for (let day = 2; day <= 15; day++) await createBackup(dir, { kind: "daily", at: at(day) });
  assert.deepEqual([first, manual, foreign, { path: kept }].map(({ path: folder }) => fs.existsSync(folder)), [false, true, true, true]);
  assert.equal(listBackups(dir).backups.filter(({ periods }) => periods.includes("daily")).length, 7);
  // An unplugged disk is not replaced by an empty folder of the same name.
  fs.renameSync(root, path.join(temp, "unplugged"));
  await assert.rejects(createBackup(dir), /Sicherungsordner ist nicht verfügbar/);
  fs.mkdirSync(root);
  assert.throws(() => listBackups(dir), { status: 503 });
});

test("where backups may lie", async (t) => {
  const { temp, dir } = await filled(t), files = path.join(dir, "files");
  for (const wanted of ["relativ", "", null, 5, `/${"x".repeat(4096)}`]) assert.throws(() => changeRoot(dir, wanted), /absoluten Pfad/);
  for (const wanted of [dir, files, path.join(files, "tief")]) assert.throws(() => changeRoot(dir, wanted), /außerhalb der Astwerk-Anhänge/);
  assert.equal(fs.existsSync(path.join(files, "tief")), false);
  fs.symlinkSync(files, path.join(temp, "umweg"));
  assert.throws(() => changeRoot(dir, path.join(temp, "umweg")), /außerhalb der Astwerk-Anhänge/);
  fs.writeFileSync(path.join(temp, "datei"), "");
  assert.throws(() => changeRoot(dir, path.join(temp, "datei")), /nicht beschreibbar/);
  assert.equal(backupRoot(dir), path.join(dir, "backups"));
  changeRoot(dir, path.join(temp, "neu", "ort"));
  assert.equal(backupRoot(dir), path.join(temp, "neu", "ort"));
  fs.writeFileSync(path.join(dir, "backup-settings.json"), "{");
  assert.throws(() => backupRoot(dir), /beschädigt\. Wähle den Ordner neu/);
  changeRoot(dir, path.join(temp, "neu"));
  assert.equal(backupRoot(dir), path.join(temp, "neu"));
});

test("what an interrupted run left behind goes after a day", async (t) => {
  const { dir } = await filled(t), { path: folder } = await createBackup(dir), root = path.dirname(folder), old = new Date(Date.now() - 2 * 86_400_000);
  const series = fs.readFileSync(path.join(dir, ".astwerk-backup-series"), "utf8");
  const left = [path.join(root, `.astwerk-backup-${series}-Abc123`), path.join(root, `.astwerk-retired-${series}-${series}`),
    path.join(dir, `.astwerk-backup-pins-${series}-Abc123`), path.join(dir, `.astwerk-live-restore-${series}-Abc123`)];
  const running = path.join(root, `.astwerk-backup-${series}-Xyz789`);
  for (const name of [...left, running]) fs.mkdirSync(path.join(name, "files"), { recursive: true });
  for (const name of [...left, path.join(dir, ".astwerk-backup-series")]) fs.utimesSync(name, old, old);
  await createBackup(dir);
  assert.deepEqual([...left, running].map((name) => fs.existsSync(name)), [false, false, false, false, true]);
  assert.equal(listBackups(dir).backups.length, 2);
});

// ── In the app ──────────────────────────────────────────────

test("the daily backup comes by itself, once, and again after a failure", async (t) => {
  const { temp, dir, db } = await filled(t), root = path.join(temp, "disk"), errors = mock.method(console, "error", () => {});
  changeRoot(dir, root);
  fs.renameSync(root, `${root}-unplugged`);
  const keeper = backupKeeper(db);
  t.after(() => { keeper.stop(); errors.mock.restore(); });
  keeper.start({ first: 0, every: 60 });
  await wait(() => errors.mock.callCount() > 0);
  fs.renameSync(`${root}-unplugged`, root);
  await wait(async () => (await keeper.list()).backups.length === 1);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const { backups: [backup, ...more], problem } = await keeper.list();
  assert.deepEqual([backup.kind, backup.periods, more, problem], ["daily", ["daily", "weekly", "monthly"], [], null]);
});

test("a backup before an update needs no unplugged disk, and only the newest three stay", async (t) => {
  const { temp, dir, db } = await filled(t), root = path.join(temp, "disk"), keeper = backupKeeper(db);
  t.after(() => keeper.stop());
  changeRoot(dir, root);
  for (let i = 0; i < 4; i++) await keeper.beforeUpdate();
  assert.deepEqual((await keeper.list()).backups.map(({ kind }) => kind), ["before-update", "before-update", "before-update"]);
  fs.renameSync(root, `${root}-unplugged`);
  await keeper.beforeUpdate();
  assert.equal(fs.readdirSync(path.join(dir, "backups")).length, 1);
});

test("the settings page: location, backup, preview and restore; meanwhile nothing else reads or writes", async (t) => {
  const app = await startInstance(ROOT), temp = space(t);
  t.after(() => app.stop());
  const ok = async (method, url, body) => { const { status, body: answer } = await app.call(method, `/api${url}`, body); assert.equal(status, 200, `${method} ${url}: ${JSON.stringify(answer)}`); return answer; };
  const refused = async (status, message, method, url, body) => { const answer = await app.call(method, `/api${url}`, body); assert.equal(answer.status, status, JSON.stringify(answer.body)); assert.match(answer.body.error, message); };
  const { id } = await ok("POST", "/projects", { name: "Früher" });
  assert.deepEqual(await ok("GET", "/backups"), { root: path.join(app.dir, "backups"), latest: null, backups: [], problem: null });
  assert.equal((await ok("PUT", "/backups/location", { path: path.join(temp, "disk") })).root, path.join(temp, "disk"));
  const { path: folder } = await ok("POST", "/backups/create", {}), { backups: [backup] } = await ok("GET", "/backups");
  assert.deepEqual([path.join(temp, "disk", backup.id), backup.kind, backup.files, backup.periods, backup.damaged], [folder, "manual", 0, [], []]);
  await ok("PATCH", `/projects/${id}`, { name: "Heute", expected_revision: (await ok("GET", `/projects/${id}/rev`)).rev });
  const preview = await ok("POST", "/backups/preview", { id: backup.id });
  assert.deepEqual(preview.projects, [{ name: "Früher", trashed: 0 }]);

  // Someone else is writing: the restore waits, and until it is done the app answers nothing.
  const writer = new DatabaseSync(path.join(app.dir, "astwerk.db"));
  writer.exec("BEGIN IMMEDIATE");
  const restoring = ok("POST", "/backups/restore", { id: backup.id, confirmation: preview.confirmation });
  await wait(async () => (await app.call("GET", "/api/projects")).status === 503);
  await refused(503, /stellt den Datenbestand gerade wieder her/, "PATCH", `/projects/${id}`, {});
  assert.equal((await app.call("POST", "/mcp", {})).status, 503);
  writer.exec("ROLLBACK"); writer.close();
  assert.match(path.basename((await restoring).previous), /^vor-wiederherstellung-/);
  assert.deepEqual((await ok("GET", "/projects")).map(({ name }) => name), ["Früher"]);

  await refused(400, /Unbekannte Sicherung/, "POST", "/backups/preview", { id: "../x" });
  await refused(400, /Vorschau/, "POST", "/backups/restore", { id: backup.id });
  const plain = await fetch(`${app.base}/api/backups/create`, { method: "POST", headers: { "Content-Type": "text/plain" }, body: "{}" });
  assert.deepEqual([plain.status, (await plain.json()).error], [415, "Sicherungsoperationen erwarten JSON."]);
  const both = await Promise.all([app.call("POST", "/api/backups/create", {}), app.call("POST", "/api/backups/create", {})]);
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 409]);
  fs.renameSync(path.join(temp, "disk"), path.join(temp, "unplugged"));
  await refused(503, /nicht verfügbar/, "GET", "/backups");
  assert.equal((await ok("PUT", "/backups/location", { path: path.join(temp, "unplugged") })).backups.length, 3);
});
