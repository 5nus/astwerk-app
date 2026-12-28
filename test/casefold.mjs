// Runs on a private, case-insensitive volume. There is no real application
// configuration or released workspace, including for the platform path check.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { allow } from "../src/server/connections.mjs";
import { platformFolder, refuseReleased } from "../src/server/database.mjs";
import { createProject } from "../src/server/projects.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";

const root = process.argv[2];
const home = fs.mkdtempSync(path.join(root, "Private-"));
try {
  const at = (...parts) => path.join(home, ...parts);
  const data = at("Astwerk Data"), alias = at("ASTWERK DATA");
  Object.assign(process.env, { HOME: home, USERPROFILE: home, XDG_DATA_HOME: home, APPDATA: home, ASTWERK_ENV: "test" });
  const db = openWorkspace(data), { id } = createProject(db, "Ordnerprobe");
  assert.equal(fs.statSync(data).ino, fs.statSync(alias).ino);
  allow(db, "cursor", { write: true, projects: [id] });
  db.close();
  const privatePaths = [path.join(alias, "verbindungen/cursor.json"), path.join(alias, "astwerk.db")];
  for (const dir of ["AppData/Roaming", "Library/Application Support", ".config"]) {
    fs.mkdirSync(at(dir), { recursive: true });
    fs.writeFileSync(at(dir, "settings.txt"), "not public");
    privatePaths.push(at(dir, "settings.txt"), at(dir.toUpperCase(), "settings.txt"));
  }
  const client = new Client({ name: "cursor-test", version: "1" });
  const env = { ...process.env, ASTWERK_MCP_FILE_ROOTS: [at("Library"), at("AppData"), home].join(path.delimiter) };
  await client.connect(new StdioClientTransport({ command: process.execPath, env, stderr: "ignore",
    args: [path.resolve("bin/astwerk.mjs"), "mcp", "--data", data, "--app", "cursor"] }));
  try {
    const save = file => client.callTool({ name: "save_files", arguments: { project: id, parent: null, files: [{ path: file, name: "Probe.txt", description: "Probe für Pfade mit unterschiedlicher Schreibweise." }] } });
    for (const file of privatePaths) {
      assert.ok(fs.existsSync(file));
      const result = await save(file);
      assert.equal(result.isError, true, file);
      assert.match(result.content[0].text, /gesperrt/);
    }
    const good = at("LibraryNotes.txt");
    fs.writeFileSync(good, "readable");
    const result = await save(good);
    assert.ok(!result.isError, result.content[0].text);
    const check = openWorkspace(data);
    try { assert.equal(check.get("SELECT count(*) n FROM items").n, 1); } finally { check.close(); }
  } finally { await client.close(); }
  const released = platformFolder();
  assert.ok(path.resolve(released).startsWith(home + path.sep));
  const other = path.join(path.dirname(released), path.basename(released).toUpperCase());
  assert.throws(() => refuseReleased(other), /bisherigen Astwerk Board/);
  fs.mkdirSync(released, { recursive: true });
  assert.ok(fs.existsSync(other));
  assert.throws(() => refuseReleased(other), /bisherigen Astwerk Board/);
  assert.deepEqual(fs.readdirSync(released), []);
} finally { fs.rmSync(home, { recursive: true, force: true }); }
