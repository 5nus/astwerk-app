// One program, owned by this process. Its three streams go straight to
// the board. The separate IPC pipe closes even if the board is killed.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const group = process.platform !== "win32";
let child;
function stop() {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (group) {
    try { process.kill(-child.pid, "SIGKILL"); } catch { /* already stopped */ }
  } else {
    const tool = path.join(process.env.SystemRoot, "System32", "taskkill.exe");
    const killer = spawn(tool, ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true });
    const direct = () => child?.kill();
    killer.on("error", direct).on("exit", code => { if (code !== 0) direct(); });
  }
}
process.once("disconnect", stop);
process.once("message", async ({ command, args }) => {
  if (!process.connected) return;
  process.once("message", stop);
  process.exitCode = 1;
  let folder;
  try {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-assistent-"));
    child = spawn(command, args, { cwd: folder, stdio: "inherit", detached: group, windowsHide: true });
    const code = await new Promise(resolve => child.once("error", () => resolve(1)).once("close", resolve));
    child = null;
    if (code === 0) process.exitCode = 0;
  } finally {
    try { if (folder) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 }); }
    catch { process.exitCode = 1; }
    if (process.connected) process.disconnect();
  }
});
