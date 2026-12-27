// Windows removes no file that is still open, and many tests clear their folder before they close what is in it:
// node --import ./test/windows.mjs --test "test/*.test.mjs"
// TEMP must lie outside of AppData, which is closed to files that come in by path.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";

const temp = [os.tmpdir(), fs.realpathSync.native(os.tmpdir())].map((dir) => dir.toLowerCase()), remove = fs.rmSync;
const own = (file) => temp.some((dir) => file.startsWith(dir + path.sep) && !file.slice(dir.length + 1).includes(path.sep));
fs.rmSync = (file, options) => {
  try { remove(file, options); }
  catch (error) { if (!options?.recursive || !["EBUSY", "EPERM", "ENOTEMPTY"].includes(error.code) || !own(String(file).toLowerCase())) throw error; }
};
syncBuiltinESMExports();
