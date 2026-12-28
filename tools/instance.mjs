// Starts one Astwerk as a separate process on a fresh temporary folder. Tools and
// black-box tests only talk to it by HTTP, so a checkout of another version is
// treated exactly alike.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer().once("error", reject).listen(0, "127.0.0.1", () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

/** `data`: an existing folder to serve; it is kept when the instance stops. */
/** A project with a main topic for each title → its ID. Astwerk gives a new project none: which ones it has, only its subject can say. */
export async function projectWith({ call }, name, titles) {
  const { body: { id } } = await call("POST", "/api/projects", { name });
  for (const title of titles) await call("POST", `/api/projects/${id}/items`, { kind: "topic", title, parent: null });
  return id;
}

export async function startInstance(root, { data, retries = 2, relay = "" } = {}) {
  const port = await freePort();
  const dir = data ?? fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-instance-"));
  const started = performance.now();
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--import", new URL("./instance-owner.mjs", import.meta.url).href, path.join(root, "bin/astwerk.mjs"), "--data", dir, "--port", String(port)],
    { env: { ...process.env, ASTWERK_ENV: "test", ASTWERK_RELAY_URL: relay, ASTWERK_TEST_OWNED: data === undefined ? "yes" : "no" }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  const base = `http://127.0.0.1:${port}`;
  let log = "", output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; log += chunk; });
  child.stderr.on("data", (chunk) => { log += chunk; });
  const exited = new Promise((resolve) => child.once("exit", resolve));

  async function call(method, url, body, { raw = false } = {}) {
    const response = await fetch(base + url, {
      method, headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined || raw ? body : JSON.stringify(body),
    });
    const text = await response.text();
    let json = text;
    try { json = JSON.parse(text); } catch { /* not JSON: keep the text */ }
    return { status: response.status, type: response.headers.get("content-type"), body: json };
  }
  async function stop() {
    child.kill();
    await exited;
    if (!data) fs.rmSync(dir, { recursive: true, force: true });
  }
  for (;;) {
    if (child.exitCode !== null || child.signalCode !== null) {
      await stop();
      if (retries > 0 && log.includes("EADDRINUSE")) return startInstance(root, { data, retries: retries - 1, relay });
      throw new Error(`Astwerk did not start:\n${log}`);
    }
    // The command line announces the bound port. Another test may have acquired the
    // one we probed, so never send it even the initial readiness request.
    if (output.split(/\r?\n/).includes(`Astwerk läuft auf ${base}`)) {
      try { if ((await call("GET", "/api/projects")).status === 200) break; } catch { /* process may have exited */ }
    }
    if (performance.now() - started > 15_000) { await stop(); throw new Error(`Astwerk did not answer:\n${log}`); }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return { base, dir, child, call, stop, startMs: performance.now() - started, log: () => log };
}
