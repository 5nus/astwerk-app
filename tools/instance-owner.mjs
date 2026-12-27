// Preloaded into a test board, including when comparing another checkout.
// The test owns the IPC connection. Its death closes that connection even
// on SIGKILL. A caller-supplied data directory is never a cleanup target.
import fs from "node:fs";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

const clean = process.env.ASTWERK_TEST_OWNED === "yes";
delete process.env.ASTWERK_TEST_OWNED;
const dir = process.argv[process.argv.indexOf("--data") + 1];
const original = clean && isMainThread ? fs.lstatSync(dir, { bigint: true }) : null;
function orphaned() {
  if (original?.isDirectory() && path.basename(dir).startsWith("astwerk-instance-")) {
    process.once("exit", () => {
      const current = fs.lstatSync(dir, { throwIfNoEntry: false, bigint: true });
      if (current?.dev === original.dev && current.ino === original.ino)
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    });
  }
  if (!process.emit("SIGTERM", "SIGTERM")) process.exit(1);
  setTimeout(() => process.exit(1), 3000).unref();
}
if (isMainThread) {
  if (process.connected) {
    process.once("disconnect", orphaned);
    process.channel.unref();
  } else orphaned();
}
