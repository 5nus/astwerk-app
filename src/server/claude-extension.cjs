// What Claude Desktop installs as its extension: it starts the Astwerk of this
// computer and holds nothing itself. The first argument is the program, the
// rest is for that program. env.json has the variables it needs; in the
// manifest they would also reach Claude's own Node, which cannot start then.
const { execFileSync, spawn } = require("node:child_process"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");

// Claude's Node comes with Electron, which takes an app.asar for a folder and could remove only half of a copy.
process.noAsar = true;
const HOUR = 3_600_000;
/** An Astwerk that runs from a folder needs its files as long as it runs. */
function inUse(folder) {
  const real = fs.realpathSync(folder) + path.sep;
  return fs.readdirSync("/proc").some((pid) => { try { return fs.readlinkSync(`/proc/${pid}/exe`).startsWith(real); } catch { return false; } });
}
function remove(folder) {
  try { if (!inUse(folder)) fs.rmSync(folder, { recursive: true, force: true }); } catch { /* the next start tries again */ }
}
/** An AppImage cannot be mounted in a Flatpak. It is unpacked there, once for each version. */
function unpacked(image) {
  const { size, mtimeMs } = fs.statSync(image), shelf = path.join(os.homedir(), ".cache", "astwerk-appimage"), folder = path.join(shelf, `${size}-${Math.trunc(mtimeMs)}`);
  if (!fs.existsSync(folder)) {
    fs.mkdirSync(shelf, { recursive: true, mode: 0o700 });
    // It would not say that files are cut short on a full disk.
    const { bavail, bsize } = fs.statfsSync(shelf);
    if (bavail * bsize < size * 4) throw new Error(`not enough space in ${shelf}`);
    const fresh = fs.mkdtempSync(path.join(shelf, "new-"));
    try {
      execFileSync(image, ["--appimage-extract"], { cwd: fresh, stdio: "ignore" });
      fs.renameSync(path.join(fresh, "squashfs-root"), folder);
    } catch (error) {
      if (!fs.existsSync(folder)) throw error; // otherwise another start was faster
    } finally { remove(fresh); }
  }
  // Earlier versions and what an interrupted start left, but nothing that another start unpacks at this moment.
  for (const other of fs.readdirSync(shelf).map((name) => path.join(shelf, name)))
    if (other !== folder && Date.now() - fs.statSync(other, { throwIfNoEntry: false })?.mtimeMs > HOUR) remove(other);
  return folder;
}

const [command, ...args] = process.argv.slice(2);
let copy, answered = false;
/** A copy that does not even answer may be damaged, unless another Astwerk runs from it. The next start unpacks it again. */
function end(code) {
  if (copy && !answered) remove(copy);
  process.exit(code);
}
function giveUp(error) {
  console.error(error.code === "ENOENT" && !copy ? `Astwerk was not found at ${command}. Open Astwerk and connect Claude again.` : `Astwerk did not start from ${command}: ${error.message}`);
  end(1);
}
try { if (/\.AppImage$/i.test(command) && (fs.existsSync("/.flatpak-info") || !fs.existsSync("/dev/fuse"))) copy = unpacked(command); }
catch (error) { giveUp(error); }
// Claude only imitates stdin and stdout here. A program that inherits them never sees a message.
const child = spawn(copy ? path.join(copy, "AppRun") : command, args, { env: { ...process.env, ...require("./env.json") }, stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
child.on("error", giveUp);
child.on("close", (code) => end(code ?? 1));
child.stdin.on("error", () => {}); // it ended before the last message
child.stdout.once("data", () => { answered = true; });
// Once Claude ends this process, its stdin closes, and Astwerk finishes by itself.
process.stdin.pipe(child.stdin);
child.stdout.pipe(process.stdout);
