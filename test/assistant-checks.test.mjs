import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { assistantRoutes } from "../src/server/assistant-api.mjs";
import { assistantChecks, checkBundledSkills } from "../src/server/assistant-checks.mjs";
import { toolIssues } from "../src/server/assistant-events.mjs";
import { aiCaller, invoke } from "../src/server/calls.mjs";
import { INLINE_FILES, OPERATIONS } from "../src/server/operations.mjs";
import { createProject } from "../src/server/projects.mjs";
import { BUNDLED_SKILLS, loadCatalog, loadedNativeSkills } from "../src/server/skills.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";
import { startInstance } from "../tools/instance.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
function folder(t, close) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-checks-"));
  t.after(async () => {
    try { await close?.(); }
    finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  return dir;
}
function installation(t) {
  const dir = folder(t);
  fs.cpSync(path.join(ROOT, "skills"), dir, { recursive: true });
  const write = (name, body) => fs.writeFileSync(path.join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: Check\n---\n${body}\n`);
  return { dir, write, check: () => checkBundledSkills({ dir }) };
}
function workspace(t) {
  let db;
  db = openWorkspace(folder(t, () => db?.close()));
  return db;
}

test("the local check leaves MCP, external skills and project data untouched, even without a model", t => {
  const db = workspace(t);
  const routes = [];
  assistantRoutes((method, path) => routes.push(path), db, {});
  assert.deepEqual(routes, [], "no diagnostic route without the local assistant");
  const original = process.env.ASTWERK_SKILL;
  t.after(() => { if (original === undefined) delete process.env.ASTWERK_SKILL; else process.env.ASTWERK_SKILL = original; });
  const loaded = loadCatalog({ external: null }).skills;
  assert.deepEqual(loaded.map(skill => skill.name), BUNDLED_SKILLS);
  assert.deepEqual(checkBundledSkills({ loaded }), []);
  delete process.env.ASTWERK_SKILL;
  const before = db.get("SELECT total_changes() AS n").n;
  assert.deepEqual(assistantChecks(db), { issues: [] });
  assert.equal(loadedNativeSkills(), undefined);
  process.env.ASTWERK_SKILL = "off";
  assert.deepEqual(assistantChecks(db), { issues: [{ code: "skills-off" }] });
  assert.equal(db.get("SELECT total_changes() AS n").n, before);
});

test("broken or redirected bundled skills are diagnosed separately without disclosing their contents", t => {
  const { dir, write, check } = installation(t);
  fs.rmSync(path.join(dir, "astwerk-structure"), { recursive: true });
  fs.writeFileSync(path.join(dir, "astwerk-writing", "SKILL.md"), "---\nname: private-marker\ndescription: invalid\n---\nPrivate data");
  write("astwerk-review", "  ");
  fs.renameSync(path.join(dir, "astwerk"), path.join(dir, "elsewhere"));
  fs.symlinkSync(path.join(dir, "elsewhere"), path.join(dir, "astwerk"), "junction");
  assert.deepEqual(check(), [
    { code: "skill-invalid", skill: "astwerk" },
    { code: "skill-invalid", skill: "astwerk-writing" },
    { code: "skill-missing", skill: "astwerk-structure" },
    { code: "skill-invalid", skill: "astwerk-review" },
  ]);
});

test("explicit tools, views and dependencies are checked independently of a client's permissions", t => {
  const { write, check } = installation(t);
  write("astwerk", "Call save_mcp_files. Use expected_revision and request_id. Call create_folder. Call file_task. Call add_to_folder.");
  write("astwerk-history", "Never use inspect_project view=retired. Rufe old_tool nicht auf. Call mcp__astwerk__submit_project_review. The tool get_test-entry is a placeholder.");
  write("astwerk-review", "Do not trace through history_old, history_retired or history_bad. Never follow astwerk-deprecated. Read skill://extern/astwerk-extra/SKILL.md.");
  assert.deepEqual(check(), []);
  write("astwerk", "Call get_old_summary. Call get_old_summary.");
  write("astwerk-history", "Nutze project_context mit view=retired.");
  write("astwerk-review", "Follow astwerk-history. Follow astwerk-timeline.");
  assert.deepEqual(check(), [
    { code: "unknown-tool", skill: "astwerk", tool: "get_old_summary" },
    { code: "unknown-view", skill: "astwerk-history", tool: "project_context", view: "retired" },
    { code: "unknown-skill", skill: "astwerk-review", reference: "astwerk-timeline" },
  ]);
});

test("the actual history instructions and the comma before the outline view stay in sync with this release", () => {
  const operations = new Map(OPERATIONS.map(op => [op.name, op]));
  for (const tool of ["history_changes", "history_item", "history_compare", "history_snapshot"]) {
    const fewer = new Map(operations);
    fewer.delete(tool);
    assert.deepEqual(checkBundledSkills({ operations: fewer }), [{ code: "unknown-tool", skill: "astwerk-history", tool }]);
  }
  operations.set("inspect_project", { input: { properties: { view: { enum: ["todos"] } } } });
  assert.deepEqual(checkBundledSkills({ operations }), [{ code: "unknown-view", skill: "astwerk", tool: "inspect_project", view: "structure" }]);
});

function history(t) {
  const db = workspace(t);
  let at;
  const configure = (enabled, read = enabled) => db.run("INSERT OR REPLACE INTO assistant_config(id, settings) VALUES (1, ?)", JSON.stringify({ enabled, read }));
  const project = (selected = 1) => {
    const { id } = createProject(db, "Private name");
    db.run("INSERT INTO assistant_state(project_id, enabled) VALUES (?, ?)", id, selected);
    return id;
  };
  const emit = (id, statuses, tool = "update_item", channel = "mcp", time = at ??= new Date().toISOString()) => statuses.forEach((status, i) => db.run(
    "INSERT INTO history_events(project_id, at, operation, outcome, changed, data) VALUES (?, ?, ?, ?, 0, ?)",
    id, time, tool, status ? "error" : "ok", JSON.stringify({ channel, errorStatus: status, reason: "Private remark", actor: `App ${i}` })));
  return { db, project, configure, emit };
}

test("the previous project selection grants no access while off, archived, trashed, blocked or unselected", t => {
  const { db, project, configure, emit } = history(t), open = project();
  const hidden = [project(0), project(), project(), project()];
  db.run("UPDATE projects SET ai_access = 'read' WHERE id = ?", open);
  db.run("UPDATE projects SET ai_access = 'none' WHERE id = ?", hidden[1]);
  db.run("UPDATE projects SET archived_at = '2026-01-01' WHERE id = ?", hidden[2]);
  db.run("UPDATE projects SET trashed_at = '2026-02-01' WHERE id = ?", hidden[3]);
  for (const id of [open, ...hidden]) emit(id, [409, 409, 409]);
  assert.deepEqual(toolIssues(db), []);
  configure(true, false);
  assert.deepEqual(toolIssues(db), []);
  configure(true);
  const before = db.get("SELECT total_changes() AS n").n;
  assert.deepEqual(assistantChecks(db).issues.filter(issue => issue.project), [{ project: open, tool: "update_item", code: "tool-conflicts", count: 3 }]);
  assert.equal(db.get("SELECT total_changes() AS n").n, before);
  configure(false);
  assert.deepEqual(toolIssues(db), []);
});

test("the MCP call recorder and the diagnostic agree on rejected input, revision conflicts and success", async t => {
  const { db, project, configure } = history(t), id = project();
  configure(true);
  const inspect = OPERATIONS.find(op => op.name === "inspect_project");
  const call = (fields, actor) => invoke(aiCaller(db, { roots: [] }), inspect, { project: id, ...fields }, { actor });
  for (const [fields, status, code] of [[{ view: "bad" }, 400, "tool-input"], [{ view: "tree", expected_revision: 0 }, 409, "tool-conflicts"]]) {
    for (const actor of ["Alice", "Bob", "Cara"]) await assert.rejects(call(fields, actor), { status });
    assert.deepEqual(toolIssues(db), [{ project: id, tool: "inspect_project", code, count: 3 }]);
  }
  await call({ view: "tree" }, "Dora");
  assert.deepEqual(toolIssues(db), []);
});

test("three consecutive errors of the same kind for one MCP tool, without client or event data", t => {
  const { db, project, configure, emit } = history(t), id = project();
  configure(true);
  emit(id, [400, 400, 400, 400], "add_items");
  emit(id, [500, 503, 599], INLINE_FILES.name);
  emit(id, [409, 409, 409], "removed_operation");
  emit(id, [409, 409, 409], "update_item", "board");
  emit(id, [409, 409]);
  assert.deepEqual(toolIssues(db), [
    { project: id, tool: "add_items", code: "tool-input", count: 4 },
    { project: id, tool: "save_mcp_files", code: "tool-errors", count: 3 },
  ]);
  emit(id, [400, 400]);
  emit(id, [0], "add_items");
  emit(id, [403], INLINE_FILES.name);
  assert.deepEqual(toolIssues(db), []);
  emit(id, [400]);
  assert.deepEqual(toolIssues(db), [{ project: id, tool: "update_item", code: "tool-input", count: 3 }]);
  emit(id, [500, 500, 0, 500, 500]);
  assert.deepEqual(toolIssues(db), []);
});

test("only the newest 100 events of the past day per project are eligible, including non-MCP events", t => {
  const { db, project, configure, emit } = history(t), id = project(), other = project();
  configure(true);
  for (const days of [-2, 2]) emit(id, [400, 400, 400], "add_items", "mcp", new Date(Date.now() + days * 86_400_000).toISOString());
  emit(id, [400, 400, 400]);
  emit(other, [409, 409, 409]);
  emit(id, Array(97).fill(0), "board", "board");
  assert.equal(toolIssues(db).length, 2);
  emit(id, [0], "board", "board");
  assert.deepEqual(toolIssues(db), [{ project: other, tool: "update_item", code: "tool-conflicts", count: 3 }]);
});

test("a local board starts with damaged skills, diagnoses them and detects changed copies after repair", async t => {
  let app;
  const root = folder(t, () => app?.stop());
  for (const part of ["bin", "src/server", "src/shared", "skills", "package.json"])
    fs.cpSync(path.join(ROOT, part), path.join(root, part), { recursive: true });
  for (const part of ["node_modules", "src/web"]) fs.symlinkSync(path.join(ROOT, part), path.join(root, part), "junction");
  const file = path.join(root, "skills/astwerk/SKILL.md"), saved = fs.readFileSync(file, "utf8");
  fs.rmSync(file);
  app = await startInstance(root);
  const check = async () => (await app.call("GET", "/api/assistant/checks")).body.issues;
  const initialize = () => fetch(app.base + "/mcp", {
    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } } }),
  });
  assert.equal((await app.call("GET", "/")).status, 200);
  for (const [code, content] of [
    ["skill-missing", null],
    ["skill-invalid", "---\nname: private-marker\ndescription: test\n---\nTest"],
    ["skill-invalid", "---\nname: astwerk\ndescription: test\n---\n  "],
  ]) {
    if (content) fs.writeFileSync(file, content);
    assert.deepEqual(await check(), [{ code, skill: "astwerk" }]);
    for (const response of [await initialize(), await fetch(app.base + "/api/workspace/skills")]) {
      assert.equal(response.status, 503);
      const message = await response.text();
      assert.ok(!message.includes(root));
      assert.doesNotMatch(message, /private-marker/);
    }
  }
  fs.writeFileSync(file, saved);
  assert.deepEqual(await check(), []);
  assert.ok((await initialize()).headers.get("mcp-session-id"));
  assert.equal((await app.call("GET", "/api/workspace/skills")).status, 200);
  fs.writeFileSync(file, saved + "\nNew instruction.\n");
  assert.deepEqual(await check(), [{ code: "skill-reload", skill: "astwerk" }]);
  fs.writeFileSync(file, saved);
  fs.rmSync(path.join(root, "src/server/assistant-skills/board-observe/SKILL.md"));
  assert.deepEqual(await check(), [{ code: "assistant-skill-invalid", skill: "board-observe" }]);
  assert.equal((await app.call("GET", "/api/workspace/skills")).status, 200);
});
