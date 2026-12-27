import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { aiCaller, invoke } from "../src/server/calls.mjs";
import { readLayout, saveLayout } from "../src/server/layout.mjs";
import { OPERATIONS } from "../src/server/operations.mjs";
import { createProject, updateProject } from "../src/server/projects.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";

process.env.ASTWERK_ENV = "test";

function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-layout-"));
  const db = openWorkspace(path.join(home, "data"));
  t.after(() => { db.close(); fs.rmSync(home, { recursive: true, force: true }); });
  const a = createProject(db, "Garden"), b = createProject(db, "Forest"), hidden = createProject(db, "Hidden");
  updateProject(db, b.id, { aiAccess: "read" });
  updateProject(db, hidden.id, { aiAccess: "none" });
  const key = id => db.get("SELECT remote_key FROM projects WHERE id = ?", id).remote_key;
  const mine = [key(a.id)], visible = [...mine, key(b.id)];
  const layout = saveLayout(db, {
    expected_revision: 0, root: ["f-empty", "f-mixed", "f-read", "p-" + a.id],
    folders: [
      { key: "f-empty", name: "Private future work", children: [], color: "green", open: true },
      { key: "f-mixed", name: "Shared", children: ["p-" + hidden.id, "p-" + b.id], color: "teal", open: true },
      { key: "f-read", name: "Other empty", children: [], color: "rose", open: false },
    ],
  });
  const call = (only, name, input = {}, writes = true) => invoke(aiCaller(db, { only, writes, creates: !only, history: true }),
    OPERATIONS.find(op => op.name === name), input, { actor: "Audit" });
  const read = (only, writes) => call(only, "get_workspace_layout", {}, writes);
  const write = (only, { revision: expected_revision, root, folders }, request_id) =>
    call(only, "organize_workspace", { expected_revision, root, folders, ...(request_id && { request_id }) });
  return { db, a, b, key, layout, mine, visible, read, write };
}

test("R09/R2: connections with a project selection cannot read the names of unassigned folders", async t => {
  const { mine, layout, read } = setup(t);
  for (const writes of [true, false]) for (const only of [[], mine]) {
    const view = await read(only, writes);
    assert.deepEqual(view.folders, []);
    assert.deepEqual(view.root, only.length ? ["p-1"] : []);
  }
  assert.equal((await read(null)).folders[0].name, layout.folders[0].name);
});

test("R09/R2: an empty or exclusively read-only selection cannot create a global folder", async t => {
  const { db, b, key, layout, read, write } = setup(t);
  for (const only of [[], [key(b.id)]]) {
    const board = await read(only);
    const folder = { key: "f-new", name: "New", children: [], color: "green", open: true };
    await assert.rejects(write(only, { ...board, root: [...board.root, folder.key], folders: [...board.folders, folder] }), { status: 403 });
    assert.deepEqual(readLayout(db), layout);
  }
});

test("R09/R2: a writable selection can file its project but cannot reorder a shared folder or store private empty folders", async t => {
  const { db, a, layout, visible, read, write } = setup(t);
  const board = await read(visible), shared = board.folders.find(f => f.key === "f-mixed");
  const extra = { key: "f-new", name: "New", children: [], color: "blue", open: true };
  for (const attempt of [
    { ...board, root: [...board.root].reverse() },
    { ...board, folders: board.folders.map(f => f === shared ? { ...f, name: "Renamed" } : f) },
    { ...board, root: [...board.root, extra.key], folders: [...board.folders, extra] },
  ]) {
    await assert.rejects(write(visible, attempt), { status: 403 });
    assert.deepEqual(readLayout(db), layout);
  }
  const done = await write(visible, { ...board, root: [shared.key, extra.key], folders: [shared, { ...extra, children: ["p-" + a.id] }] });
  assert.deepEqual(done.folders.map(f => f.key), ["f-mixed", "f-new"]);
  assert.deepEqual(readLayout(db).folders.find(f => f.key === shared.key), layout.folders[1]);
  assert.deepEqual(readLayout(db).folders.find(f => f.key === "f-empty"), layout.folders[0]);
});

test("R09/R2: a narrowed grant cannot replay an unrestricted workspace receipt containing private names", async t => {
  const { visible, read, write } = setup(t);
  const board = await read(null);
  const original = await write(null, board, "before-narrowing");
  assert.deepEqual(await write(null, board, "before-narrowing"), original);
  await assert.rejects(write(visible, board, "before-narrowing"), { status: 403 });
});
