// The desktop app: one window on the local core. The page is astwerk://app/ and
// can reach nothing else: every other request of the window is refused, links
// open in the browser. Whatever needs the network, as the check for updates and
// the previews of web sources do, asks for it outside of the window.
import { hash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { BrowserWindow, Menu, app, autoUpdater, dialog, nativeTheme, powerMonitor, protocol, session, shell } from "electron";
import { dataFolder, folderProblem, openApp } from "../server/app.mjs";
import { writeConnectionFile } from "../server/connections.mjs";
import { platformFolder } from "../server/database.mjs";
import { problemLog } from "../shared/problems.mjs";
import { HOST, through } from "./bridge.mjs";
import { chatGPTDesktop } from "./chatgpt.mjs";
import { prepareRecoveryProfile, recoverAtStartup, reloadAfterCrash, showFailure, showNoRoom } from "./recovery.mjs";
import { readingView } from "./reading.mjs";
import { placementFor, protectDrafts } from "./window.mjs";
import { installerFor, listAmongApps, ownImage, startAfter } from "./install.mjs";

const PAGE = `astwerk://${HOST}/`, isOwn = (address) => address.startsWith(PAGE);
const { values: { data } } = parseArgs({ args: process.argv.slice(app.isPackaged ? 1 : 2), options: { data: { type: "string" } }, strict: false });
const folder = dataFolder(typeof data === "string" ? data : undefined);
let core, window, leaving = false, profile = path.join(folder, "fenster");

// Nobody sees the console of an installed app. What is reported there can also be found under Help.
const problems = problemLog(), print = console.error;
console.error = (...args) => { print(...args); problems.note(args.find((each) => each instanceof Error) ?? args.join(" ")); };
process.on("uncaughtExceptionMonitor", problems.note);
// Otherwise only a warning tells of a promise nobody waited for, without the place it came from.
process.on("unhandledRejection", (reason) => console.error(reason));

protocol.registerSchemesAsPrivileged([{ scheme: "astwerk", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } }]);
// Everything stays in one folder, and each folder has at most one window. A folder that has to be rescued gets neither a
// lock nor a database of the browser engine: whatever the dialogs need then lies in a place of its own.
const unusable = folderProblem(folder, "fenster"), hasProfile = !unusable || prepareRecoveryProfile(folder, app);
if (!unusable) app.setPath("userData", profile);
// The browser engine would ask Google for dictionaries at every start, even with its spelling check turned off.
app.on("session-created", (created) => created.setSpellCheckerLanguages([]));
// A server may ask it to report failed requests to somebody else, and Cloudflare does that for every website behind it.
app.commandLine.appendSwitch("disable-features", [app.commandLine.getSwitchValue("disable-features"), "NetworkErrorLogging", "Reporting"].filter(Boolean).join(","));

// In extract-and-run mode the AppImage runtime writes filenames to stdout
// and reuses the GUI's extraction directory. Give each stdio session a private
// copy, and only the server the protocol stream. All paths are arguments.
const extractForStdio = `set -eu
umask 077
unset APPIMAGE_EXTRACT_AND_RUN APPDIR APPIMAGE
failed() {
  echo "Fehler beim Entpacken von Astwerk. Bitte Speicherplatz und Schreibrechte im temporären Ordner prüfen." >&2
  exit 1
}
dir=$(/usr/bin/mktemp -d -t astwerk-mcp.XXXXXXXXXX) || failed
case "$dir" in /*) ;; *) failed ;; esac
cd "$dir" || failed
trap '/usr/bin/rm -rf -- ./squashfs-root; /usr/bin/rmdir -- "$dir"' EXIT
"$1" --appimage-extract >/dev/null || failed
# The runtime can report success after a short write on a full volume.
test -x ./squashfs-root/astwerk || failed
for part in astwerk resources/app.asar icudtl.dat v8_context_snapshot.bin; do
  test -s "./squashfs-root/$part" || failed
done
shift
./squashfs-root/astwerk "$dir/squashfs-root/resources/app.asar/bin/astwerk.mjs" "$@"`;

/**
 * The command that reaches this Astwerk without a window. An AppImage unpacks to a new place with every start,
 * so a small file with a fixed place finds the program from there. `unpacked`: what /bin/sh gets where an app
 * lets nobody mount one (start.sh).
 */
function startCommand() {
  const program = path.join(app.getAppPath(), "bin", "astwerk.mjs"), image = ownImage(), env = { ELECTRON_RUN_AS_NODE: "1", ...(app.isPackaged && { ASTWERK_ENV: "production" }) };
  if (!app.isPackaged || !image) return { command: process.execPath, args: [program], env };
  const unpacked = [writeConnectionFile({ dir: folder }, "start.sh", fs.readFileSync(new URL("start.sh", import.meta.url))), image];
  if (process.platform === "linux" && (process.env.APPIMAGE_EXTRACT_AND_RUN || path.basename(process.env.APPDIR ?? "").startsWith("appimage_extracted_")))
    return { command: "/bin/sh", args: ["-c", extractForStdio, "astwerk-mcp", image], env, unpacked };
  const starter = writeConnectionFile({ dir: folder }, "start.mjs", `// Finds the program inside the running AppImage.
import path from "node:path";
import { pathToFileURL } from "node:url";
process.argv = process.argv.filter((arg) => arg !== "--no-sandbox");
await import(pathToFileURL(path.join(path.dirname(process.execPath), ${JSON.stringify(path.relative(path.dirname(process.execPath), program))})));
`);
  // Where the system forbids a sandbox, the AppImage puts --no-sandbox in front unless it is there already. Without a window it means nothing.
  return { command: image, args: [starter, "--no-sandbox"], env, unpacked };
}
/** What the AppImage added to the environment is for this process, not for the programs it opens. */
function cleanEnvironment() {
  const { APPDIR: own } = process.env;
  if (own) for (const name of ["PATH", "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "GSETTINGS_SCHEMA_DIR"]) {
    const kept = (process.env[name] ?? "").split(":").filter((part) => part && !part.startsWith(own));
    if (kept.length) process.env[name] = kept.join(":"); else delete process.env[name];
  }
}

/** Before the window opens, so that it gets its symbol at once. An Astwerk with a data folder of its own belongs to somebody who knows where to find it. */
function addToApps() {
  const image = ownImage();
  if (process.platform !== "linux" || !app.isPackaged || !image || process.env.ASTWERK_DATA || typeof data === "string" || image.startsWith(`${os.tmpdir()}/`)) return;
  try { listAmongApps(image, path.join(app.getAppPath(), "src", "web", "icon-512.png"), path.dirname(platformFolder())); }
  catch (error) { console.error(error); } // nothing that would keep Astwerk from starting
}

function openWindow() {
  const { bounds, maximized, save } = placementFor(profile);
  window = new BrowserWindow({ width: 1280, height: 820, ...bounds, minWidth: 360, minHeight: 480, title: "Astwerk", autoHideMenuBar: true, backgroundColor: nativeTheme.shouldUseDarkColors ? "#100d15" : "#f9f5f3",
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } });
  if (maximized) window.maximize();
  const own = window;
  protectDrafts(own, dialog, app.getLocale());
  own.on("close", () => save?.(own));
  own.on("closed", () => { if (window === own) window = null; });
  own.on("session-end", () => { leaving = true; });
  // A page that crashed leaves an empty window behind. It is loaded again; if it crashes right away, only on request.
  let crashed = -Infinity;
  own.webContents.on("render-process-gone", async (_, { reason, exitCode }) => {
    if (leaving || reason === "clean-exit") return;
    console.error(`Fenster beendet: ${reason} (${exitCode})`);
    const again = performance.now() - crashed > 30_000 || await reloadAfterCrash(own, dialog, app.getLocale()).catch(() => false);
    if (own.isDestroyed()) return;
    if (!again) { own.destroy(); return app.quit(); }
    crashed = performance.now();
    own.loadURL(PAGE);
  });
  own.loadURL(PAGE);
}
function openReader(locale) {
  const view = readingView(folder, locale), isolated = session.fromPartition("recovery", { cache: false });
  isolated.setPermissionRequestHandler((_, __, answer) => answer(false));
  isolated.webRequest.onBeforeRequest(({ url }, answer) => answer({ cancel: !isOwn(url) }));
  isolated.protocol.handle("astwerk", view.handle);
  window = new BrowserWindow({ width: 900, height: 720, autoHideMenuBar: true,
    webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, devTools: false } });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.on("closed", () => { view.close(); app.quit(); });
  window.loadURL(PAGE);
}
app.on("web-contents-created", (_, contents) => {
  const outside = (address) => { if (core && /^(https?|mailto):/.test(address)) shell.openExternal(address); };
  contents.on("will-navigate", (event) => { if (!isOwn(event.url)) { event.preventDefault(); outside(event.url); } });
  // A file of a project may open in a second window, everything else belongs to the browser.
  contents.setWindowOpenHandler(({ url }) => { if (isOwn(url)) return { action: "allow", overrideBrowserWindowOptions: { autoHideMenuBar: true } }; outside(url); return { action: "deny" }; });
});

/**
 * Each folder has at most one window: a second start only brings it to the front. On Linux the browser engine locks its profile with a
 * symbolic link. A memory stick mostly has none, and there it would take every start for a second one. The profile then has a place on this computer.
 */
function lockProfile() {
  if (app.requestSingleInstanceLock()) return true;
  if (unusable || process.platform !== "linux" || fs.lstatSync(path.join(profile, "SingletonLock"), { throwIfNoEntry: false })) return false;
  profile = path.join(app.getPath("appData"), "astwerk-desktop", hash("sha256", fs.realpathSync(folder)).slice(0, 16));
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  app.setPath("userData", profile);
  return app.requestSingleInstanceLock();
}

/** A new version is in its place: close, and start again from there. */
function leave(image) {
  leaving = true;
  if (image) startAfter(process.pid, image, process.argv.slice(1));
  setTimeout(() => app.quit(), 200); // the window still gets its answer
}
async function start() {
  if (unusable) throw unusable;
  cleanEnvironment();
  addToApps();
  const own = session.defaultSession, network = session.fromPartition("updates", { cache: false });
  own.webRequest.onBeforeRequest(({ url }, answer) => answer({ cancel: !/^(astwerk|devtools|blob|data):/.test(url) }));
  own.setPermissionRequestHandler((_, wanted, answer) => answer(["clipboard-sanitized-write", "fullscreen"].includes(wanted)));
  // The system's proxy and certificates count for updates, but nothing the browser engine would add by itself.
  network.webRequest.onBeforeSendHeaders(({ requestHeaders: { Range } }, answer) => answer({ requestHeaders: { "User-Agent": "Astwerk", Accept: "*/*", ...(Range && { Range }) } }));
  core = openApp(folder, { host: HOST, start: startCommand(), real: app.isPackaged, chatgpt: chatGPTDesktop(app, shell),
    problems, install: installerFor({ packaged: app.isPackaged, native: autoUpdater, leave }), request: (address, options) => network.fetch(address, options) });
  protocol.handle("astwerk", through(core.server));
  Menu.setApplicationMenu(Menu.buildFromTemplate([...(process.platform === "darwin" ? [{ role: "appMenu" }] : [{ role: "fileMenu" }]), { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" }]));
  powerMonitor.on("shutdown", () => { leaving = true; });
  openWindow();
}

if (!hasProfile) {
  await showNoRoom(unusable, dialog, app.getLocale() || Intl.DateTimeFormat().resolvedOptions().locale); // Electron only names the language once it is ready
  app.exit(1);
} else if (!lockProfile()) app.quit();
else {
  app.on("second-instance", () => { if (!core) return; if (!window) return openWindow(); if (window.isMinimized()) window.restore(); window.focus(); });
  app.on("activate", () => { if (core && !window) openWindow(); });
  app.on("window-all-closed", () => { if (process.platform !== "darwin" || leaving) app.quit(); });
  // A loaded update takes its place when the person closes Astwerk, but never while the computer shuts down.
  app.on("before-quit", (event) => {
    if (leaving || !core?.updates.waiting()) return;
    event.preventDefault();
    leaving = true;
    core.updates.install({ restart: false }).finally(() => app.quit());
  });
  app.on("will-quit", () => core?.close());
  app.whenReady().then(start).catch(async (error) => {
    const locale = app.getLocale(), tell = (problem) => showFailure(folder, problem, dialog, locale, app.getVersion());
    try {
      const result = await recoverAtStartup(folder, error, dialog, locale);
      if (result?.readOnly) return openReader(locale);
      if (result?.open) {
        const args = [...(app.isPackaged ? [] : [app.getAppPath()]), "--data", result.open], image = ownImage();
        app.relaunch({ args, ...(image && { execPath: image }) });
      }
      if (!result) await tell(error);
      app.exit(result ? 0 : 1);
    } catch (problem) {
      await tell(problem);
      app.exit(1);
    }
  });
}
