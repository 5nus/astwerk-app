// Loopback and in-memory services only. No account, external model or provider.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { service } from "../src/server/assistant-services.mjs";

test("R11: abort cancels the reader even if a transport ignores its signal", async () => {
  let cancelled = false, started;
  const reading = new Promise(resolve => { started = resolve; });
  const slow = new ReadableStream({
    start(controller) { controller.enqueue(Buffer.from('{"models":[')); },
    pull() { started(); },
    cancel() { cancelled = true; return new Promise(() => {}); },
  });
  const signal = new AbortController();
  const assistant = service("ollama", null, async () => new Response(slow));
  const pending = assistant.models(signal.signal);
  await reading;
  signal.abort();
  await assert.rejects(pending, { status: 503 });
  assert.equal(cancelled, true);
  assert.equal(slow.locked, false);
});

test("R11: oversized, malformed and rejected model responses are not consumed without limit", async () => {
  for (const [status, payload] of [[200, Buffer.alloc(9 * 1024 * 1024, 32)], [200, Buffer.from([255])], [401, Buffer.alloc(0)]]) {
    let cancelled = false;
    const slow = new ReadableStream({
      start(controller) { controller.enqueue(payload); },
      pull(controller) { controller.enqueue(Buffer.from('{"models":[]}')); controller.close(); },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 });
    const assistant = service("ollama", null, async () => new Response(slow, { status }));
    await assert.rejects(assistant.models(new AbortController().signal), { status: 503 });
    if (payload.length > 1 || status !== 200) assert.ok(cancelled);
  }
  const assistant = service("ollama", null, async () => Response.json({ models: [{ name: "local", size: 15, capabilities: ["completion"] }] }));
  assert.deepEqual([...await assistant.models(new AbortController().signal)], [["local", "local"]]);
});

test("R11: after garbage collection the loopback connection closes and another project can run", { timeout: 15000 }, async t => {
  const child = spawn(process.execPath, ["--expose-gc", "--disable-warning=ExperimentalWarning", fileURLToPath(new URL("assistant-gc.mjs", import.meta.url))],
    { stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
  let log = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { log += chunk; });
  const code = await new Promise((resolve, reject) => child.once("close", resolve).once("error", reject));
  assert.equal(code, 0, log);
  assert.match(log, /closed and resumed/);
});

test("R11: cancellation between headers and the first read also closes the stream", async () => {
  const stop = new AbortController();
  let cancelled = false;
  const provider = service("ollama", null, async () => {
    const response = new Response(new ReadableStream({ cancel() { cancelled = true; } }));
    stop.abort();
    return response;
  });
  await assert.rejects(provider.models(stop.signal), { status: 503 });
  assert.ok(cancelled);
});
