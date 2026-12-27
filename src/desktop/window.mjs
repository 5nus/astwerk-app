// The renderer vetoes closing while drafts are open. Electron only honours
// the veto unless the main process explicitly overrides it.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { place, rename } from "../server/rename.mjs";

export function protectDrafts(window, dialog, locale) {
  const de = locale.startsWith("de");
  window.webContents.on("will-prevent-unload", event => {
    try {
      const choice = dialog.showMessageBoxSync(window, {
        type: "warning", title: "Astwerk", defaultId: 0, cancelId: 0, noLink: true,
        message: de ? "Ungespeicherte Änderungen verwerfen?" : "Discard unsaved changes?",
        detail: de ? "Wenn du fortfährst, können deine ungespeicherten Entwürfe verloren gehen." : "If you continue, you may lose your unsaved drafts.",
        buttons: de ? ["Weiter bearbeiten", "Änderungen verwerfen"] : ["Keep editing", "Discard changes"],
      });
      if (choice === 1) event.preventDefault();
    } catch { /* Without an explicit decision, keep editing. */ }
  });
}

const stat = file => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
const same = (left, right) => left?.dev === right?.dev && left?.ino === right?.ino;
const unchanged = (left, right) => same(left, right) && left?.ctimeNs === right?.ctimeNs;
function geometry(data) {
  const result = {};
  for (const key of ["x", "y", "width", "height"]) {
    const value = data[key], min = key === "width" ? 360 : key === "height" ? 480 : -100_000;
    if (Number.isInteger(value) && value >= min && value <= 100_000) result[key] = value;
  }
  return result;
}

/** Window placement is optional. Its contents cannot supply BrowserWindow
 * options, and an unreadable, redirected or replaced file is left alone. */
export function placementFor(folder) {
  try {
    const dir = stat(folder), file = path.join(folder, "lage.json");
    if (!dir?.isDirectory()) return {};
    let before = stat(file), data = {};
    if (before && (!before.isFile() || before.nlink !== 1n || before.size > 4096n)) return {};
    if (before?.size) { // an empty one is what remains of a save that broke off
      const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
      try {
        if (!unchanged(before, fs.fstatSync(fd, { bigint: true }))) return {};
        const bytes = Buffer.alloc(Number(before.size));
        if (fs.readSync(fd, bytes) !== bytes.length || !unchanged(before, stat(file))) return {};
        data = JSON.parse(bytes.toString());
        if (!data || typeof data !== "object" || !Object.keys(geometry(data)).length) return {};
      } finally { fs.closeSync(fd); }
    }
    function save(window) {
      let staged, created, parent;
      try {
        if (!same(dir, stat(folder)) || !unchanged(before, stat(file))) return;
        // Hold the original directory across publication where supported.
        let target = file;
        if (process.platform === "linux") {
          parent = fs.openSync(folder, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
          if (!same(dir, fs.fstatSync(parent, { bigint: true }))) return;
          target = `/proc/self/fd/${parent}/lage.json`;
        }
        staged = target + "." + randomUUID();
        const value = JSON.stringify({ ...geometry(window.getNormalBounds()), maximized: window.isMaximized() });
        const fd = fs.openSync(staged, "wx", 0o600);
        try {
          created = fs.fstatSync(fd, { bigint: true });
          fs.writeFileSync(fd, value);
          created = fs.fstatSync(fd, { bigint: true });
        } finally { fs.closeSync(fd); }
        if (!same(dir, stat(folder)) || !unchanged(before, stat(target)) || !unchanged(created, stat(staged))) return;
        if (before) rename(staged, target);
        else { place(staged, target); fs.rmSync(staged, { force: true }); }
        before = stat(target);
      } catch { /* Placement must never prevent closing. */ }
      finally {
        try { if (created && same(created, stat(staged))) fs.unlinkSync(staged); } catch { /* best effort */ }
        try { if (parent !== undefined) fs.closeSync(parent); } catch { /* closing the window still wins */ }
      }
    }
    return { bounds: geometry(data), maximized: data.maximized === true, save };
  } catch { return {}; }
}
