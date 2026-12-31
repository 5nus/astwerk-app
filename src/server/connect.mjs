// Connecting the AI apps of this computer at the press of a button. Claude
// gets a small extension (.mcpb), ChatGPT a local plugin; both only start
// Astwerk over stdio, with no server in between. The other apps, and Claude
// where the extension does not work, get an entry in their own configuration,
// after a backup of it. Entries of others always stay.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual, promisify } from "node:util";
import { inside } from "./archive-paths.mjs";
import { allowTools, codexSettings } from "./codex-settings.mjs";
import { WEB, checkRemoval, forgetStart, grants, prepareGrant, publishFile, readExtension, revoke, sentSkills, writeConnectionFile } from "./connections.mjs";
import { UserError } from "./errors.mjs";
import { parseSettings } from "./json.mjs";
import { launch, openAs } from "./open.mjs";
import { appLabel } from "../shared/vocabulary.mjs";
import { isObject } from "./values.mjs";
import { deliveryStatus, skillCatalog, skillsOn } from "./skills.mjs";
import { VERSION } from "./version.mjs";
import { zipEntries, zipRead, zipWrite } from "./zip.mjs";
import { isVersion } from "../shared/release.mjs";

const run = promisify(execFile), NAME = "astwerk";

const namesIn = (folder) => { try { return fs.readdirSync(folder); } catch { return []; } }; // not there, or closed to others
const localData = ({ home, env }) => env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
/** Where Claude Desktop may have its settings, the place used last first. `boxed`: the folder of its Flatpak. `packed`: the folder that Windows gives a package for as long as it is installed. */
function placesOfClaude(settings, system) {
  const { home, platform } = system, places = [{ folder: path.join(settings, "Claude"), boxed: undefined, packed: undefined }];
  if (platform === "linux") {
    const all = path.join(home, ".var", "app");
    places.push(...namesIn(all).map((id) => path.join(all, id)).map((boxed) => ({ folder: path.join(boxed, "config", "Claude"), boxed })));
  }
  // The package of claude.com and the one from the Store. Windows redirects what an app stores into the package;
  // on Windows 11, Claude 20.3155 has moved out of there, beside it.
  if (platform === "win32") for (const id of namesIn(path.join(localData(system), "Packages")).filter((id) => /^(?:AnthropicPBC\.)?Claude_/i.test(id))) {
    const packed = path.join(localData(system), "Packages", id);
    places.unshift({ folder: path.join(packed, "LocalCache", "Roaming", "Claude"), packed }, { folder: path.join(localData(system), "Claude-Data", id.toLowerCase()), packed });
  }
  const used = ({ folder }) => { try { return fs.statSync(folder).mtimeMs; } catch { return 0; } };
  return places.map((place) => [used(place), place]).sort(([a], [b]) => b - a).map(([, { folder, ...place }]) => ({ ...place, file: path.join(folder, "claude_desktop_config.json") }));
}
/** Where Windsurf keeps its servers. Since June 2026 it is Devin Desktop and has a folder of its own. It offers to copy the earlier file once, as long as there is nothing in the new one, and reads only that (3.18). */
function placesOfWindsurf({ home, platform, env }) {
  const settings = platform === "win32" ? path.join(home, "AppData", "Roaming") : env.XDG_CONFIG_HOME || path.join(home, ".config");
  const files = [path.join(settings, "devin", "mcp_config.json"), path.join(home, ".codeium", "windsurf", "mcp_config.json")];
  return (fs.existsSync(path.dirname(files[0])) ? files : files.reverse()).map((file) => ({ file }));
}
/** What starts Claude Desktop on Windows, which does not know the ending of its extensions and would ask for an app.
 * A package has its start names in a folder of its own. They are links that only Windows can follow, so Node takes them for missing. */
function claudeProgram({ packed }, system) {
  const names = packed && path.join(localData(system), "Microsoft", "WindowsApps", path.basename(packed)), old = path.join(localData(system), "AnthropicClaude", "claude.exe");
  const name = names && namesIn(names).find((each) => /^claude-desktop(?:-[a-z]+)?\.exe$/i.test(each));
  return name ? path.join(names, name) : fs.existsSync(old) ? old : null;
}
/** Whether an app without a command is on this computer. Settings stay behind when a package goes. */
const present = (app) => fs.existsSync(app.packed ?? path.dirname(app.file));
/** The apps Astwerk knows. `clients`: how they name themselves; `cli`: the command that owns the configuration; `boxed`: the folder of its Flatpak, which can mount no AppImage; `others`: further places of its configuration; `program`: what takes its extension on Windows; `confined`: ChatGPT starts what is entered there, without the right to mount an AppImage (26.1218 on Linux). */
function appsOf({ home = os.homedir(), platform = process.platform, env = process.env } = {}) {
  const at = (...parts) => path.join(home, ...parts), codex = env.CODEX_HOME ?? at(".codex");
  const settings = platform === "win32" ? env.APPDATA ?? at("AppData", "Roaming") : platform === "darwin" ? at("Library", "Application Support") : env.XDG_CONFIG_HOME ?? at(".config");
  const system = { home, platform, env }, [claude, ...others] = placesOfClaude(settings, system), [windsurf, ...earlier] = placesOfWindsurf(system);
  return [
    { id: "claude-desktop", name: "Claude Desktop", vendor: "Anthropic", kind: "extension", format: "mcpServers", ...claude, others, ...(platform === "win32" && { program: claudeProgram(claude, system) }), clients: [/^claude-ai$/i] },
    { id: "chatgpt", name: "ChatGPT Desktop", vendor: "OpenAI", kind: "plugin", format: "marketplace", file: at(".agents", "plugins", "marketplace.json"), plugin: path.join(codex, "plugins", NAME), root: path.resolve(home), confined: true, clients: [/chatgpt|openai/i] },
    { id: "claude-code", name: "Claude Code", vendor: "Anthropic", format: "claude-code", file: at(".claude.json"), cli: "claude", clients: [/^claude-code$/i] },
    { id: "codex", name: "Codex", vendor: "OpenAI", format: "codex", file: path.join(codex, "config.toml"), cli: "codex", confined: true, clients: [/^codex/i] },
    { id: "gemini-cli", name: "Gemini CLI", vendor: "Google", format: "mcpServers", file: at(".gemini", "settings.json"), clients: [/gemini/i] },
    { id: "cursor", name: "Cursor", vendor: "Anysphere", format: "mcpServers", file: at(".cursor", "mcp.json"), restart: true, clients: [/^cursor/i] },
    { id: "vscode", name: "VS Code (Copilot)", vendor: "Microsoft", format: "servers", file: path.join(settings, "Code", "User", "mcp.json"), clients: [/visual studio code|^vscode/i] },
    { id: "windsurf", name: "Devin Desktop (Windsurf)", vendor: "Cognition", format: "mcpServers", ...windsurf, others: earlier, restart: true, clients: [/windsurf|^devin/i] },
    { id: "lmstudio", name: "LM Studio", vendor: "LM Studio", format: "mcpServers", file: at(".lmstudio", "mcp.json"), clients: [/lm ?studio/i] },
  ];
}
function appOf(id, options) {
  const app = appsOf(options).find((each) => each.id === id);
  if (!app) throw new UserError("Unbekannte Anwendung", 404);
  return app;
}
/** What people call the app with this id, or null for one Astwerk does not know. */
export function appName(id) {
  const app = appsOf().find((each) => each.id === id);
  return app ? appLabel(app) : null;
}
/** What an app has to start: this Astwerk on this data, under the app's own name. `mounted`: without regard to what the app denies it. */
function startOf({ start }, app, mounted = !app.confined || !start.unpacked) {
  const [command, args] = mounted ? [start.command, start.args] : ["/bin/sh", start.unpacked];
  return { command, args: [...args, "--app", app.id], env: start.env ?? {} };
}
/** The same as an entry in the app's configuration. In a Flatpak an AppImage unpacks itself and leaves that to the next start; the folder goes with the /tmp of the Flatpak. */
function entryStart(context, app) {
  const start = startOf(context, app);
  return app.boxed && /\.AppImage$/i.test(start.command) ? { ...start, env: { ...start.env, APPIMAGE_EXTRACT_AND_RUN: "1", NO_CLEANUP: "1" } } : start;
}

/** Where Homebrew and others put programs. What the Finder or a menu starts hears nothing of them. */
export const SHARED = ["/opt/homebrew/bin", "/usr/local/bin"];
/** The programs of each Node that nvm keeps, the newest first. */
function nvm(home) {
  const folder = path.join(home, ".nvm", "versions", "node");
  try { return fs.readdirSync(folder).sort((a, b) => b.localeCompare(a, "en", { numeric: true })).map((version) => path.join(folder, version, "bin")); } catch { return []; }
}
/** Where npm, winget and the installer of Codex put programs on Windows. They add the folder to PATH, but an Astwerk that is already running keeps the PATH it was started with.
 * winget only makes a link where Windows lets the person make one. Otherwise PATH names the folder of the package. */
function onWindows(system) {
  const winget = path.join(localData(system), "Microsoft", "WinGet"), packages = path.join(winget, "Packages");
  return [path.join(system.env.APPDATA ?? path.join(system.home, "AppData", "Roaming"), "npm"), path.join(winget, "Links"), ...namesIn(packages).map((id) => path.join(packages, id)), path.join(localData(system), "Programs", "OpenAI", "Codex", "bin")];
}
/** A command-line tool on PATH or in the usual folders of a user; services often run without those on PATH. */
export function findCli(name, options = {}) {
  const { home = os.homedir(), env = process.env, platform = process.platform } = options;
  const folders = [...(env.PATH ?? "").split(path.delimiter).filter(Boolean), ...[".local/bin", ".npm-global/bin", ".bun/bin", ".volta/bin"].map((each) => path.join(home, each)), ...(platform === "win32" ? onWindows({ home, env }) : options.home ? [] : SHARED), ...nvm(home)];
  const isFile = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } }; // PATH may name what is gone, or closed to this person
  return folders.flatMap((folder) => (platform === "win32" ? [".cmd", ".exe"] : [""]).map((end) => path.join(folder, name + end))).find(isFile) ?? null;
}
/** What starts such a tool: the program and its first arguments. npm's .cmd files on Windows need a shell, but they name the file they start. */
export function commandOf(file) {
  if (!file.endsWith(".cmd")) return [file];
  const target = /"%(?:~dp0|dp0%)\\([^"]*node_modules\\[^"]+\.(?:[cm]?js|exe))"/i.exec(fs.readFileSync(file, "utf8"))?.[1], own = target && path.join(path.dirname(file), ...target.split("\\"));
  return own ? (own.endsWith(".exe") ? [own] : [process.execPath, own]) : null;
}

// ── Configuration files ─────────────────────────────────────

const unreadable = ({ name }) => `Konfiguration von ${name} nicht lesbar oder nicht beschreibbar.`;
const unsupported = file => new UserError(`${file} hat einen unbekannten Aufbau. Astwerk ändert die Datei deshalb nicht.`, 409);
const linked = file => new UserError(`${file} ist eine Verknüpfung. Astwerk ändert dort nichts.`, 409);
const conflict = () => new UserError("Die Konfiguration wurde inzwischen geändert. Bitte erneut prüfen.", 409);
/** Where others may put a link below `root`, what Astwerk writes, or its copy of what was there, would land elsewhere. */
function refuseLinks(root, file) {
  for (let dir = path.dirname(file); dir !== root; dir = path.dirname(dir)) {
    const info = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (info?.isSymbolicLink()) throw linked(dir);
    if ((info && !info.isDirectory()) || dir === path.dirname(dir)) throw unsupported(file);
  }
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (info?.isSymbolicLink()) throw linked(file);
  if (info && (!info.isFile() || info.nlink !== 1)) throw unsupported(file);
}
function configuration(file) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return null;
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw unsupported(file);
  try { return fs.readFileSync(file); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; } // removed just now
}
function readJson(file, bytes = configuration(file)) {
  if (!bytes) return {};
  let value;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
    if (!text) return {};
    value = parseSettings(text);
  } catch { /* answered below */ }
  if (!isObject(value)) throw new UserError(`${file} ist kein reines JSON (etwa wegen Kommentaren). Astwerk ändert die Datei deshalb nicht; trage den Eintrag bitte von Hand ein.`, 409);
  return value;
}
function backup(file, before) {
  if (!before) return null;
  const copy = `${file}.vor-astwerk-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
  const dir = fs.realpathSync.native(path.dirname(file)), parent = fs.lstatSync(dir, { bigint: true });
  inside(dir, parent, path.basename(copy), place => {
    fs.writeFileSync(place, before, { mode: 0o600, flag: "wx", flush: true });
    const current = fs.statSync(path.dirname(file), { bigint: true, throwIfNoEntry: false });
    if (current?.dev !== parent.dev || current.ino !== parent.ino) throw conflict();
  });
  return copy;
}
/** Writes in one step, so an app never reads half a file. A link to the real file stays a link. */
function replace(file, bytes, before) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const stat = name => fs.lstatSync(name, { bigint: true, throwIfNoEntry: false });
  const resolve = () => stat(file) ? fs.realpathSync.native(file) : path.join(fs.realpathSync.native(path.dirname(file)), path.basename(file));
  const target = resolve(), dir = path.dirname(target), parent = stat(dir), original = stat(target);
  if (!parent?.isDirectory() || (original && !original.isFile())) throw unsupported(file);
  const here = () => {
    try {
      const current = stat(dir);
      return current?.dev === parent.dev && current.ino === parent.ino && resolve() === target;
    } catch { return false; }
  };
  const validate = () => {
    if (!here() || !isDeepStrictEqual(configuration(file), before)) throw conflict();
  };
  inside(dir, parent, path.basename(target), place => publishFile(place, bytes, original, here,
    { conflict, validate, mode: original ? Number(original.mode & 0o777n) : 0o600 }));
}
/** Returns what it wrote. */
function writeJson(file, value, before) {
  const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
  replace(file, bytes, before);
  return bytes;
}

/** The variables an entry of Astwerk carries, each with the one value it can have there. */
const ENVIRONMENT = { ASTWERK_ENV: "production", ELECTRON_RUN_AS_NODE: "1" };
function plain(entry) {
  if (typeof entry?.command !== "string") return null;
  const { command, args = [], env = {}, type = "stdio", ...extra } = entry;
  if (!Array.isArray(args) || !args.every(arg => typeof arg === "string") || !isObject(env)) return null;
  return { command, args, env, customized: type !== "stdio" || Object.keys(extra).length > 0 };
}
/** The Astwerk entry in an app's configuration, or null. */
function entryOf(app, bytes) {
  if (app.format === "codex") return codexSettings(bytes === undefined ? configuration(app.file) : bytes).entry;
  if (app.format === "marketplace") return plain(fs.existsSync(app.plugin) ? readJson(path.join(app.plugin, ".mcp.json")).mcpServers?.[NAME] : null);
  const config = readJson(app.file, bytes), own = plain(config[app.format === "servers" ? "servers" : "mcpServers"]?.[NAME]);
  if (own || app.format !== "claude-code") return own;
  // Claude Code also keeps entries for single folders; they only count when a session starts there.
  const folders = Object.values(config.projects ?? {}).map((each) => plain(each?.mcpServers?.[NAME])).filter(Boolean);
  return folders.length ? { ...folders[0], folders: folders.length } : null;
}
/** The entry, or why nobody can tell. The extension of Claude needs nothing from that file, so it may be unreadable there. */
function lookUp(app) {
  try { return { entry: entryOf(app), problem: null }; }
  catch (error) { return { entry: null, problem: app.kind === "extension" ? null :
    error instanceof UserError ? error.message : unreadable(app) }; }
}
/** Only an entry naming this app uses its scoped, revocable grant. */
const sameCommand = (entry, { command, args }) => entry.command === command
  && args.length === entry.args.length && args.every((arg, i) => entry.args[i] === arg);
const matches = (entry, start) => sameCommand(entry, start) && !entry.customized && isDeepStrictEqual(entry.env, start.env ?? {});
/** Where the program of an entry lies: the entry names it, or hands it to the script that unpacks an AppImage first. */
const programOf = ({ command, args }) => (args[0] === "-c" ? args[3] : /\/start\.sh$/.test(args[0]) ? args[1] : command);
/** The rest of what Astwerk writes: these data, under this app's name. */
const meantBy = ({ args }) => args.slice(args.lastIndexOf("mcp"));
/** Whether Astwerk wrote the entry for the same data and app, wherever its program lies. */
const sameAstwerk = (entry, start) => !entry.customized && STARTED.test(entry.args.join("\n")) && isDeepStrictEqual([meantBy(entry), entry.env], [meantBy(start), start.env ?? {}]);
/** The place this very Astwerk had when it wrote the entry, if nothing is there any more: somebody moved or renamed the file, or put another download in its place. */
function movedFrom(entry, start) {
  if (!entry || !sameAstwerk(entry, start)) return null;
  const place = programOf(entry);
  return place !== programOf(start) && path.isAbsolute(place) && !fs.existsSync(place) ? place : null;
}

// ── What Astwerk writes ─────────────────────────────────────

/** For Claude's own Node, which finds the program of the installed Astwerk in the arguments. */
const LAUNCHER = fs.readFileSync(new URL("claude-extension.cjs", import.meta.url));
const extensionManifest = ({ command, args }, version) => ({
  manifest_version: "0.3", name: NAME, display_name: "Astwerk", version, description: "Reads and edits the projects of the Astwerk on this computer.", author: { name: "Astwerk" }, tools_generated: true,
  server: { type: "node", entry_point: "server/index.cjs", mcp_config: { command: "node", args: ["${__dirname}/server/index.cjs", command, ...args] } },
  compatibility: { platforms: ["darwin", "win32", "linux"], runtimes: { node: ">=18.0.0" } },
});
const extension = start => zipWrite([["manifest.json", JSON.stringify(extensionManifest(start, VERSION), null, 2)], ["server/index.cjs", LAUNCHER], ["server/env.json", JSON.stringify(start.env)]]);
/** What the extension handed to Claude contains. Read back from the file, because anybody can have changed it. */
function readBundle(db) {
  const bytes = readExtension(db), files = zipEntries(bytes, { maxEntries: 3 }), read = name => zipRead(bytes, files, name, 65536);
  const settings = name => parseSettings(new TextDecoder("utf-8", { fatal: true }).decode(read(name)));
  return { manifest: settings("manifest.json"), env: settings("server/env.json"), launcher: read("server/index.cjs") };
}
function extensionMatches(db, start) {
  try {
    // An update changes the version of Astwerk without changing where Claude
    // starts it. Check the actual launcher and scoped arguments, not ZIP bytes.
    const { manifest, env, launcher } = readBundle(db);
    return isVersion(manifest.version) && isDeepStrictEqual(manifest, extensionManifest(start, manifest.version))
      && isDeepStrictEqual(env, start.env) && launcher.equals(LAUNCHER);
  } catch { return false; }
}
/** The same as an entry, for comparing where it leads. */
function bundledEntry(db) {
  try {
    const { manifest, env } = readBundle(db), [, command, ...args] = manifest.server.mcp_config.args;
    return plain({ command, args, env });
  } catch { return null; }
}

const pluginSource = (app) => `./${path.relative(app.root, app.plugin).split(path.sep).join("/")}`;
const pluginWords = "Reads and edits the projects of the Astwerk on this computer.";
const pluginManifest = version => ({ name: NAME, version, description: pluginWords, mcpServers: "./.mcp.json",
  interface: { displayName: "Astwerk", shortDescription: pluginWords, category: "Productivity" } });
const pluginSettings = ({ command, args, env }) => ({ mcpServers: { [NAME]: { command, args, ...(Object.keys(env).length && { env }) } } });
/** ChatGPT starts its own copy and keeps it as long as the version stays the same (26.1218). So every setup gets a new version. Its first part tells which program and data folder it stands for. */
const pluginMark = (settings) => createHash("sha256").update(JSON.stringify(settings)).digest("hex").slice(0, 8);
const pluginVersion = (settings) => `${VERSION}+${pluginMark(settings)}.${randomUUID().slice(0, 8)}`;
function markedVersion(version, settings) {
  const found = /^([^+]+)\+([\da-f]{8})\.[\da-f]{8}$/.exec(version);
  return found && isVersion(found[1]) && found[2] === pluginMark(settings);
}
/** The arguments of any Astwerk, wherever its program and its data lie (desktop/main.mjs, bin/astwerk.mjs, app.mjs). Without FUSE, and for ChatGPT, a short shell script unpacks the AppImage first. */
const STARTED = /^(?:-c\nset -eu\n[\s\S]+\nastwerk-mcp\n[\\/][^\n]*\n|[^\n]*\/start\.sh\n\/[^\n]*\n|(?:--disable-warning=ExperimentalWarning\n)?[^\n]*[\\/](?:start|astwerk)\.mjs\n(?:--no-sandbox\n)?)mcp\n--data\n(?:[A-Za-z]:)?[\\/][^\n]*\n--app\n[a-z-]+$/;
/** Exactly what an Astwerk writes, though perhaps another installation or for another data folder. That entry may be pointed here. */
function byAstwerk(app, saved) {
  const entry = plain(saved.mcpServers?.[NAME]);
  return !!entry && isObject(entry.env) && Object.entries(entry.env).every(([name, value]) => ENVIRONMENT[name] === value)
    && STARTED.test(entry.args.join("\n")) && entry.args.at(-1) === app.id && isDeepStrictEqual(saved, pluginSettings(entry));
}
/** Only manage the generated entry and files. A matching name alone says
 * nothing about the owner, and edits made after installation must survive. */
function pluginFiles(app, { command, args, env }) {
  const source = pluginSource(app);
  if (source.startsWith("./..") || path.isAbsolute(source.slice(2))) throw new UserError("Der Ordner von Codex liegt außerhalb des Benutzerordners. Trage Astwerk in ChatGPT bitte von Hand ein.", 409);
  const manifest = path.join(app.plugin, ".codex-plugin", "plugin.json"), config = path.join(app.plugin, ".mcp.json");
  for (const file of [app.file, manifest, config]) refuseLinks(app.root, file);
  const previous = configuration(app.file), known = readJson(app.file, previous);
  const market = Object.keys(known).length ? known : { name: "personal", interface: { displayName: "Personal" } };
  const entry = { name: NAME, source: { source: "local", path: source }, policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" }, category: "Productivity" };
  const plugins = market.plugins === undefined ? [] : market.plugins;
  if (!Array.isArray(plugins) || !plugins.every(isObject)) throw unsupported(app.file);
  const own = plugins.filter(p => p.name === NAME);
  if (own.length > 1 || (own.length && !isDeepStrictEqual(own[0], entry))) throw unsupported(app.file);
  // An empty file is all that remains if Astwerk ended just before it was written (rename.mjs), and nothing in it can be lost.
  const before = configuration(manifest), settings = configuration(config), { version } = readJson(manifest, before);
  if (before?.length && (typeof version !== "string" || !isDeepStrictEqual(readJson(manifest, before), pluginManifest(version)))) throw unsupported(manifest);
  const expected = pluginSettings({ command, args, env }), saved = settings?.length ? readJson(config, settings) : null, elsewhere = !!saved && !isDeepStrictEqual(saved, expected);
  if (elsewhere && !byAstwerk(app, saved)) throw Object.assign(unsupported(config), { elsewhere });
  // ChatGPT only finds this Astwerk if nothing is missing and the version stands for it. Versions of earlier Astwerks carry no mark.
  const mark = /\+([\da-f]+)/.exec(version)?.[1], complete = own.length === 1 && !!before?.length && !!saved && !elsewhere && (!mark || mark === pluginMark(expected));
  return { manifest, config, before, settings, expected, elsewhere, complete, market, previous, entry, version, others: plugins.filter(p => p.name !== NAME) };
}
/** ChatGPT runs its installed copy, even after the AppImage launcher has
 * been repaired. Inspect only Astwerk's own version in the personal list.
 * A cache in an unknown format is no evidence about the connection. */
function pluginCopy(app, context, files) {
  if (!context.start.unpacked || !files.complete || files.market.name !== "personal" || !markedVersion(files.version, files.expected)) return;
  try {
    let cache = path.dirname(app.plugin);
    for (const part of ["cache", "personal", NAME]) {
      cache = path.join(cache, part);
      if (!fs.lstatSync(cache, { throwIfNoEntry: false })?.isDirectory()) return;
    }
    const [version, other] = fs.readdirSync(cache);
    const earlier = pluginSettings(startOf(context, app, true));
    if (other || !(markedVersion(version, files.expected) || markedVersion(version, earlier))) return;
    const folder = path.join(cache, version), config = path.join(folder, ".mcp.json"), manifest = path.join(folder, ".codex-plugin", "plugin.json");
    for (const file of [config, manifest]) refuseLinks(app.root, file);
    if (!isDeepStrictEqual(readJson(manifest), pluginManifest(version))) return;
    const installed = readJson(config);
    if (!markedVersion(version, installed)) return;
    if (isDeepStrictEqual(installed, files.expected)) return { state: "current", version, folder };
    if (isDeepStrictEqual(installed, earlier)) return { state: "stale", version, folder };
  } catch { /* A missing or unreadable copy belongs to ChatGPT. */ }
}
/** The Linux desktop package includes its own Codex. A test home must
 * never invoke the installed desktop program. */
function pluginCli(options = {}) {
  const bundled = "/usr/lib/chatgpt/resources/codex";
  if (!options.home && process.platform === "linux" && fs.existsSync(bundled)) return bundled;
  const cli = findCli("codex", options);
  return cli && path.isAbsolute(cli) && !cli.endsWith(".cmd") ? cli : null;
}
/** Whether the plugin starts something else than this Astwerk, whether a part of it is gone or does not fit, and why it could not be set up. The page says so at once and offers no button that must fail. */
function pluginState(app, context, grant) {
  try {
    const files = pluginFiles(app, startOf(context, app)), copy = grant && pluginCopy(app, context, files);
    return { elsewhere: files.elsewhere, missing: !files.complete || copy?.state === "stale", copy: copy?.state, problem: null };
  } catch (error) { return { elsewhere: !!error.elsewhere, missing: false, problem: error instanceof UserError ? error.message : unreadable(app) }; }
}

/** Only on request, and only for an already active local installation of
 * the old launcher. ChatGPT replaces the copy itself. No grant is issued. */
async function refreshPlugin(db, context, app) {
  const { options = {} } = context, cli = pluginCli(options), codex = appOf("codex", options);
  const check = (state = "stale") => {
    if (app.id !== "chatgpt" || !cli || !context.chatgpt?.available()) throw conflict();
    const grant = grants(db).find(each => each.app === app.id);
    if (!grant) throw conflict();
    const files = pluginFiles(app, startOf(context, app)), copy = pluginCopy(app, context, files);
    if (copy?.state !== state || (state === "current" && copy.version !== files.version)) throw conflict();
    refuseLinks(app.root, codex.file);
    const before = configuration(codex.file);
    if (!before || entryOf(codex, before)) throw conflict();
    for (const dir of [app.plugin, copy.folder]) {
      if (!isDeepStrictEqual(fs.readdirSync(dir).sort(), [".codex-plugin", ".mcp.json"]) ||
          !isDeepStrictEqual(fs.readdirSync(path.join(dir, ".codex-plugin")), ["plugin.json"])) throw conflict();
    }
    return { generation: db.generation(), grant: grant.revision, before, installed: copy.version, version: files.version, manifest: files.before, settings: files.settings, market: files.previous };
  };
  try {
    const snapshot = check(), env = { ...(options.home ? { PATH: process.env.PATH } : process.env), HOME: app.root, CODEX_HOME: path.dirname(codex.file) };
    const call = async (...args) => parseSettings((await run(cli, ["plugin", ...args, "--json"], { env, cwd: app.root, timeout: 15_000 })).stdout);
    const { installed } = await call("list", "--marketplace", "personal");
    const [plugin, other] = installed.filter(each => each.pluginId === "astwerk@personal");
    if (other || plugin?.installed !== true || plugin.enabled !== true || plugin.version !== snapshot.installed ||
        plugin.source?.source !== "local" || plugin.source.path !== app.plugin || !isDeepStrictEqual(snapshot, check())) throw conflict();
    // The CLI owns its settings. Keep the originals and never restore them
    // over a concurrent edit. Only the version of the installed copy may change.
    backup(codex.file, snapshot.before);
    backup(app.file, snapshot.market);
    if (!isDeepStrictEqual(snapshot, check())) throw conflict();
    const result = await call("add", "astwerk@personal");
    if (result.pluginId !== plugin.pluginId || result.version !== snapshot.version ||
        !isDeepStrictEqual(check("current"), { ...snapshot, installed: snapshot.version })) throw conflict();
    return { app: app.id, refreshed: true };
  } catch {
    // Neither program arguments nor errors from Codex belong on the page.
    throw new UserError("Öffne in ChatGPT Desktop Plugins → Persönlich, prüfe die Verbindung mit Astwerk und starte einen neuen lokalen Chat.", 409);
  }
}

/** The plugin is copied by ChatGPT, so it names the program by its full path. `renew` is called before anything changes, if ChatGPT cannot have the copy it needs. */
function writePlugin(app, start, renew) {
  const { manifest, config, before, settings, expected, elsewhere, market, previous, entry, others, complete } = pluginFiles(app, start);
  if (!complete) renew();
  const list = { ...market, plugins: [...others, entry] }, listed = isDeepStrictEqual(readJson(app.file, previous), list);
  const saved = listed ? null : backup(app.file, previous);
  // Beside the list, because ChatGPT copies the folder of the plugin as it is.
  if (elsewhere) {
    fs.mkdirSync(path.dirname(app.file), { recursive: true, mode: 0o700 });
    backup(path.join(path.dirname(app.file), `${NAME}.mcp.json`), settings);
  }
  const enlist = () => { if (!listed) writeJson(app.file, list, previous); };
  // The other Astwerk stays in place until all else is done. A new plugin is only listed once it is whole.
  if (elsewhere) enlist();
  writeJson(config, expected, settings);
  // After what it stands for: with the version, ChatGPT may take its copy at any moment.
  writeJson(manifest, pluginManifest(pluginVersion(expected)), before);
  if (!elsewhere) enlist();
  // The other Astwerk may have disconnected at the same moment and taken a part along.
  if (!pluginFiles(app, start).complete) throw new UserError("Die Konfiguration wurde inzwischen geändert. Bitte erneut prüfen.", 409);
  // The form for a list on this computer. With plugins/install, ChatGPT drops every list that is not OpenAI's own, without a word (26.1218).
  return { saved, link: `codex://plugins/${NAME}?marketplacePath=${encodeURIComponent(app.file)}` };
}
/** The settings of an app that adds and removes our entry with its own command. */
function besides(bytes, codex) {
  if (codex) return codexSettings(bytes);
  const settings = bytes?.length ? parseSettings(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) : {}, { [NAME]: entry, ...servers } = settings.mcpServers ?? {};
  return { entry, servers, rest: { ...settings, mcpServers: servers } };
}
/** Nothing may differ but our entry, which is gone: only then may the previous file come back as a whole. */
function onlyRemoved(before, after, codex) {
  try {
    const old = besides(before, codex), current = besides(after, codex);
    return !!old.entry && !current.entry && isDeepStrictEqual(old.rest, current.rest);
  } catch { return false; }
}
/** The servers Claude Code keeps for single folders. */
const ofFolders = ({ projects }) => new Map(Object.entries(projects ?? {}).filter(([, each]) => Object.keys(each?.mcpServers ?? {}).length).map(([folder, each]) => [folder, each.mcpServers]));
/** What the command must leave alone: the servers of others, and nothing disappears. Claude Code itself may save in between, its first start and
 * every running session do. After an update of its own it also moves single settings into another file (2.1.358), but never those two. */
function othersKept(before, after, codex) {
  try {
    const old = besides(before, codex), current = besides(after, codex);
    if (codex) return old.rest === current.rest;
    const moves = old.rest.migrationVersion !== current.rest.migrationVersion;
    return isDeepStrictEqual([old.servers, ofFolders(old.rest)], [current.servers, ofFolders(current.rest)])
      && Object.keys(old.rest).every((key) => Object.hasOwn(current.rest, key) || (moves && !["projects", "oauthAccount"].includes(key)));
  } catch { return false; }
}

/** Commands of the app itself add and remove entries in files it keeps to itself. */
async function viaCli(app, options, add, expected) {
  const cli = findCli(app.cli, options), [command, ...first] = (cli && commandOf(cli)) ?? [], codex = app.format === "codex";
  if (!command) throw new UserError(`${app.name} ist auf diesem Rechner nicht zu finden.`, 409);
  // With another home folder (tests, development) the command sees nothing of the real settings.
  const env = { ...(options.home ? { PATH: process.env.PATH ?? "", HOME: options.home } : process.env), ...(codex && { CODEX_HOME: path.dirname(app.file) }), ...(first.length && process.versions.electron && { ELECTRON_RUN_AS_NODE: "1" }) };
  // Next to a program from npm lies the Node that it asks for.
  if (process.platform !== "win32") env.PATH = [path.dirname(cli), env.PATH, ...SHARED].filter(Boolean).join(path.delimiter);
  const call = (args) => run(command, [...first, "mcp", ...args], { timeout: 30_000, env, windowsHide: true });
  const before = configuration(app.file), old = entryOf(app, before);
  if (!add && (!old || old.folders || !matches(old, expected))) return;
  if (codex && add) fs.mkdirSync(path.dirname(app.file), { recursive: true, mode: 0o700 });
  // The lookup, the backup and rollback all refer to the same snapshot.
  // A CLI owns its file, so check again immediately before each hand-off.
  const target = before && fs.realpathSync.native(app.file), saved = backup(app.file, before);
  const unchanged = bytes => isDeepStrictEqual(configuration(app.file), bytes)
    && (!target || (bytes ? fs.realpathSync.native(app.file) : app.file) === target);
  if (!unchanged(before)) {
    if (!add) return;
    throw conflict();
  }
  let removed;
  try {
    // Codex replaces an entry in one step. Without a step in between nothing is lost if Astwerk ends right now.
    if (old && !old.folders && !(codex && add)) {
      await call(codex ? ["remove", NAME] : ["remove", "-s", "user", NAME]);
      removed = configuration(app.file);
      const left = entryOf(app, removed);
      if ((left && !left.folders) || !othersKept(before, removed, codex)) throw new Error();
    }
    if (add) {
      if (removed !== undefined && !unchanged(removed)) throw conflict();
      await call(["add", ...(codex ? [] : ["--transport", "stdio", "-s", "user"]), NAME, ...Object.entries(add.env).flatMap(([name, value]) => [codex ? "--env" : "-e", `${name}=${value}`]), "--", add.command, ...add.args]);
      const current = configuration(app.file), installed = entryOf(app, current);
      if (!installed || installed.folders || !matches(installed, add) ||
          !othersKept(removed === undefined ? before : removed, current, codex)) throw new Error();
      // Codex wrote the entry anew, without the tools somebody allowed there for good. For the same Astwerk they stay allowed.
      const tools = codex && old && sameAstwerk(old, add) ? Object.entries(old.tools).filter(([name]) => !Object.hasOwn(installed.tools, name)) : [];
      if (tools.length) try { replace(app.file, allowTools(current, Object.fromEntries(tools)), current); } catch { /* Codex asks once more, all else works. */ }
    }
  } catch {
    // Keep an ambiguous file and the backup. Never echo a CLI's stderr:
    // it may contain private configuration or program arguments.
    if (saved && old && !old.folders) {
      try {
        const current = configuration(app.file);
        if (!before.equals(current ?? Buffer.alloc(0))) {
          const same = removed === undefined || isDeepStrictEqual(current, removed);
          if (!same || !unchanged(current) || !onlyRemoved(before, current, codex)) throw new Error();
          replace(target, before, current);
        }
      } catch { throw new UserError(`${app.name} hat die Konfiguration geändert. Vorherige Fassung: ${saved}`, 502); }
    }
    if (saved) throw new UserError(`${app.name} konnte nicht verbunden werden. Vorherige Fassung: ${saved}`, 502);
    throw new UserError(`${app.name} hat die Änderung abgelehnt. Bitte die Konfiguration prüfen.`, 502);
  }
  return saved;
}
function writeEntry(app, entry, expected) {
  if (app.boxed) refuseLinks(app.boxed, app.file); // the app itself can put one there
  const before = configuration(app.file), config = readJson(app.file, before), key = app.format === "servers" ? "servers" : "mcpServers";
  if (config[key] !== undefined && !isObject(config[key])) throw unsupported(app.file);
  const current = plain(config[key]?.[NAME]);
  if (!entry && (!current || !matches(current, expected))) return;
  if (config[key]?.[NAME] !== undefined && !current) throw unsupported(app.file);
  const { [NAME]: _, ...others } = config[key] ?? {}, saved = backup(app.file, before);
  writeJson(app.file, { ...config, [key]: entry ? { ...others, [NAME]: { ...(key === "servers" && { type: "stdio" }), ...entry } } : others }, before);
  return saved;
}

// ── The board's side ────────────────────────────────────────

const extensionPath = (db) => path.join(db.dir, "verbindungen", "Astwerk.mcpb");
// Older grants did not say how Claude was set up. A leftover bundle must
// never hide a missing or changed entry after choosing the direct route.
function installedState(db, context, app, entry, grant, plugin) {
  if (entry?.folders) return "nur-ordner";
  if (entry && sameCommand(entry, context.start)) return "ohne-auswahl";
  const start = startOf(context, app);
  // ChatGPT works with a copy of its own. Whatever is missing here comes back when it is opened again with what is allowed already.
  if (plugin && grant && !plugin.elsewhere) return grant.started && !plugin.missing ? "verbunden" : "wartet";
  if (app.kind === "extension" && grant && (grant.extension ?? !entry)) {
    if (!extensionMatches(db, start)) return "anderer-stand";
  } else {
    if (!entry) return "fehlt";
    if (!matches(entry, entryStart(context, app))) return "anderer-stand";
  }
  if (!grant) return "fehlt";
  return app.kind && !grant.started ? "wartet" : "verbunden";
}
/** Every app with its state. An extension or plugin counts as connected once the app has started it. */
function appStatus(db, context, preparing) {
  const { options } = context, problems = new Map(), allowed = new Map(grants(db, problems).map((grant) => [grant.app, grant]));
  const list = appsOf(options).map((app) => {
    const cli = app.cli ? findCli(app.cli, options) : null, grant = allowed.get(app.id), { entry, problem: configProblem } = lookUp(app);
    const plugin = app.kind === "plugin" ? pluginState(app, context, grant) : null;
    const problem = problems.get(app.id) ?? problems.get("*") ?? configProblem ?? (grant ? null : plugin?.problem ?? null);
    // The folder of Codex also comes with ChatGPT Desktop, which gets the plugin. On its own it is no Codex that could be connected.
    const chatgpt = !!context.chatgpt?.available(), installed = app.kind === "plugin" ? chatgpt : !!cli || (app.format === "claude-code" ? fs.existsSync(app.file) : !(app.id === "codex" && chatgpt) && present(app));
    const known = problem ? "unlesbar" : installedState(db, context, app, entry, grant, plugin);
    const moved = known === "anderer-stand" && grant ? movedFrom(app.kind === "extension" && (grant.extension ?? !entry) ? bundledEntry(db) : entry, entryStart(context, app)) : null, state = moved ? "verschoben" : known;
    return { id: app.id, name: app.name, vendor: app.vendor, kind: app.kind ?? "entry", file: app.file, installed,
      ...(preparing && app.confined && grant && entry && matches(entry, startOf(context, app, true)) && { preparing: true }),
      ...(plugin?.copy && { pluginCopy: plugin.copy }),
      ...(app.kind === "extension" && state === "wartet" && (grant?.extension ?? !entry) && { extensionFile: extensionPath(db) }),
      state, problem, ...(moved && { movedFrom: moved }), ...(problems.has(app.id) && { invalidGrant: true }), entry: !!entry, restart: !!app.restart, folders: entry?.folders ?? 0, match: app.clients.map(({ source, flags }) => [source, flags]), canWrite: app.cli ? !!cli : true };
  });
  // ChatGPT also reads the settings of Codex. An Astwerk there goes before its own plugin of that name (26.1218), even one that nobody here can make out. So it works as Codex does, with the same rights.
  const chatgpt = list.find(({ id }) => id === "chatgpt"), codex = list.find(({ id }) => id === "codex"), { entry, problem } = lookUp(appOf("codex", options));
  if (chatgpt.installed && (entry || problem)) Object.assign(chatgpt, { through: codex.id, state: codex.state, problem: codex.problem });
  else if (chatgpt.installed && chatgpt.pluginCopy === "stale") chatgpt.canRefresh = !!pluginCli(options);
  return list;
}

/** Hands Claude its extension; nothing else is opened with the system's associations. `program`: what takes it on Windows. */
export async function openWithSystem(target, { program, platform = process.platform, tools } = {}) {
  if (!path.isAbsolute(target) || !target.endsWith(".mcpb")) return false;
  // Many Linux systems do not know the ending and would take the file for an archive. Which app takes extensions of Claude, they do know.
  if (platform === "linux") return openAs("application/vnd.anthropic.mcpb", target, { tools });
  if (platform === "win32") return !!program && await (tools?.launch ?? launch)(program, [target]);
  return launch("open", [target]);
}

/** Opened straight from the disk image or its download folder, macOS runs the app in a place that is gone later. */
const passing = ({ command }, platform = process.platform) => platform === "darwin" && /^\/Volumes\/Astwerk[^/]*\/|\/AppTranslocation\//.test(command);

/** Without anything to start, the script only prepares its copy. A chat that had to wait for that might give up first. */
const unpack = ({ start: { unpacked: [script, image] }, options }) => run("/bin/sh", [script, image], { timeout: 120_000, env: { ...process.env, ...(options?.home && { HOME: options.home }) } })
  .catch(({ stderr, message }) => { throw new UserError(stderr?.trim().split("\n").at(-1) || message, 409); });
/** After an update the copy is there before a chat needs it. Up to 0.4.0-beta.4 ChatGPT and Codex were told to mount the AppImage. What is still exactly like that gets the command that works. */
async function keepUp(db, context) {
  const { start, options = {} } = context, allowed = () => { const ids = grants(db).map(({ app }) => app); return appsOf(options).filter(({ id, confined }) => confined && ids.includes(id)); };
  if (!start.unpacked || !allowed().length) return;
  await unpack(context);
  // Asked again: meanwhile somebody may have disconnected one of them.
  for (const app of allowed()) try {
    const { entry } = lookUp(app), next = startOf(context, app);
    if (!entry || !matches(entry, startOf(context, app, true))) continue;
    if (app.cli) await viaCli(app, options, next); else writePlugin(app, next, () => forgetStart(db, app.id));
  } catch (error) { console.error(error); }
}

/** Allows the app what the person chose, and sets Astwerk up in it. `way: "entry"` avoids Claude's extension. An entry that is there is renewed or taken over, unless this permission came with the extension. */
async function connectApp(db, context, { app: id, access, way: chosen }) {
  const { options = {}, open } = context, app = appOf(id, options), start = startOf(context, app), done = { app: app.id, backup: null, restart: !!app.restart };
  const way = chosen ?? (grants(db).find((grant) => grant.app === app.id)?.extension !== true && lookUp(app).entry ? "entry" : undefined);
  if (passing(start, options.platform)) throw new UserError(`Astwerk läuft noch aus dem geladenen Paket. Beende es, zieh es in den Ordner „Programme“, öffne es dort und verbinde dann ${app.name}.`, 409);
  // An installer, file association or a second setup can change the entry
  // while this request is pending. Recheck it when publishing the grant.
  const bundle = app.kind === "extension" && way !== "entry";
  const verifyClient = () => {
    if (bundle) {
      if (extensionMatches(db, start)) return;
    } else if (app.kind === "plugin") {
      if (pluginFiles(app, start).complete) return;
    } else {
      const entry = entryOf(app);
      if (entry && !entry.folders && matches(entry, entryStart(context, app))) return;
    }
    throw conflict();
  };
  const commit = prepareGrant(db, app.id, access, { reuse: true, extension: way !== "entry", verifyClient });
  const install = async () => {
    if (app.confined && context.start.unpacked) await unpack(context);
    if (bundle) {
      // Claude keeps starting what it installed before. Only a start of the new extension proves that it is there.
      if (!extensionMatches(db, start)) forgetStart(db, app.id);
      const file = writeConnectionFile(db, "Astwerk.mcpb", extension(start));
      return { ...done, file, opened: present(app) && await open(file, { program: app.program }) };
    }
    if (app.kind === "plugin") {
      const { saved, link } = writePlugin(app, start, () => forgetStart(db, app.id));
      return { ...done, file: app.plugin, backup: saved, link, opened: !!(link && await context.chatgpt?.open(link)) };
    }
    const next = entryStart(context, app), earlier = app.kind === "extension" ? entryOf(app) : null;
    // Claude reads its entries only when it starts, and goes on with the earlier one until then.
    if (app.kind === "extension" && !(earlier && matches(earlier, next))) forgetStart(db, app.id);
    return { ...done, file: app.file, backup: app.cli ? await viaCli(app, options, start) : writeEntry(app, next), restart: done.restart || app.kind === "extension" };
  };
  try {
    const result = await install();
    commit();
    return result;
  } catch (error) {
    if (error instanceof SyntaxError || ["EACCES", "EPERM", "EROFS", "EISDIR", "ENOTDIR"].includes(error.code))
      throw new UserError(unreadable(app), 409);
    throw error;
  }
}
/** Withdraws the permission first; cleaning up in the app comes after and may fail. Then the other places are still cleaned up. */
async function disconnectApp(db, context, id) {
  revoke(db, id);
  const app = appOf(id, context.options), failed = [];
  for (const place of [{}, ...(app.others ?? [])]) await cleanUp({ ...app, ...place }, context).catch((error) => failed.push(error));
  if (failed.length) throw failed[0];
}
async function cleanUp(app, context) {
  const { options = {} } = context, { entry } = lookUp(app), here = entryStart(context, app);
  if (!entry || entry.folders) return;
  // What this Astwerk wrote before an update, or before somebody moved it, is as much its own, and would fail in the app for ever.
  if (![here, startOf(context, app, true)].some((start) => matches(entry, start)) && !movedFrom(entry, here)) return;
  const own = { command: entry.command, args: entry.args, env: entry.env };
  if (app.format !== "marketplace") return app.cli ? viaCli(app, options, null, own) : writeEntry(app, null, own);
  let files;
  try { files = pluginFiles(app, own); }
  catch (error) { if (error instanceof UserError) return; throw error; }
  const { manifest, config, before, settings, elsewhere, market, previous, others } = files;
  // Another Astwerk may take the plugin over at any moment. From then on nothing of it is ours to remove.
  const ours = () => !elsewhere && isDeepStrictEqual(configuration(config), settings);
  if (others.length < market.plugins?.length && ours()) {
    backup(app.file, previous);
    try {
      const written = writeJson(app.file, { ...market, plugins: others }, previous);
      // If it was taken over in between, the other Astwerk gets its place in the list back.
      if (!ours()) replace(app.file, previous, written);
    } catch (error) { if (ours()) throw error; }
  }
  for (const [file, bytes] of [[manifest, before], [config, settings]])
    if (bytes && isDeepStrictEqual(configuration(file), bytes) && ours()) fs.unlinkSync(file);
  for (const dir of [path.dirname(manifest), app.plugin]) if (fs.existsSync(dir) && !fs.readdirSync(dir).length) fs.rmdirSync(dir);
}

/** Starts Astwerk like the app would and asks for its tools. Runs only what Astwerk itself wrote. */
async function testApp(db, context, id) {
  const { options = {} } = context, app = appOf(id, options), start = startOf(context, app), { entry, problem } = lookUp(app);
  if (problem) throw new UserError(problem, 409);
  const grant = grants(db).find(grant => grant.app === app.id);
  const state = installedState(db, context, app, entry, grant);
  if (state === "fehlt" || state === "nur-ordner") throw new UserError(`${app.name} hat noch keinen Astwerk-Eintrag für alle Sitzungen.`, 409);
  if (state !== "verbunden" && state !== "wartet") throw new UserError(`Der Eintrag von ${app.name} startet ein anderes Astwerk oder verwendet andere Einstellungen.`, 409);
  const began = Date.now(), generation = db.generation();
  try {
    const result = await probe({ ...start, args: [...start.args, "--test"] });
    const now = grants(db).find(grant => grant.app === app.id), latest = lookUp(app);
    if (!now || latest.problem || generation !== db.generation() || now.revision !== grant.revision ||
        now.write !== grant.write || now.history !== grant.history || !isDeepStrictEqual(now.projects, grant.projects) ||
        !["verbunden", "wartet"].includes(installedState(db, context, app, latest.entry, now)))
      throw new Error("Die Verbindung hat sich während des Tests geändert. Bitte erneut prüfen.");
    return { ok: true, app: app.id, ...result, ms: Date.now() - began };
  }
  catch (error) { return { ok: false, app: app.id, error: String(error.message).split("\n")[0].slice(0, 300) }; }
}
/** The shortest conversation that proves a server works: { tools, server }. */
function probe({ command, args, env }, timeout = 20_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const timer = setTimeout(() => end(new Error("Keine Antwort innerhalb von 20 Sekunden.")), timeout), send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    let log = "", server, finished = false;
    function end(error, value) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.kill();
      if (error) reject(error); else resolve(value);
    }
    const invalid = () => end(new Error("Astwerk hat eine ungültige Antwort auf den Verbindungstest gesendet."));
    child.stdin.on("error", () => {});
    child.stderr.on("data", (chunk) => { log = (log + chunk).slice(-2000); });
    child.once("error", (error) => end(error));
    child.once("close", () => end(new Error(log.split("\n").find((line) => /Error|Fehler/.test(line)) ?? (log.trim() || "Der Prozess endete ohne Meldung."))));
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (finished) return;
      let message;
      try { message = parseSettings(line); } catch { return end(new Error("Astwerk hat etwas anderes als das Protokoll ausgegeben.")); }
      if (message?.jsonrpc !== "2.0" || message.id !== (server ? 2 : 1)) return invalid();
      if ("error" in message) return typeof message.error?.message === "string" ? end(new Error(message.error.message)) : invalid();
      if (!server) {
        const info = message.result?.serverInfo;
        if (info?.name !== "astwerk" || info.version !== VERSION || message.result.protocolVersion !== "2025-06-18") return invalid();
        server = info.version;
        send({ method: "notifications/initialized" });
        send({ id: 2, method: "tools/list" });
        return;
      }
      const tools = message.result?.tools;
      if (!Array.isArray(tools) || !tools.length || !tools.every(tool => typeof tool?.name === "string" && tool.name && tool.inputSchema?.type === "object")
          || !tools.some(tool => tool.name === "list_projects") || new Set(tools.map(tool => tool.name)).size !== tools.length) return invalid();
      end(null, { tools: tools.length, server });
    });
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "astwerk-verbindungstest", version: VERSION } } });
  });
}

/**
 * `context`: { start: { command, args, env } of this Astwerk over stdio, with { unpacked } for apps that let nobody mount an AppImage, open(target),
 * options: { home, env, platform } of the apps, sandbox: folder that stands in for the home folder }.
 */
export function connector(db, context) {
  const { browser } = context;
  let preparing, refreshing = false;
  const describe = (grant) => {
    if (grant.app === WEB) return { ...grant, name: "ChatGPT Web", vendor: "OpenAI" };
    const { name = grant.app, vendor } = appsOf(context.options).find(({ id }) => id === grant.app) ?? {};
    return { ...grant, name, vendor };
  };
  function withSkills() {
    const allowed = grants(db).map(describe);
    if (!skillsOn() || !allowed.length) return allowed;
    let installed;
    try { installed = skillCatalog(); } catch { /* Installation problems have their own diagnostic. */ }
    return allowed.map(grant => {
      const visible = installed?.allowed(grant);
      const skills = deliveryStatus(sentSkills(db, grant.app), visible).filter(s => !visible || visible.some(skill => skill.name === s.name));
      return { ...grant, skills };
    });
  }
  const state = () => ({
    generation: db.generation(), publicUrl: null, ...browser?.state(), webSeen: null, requests: [], web: [], sandbox: context.sandbox ?? null,
    apps: appStatus(db, context, !!preparing), grants: withSkills(),
    clients: db.all("SELECT name, first_seen AS firstSeen, last_seen AS lastSeen, calls FROM clients ORDER BY last_seen DESC"),
    start: passing(context.start, context.options?.platform) ? null : { command: context.start.command, args: context.start.args, env: context.start.env ?? {} },
  });
  return {
    state, pair: browser?.pair, test: (id) => testApp(db, context, id),
    keepUp: () => preparing ??= keepUp(db, context).finally(() => { preparing = null; }),
    async connect(request) {
      if (request.way !== "refresh") return connectApp(db, context, request);
      if (request.access !== undefined || request.app !== "chatgpt" || preparing || refreshing) throw conflict();
      refreshing = true;
      try { return await refreshPlugin(db, context, appOf("chatgpt", context.options)); }
      finally { refreshing = false; }
    },
    async disconnect(id, expected) {
      checkRemoval(db, id, expected, id === WEB ? browser?.state().browser.pendingRevision : undefined);
      if (id === WEB && browser) await browser.disconnect();
      else await disconnectApp(db, context, id);
      return state();
    },
  };
}
