// The same legal tree must fit on the way out and back in.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { openWorkspace } from "../src/server/workspace.mjs";
import { createProject } from "../src/server/projects.mjs";
import { saveProjectTemplate } from "../src/server/templates.mjs";
import { vaultFiles } from "../src/server/vault.mjs";
import { readVault } from "../src/server/vault-import.mjs";
import { briefing } from "../src/server/board.mjs";
import { find } from "../src/server/search.mjs";
import { OPERATIONS } from "../src/server/operations.mjs";
import { rankItems, searchTree } from "../src/shared/search.mjs";

process.env.ASTWERK_ENV = "test";
const size = 12_000;
function setup(t, count = size) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-deep-")), db = openWorkspace(dir);
  const { id } = createProject(db, "Baum");
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  db.run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < ?)
    INSERT INTO items(id,project_id,parent_id,kind,title,created_at,updated_at)
    SELECT i,?,nullif(i-1,0),'topic','T'||i,'x','x' FROM n`, count, id);
  return { db, id };
}

test("E8/P08: search, briefing and structure copy visit all 12,000 topics", t => {
  const { db, id } = setup(t);
  const tree = searchTree(db.all("SELECT id, parent_id AS parent FROM items"));
  assert.equal(tree.order.size, size);
  const summary = briefing(db, id);
  assert.ok(summary.length < 2_000_000);
  assert.ok(summary.indexOf("T12000") > summary.indexOf("T11999"));
  const copy = createProject(db, "Kopie", { topicsFrom: id });
  const result = db.all("SELECT id, parent_id AS parent, title FROM items WHERE project_id=? ORDER BY id", copy.id);
  assert.equal(result.length, size);
  for (const [at, { parent, title }] of result.entries()) {
    assert.equal(title, "T" + (at + 1));
    assert.equal(parent, result[at - 1]?.id ?? null);
  }
});

test("E8: oversized deep templates give a size error and leave no partial template", t => {
  const { db, id } = setup(t);
  for (const contents of [false, true]) {
    assert.throws(() => saveProjectTemplate(db, { project: id, name: "Vorlage", contents }), { status: 413 });
    assert.equal(db.get("SELECT count(*) n FROM templates").n, 0);
  }
});

const chain = (n, data) => Array.from({ length: n }, (_, index) => ({ id: index + 1, parent: index || null, ...data(index + 1) }));
const note = id => ({ kind: "topic", title: "T" + id, body: "Text " + id });
test("E8: include and exclude apply down to the last level and preserve the whole path", () => {
  const items = chain(size, note);
  items.push({ id: size + 1, parent: 1, ...note(size + 1) }, { id: size + 2, parent: null, ...note(size + 2) });
  const tree = searchTree(items);
  const search = filters => rankItems(items, filters, tree);
  assert.equal(search({ within: [1, 2] }).total, size + 1);
  assert.equal(search({ exclude: [1] }).total, 1);
  assert.deepEqual(search({ within: [1], exclude: [2] }).results.map(hit => hit.item.id), [1, size + 1]);
  const bottom = search({ within: [2], offset: size - 2 }).results[0].describe();
  assert.equal(bottom.item.id, size);
  assert.equal(bottom.path.length, size - 1);
  assert.deepEqual(bottom.path[0], { id: 1, title: "T1" });
  assert.deepEqual(bottom.path.at(-1), { id: size - 1, title: "T11999" });
});

test("E8: long repeated paths page without dropping a result or cutting a path", t => {
  const { db, id } = setup(t), start = size - 20;
  const read = offset => find(db, id, { offset, limit: 20 });
  let offset = start;
  while (offset < size) {
    const page = read(offset);
    assert.equal(page.total, size);
    assert.ok(page.results.length > 0);
    const bytes = Buffer.byteLength(JSON.stringify(page));
    t.diagnostic(`offset ${offset}, ${page.results.length} complete paths, ${bytes} bytes`);
    assert.ok(bytes < 2.1 * 1024 ** 2);
    for (const { item, path } of page.results) {
      assert.equal(item.id, ++offset);
      assert.equal(path.length, item.id - 1);
      assert.equal(path[0].id, 1);
      assert.equal(path.at(-1).id, item.parent);
    }
    assert.equal(page.next_offset, offset < size ? offset : undefined);
  }
  const search = OPERATIONS.find(op => op.name === "search").run;
  const c = { db, project: () => id, track() {} };
  const first = search(c, { project: id, offset: start, limit: 20 });
  assert.equal(first.at(-1).next_offset, start + first.length - 1);
  assert.ok(first[0].path.startsWith("T1 › T2 › "));
  const narrow = search(c, { project: id, offset: start, limit: 20, fields: ["title"] });
  assert.equal(narrow.length, 20);
  assert.equal(narrow.at(-1).id, size);
  assert.ok(narrow.every(hit => !Object.hasOwn(hit, "path")));
});

test("E8: briefing is not limited by the engine's maximum function argument count", t => {
  const { db, id } = setup(t, 132_000);
  const text = briefing(db, id);
  assert.ok(text.includes("T132000"));
  assert.ok(text.length < 9_000_000);
});
const filesOf = (items, todos = { folders: [], assignments: {} }) => [...vaultFiles({ project: { name: "Tief" }, items, links: [], todos })]
  .map(({ path, bytes }) => ({ path, size: bytes.length, read: () => bytes }));

test("E8: deep notes round-trip through Markdown alone with bounded paths", async () => {
  const items = chain(size, note);
  const files = filesOf(items);
  assert.ok(files.every(file => Buffer.byteLength(file.path) < 1024));
  const { data: { items: read }, report } = await readVault(files);
  assert.deepEqual(report.warnings, []);
  assert.equal(read.length, items.length);
  for (const [at, { id, parent, body, title }] of read.entries()) {
    assert.deepEqual({ id, parent, body, title, kind: read[at].kind }, items[at]);
  }
});

test("E8: export 12,000 nested to-do folders without losing the task at the bottom", async () => {
  const folders = chain(size, id => ({ id: "f" + id, name: "Liste " + id, parent: id === 1 ? null : "f" + (id - 1) }));
  const items = [{ ...note(1), id: 1, parent: null, kind: "task", status: "open" }];
  const todos = { folders, assignments: { 1: ["f12000"] } };
  const files = filesOf(items, todos);
  assert.match(files.find(file => file.path.endsWith("/Aufgaben.md")).read().toString(), /Liste 12000\n\n- \[ \] \[\[T1\]\]/);
  assert.deepEqual((await readVault(files)).data.todos, todos);
});

test("E8: a missing or damaged continuation cannot silently split a branch", async () => {
  const files = filesOf(chain(12, id => ({ ...note(id), title: "Ä".repeat(90) })));
  const marker = files.find(file => file.path.endsWith("Verzweigungen.json"));
  assert.ok(marker);
  for (const list of [files.filter(file => file !== marker), files.map(file => file === marker ? { ...file, read: () => Buffer.from("[]") } : file)]) {
    await assert.rejects(readVault(list), { status: 415 });
  }
  const [cut] = JSON.parse(marker.read());
  const changed = await readVault(files.map(file => file.path === cut.path ? { ...file, path: "Neu.md" } : file));
  assert.ok(changed.report.warnings.some(line => line.includes("verschoben")));
  assert.equal(changed.data.items.find(row => row.id === cut.id).parent, null);
});

test("X07/E8: no note has the same path as an exported folder, even with .md in a title", async () => {
  const items = [{ ...note(1), id: 1, title: "A", parent: null }, { ...note(2), id: 2, title: "A.md", parent: null }, { ...note(3), id: 3, parent: 2 }];
  for (const swap of [false, true]) {
    const files = filesOf(items.map(item => ({ ...item, position: swap ? 4 - item.id : item.id })));
    assert.ok(!files.some(a => files.some(b => b.path.startsWith(a.path + "/"))));
    assert.deepEqual((await readVault(files)).data.items.map(({ title, parent }) => [title, parent]), [["A", null], ["A.md", null], ["T3", 2]]);
  }
});

test("X07/E8: a topic named like ZIP metadata is never hidden on reimport", async () => {
  const items = chain(2, note);
  items[0].title = "__MACOSX";
  const { data: { items: read }, report } = await readVault(filesOf(items));
  assert.equal(report.hidden, 0);
  assert.deepEqual(read.map(({ title, parent }) => [title, parent]), [["__MACOSX", null], ["T2", 1]]);
});

test("E8/P08: a legacy import shares parent walks for tasks below the same deep topic", async () => {
  const { legacyTodos } = await import("../src/server/todos.mjs");
  const count = 500;
  let visits = 0;
  const rows = Array.from({ length: count }, (_, n) => ({
    id: n + 1, title: "T" + (n + 1), kind: "topic", get parent() { visits++; return n || null; },
  }));
  for (let i = 1; i <= count; i++) rows.push({ id: count + i, parent: count, kind: "task" });
  const result = legacyTodos(rows);
  assert.equal(result.folders.length, count);
  assert.deepEqual(result.assignments[count * 2], ["topic-" + count]);
  assert.ok(visits <= count * 2, "each shared ancestor should be visited once, got " + visits);
});
