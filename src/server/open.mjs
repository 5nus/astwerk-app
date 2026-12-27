// Opening something in another app of this computer.
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

const ask = promisify(execFile);

/** Whether the command worked. The app behind it goes on without Astwerk: it gets no pipe that would break, and does not end with the terminal of Astwerk. */
export const launch = (command, args) => new Promise((resolve) => {
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  child.once("error", () => resolve(false));
  child.once("spawn", () => child.unref());
  child.once("exit", (code) => resolve(code === 0));
  setTimeout(resolve, 3000, true).unref(); // some systems keep the command running with the app
});

/** Linux: opens the target with the app that takes this type, if there is one and its name `fits`. */
export async function openAs(type, target, { fits = () => true, tools = { ask, launch } } = {}) {
  try {
    const { stdout } = await tools.ask("xdg-mime", ["query", "default", type], { timeout: 2000 }), id = stdout.trim();
    return id.endsWith(".desktop") && fits(id) && await tools.launch("gtk-launch", [id, target]);
  } catch { return false; }
}
