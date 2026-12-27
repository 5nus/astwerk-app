// The package for macOS on a real Mac: the image, its signature, what the system says about it, the first start as after a click
// in the Finder, a project, the AI programs, closing and starting again. Every check runs, so that one round tells everything.
// node tools/mac-check.mjs PACKAGE.dmg PICTURES, as the workflow “Packages” calls it. It works in /Applications and in the home folder, so only where nobody lives.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright-core";
import { VERSION } from "../src/server/version.mjs";
import { pdf } from "../test/files.mjs";

assert.ok(process.platform === "darwin" && process.env.CI, "Nur auf einem Mac, den niemand benutzt");
const [image, pictures] = process.argv.slice(2).map((each) => path.resolve(each));
const APP = "/Applications/Astwerk.app", PROGRAM = `${APP}/Contents/MacOS/Astwerk`, PORT = 9222;
const home = os.homedir(), data = path.join(home, "Library/Application Support/Astwerk Desktop");
fs.mkdirSync(pictures, { recursive: true });

let failed = 0;
async function check(name, run) {
  const began = performance.now();
  let line;
  try { line = `OK      ${name}${((said) => (said ? ` · ${said}` : ""))(await run())}`; }
  catch (error) { failed++; line = `FEHLER  ${name} · ${error.message}`; }
  console.log(`${line} (${((performance.now() - began) / 1000).toFixed(1)} s)`);
}
/** What a command said, both ways. With `code` it has to end like that. */
function say(command, args, code, env = process.env) {
  const { status, stdout, stderr, error } = spawnSync(command, args, { encoding: "utf8", timeout: 90_000, env });
  const text = `${stdout ?? ""}${stderr ?? ""}`.trim();
  if (error) throw error;
  if (code !== undefined) assert.equal(status, code, `${command} ${args.join(" ")}: ${text}`);
  return text;
}
const picture = (name) => say("screencapture", ["-x", path.join(pictures, `${name}.png`)]);
const running = () => say("pgrep", ["-f", PROGRAM]) !== "";
const until = async (what, test, limit = 30_000) => {
  for (const end = Date.now() + limit; ; await wait(300)) {
    const found = await test();
    if (found) return found;
    assert.ok(Date.now() < end, `${what} blieb aus`);
  }
};
/** What a browser notes on everything it saves. */
const mark = (file) => say("xattr", ["-r", "-w", "com.apple.quarantine", `0081;${Math.floor(Date.now() / 1000).toString(16)};Safari;${randomUUID()}`, file], 0);
/** The way of the Finder, which knows few folders. `open` would hand on the PATH of this terminal. */
const { username } = os.userInfo(), FINDER = { HOME: home, USER: username, LOGNAME: username, TMPDIR: process.env.TMPDIR, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };
const open = () => say("open", ["-a", APP, "--args", `--remote-debugging-port=${PORT}`], 0, FINDER);
/** Presses „Done“, never „Move to Trash“, which is what Return would do. */
const PRESS_DONE = `tell application "System Events"
  repeat with each in (every process)
    try
      repeat with one in (windows of each)
        if exists button "Done" of one then
          click button "Done" of one
          return name of each
        end if
      end repeat
    end try
  end repeat
  key code 53
  return "Escape"
end tell`;
let view;
const page = () => until("Das Fenster", async () => {
  try {
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 3000 });
    const found = browser.contexts().flatMap((each) => each.pages()).find((each) => each.url().startsWith("astwerk:"));
    if (!found) return void await browser.close();
    await found.waitForLoadState("domcontentloaded");
    return Object.assign(found, { browser });
  } catch { return null; }
});
async function api(method, url, body) {
  const [status, value] = await view.evaluate(async ([method, url, body]) => {
    const answer = await fetch(`/api${url}`, { method, ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
    return [answer.status, await answer.json()];
  }, [method, url, body]);
  assert.equal(status, 200, `${method} ${url}: ${status} ${value?.error ?? ""}`);
  return value;
}

console.log(`${say("sw_vers", ["-productVersion"])} ${process.arch}, ${path.basename(image)}`);
/** Opens the image like a click. The system looks through what a browser has saved, and asks whether to go on if it finds a fault. */
const attach = (...flags) => spawnSync("hdiutil", ["attach", "-nobrowse", ...flags, image], { encoding: "utf8", input: "", timeout: 90_000 });
let folder;
await check("Das System öffnet das Abbild ohne Rückfrage", () => {
  mark(image);
  const { status, stdout, stderr } = attach();
  folder = /\/Volumes\/.*$/m.exec(status ? attach("-noautofsck").stdout : stdout)?.[0];
  assert.equal(status, 0, `${stdout}${stderr}`.trim().split("\n").slice(-2).join(" "));
});
await check("In „Programme“ ziehen", () => {
  assert.deepEqual(fs.readdirSync(folder).filter((name) => !name.startsWith(".")).sort(), ["Applications", "Astwerk.app"]);
  assert.equal(fs.readlinkSync(path.join(folder, "Applications")), "/Applications");
  say("open", [folder]); say("sleep", ["3"]); picture("1-abbild");
  fs.rmSync(APP, { recursive: true, force: true });
  say("ditto", [path.join(folder, "Astwerk.app"), APP], 0);
  say("hdiutil", ["detach", folder], 0);
  mark(APP);
});
await check("Unterschrift unversehrt", () => { say("codesign", ["--verify", "--deep", "--strict", "--verbose=2", APP], 0); return say("codesign", ["-d", "--verbose=2", APP]).match(/^(Signature|Runtime Version|Format).*$/gm)?.join(", "); });
await check("Prozessor", () => { const archs = say("lipo", ["-archs", PROGRAM], 0); assert.equal(archs, { x64: "x86_64" }[process.arch] ?? process.arch); return archs; });
say("xattr", ["-r", "-d", "com.apple.quarantine", APP]); // what „Dennoch öffnen“ comes to
await check("Erster Start", async () => {
  open(); view = await page(); await wait(2500); picture("4-erster-start");
  assert.equal((await api("GET", "/info")).version, VERSION);
  assert.ok(fs.existsSync(path.join(data, "astwerk.db")), `kein Datenbestand in ${data}`);
  return say("ps", ["-axo", "command"]).split("\n").filter((line) => line.startsWith(APP)).length + " Prozesse";
});
if (!view) { console.log(say("bash", ["-c", `"${PROGRAM}" --enable-logging=stderr 2>&1 & sleep 8; kill $!`])); process.exit(1); }

let project, document;
await check("Projekt, Notiz, PDF-Vorschau und Suche", async () => {
  project = await api("POST", "/projects", { name: "Größe & Grüße" });
  await api("POST", `/projects/${project.id}/items`, { title: "Notiz auf dem Mac", kind: "note", parent: null });
  [document] = await view.evaluate(async ([id, bytes]) => (await fetch(`/api/projects/${id}/files?name=${encodeURIComponent("Übersicht März.pdf")}`, { method: "POST", headers: { "Content-Type": "application/pdf" }, body: Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0)) })).json(), [project.id, pdf(["Reading on a Mac", "Second page"]).toString("base64")]);
  const look = await view.evaluate(async (id) => { const answer = await fetch(`/api/items/${id}/preview?page=1&width=420`); return [answer.status, answer.headers.get("content-type"), (await answer.arrayBuffer()).byteLength]; }, document.id);
  assert.deepEqual(look.slice(0, 2), [200, "image/webp"]);
  await view.goto(`astwerk://app/#/p/${project.id}`).catch(() => {}); await wait(2500); picture("5-projekt");
  return `Vorschau ${look[2]} Bytes`;
});
await check("Sicherung", async () => { await api("POST", "/backups/create", {}); });

const access = () => ({ projects: [project.id], write: true, history: false });
for (const id of ["claude-code", "codex", "cursor", "claude-desktop", "chatgpt"]) {
  await check(`KI verbinden: ${id}`, async () => {
    const { installed, state } = (await api("GET", "/connect")).apps.find((each) => each.id === id);
    if (id === "cursor") { fs.mkdirSync(path.join(home, ".cursor"), { recursive: true }); fs.writeFileSync(path.join(home, ".cursor/mcp.json"), '{"mcpServers":{"andere":{"command":"a","args":[]}}}'); }
    await api("POST", "/connect/app", { app: id, access: access() });
    const answer = await api("POST", "/connect/test", { app: id });
    assert.ok(answer.ok, JSON.stringify(answer));
    return `installiert ${installed}, vorher ${state}, ${answer.tools} Werkzeuge in ${answer.ms} ms`;
  });
}
await check("Antwort über stdio, während die App offen ist", async () => {
  const { command, args, env } = JSON.parse(fs.readFileSync(path.join(home, ".cursor/mcp.json"), "utf8")).mcpServers.astwerk;
  const child = spawn(command, args, { env: { HOME: home, PATH: "/usr/bin:/bin", ...env }, stdio: ["pipe", "pipe", "inherit"] });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "probe", version: "1" } } })}\n`);
  const late = setTimeout(() => child.kill(), 20_000);
  let first; for await (first of createInterface({ input: child.stdout })) break;
  clearTimeout(late); child.kill();
  assert.equal(JSON.parse(first ?? "{}").result?.serverInfo?.name, "astwerk");
});
for (const id of ["claude-code", "codex", "cursor"]) {
  await check(`KI trennen: ${id}`, async () => {
    const { revision } = (await api("GET", "/connect")).grants.find((grant) => grant.app === id) ?? assert.fail("keine Freigabe da");
    await api("DELETE", `/connect/grants/${id}?expected_grant=${revision}`);
    if (id === "cursor") assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(home, ".cursor/mcp.json"), "utf8")).mcpServers), ["andere"]);
  });
}
await check("Seite „Deine KI“", async () => { await view.goto("astwerk://app/#/integrations").catch(() => {}); await wait(1500); picture("6-ki"); });

await check("Fenster schließen, Astwerk bleibt im Dock und öffnet es wieder", async () => {
  await view.close(); await wait(1500);
  assert.ok(running(), "Astwerk endete mit dem Fenster");
  say("open", ["-a", APP], 0); view = await page();
  assert.deepEqual((await api("GET", "/projects")).map(({ name }) => name), [project.name]);
});
await check("Beenden", async () => {
  await view.browser.close();
  const said = spawnSync("osascript", ["-e", 'tell application "Astwerk" to quit'], { encoding: "utf8", timeout: 15_000 });
  if (said.status !== 0) say("pkill", ["-TERM", "-f", PROGRAM]);
  await until("Das Ende", () => !running(), 15_000);
  return said.status === 0 ? "über das Menü" : `über ein Signal, ${said.stderr.trim()}`;
});
await check("Zweiter Start", async () => {
  open(); view = await page();
  assert.deepEqual((await api("GET", "/projects")).map(({ name }) => name), [project.name]);
  assert.equal(await view.evaluate(async (id) => (await fetch(`/api/items/${id}/preview?page=2&width=320`)).status, document.id), 200);
  await wait(1500); picture("7-zweiter-start"); await view.browser.close();
});
// Last, because the warning stays until somebody answers it, and nothing starts meanwhile.
await check("Gatekeeper hält die App auf, ohne sie beschädigt zu nennen", async () => {
  say("pkill", ["-f", PROGRAM]); await wait(2000); mark(APP);
  if (/disabled/.test(say("spctl", ["--status"]))) say("sudo", ["spctl", "--global-enable"]);
  const verdict = say("spctl", ["--assess", "--type", "execute", "-vv", APP]);
  const asking = spawn("open", [APP], { stdio: "ignore" }); // waits for an answer
  await wait(6000); picture("8-gatekeeper");
  const started = running(), pressed = say("osascript", ["-e", PRESS_DONE]);
  await wait(1500); asking.kill();
  say("open", ["x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Security"]); await wait(5000); picture("9-einstellungen");
  assert.match(verdict, /rejected/); assert.doesNotMatch(verdict, /invalid|modified|damaged/); assert.ok(!started, "Astwerk lief trotz der Warnung an");
  return `${verdict.replaceAll("\n", "; ")}; beantwortet: ${pressed}`;
});
await check("Kein Absturzbericht", async () => {
  say("pkill", ["-f", PROGRAM]); await wait(2000);
  const folder = path.join(home, "Library/Logs/DiagnosticReports"), reports = fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => /astwerk/i.test(name)) : [];
  for (const name of reports) fs.copyFileSync(path.join(folder, name), path.join(pictures, name));
  assert.deepEqual(reports, []);
});
console.log(failed ? `${failed} Prüfungen gescheitert` : "Alles bestanden");
process.exit(failed ? 1 : 0);
