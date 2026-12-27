// Opens stored files in processes of their own, so that a huge, slow or hostile
// one costs at most such a process: never the app, its memory or its disk. The
// process may read files but not write any or start other programs. It takes
// one task after the other and ends when there has been nothing to do for a while.
import { execFile, fork } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { UserError } from "./errors.mjs";
import { limiter } from "./limiter.mjs";
import { MiB, alpha } from "./limits.mjs";

const small = Math.min(os.totalmem(), process.constrainedMemory() || Infinity) <= 3072 * MiB, hosted = alpha();
/** MiB for the objects of a process, and for all it holds: pictures and file contents do not count as objects. */
const [HEAP, MEMORY] = hosted ? [128, 224] : small ? [384, 1024] : [512, 1536];
const REST = 60_000, WATCH = 100;
const inTurn = hosted ? limiter(1, 4, "Dokumentverarbeitung ausgelastet. Bitte gleich erneut versuchen.", { status: 429, fair: true })
  : limiter(small ? 1 : 2, 32, "Es werden gerade viele Vorschauen erstellt. Bitte gleich erneut versuchen.");
const DOCUMENT = { seconds: 45, slow: "Das Dokument braucht zu lange zum Lesen. Bitte das Original öffnen.", lost: "Das Dokument ist für die Vorschau zu umfangreich oder beschädigt." };
const PICTURE = { seconds: 30, slow: "Die Vorschau hat zu lange gedauert.", lost: "Die Vorschau konnte nicht erstellt werden (zu groß oder beschädigt)." };

const running = new Set(), idle = [];
process.once("exit", () => { for (const { child } of running) child.kill("SIGKILL"); });

// A busy parser may never get to handle IPC disconnect. Where available,
// ask Linux to stop it even when the board itself dies without exit handlers.
// Check the fixed system helper just once, without blocking the board.
const helper = "/usr/bin/setpriv", options = ["--no-new-privs", "--pdeathsig", "KILL", "--"];
let support;
function parentSignal() {
  if (process.platform !== "linux") return false;
  return support ??= new Promise(resolve => {
    execFile(helper, [...options, "/usr/bin/true"], { env: {}, timeout: 1000, killSignal: "SIGKILL" }, error => resolve(!error));
  });
}

function start(linked) {
  const { SystemRoot } = process.env;
  const execArgv = [`--max-old-space-size=${HEAP}`, "--permission", "--allow-fs-read=*", "--allow-addons"];
  if (linked) execArgv.unshift(...options, process.execPath);
  const child = fork(new URL("./reader-process.mjs", import.meta.url), [], { serialization: "advanced", stdio: ["ignore", "ignore", "ignore", "ipc"],
    execPath: linked ? helper : process.execPath, execArgv,
    env: { ELECTRON_RUN_AS_NODE: "1", ASTWERK_READER_PARENT: String(process.pid), ...(SystemRoot && { SystemRoot }), ...(hosted && { ASTWERK_ALPHA: "1" }) } });
  const reader = { child, sha: null, done: null, rest: null };
  const lost = () => { running.delete(reader); if (idle.includes(reader)) idle.splice(idle.indexOf(reader), 1); reader.done?.(null); };
  child.on("message", (answer) => reader.done?.(answer)).on("error", lost).once("exit", lost);
  // It does not keep the app from ending; while it works, the timer of its task does.
  child.unref();
  child.channel.unref();
  running.add(reader);
  return reader;
}
function stop({ child, rest }) { clearTimeout(rest); child.kill("SIGKILL"); }
/** MiB a process really holds, where the system says so. */
function held({ child }) { try { return Number(/^VmRSS:\s*(\d+)/m.exec(fs.readFileSync(`/proc/${child.pid}/status`, "latin1"))[1]) / 1024; } catch { return 0; } }

const run = (task, linked) => new Promise((resolve, reject) => {
  const { seconds, slow, lost } = task.op === "picture" ? PICTURE : DOCUMENT;
  // Whoever still has the file open answers at once.
  const reader = idle.splice(idle.findIndex(({ sha }) => sha === task.sha), 1)[0] ?? start(linked);
  const end = (answer, message = lost) => {
    clearTimeout(timer);
    clearInterval(watch);
    reader.done = null;
    if (!answer || hosted) stop(reader);
    else { idle.push(reader); reader.rest = setTimeout(stop, REST, reader).unref(); }
    if (answer?.error) reject(new UserError(...answer.error));
    else if (answer) resolve(answer.value); else reject(new UserError(message, 422));
  };
  const timer = setTimeout(end, (hosted ? 10 : seconds) * 1000, null, slow), watch = process.platform === "linux" && setInterval(() => { if (held(reader) > MEMORY) end(null); }, WATCH);
  clearTimeout(reader.rest);
  Object.assign(reader, { sha: task.sha, done: end });
  reader.child.send(task, () => {});
});

/** Performs a task { op, mime, … } on a stored file { files, sha } or on `bytes`. `account` waits its turn. */
export const readFile = (task, account) => inTurn(async () => run(task, await parentSignal()), account);
