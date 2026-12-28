// How an AI application hands over a file: as Base64, by its path on this
// computer, or in parts that are put together at the end.
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { UserError, missing } from "./errors.mjs";
import { FILE_LIMIT, IMPORT_LIMIT, MiB, alpha } from "./limits.mjs";

export const MAX_FILE = alpha() ? FILE_LIMIT : 25 * MiB;
export const MAX_INLINE = 2_900_000;
export const MAX_UPLOAD = alpha() ? FILE_LIMIT : 200 * MiB;
export const MAX_IMPORT = alpha() ? IMPORT_LIMIT : 100 * MiB;
export const MAX_PART = 512 * 1024;
const KEPT = 60 * 60 * 1000;

/** Also as a data address. A cut or garbled payload is refused, not stored. */
export function decodeBase64(value, limit) {
  const text = value.replace(/^data:[\w.+-]+\/[\w.+-]+;base64,/, "").replace(/\s+/g, ""), bytes = Buffer.from(text, "base64"), bare = (each) => each.replace(/=+$/, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || bare(bytes.toString("base64")) !== bare(text)) throw new UserError("base64 ist kein gültiges Base64.");
  if (bytes.length > limit) throw new UserError(`Die Datei ist größer als ${(limit / 1e6).toFixed(1)} MB. Lokal den Pfad angeben (path), sonst mit stage_upload in Abschnitten übertragen.`, 413);
  return bytes;
}

const real = (file) => { try { return fs.realpathSync.native(file); } catch { return null; } };
export const fileRoots = () => (process.env.ASTWERK_MCP_FILE_ROOTS?.split(path.delimiter).filter(Boolean) ?? [os.homedir(), os.tmpdir()]).map(real).filter(Boolean);
/** A file of this computer. Where it really lies must be below an allowed folder, and nothing on the way may be hidden. */
export function readLocalFile(file, options) {
  try { return readChecked(file, options); }
  catch (error) {
    if (["EACCES", "EPERM", "ELOOP"].includes(error.code)) throw new UserError("Kein Lesezugriff auf diese Datei.", 403);
    if (["EINVAL", "ENAMETOOLONG", "EISDIR"].includes(error.code)) throw new UserError("path ist keine reguläre Datei.");
    if (["ENOENT", "ENOTDIR"].includes(error.code)) throw missing(`Datei nicht gefunden: ${file}`);
    throw error;
  }
}

function readChecked(file, { roots, closed, limit = MAX_FILE }) {
  if (typeof file !== "string" || !path.isAbsolute(file)) throw new UserError("path muss ein absoluter Pfad sein.");
  if (file.includes("\0")) throw new UserError("Nullzeichen sind nicht zulässig.");
  const target = fs.realpathSync.native(file);
  const below = (folder) => {
    const relative = path.relative(folder, target);
    return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
  };
  if (below(real(closed) ?? closed)) throw new UserError("Der Astwerk-Datenordner ist gesperrt.", 403);
  const root = roots.find(below);
  if (!root) throw new UserError("Der Pfad liegt außerhalb der freigegebenen Ordner (ASTWERK_MCP_FILE_ROOTS).", 403);
  // The root can itself be inside a protected application folder. Check
  // the complete resolved name, regardless of the order of the grants.
  const parts = target.split(path.sep);
  if (parts.some((part) => part.startsWith(".") || /^(library|appdata)$/i.test(part))) throw new UserError("Versteckte Dateien und Ordner sind gesperrt.", 403);
  // On Windows the usual data folder is hidden by nothing but its name. An Astwerk with other data does not read it either.
  if (parts.some((part) => /^astwerk desktop$/i.test(part))) throw new UserError("Der Astwerk-Datenordner ist gesperrt.", 403);
  // Different spellings can name the same directory on macOS and Windows.
  const protectedDir = fs.statSync(closed, { bigint: true });
  for (let dir = path.dirname(target); ; dir = path.dirname(dir)) {
    const parent = fs.statSync(dir, { bigint: true });
    if (parent.dev === protectedDir.dev && parent.ino === protectedDir.ino)
      throw new UserError("Der Astwerk-Datenordner ist gesperrt.", 403);
    if (dir === path.dirname(dir)) break;
  }
  const expected = fs.lstatSync(target, { bigint: true });
  // A pipe without a writer would otherwise block the whole process.
  const handle = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const stat = fs.fstatSync(handle, { bigint: true });
    const checkPath = () => {
      const current = fs.lstatSync(target, { bigint: true, throwIfNoEntry: false });
      if (expected.dev !== stat.dev || expected.ino !== stat.ino || current?.dev !== stat.dev || current?.ino !== stat.ino ||
          real(file) !== target || real(target) !== target || (process.platform === "linux" && real(`/proc/self/fd/${handle}`) !== target))
        throw new UserError("Der Dateipfad hat sich geändert.", 403);
    };
    checkPath();
    if (!stat.isFile()) throw new UserError("path ist keine reguläre Datei.");
    // A hard link does not disclose where the other names are located.
    if (stat.nlink !== 1n) throw new UserError("Dateien mit mehreren Verzeichniseinträgen sind gesperrt.", 403);
    if (stat.size > limit) throw new UserError(`Die Datei ist größer als ${limit / MiB} MiB.`, 413);
    const bytes = Buffer.alloc(Number(stat.size));
    let offset = 0;
    while (offset < bytes.length) {
      const count = fs.readSync(handle, bytes, offset, bytes.length - offset);
      if (!count) break;
      offset += count;
    }
    checkPath();
    const after = fs.fstatSync(handle, { bigint: true });
    if (offset !== bytes.length || after.size !== stat.size || after.ctimeNs !== stat.ctimeNs || after.mtimeNs !== stat.mtimeNs)
      throw new UserError("Die Datei wurde während des Lesens geändert.", 409);
    return bytes;
  } finally { fs.closeSync(handle); }
}

// ── In parts ────────────────────────────────────────────────

function uploadOf(db, owner, token) {
  const upload = db.get("SELECT * FROM staged_uploads WHERE token = ? AND owner = ? AND expires > ?", token, owner, Date.now());
  if (!upload) throw missing("Upload nicht gefunden oder abgelaufen.");
  return upload;
}
/** begin, append and discard. Without a project the file will become one; `allow` checks the target. */
export function stageUpload(db, owner, { op, project, size, sha256, token, offset, base64 }, allow) {
  if (op === "begin") {
    const target = project === undefined ? null : project;
    const id = allow(target);
    if (size > (id === null ? MAX_IMPORT : MAX_UPLOAD)) throw new UserError("Upload überschreitet die zulässige Größe.", 413);
    db.run("DELETE FROM staged_uploads WHERE expires <= ?", Date.now());
    const open = db.get("SELECT count(*) AS count, coalesce(sum(size), 0) AS bytes FROM staged_uploads"), next = randomUUID();
    const own = db.get("SELECT count(*) AS count, coalesce(sum(size), 0) AS bytes FROM staged_uploads WHERE owner = ?", owner);
    if (open.count >= (alpha() ? 1 : 20) || open.bytes + size > 2 * MAX_UPLOAD ||
        (!alpha() && (own.count >= 10 || own.bytes + size > MAX_UPLOAD))) throw new UserError("Zu viele offene Uploads. Nicht benötigte Uploads verwerfen.", 409);
    db.run("INSERT INTO staged_uploads(token, owner, project_id, size, hash, expires) VALUES (?,?,?,?,?,?)", next, owner, id, size, sha256, Date.now() + KEPT);
    return { token: next, next_offset: 0 };
  }
  const upload = uploadOf(db, owner, token);
  allow(upload.project_id);
  if (op === "discard") {
    db.change.frees = true;
    db.run("DELETE FROM staged_uploads WHERE token = ?", token);
    return { discarded: true };
  }
  const bytes = decodeBase64(base64, MAX_PART), state = (received) => ({ token, next_offset: received, complete: received === upload.size });
  if (!bytes.length || offset + bytes.length > upload.size) throw new UserError("Ungültige Abschnittslänge.");
  const known = db.get("SELECT bytes FROM staged_upload_parts WHERE token = ? AND offset = ?", token, offset);
  // A part whose answer was lost may be sent again.
  if (known && !bytes.equals(known.bytes)) throw new UserError("Abschnitt wurde mit anderem Inhalt empfangen.", 409);
  if (known) return state(upload.received);
  if (offset !== upload.received) throw new UserError(`Erwarteter Offset: ${upload.received}.`, 409);
  if (alpha() && db.get("SELECT count(*) AS n FROM staged_upload_parts WHERE token = ?", token).n >= 128) throw new UserError("Maximal 128 Upload-Abschnitte. Upload verwerfen und mit größeren Abschnitten wiederholen.", 413);
  db.run("INSERT INTO staged_upload_parts(token, offset, bytes) VALUES (?,?,?)", token, offset, bytes);
  db.run("UPDATE staged_uploads SET received = ?, expires = ? WHERE token = ?", offset + bytes.length, Date.now() + KEPT, token);
  return state(offset + bytes.length);
}
/** The complete file. It is gone from the staging area only if the caller's transaction succeeds. */
export function takeUpload(db, owner, token, project) {
  const upload = uploadOf(db, owner, token);
  if (upload.project_id !== project) throw new UserError("Upload gehört nicht zu diesem Ziel.", 403);
  if (upload.received !== upload.size) throw new UserError("Upload ist noch nicht vollständig.", 409);
  const bytes = Buffer.concat(db.all("SELECT bytes FROM staged_upload_parts WHERE token = ? ORDER BY offset", token).map((part) => part.bytes));
  if (bytes.length !== upload.size || createHash("sha256").update(bytes).digest("hex") !== upload.hash) throw new UserError("Prüfsumme des Uploads stimmt nicht.", 409);
  db.run("DELETE FROM staged_uploads WHERE token = ?", token);
  return bytes;
}
