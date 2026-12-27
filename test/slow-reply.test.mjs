// A local, rate-limited stand-in for the receiving device channel.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { deflateSync } from "node:zlib";
import { browserChat } from "../src/server/browser-chat.mjs";
import { saveFile } from "../src/server/capture.mjs";
import { createProject } from "../src/server/projects.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";
import { png } from "./files.mjs";

process.env.ASTWERK_ENV = "test";
test("N04: 3.5 MB on a simulated 4 Mbit/s connection arrive in one intact reply", { timeout: 24000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-reply-")), db = openWorkspace(dir);
  const old = process.env.ASTWERK_RELAY_URL, stop = new AbortController();
  const project = createProject(db, "Garden");
  const image = png(1166, 1000, undefined, deflateSync(Buffer.alloc(3499 * 1000), { level: 0 }));
  const entry = saveFile(db, project.id, { parent: null, name: "test.png", mime: "image/png", bytes: image }, {});
  const received = Promise.withResolvers();
  let requests = 0, replies = 0;
  const server = http.createServer(async (req, res) => {
    const start = performance.now(), chunks = [];
    let length = 0;
    try {
      for await (const chunk of req) {
        chunks.push(chunk);
        length += chunk.length;
        if (req.url === "/device/reply") await sleep(Math.max(0, length / 500 - (performance.now() - start)));
      }
      const json = data => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(data)); };
      if (req.url === "/device/start") return json({ secret: "s".repeat(43), code: "ABCD-EFGH-JKLM", expires: Date.now() + 300000 });
      if (req.url === "/device/poll" && !requests++) return json({ active: true, write: false, request: {
        id: "x".repeat(43), body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_files", arguments: { ids: [entry.id] } } },
      } });
      if (req.url === "/device/reply") {
        replies++;
        assert.ok(!res.destroyed);
        const { status, text } = JSON.parse(Buffer.concat(chunks));
        assert.equal(status, 200);
        assert.ok(text.includes(image.toString("base64")));
        res.writeHead(204).end();
        received.resolve(performance.now() - start);
        return;
      }
      res.writeHead(409).end();
    } catch (error) {
      res.destroy();
      received.reject(error);
    }
  });
  t.after(() => {
    stop.abort();
    server.close();
    server.closeAllConnections();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
    if (old === undefined) delete process.env.ASTWERK_RELAY_URL;
    else process.env.ASTWERK_RELAY_URL = old;
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  process.env.ASTWERK_RELAY_URL = "http://127.0.0.1:" + server.address().port;
  const browser = browserChat(db, stop.signal, () => false);
  await browser.pair({ access: { write: false, projects: [project.id] } });
  assert.ok(await received.promise > 9000);
  assert.equal(replies, 1);
  assert.equal(db.get("SELECT count(*) n FROM history_events WHERE operation='read_files' AND outcome='ok'").n, 1);
});
