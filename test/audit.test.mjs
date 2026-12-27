import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openApp } from "../src/server/app.mjs";
import { exportZip, importZip } from "../src/server/archives.mjs";
import { service } from "../src/server/assistant-services.mjs";
import { backupKeeper } from "../src/server/backups-api.mjs";
import { createBackup, fingerprint, listBackups } from "../src/server/backups.mjs";
import { readBlob } from "../src/server/blobs.mjs";
import { briefing } from "../src/server/board.mjs";
import { aiCaller, invoke } from "../src/server/calls.mjs";
import { attach, capture, projectFromAnswer, saveFile } from "../src/server/capture.mjs";
import { splitAnswer, splitCapture } from "../src/server/classify.mjs";
import { readableText } from "../src/server/documents.mjs";
import { exportProject, importProject } from "../src/server/exchange.mjs";
import { readLocalFile } from "../src/server/file-input.mjs";
import { tableText } from "../src/server/file-types.mjs";
import { boardHandler, createServer } from "../src/server/http.mjs";
import { inspectProject } from "../src/server/inspect.mjs";
import { addItem, updateItem } from "../src/server/items.mjs";
import { markRead, readLearning } from "../src/server/learning.mjs";
import { OPERATIONS } from "../src/server/operations.mjs";
import { headOf } from "../src/server/page-head.mjs";
import { createProject, project, purgeProject, trashProject, updateProject } from "../src/server/projects.mjs";
import { restoreCopy, restoreLive } from "../src/server/restore.mjs";
import { openTable } from "../src/server/tables.mjs";
import { addTemporary, updateTemporary } from "../src/server/temporary.mjs";
import { sha, verify } from "../src/server/timeline.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";
import { zipEntries, zipWrite } from "../src/server/zip.mjs";
import { wordsOf } from "../src/shared/lexical.mjs";
import { remapMentions } from "../src/shared/references.mjs";
import { searchTree } from "../src/shared/search.mjs";
import { plain } from "../src/web/core/text.js";
import { pdf, png } from "./files.mjs";

process.env.ASTWERK_ENV = "test";

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "audit-"));
  const db = openWorkspace(path.join(root, "data"));
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const { id } = createProject(db, "Test");
  return { db, id, root };
}

test("F02/P03: decode marked Unicode, reject ambiguous bytes", (t) => {
  const { db, id } = setup(t);
  const read = (bytes) => attach(db, id, { name: "test.txt", bytes })[0].body;
  const line = "Für die Übergabe";
  for (const bytes of [Buffer.from(line), Buffer.from("\ufeff" + line, "utf16le"), Buffer.from("\ufeff" + line, "utf16le").swap16()])
    assert.equal(read(bytes), line);
  assert.throws(() => read(Buffer.from(line, "latin1")), { status: 415 });
});

test("F06: horizontal rules enclose ordinary Markdown", (t) => {
  const { db, id } = setup(t), body = "---\n# Liste\n- eins\nText\n---\nRest";
  assert.equal(attach(db, id, { name: "test.md", bytes: Buffer.from(body) })[0].body, body);
});

test("M4/P02: refuse NUL and protect already damaged entries", (t) => {
  const { db, id } = setup(t);
  assert.throws(() => addItem(db, id, { title: "Test", body: "a\0b" }), { status: 400 });
  assert.throws(() => attach(db, id, { name: "test.md", bytes: Buffer.from("a\0b") }), { status: 415 });
  const item = addItem(db, id, { title: "Test" });
  const other = new DatabaseSync(path.join(db.dir, "astwerk.db"));
  other.prepare("UPDATE items SET body=? WHERE id=?").run("a\0b", item.id);
  other.close();
  // Node 22 reads the text up to NUL and finds it shortened, Node 24 reads all of it and refuses the NUL.
  assert.throws(() => updateItem(db, item.id, { title: "neu" }), ({ status }) => status === 409 || status === 400);
  assert.equal(db.get("SELECT hex(body) AS h FROM items WHERE id=?", item.id).h, "610062");
});

test("P04: bounded typing windows and destructive edits", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 1) });
  const { db, id } = setup(t), item = addItem(db, id, { title: "Text" });
  for (let i = 1; i <= 60; i++) {
    updateItem(db, item.id, { body: "a".repeat(55 * i) });
    t.mock.timers.tick(60000);
  }
  updateItem(db, item.id, { body: "x" });
  const lengths = db.all("SELECT length(json_extract(json,'$.body')) AS n FROM history_objects WHERE project_id=?", id);
  assert.ok(lengths.length >= 21);
  assert.ok(lengths.some(({ n }) => n === 3300));
});

test("X03/E3: reject oversized JSON before reading attachment", (t) => {
  const { db, id } = setup(t);
  const [file] = attach(db, id, { name: "test.pdf", bytes: Buffer.from("%PDF-1.4 test") });
  fs.truncateSync(path.join(db.files, file.file), 75 * 1024 * 1024);
  assert.throws(() => exportProject(db, id, { json: true }), { status: 413, message: /ZIP/ });
});

test("X04: strict by default, explicit recovery names damaged attachment", async (t) => {
  const { db, id, root } = setup(t);
  const [file] = attach(db, id, { name: "test.pdf", bytes: Buffer.from("%PDF-1.4 test") });
  const backup = await createBackup(db.dir), target = path.join(root, "copy");
  fs.writeFileSync(path.join(backup.path, "files", file.file), "broken");
  assert.throws(() => restoreCopy(backup.path, target), /test\.pdf/);
  const result = restoreCopy(backup.path, target, { allowDamaged: true });
  assert.deepEqual(result.damaged, ["test.pdf"]);
  assert.equal(fs.existsSync(path.join(target, "files", file.file)), false);
});

test("R4/R5/R6: catalog isolates foreign files and invalid manifests, daily copy checked", async (t) => {
  const { db } = setup(t);
  const copy = await createBackup(db.dir, { kind: "daily" }), root = path.dirname(copy.path);
  fs.writeFileSync(path.join(root, "README"), "test");
  fs.cpSync(copy.path, path.join(root, "invalid"), { recursive: true });
  fs.writeFileSync(path.join(root, "invalid", "manifest.json"), JSON.stringify({ ...copy.manifest, damaged: [null] }));
  assert.equal(listBackups(db.dir).backups.length, 1);
  fs.truncateSync(path.join(copy.path, "astwerk.db"), 10);
  await assert.rejects(createBackup(db.dir, { kind: "daily" }));
});

test("E5/E6: invalid text and unbound bytes refused before import", (t) => {
  const { db } = setup(t), data = { format: "astwerk", version: 1, items: [{ id: 1, title: "Test" }], links: [] };
  assert.throws(() => importProject(db, { ...data, items: [{ ...data.items[0], body: null }] }), { status: 400 });
  assert.throws(() => importProject(db, { ...data, files: { [sha("abc")]: "YWJj" } }), { status: 400 });
});

test("M1: project names are never coerced to IDs", async (t) => {
  const { db, id } = setup(t);
  for (const name of [String(id), "00" + id]) {
    const target = createProject(db, name);
    await invoke(aiCaller(db), OPERATIONS.find((op) => op.name === "capture_text"), { project: name, text: "Ziel" }, { actor: "Audit" });
    assert.equal(db.get("SELECT project_id FROM items ORDER BY id DESC").project_id, target.id);
  }
});

const request = (db, url, bytes, during = async () => {}) => boardHandler(db)({
  method: "POST", headers: {}, async *[Symbol.asyncIterator]() { await during(); yield bytes; },
}, { writeHead() {}, end() {} }, new URL(url, "http://localhost"));

test("E1: malformed review never accepts everything", async (t) => {
  const { db, id } = setup(t);
  addItem(db, id, { title: "Test" }, { review: true });
  for (const ids of [null, "1", [false], undefined]) {
    await assert.rejects(request(db, `/api/projects/${id}/review`, Buffer.from(JSON.stringify({ ids, expected_revision: project(db, id).rev }))), { status: 400 });
    assert.equal(db.get("SELECT review FROM items").review, 1);
  }
});

test("R1/X02: revision floors survive purge and repeated restore", async (t) => {
  const { db, id } = setup(t), item = addItem(db, id, { title: "Test" }), copy = await createBackup(db.dir);
  for (let i = 0; i < 2; i++) {
    const edited = updateItem(db, item.id, { body: "old" }), rev = project(db, id).rev;
    trashProject(db, id);
    purgeProject(db, id);
    await restoreLive(db.dir, path.basename(copy.path), fingerprint(copy.manifest));
    assert.ok(project(db, id).rev > rev);
    assert.ok(db.get("SELECT item_revision FROM items").item_revision > edited.item_revision);
  }
});

test("R2: reject JSON and file writes straddling a restore", async (t) => {
  const { db, id } = setup(t), copy = await createBackup(db.dir);
  for (const [route, body] of [["items", '{"title":"late"}'], ["files?name=a.pdf", "%PDF-1.4 late"]]) {
    await assert.rejects(request(db, `/api/projects/${id}/${route}`, Buffer.from(body),
      () => restoreLive(db.dir, path.basename(copy.path), fingerprint(copy.manifest))), { status: 409 });
    assert.equal(db.get("SELECT count(*) AS n FROM items").n, 0);
  }
});

test("E7: personal reading progress stays with the original project", (t) => {
  const { db, id } = setup(t), { id: item } = addItem(db, id, { title: "Test" });
  markRead(db, id, { item, read: true });
  const original = readLearning(db, id), key = db.get("SELECT remote_key FROM projects").remote_key;
  db.run("UPDATE projects SET remote_key='different'");
  assert.deepEqual(readLearning(db, id).read, {});
  markRead(db, id, { item, read: false });
  db.run("UPDATE projects SET remote_key=?", key);
  assert.deepEqual(readLearning(db, id), original);
});

test("M3: temporary pagination cannot mix revisions", (t) => {
  const { db, id } = setup(t);
  const a = addTemporary(db, id, { title: "Temp", body: "old" });
  const inspect = (fields) => inspectProject({ db }, id, { view: "temporary", ...fields });
  const first = inspect({});
  updateTemporary(db, id, a.id, { body: "new" }, a.revision);
  assert.throws(() => inspect({ expected_revision: first.revision }), { status: 409 });
});

test("M07: tree reports effective access", (t) => {
  const { db, id } = setup(t);
  assert.equal(inspectProject({ db, writes: false }, id, { view: "tree" }).project.aiAccess, "read");
});

test("N02: unfinished tag has bounded parsing cost", () => {
  const start = performance.now();
  assert.equal(headOf("<" + "a".repeat(1_000_000)).title, null);
  assert.ok(performance.now() - start < 200);
});

test("R07: application settings are not ordinary local attachments", (t) => {
  const { db, root } = setup(t);
  for (const name of ["Library", "AppData"]) {
    const file = path.join(root, name, "settings.txt");
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, "synthetic");
    assert.throws(() => readLocalFile(file, { roots: [root], closed: db.dir }), { status: 403 });
  }
});

test("R02: an MCP import cannot claim a human origin or skip review", async (t) => {
  const { db } = setup(t);
  const data = { format: "astwerk", version: 1, items: [{ id: 1, title: "Test", origin: "Du", review: false }], links: [] };
  await invoke(aiCaller(db), OPERATIONS.find(op => op.name === "manage_project"), { operation: "import", data }, { actor: "Audit" });
  assert.deepEqual({ ...db.get("SELECT review, origin FROM items") }, { review: 1, origin: "Audit" });
});

test("R3/P05: orphaned blobs are neither public nor backed up", async (t) => {
  const { db } = setup(t), file = sha("orphan");
  fs.writeFileSync(path.join(db.files, file), "orphan");
  const handler = boardHandler(db);
  await assert.rejects(handler({ method: "GET", headers: {} }, { writeHead() {}, end() {} }, new URL("http://localhost/files/" + file)), { status: 404 });
  assert.equal((await createBackup(db.dir)).manifest.files.length, 0);
});

test("X05: incomplete ZIP directory cannot appear as a complete import", () => {
  const zip = zipWrite([["one", "test"], ["two", "test"]]);
  zip.writeUInt16LE(1, zip.length - 12);
  assert.throws(() => zipEntries(zip), { status: 415 });
});

test("X06: restricted projects retain AI restrictions on JSON import", (t) => {
  const { db, id } = setup(t);
  updateProject(db, id, { aiAccess: "none" });
  const result = importProject(db, exportProject(db, id));
  assert.equal(result.aiAccess, "none");
});

test("M2: foreign backlinks are logged in the project they disclose", async (t) => {
  const { db, id } = setup(t), target = addItem(db, id, { title: "Target" }), other = createProject(db, "Other");
  addItem(db, other.id, { title: "Ref", body: `[[#${target.id}]]` });
  const count = () => db.get("SELECT count(*) AS n FROM history_events WHERE project_id=?", other.id).n;
  const before = count();
  await invoke(aiCaller(db), OPERATIONS.find(op => op.name === "get_item"), { id: target.id, fields: ["backlinks"] }, { actor: "Audit" });
  assert.equal(count(), before + 1);
});

test("UI-4/U03: repeated creation has one effect", async (t) => {
  const { db, id } = setup(t);
  for (const [url, body] of [["/api/projects", { name: "One" }], [`/api/projects/${id}/capture`, { text: "One line" }]]) {
    const bytes = Buffer.from(JSON.stringify({ ...body, request_id: "attempt-" + Object.keys(body)[0] }));
    await request(db, url, bytes);
    await request(db, url, bytes);
  }
  assert.equal(db.get("SELECT count(*) AS n FROM projects").n, 2);
  assert.equal(db.get("SELECT count(*) AS n FROM items").n, 1);
});

test("E2: exact multi-project ZIP preserves forward and backward references", async (t) => {
  const { db, id, root } = setup(t), other = createProject(db, "Other");
  const a = addItem(db, id, { title: "A" });
  const b = addItem(db, other.id, { title: "B", body: `![[#${a.id}#Absatz]]` });
  updateItem(db, a.id, { body: `[[#${b.id}]]` });
  const file = path.join(root, "both.zip");
  fs.writeFileSync(file, Buffer.concat(await Array.fromAsync(exportZip(db))));
  const { projects } = await importZip(db, file, { exact: true });
  const [first, second] = db.all("SELECT id, body FROM items WHERE id>? ORDER BY title", b.id);
  assert.equal(first.body, `[[#${second.id}]]`);
  assert.equal(second.body, `![[#${first.id}#Absatz]]`);
  for (const { id } of projects) assert.deepEqual(verify(db, id), []);
});

test("X10: long words do not trigger quadratic re-scanning", () => {
  const start = performance.now(), long = "a".repeat(100_000);
  assert.deepEqual(wordsOf(long + " e-mail"), [long, "e", "mail", "email"]);
  assert.ok(performance.now() - start < 200);
});

test("K01/P01: a second board is refused but workspace clients can coexist", (t) => {
  const { db } = setup(t), options = { start: { command: "test", args: [] } };
  const board = openApp(db.dir, options);
  try {
    assert.throws(() => {
      const other = openApp(db.dir, options);
      other.close();
    }, /bereits geöffnet/);
  } finally { board.close(); }
});

test("P06: do not silently initialize over a missing workspace", (t) => {
  const { root } = setup(t), dir = path.join(root, "broken");
  fs.mkdirSync(path.join(dir, "files"), { recursive: true });
  fs.writeFileSync(path.join(dir, "files", sha("test")), "test");
  assert.throws(() => openWorkspace(dir).close(), /Sicherung/);
});

test("R11: cancellation ends a pending response body", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const provider = service("openai", "fake-test-key", async () => new Response(new ReadableStream({
    start(reader) { reader.enqueue(Buffer.from('{"data":')); },
    pull() { controller.abort(); },
    cancel() { cancelled = true; },
  })));
  await assert.rejects(provider.models(controller.signal), { status: 502 });
  assert.equal(cancelled, true);
});

test("F04/F05: heading whitespace and empty table lines have bounded cost", () => {
  const start = performance.now();
  splitCapture("# x" + " ".repeat(4000) + "y");
  assert.equal(plain("|  |\n".repeat(5000) + "End"), "End");
  assert.ok(performance.now() - start < 200);
});

test("UI-2: a matching previous value does not authorize an old draft after restore", async (t) => {
  const { db, id } = setup(t), entry = addItem(db, id, { title: "Test", body: "before" });
  const copy = await createBackup(db.dir);
  await restoreLive(db.dir, path.basename(copy.path), fingerprint(copy.manifest));
  const body = { generation: 0, project: id, created: entry.created, previous: { body: "before" }, body: "late" };
  const req = { method: "PATCH", headers: {}, async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); } };
  await assert.rejects(boardHandler(db)(req, {}, new URL("http://localhost/api/items/" + entry.id)), { status: 409 });
  assert.equal(db.get("SELECT body FROM items").body, "before");
});

function deep(t, count) {
  const { db, id } = setup(t);
  db.run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < ?)
    INSERT INTO items(id,project_id,parent_id,kind,title,created_at,updated_at)
    SELECT i,?,nullif(i-1,0),'topic','T'||i,'x','x' FROM n`, count, id);
  return { db, id };
}

test("E8: search and briefing traverse deeply nested topics", (t) => {
  const { db, id } = deep(t, 7000);
  assert.equal(searchTree(db.all("SELECT id, parent_id AS parent FROM items")).order.size, 7000);
  assert.ok(briefing(db, id).includes("T7000"));
});

test("P08: purging a deep tree does not exhaust SQLite cascade depth", (t) => {
  const { db, id } = deep(t, 1200);
  trashProject(db, id);
  purgeProject(db, id);
  assert.equal(db.get("SELECT count(*) AS n FROM items").n, 0);
});

test("R1: replacing a workspace with an empty one retains old revision floors", async (t) => {
  const { db, id, root } = setup(t), item = addItem(db, id, { title: "Test" });
  const a = await createBackup(db.dir), blank = openWorkspace(path.join(root, "other"));
  const b = await createBackup(blank.dir, { root: path.dirname(a.path) });
  blank.close();
  const old = updateItem(db, item.id, { body: "old" });
  for (const backup of [b, a]) await restoreLive(db.dir, path.basename(backup.path), fingerprint(backup.manifest));
  assert.ok(db.get("SELECT item_revision FROM items").item_revision > old.item_revision);
});

test("F14/F16: code and literal punctuation survive capture and remapping", () => {
  for (const line of ["2**8 bis 2**16", "__init__.py", "C#"]) {
    assert.equal(splitCapture("# " + line)[0].title, line);
  }
  assert.equal(splitCapture("Intro\n```\n# example\n- [ ] sample\n```").length, 1);
  assert.equal(splitAnswer("# 3. Oktober").branches[0].title, "3. Oktober");
  assert.equal(remapMentions("     ```\n[[#1]]", new Map([[1, 2]])), "     ```\n[[#2]]");
});

test("M06: wrong field types with a shadowed toString return client errors", (t) => {
  const { db, id } = setup(t), invalid = { toString: "x" };
  assert.throws(() => addItem(db, id, { title: "Test", kind: invalid }), { status: 400 });
  assert.throws(() => updateProject(db, id, { aiAccess: invalid }), { status: 400 });
});

test("F01: every long line survives a new database connection", async (t) => {
  const { db, id } = setup(t);
  const payloads = [91, 128, 501, 4096].map((n, i) => "x".repeat(n) + "🌳" + i);
  const text = ["# ", "## ", "- [ ] ", "Entscheidung: "].map((tag, i) => tag + payloads[i]).join("\n");
  capture(db, id, text);
  const answer = projectFromAnswer(db, text), mcp = createProject(db, "MCP");
  await invoke(aiCaller(db), OPERATIONS.find(op => op.name === "capture_text"), { project: mcp.id, text }, { actor: "Audit" });
  const reader = openWorkspace(db.dir);
  try {
    for (const project of [id, answer.id, mcp.id]) {
      const bodies = reader.all("SELECT body FROM items WHERE project_id=?", project).map(row => row.body);
      for (const line of payloads) assert.equal(bodies.filter(body => body.includes(line)).length, 1);
      assert.deepEqual(verify(reader, project), []);
    }
  } finally { reader.close(); }
});

test("X01/L01: opposite edit order across restore cannot poison cached object IDs", async (t) => {
  const { db, id } = setup(t), second = openWorkspace(db.dir);
  t.after(() => second.close());
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11) });
  const tasks = ["One", "Two"].map(title => addItem(db, id, { title, kind: "task" }));
  const copy = await createBackup(db.dir);
  for (const task of tasks) updateItem(second, task.id, { status: "done" });
  await restoreLive(db.dir, path.basename(copy.path), fingerprint(copy.manifest));
  for (const task of tasks.toReversed()) updateItem(db, task.id, { status: "done" });
  addItem(second, id, { title: "Next" });
  addItem(db, id, { title: "After" });
  assert.deepEqual(verify(db, id), []);
});

test("X03: 76 MiB survives exact ZIP export and import into a fresh folder", async (t) => {
  const { db, id, root } = setup(t), bytes = Buffer.alloc(76 * 1024 * 1024, 97);
  bytes.write("%PDF-1.4 ");
  const [entry] = attach(db, id, { name: "large.pdf", bytes });
  assert.throws(() => exportProject(db, id, { json: true }), { status: 413 });
  const file = path.join(root, "large.zip"), output = openWorkspace(path.join(root, "destination"));
  try {
    for await (const chunk of exportZip(db, id)) fs.appendFileSync(file, chunk);
    await importZip(output, file, { exact: true });
    const copied = output.get("SELECT file FROM items");
    assert.equal(copied.file, entry.file);
    assert.ok(readBlob(output, copied).equals(bytes));
  } finally { output.close(); }
});

test("X04/R6: a missing attachment prevents a successful restore or backup status", async (t) => {
  const { db, id, root } = setup(t);
  const [file] = attach(db, id, { name: "missing.pdf", bytes: Buffer.from("%PDF-1.4 missing") });
  fs.unlinkSync(path.join(db.files, file.file));
  const copy = await createBackup(db.dir);
  const cli = (...args) => spawnSync(process.execPath, ["bin/astwerk.mjs", ...args], { encoding: "utf8" });
  for (const result of [cli("backup", "--data", db.dir), cli("restore", "--from", copy.path, "--data", path.join(root, "result"))]) {
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /missing.pdf/);
  }
  const keeper = backupKeeper(db);
  try {
    await assert.rejects(keeper.beforeUpdate(), /missing.pdf/);
    await assert.rejects(restoreLive(db.dir, path.basename(copy.path), fingerprint(copy.manifest)), /missing.pdf/);
  } finally { keeper.stop(); }
});

test("N01: invalid request targets cannot stop the board", async (t) => {
  const { db } = setup(t), server = createServer(db, { host: "localhost" });
  t.after(() => server.close());
  const get = url => new Promise(resolve => {
    let code;
    server.emit("request", { method: "GET", headers: { host: "localhost" }, url },
      { writeHead(status) { code = status; }, end() { resolve(code); } });
  });
  assert.equal(await get("//"), 400);
  assert.equal(await get("/api/info"), 200);
});

test("F01/F02: read_files advances at Unicode boundaries, even across a joined emoji", async t => {
  const { db, id } = setup(t), operation = OPERATIONS.find(op => op.name === "read_files");
  const first = "a".repeat(59_999), last = "🧑‍💻 Ende", bytes = Buffer.from(first + last);
  const file = saveFile(db, id, { name: "text.txt", bytes }, { limit: bytes.length });
  const read = async offset => (await invoke(aiCaller(db), operation, { ids: [file.id], offset }, { actor: "Audit" })).content[1].text;
  const part = await read(0);
  assert.ok(part.isWellFormed());
  assert.match(part, /offset=59999\]/);
  assert.equal(part.split("\n\n")[1], first);
  assert.equal((await read(59_999)).split("\n\n")[1], last);
  await assert.rejects(read(60_000), { status: 400 });
});

test("F01/F02: the board text preview keeps complete characters at its limit", async t => {
  const { db, id } = setup(t), start = "ü".repeat(199_999), bytes = Buffer.from(start + "🌳 Ende");
  const file = saveFile(db, id, { name: "text.txt", bytes }, { limit: bytes.length });
  const view = await readableText(db, file);
  assert.ok(view.truncated);
  assert.ok(view.text.isWellFormed());
  assert.equal(view.text, start);
});

test("F02: a UTF-8 table byte cut does not turn its preview into Windows text", async t => {
  const { db, id } = setup(t), bytes = Buffer.from("Ü," + "a".repeat(799_996) + "Ö\n");
  const file = saveFile(db, id, { name: "text.csv", bytes }, { limit: bytes.length });
  const view = await readableText(db, file);
  assert.equal(view.text.slice(0, 2), "Ü,");
  assert.ok(view.truncated);
});

test("F02: CSV previews and cells use the encoding of the full file and complete characters", () => {
  const windows = Buffer.from([0xc3, 0xbc, 0x3b, 0xfc]);
  assert.equal(tableText(windows, 2), tableText(windows).slice(0, 2));
  assert.equal(tableText(Buffer.from("Ü;🌳"), 4), "Ü;");
  const start = "ü".repeat(1_999), bytes = Buffer.from("A;B\n" + start + "🌳;1");
  assert.equal(openTable(bytes, "text/csv")({}).sheet.rows[0].cells[0].value, start + " …");
});

test("F01/F02: read_files still makes progress with a grapheme longer than one reply", async t => {
  const { db, id } = setup(t), operation = OPERATIONS.find(op => op.name === "read_files");
  const source = "e" + "\u0301".repeat(62_000) + "!", bytes = Buffer.from(source);
  const file = saveFile(db, id, { name: "accent.txt", bytes }, { limit: bytes.length });
  const read = async offset => (await invoke(aiCaller(db), operation, { ids: [file.id], offset }, { actor: "Audit" })).content[1].text;
  const part = await read(0), cursor = Number(/offset=(\d+)\]/.exec(part)?.[1]);
  assert.ok(cursor > 0 && cursor <= 60_000);
  assert.equal(part.split("\n\n")[1] + (await read(cursor)).split("\n\n")[1], source);
});

test("F03: the board never buffers the files of an MCP batch, including originals, images and byte ranges", async t => {
  const { db, id } = setup(t), operation = OPERATIONS.find(op => op.name === "read_files");
  const paper = pdf(["Batch fixture"]), picture = png(12, 12);
  const files = [paper, picture].map((bytes, i) => saveFile(db, id, { name: i ? "green.png" : "test.pdf", bytes }, { limit: bytes.length }));
  const read = args => invoke(aiCaller(db), operation, args, { actor: "Audit" });
  const buffered = [], original = fs.readFileSync;
  const mock = t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (typeof file === "string" && path.dirname(file) === db.files) buffered.push(path.basename(file));
    return original(file, ...args);
  });
  try {
    const { content } = await read({ ids: files.map(f => f.id), include_original: true });
    assert.ok(content.some(part => part.text?.includes("Batch fixture")));
    assert.equal(content.find(part => part.type === "resource").resource.blob, paper.toString("base64"));
    assert.equal(content.find(part => part.type === "image").data, picture.toString("base64"));
    const range = JSON.parse((await read({ ids: [files[0].id], byte_offset: 2, byte_limit: 7 })).content[0].text);
    assert.deepEqual([range.base64, range.next_byte_offset], [paper.subarray(2, 9).toString("base64"), 9]);
    // A cached preview must not stand in for the integrity check, even for one byte.
    const broken = Buffer.from(paper);
    broken[broken.length - 1] ^= 1;
    fs.writeFileSync(path.join(db.files, files[0].file), broken);
    await assert.rejects(read({ ids: [files[0].id], byte_offset: 0, byte_limit: 1 }), /Prüfsumme/);
    assert.deepEqual(buffered, []);
  } finally { mock.mock.restore(); }
});

test("F03/X04: a repair after preparing a read cannot return a stale byte count or cursor", async t => {
  const { db, id } = setup(t), bytes = Buffer.from("synthetic");
  const file = saveFile(db, id, { name: "test.txt", bytes }, { limit: bytes.length });
  const stored = path.join(db.files, file.file);
  fs.writeFileSync(stored, bytes.subarray(0, 1));
  const operation = OPERATIONS.find(op => op.name === "read_files");
  const repaired = { ...operation, run(...args) {
    fs.writeFileSync(stored, bytes);
    return operation.run(...args);
  } };
  const args = { ids: [file.id], byte_offset: 0, byte_limit: 1 };
  await assert.rejects(invoke(aiCaller(db), repaired, args, { actor: "Audit" }), { status: 409 });
  const result = await invoke(aiCaller(db), operation, args, { actor: "Audit" });
  assert.equal(JSON.parse(result.content[0].text).next_byte_offset, 1);
});

test("F03: MCP text extraction keeps the board event loop available", async (t) => {
  const { db, id } = setup(t);
  const bytes = Buffer.from("abstract ".repeat(20000));
  const { id: file } = saveFile(db, id, { name: "paper.txt", bytes }, { limit: bytes.length });
  const operation = OPERATIONS.find(op => op.name === "read_files");
  let yielded = false;
  setImmediate(() => { yielded = true; });
  const result = await invoke(aiCaller(db), operation, { ids: [file] }, { actor: "Audit" });
  assert.equal(yielded, true);
  assert.ok(result.content.some(({ text }) => text.includes("abstract")));
  const [document] = attach(db, id, { name: "paper.pdf", bytes: pdf(["A synthetic paper"]) });
  const extraction = invoke(aiCaller(db), operation, { ids: [document.id] }, { actor: "Audit" });
  assert.equal(project(db, id).name, "Test");
  assert.ok((await extraction).content.some(({ text }) => text.includes("A synthetic paper")));
});

test("UI-1/R2: a dialog opened before restore cannot submit into the new workspace", async (t) => {
  const { db, id } = setup(t), copy = await createBackup(db.dir);
  await restoreLive(db.dir, path.basename(copy.path), fingerprint(copy.manifest));
  const req = { method: "POST", headers: { "x-astwerk-generation": "0" },
    async *[Symbol.asyncIterator]() { yield Buffer.from('{"title":"stale"}'); } };
  await assert.rejects(boardHandler(db)(req, { writeHead() {}, end() {} }, new URL("http://localhost/api/projects/" + id + "/items")), { status: 409 });
  assert.equal(db.get("SELECT count(*) AS n FROM items").n, 0);
});

test("X04: healthy local copy cannot hide damaged backup on live restore", async (t) => {
  const { db, id } = setup(t);
  const [file] = attach(db, id, { name: "test.pdf", bytes: Buffer.from("%PDF-1.4 test") });
  const backup = await createBackup(db.dir);
  fs.writeFileSync(path.join(backup.path, "files", file.file), "broken");
  await assert.rejects(restoreLive(db.dir, path.basename(backup.path), fingerprint(backup.manifest)), /test\.pdf/);
  assert.equal(db.generation(), 0);
});

test("X06: legacy export with unknown permissions stays private", (t) => {
  const { db, id } = setup(t), data = exportProject(db, id);
  delete data.project.aiAccess;
  assert.equal(importProject(db, data).aiAccess, "none");
});

test("E7: no learning data under a missing project key", (t) => {
  const { db, id } = setup(t), entry = addItem(db, id, { title: "Test" });
  db.run("UPDATE projects SET remote_key=NULL");
  assert.throws(() => markRead(db, id, { item: entry.id, read: true }), { status: 409 });
});
