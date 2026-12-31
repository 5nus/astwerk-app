// Rehearses an update from beginning to end with real packages of this computer's
// platform (Linux): builds two versions, publishes the newer one on two local
// servers in place of Cloudflare Pages and R2, and lets the older one renew
// itself. Runs without a visible window and touches nothing outside its folder.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { hashOf } from "../src/server/updates.mjs";
import { pdf } from "../test/files.mjs";
import { build, check } from "./release.mjs";

const run = promisify(execFile), ROOT = path.resolve(import.meta.dirname, ".."), dir = fs.mkdtempSync(path.join(process.env.OUT ?? os.tmpdir(), "astwerk-probe-")), at = (...parts) => path.join(dir, ...parts), [OLD, NEW] = ["0.9.1", "0.9.2"];
const began = Date.now(), step = (text) => console.log(`${((Date.now() - began) / 1000).toFixed(1).padStart(6)} s  ${text}`);

function serve(folder) {
  const seen = [], server = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    const file = path.join(folder(), decodeURIComponent(new URL(req.url, "http://x").pathname));
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "Content-Length": fs.statSync(file).size });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done({ base: `http://127.0.0.1:${server.address().port}/`, seen, stop: () => { server.close(); server.closeAllConnections(); } })));
}
/** The page of the running app, over the debugging port this rehearsal opened. */
async function page(port, wait = 30_000) {
  for (const until = Date.now() + wait; ; await new Promise((done) => setTimeout(done, 100))) {
    const targets = await fetch(`http://127.0.0.1:${port}/json`).then((answer) => answer.json()).catch(() => []), found = targets.find(({ type, url }) => type === "page" && url.startsWith("astwerk:"));
    const view = found && await new Promise((resolve, reject) => {
      const socket = new WebSocket(found.webSocketDebuggerUrl), open = new Map();
      let count = 0;
      socket.onerror = reject;
      socket.onmessage = ({ data }) => { const { id, result } = JSON.parse(data); open.get(id)?.(result); };
      socket.onclose = () => { for (const end of open.values()) end({}); };
      socket.onopen = () => resolve({ close: () => socket.close(), run: (expression) => new Promise((done) => { if (socket.readyState !== 1) return done(); open.set(++count, ({ result, exceptionDetails }) => done(exceptionDetails ? Promise.reject(new Error(exceptionDetails.exception?.description)) : result?.value)); socket.send(JSON.stringify({ id: count, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } })); }) });
    });
    if (view && await view.run("location.origin + document.readyState") === "astwerk://appcomplete") return view;
    view?.close();
    if (Date.now() > until) throw new Error("Die App hat kein Fenster geöffnet.");
  }
}
/** The restarted app is no child of this process: ask it to close. */
const close = async (port) => { const view = await page(port, 1000).catch(() => null); await view?.run("window.close()"); view?.close(); };
async function call(view, method, url, body, expected = 200) {
  const options = { method, ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) };
  const [status, value] = await view.run(`fetch(${JSON.stringify(`/api${url}`)}, ${JSON.stringify(options)}).then(async answer => [answer.status, await answer.json()])`);
  assert.equal(status, expected, `${method} ${url} · ${status} ${value?.error ?? ""}`);
  return value;
}

const { publicKey, privateKey } = generateKeyPairSync("ed25519"), keys = { probe: publicKey.export({ format: "der", type: "spki" }).toString("base64") };
const port = 9000 + Math.floor(Math.random() * 900);
let released = dir;
const pages = await serve(() => path.join(released, "pages")), store = await serve(() => path.join(released, "r2"));
const releases = { feed: `${pages.base}updates/stable.json`, downloads: store.base, keys }, packaging = JSON.parse(fs.readFileSync(path.join(ROOT, "src/desktop/packaging.json"), "utf8"));
// Verify cached archives offline against the checksums in the locked Electron package.
const electronDownload = { checksums: JSON.parse(fs.readFileSync(path.join(ROOT, "node_modules/electron/checksums.json"), "utf8")) };
let child, client;
try {
  // Keep the advertised version identical so only the content distinguishes it.
  const previous = at("previous-skills");
  fs.cpSync(path.join(ROOT, "skills"), previous, { recursive: true });
  fs.appendFileSync(path.join(previous, "astwerk-writing/SKILL.md"), "\nPrevious writing standard.\n");
  await Promise.all([OLD, NEW].map(async (version) => {
    const config = at(`${version}.json`);
    const files = version === NEW ? packaging.files : [...packaging.files.filter(item => item !== "skills/"), { from: previous, to: "skills" }];
    fs.writeFileSync(config, JSON.stringify({ ...packaging, files, electronDownload, directories: { ...packaging.directories, output: at("dist", version) }, extraMetadata: { version, updates: releases } }));
    await run(process.execPath, [path.join(ROOT, "node_modules/electron-builder/cli.js"), "--config", config, "--linux", "--publish", "never", "--projectDir", ROOT], { cwd: ROOT, maxBuffer: 1e8 });
  }));
  step("zwei Pakete gebaut");
  const { target } = await build({ packages: at("dist", NEW), out: at("release"), keys: [["probe", privateKey]], version: NEW, releases, notes: { de: "Probe", en: "Rehearsal" } });
  released = target;
  await check(target, releases);
  await check(releases.feed, releases);
  pages.seen.length = store.seen.length = 0;
  step("Version signiert, vorbereiteter Ordner und beide Adressen geprüft");

  const image = at("programme", "Astwerk.AppImage"), data = at("daten");
  const environment = { ...process.env, ASTWERK_CONNECT_HOME: at("home") };
  // Editors based on Electron may run this script in Node mode. The packaged app needs a window.
  delete environment.ELECTRON_RUN_AS_NODE;
  const start = () => { child = spawn(image, ["--ozone-platform=headless", "--disable-gpu", `--remote-debugging-port=${port}`, "--data", data], { env: environment, stdio: ["ignore", "pipe", "pipe"] }); let log = ""; for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { log = (log + chunk).slice(-4000); }); child.log = () => log; };
  const place = () => { fs.mkdirSync(path.dirname(image), { recursive: true }); fs.copyFileSync(at("dist", OLD, `Astwerk-${OLD}-Linux-x86_64.AppImage`), image); };
  const until = async (view, wanted) => { for (let i = 0; i < 300; i++) { const now = await call(view, "GET", "/updates"); if (now.state === wanted) return now; if (["rejected", "failed"].includes(now.state)) throw new Error(now.error); await new Promise((done) => setTimeout(done, 100)); } throw new Error(`Zustand ${wanted} nicht erreicht`); };
  const gone = async () => { for (let i = 0; i < 150; i++) { if (!await fetch(`http://127.0.0.1:${port}/json`).then(() => true, () => false)) return; await new Promise((done) => setTimeout(done, 100)); } throw new Error("Astwerk hat sich nicht beendet."); };
  place();
  start();
  let view = await page(port);
  step(`Version ${(await call(view, "GET", "/info")).version} läuft`);
  assert.equal(await view.run(`fetch("https://example.org/").then(() => "erreicht", () => "gesperrt")`), "gesperrt", "the window itself reaches nothing outside");
  const project = await call(view, "POST", "/projects", { name: "Bleibt erhalten" });
  const bytes = pdf(["Astwerk"]).toString("base64");
  const [document] = await view.run(`fetch("/api/projects/${project.id}/files?name=probe.pdf", {
    method: "POST", headers: { "Content-Type": "application/pdf" },
    body: Uint8Array.from(atob("${bytes}"), c => c.charCodeAt(0))
  }).then(response => response.json())`);
  const preview = (view) => view.run(`fetch("/api/items/${document.id}/preview?page=1&width=320").then(async response =>
    [response.status, response.headers.get("content-type"), (await response.arrayBuffer()).byteLength > 0])`);
  assert.deepEqual(await preview(view), [200, "image/webp", true]);
  step("PDF-Vorschau im AppImage erzeugt");
  const found = await call(view, "POST", "/updates/check", {});
  assert.deepEqual([found.state, found.release.version], ["available", NEW]);
  await call(view, "POST", "/updates/download", {});
  await until(view, "ready");
  step("Update gefunden, geladen, geprüft");

  // What Claude or ChatGPT would start: the same package, without a window or a display.
  const refused = await call(view, "POST", "/connect/app", { app: "claude-desktop", access: { write: true } }, 400);
  assert.equal(refused.code, "INVALID_INPUT");
  assert.deepEqual((await call(view, "GET", "/connect")).grants, []);
  const access = { projects: [project.id], write: false, history: false };
  const allowed = await call(view, "POST", "/connect/app", { app: "claude-desktop", access }), probe = await call(view, "POST", "/connect/test", { app: "claude-desktop" });
  assert.ok(allowed.file && probe.ok, JSON.stringify(probe));
  step(`KI-Verbindung aus dem Paket: ${probe.tools} Werkzeuge in ${probe.ms} ms`);
  const { start: entry, grants } = await call(view, "GET", "/connect");
  assert.equal(grants.length, 1);
  assert.deepEqual([grants[0].projects.map(p => p.id), grants[0].write, grants[0].history], [[project.id], false, false]);

  client = new Client({ name: "claude-ai", version: "1" });
  await client.connect(new StdioClientTransport({ ...entry, args: [...entry.args, "--app", "claude-desktop"] }));
  const ask = async () => (await client.callTool({ name: "list_projects", arguments: {} })).content[0].text;
  assert.match(await ask(), /Previous writing standard/);
  assert.doesNotMatch(await ask(), /<astwerk-skill>/);
  await call(view, "POST", "/updates/install", {});
  view.close();
  const restarted = Date.now();
  for (;;) {
    view = await page(port);
    const info = await call(view, "GET", "/info").catch(() => null);
    if (info?.version === NEW) break;
    view.close();
    if (Date.now() - restarted > 30_000) throw new Error(`Die neue Version ist nicht gestartet: ${child.log()}`);
    await new Promise((done) => setTimeout(done, 200));
  }
  step("neu gestartet");
  assert.ok((await call(view, "GET", "/backups")).backups.some(({ kind }) => kind === "before-update"));
  assert.deepEqual(await preview(view), [200, "image/webp", true]);
  step("Sicherung vor dem Update und PDF-Vorschau nach dem Neustart geprüft");
  assert.deepEqual((await call(view, "GET", "/projects")).map(({ name }) => name), [project.name]);
  assert.equal((await call(view, "POST", "/updates/check", {})).state, "current");
  assert.equal(await hashOf(image), (await check(target, releases)).packages[0].sha256);
  const again = await call(view, "GET", "/connect"), second = await call(view, "POST", "/connect/test", { app: "claude-desktop" });
  assert.deepEqual([again.start, second.ok, second.server], [entry, true, NEW], "the entry in the AI app stays valid");
  const permission = ({ started, used, skills, ...choice }) => choice;
  assert.deepEqual(again.grants.map(permission), grants.map(permission), "the permission is unchanged");
  assert.ok(again.grants[0].skills.find(s => s.name === "astwerk-writing").pending);
  const updated = await ask();
  assert.match(updated, /Working standard of Astwerk \(astwerk-writing/);
  assert.doesNotMatch(updated, /Previous writing standard/);
  assert.doesNotMatch(await ask(), /<astwerk-skill>/);
  assert.ok(!(await call(view, "GET", "/connect")).grants[0].skills.some(s => s.pending));
  await client.close();
  client = null;
  step("Neue Schreibregeln in der laufenden KI-Verbindung genau einmal zugestellt");
  step("Projekte da, KI-Verbindung unverändert gültig, Version aktuell");

  // Closing puts a loaded update in place without starting again.
  await view.run("window.close()");
  view.close();
  await gone();
  place();
  start();
  view = await page(port);
  await call(view, "POST", "/updates/check", {});
  await call(view, "POST", "/updates/download", {});
  await until(view, "ready");
  await view.run("window.close()");
  view.close();
  await gone();
  for (let i = 0; i < 50 && await hashOf(image) !== (await hashOf(path.join(target, "r2", NEW, "Astwerk-Linux-x64.AppImage"))); i++) await new Promise((done) => setTimeout(done, 100));
  assert.equal(await hashOf(image), await hashOf(path.join(target, "r2", NEW, "Astwerk-Linux-x64.AppImage")));
  step("beim Schließen eingespielt");

  const requests = [...pages.seen, ...store.seen];
  pages.stop(); store.stop();
  fs.rmSync(path.join(data, "updates"), { recursive: true });
  place();
  start();
  view = await page(port);
  assert.equal((await call(view, "POST", "/updates/check", {})).state, "offline");
  assert.equal((await call(view, "POST", `/projects/${project.id}/items`, { title: "Ohne Netz", kind: "note", parent: null })).title, "Ohne Netz");
  step("ohne Netz: Prüfung meldet offline, Arbeiten geht weiter");
  await view.run("window.close()");
  view.close();
  await gone();
  await new Promise((done) => setTimeout(done, 500));
  const left = fs.readdirSync("/proc").filter((pid) => { try { return /^\d+$/.test(pid) && Number(pid) !== process.pid && fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(image); } catch { return false; } });
  assert.deepEqual(left, [], "no old AppImage stays mounted");
  step("alles beendet");
  console.log(`\nAnfragen (${requests.length}), ohne Verbindungskopf:`);
  for (const line of new Set(requests.map(({ url, headers: { host, connection, ...rest } }) => `${url}  ${JSON.stringify(rest)}`))) console.log(`  ${line}`);
} catch (error) {
  console.error(error, child?.log());
  process.exitCode = 1;
} finally {
  await client?.close();
  await close(port);
  child?.kill();
  pages.stop(); store.stop();
  await new Promise((done) => setTimeout(done, 500));
  if (process.env.KEEP) console.log(`Ordner: ${dir}`); else fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
