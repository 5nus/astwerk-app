import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startInstance } from "../tools/instance.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

test("one live desktop connection receives only changed skills, including edits without a version bump", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-updates-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const part of ["bin", "src/server", "src/shared", "skills", "package.json"])
    fs.cpSync(path.join(ROOT, part), path.join(root, part), { recursive: true });
  for (const part of ["node_modules", "src/web"]) fs.symlinkSync(path.join(ROOT, part), path.join(root, part), "junction");
  const board = await startInstance(root);
  t.after(() => board.stop());
  const project = (await board.call("POST", "/api/projects", { name: "Test" })).body.id;
  fs.mkdirSync(path.join(board.dir, "app-konfiguration/.cursor"), { recursive: true });
  await board.call("POST", "/api/connect/app", { app: "cursor", access: { write: false, projects: [project] } });
  const status = async () => (await board.call("GET", "/api/connect")).body.grants.find(g => g.app === "cursor").skills;
  const client = new Client({ name: "Cursor", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: [path.join(root, "bin/astwerk.mjs"), "mcp", "--data", board.dir, "--app", "cursor"],
    env: { ...process.env, ASTWERK_ENV: "test" }, stderr: "ignore" }));
  t.after(() => client.close());
  const call = async (name = "list_projects", args = {}) => {
    const reply = await client.callTool({ name, arguments: args });
    assert.ok(!reply.isError, reply.content[0].text);
    return reply.content[0].text;
  };
  assert.deepEqual(await status(), []);
  assert.match(await call(), /astwerk-writing/);
  const initial = await status();
  assert.deepEqual(initial.map(s => s.name), ["astwerk", "astwerk-writing"]);
  assert.doesNotMatch(await call(), /<astwerk-skill>/);
  const file = path.join(root, "skills/astwerk-writing/SKILL.md"), original = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, "incomplete");
  assert.doesNotMatch(await call(), /incomplete|<astwerk-skill>/);
  fs.writeFileSync(file, original + "\nChanged one.");
  assert.equal((await status())[1].pending, true);
  const uri = "skill://astwerk-writing/SKILL.md";
  assert.match((await client.readResource({ uri })).contents[0].text, /Changed one/);
  assert.equal((await status())[1].pending, true, "prefetch does not confirm delivery");
  assert.match(await call(), /Working standard of Astwerk \(astwerk-writing [^)]+\).*Changed one/);
  assert.equal((await status())[1].pending, false);
  assert.notEqual((await status())[1].digest, initial[1].digest);
  assert.doesNotMatch(await call(), /Changed one/);
  fs.writeFileSync(file, original + "\nChanged two.");
  assert.match(await call(), /Changed two/);
  fs.writeFileSync(file, original);
  assert.match(await call(), /astwerk-writing/);
  assert.deepEqual(await status(), initial);
  const extra = path.join(root, "skills/astwerk-structure/SKILL.md");
  fs.appendFileSync(extra, "\nStructure one.");
  assert.doesNotMatch(await call(), /Structure one/);
  assert.match(await call("inspect_project", { project, view: "structure" }), /Structure one/);
  fs.appendFileSync(extra, "\nStructure two.");
  assert.match(await call(), /Structure two/);
  assert.doesNotMatch(await call(), /Structure two/);
  assert.doesNotMatch(fs.readFileSync(path.join(board.dir, "verbindungen/cursor.skills"), "utf8"), /Structure|Changed/);
  const history = enabled => board.call("PATCH", "/api/connect/grants/cursor", { write: false, projects: [project], history: enabled });
  await history(true);
  assert.match(await call("history_versions", { project }), /astwerk-history/);
  await history(false);
  fs.appendFileSync(path.join(root, "skills/astwerk-history/SKILL.md"), "\nChanged history.");
  assert.doesNotMatch(await call(), /Changed history/);
  assert.ok(!(await status()).some(s => s.name === "astwerk-history"));
  await assert.rejects(client.readResource({ uri: "skill://astwerk-history/SKILL.md" }), /Unbekannte Ressource/);
  await history(true);
  assert.match(await call(), /Changed history/);
  await board.call("DELETE", "/api/connect/grants/cursor");
  assert.equal(fs.existsSync(path.join(board.dir, "verbindungen/cursor.skills")), false);
});
