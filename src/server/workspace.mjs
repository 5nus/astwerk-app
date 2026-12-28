// Opens a data folder: the database with everything that belongs to a commit.
import fs from "node:fs";
import path from "node:path";
import { markWorkspace, recoverySource } from "./backups.mjs";
import { UserError } from "./errors.mjs";
import { collectGarbage, discardStored, sweepFiles } from "./blobs.mjs";
import { Database, refuseReleased } from "./database.mjs";
import { settleFolder } from "./former-kinds.mjs";
import { checkChange, checkQuota } from "./limits.mjs";
import { record, remember } from "./timeline.mjs";
import { sweepTemporary } from "./temporary.mjs";

const fullDisk = dir => new UserError(`Zu wenig Speicherplatz für ${dir}. Bitte außerhalb des Datenordners Platz schaffen und Astwerk erneut starten.`, 507, "INVALID_INPUT", { recovery: "disk" });
export function checkSpace(dir) {
  refuseReleased(dir);
  let volume = path.resolve(dir);
  while (!fs.existsSync(volume) && path.dirname(volume) !== volume) volume = path.dirname(volume);
  const { blocks, bavail } = fs.statfsSync(volume);
  if (blocks > 0 && !bavail) throw fullDisk(dir);
}

export function openWorkspace(dir) {
  try { checkSpace(dir); return openChecked(dir); }
  catch (error) {
    const sqlite = error.errcode & 255;
    // SQLite can report IOERR instead of FULL when opening its WAL.
    let full = sqlite === 13 || ["ENOSPC", "EDQUOT"].includes(error.code);
    if (sqlite === 10) {
      try { full ||= fs.statfsSync(dir).bavail === 0; } catch { /* preserve the original error */ }
    }
    if (full) throw fullDisk(dir);
    if (![11, 26].includes(sqlite)) throw error;
    throw new UserError(`Datenbank in ${dir} beschädigt. Sicherung prüfen und in einen neuen Ordner wiederherstellen: ${recoverySource(dir)}`, 409, "INVALID_INPUT", { recovery: "backup" });
  }
}

function openChecked(dir) {
  const db = new Database(dir, {
    record(db, change) {
      checkChange(db, change);
      record(db, change);
      checkQuota(db, { frees: change.frees || (!!change.audit?.reads && !change.projects.size) });
    },
    committed(db, change) { remember(db, change); collectGarbage(db, change); },
    failed: discardStored,
  });
  try { markWorkspace(dir); } catch (error) { db.close(); throw error; }
  // Accounts of the web app begin with a project whose tasks follow what is set up.
  if (db.get("SELECT 1 FROM sqlite_schema WHERE name = 'welcome_template'")) db.welcome = db.get("SELECT project, setup, annotations FROM welcome_template");
  // What earlier versions kept as questions, decisions and assessments. A busy database must not stop the start; then the next one does it.
  settleFolder(db);
  // Readers leave expired entries out anyway.
  try { sweepTemporary(db); } catch (error) { console.error(error.message); }
  try { sweepFiles(db.sql, dir); } catch (error) { console.error(error.message); }
  return db;
}
