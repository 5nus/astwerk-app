// A full disk may not even have room for SQLite's shared memory file.
// Only inspect a stationary database with no pending journal. A live WAL
// needs the separate rescue operation, which replays it on another volume.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { databaseFile, frozen, refuseReleased, SCHEMA_VERSION } from "./database.mjs";
import { UserError } from "./errors.mjs";

function stamp(file) {
  const main = databaseFile(file);
  if (!main?.size || ["-wal", "-journal"].some(s => fs.statSync(file + s, { throwIfNoEntry: false })?.size))
    throw new UserError("Die Datenbank fehlt oder hat ein offenes Journal. Bitte den aktuellen Bestand auf ein anderes Laufwerk retten.", 409);
  const { dev, ino, ctimeNs, size } = fs.lstatSync(file, { bigint: true });
  return [dev, ino, ctimeNs, size].join("/");
}

// Read the actual bytes so a damaged value with a NUL cannot look complete.
function decode(row) {
  if (!Number.isSafeInteger(row.id) || row.id <= 0) throw new Error();
  for (const [name, value] of Object.entries(row)) if (value instanceof Uint8Array) {
    if (value.includes(0)) throw new Error();
    row[name] = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(value);
  }
  return row;
}

/** One page for the native emergency reader. No app, file opener or MCP connection. */
export function emergencyPage(dir, { project, item, after, expected }) {
  refuseReleased(dir);
  const file = path.join(dir, "astwerk.db"), before = stamp(file);
  const changed = () => new UserError("Der Datenbestand hat sich geändert. Bitte die Leseansicht schließen und Astwerk neu starten.", 409);
  if (expected !== undefined && before !== expected) throw changed();
  let db;
  try {
    db = new DatabaseSync(frozen(file), { readOnly: true });
    db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY");
    if (db.prepare("PRAGMA user_version").get().user_version !== SCHEMA_VERSION) throw new Error();
    const result = { stamp: before };
    if (project) {
      const current = db.prepare(`SELECT id, CAST(name AS BLOB) AS name, CAST(vision AS BLOB) AS vision,
        CAST(scratchpad AS BLOB) AS scratchpad FROM projects WHERE id=? AND trashed_at IS NULL`).get(project);
      if (!current) throw new UserError("Projekt nicht gefunden.", 404);
      result.project = decode(current);
    }
    if (item) {
      const entry = db.prepare(`SELECT id, CAST(title AS BLOB) AS title, CAST(body AS BLOB) AS body,
        CAST(url AS BLOB) AS url, CAST(file_name AS BLOB) AS file FROM items WHERE project_id=? AND id=? AND deleted IS NULL`).get(project, item);
      if (!entry) throw new UserError("Eintrag nicht gefunden.", 404);
      result.item = decode(entry);
    } else {
      const rows = project
        ? db.prepare("SELECT id, CAST(title AS BLOB) AS title FROM items WHERE project_id=? AND deleted IS NULL AND id>? ORDER BY id LIMIT 51").all(project, after)
        : db.prepare("SELECT id, CAST(name AS BLOB) AS title FROM projects WHERE trashed_at IS NULL AND id>? ORDER BY id LIMIT 51").all(after);
      result.rows = rows.slice(0, 50).map(decode);
      result.more = rows.length > 50;
    }
    if (stamp(file) !== before) throw changed();
    return result;
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError("Dieser Bestand kann nicht sicher gelesen werden. Bitte eine Sicherung prüfen.", 409);
  } finally { db?.close(); }
}
