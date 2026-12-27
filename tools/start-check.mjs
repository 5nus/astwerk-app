// A package for Windows or Linux on a computer that nobody lives on: install it, start it, work with a project, connect the AI programs, close
// it, start it again and, on Windows, remove it. Every check runs, so that one round tells everything. For the Mac there is mac-check.mjs.
// node tools/start-check.mjs PACKAGE PICTURES, as the workflow “Packages” calls it. It works in the home folder, as the app does.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright-core";
import { VERSION } from "../src/server/version.mjs";
import { pdf } from "../test/files.mjs";

const windows = process.platform === "win32", home = os.homedir(), PORT = 9222;
assert.ok((windows || process.platform === "linux") && process.env.CI, "Nur auf einem Rechner, den niemand benutzt");
const [file, pictures] = process.argv.slice(2).map((each) => path.resolve(each));
const PROGRAM = windows ? path.join(process.env.LOCALAPPDATA, "Programs", "astwerk", "Astwerk.exe") : path.join(home, "Downloads", path.basename(file));
const data = windows ? path.join(home, "Astwerk Desktop") : path.join(home, ".local/share/astwerk-desktop");
fs.mkdirSync(pictures, { recursive: true });

let failed = 0;
async function check(name, run) {
  const began = performance.now();
  let line;
  try { line = `OK      ${name}${((said) => (said ? ` · ${said}` : ""))(await run())}`; }
  catch (error) { failed++; line = `FEHLER  ${name} · ${error.message}`; }
  console.log(`${line} (${((performance.now() - began) / 1000).toFixed(1)} s)`);
}
const until = async (what, test, limit = 60_000) => {
  for (const end = Date.now() + limit; ; await wait(300)) {
    const found = await test();
    if (found) return found;
    assert.ok(Date.now() < end, `${what} blieb aus`);
  }
};
/** The processor a program was built for, from its header. */
function processor(program) {
  const bytes = fs.readFileSync(program), number = windows ? bytes.readUInt16LE(bytes.readUInt32LE(0x3c) + 4) : bytes.readUInt16LE(18);
  return { 0xaa64: "arm64", 0x8664: "x64", 0xb7: "arm64", 0x3e: "x64" }[number] ?? number;
}

const { ELECTRON_RUN_AS_NODE, ...env } = process.env;
let program, view, said = "";
function open() {
  program = spawn(PROGRAM, [`--remote-debugging-port=${PORT}`], { env, stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [program.stdout, program.stderr]) stream.on("data", (text) => { said = (said + text).slice(-4000); });
  return until("Das Fenster", async () => {
    try {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 3000 });
      const found = browser.contexts().flatMap((each) => each.pages()).find((each) => each.url().startsWith("astwerk:"));
      if (!found) return void await browser.close();
      await found.waitForLoadState("domcontentloaded");
      return Object.assign(found, { browser });
    } catch { return null; }
  });
}
const close = async () => { await view.close(); await until("Das Ende", () => program.exitCode !== null || program.signalCode !== null, 20_000); assert.equal(program.exitCode, 0); };
const picture = (name) => view.screenshot({ path: path.join(pictures, `${name}.png`) });
async function api(method, url, body) {
  const [status, value] = await view.evaluate(async ([method, url, body]) => {
    const answer = await fetch(`/api${url}`, { method, ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
    return [answer.status, await answer.json()];
  }, [method, url, body]);
  assert.equal(status, 200, `${method} ${url}: ${status} ${value?.error ?? ""}`);
  return value;
}

console.log(`${os.version()} ${os.release()} ${process.arch}, ${path.basename(file)}`);
await check("Installieren", async () => {
  // On a fresh computer the first start of PowerShell, which looks for a running Astwerk, can take a minute by itself.
  if (windows) { assert.equal(spawnSync(file, ["/S"], { timeout: 600_000 }).status, 0); await until("Das Programm", () => fs.existsSync(PROGRAM)); }
  else { fs.mkdirSync(path.dirname(PROGRAM), { recursive: true }); fs.copyFileSync(file, PROGRAM); fs.chmodSync(PROGRAM, 0o755); }
});
await check("Prozessor", () => { assert.equal(processor(PROGRAM), process.arch); return process.arch; });
await check("Erster Start", async () => {
  view = await open(); await wait(1500); await picture("1-erster-start");
  assert.equal((await api("GET", "/info")).version, VERSION);
  assert.ok(fs.existsSync(path.join(data, "astwerk.db")), `kein Datenbestand in ${data}`);
});
if (!view) { console.log(said); program?.kill(); process.exit(1); }

let project, document;
await check("Projekt, Notiz und PDF-Vorschau", async () => {
  project = await api("POST", "/projects", { name: "Größe & Grüße" });
  await api("POST", `/projects/${project.id}/items`, { title: "Notiz", kind: "note", parent: null });
  [document] = await view.evaluate(async ([id, bytes]) => (await fetch(`/api/projects/${id}/files?name=${encodeURIComponent("Übersicht März.pdf")}`, { method: "POST", headers: { "Content-Type": "application/pdf" }, body: Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0)) })).json(), [project.id, pdf(["First page", "Second page"]).toString("base64")]);
  const look = await view.evaluate(async (id) => { const answer = await fetch(`/api/items/${id}/preview?page=1&width=420`); return [answer.status, answer.headers.get("content-type"), (await answer.arrayBuffer()).byteLength]; }, document.id);
  assert.deepEqual(look.slice(0, 2), [200, "image/webp"]);
  await view.evaluate((id) => { location.hash = `#/p/${id}`; }, project.id); await wait(1500); await picture("2-projekt");
  return `Vorschau ${look[2]} Bytes`;
});
await check("Sicherung", async () => { await api("POST", "/backups/create", {}); });

const list = path.join(home, ".cursor/mcp.json"), servers = () => JSON.parse(fs.readFileSync(list, "utf8")).mcpServers;
fs.mkdirSync(path.dirname(list), { recursive: true });
fs.writeFileSync(list, '{"mcpServers":{"andere":{"command":"a","args":[]}}}');
const APPS = ["claude-code", "codex", "chatgpt", "cursor"];
for (const app of APPS) {
  await check(`KI verbinden: ${app}`, async () => {
    const { installed, state } = (await api("GET", "/connect")).apps.find((each) => each.id === app);
    await api("POST", "/connect/app", { app, access: { projects: [project.id], write: true, history: false } });
    const answer = await api("POST", "/connect/test", { app });
    assert.ok(answer.ok, JSON.stringify(answer));
    return `installiert ${installed}, vorher ${state}, ${answer.tools} Werkzeuge in ${answer.ms} ms`;
  });
}
// On Linux, ChatGPT starts Astwerk from a process that can get no further rights, and an AppImage needs them to mount itself.
const plugin = () => JSON.parse(fs.readFileSync(path.join(home, ".codex/plugins/astwerk/.mcp.json"), "utf8")).mcpServers;
for (const [name, entry, before] of [["Cursor", servers, []], ["ChatGPT", plugin, windows ? [] : ["setpriv", "--no-new-privs"]]]) await check(`Antwort über stdio an ${name}, während die App offen ist`, async () => {
  const { command: program, args: given, env: more } = entry().astwerk, [command, ...args] = [...before, program, ...given];
  const child = spawn(command, args, { env: { ...env, ...more }, stdio: ["pipe", "pipe", "inherit"] });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "probe", version: "1" } } })}\n`);
  const late = setTimeout(() => child.kill(), 20_000);
  let first; for await (first of createInterface({ input: child.stdout })) break;
  clearTimeout(late); child.kill();
  assert.equal(JSON.parse(first ?? "{}").result?.serverInfo?.name, "astwerk");
});
await check("Seite „Deine KI“", async () => { await view.evaluate(() => { location.hash = "#/integrations"; }); await wait(1500); await picture("3-ki"); });
for (const app of APPS) {
  await check(`KI trennen: ${app}`, async () => {
    const { revision } = (await api("GET", "/connect")).grants.find((grant) => grant.app === app) ?? assert.fail("keine Freigabe da");
    await api("DELETE", `/connect/grants/${app}?expected_grant=${revision}`);
    if (app === "cursor") assert.deepEqual(Object.keys(servers()), ["andere"]);
  });
}

await check("Fenster schließen beendet Astwerk", close);
await check("Zweiter Start", async () => {
  view = await open();
  assert.deepEqual((await api("GET", "/projects")).map(({ name }) => name), [project.name]);
  assert.equal(await view.evaluate(async (id) => (await fetch(`/api/items/${id}/preview?page=2&width=320`)).status, document.id), 200);
  await wait(1500); await picture("4-zweiter-start"); await close();
});
if (windows) await check("Deinstallieren lässt die Projekte da", async () => {
  spawnSync(path.join(path.dirname(PROGRAM), "Uninstall Astwerk.exe"), ["/S"], { timeout: 60_000 });
  await until("Das Entfernen", () => !fs.existsSync(PROGRAM), 600_000); // like the setup, it starts PowerShell first
  assert.ok(fs.existsSync(path.join(data, "astwerk.db")));
});
else await check("Eintrag bei den Apps", () => assert.ok(fs.readFileSync(path.join(home, ".local/share/applications/astwerk.desktop"), "utf8").includes(PROGRAM)));
if (failed) console.log(said.split("\n").filter((line) => !line.includes("dbus")).join("\n"));
console.log(failed ? `${failed} Prüfungen gescheitert` : "Alles bestanden");
process.exit(failed ? 1 : 0);
