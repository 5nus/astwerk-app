// A completion needs a concrete comparison with the current project vision.
// A successful check is evidence supplied by the app, not an independent
// assessment of the truth of its claims.
import { UserError, conflict } from "./errors.mjs";
import { currentVision } from "./guidance.mjs";
import { label, object, problemsOf } from "./schema.mjs";

// For the board assistant the server already holds the snapshot. Its
// identifier stays on the server and is checked again before publication.
export const comparison = object({ reference: label(600), approach: label(1200), result: label(1200), aligned: { const: true } });
export const comparisonPrompt = vision => vision?.trim() ? `
Ergänze bei einem positiven Ergebnis das JSON-Objekt um vision_check. Zitiere darin unter reference ein Ziel oder Leitprinzip aus der Vision wörtlich (8 bis 600 Zeichen, bei kürzerer Vision alles). Begründe getrennt in approach für dein Vorgehen und in result für das Ergebnis, wie sie dem Ziel entsprechen (je 12 bis 1200 Zeichen). Setze aligned auf true. Bei Widerspruch gib keinen Vorschlag oder keine Freigabe zurück.` : "";
export const visionCheck = {
  ...object({ vision_key: { type: "string", pattern: "^[0-9a-f]{64}$" }, ...comparison.properties }),
  description: "Nötig, um in einem Projekt mit Vision etwas abzuschließen: vision_key, unter reference eine wörtliche Stelle der Vision (mindestens 8 Zeichen), unter approach und result je ein eigener Satz (mindestens 12 Zeichen), warum Vorgehen und Ergebnis dazu passen, und aligned=true. Passt etwas nicht, bleibt die Arbeit offen.",
};
/** The operations that can complete something. The others need no such field. */
export const COMPLETING = ["add_items", "update_item", "apply_project_changes", "undo_project_changes", "capture_text", "task_progress", "record_project_outcome", "submit_project_review"];
const trimmed = value => value.trim().replace(/\s+/gu, " ");
const meaningful = value => /\p{L}/u.test(value) && trimmed(value).length >= 12 && value.isWellFormed() && !value.includes("\0");

export function compareVision(db, project, check) {
  const { vision, vision_key: key } = currentVision(db, project);
  if (!key) return;
  if (!check || problemsOf(visionCheck, check))
    throw new UserError("Vor Abschluss Vision lesen und vision_check mit vision_key, reference, approach, result und aligned=true angeben.");
  if (check.vision_key !== key) throw conflict("Die Vision hat sich geändert. project_context mit view=vision erneut lesen und abgleichen.", db.get("SELECT rev FROM projects WHERE id = ?", project).rev, { project });
  const { vision_key, ...evidence } = check;
  return { vision_key, ...assessVision(vision, evidence) };
}

export function assessVision(vision, check) {
  if (!vision?.trim()) return;
  if (!check || problemsOf(comparison, check)) throw new UserError("Der Projektassistent hat den Abgleich mit der Vision nicht belegt.", 502);
  const reference = trimmed(check.reference), goal = trimmed(vision);
  if (!reference || reference.length < Math.min(goal.length, 8) || !goal.includes(reference) || !check.reference.isWellFormed())
    throw new UserError("Unter reference ein wörtliches Ziel oder Leitprinzip aus der aktuellen Vision angeben.");
  const approach = trimmed(check.approach), result = trimmed(check.result);
  if (![check.approach, check.result].every(meaningful) || new Set([approach, result, reference].map(s => s.toLowerCase())).size !== 3)
    throw new UserError("Vorgehen und Ergebnis getrennt und konkret an der Vision begründen.");
  return { reference, approach, result, aligned: true };
}

// The committed delta is authoritative. Cover direct edits, kind changes,
// creation, merges, copies and undo, including changes beyond the first page.
// Importing a project reproduces old work; it declares no new completion.
function finishes({ op, item, fields }) {
  return item?.kind === "task" && item.status === "done" && (["created", "restored"].includes(op) || fields?.some(field => field === "kind" || field === "status"));
}
export function completionChecks(call, operation, args, projects) {
  const { db, audit } = call;
  if (audit.preview || operation === "manage_project") return;
  const ids = new Set();
  for (const [id, info] of projects) if (info.changes?.some(finishes)) ids.add(id);
  if (audit.outcomeNote?.done || operation === "submit_project_review" ||
      (operation === "task_progress" && args.action === "verify")) {
    for (const id of call.direct) ids.add(id);
  }
  for (const id of ids) {
    const checked = compareVision(db, id, call.visionCheck);
    if (checked) (audit.visionChecks ??= new Map()).set(id, checked);
  }
}
