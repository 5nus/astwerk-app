import { describes, descriptionOf, isSummary, meaningfulDescription, missingDescription, needsDescription, summaryOf } from "../shared/descriptions.mjs";
import { UserError } from "./errors.mjs";
import { normalizeMetadata } from "./metadata.mjs";
import { text } from "./values.mjs";

export const descriptionQuestion = entry => entry.mime?.startsWith("image/") ? "Was zeigt das Bild und warum gehört es zum Thema?" : "Was ist die Kernaussage des Dokuments und wofür wird es hier gebraucht?";
function required(entry) {
  const name = entry.fileName || entry.title;
  throw new UserError(`„${name}“ braucht eine aussagekräftige description. Aus dem Inhalt beschreiben. Wenn er nicht lesbar ist, gezielt nachfragen: ${descriptionQuestion(entry)}`,
    400, "CONFIRMATION_REQUIRED", { field: "description", name, question: descriptionQuestion(entry) });
}
export function describedFields(entry, description) {
  if (description === undefined) return entry.metadata;
  if (!describes(entry)) throw new UserError("Eine Zusammenfassung ist nur für Dokumente und Anhänge möglich.");
  const value = text(description, "Beschreibung", 1000).replace(/\s+/gu, " ").trim();
  if (!meaningfulDescription(value, entry)) required(entry);
  const fields = [...(entry.metadata ?? [])], known = summaryOf(entry), index = known ? fields.indexOf(known) : fields.findIndex(isSummary);
  if (index < 0) fields.push({ name: "Summary", value });
  else fields[index] = { ...fields[index], value };
  return normalizeMetadata(fields);
}

export const fileDescription = { type: "string", maxLength: 1000, description: "Nur für Dokumente und Dateien: in ein bis zwei Sätzen, was darin steht und wofür es hier gebraucht wird. Bei Bildern, was zu sehen ist und warum es zum Thema gehört. Kannst du den Inhalt nicht lesen, frage nach, statt etwas zu erfinden." };
export function describeForAI(entry) {
  const value = descriptionOf(entry);
  if (!value) return {};
  return { ...(value.text && { description: value.text, description_source: value.source }), ...(needsDescription(value) && { description_needed: descriptionQuestion(entry) }) };
}
export function pendingDescriptions(entries) {
  const missing = entries.filter(missingDescription);
  if (missing.length) return { descriptions_needed: missing.length, questions: missing.slice(0, 20).map(entry => ({ id: entry.id, question: descriptionQuestion(entry) })) };
}

// Validate the final shape, including edits in a batch. Whole-project
// imports keep the originals and return their outstanding questions instead.
export function checkDescriptions(operation, projects, updates) {
  if (["manage_project", "undo_project_changes"].includes(operation)) return;
  // Restoring and then editing an entry in one transaction produces only a
  // "restored" event. Keep the first state seen by an edit for that case.
  const originals = new Map(), summaries = fields => JSON.stringify((fields ?? []).filter(isSummary));
  for (const { before } of updates) if (!originals.has(before.id)) originals.set(before.id, before);
  for (const { changes } of projects.values()) for (const { item, op, fields } of changes ?? []) {
    if (!item || !describes(item) || !["created", "updated", "restored"].includes(op)) continue;
    if (op === "updated" && !fields.some(name => ["kind", "file", "body", "metadata", "title", "fileName"].includes(name))) continue;
    const old = originals.get(item.id);
    if (op === "restored" && !old) continue;
    const entry = { ...item, metadata: item.metadata && JSON.parse(item.metadata) };
    if (!missingDescription(entry)) continue;
    // Older entries may already be awaiting a caption. Allow unrelated
    // edits, but never let a rename turn a valid summary into just a title.
    if (op !== "created" && old && old.kind === entry.kind && old.file === entry.file && old.body === entry.body &&
        summaries(old.metadata) === summaries(entry.metadata) && missingDescription(old)) continue;
    required(entry);
  }
}
