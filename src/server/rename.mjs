// How a finished file gets its name. Everything Astwerk writes is complete
// under another name first, so a broken write never meets the old contents.
import fs from "node:fs";

const PASSING = ["EPERM", "EACCES", "EBUSY"], NO_LINKS = ["EPERM", "ENOTSUP", "EOPNOTSUPP", "EISDIR", "EINVAL", "ENOSYS"];
const pause = new Int32Array(new SharedArrayBuffer(4));

/** Windows refuses as long as another program still has one of the two open, which is over within moments. It may have saved something
 * by then, so `ready` is asked before every attempt and throws if what lies there must stay. */
export function rename(from, to, { ready, platform = process.platform } = {}) {
  for (let wait = 10; ; wait *= 2) {
    ready?.();
    try { return fs.renameSync(from, to); }
    catch (error) {
      if (platform !== "win32" || !PASSING.includes(error.code) || wait > 640) throw error;
      Atomics.wait(pause, 0, 0, wait);
    }
  }
}

/** Gives a new file its name, but never takes the place of another one (EEXIST). Its first name may remain. */
export function place(from, to, { platform = process.platform } = {}) {
  // Windows sometimes never lets go of a file that had two names, even if nobody uses it: it cannot be replaced any more (EPERM).
  if (platform !== "win32") {
    try { return fs.linkSync(from, to); }
    catch (error) { if (!NO_LINKS.includes(error.code)) throw error; } // FAT, exFAT and some network drives know only one
  }
  // An empty file keeps the place free from others. Whoever reads finds nothing or everything, never a part.
  fs.closeSync(fs.openSync(to, "wx", 0o600));
  const empty = () => fs.lstatSync(to, { throwIfNoEntry: false })?.size === 0;
  try { rename(from, to, { platform, ready: () => { if (!empty()) throw Object.assign(new Error(`EEXIST: ${to}`), { code: "EEXIST" }); } }); }
  catch (error) {
    if (empty()) fs.rmSync(to, { force: true });
    throw error;
  }
}
