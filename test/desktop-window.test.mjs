// Exercise the main module with an isolated window and no native GUI or services.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { through } from "../src/desktop/bridge.mjs";
import { openApp } from "../src/server/app.mjs";

const noop = () => {};
function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-test-shell-"));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  return root;
}

async function start(t, prepare = noop, language = "de", problem = null) {
  const root = temp(t), user = path.join(root, "profile"), desktop = path.join(root, "desktop");
  const electron = path.join(root, "node_modules", "electron"), server = path.join(root, "server");
  const dir = path.join(user, "fenster"), file = path.join(dir, "lage.json");
  for (const folder of [dir, desktop, electron, server]) fs.mkdirSync(folder, { recursive: true });
  for (const source of fs.readdirSync("src/desktop").filter(name => /\.(?:mjs|sh)$/.test(name))) fs.copyFileSync(path.join("src/desktop", source), path.join(desktop, source));
  fs.cpSync("src/shared", path.join(root, "shared"), { recursive: true });
  for (const name of ["open.mjs", "rename.mjs"]) fs.copyFileSync(path.join("src/server", name), path.join(server, name));
  fs.writeFileSync(path.join(electron, "package.json"), JSON.stringify({ type: "module", main: "index.js" }));
  fs.writeFileSync(path.join(electron, "index.js"), "export const { app, BrowserWindow, Menu, dialog, autoUpdater, nativeTheme, powerMonitor, protocol, session, shell } = globalThis.testShell;");
  fs.writeFileSync(path.join(server, "app.mjs"), `
    const { app, opened, problem, user } = globalThis.testShell;
    export const dataFolder = () => user;
    export function folderProblem() { try { app.check?.(); return problem; } catch (error) { return error; } }
    export function openApp(_, options) { app.start = options.start; opened.push(options); return {}; }
  `);
  fs.writeFileSync(path.join(server, "connections.mjs"), "export const writeConnectionFile = ({dir}, name) => dir + '/' + name;");
  fs.writeFileSync(path.join(server, "backups-api.mjs"), "export const backupKeeper = null;");
  fs.writeFileSync(path.join(server, "database.mjs"), "export const platformFolder = () => globalThis.testShell.user;");
  const paths = [], languages = [], prompts = [], responses = [], errors = [], opened = [];
  let left;
  const ended = new Promise((done) => { left = done; });
  const switches = { "disable-features": "FromTheCommandLine" };
  const app = Object.assign(new EventEmitter(), {
    commandLine: { getSwitchValue: (name) => switches[name] ?? "", appendSwitch: (name, value) => { switches[name] = value; } }, getLocale: () => language, getVersion: () => "1.2.3", setPath: (...args) => paths.push(args), requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(), getAppPath: () => root, exit: problem ? left : assert.fail, quit: () => left("quit"),
  });
  const session = { webRequest: { onBeforeRequest: noop, onBeforeSendHeaders: noop }, setPermissionRequestHandler: noop, setSpellCheckerLanguages: (list) => languages.push(list) };
  let own;
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: noop });
      app.emit("web-contents-created", {}, this.webContents);
      own = this;
    }
    loadURL(url) { this.url = url; this.loads = (this.loads ?? 0) + 1; }
    maximize() { this.maximized = true; }
    isMaximized() { return !!this.maximized; }
    getNormalBounds() { return { width: 900, height: 550, x: -250, y: 1 }; }
    isDestroyed() { return !!this.destroyed; }
    destroy() { this.destroyed = true; }
  }
  const dialog = {
    showErrorBox: (...args) => errors.push(args),
    showMessageBox: async (window, options) => { prompts.push({ window, options }); return { response: responses.shift() }; },
    showMessageBoxSync: (window, options) => {
      prompts.push({ window, options });
      const result = responses.shift();
      if (result instanceof Error) throw result;
      return result;
    },
  };
  prepare({ root, dir, file, app });
  // The app listens to what this process reports; the next test starts without it.
  const print = console.error, events = ["uncaughtExceptionMonitor", "unhandledRejection"], watching = events.flatMap((name) => process.listeners(name));
  const added = (name) => process.listeners(name).filter((listener) => !watching.includes(listener));
  t.after(() => {
    console.error = print;
    for (const name of events) for (const listener of added(name)) process.off(name, listener);
  });
  globalThis.testShell = { user, opened, problem, app, BrowserWindow, dialog, autoUpdater: {}, nativeTheme: {}, shell: {}, powerMonitor: new EventEmitter(),
    Menu: { setApplicationMenu: noop, buildFromTemplate: noop }, protocol: { handle: noop, registerSchemesAsPrivileged: noop },
    session: { defaultSession: session, fromPartition: () => session } };
  try { await import(pathToFileURL(path.join(desktop, "main.mjs"))); }
  finally { delete globalThis.testShell; }
  if (problem) return { ended, errors, opened, own, paths, user };
  if (app.check) return { app, errors, own };
  assert.deepEqual(errors, []);
  assert.equal(own.url, "astwerk://app/");
  assert.deepEqual(paths, [["userData", dir]]);
  return { app, own, prompts, responses, dir, file, root, opened, ended, session, languages, switches, added, command: app.start };
}

// A mock quit does not terminate the test process. Release the pinned
// profile after simulating the browser's final writes.
function profilePath(t, pathName) {
  const resolved = fs.realpathSync.native(pathName);
  if (pathName.startsWith(`/proc/${process.pid}/fd/`)) t.after(() => fs.closeSync(Number(path.basename(pathName))));
  return resolved;
}

test("Linux: on a drive without symbolic links the window has its profile on this computer, and a second start is still one", { skip: process.platform !== "linux" }, async t => {
  for (const [kind, opens, profiles] of [["no links", true, 2], ["no links, second start", false, 2], ["second start", false, 1]]) {
    const paths = [];
    let config;
    const { own, errors } = await start(t, ({ app, dir, root }) => {
      config = path.join(root, "config");
      if (kind === "second start") fs.symlinkSync("computer-1", path.join(dir, "SingletonLock"));
      Object.assign(app, { check: noop, getPath: () => config, setPath: (_, value) => paths.push(value), requestSingleInstanceLock: () => opens && paths.length > 1 });
    });
    assert.deepEqual([!!own, paths.length, errors], [opens, profiles, []], kind);
    if (profiles > 1) assert.ok(path.dirname(paths[1]) === path.join(config, "astwerk-desktop") && fs.statSync(paths[1]).isDirectory());
  }
});

test("P09/P12: a rejected workspace gets no Chromium profile, launcher or board", async t => {
  const paths = [], failure = "Fehler vor dem Start";
  const { app, errors, own } = await start(t, ({ app, dir }) => {
    app.check = () => { throw new Error(failure); };
    app.setPath = (name, value) => {
      assert.equal(name, "userData");
      assert.notEqual(value, dir);
      paths.push(profilePath(t, value));
    };
    app.requestSingleInstanceLock = () => {
      assert.equal(paths.length, 1);
      fs.writeFileSync(path.join(paths[0], "cache"), "scratch");
      return true;
    };
    app.exit = code => { assert.equal(code, 1); app.emit("quit"); };
  });
  assert.deepEqual(errors.map(([title, text]) => [title, text.split("\n")[0]]), [["Astwerk konnte nicht starten", failure]]);
  assert.equal(own, undefined);
  assert.equal(app.start, undefined);
  assert.equal(fs.existsSync(paths[0]), false);
});

test("P09/P12: a final Chromium write cannot recreate a cleaned profile", { skip: process.platform !== "linux" }, async t => {
  let scratch, profile;
  await start(t, ({ app }) => {
    app.check = () => { throw new Error("Datenbank defekt"); };
    app.setPath = (_, value) => {
      profile = value;
      scratch = profilePath(t, value);
      t.after(() => fs.rmSync(scratch, { force: true, recursive: true }));
    };
    app.exit = () => app.emit("quit");
  });
  assert.equal(fs.existsSync(scratch), false);
  if (!fs.existsSync(profile)) fs.mkdirSync(profile);
  assert.throws(() => fs.writeFileSync(path.join(profile, "Preferences"), "{}"), { code: "ENOENT" });
  assert.equal(fs.existsSync(scratch), false);
});

test("P09/P12: recovery cleanup keeps a substituted directory", async t => {
  let scratch, profile;
  await start(t, ({ app }) => {
    app.check = () => { throw new Error("Datenbank defekt"); };
    app.setPath = (_, value) => { profile = value; scratch = profilePath(t, value); };
    app.requestSingleInstanceLock = () => {
      fs.renameSync(scratch, scratch + "-moved");
      fs.mkdirSync(scratch);
      fs.writeFileSync(path.join(scratch, "keep"), "unchanged");
      t.after(() => {
        for (const dir of [scratch, scratch + "-moved"]) fs.rmSync(dir, { force: true, recursive: true });
      });
      if (process.platform === "linux") fs.writeFileSync(path.join(profile, "cache"), "scratch");
      return true;
    };
    app.exit = () => app.emit("quit");
  });
  assert.equal(fs.readFileSync(path.join(scratch, "keep"), "utf8"), "unchanged");
  assert.deepEqual(fs.readdirSync(scratch), ["keep"]);
});

for (const mode of ["private", "shared", "workspace", "symlink"]) test("P09/P12: failed temporary profile with a " + mode + " runtime directory",
  { skip: process.platform !== "linux" }, async t => {
    const saved = { TMPDIR: process.env.TMPDIR, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR };
    const runtime = temp(t), paths = [];
    if (mode === "shared") fs.chmodSync(runtime, 0o755);
    let locked = false;
    try {
      const { app, own, errors } = await start(t, ({ app, dir }) => {
        process.env.TMPDIR = path.join(runtime, "missing");
        process.env.XDG_RUNTIME_DIR = mode === "workspace" ? dir : runtime;
        if (mode === "workspace") fs.chmodSync(dir, 0o700);
        if (mode === "symlink") {
          process.env.XDG_RUNTIME_DIR = path.join(dir, "runtime");
          fs.symlinkSync(runtime, process.env.XDG_RUNTIME_DIR);
        }
        app.check = () => { throw new Error("Datenbank defekt"); };
        app.setPath = (key, value) => { if (key === "userData") paths.push(profilePath(t, value)); };
        app.requestSingleInstanceLock = () => { locked = true; return true; };
        app.exit = code => { assert.equal(code, 1); app.emit("quit"); };
      });
      assert.equal(own, undefined);
      assert.equal(app.start, undefined);
      assert.equal(locked, mode === "private");
      if (mode === "private") {
        assert.equal(path.dirname(paths[0]), runtime);
        assert.deepEqual(errors.map(([title, text]) => [title, text.split("\n")[0]]), [["Astwerk konnte nicht starten", "Datenbank defekt"]]);
      } else {
        assert.deepEqual(paths, []);
        assert.match(errors[0][1], /temporären Ordner/);
      }
      assert.deepEqual(fs.readdirSync(runtime), []);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

test("R08: an extracted AppImage starts MCP privately without mixing extraction output into the protocol", { skip: process.platform !== "linux" }, async t => {
  const image = path.join(temp(t), "Astwerk '$(echo ignore)' Paket.AppImage");
  fs.writeFileSync(image, `#!/bin/sh
echo "AppImage: extracting"
test "$1" = --appimage-extract || exit 2
mkdir -p squashfs-root/resources
test "$FAIL" != yes || exit 3
for f in resources/app.asar icudtl.dat v8_context_snapshot.bin; do echo extracted > "squashfs-root/$f"; done
if test "$FAIL" = partial; then : > squashfs-root/v8_context_snapshot.bin; fi
cat > squashfs-root/astwerk <<'SCRIPT'
#!/bin/sh
test "$ELECTRON_RUN_AS_NODE" = 1 && test "$ASTWERK_ENV" = production || exit 4
case "$1" in */resources/app.asar/bin/astwerk.mjs) shift;; *) exit 5;; esac
printf '%s\\n' "$@"
cat
SCRIPT
chmod +x squashfs-root/astwerk
`, { mode: 0o700 });
  const old = { ...process.env }, packaged = ({ app }) => { app.isPackaged = true; };
  let command;
  try {
    Object.assign(process.env, { APPIMAGE: image, APPDIR: path.dirname(process.execPath) });
    const mounted = await start(t, packaged), beside = name => path.join(path.dirname(mounted.dir), name);
    assert.deepEqual(mounted.command, { command: image, args: [beside("start.mjs"), "--no-sandbox"], env: { ELECTRON_RUN_AS_NODE: "1", ASTWERK_ENV: "production" }, unpacked: [beside("start.sh"), image] });
    process.env.APPIMAGE_EXTRACT_AND_RUN = "1";
    ({ command } = await start(t, packaged));
    assert.equal(command.unpacked[1], image);
    // The terminal of an editor that is an AppImage hands on its variables. AI apps would start the editor instead of an Astwerk unpacked there.
    process.env.APPDIR = temp(t);
    assert.equal((await start(t, packaged)).command.command, process.execPath);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in old)) delete process.env[key];
    Object.assign(process.env, old);
  }
  const tmp = temp(t), args = ["mcp", "--data", "data $HOME '", "--app", "chatgpt"];
  for (const FAIL of ["", "yes", "partial"]) {
    const result = spawnSync(command.command, [...command.args, ...args], { timeout: 5000, encoding: "utf8", input: "protocol\n",
      env: { ...command.env, PATH: "/usr/bin:/bin", TMPDIR: tmp, FAIL } });
    if (FAIL) {
      assert.match(result.stderr, /entpacken.*Speicherplatz/i);
      assert.ok(result.status > 0);
    } else assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, FAIL ? "" : [...args, "protocol", ""].join("\n"));
    assert.deepEqual(fs.readdirSync(tmp), []);
  }
});

test("B182: where nobody may mount an AppImage, each version is unpacked once and all chats share the copy", { skip: process.platform !== "linux" }, async t => {
  const own = temp(t), home = path.join(own, "Zu Hause $(false)"), image = path.join(own, "Astwerk '$(false)'.AppImage"), bin = path.join(own, "bin"), log = path.join(own, "log");
  for (const folder of [bin, path.join(own, "disk")]) fs.mkdirSync(folder);
  fs.symlinkSync("disk", home); // as where /home is a link
  // Stands in for the AppImage. It cannot start, only unpack itself: into a shell that says how it was started and answers with what it hears.
  fs.writeFileSync(image, `#!/bin/sh
test "$1" = --appimage-extract || { echo "fusermount: mount failed: Operation not permitted" >&2; exit 127; }
echo squashfs-root/astwerk
echo x >> "$LOG"
test "$FAIL" != yes || exit 3
mkdir -p squashfs-root/resources/app.asar/bin
cp "$(readlink -f /bin/sh)" squashfs-root/astwerk
for f in libffmpeg.so icudtl.dat v8_context_snapshot.bin; do echo x > "squashfs-root/$f"; done
test "$FAIL" != partial || : > squashfs-root/icudtl.dat
cat > squashfs-root/resources/app.asar/bin/astwerk.mjs <<'SCRIPT'
echo "$$ $*"
while IFS= read -r line; do echo "$line"; done
SCRIPT
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "stat"), '#!/bin/sh\ntest "$1" = -fc && echo "0 * 4096" || exec /usr/bin/stat "$@"\n', { mode: 0o755 });
  const env = { PATH: "/usr/bin:/bin", HOME: home, LOG: log }, script = path.resolve("src/desktop/start.sh"), shelf = path.join(home, ".cache/astwerk-unpacked");
  const theirs = ["2024-fotos", "new-projekt-12"], copies = () => fs.readdirSync(shelf).filter(name => name !== "lock" && !theirs.includes(name)).sort(), unpacked = () => fs.readFileSync(log, "utf8").length / 2;
  const run = (more = {}, args = []) => spawnSync("/bin/sh", [script, image, ...args], { timeout: 10_000, encoding: "utf8", env: { ...env, ...more } });
  async function chat() {
    const child = spawn("/bin/sh", [script, image, "mcp", "--app", "chatgpt"], { env, stdio: ["pipe", "pipe", "inherit"] }), lines = createInterface({ input: child.stdout })[Symbol.asyncIterator](), next = async () => (await lines.next()).value;
    t.after(() => child.kill("SIGKILL"));
    assert.equal(await next(), `${child.pid} mcp --app chatgpt`, "nothing but the program itself speaks, and it ends with the chat");
    return { async end() { child.stdin.write("Größe 🌱\n"); assert.equal(await next(), "Größe 🌱"); child.stdin.end(); await once(child, "close"); } };
  }
  const four = await Promise.all([1, 2, 3, 4].map(chat)), [first, ...others] = copies();
  assert.deepEqual([others, unpacked()], [[], 1]);
  for (const { end } of four.slice(1)) await end();
  // Without anything to start, the copy is only prepared. Here it is there already.
  assert.deepEqual([run().status, run().stdout, copies(), unpacked()], [0, "", [first], 1]);

  // A new version gets a copy of its own. The earlier one goes once no chat runs from it, and so does what an interrupted start left.
  const update = hours => fs.utimesSync(image, new Date(), new Date(Date.now() - hours * 3_600_000)), long = new Date(Date.now() - 2 * 3_600_000);
  // What somebody else keeps in this folder is none of its business.
  const now = "new-0123456789", earlier = "new-abcdefghij";
  for (const name of [`${now}/squashfs-root`, `${earlier}/squashfs-root/resources`, ...theirs.map(each => `${each}/mine`)]) fs.mkdirSync(path.join(shelf, name), { recursive: true });
  for (const name of [earlier, ...theirs]) fs.utimesSync(path.join(shelf, name), long, long);
  update(1);
  assert.deepEqual([run().status, run().stdout], [0, ""]);
  const second = copies().find(name => ![first, now].includes(name));
  assert.deepEqual(copies(), [first, second, now].sort());
  await four[0].end();
  update(2);
  await (await chat()).end();
  const [third] = copies();
  assert.deepEqual([copies().length, [first, second].includes(third)], [2, false]);
  // Whatever tidies up a cache may take a part of it.
  fs.rmSync(path.join(shelf, third, "libffmpeg.so"));
  await (await chat()).end();
  assert.deepEqual([copies(), unpacked()], [[third, now], 4]);

  update(3);
  for (const more of [{ FAIL: "yes" }, { FAIL: "partial" }, { PATH: `${bin}:${env.PATH}` }]) {
    const { status, stdout, stderr } = run(more, ["mcp"]);
    assert.ok(status > 0);
    assert.deepEqual([stdout, copies()], ["", [third, now]]);
    assert.match(stderr, /entpacken.*Speicherplatz.*astwerk-unpacked/i);
  }
  for (const name of theirs) assert.deepEqual(fs.readdirSync(path.join(shelf, name)), ["mine"]);
  fs.rmSync(image);
  assert.match(run({}, ["mcp"]).stderr, /liegt nicht mehr unter .*AppImage/);
});

for (const language of ["de", "en-US"]) test("U01/U02: only explicit confirmation overrides a prevented desktop unload (" + language + ")", async t => {
  const { own, prompts, responses } = await start(t, noop, language);
  assert.equal(prompts.length, 0);
  responses.push(0, -1, new Error("unavailable"), 1);
  for (const expected of [false, false, false, true]) {
    let leave = false;
    own.webContents.emit("will-prevent-unload", { preventDefault() { leave = true; } });
    assert.equal(leave, expected);
    const prompt = prompts.at(-1);
    assert.ok(prompt, "native choice is reachable from the window");
    assert.equal(prompt.window, own);
    assert.equal(prompt.options.defaultId, 0);
    assert.equal(prompt.options.cancelId, 0);
    assert.match(prompt.options.buttons[1], language === "de" ? /verwerfen/i : /discard/i);
  }
  assert.equal(prompts.length, 4);
});

test("R06/R13: old placement data only supplies geometry, never window options", async t => {
  const { own, file } = await start(t, ({ file }) => fs.writeFileSync(file, JSON.stringify({
    width: 820, height: -30, x: 1.5, y: -4, maximized: true, show: false, titleBarStyle: "hidden", kiosk: true, webPreferences: { nodeIntegration: true },
  })));
  assert.equal(own.options.show, undefined);
  assert.equal(own.options.kiosk, undefined);
  assert.equal(own.options.webPreferences.nodeIntegration, false);
  assert.equal(own.options.height, 820);
  assert.equal(own.options.width, 820);
  assert.equal(own.options.x, undefined);
  assert.equal(own.maximized, true);
  own.emit("close");
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { ...own.getNormalBounds(), maximized: true });
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o077, 0);
});

for (const kind of ["symlink", "hardlink", "directory"]) test("R06/R13: closing never writes through a replaced window location (" + kind + ")", { skip: process.platform === "win32" && kind !== "hardlink" }, async t => {
  const { own, root, dir, file } = await start(t);
  const marker = path.join(root, "marker");
  fs.writeFileSync(marker, "keep");
  if (kind === "directory") {
    fs.renameSync(dir, dir + "-old");
    fs.mkdirSync(dir);
    fs.writeFileSync(file, "keep");
  } else if (kind === "symlink") fs.symlinkSync(marker, file);
  else fs.linkSync(marker, file);
  own.emit("close");
  assert.equal(fs.readFileSync(marker, "utf8"), "keep");
  assert.equal(fs.readFileSync(file, "utf8"), "keep");
});

test("a folder that cannot be used is named instead of a window, and nothing is written there", async t => {
  const { ended, errors, opened, own, paths, user } = await start(t, noop, "de", new Error("Kein Zugriff."));
  assert.equal(await ended, 1);
  assert.deepEqual(errors, [["Astwerk konnte nicht starten", `Kein Zugriff.\n\n${user}\nAstwerk 1.2.3`]]);
  assert.deepEqual([own, opened], [undefined, []]);
  // The browser engine needs some place for its profile, or it ends the app without a word.
  const [[name, place]] = paths, profile = profilePath(t, place);
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  assert.equal(name, "userData");
  assert.ok(path.dirname(profile) === fs.realpathSync.native(os.tmpdir()) && !profile.startsWith(user), profile);
});

test("the browser engine asks nobody for dictionaries and reports no failed request to anybody", async t => {
  const { app, session, languages, switches } = await start(t);
  app.emit("session-created", session);
  assert.deepEqual(languages, [[]]);
  assert.deepEqual(switches, { "disable-features": "FromTheCommandLine,NetworkErrorLogging,Reporting" }, "what the person switched off stays off as well");
});

test("a page that crashes is loaded again, though never over and over without being asked, and Help can name the reason", async t => {
  let now = 100_000;
  t.mock.method(console, "error", noop);
  t.mock.method(performance, "now", () => now);
  const { own, opened, prompts, responses, ended } = await start(t), settled = () => new Promise(setImmediate);
  const gone = (reason, exitCode) => { own.webContents.emit("render-process-gone", {}, { reason, exitCode }); return settled(); };
  assert.equal(own.loads, 1);
  await gone("clean-exit", 0);
  assert.equal(own.loads, 1, "a page that ended on purpose stays closed");
  await gone("crashed", 5);
  assert.deepEqual([own.loads, prompts.length], [2, 0]);
  now += 29_000;
  responses.push(0);
  await gone("crashed", 5);
  assert.deepEqual([own.loads, prompts.length], [3, 1], "a page that fails at once again waits for the person");
  assert.deepEqual([prompts[0].window, prompts[0].options.buttons], [own, ["Neu laden", "Astwerk beenden"]]);
  now += 31_000;
  await gone("oom", 9);
  assert.deepEqual([own.loads, prompts.length], [4, 1]);
  now += 1_000;
  responses.push(1);
  await gone("crashed", 5);
  assert.equal(await ended, "quit");
  assert.deepEqual([own.loads, own.destroyed], [4, true]);
  assert.deepEqual(opened[0].problems.list().map(({ text, times }) => [text, times]), [["Fenster beendet: oom (9)", 1], ["Fenster beendet: crashed (5)", 3]]);
});

test("a promise that fails while nobody waits for it stands under Help with its place in the code", async t => {
  const printed = t.mock.method(console, "error", noop), { opened, added } = await start(t), [report] = added("unhandledRejection"), problem = new TypeError("Garten is not iterable");
  report(problem, Promise.resolve());
  assert.deepEqual(printed.mock.calls.map((call) => call.arguments), [[problem]], "the console still tells everything");
  assert.match(opened[0].problems.list()[0].text, /^TypeError: Garten is not iterable \(desktop-window\.test\.mjs:\d+:\d+/);
});

test("N01/R01: the in-process bridge only accepts the desktop origin, rejects cancelled writes and stays usable", async t => {
  const { server, close } = openApp(temp(t), { host: "app", start: { command: "x", args: [] } });
  t.after(close);
  const send = through(server), url = "astwerk://app/api/projects", controller = new AbortController();
  const post = (target, origin, signal) => send(new Request(target, { method: "POST", signal, body: JSON.stringify({ name: "Synthetic" }),
    headers: { "Content-Type": "application/json", Origin: origin } }));
  for (const [target, origin] of [[url, "https://example.invalid"], ["astwerk://other/api/projects", "astwerk://app"], ["https://app/api/projects", "astwerk://app"]]) {
    const result = await post(target, origin);
    assert.equal(result.status, 403);
    await result.text();
  }
  controller.abort();
  await assert.rejects(post(url, "astwerk://app", controller.signal), error => error.name === "AbortError");
  assert.deepEqual(await (await send(new Request(url))).json(), []);
  const ok = await post(url, "astwerk://app");
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).name, "Synthetic");
});

test("P09: an empty location that a cut off save left behind is written again", async t => {
  const { own, file } = await start(t, ({ file }) => fs.writeFileSync(file, ""));
  own.emit("close");
  assert.equal(JSON.parse(fs.readFileSync(file)).width, 900);
});

test("P09/R13: failed placement writes leave no partial file and never replace the last saved location", async t => {
  const { own, dir, file } = await start(t);
  own.emit("close");
  const saved = fs.readFileSync(file, "utf8"), write = fs.writeFileSync;
  const fail = t.mock.method(fs, "writeFileSync", function (dest, data, ...rest) {
    if (typeof dest === "number") {
      write(dest, "{");
      throw Object.assign(new Error("full"), { code: "ENOSPC" });
    }
    return write(dest, data, ...rest);
  });
  try { own.emit("close"); } finally { fail.mock.restore(); }
  assert.equal(fs.readFileSync(file, "utf8"), saved);
  assert.deepEqual(fs.readdirSync(dir), ["lage.json"]);
});
