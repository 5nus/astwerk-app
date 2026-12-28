// Connecting AI apps on this computer: what Astwerk writes, what the app may do, and how it ends.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { chatGPTDesktop } from "../src/desktop/chatgpt.mjs";
import { codexSettings } from "../src/server/codex-settings.mjs";
import { appName, commandOf, connector, findCli, openWithSystem } from "../src/server/connect.mjs";
import { launch } from "../src/server/open.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";
import { zipEntries, zipRead, zipWrite } from "../src/server/zip.mjs";
import { startInstance } from "../tools/instance.mjs";

/** Where the apps of this system keep their settings. */
const SETTINGS = { win32: "AppData/Roaming", darwin: "Library/Application Support" }[process.platform] ?? ".config";
let app, home;
before(async () => { app = await startInstance(path.resolve(import.meta.dirname, "..")); home = path.join(app.dir, "app-konfiguration"); });
after(() => app.stop());
const ok = async (method, url, body) => { const { status, body: answer } = await app.call(method, `/api${url}`, body); assert.equal(status, 200, `${method} ${url}: ${JSON.stringify(answer)}`); return answer; };
const refused = async (status, method, url, body) => { const answer = await app.call(method, `/api${url}`, body); assert.equal(answer.status, status, JSON.stringify(answer.body)); return answer.body.error; };
const stateOf = async (id) => (await ok("GET", "/connect")).apps.find((each) => each.id === id).state;
const json = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
/** Starts what an app would start. */
async function client(t, { command, args, env = {} }, name) {
  const connected = new Client({ name, version: "1" });
  await connected.connect(new StdioClientTransport({ command, args, env: { ...process.env, ...env }, stderr: "ignore" }));
  t.after(() => connected.close());
  return async (tool, input = {}) => { const { content, isError } = await connected.callTool({ name: tool, arguments: input }); return isError ? { error: content[0].text } : JSON.parse(content[0].text); };
}
/** Installs the extension like Claude: unpacks it and fills in its folder. */
function install(file, folder = path.join(app.dir, "installiert")) {
  const bytes = fs.readFileSync(file), entries = zipEntries(bytes);
  for (const name of entries.keys()) { fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true }); fs.writeFileSync(path.join(folder, name), zipRead(bytes, entries, name)); }
  const { server: { mcp_config: { command, args, env } } } = json(path.join(folder, "manifest.json"));
  assert.equal(command, "node");
  return { command: process.execPath, args: args.map((arg) => arg.replaceAll("${__dirname}", folder)), env };
}

/** Like the program with which Claude Desktop starts its extensions (20.3155, mcp-runtime/nodeHost.js): it only imitates stdin and stdout, and the real ones lead nowhere. */
const HOST = `
const fs = require("node:fs"), { Readable } = require("node:stream"), heard = new Readable({ read() {} }), known = fs.existsSync;
for (const name of ["on", "once", "pipe", "read", "resume"]) process.stdin[name] = heard[name].bind(heard);
process.stdout.write = (chunk) => { process.send(String(chunk)); return true; };
process.on("message", (line) => heard.push(line + "\\n"));
process.on("SIGTERM", () => process.exit(0));
fs.existsSync = (file) => (file === "/.flatpak-info" ? !!process.env.IN_FLATPAK : file === "/dev/fuse" || known(file));
require(process.argv[1]);`;
function startedByClaude(t, { args }, env = {}) {
  const host = spawn(process.execPath, ["-e", HOST, ...args], { env: { ...process.env, ...env }, stdio: ["ignore", "ignore", "pipe", "ipc"] }), heard = new PassThrough(), lines = createInterface({ input: heard })[Symbol.asyncIterator]();
  let errors = "";
  host.stderr.on("data", (text) => { errors += text; });
  host.on("message", (text) => heard.write(text)).on("close", () => heard.end());
  t.after(() => host.kill("SIGKILL"));
  return { host, errors: () => errors, say: (line) => host.send(line), next: async () => (await lines.next()).value ?? `ended: ${errors}`,
    async end() { host.kill(); await once(host, "close"); } };
}
const gone = async (pid) => { for (let n = 0; n < 100; n++) { try { process.kill(pid, 0); } catch { return true; } await new Promise((resolve) => setTimeout(resolve, 50)); } return false; };

test("an app that Astwerk has set up signs with the name people know", () => {
  assert.deepEqual(["chatgpt", "claude-desktop", "claude-code", "vscode", "mine"].map(appName), ["ChatGPT", "Claude", "Claude Code", "VS Code", null]);
});

test("Claude Desktop: extension, first contact, narrower access and withdrawal", async (t) => {
  const open = await ok("POST", "/projects", { name: "Für Claude" }), closed = await ok("POST", "/projects", { name: "Nicht für Claude" });
  assert.equal(await stateOf("claude-desktop"), "fehlt");
  // Its own settings do not matter for the extension, so they may be unreadable.
  const settings = path.join(home, SETTINGS, "Claude/claude_desktop_config.json");
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, "{ // mine\n}");
  const { file, opened } = await ok("POST", "/connect/app", { app: "claude-desktop", access: { write: true, projects: [open.id] } }), used = async () => (await ok("GET", "/connect")).grants[0].used;
  assert.equal(opened, false, "tests never open real apps");
  assert.equal(await stateOf("claude-desktop"), "wartet");
  assert.ok((await ok("POST", "/connect/test", { app: "claude-desktop" })).ok);
  assert.equal(await stateOf("claude-desktop"), "wartet", "Astwerk's own test is no contact by the app");
  const intact = fs.readFileSync(file);
  fs.writeFileSync(file, "broken");
  await refused(409, "POST", "/connect/test", { app: "claude-desktop" });
  assert.notEqual(await stateOf("claude-desktop"), "wartet");
  const entries = zipEntries(intact), manifest = JSON.parse(zipRead(intact, entries, "manifest.json"));
  const launcher = zipRead(intact, entries, "server/index.cjs"), env = zipRead(intact, entries, "server/env.json");
  const repack = (...parts) => fs.writeFileSync(file, zipWrite([["manifest.json", JSON.stringify(manifest)], ["server/index.cjs", launcher], ["server/env.json", env]].map(([name, content], part) => [name, parts[part] ?? content])));
  manifest.version = "0.2.1";
  repack();
  assert.ok((await ok("POST", "/connect/test", { app: "claude-desktop" })).ok, "matching launcher from before an update");
  repack(null, "// changed");
  await refused(409, "POST", "/connect/test", { app: "claude-desktop" });
  repack(null, null, JSON.stringify({ ...JSON.parse(env), NODE_OPTIONS: "--require=/tmp/other.cjs" }));
  await refused(409, "POST", "/connect/test", { app: "claude-desktop" });
  manifest.server.mcp_config.args.splice(-2);
  repack();
  await refused(409, "POST", "/connect/test", { app: "claude-desktop" });
  fs.writeFileSync(file, intact);

  const call = await client(t, install(file), "claude-ai");
  assert.equal(await stateOf("claude-desktop"), "verbunden");
  assert.equal(await used(), null, "starting Astwerk is no use yet");
  assert.deepEqual((await call("list_projects")).map(({ name }) => name), ["Für Claude"]);
  assert.ok(Math.abs(Date.now() - Date.parse(await used())) < 5000);
  assert.match((await call("get_briefing", { project: closed.id })).error, /nicht gefunden/);
  const [{ id: note }] = await call("add_items", { project: open.id, items: [{ title: "Notiz", kind: "note", parent: null }] });
  assert.equal((await ok("GET", `/projects/${open.id}`)).items.find(({ id }) => id === note).origin, "Claude (MCP)", "signed with the name people know, not with “claude-ai”");

  await ok("PATCH", "/connect/grants/claude-desktop", { write: false, projects: null });
  assert.deepEqual((await call("list_projects")).map(({ access }) => access), ["read", "read"]);
  assert.match((await call("add_items", { project: open.id, items: [{ title: "Nein", kind: "note" }] }).catch((error) => ({ error: error.message }))).error, /Unbekanntes Werkzeug/);
  assert.match((await call("history_versions", { project: open.id })).error, /nicht freigegeben/);
  await ok("PATCH", "/connect/grants/claude-desktop", { write: false, history: true, projects: null });
  assert.ok(!(await call("history_versions", { project: open.id })).error);

  const { grants } = await ok("DELETE", "/connect/grants/claude-desktop");
  assert.deepEqual(grants, []);
  assert.match((await call("list_projects")).error, /getrennt/);
  assert.equal(await stateOf("claude-desktop"), "fehlt");
  assert.equal(fs.readFileSync(settings, "utf8"), "{ // mine\n}");
  assert.deepEqual(fs.readdirSync(path.join(app.dir, "verbindungen")).filter((name) => name.startsWith("claude-desktop")), [], "nothing of the permission is left");
});

test("the extension gets every message in Claude's own Node, which only imitates stdin and stdout", async (t) => {
  const { file } = await ok("POST", "/connect/app", { app: "claude-desktop", access: { write: true, projects: null } });
  const { say, next, end } = startedByClaude(t, install(file)), ask = async (message) => { say(JSON.stringify({ jsonrpc: "2.0", ...message })); return JSON.parse(await next()); };
  const { result } = await ask({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-ai", version: "1" } } });
  assert.equal(result.serverInfo.name, "astwerk");
  say(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
  const { result: { content } } = await ask({ id: 2, method: "tools/call", params: { name: "add_items", arguments: { project: (await ok("GET", "/projects"))[0].id, items: [{ title: "Größe 🌱", kind: "note" }] } } });
  assert.ok(JSON.parse(content[0].text)[0].id);
  assert.equal(await stateOf("claude-desktop"), "verbunden");
  await end();
  await ok("DELETE", "/connect/grants/claude-desktop");
});

test("Claude Desktop from a Flatpak: found, and Astwerk's AppImage starts although it cannot be mounted there", { skip: process.platform !== "linux" }, async (t) => {
  const own = path.join(app.dir, "flatpak"), folder = path.join(own, ".var/app/io.example.Claude/config/Claude"), image = path.join(own, "Astwerk.AppImage"), shelf = path.join(own, ".cache/astwerk-appimage");
  fs.mkdirSync(folder, { recursive: true });
  // Stands in for the AppImage: unpacks itself, tells how it was started, and answers with what it hears, as a program from its own folder.
  // That program is a shell, since not every cat works under another name. It speaks only once it runs from there.
  fs.writeFileSync(image, `#!/bin/sh
if [ "$1" = --appimage-extract ]; then mkdir squashfs-root && cp "$0" squashfs-root/AppRun && cp "$(readlink -f /bin/sh)" squashfs-root/astwerk; exit; fi
program="\${0%/*}/astwerk"
[ -e "$program" ] || program=/bin/sh
exec "$program" -c 'echo "$$ $ELECTRON_RUN_AS_NODE $*"; while IFS= read -r line; do printf "%s\\n" "$line"; done' astwerk "$0" "$@"
`, { mode: 0o755 });
  const db = openWorkspace(path.join(own, "Daten")), access = { write: false, projects: null, future: true }, opened = [];
  t.after(() => db.close());
  const apps = connector(db, { start: { command: image, args: ["mcp"], env: { ELECTRON_RUN_AS_NODE: "1" } }, options: { home: own, env: {}, platform: "linux" }, open: async (file) => !!opened.push(file) });
  const card = () => apps.state().apps.find(({ id }) => id === "claude-desktop"), config = path.join(folder, "claude_desktop_config.json");
  assert.deepEqual([card().installed, card().file], [true, config]);

  const { file } = await apps.connect({ app: "claude-desktop", access }), extension = install(file, path.join(own, "installiert"));
  assert.deepEqual(opened, [file]);
  assert.equal(extension.env, undefined, "the variables would reach Claude's Node too");
  const start = async (env) => { const claude = startedByClaude(t, extension, { HOME: own, ...env }), [pid, ...words] = (await claude.next()).split(" "); return { ...claude, pid, words }; };
  const plain = await start({});
  assert.deepEqual(plain.words, ["1", image, "mcp", "--app", "claude-desktop"]);
  await plain.end();
  assert.ok(await gone(plain.pid), "it ends with Claude");
  assert.ok(!fs.existsSync(shelf), "nothing is unpacked where an AppImage works");

  const boxed = await Promise.all([start({ IN_FLATPAK: "1" }), start({ IN_FLATPAK: "1" })]), [version, ...others] = fs.readdirSync(shelf);
  assert.deepEqual(others, [], "two starts at once end up with one copy");
  for (const { words, say, next, end, pid } of boxed) {
    assert.deepEqual(words, ["1", path.join(shelf, version, "AppRun"), "mcp", "--app", "claude-desktop"]);
    say("Größe 🌱");
    assert.equal(await next(), "Größe 🌱");
    await end();
    assert.ok(await gone(pid));
  }
  // A new version is unpacked anew. What earlier ones left goes, but neither what another start is unpacking right now nor what an Astwerk still runs from.
  const before = new Date(Date.now() - 2 * 3_600_000), old = await start({ IN_FLATPAK: "1" });
  fs.mkdirSync(path.join(shelf, "new-now"));
  fs.utimesSync(path.join(shelf, version), before, before);
  fs.utimesSync(image, before, before);
  const next = await start({ IN_FLATPAK: "1" }), current = path.basename(path.dirname(next.words[1]));
  assert.notEqual(current, version);
  assert.deepEqual(fs.readdirSync(shelf).sort(), [current, "new-now", version].sort());
  for (const { end, pid } of [old, next]) { await end(); assert.ok(await gone(pid)); }
  await (await start({ IN_FLATPAK: "1" })).end();
  assert.deepEqual(fs.readdirSync(shelf).sort(), [current, "new-now"].sort());
  // A copy that has worked stays, even where Astwerk ends on its own.
  const failing = await start({ IN_FLATPAK: "1" });
  process.kill(failing.pid);
  assert.match(await failing.next(), /^ended: /);
  assert.ok(fs.existsSync(path.join(shelf, current)));
  // What a start left that Claude ended halfway goes with any later one. A copy that no longer starts is unpacked again.
  fs.utimesSync(path.join(shelf, "new-now"), before, before);
  const linked = path.join(app.dir, "verlinkt"); // a home folder on another disk
  fs.symlinkSync(own, linked);
  for (const [damage, HOME] of [["#!/bin/sh\nexit 1\n", own], ["#!/bin/sh\n", linked], ["#!/does/not/exist\n", own]]) {
    const failed = async () => assert.match(await startedByClaude(t, extension, { HOME, IN_FLATPAK: "1" }).next(), /^ended: (?!Astwerk was not found)/), working = await start({ HOME, IN_FLATPAK: "1" });
    fs.writeFileSync(path.join(shelf, current, "AppRun"), damage);
    await failed();
    assert.deepEqual(fs.readdirSync(shelf), [current], "another one runs from it");
    await working.end();
    assert.ok(await gone(working.pid));
    await failed();
    assert.deepEqual(fs.readdirSync(shelf), []);
  }
  await (await start({ IN_FLATPAK: "1" })).end();
  fs.rmSync(image);
  const missing = startedByClaude(t, extension, { HOME: own, IN_FLATPAK: "1" });
  assert.match(await missing.next(), /ended: Astwerk was not found at .*Astwerk\.AppImage\. Open Astwerk and connect Claude again\./);

  // Without the extension nothing of Astwerk is in between, so the entry has to say how.
  await apps.connect({ app: "claude-desktop", access, way: "entry" });
  assert.deepEqual(json(config).mcpServers.astwerk.env, { ELECTRON_RUN_AS_NODE: "1", APPIMAGE_EXTRACT_AND_RUN: "1", NO_CLEANUP: "1" });
  await apps.disconnect("claude-desktop");
  assert.deepEqual(json(config), { mcpServers: {} });

  // Any app can put a link into the folder of its Flatpak. Astwerk would write to its target and leave a copy of it there.
  const secret = path.join(own, "geheim.json"), listed = () => fs.readdirSync(folder).filter((name) => name.includes("vor-astwerk")).length, copies = listed();
  fs.writeFileSync(secret, '{"token":"x"}');
  fs.rmSync(config); fs.symlinkSync(secret, config);
  await assert.rejects(apps.connect({ app: "claude-desktop", access, way: "entry" }), /claude_desktop_config\.json ist eine Verknüpfung/);
  assert.deepEqual([json(secret), listed()], [{ token: "x" }, copies]);

  // Of two Claudes, the one used last counts. Disconnecting clears both, whichever that is. What nobody can read of other apps is no obstacle.
  const usual = path.join(own, ".config/Claude"), closed = path.join(own, ".var/app/io.example.Other/config");
  const use = (each) => fs.utimesSync(each, new Date(), new Date(Date.now() + (used += 60_000)));
  let used = 0;
  fs.rmSync(config);
  for (const each of [usual, closed]) fs.mkdirSync(each, { recursive: true });
  fs.symlinkSync("Claude", path.join(closed, "Claude"));
  const fileIn = (each) => path.join(each, "claude_desktop_config.json"), entries = () => [folder, usual].map((each) => Object.keys(json(fileIn(each)).mcpServers));
  for (const order of [[folder, usual], [usual, folder]]) {
    for (const each of order) {
      use(each);
      assert.equal(card().file, fileIn(each));
      await apps.connect({ app: "claude-desktop", access, way: "entry" });
    }
    assert.deepEqual(entries(), [["astwerk"], ["astwerk"]]);
    await apps.disconnect("claude-desktop");
    assert.deepEqual(entries(), [[], []]);
  }
  // Where one of them cannot be written to, the other is cleaned up all the same.
  if (process.getuid() === 0) return; // root writes anywhere
  for (const each of [usual, folder]) { use(each); await apps.connect({ app: "claude-desktop", access, way: "entry" }); }
  use(folder);
  assert.equal(card().file, fileIn(folder));
  fs.chmodSync(folder, 0o500);
  try { await assert.rejects(apps.disconnect("claude-desktop"), { code: "EACCES" }); } finally { fs.chmodSync(folder, 0o700); }
  assert.deepEqual([entries(), apps.state().grants], [[["astwerk"], []], []]);
});

test("Claude Desktop on Windows: found in its package, from claude.com as well as from the Store", async (t) => {
  const own = path.join(app.dir, "windows"), local = path.join(own, "AppData", "Local"), access = { write: false, projects: null, future: true }, opened = [];
  const db = openWorkspace(path.join(own, "Daten")), make = (...parts) => { const folder = path.join(local, ...parts); fs.mkdirSync(folder, { recursive: true }); return folder; };
  t.after(() => db.close());
  const apps = connector(db, { start: { command: "C:\\Astwerk.exe", args: ["mcp"] }, options: { home: own, env: {}, platform: "win32" }, open: async (file, { program }) => !!opened.push([file, program]) });
  const card = () => apps.state().apps.find(({ id }) => id === "claude-desktop"), connect = async (way) => (await apps.connect({ app: "claude-desktop", access, way })).opened;
  const config = (folder) => path.join(folder, "claude_desktop_config.json"), used = (folder, minute) => fs.utimesSync(folder, new Date(), new Date(Date.now() + minute * 60_000));
  assert.deepEqual([card().installed, await connect()], [false, false], "without Claude nothing is opened");

  make("Packages", "Claude_pzs8sxrjxfjjc");
  assert.equal(card().installed, true, "the package is the app, with or without settings");

  // As Claude 20.3155 lies on a real Windows 11: the settings beside the package, a leftover inside, nothing in Roaming.
  const beside = make("Claude-Data", "claude_pzs8sxrjxfjjc"), inside = make("Packages", "Claude_pzs8sxrjxfjjc", "LocalCache", "Roaming", "Claude"), names = make("Microsoft", "WindowsApps", "Claude_pzs8sxrjxfjjc");
  for (const name of ["claude-make-data-folder.exe", "claude-ssh-askpass.exe"]) fs.writeFileSync(path.join(names, name), "");
  used(beside, 1);
  assert.deepEqual([card().installed, card().file], [true, config(beside)]);
  assert.equal(await connect(), true);
  assert.deepEqual(opened.pop(), [card().extensionFile, null], "its start name is switched off");
  // The start names are links nobody but Windows can follow. Making one takes special rights there.
  const program = path.join(names, "claude-desktop.exe");
  if (process.platform === "win32") fs.writeFileSync(program, ""); else fs.symlinkSync("C:\\Program Files\\WindowsApps\\Claude\\Claude.exe", program);
  await connect();
  assert.deepEqual(opened.pop(), [card().extensionFile, program]);

  // Without the extension the entry goes where Claude looks, and what others have there stays.
  fs.writeFileSync(config(beside), JSON.stringify({ preferences: { menu: true }, mcpServers: { notes: { command: "notes" } } }));
  await connect("entry");
  assert.deepEqual(json(config(beside)), { preferences: { menu: true }, mcpServers: { notes: { command: "notes" }, astwerk: { command: "C:\\Astwerk.exe", args: ["mcp", "--app", "claude-desktop"], env: {} } } });
  await apps.disconnect("claude-desktop");
  assert.deepEqual(json(config(beside)), { preferences: { menu: true }, mcpServers: { notes: { command: "notes" } } });

  // On Windows 10 the settings stay inside the package.
  used(inside, 2);
  assert.equal(card().file, config(inside));
  // The Store has the same Claude under another name, with a start name of its own.
  const store = make("Claude-Data", "anthropicpbc.claude_fnn82j28hfe8t"), shop = make("Microsoft", "WindowsApps", "AnthropicPBC.Claude_fnn82j28hfe8t"), storeName = path.join(shop, "claude-desktop-msstore.exe");
  make("Packages", "AnthropicPBC.Claude_fnn82j28hfe8t");
  fs.writeFileSync(storeName, "");
  used(store, 3);
  await connect();
  assert.deepEqual([card().file, opened.pop()[1]], [config(store), storeName]);

  // Windows takes the folder of a package away with the app. The settings beside it stay, and are no app.
  fs.rmSync(path.join(local, "Packages"), { recursive: true });
  assert.equal(card().installed, false);
  // The Claude before the packages is a program of its own and has its settings in Roaming.
  const old = path.join(make("AnthropicClaude"), "claude.exe"), roaming = path.join(own, "AppData", "Roaming", "Claude");
  fs.mkdirSync(roaming, { recursive: true });
  fs.writeFileSync(old, "");
  await connect();
  assert.deepEqual([card().installed, card().file, opened.pop()[1]], [true, config(roaming), old]);
});

test("Windsurf has become Devin Desktop, which reads its servers in a folder of its own", async (t) => {
  const own = path.join(app.dir, "devin"), db = openWorkspace(path.join(own, "Daten")), access = { write: false, projects: null, future: true };
  t.after(() => db.close());
  for (const [platform, ...settings] of [["win32", "AppData", "Roaming"], ["linux", ".config"], ["darwin", ".config"]]) {
    const home = path.join(own, platform), apps = connector(db, { start: { command: "/Astwerk", args: ["mcp"] }, options: { home, env: {}, platform } });
    const card = () => apps.state().apps.find(({ id }) => id === "windsurf"), old = path.join(home, ".codeium", "windsurf", "mcp_config.json"), current = path.join(home, ...settings, "devin", "mcp_config.json");
    const foreign = { mcpServers: { notes: { command: "notes" } } };
    assert.equal(card().installed, false);
    fs.mkdirSync(path.dirname(old), { recursive: true });
    fs.writeFileSync(old, JSON.stringify(foreign));
    assert.deepEqual([card().installed, card().file], [true, old], "the last Windsurf has only the earlier file");
    await apps.connect({ app: "windsurf", access });
    assert.equal(json(old).mcpServers.astwerk.command, "/Astwerk");

    // Devin comes as an update of Windsurf. What stands in the earlier file reaches it only if the person says so, and never next to other servers.
    fs.mkdirSync(path.dirname(current), { recursive: true });
    fs.writeFileSync(current, JSON.stringify(foreign));
    assert.deepEqual([card().file, card().state], [current, "fehlt"]);
    await apps.connect({ app: "windsurf", access });
    assert.deepEqual([Object.keys(json(current).mcpServers), card().state], [["notes", "astwerk"], "verbunden"]);
    await apps.disconnect("windsurf");
    assert.deepEqual([json(current), json(old)], [foreign, foreign], "both files are clean again");
  }
});

test("the folder of Codex that ChatGPT Desktop brings along is no Codex to connect", (t) => {
  const own = path.join(app.dir, "nur-chatgpt"), db = openWorkspace(path.join(own, "Daten"));
  t.after(() => db.close());
  fs.mkdirSync(path.join(own, ".codex"), { recursive: true });
  const codex = (available, options) => connector(db, { start: { command: "/Astwerk", args: ["mcp"] }, options: { home: own, env: { PATH: "" }, ...options }, chatgpt: { available: () => available } }).state().apps.find(({ id }) => id === "codex").installed;
  assert.equal(codex(true), false, "its card would ask for a Codex this person does not know");
  assert.equal(codex(false), true);
  const tool = path.join(own, ".local", "bin", process.platform === "win32" ? "codex.exe" : "codex");
  fs.mkdirSync(path.dirname(tool), { recursive: true });
  fs.writeFileSync(tool, "");
  assert.equal(codex(true), true, "with the command there is one");
});

test("Windows does not know the ending of Claude's extensions, so only Claude itself gets one", async () => {
  const file = path.resolve("/Users/Jörg & Co/Astwerk.mcpb"), calls = [], tools = { launch: async (...call) => !!calls.push(call) };
  assert.equal(await openWithSystem(file, { platform: "win32", program: null, tools }), false, "Windows would ask for an app, and Astwerk would call that opened");
  assert.equal(await openWithSystem(file, { platform: "win32", program: "claude-desktop.exe", tools }), true);
  assert.deepEqual(calls, [["claude-desktop.exe", [file]]]);
});

test("tools that came while Astwerk was running are found on Windows, although PATH does not name them yet", () => {
  const own = fs.mkdtempSync(path.join(app.dir, "werkzeuge-")), found = (name) => findCli(name, { home: own, env: { PATH: "" }, platform: "win32" });
  for (const [name, ...parts] of [["claude.exe", "AppData", "Local", "Microsoft", "WinGet", "Packages", "Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe"], ["codex.exe", "AppData", "Local", "Programs", "OpenAI", "Codex", "bin"], ["gemini.cmd", "AppData", "Roaming", "npm"]]) {
    const file = path.join(own, ...parts, name), tool = path.parse(name).name;
    assert.equal(found(tool), null);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "");
    assert.equal(found(tool), file);
  }
});

test("a folder on PATH that is closed to this person hides no app", { skip: process.platform === "win32" }, (t) => {
  const own = fs.mkdtempSync(path.join(app.dir, "gesperrt-")), [closed, open] = ["closed", "open"].map((name) => path.join(own, name)), db = openWorkspace(path.join(own, "Daten"));
  t.after(() => { fs.chmodSync(closed, 0o700); db.close(); });
  for (const folder of [closed, open]) { fs.mkdirSync(folder); fs.writeFileSync(path.join(folder, "claude"), ""); }
  fs.chmodSync(closed, 0);
  const options = { home: own, env: { PATH: [closed, open].join(path.delimiter) } };
  if (process.getuid() !== 0) assert.equal(findCli("claude", options), path.join(open, "claude")); // root may look into any folder
  assert.equal(findCli("codex", options), null);
  assert.ok(connector(db, { start: { command: "/Astwerk", args: ["mcp"] }, options }).state().apps.length > 5, "“Your AI” opens");
});

test("the extension goes to the app that takes extensions of Claude, never to the one for archives", async () => {
  const file = "/home/Jörg & Co/Astwerk.mcpb", calls = [], question = ["xdg-mime", "query", "default", "application/vnd.anthropic.mcpb"];
  let id = "io.example.Claude.desktop\n", works = true;
  const tools = { ask: async (command, args) => { calls.push([command, ...args]); return { stdout: id }; }, launch: async (command, args) => { calls.push([command, ...args]); return works; } };
  assert.equal(await openWithSystem(file, { platform: "linux", tools }), true);
  assert.deepEqual(calls.splice(0), [question, ["gtk-launch", "io.example.Claude.desktop", file]]);
  works = false;
  assert.equal(await openWithSystem(file, { platform: "linux", tools }), false);
  calls.length = 0;
  id = "\n";
  assert.equal(await openWithSystem(file, { platform: "linux", tools }), false);
  assert.deepEqual(calls, [question], "no app takes them, so none is opened");
  assert.equal(await openWithSystem(file, { platform: "linux", tools: { ask: async () => { throw new Error(); } } }), false);
});

test("an app that Astwerk opens goes on without it", async () => {
  const file = path.join(app.dir, "geöffnet.txt"), node = (script) => launch(process.execPath, ["-e", script, file]);
  // Like gtk-launch: over at once, while the app goes on. Pipes would keep Astwerk waiting for it, and break under it later.
  const opened = `setTimeout(() => {}, 20000); fs.writeFileSync(process.argv[1], [process.pid, ...[0, 1, 2].map((fd) => { try { return fs.fstatSync(fd).isCharacterDevice(); } catch { return process.platform === "win32"; } })].join());`;
  const began = Date.now();
  assert.equal(await node(`child_process.spawn(process.execPath, ["-e", ${JSON.stringify(opened)}, process.argv[1]], { stdio: "inherit", detached: process.platform === "win32" }).unref()`), true);
  const waited = Date.now() - began;
  while (!fs.existsSync(file) || !fs.readFileSync(file, "utf8")) await new Promise((resolve) => setTimeout(resolve, 20));
  const [pid, ...quiet] = fs.readFileSync(file, "utf8").split(",");
  if (process.platform === "linux") {
    const group = (id) => fs.readFileSync(`/proc/${id}/stat`, "utf8").split(") ")[1].split(" ")[2];
    assert.notEqual(group(pid), group("self"), "Ctrl+C in the terminal of Astwerk would end it too");
  }
  process.kill(pid);
  assert.deepEqual(quiet, ["true", "true", "true"]);
  assert.ok(waited < 2500, `${waited} ms`);
  assert.equal(await node("process.exit(3)"), false);
  assert.equal(await launch(path.join(app.dir, "gibt-es-nicht"), []), false);
});

test("Claude Desktop without the extension: an entry beside those of others", async (t) => {
  const file = path.join(home, SETTINGS, "Claude/claude_desktop_config.json"), other = { theme: "dark", mcpServers: { andere: { command: "x", args: [] } } };
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(other));
  const { backup, restart } = await ok("POST", "/connect/app", { access: { write: true, projects: null }, app: "claude-desktop", way: "entry" });
  assert.deepEqual([json(backup), restart], [other, true]);
  const { mcpServers: { astwerk, ...others }, ...rest } = json(file);
  assert.deepEqual({ ...rest, mcpServers: others }, other);
  assert.ok(Array.isArray(await (await client(t, astwerk, "claude-ai"))("list_projects")));
  fs.writeFileSync(file, JSON.stringify(other));
  // There can still be an extension from an earlier connection.
  await refused(409, "POST", "/connect/test", { app: "claude-desktop" });
  assert.equal(await stateOf("claude-desktop"), "fehlt");
  fs.writeFileSync(file, JSON.stringify({ ...other, mcpServers: { ...others, astwerk } }));
  assert.ok((await ok("POST", "/connect/test", { app: "claude-desktop" })).ok);
  await ok("DELETE", "/connect/grants/claude-desktop");
  assert.deepEqual(json(file), other);
  // An entry that leads to other data is taken over, as the page says. An extension beside it would leave Claude with both.
  fs.writeFileSync(file, JSON.stringify({ ...other, mcpServers: { ...others, astwerk: { command: "/elsewhere/Astwerk", args: ["mcp", "--data", "/elsewhere/data"] } } }));
  assert.equal(await stateOf("claude-desktop"), "anderer-stand");
  const taken = await ok("POST", "/connect/app", { access: { write: true, projects: null }, app: "claude-desktop" });
  assert.deepEqual([taken.file, taken.opened, json(file).mcpServers.astwerk], [file, undefined, astwerk]);
  await ok("DELETE", "/connect/grants/claude-desktop");
  assert.deepEqual(json(file), other);
});

/** The only form with which ChatGPT opens a plugin of this computer (developers.openai.com/codex/app/commands, “Local plugin”). */
const linkTo = (list) => `codex://plugins/astwerk?marketplacePath=${encodeURIComponent(list)}`;

test("ChatGPT: a plugin in the personal list, which keeps its other plugins", async (t) => {
  const market = path.join(home, ".agents/plugins/marketplace.json"), plugin = path.join(home, ".codex/plugins/astwerk"), other = { name: "meine", plugins: [{ name: "anderes", source: "./plugins/anderes" }] };
  fs.mkdirSync(path.dirname(market), { recursive: true }); fs.writeFileSync(market, JSON.stringify(other));
  for (let n = 0; n < 2; n++) {
    const result = await ok("POST", "/connect/app", { access: { write: true, projects: null }, app: "chatgpt" });
    assert.equal(result.link, linkTo(market));
    assert.equal(result.opened, false);
    assert.equal((await ok("GET", "/connect")).apps.find((a) => a.id === "chatgpt").installed, false);
  }
  assert.deepEqual([json(market).name, json(market).plugins.map(({ name }) => name)], ["meine", ["anderes", "astwerk"]]);
  assert.equal(path.join(home, json(market).plugins[1].source.path), plugin);
  assert.ok(Array.isArray(await (await client(t, json(path.join(plugin, ".mcp.json")).mcpServers.astwerk, "codex-mcp-client"))("list_projects")));
  assert.equal(await stateOf("chatgpt"), "verbunden");
  await ok("DELETE", "/connect/grants/chatgpt");
  assert.deepEqual([json(market), fs.existsSync(plugin)], [other, false]);
});

test("only ChatGPT itself receives the link to the plugin, which names a folder of the person", async () => {
  const link = linkTo("/home/Jörg & Co/.agents/plugins/marketplace.json"), calls = [];
  let name = "Firefox", id = "firefox.desktop";
  const system = { getApplicationNameForProtocol: () => name }, shell = { openExternal: (url) => calls.push(url) };
  const linux = chatGPTDesktop(system, shell, "linux", { ask: async () => ({ stdout: id }), launch: async (command, args) => !!calls.push([command, ...args]) });
  assert.equal(await openWithSystem(link), false);
  for (name of ["Firefox", "ChatGPT (Web)", "", "Web Browser", "Codex CLI"]) {
    assert.equal(linux.available(), false);
    assert.equal(await linux.open(link), false);
  }
  name = "ChatGPT";
  assert.equal(await linux.open(link), false);
  id = "com.openai.chatgpt.desktop";
  for (const other of [link + "&mode=share", link + "&url=https://example.com", link + "#x", link + " x", "codex://plugins/other?marketplacePath=%2Fhome", "codex://plugins/astwerk?marketplacePath=/home", "https://example.com/?" + link])
    assert.equal(await linux.open(other), false, other);
  assert.deepEqual(calls, []);
  assert.equal(await linux.open(link), true);
  assert.equal(await chatGPTDesktop(system, shell, "darwin").open(link), true);
  assert.deepEqual(calls, [["gtk-launch", id, link], link]);
  assert.equal(await chatGPTDesktop(system, shell, "linux", { ask: async () => { throw Error(); } }).open(link), false);
  assert.equal(await chatGPTDesktop(system, { openExternal: async () => { throw Error(); } }, "darwin").open(link), false);
});

test("tools that npm has installed on Windows start without a shell", () => {
  const folder = fs.mkdtempSync(path.join(app.dir, "npm-"));
  // As npm writes it. Node starts no .cmd file by itself.
  const shim = (name, start) => { const file = path.join(folder, `${name}.cmd`); fs.writeFileSync(file, `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n${start}\r\n`); return file; };
  const node = 'IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*';
  assert.deepEqual(commandOf(shim("codex", node)), [process.execPath, path.join(folder, "node_modules", "@openai", "codex", "bin", "codex.js")]);
  assert.deepEqual(commandOf(shim("claude", '"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*')), [path.join(folder, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe")]);
  assert.equal(commandOf(shim("other", "start something else")), null);
  assert.deepEqual(commandOf(path.join(folder, "claude.exe")), [path.join(folder, "claude.exe")]);
});

test("cancelling a pending plugin never removes another installation or unrelated files", async () => {
  const market = path.join(home, ".agents/plugins/marketplace.json"), plugin = path.join(home, ".codex/plugins/astwerk");
  fs.writeFileSync(market, JSON.stringify({ name: "test/path", plugins: [] }));
  assert.equal((await ok("POST", "/connect/app", { access: { write: true, projects: null }, app: "chatgpt" })).link, linkTo(market), "the name of the list does not matter");
  const settings = path.join(plugin, ".mcp.json"), current = json(settings);
  const other = structuredClone(current);
  other.mcpServers.astwerk.command = path.join(app.dir, "Anderes-Astwerk.AppImage"); // it is there, so nobody only moved this one
  fs.writeFileSync(other.mcpServers.astwerk.command, "");
  fs.writeFileSync(settings, JSON.stringify(other));
  await ok("DELETE", "/connect/grants/chatgpt");
  assert.deepEqual(json(settings), other);
  assert.equal(await stateOf("chatgpt"), "anderer-stand");
  fs.writeFileSync(settings, JSON.stringify(current));
  assert.equal(await stateOf("chatgpt"), "fehlt");
  await ok("POST", "/connect/app", { access: { write: true, projects: null }, app: "chatgpt" });
  fs.writeFileSync(path.join(plugin, "notes.txt"), "keep");
  await ok("DELETE", "/connect/grants/chatgpt");
  assert.deepEqual(fs.readdirSync(plugin), ["notes.txt"]);
});

test("a configuration Astwerk does not understand stays as it is, and nothing is allowed", async () => {
  const file = path.join(home, ".cursor/mcp.json"), text = "{ // mein Kommentar\n}";
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text);
  assert.match(await refused(409, "POST", "/connect/app", { access: { write: true, projects: null }, app: "cursor" }), /von Hand/);
  assert.equal(fs.readFileSync(file, "utf8"), text);
  assert.deepEqual((await ok("GET", "/connect")).grants, []);
  assert.equal(await stateOf("cursor"), "unlesbar");
});

test("access is never wider than chosen", async () => {
  await refused(400, "POST", "/connect/app", { app: "gemini-cli", access: { projects: null } });
  await refused(400, "POST", "/connect/app", { app: "gemini-cli", access: { write: true, projects: [] } });
  await refused(400, "POST", "/connect/app", { app: "gemini-cli", access: { write: true, projects: [987654] } });
  await refused(404, "POST", "/connect/app", { app: "../../x" });
  await refused(404, "PATCH", "/connect/grants/gemini-cli", { write: true });
  assert.deepEqual((await ok("GET", "/connect")).grants, []);
});

test("an entry that starts another Astwerk is named, not tested", async () => {
  const file = path.join(home, ".gemini/settings.json");
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ mcpServers: { astwerk: { command: process.execPath, args: ["anderswo/bin/astwerk.mjs", "mcp"] } } }));
  assert.equal(await stateOf("gemini-cli"), "anderer-stand");
  assert.match(await refused(409, "POST", "/connect/test", { app: "gemini-cli" }), /anderes Astwerk/);
  await ok("POST", "/connect/app", { access: { write: true, projects: null }, app: "gemini-cli" });
  assert.equal(await stateOf("gemini-cli"), "verbunden");
  const { ok: works, tools } = await ok("POST", "/connect/test", { app: "gemini-cli" });
  assert.ok(works && tools > 30);
});

test("R08/R09: a grant cannot produce a positive test for a missing, different or unscoped client entry", async () => {
  const id = "vscode", file = path.join(home, SETTINGS, "Code/User/mcp.json");
  await ok("POST", "/connect/app", { app: id, access: { write: false, projects: null } });
  const original = json(file);
  for (const kind of ["different", "unscoped", "absent"]) {
    const config = structuredClone(original);
    if (kind === "different") config.servers.astwerk.command = "somewhere-else";
    if (kind === "unscoped") config.servers.astwerk.args = config.servers.astwerk.args.slice(0, -2);
    if (kind === "absent") delete config.servers.astwerk;
    fs.writeFileSync(file, JSON.stringify(config));
    await refused(409, "POST", "/connect/test", { app: id });
    assert.notEqual(await stateOf(id), "verbunden");
    if (kind === "unscoped") assert.equal(await stateOf(id), "ohne-auswahl");
    assert.deepEqual(json(file), config);
  }
  fs.writeFileSync(file, JSON.stringify(original));
  assert.equal((await ok("POST", "/connect/test", { app: id })).ok, true);
  await ok("DELETE", "/connect/grants/" + id);
});

test("R09/P01: cancelling a setup must match one unambiguous grant version", async () => {
  const app = "lmstudio", endpoint = "/connect/grants/" + app;
  fs.mkdirSync(path.join(home, ".lmstudio"), { recursive: true });
  await ok("POST", "/connect/app", { app, access: { write: false, projects: null } });
  const granted = async () => (await ok("GET", "/connect")).grants.find(grant => grant.app === app);
  const old = await granted();
  await refused(400, "DELETE", endpoint + "?expected_grant=" + old.revision + "&expected_grant=" + old.revision);
  await refused(400, "DELETE", endpoint + "?expected_grant=");
  await refused(409, "DELETE", endpoint + "?expected_grant=absent");
  assert.deepEqual(await granted(), old);
  await ok("DELETE", endpoint + "?expected_grant=" + old.revision);
  assert.equal(await granted(), undefined);
});

test("a moved AppImage: every way to connect is named, connects again with the same rights and leaves nothing behind", { skip: process.platform !== "linux" }, async (t) => {
  const own = path.join(app.dir, "umgezogen"), at = (...parts) => path.join(own, ...parts), first = at("Downloads", "Astwerk-Linux-x64.AppImage"), second = at("Programme", "Astwerk.AppImage");
  for (const folder of ["Downloads", "Programme", ".gemini", ".config/Claude", ".codex"]) fs.mkdirSync(at(folder), { recursive: true });
  fs.writeFileSync(first, "#!/bin/sh\n", { mode: 0o755 });
  const db = openWorkspace(at("Daten")), env = { ASTWERK_ENV: "production", ELECTRON_RUN_AS_NODE: "1" }, access = { write: true, history: false, projects: null };
  t.after(() => db.close());
  /** Astwerk as it starts from `image`, either mounted or, without FUSE, through the script that unpacks it. */
  const from = (image, unpacks = false) => connector(db, { start: { command: unpacks ? "/bin/sh" : image, args: [...(unpacks ? ["-c", "set -eu\nexec \"$1\"", "astwerk-mcp", image] : [at("Daten", "verbindungen", "start.mjs"), "--no-sandbox"]), "mcp", "--data", at("Daten")], env },
    options: { home: own, env: {}, platform: "linux" }, open: async () => true, chatgpt: { available: () => true, open: async () => true } });
  const state = (astwerk, id) => { const { state: name, movedFrom } = astwerk.state().apps.find((each) => each.id === id); return movedFrom ? [name, movedFrom] : [name]; };
  const ids = ["gemini-cli", "chatgpt", "claude-desktop"], entry = () => json(at(".gemini/settings.json")).mcpServers.astwerk;
  for (const unpacks of [false, true]) {
    const before = from(first, unpacks), after = from(second, unpacks);
    for (const id of ids) await before.connect({ app: id, access });
    const [{ revision }] = before.state().grants;
    assert.deepEqual(ids.map((id) => state(before, id)[0]), ["verbunden", "wartet", "wartet"]);
    assert.deepEqual(ids.map((id) => state(after, id)), ids.map(() => ["anderer-stand"]), "the old file still works: another Astwerk, not a moved one");
    fs.renameSync(first, second);
    assert.deepEqual(ids.map((id) => state(after, id)), ids.map(() => ["verschoben", first]));
    // Started once from its old place, Claude proves nothing about the extension that it does not have yet.
    fs.writeFileSync(at("Daten", "verbindungen", "claude-desktop.start"), "");
    for (const id of ids) await after.connect({ app: id });
    assert.deepEqual(ids.map((id) => state(after, id)[0]), ["verbunden", "wartet", "wartet"]);
    assert.equal(after.state().grants[0].revision, revision, "nobody was asked again, and nothing more is allowed");
    assert.ok(JSON.stringify(entry()).includes(second) && !JSON.stringify(entry()).includes(first));
    // Moved again and not connected again: what is left in the apps leads nowhere, so it goes as well.
    fs.renameSync(second, first);
    for (const id of ids) await before.disconnect(id);
    assert.deepEqual([entry(), fs.existsSync(at(".codex/plugins/astwerk")), json(at(".agents/plugins/marketplace.json")).plugins, before.state().grants], [undefined, false, [], []]);
  }
  // Whoever set Claude up without the extension stays without it. Claude reads the new entry when it starts, and proves nothing before.
  const [before, after] = [from(first), from(second)], started = () => fs.writeFileSync(at("Daten", "verbindungen", "claude-desktop.start"), ""), claude = () => json(at(".config/Claude/claude_desktop_config.json")).mcpServers.astwerk;
  await before.connect({ app: "claude-desktop", access, way: "entry" });
  assert.deepEqual(state(before, "claude-desktop"), ["wartet"]);
  started();
  assert.deepEqual(state(before, "claude-desktop"), ["verbunden"]);
  await before.connect({ app: "claude-desktop", access: { ...access, write: false } });
  assert.deepEqual([state(before, "claude-desktop"), before.state().grants[0].write], [["verbunden"], false], "other rights, same entry");
  fs.renameSync(first, second);
  assert.deepEqual(state(after, "claude-desktop"), ["verschoben", first]);
  const { opened, restart, file } = await after.connect({ app: "claude-desktop" });
  assert.deepEqual([opened, restart, path.basename(file)], [undefined, true, "claude_desktop_config.json"]);
  assert.equal(claude().command, second);
  assert.deepEqual(state(after, "claude-desktop"), ["wartet"]);
  started();
  assert.deepEqual(state(after, "claude-desktop"), ["verbunden"]);
  // Where the entry is gone, or nobody can read it any more, the extension is the way on.
  const settings = at(".config/Claude/claude_desktop_config.json"), written = fs.readFileSync(settings);
  for (const text of ["{}", "{ // mine\n}"]) {
    fs.writeFileSync(settings, text);
    assert.deepEqual(state(after, "claude-desktop"), ["fehlt"]);
    assert.equal((await after.connect({ app: "claude-desktop", access })).opened, true);
    assert.deepEqual([state(after, "claude-desktop"), fs.readFileSync(settings, "utf8")], [["wartet"], text]);
    fs.writeFileSync(settings, written);
    await after.connect({ app: "claude-desktop", access, way: "entry" });
  }
  await after.disconnect("claude-desktop");
  assert.equal(claude(), undefined);

  // Only what Astwerk wrote for these data counts. Anything else belongs to somebody, even if its program is gone.
  const astwerk = from(second);
  await astwerk.connect({ app: "gemini-cli", access });
  const mine = entry(), write = (own) => fs.writeFileSync(at(".gemini/settings.json"), JSON.stringify({ mcpServers: { astwerk: own } }));
  for (const other of [{ args: mine.args.with(-3, at("Andere Daten")) }, { env: { ...env, NODE_OPTIONS: "--inspect" } }, { args: ["server.mjs", ...mine.args.slice(1)] }, { cwd: "/" }]) {
    write({ ...mine, command: first, ...other });
    fs.rmSync(first, { force: true });
    assert.deepEqual(state(astwerk, "gemini-cli"), ["anderer-stand"], JSON.stringify(other));
  }
  await astwerk.disconnect("gemini-cli");
  assert.equal(entry().cwd, "/");
});

test("B182: ChatGPT lets nobody mount an AppImage, so it and Codex start an unpacked copy, and what an earlier version set up is put right", { skip: process.platform !== "linux" }, async (t) => {
  const own = path.join(app.dir, "ausgepackt"), at = (...parts) => path.join(own, ...parts), image = at("Astwerk.AppImage"), shelf = at(".cache", "astwerk-unpacked"), root = path.resolve(import.meta.dirname, "..");
  const program = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, { mode: 0o755 }); };
  // Stands in for the AppImage, which cannot start here, only unpack itself.
  program(image, `#!/bin/sh
test "$1" = --appimage-extract || { echo "fusermount: mount failed: Operation not permitted" >&2; exit 127; }
mkdir -p squashfs-root/resources
for f in libffmpeg.so icudtl.dat v8_context_snapshot.bin resources/app.asar; do echo x > "squashfs-root/$f"; done
printf '#!/bin/sh\\nshift\\nexec "%s" "%s" "$@"\\n' "${process.execPath}" "${root}/bin/astwerk.mjs" > squashfs-root/astwerk
chmod +x squashfs-root/astwerk
`);
  // Stands in for Codex, which writes its settings itself.
  program(at(".local", "bin", "codex"), `#!${process.execPath}
const fs = require("node:fs"), [, , , action, ...rest] = process.argv, at = rest.indexOf("--"), [command, ...args] = rest.slice(at + 1), quoted = JSON.stringify;
fs.appendFileSync(process.env.CODEX_HOME + "/calls", action + " ");
const env = rest.slice(1, at).filter((each) => each !== "--env").map((each) => each.split("=")).map(([name, value]) => name + " = " + quoted(value) + "\\n").join("");
fs.writeFileSync(process.env.CODEX_HOME + "/config.toml", action === "remove" ? "" : "[mcp_servers.astwerk]\\ncommand = " + quoted(command) + "\\nargs = " + quoted(args) + "\\n[mcp_servers.astwerk.env]\\n" + env);
`);
  const db = openWorkspace(at("Daten")), serve = ["mcp", "--data", at("Daten")], env = { ASTWERK_ENV: "production", ELECTRON_RUN_AS_NODE: "1" }, script = path.join(root, "src/desktop/start.sh"), ids = ["chatgpt", "codex"];
  t.after(() => db.close());
  const astwerk = (more) => connector(db, { start: { command: image, args: [at("Daten", "verbindungen", "start.mjs"), "--no-sandbox", ...serve], env, ...more }, options: { home: own, env: {}, platform: "linux" }, open: async () => true, chatgpt: { available: () => true, open: async () => true } });
  const earlier = astwerk(), current = astwerk({ unpacked: [script, image, ...serve] }), copies = () => fs.readdirSync(shelf).filter((name) => name !== "lock");
  const card = (id) => { const { state, through } = current.state().apps.find((each) => each.id === id); return through ? [state, through] : [state]; };
  const plugin = at(".codex/plugins/astwerk/.mcp.json"), config = at(".codex/config.toml"), entries = () => [json(plugin).mcpServers.astwerk, codexSettings(fs.readFileSync(config)).entry].map(({ command, args }) => [command, ...args]);
  const everything = () => fs.readdirSync(own, { recursive: true }).filter((name) => /^\.(?:codex|agents|cache)\//.test(name) && fs.statSync(at(name)).isFile()).sort().map((name) => [name, fs.readFileSync(at(name), "utf8")]);

  await current.keepUp();
  assert.ok(!fs.existsSync(at(".cache")), "who uses neither of them gets no copy");
  for (const id of ids) await earlier.connect({ app: id, access: { write: false, projects: null } });
  assert.deepEqual(entries().map(([command]) => command), [image, image]);
  // What an earlier version wrote goes as well when somebody disconnects. Who does that while the copy is still being made ends with nothing.
  for (const wait of [false, true]) {
    const busy = wait && current.keepUp();
    for (const id of ids) await current.disconnect(id);
    await busy;
    assert.deepEqual([fs.existsSync(plugin), fs.readFileSync(config, "utf8"), current.state().grants], [false, "", []]);
    for (const id of ids) await earlier.connect({ app: id, access: { write: false, projects: null } });
    fs.rmSync(at(".cache"), { recursive: true, force: true });
  }
  const { grants } = current.state(), calls = () => fs.readFileSync(at(".codex/calls"), "utf8");
  assert.deepEqual(ids.map(card), [["anderer-stand", "codex"], ["anderer-stand"]]);
  fs.rmSync(at(".codex/calls"));
  // "Allow and don't ask me again" stands in the same entry. It is no reason to doubt it, and Codex drops it with every "add".
  const allowed = { add_items: "approve", update_item: "approve" }, allow = () => fs.appendFileSync(config, Object.entries(allowed).map(([name, mode]) => `\n[mcp_servers.astwerk.tools.${name}]\napproval_mode = "${mode}"\n`).join("")), tools = () => codexSettings(fs.readFileSync(config)).entry.tools;
  allow();
  await current.keepUp();
  assert.equal(calls(), "add ", "in one step, so that nothing is lost if Astwerk ends in between");
  assert.deepEqual(entries(), ids.map((id) => ["/bin/sh", script, image, ...serve, "--app", id]));
  assert.deepEqual(tools(), allowed);
  assert.deepEqual([current.state().grants, copies().length], [grants, 1], "nobody is asked again, and no chat has to wait for the copy");
  assert.ok(fs.readdirSync(at(".codex")).some((name) => name.startsWith("config.toml.vor-astwerk-")));
  const before = everything();
  await current.keepUp();
  assert.deepEqual(everything(), before, "after that there is nothing left to do");
  await current.connect({ app: "codex", access: { write: true, projects: null } });
  assert.deepEqual(tools(), allowed, "other rights in Astwerk change nothing about when Codex asks");

  // An entry in the settings of Codex goes before the plugin of ChatGPT. Then ChatGPT works through it, with what Codex may see.
  assert.deepEqual(ids.map(card), [["verbunden", "codex"], ["verbunden"]]);
  const chat = async (entry) => (await client(t, { ...entry, env: { ...env, ASTWERK_ENV: "test", HOME: own } }, "codex-mcp-client"))("list_projects");
  assert.deepEqual(await chat(codexSettings(fs.readFileSync(config)).entry), []);
  assert.deepEqual(current.state().grants.map(({ app: id, started }) => [id, !!started]), [["chatgpt", false], ["codex", true]]);
  await current.disconnect("codex");
  assert.deepEqual(ids.map(card), [["wartet"], ["fehlt"]]);
  assert.deepEqual(await chat(json(plugin).mcpServers.astwerk), []);
  assert.deepEqual(card("chatgpt"), ["verbunden"]);

  // An update brings another AppImage. Its copy is there before a chat asks for it.
  const [old] = copies();
  fs.utimesSync(image, new Date(), new Date(Date.now() - 3_600_000));
  await current.keepUp();
  assert.deepEqual([copies().length, copies().includes(old)], [1, false]);
  // What somebody changed by hand is left alone.
  await earlier.connect({ app: "codex", access: { write: false, projects: null } });
  const written = fs.readFileSync(config, "utf8"), mine = written.replace("[mcp_servers.astwerk.env]", "startup_timeout_sec = 60\n$&");
  fs.writeFileSync(config, mine);
  await current.keepUp();
  assert.equal(fs.readFileSync(config, "utf8"), mine);
  assert.deepEqual(ids.map(card), [["unlesbar", "codex"], ["unlesbar"]], "ChatGPT works through it all the same");
  // Quoting either key leaves the table unchanged. Only the name of the server matters.
  for (const header of ['["mcp_servers"."astwerk"]', '[mcp_servers."\\u0061stwerk"]']) {
    fs.writeFileSync(config, written.replace("[mcp_servers.astwerk]", header));
    assert.deepEqual(ids.map(card), [["anderer-stand", "codex"], ["anderer-stand"]]);
  }
  // An entry inside a larger setting cannot safely be replaced as a table.
  const start = '{ command = "/bin/true" }', spellings = [`[mcp_servers]\nother = ${start}\n\nastwerk = ${start}\n`, '[mcp_servers]\nastwerk.command = "/bin/true"\n', 'mcp_servers.astwerk.command = "/bin/true"\n', `model = "m"\n\nmcp_servers = { other = ${start} , "astwerk" = ${start} }\n`, 'mcp_servers = { other.command = "o", astwerk.command = "/bin/true" }\n', `mcp_servers = {\n  other = ${start},\n  astwerk = ${start},\n}\n`, 'notes = """\n[x] done\n"""\nmcp_servers.astwerk.command = "/bin/true"\n'];
  for (const text of spellings) { fs.writeFileSync(config, text); assert.deepEqual(ids.map(card), [["unlesbar", "codex"], ["unlesbar"]], text); }
  const others = ['[mcp_servers]\nmy-astwerk = { command = "astwerk" }\n[other]\nastwerk = 1\n', 'mcp_servers.other = { command = "astwerk" }\n', `mcp_servers = { other = { command = "o", env = { astwerk = "1" } } }\n`, '[mcp_servers]\nother.command = "o"\nother.env = {\n  astwerk = "1",\n}\n',
    ...["mcp_servers.astwerk.enabled = true", "mcp_servers = { astwerk = { enabled = true } }"].map((line) => `[plugins."astwerk@personal"]\n${line}\n`)];
  for (const text of others) { fs.writeFileSync(config, text); assert.deepEqual(card("codex"), ["fehlt"], text); }
  // Another Astwerk is another matter: what was allowed there is not allowed here.
  fs.writeFileSync(config, written.replaceAll(at("Daten"), at("Andere Daten")));
  allow();
  assert.deepEqual([tools(), card("codex")], [allowed, ["anderer-stand"]]);
  await current.connect({ app: "codex" });
  assert.deepEqual(tools(), {});
  await current.disconnect("codex");

  // Without room for the copy no app could start Astwerk. The person hears that at once, and nothing is allowed.
  if (process.getuid() === 0) return; // root writes anywhere
  fs.utimesSync(image, new Date(), new Date(Date.now() - 7_200_000));
  fs.chmodSync(shelf, 0o500);
  try { await assert.rejects(current.connect({ app: "codex", access: { write: true, projects: null } }), { status: 409, message: `Fehler beim Entpacken von Astwerk. Bitte Speicherplatz und Schreibrechte in ${shelf} prüfen.` }); }
  finally { fs.chmodSync(shelf, 0o700); }
  assert.deepEqual([card("codex"), current.state().grants.map(({ app: id }) => id)], [["fehlt"], ["chatgpt"]]);
});

test("an installed ChatGPT plugin with the old launcher can be refreshed without granting access again", { skip: process.platform !== "linux" }, async t => {
  const home = path.join(app.dir, "plugin update"), at = name => path.join(home, name), db = openWorkspace(at("Daten"));
  t.after(() => db.close());
  const image = at("Astwerk.AppImage"), script = at("start.sh"), serve = ["mcp", "--data", db.dir], plugin = at(".codex/plugins/astwerk");
  fs.writeFileSync(script, "exit 0\n");
  const apps = unpacked => connector(db, {
    start: { command: image, args: [at("start.mjs"), "--no-sandbox", ...serve], env: { ELECTRON_RUN_AS_NODE: "1", ASTWERK_ENV: "production" }, unpacked },
    options: { home, env: {} }, chatgpt: { available: () => true, open: async () => true },
  });
  const old = apps(), current = apps([script, image, ...serve]), card = () => current.state().apps.find(each => each.id === "chatgpt");
  const refresh = () => current.connect({ app: "chatgpt", way: "refresh" });
  await old.connect({ app: "chatgpt", access: { write: false, projects: null } });
  const version = json(path.join(plugin, ".codex-plugin/plugin.json")).version, cache = at(".codex/plugins/cache/personal/astwerk"), copy = path.join(cache, version);
  fs.cpSync(plugin, copy, { recursive: true });
  const config = at(".codex/config.toml"), settings = '[plugins."astwerk@personal"]\nenabled = true\n';
  fs.writeFileSync(config, settings);
  const { grants } = current.state();
  const migration = current.keepUp();
  assert.equal(card().preparing, true);
  await migration;
  assert.ok(!card().preparing);
  assert.equal(card().pluginCopy, "stale");
  assert.equal(card().canRefresh, false, "without a command only ChatGPT can update the copy");
  const cli = at(".local/bin/codex"), log = at("calls"), mode = at("mode");
  fs.mkdirSync(path.dirname(cli), { recursive: true });
  fs.writeFileSync(cli, `#!${process.execPath}
const fs = require("node:fs"), at = process.env.HOME, settings = process.env.CODEX_HOME, plugin = settings + "/plugins/astwerk";
const action = process.argv.slice(2).join(" "), mode = fs.readFileSync(at + "/mode", "utf8"), cache = settings + "/plugins/cache/personal/astwerk";
fs.appendFileSync(at + "/calls", action + "\\n");
if (action === "plugin list --marketplace personal --json") {
  if (mode === "change") fs.appendFileSync(settings + "/config.toml", "# changed");
  if (mode === "error") throw Error("private diagnostic");
  console.log(JSON.stringify({ installed: [{ pluginId: "astwerk@personal", version: fs.readdirSync(cache)[0], installed: true, enabled: mode !== "disabled",
    source: { source: "local", path: mode === "other" ? at : plugin } }] }));
} else if (action === "plugin add astwerk@personal --json") {
  if (mode !== "ignore") {
    const version = JSON.parse(fs.readFileSync(plugin + "/.codex-plugin/plugin.json")).version;
    fs.rmSync(cache, { recursive: true });
    fs.cpSync(plugin, cache + "/" + version, { recursive: true });
  }
  if (mode === "changed during add") fs.appendFileSync(settings + "/config.toml", "# concurrent");
  if (mode === "market changed") fs.appendFileSync(at + "/.agents/plugins/marketplace.json", " ");
  console.log(JSON.stringify({ pluginId: "astwerk@personal", version: JSON.parse(fs.readFileSync(plugin + "/.codex-plugin/plugin.json")).version }));
} else process.exit(1);
`, { mode: 0o755 });
  assert.equal(card().canRefresh, true);
  assert.equal(fs.existsSync(log), false, "looking at the card never starts a CLI");
  await assert.rejects(current.connect({ app: "chatgpt", way: "refresh", access: { write: true, projects: null } }), { status: 409 });
  fs.appendFileSync(config, '[mcp_servers.astwerk]\ncommand = "other"\n');
  assert.equal(card().through, "codex");
  assert.ok(!card().canRefresh);
  await assert.rejects(refresh(), { status: 409 });
  fs.writeFileSync(config, settings);
  fs.renameSync(cache, at("elsewhere"));
  fs.symlinkSync(at("elsewhere"), cache);
  assert.equal(card().pluginCopy, undefined);
  await assert.rejects(refresh(), { status: 409 });
  fs.unlinkSync(cache);
  fs.renameSync(at("elsewhere"), cache);
  fs.writeFileSync(path.join(plugin, "local"), "mine");
  await assert.rejects(refresh(), { status: 409 });
  fs.unlinkSync(path.join(plugin, "local"));
  const manifest = path.join(plugin, ".codex-plugin/plugin.json"), original = fs.readFileSync(manifest);
  fs.writeFileSync(manifest, JSON.stringify({ ...json(manifest), version: "1.0.0" }));
  assert.equal(card().pluginCopy, undefined);
  await assert.rejects(refresh(), { status: 409 });
  fs.writeFileSync(manifest, original);
  assert.equal(fs.existsSync(log), false);
  for (const attempt of ["error", "disabled", "other", "change", "ignore"]) {
    fs.writeFileSync(mode, attempt);
    fs.writeFileSync(log, "");
    await assert.rejects(refresh(), { status: 409, message: /^Öffne in ChatGPT Desktop Plugins/ });
    assert.equal(fs.readFileSync(log, "utf8").includes("plugin add"), attempt === "ignore");
    assert.equal(fs.readFileSync(config, "utf8"), settings + (attempt === "change" ? "# changed" : ""));
    fs.writeFileSync(config, settings);
    assert.deepEqual(current.state().grants, grants);
  }
  const market = at(".agents/plugins/marketplace.json"), previous = fs.readFileSync(market, "utf8"), kept = at("earlier");
  const backups = file => fs.readdirSync(path.dirname(file)).filter(name => name.startsWith(path.basename(file) + ".vor-astwerk-")).map(name => path.join(path.dirname(file), name));
  fs.cpSync(copy, kept, { recursive: true });
  for (const [attempt, file, before, extra] of [["changed during add", config, settings, "# concurrent"], ["market changed", market, previous, " "]]) {
    const saved = new Set(backups(file));
    fs.writeFileSync(mode, attempt);
    await assert.rejects(refresh(), { status: 409 });
    assert.equal(fs.readFileSync(file, "utf8"), before + extra, "a concurrent change stays");
    const backup = backups(file).find(name => !saved.has(name));
    assert.equal(fs.readFileSync(backup, "utf8"), before);
    assert.equal(fs.statSync(backup).mode & 0o777, 0o600);
    fs.writeFileSync(file, before);
    fs.rmSync(cache, { recursive: true });
    fs.cpSync(kept, copy, { recursive: true });
  }
  fs.writeFileSync(mode, "update");
  const pending = refresh();
  await assert.rejects(refresh(), { status: 409 });
  assert.deepEqual(await pending, { app: "chatgpt", refreshed: true });
  assert.deepEqual([card().pluginCopy, card().state], ["current", "wartet"], "only a real start proves the connection");
  assert.deepEqual(current.state().grants, grants);
  assert.equal(fs.readFileSync(config, "utf8"), settings);
  await assert.rejects(refresh(), { status: 409 });
  await current.disconnect("chatgpt");
  await assert.rejects(refresh(), { status: 409 });
  assert.deepEqual(current.state().grants, []);
});
