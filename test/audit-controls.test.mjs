// M01: exercise each invariant independently, including its state after a
// refusal. The old broad success checks could pass with several faults at once.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { blobPath, readBlob } from "../src/server/blobs.mjs";
import { aiCaller, invoke } from "../src/server/calls.mjs";
import { attach } from "../src/server/capture.mjs";
import { applyChanges, undoChange } from "../src/server/changes.mjs";
import { describeError } from "../src/server/errors.mjs";
import { addItem, deleteItem, item, items, restoreItems, updateItem } from "../src/server/items.mjs";
import { OPERATIONS } from "../src/server/operations.mjs";
import { createProject, project, setArchived } from "../src/server/projects.mjs";
import { addTemporary, listTemporary, sweepTemporary } from "../src/server/temporary.mjs";
import { workState } from "../src/server/work.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";

process.env.ASTWERK_ENV = "test";

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-controls-")), db = openWorkspace(dir);
  t.after(() => { db.close(); fs.rmSync(dir, { force: true, recursive: true }); });
  const { id } = createProject(db, "Trees");
  const add = (title, fields) => addItem(db, id, { kind: "note", title, parent: null, ...fields });
  const rev = () => project(db, id).rev;
  const call = (name, args) => invoke(aiCaller(db, { trash: true, history: true }),
    OPERATIONS.find(op => op.name === name), args, { actor: "Audit (MCP)" });
  const change = operations => applyChanges(db, id, { operations, expected_revision: rev() }, { actor: "Audit" });
  return { db, id, rev, add, call, change };
}

const rejected = (status, code, action, matches) => error => {
  const response = describeError(error);
  assert.deepEqual([response.status, response.body.code, response.body.action], [status, code, action]);
  assert.match(response.body.error, matches);
  assert.equal(response.body.error, response.body.message);
  return true;
};

test("M01.1: stale MCP changes report the current revision and leave a newer edit intact", async t => {
  const { db, add, rev, call } = setup(t), first = add("First");
  const now = updateItem(db, first.id, { body: "Newer" }), at = rev();
  const write = expected_revision => call("update_item", { id: first.id, expected_revision, body: "Other" });
  await assert.rejects(write(first.item_revision), error => {
    rejected(409, "REVISION_CONFLICT", "refresh", /expected_revision/)(error);
    assert.equal(error.details.current_revision, now.item_revision);
    return true;
  });
  assert.equal(rev(), at);
  assert.equal(item(db, first.id).body, "Newer");
  await write(now.item_revision);
  assert.equal(item(db, first.id).body, "Other");
});

test("M01.2: undo never rewinds edits made after the change set", t => {
  const { db, id, add, rev, change } = setup(t), first = add("First");
  const { undo_token } = change([{ op: "edit", id: first.id, fields: { title: "Next" } }]);
  updateItem(db, first.id, { body: "Newer" });
  const at = rev(), current = item(db, first.id);
  assert.throws(() => undoChange(db, id, undo_token, "Audit"), rejected(409, "REVISION_CONFLICT", "refresh", /Neuere Änderungen/));
  assert.deepEqual(item(db, first.id), current);
  assert.equal(rev(), at);
});

test("M01.3: deleting and restoring a topic includes descendants but never an adjacent branch", t => {
  const { db, id, add } = setup(t);
  const a = add("Topic", { kind: "topic" }), b = add("Note", { parent: a.id }), c = add("Nested", { parent: b.id }), other = add("Keep");
  const { token, count } = deleteItem(db, a.id);
  assert.equal(count, 3);
  assert.deepEqual(items(db, id).map(row => row.id), [other.id]);
  assert.deepEqual(db.all("SELECT id FROM items WHERE deleted = ? ORDER BY id", token).map(row => row.id), [a.id, b.id, c.id]);
  restoreItems(db, token);
  assert.deepEqual(items(db, id).map(row => [row.id, row.parent]), [[a.id, null], [b.id, a.id], [c.id, b.id], [other.id, null]]);
});

test("M01.4: a sweep expires only due entries, including across projects", t => {
  const { db, id } = setup(t), other = createProject(db, "Not due").id;
  const add = (project, title, minutes) => addTemporary(db, project, { title, expiresInMinutes: minutes });
  const first = add(id, "Due", 1), keep = add(id, "Keep", 120), later = add(other, "Later", 90);
  assert.equal(sweepTemporary(db, first.expires), 1);
  assert.equal(sweepTemporary(db, first.expires), 0);
  assert.deepEqual(listTemporary(db, id).items.map(it => it.id), [keep.id]);
  assert.deepEqual(listTemporary(db, other).items.map(it => it.id), [later.id]);
});

test("M01.5: even a second claimant that knows the current revisions cannot take a live claim", async t => {
  const { db, add, call } = setup(t), task = add("One owner", { kind: "task" });
  const claim = (worker, expected_revision, expected_work_revision) => call("task_claim", { id: task.id, action: "claim",
    expected_revision, expected_work_revision, secret: worker.repeat(64) });
  const mine = await claim("a", task.item_revision, 0), current = workState(db, task.id);
  await assert.rejects(claim("b", mine.item_revision, mine.work_revision), rejected(409, "REVISION_CONFLICT", "refresh", /bereits übernommen/));
  assert.deepEqual(workState(db, task.id), current);
});

test("M01.6: archived projects stay readable and refuse AI writes with the right reason", async t => {
  const { db, id, rev, add, call } = setup(t), original = add("Keep");
  setArchived(db, id, true);
  const before = rev(), input = { project: id, items: [{ title: "Later" }] };
  assert.equal((await call("get_item", { id: original.id })).title, original.title);
  await assert.rejects(call("add_items", input), rejected(403, "PERMISSION_DENIED", "request_access", /archiviert/));
  assert.equal(rev(), before);
  assert.equal(items(db, id).length, 1);
  setArchived(db, id, false);
  await call("add_items", input);
  assert.equal(items(db, id).length, 2);
});

test("M01.7: trashing needs the exact project name even when the revision and ID match", async t => {
  const { db, id, call, rev } = setup(t), at = rev();
  const trash = confirm_name => call("trash_project", { project: id, confirm_name, expected_revision: at });
  await assert.rejects(trash("Tree"), rejected(400, "CONFIRMATION_REQUIRED", "ask_human", /confirm_name/));
  assert.equal(rev(), at);
  assert.equal(project(db, id).name, "Trees");
  await trash("Trees");
  assert.throws(() => project(db, id), { status: 404 });
});

test("M01.8: a damaged historical object cannot supply undo, even when it still parses", t => {
  const { db, id, add, rev, change } = setup(t), first = add("First");
  const { undo_token } = change([{ op: "edit", id: first.id, fields: { title: "Current" } }]);
  const at = rev(), current = item(db, first.id);
  const { version } = db.get("SELECT version FROM history_undo WHERE token = ?", undo_token);
  const { manifest } = db.get("SELECT manifest FROM history_versions WHERE project_id = ? AND version = ?", id, version);
  const object = JSON.parse(manifest).items.find(([entry]) => entry === first.id)[1];
  const saved = db.get("SELECT json FROM history_objects WHERE id = ?", object).json;
  db.run("UPDATE history_objects SET json = json_set(json, '$.title', 'Wrong') WHERE id = ?", object);
  assert.throws(() => undoChange(db, id, undo_token, "Audit"), { status: 409, message: /Prüfsumme/ });
  assert.deepEqual(item(db, first.id), current);
  assert.equal(rev(), at);
  db.run("UPDATE history_objects SET json = ? WHERE id = ?", saved, object);
  undoChange(db, id, undo_token, "Audit");
  assert.equal(item(db, first.id).title, "First");
});

test("M01.9: same-size corruption is refused before a reader receives the file", t => {
  const { db, id } = setup(t), bytes = Buffer.from("%PDF-1.4 synthetic");
  const [file] = attach(db, id, { name: "keep.pdf", bytes });
  assert.deepEqual(readBlob(db, file), bytes);
  const changed = Buffer.from(bytes);
  changed[changed.length - 1] ^= 1;
  fs.writeFileSync(blobPath(db, file.file), changed);
  assert.throws(() => readBlob(db, file), { status: 500, code: "INTERNAL_ERROR", message: /Prüfsumme/ });
});
