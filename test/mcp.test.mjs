// The way in for AI applications, as they use it: over stdio and at /mcp.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startInstance } from "../tools/instance.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
let app, folder;
before(async () => { app = await startInstance(ROOT); folder = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-files-")); });
after(async () => { await app.stop(); fs.rmSync(folder, { recursive: true, force: true }); });

async function connect(t, transport, name = "test") {
  const client = new Client({ name, version: "1" });
  await client.connect(transport);
  t.after(() => client.close());
  return Object.assign(client, {
    async use(name, args = {}) {
      const { content, isError } = await client.callTool({ name, arguments: args });
      assert.ok(!isError, content[0].text);
      return JSON.parse(content[0].text);
    },
    async refused(name, args, pattern) {
      const { content, isError, structuredContent } = await client.callTool({ name, arguments: args });
      assert.ok(isError, `${name} should be refused`);
      assert.ok(structuredContent?.error?.code);
      assert.notEqual(structuredContent.error.code, "INTERNAL_ERROR");
      assert.equal(structuredContent.error.message, content[0].text);
      assert.match(content[0].text, pattern);
    },
  });
}
const stdio = (t, args = [], env = {}) => connect(t, new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, "bin/astwerk.mjs"), "mcp", "--data", app.dir, ...args], env: { ...process.env, ASTWERK_MCP_FILE_ROOTS: folder, ...env }, stderr: "ignore" }));
const http = (t) => connect(t, new StreamableHTTPClientTransport(new URL(`${app.base}/mcp`)));
const events = async (project) => (await app.call("GET", `/api/projects/${project}/context/activity?limit=100`)).body.events;

test("an app over stdio and the open board work on the same data", async (t) => {
  const client = await stdio(t), { id } = await client.use("create_project", { name: "Gemeinsam" });
  const [{ id: note }] = await client.use("add_items", { project: id, items: [{ title: "Vom Assistenten", kind: "note", parent: null }] });
  const board = (await app.call("GET", `/api/projects/${id}`)).body.items;
  assert.deepEqual(board.map(({ id: own, title, origin }) => [own, title, origin]), [[note, "Vom Assistenten", "test (MCP)"]]);
});

test("the working standard comes with the instructions and the first answer", async (t) => {
  const client = await stdio(t), first = await client.callTool({ name: "list_projects", arguments: {} }), second = await client.callTool({ name: "list_projects", arguments: {} });
  assert.match(client.getInstructions(), /Astwerk Native Skill/);
  assert.deepEqual([first.content.length, second.content.length], [2, 1]);
});

test("a write repeated after a lost answer happens once", async (t) => {
  const client = await stdio(t), { id } = await client.use("create_project", { name: "Einmal" }), call = { project: id, request_id: "auftrag-1", items: [{ title: "Eintrag", kind: "note", parent: null }] };
  assert.deepEqual(await client.use("add_items", call), await client.use("add_items", call));
  assert.equal((await app.call("GET", `/api/projects/${id}`)).body.items.length, 1);
  await client.refused("add_items", { ...call, items: [{ title: "Anderer", kind: "note" }] }, /bereits für andere Eingabe/);
});

test("an entry the board sends twice is stored once [B1]", async () => {
  const { id } = (await app.call("POST", "/api/projects", { name: "Verlorene Antwort" })).body, body = { title: "Nur einmal", kind: "note", request_id: "0b9f6f3e-1c1e-4b7e-9f57-0a6d2f6f1a11" }, url = `/api/projects/${id}/items`;
  assert.equal((await app.call("POST", `${url}/confirmation`, body)).status, 404);
  const first = (await app.call("POST", url, body)).body, again = (await app.call("POST", url, body)).body, confirmed = (await app.call("POST", `${url}/confirmation`, body)).body;
  assert.deepEqual([again.id, confirmed.id], [first.id, first.id]);
  assert.equal((await app.call("GET", `/api/projects/${id}`)).body.items.length, 1);
  assert.equal((await app.call("POST", url, { ...body, title: "Etwas anderes" })).status, 409);
});

test("a project closed to AI applications is not even named", async (t) => {
  const { id, rev } = (await app.call("POST", "/api/projects", { name: "Privat" })).body, client = await stdio(t);
  const known = async () => (await client.use("list_projects")).some((project) => project.id === id);
  assert.ok(await known());
  const { status } = await app.call("PATCH", `/api/projects/${id}`, { aiAccess: "none", expected_revision: rev ?? (await app.call("GET", `/api/projects/${id}/rev`)).body.rev });
  assert.equal(status, 200);
  assert.ok(!await known());
  await client.refused("get_briefing", { project: id }, /nicht gefunden/);
});

test("a project open for reading takes no changes", async (t) => {
  const { id } = (await app.call("POST", "/api/projects", { name: "Nur lesen" })).body, client = await stdio(t);
  await app.call("PATCH", `/api/projects/${id}`, { aiAccess: "read", expected_revision: (await app.call("GET", `/api/projects/${id}/rev`)).body.rev });
  await client.use("inspect_project", { project: id, view: "tree" });
  await client.refused("add_items", { project: id, items: [{ title: "Nein", kind: "note" }] }, /nur lesbar|nicht gefunden|nicht freigegeben/);
  assert.equal((await app.call("GET", `/api/projects/${id}`)).body.items.length, 0);
});

test("reading an entry is recorded for its own project only [B11]", async (t) => {
  const client = await stdio(t), { id } = await client.use("create_project", { name: "Gelesen" }), { id: other } = await client.use("create_project", { name: "Unbeteiligt" });
  const [{ id: note }] = await client.use("add_items", { project: id, items: [{ title: "Notiz", kind: "note", parent: null }] });
  await client.use("get_item", { id: note });
  assert.ok((await events(id)).some(({ operation }) => operation === "get_item"));
  assert.deepEqual((await events(other)).map(({ operation }) => operation), ["create_project"]);
});

test("files come in by path, but not from closed places", async (t) => {
  const client = await stdio(t), { id } = await client.use("create_project", { name: "Dateien" }), [{ id: topic }] = await client.use("add_items", { project: id, items: [{ title: "Ablage", kind: "topic" }] });
  const save = (file) => ({ project: id, parent: topic, files: [{ path: file }] }), good = path.join(folder, "notiz.txt"), outside = process.execPath;
  fs.writeFileSync(good, "Inhalt"); fs.mkdirSync(path.join(folder, ".ssh")); fs.writeFileSync(path.join(folder, ".ssh/id.txt"), "geheim"); fs.symlinkSync(outside, path.join(folder, "link.txt"));
  const [{ id: file }] = await client.use("save_files", save(good));
  assert.match((await client.callTool({ name: "read_files", arguments: { ids: [file] } })).content.map(({ text }) => text).join(), /Inhalt/);
  for (const [closed, reason] of [[outside, /außerhalb/], [path.join(folder, ".ssh/id.txt"), /Versteckte/], [path.join(folder, "link.txt"), /außerhalb/], [path.join(app.dir, "astwerk.db"), /gesperrt/]]) await client.refused("save_files", save(closed), reason);
  // Over HTTP nobody knows who asks, so paths of this computer are no source.
  await (await http(t)).refused("save_files", save(good), /Ungültige Eingabe/);
});

test("history needs its own permission", async (t) => {
  const { id } = (await app.call("POST", "/api/projects", { name: "Historie" })).body, args = { project: id };
  await (await stdio(t)).refused("history_versions", args, /nicht freigegeben/);
  await (await stdio(t, [], { ASTWERK_MCP_HISTORY: "on" })).use("history_versions", args);
});

test("several apps are connected over HTTP at the same time", async (t) => {
  const [one, two] = await Promise.all([http(t), http(t)]);
  await Promise.all([one, two].map((client, at) => client.use("create_project", { name: `Parallel ${at}` })));
  assert.equal((await one.use("list_projects")).filter(({ name }) => name.startsWith("Parallel")).length, 2);
});

test("a website cannot use the MCP address", async () => {
  const post = (headers, body = "{}") => fetch(`${app.base}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers }, body });
  assert.equal((await post({ Origin: "https://evil.example" })).status, 403);
  assert.equal((await post({}, '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')).status, 400);
  assert.equal((await post({ "Mcp-Session-Id": "unbekannt" }, '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')).status, 404);
});

test("a companion gets nothing but its one project's review", async (t) => {
  const { id } = (await app.call("POST", "/api/projects", { name: "Abgleich" })).body, client = await stdio(t, ["--review-project", String(id)]);
  assert.deepEqual((await client.listTools()).tools.map(({ name }) => name).sort(), ["begin_project_review", "fail_project_review", "submit_project_review"]);
  await client.refused("begin_project_review", { project: id }, /gesperrt/);
});

test("F01: board, answer and MCP keep long lines including heading text", async (t) => {
  const client = await stdio(t);
  const lines = ["# ", "## ", "- [ ] ", "Entscheidung: "].map((prefix, i) => prefix + "a".repeat(89) + "🌳 Ende" + i);
  const text = lines.join("\n") + "\nNachsatz";
  for (const route of ["board", "answer", "mcp"]) {
    const { id } = await client.use("create_project", { name: route });
    const project = route === "answer" ? (await app.call("POST", "/api/projects/from-answer", { text })).body.id : id;
    if (route === "board") assert.equal((await app.call("POST", `/api/projects/${id}/capture`, { text })).status, 200);
    if (route === "mcp") await client.use("capture_text", { project, text });
    const { items } = (await app.call("GET", `/api/projects/${project}`)).body;
    const saved = items.map(({ title, body }) => title + "\n" + body).join("\n");
    for (const word of ["Ende0", "Ende1", "Ende2", "Ende3", "Nachsatz"]) assert.ok(saved.includes(word), route + word);
    assert.ok(!saved.includes("�"));
  }
});

test("R03: an active legacy session outlives an idle one", async () => {
  const post = async (method, session, params = {}) => {
    const response = await fetch(`${app.base}/mcp`, { method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(session && { "Mcp-Session-Id": session }) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    await response.text();
    return response;
  };
  const start = async () => {
    const response = await post("initialize", null, { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "audit", version: "1" } });
    assert.equal(response.status, 200);
    const id = response.headers.get("mcp-session-id");
    assert.ok(id);
    return id;
  };
  const active = await start(), idle = await start();
  for (let i = 0; i < 98; i++) await start();
  assert.equal((await post("ping", active)).status, 200);
  await start();
  assert.equal((await post("ping", active)).status, 200);
  assert.equal((await post("ping", idle)).status, 404);
});

test("R04: a valid 14 MiB request keeps stdio available", async t => {
  const client = await stdio(t), { id } = await client.use("create_project", { name: "Inline" });
  const base64 = Buffer.alloc(2_800_000, 97).toString("base64");
  const files = Array.from({ length: 4 }, (_, i) => ({ name: `file${i}.txt`, base64 }));
  assert.equal((await client.use("save_files", { project: id, parent: null, files })).length, 4);
  await client.use("list_projects");
});

test("R02/M6: a client name at the UTF-16 boundary leaves a valid, distinct author", async t => {
  const part = "A ".repeat(29) + "A";
  const client = await connect(t, new StdioClientTransport({ command: process.execPath,
    args: [path.join(ROOT, "bin/astwerk.mjs"), "mcp", "--data", app.dir], env: { ...process.env }, stderr: "ignore" }), part + "🌳");
  const { id } = await client.use("create_project", { name: "Name" });
  await client.use("add_items", { project: id, items: [{ title: "From app", kind: "note", parent: null }] });
  const [entry] = (await app.call("GET", "/api/projects/" + id)).body.items;
  assert.equal(entry.origin, part + " (MCP)");
});
