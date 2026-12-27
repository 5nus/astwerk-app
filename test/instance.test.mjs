import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { programs } from "../src/server/assistant-programs.mjs";
import { aiPrograms } from "./ai-program.mjs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { startInstance } from "../tools/instance.mjs";

test("a port taken between the probe and startup receives no app requests", async t => {
  const seen = [];
  const other = http.createServer((req, res) => { seen.push(req.url); res.end("[]"); });
  await new Promise(resolve => other.listen(0, "127.0.0.1", resolve));
  t.after(() => other.close());
  // Make the first probe report a port that is already back in use.
  const create = net.createServer;
  t.mock.method(net, "createServer", (...args) => {
    const probe = create(...args);
    t.mock.method(probe, "address", () => other.address());
    return probe;
  }, { times: 1 });
  const app = await startInstance(path.resolve(import.meta.dirname, ".."));
  t.after(() => app.stop());
  assert.deepEqual(seen, []);
  assert.notEqual(new URL(app.base).port, String(other.address().port));
  assert.equal((await app.call("GET", "/api/projects")).status, 200);
});

test("--demo writes its example in the language of the system", async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-demo-test-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  await Promise.all(["de_DE.UTF-8", "en_US.UTF-8"].map(async LC_ALL => {
    const env = { ...process.env, ASTWERK_ENV: "test", LC_ALL };
    // Not every system goes by the variable, so ask what a program sees there.
    const locale = execFileSync(process.execPath, ["-p", "Intl.DateTimeFormat().resolvedOptions().locale"], { env, encoding: "utf8" });
    const app = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", path.resolve(import.meta.dirname, "../bin/astwerk.mjs"), "--demo", "--data", path.join(temp, LC_ALL), "--port", "0"],
      { env, stdio: ["ignore", "pipe", "inherit"] });
    const closed = once(app, "exit");
    try {
      const [line] = await once(app.stdout.setEncoding("utf8"), "data");
      const [{ name }] = await (await fetch(/http:\S+/.exec(line)[0] + "/api/projects")).json();
      assert.match(name, locale.startsWith("de") ? /^Beispiel: / : /^Example: /);
    } finally { app.kill(); await closed; }
  }));
});

test("M04: program calls finish after cleanup, even with a delayed filesystem", { skip: process.platform === "win32" }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-model-test-"));
  const app = aiPrograms(home, ["codex"]);
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const remove = fs.rm;
  const mock = t.mock.method(fs, "rm", (...args) => setTimeout(() => remove(...args), 450));
  try {
    await programs(home).provider("codex").models(new AbortController().signal);
    assert.deepEqual(app.calls().map(({ folder }) => fs.existsSync(folder)), [false, false]);
  } finally { mock.mock.restore(); }
});

for (const [signal, keep] of [["SIGTERM", false], ["SIGKILL", false], ["SIGTERM", true]]) {
  test("M05: " + signal + " of the test parent closes its instance " + (keep ? "and keeps supplied data" : "and removes its own folder"), { skip: process.platform === "win32" }, async t => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-test-parent-"));
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const data = keep ? path.join(temp, "workspace") : undefined;
    // The stand-in board also has a last-resort, self-directed stop for a failing regression run.
    const fallback = path.join(temp, "stop.mjs");
    fs.writeFileSync(fallback, `if (process.argv[1]?.endsWith("astwerk.mjs")) setTimeout(() => process.kill(process.pid, "SIGTERM"), 6000).unref();`);
    const program = `import { startInstance } from "${new URL("../tools/instance.mjs", import.meta.url).href}";
      const app = await startInstance(${JSON.stringify(path.resolve(import.meta.dirname, ".."))}, { data: ${JSON.stringify(data)} });
      process.send({ dir: app.dir, pid: app.child.pid });`;
    const owner = spawn(process.execPath, ["--input-type=module", "-e", program], {
      env: { ...process.env, TMPDIR: temp, NODE_OPTIONS: "--import=" + pathToFileURL(fallback).href },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    t.after(() => { if (owner.exitCode === null && owner.signalCode === null) owner.kill(); });
    const [instance] = await once(owner, "message");
    const running = () => { try { process.kill(instance.pid, 0); return true; } catch { return false; } };
    assert.ok(running());
    const exited = once(owner, "exit");
    owner.kill(signal);
    await exited;
    for (let n = 0; n < 100 && running(); n++) await wait(20);
    const left = running();
    if (left) for (let n = 0; n < 250 && running(); n++) await wait(20);
    assert.ok(!left, "the test board survived its parent");
    assert.equal(fs.existsSync(instance.dir), keep);
    if (keep) assert.ok(fs.existsSync(path.join(instance.dir, "astwerk.db")));
  });
}
