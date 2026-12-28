// Old versions let people store independent copies of project or document
// content. Keep those copies recoverable and deletable by the owner.
import { conflict, missing } from "./errors.mjs";
import { identifier } from "./values.mjs";

function describe(row) {
  const { entries, contents, metadata } = JSON.parse(row.content);
  const fields = entries ? entries.flatMap((entry) => entry.metadata ?? []) : metadata ?? [];
  return { id: row.id, kind: row.kind, name: row.name, revision: row.revision, project: row.source_project, ...(entries && { entries: entries.length, contents: !!contents }),
    fields: [...new Set(fields.map((field) => field.name))], created: row.created_at, updated: row.updated_at };
}
function rowOf(db, id) {
  id = identifier(id, "Ungültige Vorlagen-ID.");
  const row = db.get("SELECT * FROM templates WHERE id = ?", id);
  if (!row) throw missing("Vorlage nicht gefunden");
  return row;
}

export const listTemplates = db => db.all("SELECT * FROM templates ORDER BY name COLLATE NOCASE, id").map(describe);
export function getTemplate(db, id) {
  const row = rowOf(db, id);
  return { ...describe(row), content: JSON.parse(row.content) };
}

function checked(db, id, expected) {
  const row = rowOf(db, id);
  if (expected !== row.revision) throw conflict("Die Vorlage wurde inzwischen geändert. Liste neu lesen.", row.revision);
  return row;
}
export function deleteTemplate(db, id, expected) {
  return db.write(() => {
    const row = checked(db, id, expected);
    db.change.frees = true;
    db.run("DELETE FROM templates WHERE id = ?", row.id);
    return { id: row.id, deleted: true };
  });
}
