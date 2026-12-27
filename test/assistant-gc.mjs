// Started by network-safety.test with --expose-gc.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { projectAssistant } from "../src/server/assistant-runs.mjs";
import { createProject } from "../src/server/projects.mjs";
import { addItem } from "../src/server/items.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";

process.env.ASTWERK_ENV = "test";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-gc-")), stop = new AbortController();
const db = openWorkspace(path.join(temp, "workspace"));
let streaming = false, closed = false, received = false;
const local = createServer(async (req, res) => {
  if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [{ name: "local", size: 15, capabilities: ["completion"] }] }));
  let query = "";
  for await (const chunk of req) query += chunk;
  const code = /"code\\?":(\d+)/.exec(query)?.[1];
  if (!code && streaming) {
    res.once("close", () => { closed = true; });
    res.writeHead(200, { "content-type": "application/json" });
    res.write('{"done":');
    received = true;
    return;
  }
  const content = JSON.stringify(code ? { code: Number(code) } : { text: null, refs: [] });
  res.end(JSON.stringify({ done: true, message: { content } }));
});
async function until(condition, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(10)) if (condition()) return;
  assert.fail("timeout waiting for " + condition);
}
try {
  await new Promise(resolve => local.listen(0, "127.0.0.1", resolve));
  const request = (url, options) => fetch("http://127.0.0.1:" + local.address().port + new URL(url).pathname, options);
  const projects = ["A", "B"].map(name => {
    const { id } = createProject(db, name);
    addItem(db, id, { title: "Notiz " + name });
    return id;
  });
  const assistant = projectAssistant(db, { closing: stop.signal, home: temp, request });
  const settings = { provider: "ollama", model: "local", mode: "chatbot", read: true };
  await assistant.test(settings);
  assistant.save({ ...settings, projects, enabled: true });
  streaming = true;
  const first = assistant.analyze(projects[0]);
  await until(() => received, 3000);
  for (let i = 0; i < 5; i++) { await wait(20); global.gc(); }
  assistant.save({ enabled: false });
  await until(() => closed, 1000);
  assert.equal((await first).running, false);
  streaming = false;
  assistant.save({ ...settings, projects, enabled: true });
  const second = await assistant.analyze(projects[1]);
  assert.equal(second.running, false);
  assert.ok(!second.pending && !second.error);
  console.log("closed and resumed");
} finally {
  stop.abort();
  local.close();
  local.closeAllConnections();
  db.close();
  fs.rmSync(temp, { recursive: true, force: true });
}
