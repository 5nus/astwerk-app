// Receipts of write calls. When an answer gets lost, an AI application repeats
// the call under its request_id and gets the stored result, not a second
// change. A repeat is checked like a new call: what the connection may no
// longer see, it does not learn from the receipt either.
import { createHash } from "node:crypto";
import { UserError } from "./errors.mjs";

const KEPT = 7 * 86_400_000, MOST = 50_000, LARGEST = 2_000_000;
/** Results that hold nothing but entries and their revisions. Others can carry names or texts of a project. */
const PLAIN = ["update_item", "add_items", "link_items", "stage_upload"];
const ordered = (value) => JSON.stringify(value, (_, each) => (each && typeof each === "object" && !Array.isArray(each) ? Object.fromEntries(Object.entries(each).sort(([a], [b]) => (a < b ? -1 : 1))) : each));
const reused = (message) => new UserError(message, 409, "IDEMPOTENCY_CONFLICT");
const outOfDate = (message) => new UserError(message, 403);

/** { find, save } for a call that names a request_id, else null. Both run inside the call's transaction. */
export function receiptFor(c, { name, read }, input) {
  const { request_id: request } = input, { db } = c;
  if (request === undefined) return null;
  if (read || typeof request !== "string" || !/^[a-zA-Z0-9._:-]{1,128}$/.test(request)) throw new UserError("Ungültige request_id für Schreibauftrag.");
  const owner = JSON.stringify(c.identity), digest = createHash("sha256").update(ordered([name, input])).digest("hex");
  return {
    find() {
      const row = db.get("SELECT digest, targets, result FROM write_receipts WHERE owner = ? AND request = ? AND expires > ?", owner, request, Date.now());
      if (!row) return null;
      if (row.result === "null") throw reused("Auftrag nach Löschung oder Wiederherstellung gesperrt. Stand prüfen.");
      if (row.digest !== digest) throw reused("request_id bereits für andere Eingabe verwendet.");
      const { projects, items, layout, limited, direct = [] } = JSON.parse(row.targets);
      const explicit = new Set(direct);
      // An unrestricted layout can name empty folders. There is no project
      // key to check for those, including on receipts from older releases.
      if (layout != null && c.only && !limited) throw outOfDate("Ergebnis nicht mehr freigegeben.");
      if (!c.history && layout !== null && layout !== undefined && layout !== db.get("SELECT rev FROM workspace_layout WHERE id = 1")?.rev) throw outOfDate("Auftrag ausgeführt, Projektleiste inzwischen geändert.");
      for (const [id, key, write, trashed, revision] of projects) {
        const now = db.get("SELECT remote_key, rev FROM projects WHERE id = ?", id);
        if (now?.remote_key !== key) throw outOfDate("Ergebnis nicht mehr freigegeben.");
        // Rechecking a directory or an indirect reference grants no project context.
        c.project(id, write, trashed, explicit.has(id));
        if (!c.history && revision !== null && revision !== now.rev) throw outOfDate("Auftrag ausgeführt, Projektangaben inzwischen historisch.");
      }
      if (!c.history && items.some(([id, revision]) => db.get("SELECT item_revision AS revision FROM items WHERE id = ? AND deleted IS NULL", id)?.revision !== revision))
        throw outOfDate("Auftrag ausgeführt, Ergebnis inzwischen historisch.");
      return { value: JSON.parse(row.result) };
    },
    save(value) {
      const at = Date.now(), changed = db.change.projects, { targets, writes } = c.audit, result = JSON.stringify(value);
      db.run("DELETE FROM write_receipts WHERE expires <= ?", at);
      // Nothing still valid makes room for something new; the whole call is refused instead.
      if (db.get("SELECT 1 FROM write_receipts WHERE owner = ? LIMIT 1 OFFSET ?", owner, MOST - 1)) throw new UserError("Zu viele aktive Auftragskennungen.", 429);
      if (Buffer.byteLength(result) > LARGEST) throw new UserError("Ergebnis zu groß für request_id.", 413);
      const projects = [...new Set([...targets.keys(), ...changed.keys()])].flatMap((id) => {
        const row = db.get("SELECT remote_key AS key, trashed_at AS trashed, rev FROM projects WHERE id = ?", id);
        return row ? [[id, row.key, changed.has(id) || writes.has(id), !!row.trashed, PLAIN.includes(name) ? null : row.rev]] : [];
      });
      const items = (Array.isArray(value) ? value : value.topics ?? [value]).filter((each) => each.item_revision !== undefined).map((each) => [each.id, each.item_revision]);
      db.run("INSERT INTO write_receipts VALUES (?,?,?,?,?,?)", owner, request, digest, at + KEPT, JSON.stringify({ projects, items, direct: c.direct && [...c.direct], layout: name === "organize_workspace" ? value.revision : null, limited: !!c.only }), result);
    },
  };
}
