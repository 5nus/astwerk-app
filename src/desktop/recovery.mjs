// Startup can fail before the local board exists. Keep the dialog native and
// all database work in a worker. Only the user's final choice can open a copy.
// Without a page there is no catalog either: these dialogs bring both languages.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { backupKeeper } from "../server/backups-api.mjs";

export const isGerman = (locale) => locale.startsWith("de");
/** The core reports in German; lang/server.js knows the English for it. */
export async function messageOf(error, locale) {
  const message = String(error?.message ?? error);
  if (isGerman(locale)) return message;
  return import("../web/lang/server.js").then(({ english }) => english(message), () => message);
}

/** Nothing could be opened: the reason, and what helps whoever is asked about it. */
export async function showFailure(dir, error, dialog, locale, version) {
  dialog.showErrorBox(isGerman(locale) ? "Astwerk konnte nicht starten" : "Astwerk could not start", `${await messageOf(error, locale)}\n\n${dir}\nAstwerk ${version}`);
}

/** The page crashed again right after it was loaded. Another try is up to the person. */
export async function reloadAfterCrash(window, dialog, locale) {
  const german = isGerman(locale);
  const { response } = await dialog.showMessageBox(window, { type: "error", title: "Astwerk", noLink: true, defaultId: 0, cancelId: 0,
    message: german ? "Das Fenster ist wieder abgestürzt." : "The window crashed again.",
    detail: german ? "Gespeicherte Einträge sind davon nicht betroffen." : "Saved entries are not affected.",
    buttons: german ? ["Neu laden", "Astwerk beenden"] : ["Reload", "Quit Astwerk"] });
  return response === 0;
}

/** Not even the dialogs of the rescue find a place to start from. */
export async function showNoRoom(error, dialog, locale) {
  const help = isGerman(locale) ? "Astwerk kann die Rettung nicht öffnen. Bitte Speicherplatz und Schreibrechte im temporären Ordner prüfen." : "Astwerk cannot open the rescue. Please check the free space and the write access of the temporary folder.";
  dialog.showErrorBox("Astwerk", `${await messageOf(error, locale)}\n\n${help}`);
}

function insideWorkspace(root, dir) {
  let workspace;
  // What cannot even be looked at holds no place for the rescue, and must not keep its message from the person.
  try { workspace = fs.statSync(dir, { bigint: true, throwIfNoEntry: false }); } catch { /* the message says why */ }
  if (!workspace) return false;
  for (let parent = root; ; parent = path.dirname(parent)) {
    const entry = fs.statSync(parent, { bigint: true });
    if (entry.dev === workspace.dev && entry.ino === workspace.ino) return true;
    if (path.dirname(parent) === parent) return false;
  }
}

// Do this before Chromium can create a lock or cache in the rejected workspace.
// On Linux the per-user runtime directory can still work on a full data disk.
export function prepareRecoveryProfile(dir, app) {
  const candidates = [os.tmpdir()];
  if (process.platform === "linux") candidates.push(process.env.XDG_RUNTIME_DIR);
  for (const [fallback, candidate] of candidates.entries()) {
    if (!candidate || !path.isAbsolute(candidate)) continue;
    let cleanup, fd;
    try {
      if (fallback) {
        const runtime = fs.lstatSync(candidate);
        if (!runtime.isDirectory() || runtime.uid !== process.getuid() || (runtime.mode & 0o077)) continue;
      }
      const root = fs.realpathSync.native(candidate), space = fs.statfsSync(root);
      if ((space.blocks && !space.bavail) || insideWorkspace(root, dir)) continue;
      const scratch = fs.mkdtempSync(path.join(root, "astwerk-recovery-"));
      const created = fs.lstatSync(scratch, { bigint: true });
      if (!created.isDirectory()) continue;
      cleanup = () => {
        try {
          const current = fs.lstatSync(scratch, { bigint: true });
          if (current.dev === created.dev && current.ino === created.ino && current.isDirectory())
            fs.rmSync(scratch, { recursive: true, force: true });
        } catch { /* a cache can still be open */ }
      };
      let profile = scratch;
      if (process.platform === "linux") {
        // Chromium flushes preferences even after Electron emits quit.
        // Keep this one descriptor until the process exits, so late writes
        // cannot recreate the path, follow a replacement or reuse its fd.
        fd = fs.openSync(scratch, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
        profile = `/proc/${process.pid}/fd/${fd}`;
        const opened = fs.statSync(profile, { bigint: true });
        if (opened.dev !== created.dev || opened.ino !== created.ino) throw new Error("Profilordner wurde ausgetauscht.");
      }
      if (fallback) {
        app.setPath("temp", root);
        process.env.TMPDIR = root;
      }
      app.setPath("userData", profile);
      app.once("quit", cleanup);
      return true;
    } catch {
      if (fd !== undefined) fs.closeSync(fd);
      cleanup?.();
    }
  }
  return false;
}

export async function recoverAtStartup(dir, error, dialog, locale = "de") {
  const full = error.details?.recovery === "disk" || error.status === 507 ||
    ["ENOSPC", "EDQUOT"].includes(error.code) || (error.errcode & 255) === 13;
  if (!full && error.details?.recovery !== "backup") return null;
  const german = isGerman(locale), say = (de, en) => (german ? de : en), date = (value) => new Date(value).toLocaleString(german ? "de-DE" : locale || "en");
  const ask = async (message, detail, buttons) => (await dialog.showMessageBox({
    type: "warning", title: "Astwerk", message, detail, buttons, defaultId: 0, cancelId: 0, noLink: true,
  })).response;
  const choose = async title => {
    const { canceled, filePaths } = await dialog.showOpenDialog({ title, properties: ["openDirectory"] });
    return !canceled && filePaths[0];
  };
  const keeper = backupKeeper({ dir });
  try {
    let source = await keeper.ask("suggest");
    const options = [["cancel", say("Schließen", "Close")]];
    if (full) options.push(["disk", say("Bestand retten…", "Rescue the data…")]);
    if (source) options.push(["backup", say("Geprüfte Sicherung…", "Verified backup…")]);
    options.push(["choose", say("Sicherung wählen…", "Choose a backup…")]);
    if (full) options.push(["read", say("Nur lesen", "Read only")]);
    const choice = await ask(full ? say("Zu wenig Speicherplatz für Astwerk", "Not enough disk space for Astwerk") : say("Astwerk kann den Datenbestand nicht öffnen", "Astwerk cannot open its data"),
      [dir, full ? say("Wähle für die Rettung ein anderes Laufwerk mit ausreichend freiem Speicher.", "Choose another drive with enough free space for the rescue.") : await messageOf(error, locale),
        source && `${say("Geprüfte Sicherung vom", "Verified backup from")} ${date(source.createdAt)}\n${source.folder}`,
        say("Der bisherige Ordner bleibt unverändert.", "The present folder stays as it is.")].filter(Boolean).join("\n\n"), options.map(([, label]) => label));
    const action = options[choice]?.[0];
    if (!action || action === "cancel") return {};
    if (action === "read") return { readOnly: true };
    if (action === "choose") {
      const folder = await choose(say("Astwerk-Sicherung mit manifest.json auswählen", "Choose an Astwerk backup that contains manifest.json"));
      if (!folder) return {};
      source = await keeper.ask("check", { folder });
    }
    const parent = await choose(say("Ziel für einen neuen Astwerk-Datenordner auswählen", "Choose where to create a new Astwerk data folder"));
    if (!parent) return {};
    const destination = path.join(parent, `${say("Astwerk-Rettung", "Astwerk-Recovery")}-${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`);
    const from = action === "disk" ? dir : `${source.folder}\n${date(source.createdAt)}`;
    const partial = action !== "disk" && source.damaged?.length;
    const warning = partial ? `\n\n${say("Fehlende oder beschädigte Dateien", "Missing or damaged files")}\n${source.damaged.join("\n")}\n${say("Die Teilkopie enthält eine Liste in FEHLENDE-DATEIEN.txt.", "The partial copy contains a list in FEHLENDE-DATEIEN.txt.")}` : "";
    if (await ask(partial ? say("Unvollständige Teilkopie erstellen?", "Create an incomplete copy?") : say("Eigenständige Kopie erstellen?", "Create a separate copy?"),
      `${say("Quelle", "Source")}\n${from}\n\n${say("Ziel", "Destination")}\n${destination}${warning}\n\n${say("Der KI-Zugriff ist in der Kopie gesperrt. Richte Verbindungen, Assistenz und Sicherungsort bei Bedarf neu ein.", "AI access is locked in the copy. Set up connections, the assistant and the place for backups again if you need them.")}`,
      [say("Abbrechen", "Cancel"), partial ? say("Teilkopie erstellen", "Create partial copy") : say("Kopie erstellen", "Create copy")]) !== 1) return {};
    const result = await keeper.ask(action === "disk" ? "rescue" : "copy", { ...source, destination });
    return await ask(result.damaged ? say("Die Teilkopie ist unvollständig", "The partial copy is incomplete") : say("Die geprüfte Kopie ist bereit", "The verified copy is ready"),
      `${destination}${warning}\n\n${say("Die Kopie öffnet sich auf Wunsch für diesen Start. Der bisherige Datenordner bleibt unverändert.", "If you like, this start opens the copy. The present data folder stays as it is.")}`,
      [say("Schließen", "Close"), say("Kopie öffnen", "Open copy")]) === 1 ? { open: destination } : {};
  } finally { keeper.stop(); }
}
