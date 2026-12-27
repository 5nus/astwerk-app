// What one hosted alpha account may hold. A board on one's own computer has no such limits.
import fs from "node:fs";
import path from "node:path";
import { UserError } from "./errors.mjs";

export const alpha = () => process.env.ASTWERK_ALPHA === "1";
export const MiB = 1024 * 1024;
export const JSON_LIMIT = 100 * MiB;
export const FILE_LIMIT = 5 * MiB;
export const IMPORT_LIMIT = 10 * MiB;
const ENTRIES = 1000, LINKS = 5000, TEXT = 8 * MiB, ACCOUNT = 250 * MiB;
/** Kept free, so that deleting and the record of access still work on a full account. */
const RESERVE = 2 * MiB;

const check = (exceeded, message, status = 413) => { if (alpha() && exceeded) throw new UserError(message, status); };
export const checkEntries = (count) => check(count > ENTRIES, "Die Alpha erlaubt 1.000 aktive Einträge pro Projekt.");
export const checkLinks = (count) => check(count > LINKS, "Die Alpha erlaubt 5.000 Verbindungen pro Projekt.");
export const checkFile = (size) => check(size > FILE_LIMIT, "Maximal 5 MiB je Datei in der Alpha.");

function checkProject(db, id) {
  const { count, bytes } = db.get(`SELECT count(*) AS count, sum(octet_length(body) + coalesce(octet_length(metadata), 0)) AS bytes
    FROM items WHERE project_id = ? AND deleted IS NULL`, id);
  checkEntries(count);
  check(bytes > TEXT, "Die Alpha erlaubt 8 MiB Eintragstext pro Projekt.");
  checkLinks(db.get("SELECT count(*) AS n FROM links WHERE project_id = ?", id).n);
}

/** The history export builds every version in memory at once. */
export function checkHistoryExport(db, id) {
  if (!alpha()) return;
  const { bytes } = db.get(`SELECT
    coalesce((SELECT sum(512 + octet_length(manifest) + octet_length(actors) + octet_length(stats)) FROM history_versions WHERE project_id = ?1), 0) +
    coalesce((SELECT sum(128 + octet_length(json)) FROM history_objects WHERE project_id = ?1), 0) +
    coalesce((SELECT sum(512 + octet_length(actors) + coalesce(octet_length(title), 0) + coalesce(octet_length(detail), 0)) FROM history_changes WHERE project_id = ?1), 0) +
    coalesce((SELECT sum(32 + octet_length(summary)) FROM history_log WHERE project_id = ?1), 0) AS bytes`, id);
  check(bytes > 10 * MiB, "Historie zu groß für den Gesamtexport. Bitte einzelne Versionen abrufen.");
}

// Stored files never change, so they are counted again only when the folder does.
const counted = new Map();
export const filesChanged = (dir) => counted.delete(dir);
function storedBytes(dir) {
  const { mtimeNs, ctimeNs, ino } = fs.statSync(dir, { bigint: true });
  const names = fs.readdirSync(dir);
  // Two changes can share one timestamp, so the names belong to the key.
  const stamp = names.length <= 2048 ? [ino, mtimeNs, ctimeNs, ...names].join("\0") : null;
  if (stamp && counted.get(dir)?.stamp === stamp) return counted.get(dir).bytes;
  let bytes = 0;
  for (const name of names) {
    const stat = fs.lstatSync(path.join(dir, name));
    if (!stat.isFile()) throw new UserError("Ungültiger Eintrag im Dateiordner.", 500);
    bytes += stat.size;
  }
  if (counted.size >= 16) counted.clear();
  if (stamp) counted.set(dir, { stamp, bytes });
  return bytes;
}

export function accountStorage(db) {
  // Pages SQLite can reuse are free. Of an upload in progress only the missing part has to be added.
  const { bytes } = db.get(`SELECT (page_count - freelist_count) * page_size +
    coalesce((SELECT sum(size - received) FROM staged_uploads), 0) AS bytes FROM pragma_page_count, pragma_freelist_count, pragma_page_size`);
  return { used: bytes + storedBytes(db.files), limit: ACCOUNT - RESERVE };
}
export function checkQuota(db, { frees = false, add = 0 } = {}) {
  if (!alpha()) return;
  const { used, limit } = accountStorage(db);
  check(used + add > limit + (frees ? RESERVE : 0), "Kontospeicher ausgeschöpft. Platz freigeben oder die Administration kontaktieren.", 507);
}

/** Before a change is recorded. */
export function checkChange(db, change) {
  if (alpha()) for (const id of change.projects.keys()) checkProject(db, id);
}
