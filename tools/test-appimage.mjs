// Start the specified build twice, never using the user's project or AI settings.
// --audit tests capture and damaged files. --large adds a 76 MiB archive round trip.
// --reader-timeout holds one synthetic read for the full desktop deadline.
import assert from "node:assert/strict";
import { captures, damageChecks, documentChecks, largeArchive, readerChecks } from "./appimage-audit.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron } from "playwright-core";
import { RELEASES, VERSION } from "../src/server/version.mjs";
import { aiPrograms } from "../test/ai-program.mjs";
import { pdf } from "../test/files.mjs";

const image = path.resolve(process.argv.slice(2).find((arg) => !arg.startsWith("--")) ?? `dist/Astwerk-${VERSION}-Linux-${process.arch === "x64" ? "x86_64" : process.arch}.AppImage`);
// Next to the program, except on a Mac: there it would lie inside the app and break its signature.
const home = fs.mkdtempSync(path.join(process.platform === "darwin" ? fs.realpathSync(os.tmpdir()) : path.dirname(image), ".smoke-"));
const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home, XDG_STATE_HOME: home };
for (const name of Object.keys(env)) if (/^(ASTWERK_|CODEX_HOME$|CLAUDE_CONFIG_DIR$)/.test(name)) delete env[name];
env.ASTWERK_CONNECT_HOME = home;
delete env.ELECTRON_RUN_AS_NODE;
const web = process.argv.includes("--web"), audit = process.argv.includes("--audit");
let relay;
if (web) {
  const { listenRelay } = await import("../src/relay/server.mjs");
  relay = await listenRelay({ test: true });
  Object.assign(env, { ASTWERK_ENV: "test", ASTWERK_RELAY_URL: relay.base });
}
async function browserConnection(page, api, document) {
  const { chat, oauth, register } = await import("../test/relay-client.mjs");
  const [{ id }] = await api("/projects");
  const hidden = await api("/projects", { name: "Keine Freigabe" });
  const { code } = await api("/connect/web", { access: { projects: [id], write: false } });
  const session = oauth(relay.base, await register(relay.base));
  const { access_token } = await session.authorize(code);
  const remote = await chat(null, relay.base, access_token);
  try {
    assert.deepEqual((await remote.list()).map(({ name, access }) => [name, access]), [["Pakettest", "read"]]);
    await remote.use("project_context", { project: id, view: "summary" });
    await readPaper((tool, input) => remote.call(tool, input), document);
    const denied = await remote.call("project_context", { project: hidden.id, view: "summary" });
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /nicht gefunden/);
    const before = await api("/projects/" + id + "/rev");
    await assert.rejects(() => remote.call("add_items", { project: id, items: [{ kind: "note", title: "Kein Schreibrecht", parent: null }] }), /Unbekanntes Werkzeug/);
    assert.deepEqual(await api("/projects/" + id + "/rev"), before);
    await page.evaluate(() => { location.hash = "#/integrations"; });
    await page.reload();
    await page.locator("[data-web=connected]").waitFor();
    await page.locator("[data-web] [data-act=revoke-grant]").click();
    await page.locator("#dialog [value=go]").click();
    await page.locator("[data-act=connect-web]").waitFor();
    assert.deepEqual((await api("/connect")).grants, []);
    console.log("OK", VERSION, "ChatGPT Web mit lokalem Relay, OAuth, list_projects und Trennen");
  } finally { await remote.close(); }
}

// Exercise the real packaged window, including its hand-off to the operating system.
// Neither the web browser nor signed-in programs are launched.
async function connections(app, page, api, document) {
  const programs = aiPrograms(home);
  fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
  await app.evaluate(({ shell }) => {
    globalThis.targets = [];
    shell.openExternal = async url => { globalThis.targets.push(url); };
  });
  const { apps, sandbox } = await api("/connect");
  assert.equal(sandbox, home);
  assert.equal(apps.find(a => a.id === "chatgpt").installed, false);
  const [project] = await api("/projects");
  const denied = await api("/connect/app", { app: "chatgpt", access: { write: false } }, 400);
  assert.equal(denied.code, "INVALID_INPUT");
  assert.match(denied.error, /Zugriffsrechte/);
  const missingScope = await api("/connect/app", { app: "claude-desktop", access: { write: true } }, 400);
  assert.equal(missingScope.code, "INVALID_INPUT");
  assert.match(missingScope.error, /Zugriffsrechte/);
  assert.deepEqual((await api("/connect")).grants, []);
  assert.equal(fs.existsSync(path.join(home, ".codex/plugins/astwerk")), false);
  for (const id of ["chatgpt", "claude-desktop"]) {
    const result = await api("/connect/app", { app: id, access: { write: false, projects: [project.id] } });
    assert.equal(result.opened, false);
    const grant = (await api("/connect")).grants.find(g => g.app === id);
    assert.deepEqual(grant.projects, [{ id: project.id, name: project.name }]);
    assert.equal(grant.write, false);
    assert.equal(grant.history, false);
    if (id === "chatgpt") assert.equal(result.link, `codex://plugins/astwerk?marketplacePath=${encodeURIComponent(path.join(home, ".agents/plugins/marketplace.json"))}`);
    const probe = await api("/connect/test", { app: id });
    assert.equal(probe.ok, true, id + " " + probe.error);
    assert.ok(probe.tools > 0);
    assert.equal(probe.server, VERSION);
  }
  await page.evaluate(() => { location.hash = "#/integrations"; });
  await page.reload();
  await page.locator("[data-section=browser]").waitFor();
  assert.equal(await page.locator("[data-app-card][data-state=wartet]").count(), 2);
  assert.equal(await page.locator(".set-index button").first().getAttribute("data-key"), "direct");
  const manual = page.locator("[data-section=browser] .chat-fallback details");
  assert.equal(await manual.locator("ol").isVisible(), false);
  await manual.locator("summary").click();
  for (const link of await manual.locator("a").all()) await link.click();
  assert.deepEqual(await app.evaluate(() => globalThis.targets), ["https://chatgpt.com/", "https://claude.ai/new"]);
  for (const provider of ["codex", "claude"]) {
    await page.locator(`[data-subscription="${provider}"]`).click();
    await page.locator("[data-subscription-result]", { hasText: provider === "codex" ? "ChatGPT" : "Claude" }).waitFor();
  }
  assert.deepEqual(programs.calls("probe").map(c => c.name), ["codex", "claude"]);
  assert.equal((await api("/assistant")).enabled, false);
  for (const id of ["chatgpt", "claude-desktop"]) {
    const panel = page.locator(`[data-app-card="${id}"]`);
    await panel.locator("[data-act=cancel-app]").click();
    await panel.and(page.locator("[data-state=fehlt]")).waitFor();
  }
  assert.deepEqual((await api("/connect")).grants, []);
  await localClient(api, project, document);
  console.log("OK", VERSION, "Browserziele, lokales MCP, Neustart, simulierte Abos und Widerruf");
}

/** Without being asked, the app speaks to nobody but the place of its versions, and to that one only after a while. The browser engine keeps the record, since it is the one that would. */
const LOCAL = "127.0.0.1", FEED = Object.keys(RELEASES.keys).length ? new URL(RELEASES.feed).hostname : null;
function assertQuiet(record) {
  const hosts = new Set([...fs.readFileSync(record, "utf8").matchAll(/"(?:url|host|hostname)":"(?:\w+:\/\/)?([^"/:]+)/g)].map(([, host]) => host)), asked = hosts.delete(FEED);
  assert.deepEqual([...hosts], [LOCAL], "only the request of this test is on record");
  console.log("OK", VERSION, asked ? "ins Netz nur die Frage nach Updates" : "keine Verbindung ins Netz");
}

// Exercise the exact entry exported for a fresh client, including revocation
// while its process is still alive. The caller need not inherit AppImage flags.
// On Linux, ChatGPT starts it from a process that can get no further rights.
async function localClient(api, project, document) {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  await api("/connect/app", { app: "chatgpt", access: { projects: [project.id], write: false } });
  const file = path.join(home, ".codex/plugins/astwerk/.mcp.json");
  const entry = JSON.parse(fs.readFileSync(file, "utf8")).mcpServers.astwerk;
  const client = new Client({ name: "codex-mcp-client", version: "1" });
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  const clean = { ...env, ...entry.env };
  for (const key of ["APPDIR", "APPIMAGE", "APPIMAGE_EXTRACT_AND_RUN", "NO_CLEANUP"]) delete clean[key];
  try {
    const [command, ...args] = [...(process.platform === "linux" ? ["setpriv", "--no-new-privs"] : []), entry.command, ...entry.args];
    await client.connect(new StdioClientTransport({ command, args, env: clean, stderr: "ignore" }));
    const list = await call("list_projects");
    assert.deepEqual(JSON.parse(list.content[0].text).map(p => [p.id, p.access]), [[project.id, "read"]]);
    await readPaper(call, document);
    const history = await call("history_versions", { project: project.id });
    assert.equal(history.isError, true);
    assert.match(history.content[0].text, /nicht freigegeben/);
    await api("/connect/grants/chatgpt", null, 200, "DELETE");
    const denied = await call("list_projects");
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /getrennt/);
    assert.deepEqual((await api("/connect")).grants, []);
  } finally { await client.close(); }
}

/** What the package contains of others can be read in it, the page of Chromium in a window of its own. */
async function licenses(app, page, api) {
  assert.equal((await api("/licenses")).credits, true);
  await page.evaluate(() => { location.hash = "#/settings"; });
  await page.locator("[data-act=other-licenses]").click();
  const parts = page.locator(".licenses details"), skia = parts.filter({ has: page.locator("summary", { hasText: /^Skia/ }) });
  await skia.locator("summary").click();
  assert.match(await skia.locator("pre").innerText(), /Copyright/);
  const [credits] = await Promise.all([app.waitForEvent("window"), page.locator(".licenses > a").click()]);
  await credits.waitForLoadState();
  // Without a display this window has no size, so nothing in it counts as visible.
  const titles = await credits.locator(".title").allTextContents();
  for (const name of ["ffmpeg", "Node.js"]) assert.ok(titles.includes(name), name);
  await credits.close();
  console.log("OK", VERSION, "Lizenzen:", titles.length, "von Electron,", await parts.count(), "weitere");
}

async function readPaper(call, document) {
  const answer = await call("read_files", { ids: [document.id] });
  assert.ok(!answer.isError, answer.content[0].text);
  assert.match(JSON.stringify(answer.content), /A packaged PDF reader/);
}

const launch = (...args) => _electron.launch({ executablePath: image, chromiumSandbox: true, env, timeout: 30000,
  args: [process.argv.includes("--x11") ? "--ozone-platform=x11" : "--ozone-platform=headless", "--disable-gpu", ...args] });
/** Started like by anybody, the AppImage puts itself among the apps. With a data folder of its own it does not. */
async function amongApps() {
  const file = path.join(home, "applications", "astwerk.desktop");
  assert.equal(fs.existsSync(file), false);
  const app = await launch();
  try { await app.firstWindow({ timeout: 20000 }); } finally { await app.close(); }
  const text = fs.readFileSync(file, "utf8"), [, symbol] = /^Icon=(.*)$/m.exec(text);
  assert.ok(text.includes(`\nTryExec=${image}\n`), text);
  assert.deepEqual(fs.readFileSync(symbol), fs.readFileSync(path.resolve(import.meta.dirname, "../src/web/icon-512.png")));
  console.log("OK", VERSION, "Eintrag bei den Apps");
}

async function start(document) {
  const record = path.join(home, "net.json");
  const app = await launch(`--log-net-log=${record}`, "--data", path.join(home, "data"));
  try {
    const page = await app.firstWindow({ timeout: 20000 });
    await page.waitForLoadState("domcontentloaded");
    assert.equal(new URL(page.url()).protocol, "astwerk:");
    assert.deepEqual(await app.evaluate(({ app }) => [app.isPackaged, process.arch, app.getVersion()]), [true, process.arch, VERSION]);
    assert.deepEqual(await app.evaluate(({ BrowserWindow }) => {
      const { sandbox, contextIsolation, nodeIntegration } = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
      return [sandbox, contextIsolation, nodeIntegration];
    }), [true, true, false]);
    const api = (url, body, status = 200, method = body ? "POST" : "GET") => page.evaluate(async ([url, body, expected, method]) => {
      const result = await fetch("/api" + url, { method, ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
      if (result.status !== expected) throw new Error(url + " " + result.status + ", expected " + expected);
      return result.json();
    }, [url, body, status, method]);
    assert.equal((await api("/info")).version, VERSION);
    assert.equal((await api("/updates")).state === "unavailable", !Object.keys(RELEASES.keys).length);
    const width = document ? 420 : 320;
    if (!document) {
      const { id } = await api("/projects", { name: "Pakettest" });
      [document] = await page.evaluate(async ({ id, data }) => fetch(`/api/projects/${id}/files?name=probe.pdf`, {
        method: "POST", headers: { "Content-Type": "application/pdf" }, body: Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
      }).then(response => { if (!response.ok) throw new Error(String(response.status)); return response.json(); }),
        { id, data: pdf(["A packaged PDF reader"]).toString("base64") });
    }
    const projects = await api("/projects"), [{ id }] = projects;
    assert.deepEqual(projects.map((p) => p.name), ["Pakettest"]);
    if (width === 420 && (audit || process.argv.includes("--reader-timeout")))
      await readerChecks(app, page, api, id, process.argv.includes("--reader-timeout"));
    if (audit) {
      await captures(page, api, id, width === 320);
      await documentChecks(page, api, id, width === 320);
    }
    const preview = await page.evaluate(async (url) => {
      const r = await fetch(url);
      return [r.status, r.headers.get("content-type"), (await r.arrayBuffer()).byteLength > 0];
    }, `/api/items/${document.id}/preview?page=1&width=${width}`);
    assert.deepEqual(preview, [200, "image/webp", true]);
    console.log("OK", VERSION, process.arch, "Projekt und PDF-Vorschau", width);
    if (width === 420 && process.argv.includes("--ai")) await connections(app, page, api, document);
    if (width === 420 && web) await browserConnection(page, api, document);
    if (width === 420 && audit) await damageChecks(home, api, id, document);
    if (width === 420 && process.argv.includes("--large")) await largeArchive(home, page, api);
    if (width === 320) await licenses(app, page, api);
    // One request that has to show up, or the record would prove nothing.
    await app.evaluate(({ session }, url) => session.fromPartition("updates", { cache: false }).fetch(url).catch(() => {}), `http://${LOCAL}:9/`);
  } finally { await app.close(); }
  assertQuiet(record);
  return document;
}

try {
  await start(await start());
  if (process.platform === "linux") await amongApps();
}
finally { await relay?.close(); fs.rmSync(home, { recursive: true, force: true }); }
