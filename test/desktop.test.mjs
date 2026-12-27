// The parts of the desktop app that need no window: the way from the page to the server, and how a new version takes its place.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { HOST, through } from "../src/desktop/bridge.mjs";
import { installerFor, listAmongApps, startAfter } from "../src/desktop/install.mjs";
import { openApp } from "../src/server/app.mjs";

const folder = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-desktop-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

test("the window reaches the server without a port", async (t) => {
  const { server, close } = openApp(folder(t), { host: HOST, start: { command: "x", args: [] } }), send = through(server);
  t.after(close);
  assert.equal(server.listening, false);
  const call = async (method, url, body) => { const answer = await send(new Request(`astwerk://${HOST}/api${url}`, { method, ...(body && { body: JSON.stringify(body), headers: { "Content-Type": "application/json", Origin: `astwerk://${HOST}` } }) })); return { status: answer.status, body: await answer.json() }; };
  const { body: project } = await call("POST", "/projects", { name: "Ohne Netz" });
  const made = await Promise.all(Array.from({ length: 20 }, (_, i) => call("POST", `/projects/${project.id}/items`, { title: `Eintrag ${i}`, kind: "note", parent: null })));
  assert.ok(made.every(({ status }) => status === 200));
  assert.equal((await call("GET", `/projects/${project.id}`)).body.items.length, 20);
  assert.equal((await call("GET", "/unbekannt")).status, 404);

  const bytes = Buffer.alloc(3_000_000, "x"), [entry] = await (await send(new Request(`astwerk://${HOST}/api/projects/${project.id}/files?name=gro%C3%9F.bin`, { method: "POST", body: bytes, duplex: "half" }))).json();
  assert.equal(entry.title, "groß");
  const file = await send(new Request(`astwerk://${HOST}/files/${entry.file}`));
  assert.equal(file.headers.get("content-disposition").startsWith("attachment"), true);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
  const style = await send(new Request(`astwerk://${HOST}/astwerk.svg`)), etag = style.headers.get("etag");
  assert.equal(style.status, 200);
  assert.equal((await send(new Request(`astwerk://${HOST}/astwerk.svg`, { headers: { "If-None-Match": etag } }))).status, 304);
});

test("Linux: the file is replaced in one step and keeps its path", { skip: process.platform === "win32" }, async (t) => {
  const dir = folder(t), target = path.join(dir, "Astwerk.AppImage"), next = path.join(dir, "neu"), left = [];
  fs.writeFileSync(target, "alt", { mode: 0o755 });
  fs.writeFileSync(next, "neu", { mode: 0o600 });
  const APPDIR = folder(t), program = path.join(fs.realpathSync(APPDIR), "astwerk");
  const install = installerFor({ packaged: true, platform: "linux", env: { APPIMAGE: target, APPDIR }, program, leave: (options) => left.push(options) });
  await assert.rejects(install.run(next, { check: async () => { throw new Error("falsch"); }, restart: true }), /falsch/);
  assert.equal(fs.readFileSync(target, "utf8"), "alt");
  assert.deepEqual([fs.readdirSync(dir).sort(), left], [["Astwerk.AppImage", "neu"], []]);
  await install.run(next, { check: async () => {}, restart: false });
  assert.deepEqual([fs.readFileSync(target, "utf8"), fs.statSync(target).mode & 0o777, left], ["neu", 0o755, []]);
  await install.run(next, { check: async () => {}, restart: true });
  assert.deepEqual(left, [target]);
  // The terminal of an editor that is an AppImage hands on its variables. An unpacked Astwerk started there must not replace the editor.
  const editor = { APPIMAGE: path.join(dir, "Editor.AppImage"), APPDIR: folder(t) };
  for (const other of [{ packaged: false }, { env: {} }, { env: { APPIMAGE: "relativ", APPDIR } }, { env: { APPIMAGE: "/usr/nirgends/Astwerk", APPDIR } }, { env: { APPIMAGE: target } }, { env: { APPIMAGE: target, APPDIR: path.join(dir, "gone") } }, { env: editor }, { program: `${program}-other/astwerk`, env: { APPIMAGE: target, APPDIR: program } }])
    assert.equal(installerFor({ packaged: true, platform: "linux", env: { APPIMAGE: target, APPDIR }, program, ...other }), null, JSON.stringify(other));
});

test("Linux: Astwerk puts itself among the apps, and leaves the entries of others alone [B172]", { skip: process.platform === "win32" }, (t) => {
  const share = folder(t), home = path.join(share, 'Meine "Apps" & 100% $HOME `x` \\ y'), image = path.join(home, "Astwerk.AppImage"), symbol = path.resolve(import.meta.dirname, "../src/web/icon-512.png");
  const file = path.join(share, "applications", "astwerk.desktop"), text = () => fs.readFileSync(file, "utf8"), list = (each = image) => listAmongApps(each, symbol, share);
  /** As the specification reads it: first the value, then the quotes of the command and its placeholders. */
  const read = (key) => new RegExp(`^${key}=(.*)$`, "m").exec(text())[1].replaceAll("\\\\", "\\"), program = () => /^"(.*)"$/.exec(read("Exec"))[1].replace(/\\(["`$\\])/g, "$1").replaceAll("%%", "%");
  fs.mkdirSync(home);
  fs.writeFileSync(image, "");
  list();
  assert.deepEqual([program(), read("TryExec"), read("Name")], [image, image, "Astwerk"]);
  assert.deepEqual(fs.readFileSync(read("Icon")), fs.readFileSync(symbol));
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["astwerk.desktop"]);

  // Menu editors hide an entry this way, and it stays hidden.
  const hidden = `${text()}Hidden=true\n`;
  fs.writeFileSync(file, hidden);
  list();
  assert.equal(text(), hidden);
  // A second copy changes nothing as long as the first is there. Once that has moved, the entry follows, unless it is hidden.
  const moved = path.join(share, "Astwerk.AppImage");
  fs.writeFileSync(moved, "");
  list(moved);
  assert.equal(program(), image);
  fs.rmSync(image);
  for (const key of ["Hidden", "NoDisplay"]) {
    const off = `${text().replace(/(?:Hidden|NoDisplay)=true\n/, "")}${key}=true\n`;
    fs.writeFileSync(file, off);
    list(moved);
    assert.equal(text(), off);
  }
  fs.writeFileSync(file, text().replace("NoDisplay=true\n", ""));
  // The symbol is never written through a link to another file, and nothing half stays behind where the disk is full.
  const picture = read("Icon"), mine = path.join(share, "mine.png"), { writeFileSync } = fs;
  fs.rmSync(picture);
  fs.writeFileSync(mine, "mine");
  fs.symlinkSync(mine, picture);
  const full = t.mock.method(fs, "writeFileSync", (place, content, ...rest) => { writeFileSync(place, String(content).slice(0, 5), ...rest); throw Object.assign(new Error("full"), { code: "ENOSPC" }); });
  assert.throws(() => list(moved), /full/);
  full.mock.restore();
  assert.deepEqual([program(), fs.readdirSync(path.dirname(file)), fs.readdirSync(path.dirname(picture))], [image, ["astwerk.desktop"], ["astwerk.png"]]);
  list(moved);
  assert.deepEqual([program(), read("TryExec")], [moved, moved]);
  assert.deepEqual([fs.readFileSync(mine, "utf8"), fs.readFileSync(picture)], ["mine", fs.readFileSync(symbol)]);

  const foreign = "[Desktop Entry]\nName=Astwerk\nExec=/opt/astwerk\nTryExec=/opt/astwerk\n";
  fs.writeFileSync(file, foreign);
  list();
  assert.equal(text(), foreign, "an entry that Astwerk did not write");
  fs.rmSync(file);
  // What is no file keeps nobody waiting.
  assert.equal(spawnSync("mkfifo", [path.join(share, "applications", "pipe.desktop")]).status, 0);
  fs.writeFileSync(path.join(share, "applications", "appimagekit_1-Astwerk.desktop"), `[Desktop Entry]\nTryExec=${moved}\n`);
  list(moved);
  assert.equal(fs.existsSync(file), false, "a program that looks after AppImages has listed this one already");
});

test("the new version starts only after the old one has ended", { skip: process.platform === "win32" }, async (t) => {
  const out = path.join(folder(t), "log"), old = spawn("sleep", ["0.4"]), ended = once(old, "exit").then(() => performance.now()), read = () => (fs.existsSync(out) ? fs.readFileSync(out, "utf8") : "");
  startAfter(old.pid, "/bin/sh", ["-c", 'echo "$1" > "$0"', out, "mit Leerzeichen; und $Zeichen"]);
  await new Promise((done) => setTimeout(done, 200));
  assert.equal(read(), "");
  await ended;
  for (let i = 0; i < 40 && !read(); i++) await new Promise((done) => setTimeout(done, 50));
  assert.equal(read(), "mit Leerzeichen; und $Zeichen\n");
});

test("Windows (simulated): the installer runs silently and starts Astwerk again only if asked to", async (t) => {
  const dir = folder(t), program = path.join(dir, "Astwerk.exe"), left = [];
  assert.equal(installerFor({ packaged: true, platform: "win32", program }), null, "a portable copy cannot replace itself");
  fs.writeFileSync(path.join(dir, "Uninstall Astwerk.exe"), "");
  assert.equal(installerFor({ packaged: true, platform: "win32", program }).kind, "exe");
  const { setup } = await import("../src/desktop/install.mjs"), runs = [];
  const install = setup(() => left.push(1), (file, args) => { runs.push([file, args]); const child = Object.assign(new EventEmitter(), { unref() {} }); setImmediate(() => child.emit("spawn")); return child; });
  await install.run("neu.exe", { restart: true });
  await install.run("neu.exe", { restart: false });
  assert.deepEqual(runs, [["neu.exe", ["--updated", "/S", "--force-run"]], ["neu.exe", ["--updated", "/S"]]]);
  assert.equal(left.length, 1);
  await assert.rejects(setup(() => left.push(1), () => { const child = new EventEmitter(); setImmediate(() => child.emit("error", new Error("EACCES"))); return child; }).run("neu.exe", { restart: true }), /EACCES/);
  assert.equal(left.length, 1);
});

test("macOS (simulated): Squirrel gets the checked package from this process", async (t) => {
  const dir = folder(t), file = path.join(dir, "neu.zip"), native = new EventEmitter();
  fs.writeFileSync(file, "zip");
  let feed, fetched, quits = 0;
  Object.assign(native, { setFeedURL: ({ url }) => { feed = url; }, quitAndInstall: () => { quits++; }, async checkForUpdates() {
    assert.equal((await fetch(new URL("/", feed))).status, 404);
    const { url } = await (await fetch(feed)).json();
    fetched = await (await fetch(url)).text();
    native.emit(fetched === "zip" ? "update-downloaded" : "error", new Error("Signatur passt nicht"));
  } });
  const install = installerFor({ packaged: true, platform: "darwin", program: "/Applications/Astwerk.app/Contents/MacOS/Astwerk", native });
  await install.run(file, { restart: false });
  assert.deepEqual([fetched, quits], ["zip", 0]);
  await assert.rejects(fetch(feed), "the address is gone afterwards");
  fs.writeFileSync(file, "anders");
  await assert.rejects(install.run(file, { restart: true }), /Signatur/);
  assert.deepEqual([native.listenerCount("error"), native.listenerCount("update-downloaded")], [0, 0]);
  for (const program of ["/Volumes/Astwerk/Astwerk.app/Contents/MacOS/Astwerk", "/private/var/folders/x/AppTranslocation/1/d/Astwerk.app/Contents/MacOS/Astwerk"]) assert.equal(installerFor({ packaged: true, platform: "darwin", program, native }), null);
});

// The clock of Windows is too coarse to tell two writes in a row apart, and no AppImage runs there.
test("N10: simulated AppImage replacement does not use a preexisting stage or discard later edits", { skip: process.platform === "win32" }, async t => {
  const dir = folder(t), target = path.join(dir, "Astwerk.AppImage"), next = path.join(dir, "download"), own = path.join(dir, "notes");
  fs.writeFileSync(target, "alt", { mode: 0o755 });
  fs.writeFileSync(next, "neu");
  fs.writeFileSync(own, "keep");
  fs.symlinkSync(own, target + ".neu");
  const APPDIR = folder(t), install = installerFor({ packaged: true, platform: "linux", env: { APPIMAGE: target, APPDIR }, program: path.join(fs.realpathSync(APPDIR), "astwerk") });
  await install.run(next, { check: async () => {}, restart: false });
  assert.equal(fs.readFileSync(own, "utf8"), "keep");
  assert.equal(fs.readFileSync(target, "utf8"), "neu");
  const check = async () => fs.writeFileSync(target, "changed");
  await assert.rejects(install.run(next, { check, restart: false }));
  assert.equal(fs.readFileSync(target, "utf8"), "changed");
});
