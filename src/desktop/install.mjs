// How an installed Astwerk puts a new version in its own place. The package has
// been checked against its signature before (src/server/updates.mjs). Its path
// stays the same, so the entries in Claude and ChatGPT keep working.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const writable = (folder) => { try { fs.accessSync(folder, fs.constants.W_OK); return true; } catch { return false; } };
/**
 * Linux: the AppImage that this program runs from, or null. An editor that is an AppImage itself hands its variables on to whatever its
 * terminal starts. Taken for ours, an unpacked Astwerk would put itself in the place of that editor with the next update.
 */
export function ownImage({ APPIMAGE, APPDIR } = process.env, program = process.execPath) {
  try { return APPIMAGE && APPDIR && path.isAbsolute(APPIMAGE) && program.startsWith(fs.realpathSync(APPDIR) + path.sep) ? APPIMAGE : null; } catch { return null; }
}

/** Linux: an AppImage is a single file. It is replaced in one step while the old one keeps running. */
export const appImage = (target, leave) => ({ kind: "AppImage", async run(file, { check, restart }) {
  const next = `${target}.${randomUUID()}.neu`, original = fs.lstatSync(target, { bigint: true });
  if (!original.isFile() || original.nlink !== 1n) throw new Error("Unbekannte AppImage-Datei");
  fs.copyFileSync(file, next, fs.constants.COPYFILE_EXCL);
  try {
    fs.chmodSync(next, (Number(original.mode) & 0o777) | 0o100);
    await check(next); // the very bytes that will run
    const current = fs.lstatSync(target, { bigint: true });
    if (original.dev !== current.dev || original.ino !== current.ino || original.ctimeNs !== current.ctimeNs)
      throw new Error("AppImage wurde zwischenzeitlich geändert");
    fs.renameSync(next, target);
  } finally { fs.rmSync(next, { force: true }); }
  if (restart) leave(target);
} });
/**
 * Starts a program once the process `pid` has ended: two running Astwerks would argue about the same folder. Electron's own restart
 * does not outlive an AppImage. What this process has open must not pass on, or the old AppImage would stay mounted.
 */
export function startAfter(pid, program, args) {
  const { APPIMAGE: _, APPDIR: _dir, ARGV0: _name, OWD: _folder, ...env } = process.env;
  const script = 'for fd in /proc/$$/fd/*; do fd=${fd##*/}; ((fd > 2)) && eval "exec $fd>&-"; done 2>/dev/null; for ((n = 0; n < 300; n++)); do kill -0 "$1" 2>/dev/null || break; sleep 0.1; done; shift; exec "$@"';
  spawn("bash", ["-c", script, "astwerk", String(pid), program, ...args], { detached: true, stdio: "ignore", env }).unref();
}

/** Tells the entry that Astwerk wrote from one that somebody else did. */
const MARK = "X-Astwerk-AppImage=true";
/**
 * Linux: nobody installs an AppImage, so the system knows neither its name nor its symbol. The dock shows a gear, and whoever has closed the
 * window has to find the file again. So Astwerk puts itself among the apps, as its installer does on Windows. The entry disappears with the
 * file (TryExec), and an Astwerk that was moved takes it along. `share`: where this person's apps and symbols are described.
 */
export function listAmongApps(image, symbol, share) {
  const folder = path.join(share, "applications"), file = path.join(folder, "astwerk.desktop"), picture = path.join(share, "icons", "hicolor", "512x512", "apps", "astwerk.png");
  const entries = fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => name.endsWith(".desktop")) : [];
  // Something else than a file could keep Astwerk waiting for ever, and no entry is that long.
  const read = (name) => { try { const place = path.join(folder, name), stat = fs.statSync(place); return stat.isFile() && stat.size < 1e6 ? fs.readFileSync(place, "utf8") : ""; } catch { return ""; } };
  /** In one step: never through a link to somewhere else, and nothing half is left where the disk is full. */
  const put = (place, content) => {
    const next = `${place}.${randomUUID()}.neu`;
    try { fs.writeFileSync(next, content, { flag: "wx" }); fs.renameSync(next, place); } finally { fs.rmSync(next, { force: true }); }
  };
  // A value takes a backslash for a backslash. Within the quotes of a command four signs need one before that, and a percent sign stands for something to fill in.
  const value = (text) => text.replaceAll("\\", "\\\\"), command = value(`"${image.replace(/["`$\\]/g, "\\$&")}"`).replaceAll("%", "%%");
  // Something leads to this file already: an earlier start, a program that looks after AppImages, or an entry that the person hid.
  if (/[\0-\x1f]/.test(image) || entries.some((name) => read(name).includes(value(image)))) return;
  if (fs.lstatSync(file, { throwIfNoEntry: false })) {
    const before = read("astwerk.desktop"), [, place = ""] = /^TryExec=(.*)$/m.exec(before) ?? [];
    if (!before.includes(MARK) || /^(?:Hidden|NoDisplay)=true/m.test(before) || fs.existsSync(place.replaceAll("\\\\", "\\"))) return;
  }
  for (const dir of [folder, path.dirname(picture)]) fs.mkdirSync(dir, { recursive: true });
  put(picture, fs.readFileSync(symbol));
  put(file, ["[Desktop Entry]", "Type=Application", "Name=Astwerk", "Comment=Local workspace for knowledge work with AI apps", "Comment[de]=Arbeitsplatz für Wissensarbeit mit KI-Apps, auf dem eigenen Rechner",
    `Exec=${command}`, `TryExec=${value(image)}`, `Icon=${value(picture)}`, "Terminal=false", "Categories=Office;", "StartupWMClass=astwerk", MARK, ""].join("\n"));
}

/** Windows: the installer waits for Astwerk to close, then replaces it and starts it again if asked to. */
export const setup = (leave, start = spawn) => ({ kind: "exe", async run(file, { restart }) {
  const child = start(file, ["--updated", "/S", ...(restart ? ["--force-run"] : [])], { detached: true, stdio: "ignore" });
  await new Promise((resolve, reject) => { child.once("error", reject); child.once("spawn", resolve); });
  child.unref();
  if (restart) leave();
} });

/**
 * macOS: Squirrel replaces the app and also insists that both versions carry the same Apple signature.
 * It only takes addresses, so it gets the checked package from this process, under a name nobody else knows.
 */
export const squirrel = (native) => ({ kind: "zip", run: (file, { restart }) => new Promise((resolve, reject) => {
  const name = `/${randomUUID()}`, server = http.createServer((req, res) => {
    if (req.url === `${name}.json`) { res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ url: `${base()}.zip` })); }
    if (req.url !== `${name}.zip`) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "Content-Type": "application/zip", "Content-Length": fs.statSync(file).size });
    fs.createReadStream(file).pipe(res);
  }), base = () => `http://127.0.0.1:${server.address().port}${name}`;
  const done = (settle, value) => { native.off("error", failed); native.off("update-downloaded", replaced); server.close(); server.closeAllConnections(); settle(value); };
  const failed = (error) => done(reject, error), replaced = () => { done(resolve); if (restart) setTimeout(() => native.quitAndInstall(), 200); };
  native.on("error", failed);
  native.on("update-downloaded", replaced);
  server.once("error", failed);
  server.listen(0, "127.0.0.1", () => { native.setFeedURL({ url: `${base()}.json` }); native.checkForUpdates(); });
}) });

/** The way that fits this installation, or null where Astwerk was not installed as an app of its own. */
export function installerFor({ packaged, native, leave, platform = process.platform, env = process.env, program = process.execPath }) {
  if (!packaged) return null;
  if (platform === "linux") { const image = ownImage(env, program); return image && writable(path.dirname(image)) ? appImage(image, leave) : null; }
  if (platform === "win32") return fs.existsSync(path.join(path.dirname(program), "Uninstall Astwerk.exe")) ? setup(leave) : null;
  // Opened from the disk image or its download folder, macOS runs the app from a place that cannot be written to.
  return platform === "darwin" && !/^\/Volumes\/|\/AppTranslocation\//.test(program) ? squirrel(native) : null;
}
