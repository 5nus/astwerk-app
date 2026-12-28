// The per-project directory holds names and IDs only. Drafts and files still
// live exclusively in temporary_items. Their lifetime, sweep and revision are
// independent of permanent knowledge and its undo history.
import { randomUUID } from "node:crypto";
import { now } from "./database.mjs";
import { UserError, conflict, missing } from "./errors.mjs";
import { project as projectOf } from "./projects.mjs";
import { identifier, name } from "./values.mjs";
import { saveState, stateOf } from "./work.mjs";

export const temporaryRevision = (db, project) => db.get("SELECT temp_rev AS rev FROM projects WHERE id = ?", Number(project))?.rev ?? 0;
export const changed = (db, project) => db.run("UPDATE projects SET temp_rev = temp_rev + 1 WHERE id = ?", project);
export const directory = (db, id) => stateOf(db, id).temporary ?? { spaces: [], assignments: {} };
const topicExists = (db, id, topic) => !!db.get("SELECT 1 FROM items WHERE project_id = ? AND id = ? AND deleted IS NULL AND kind = 'topic'", id, topic);
const checkTopic = (db, id, topic) => {
  if (!topicExists(db, id, topic)) throw new UserError("Bitte einen vorhandenen Themenast in diesem Projekt wählen.", 409);
};
export function spaceOf({ spaces }, workspace) {
  const space = spaces.find(entry => entry.id === workspace);
  if (!space) throw missing("Temporärer Arbeitsbereich nicht gefunden.");
  return space;
}

export function assign(db, project, item, workspace) {
  const state = stateOf(db, project), area = state.temporary;
  if ((area?.assignments[item] ?? null) === workspace) return false;
  if (workspace === null) delete area.assignments[item];
  else {
    const space = spaceOf(area ?? { spaces: [] }, workspace);
    checkTopic(db, project, space.topic);
    area.assignments[item] = space.id;
  }
  saveState(db, project, state);
  return true;
}
export function unassign(db, project, rows) {
  const state = stateOf(db, project), assigned = state.temporary?.assignments;
  if (!assigned || !rows.some(row => assigned[row.id])) return;
  for (const { id } of rows) delete assigned[id];
  saveState(db, project, state);
}
export function destination(db, row) {
  const area = directory(db, row.project_id), workspace = area.assignments[row.id];
  if (!workspace) return "auto";
  const { topic } = spaceOf(area, workspace);
  checkTopic(db, row.project_id, topic);
  return topic;
}

export function changeSpace(db, project, { op, workspace, name: label, topic, expected_revision: expected }) {
  return db.write(() => {
    const { id } = projectOf(db, project), revision = temporaryRevision(db, id);
    if (expected !== revision) throw conflict("Die temporären Arbeitsbereiche haben sich geändert. Stand neu lesen.", revision, { project: id });
    const state = stateOf(db, id), area = state.temporary ??= { spaces: [], assignments: {} };
    const creating = op === "create_workspace", space = creating ? { id: randomUUID() } : spaceOf(area, workspace);
    if (op === "delete_workspace") {
      const live = db.all("SELECT id FROM temporary_items WHERE project_id = ? AND expires_at > ?", id, now());
      if (live.some(row => area.assignments[row.id] === space.id)) throw new UserError("Nur leere Arbeitsbereiche lassen sich löschen. Zuerst die Einträge verschieben oder übernehmen.", 409);
      area.spaces = area.spaces.filter(entry => entry.id !== space.id);
      for (const [item, current] of Object.entries(area.assignments)) if (current === space.id) delete area.assignments[item];
      if (!area.spaces.length) delete state.temporary;
    } else {
      if (!creating && op !== "edit_workspace") throw new UserError("Unbekannte Aktion.");
      const title = name(label).replace(/\s+/gu, " ").normalize("NFC"), branch = identifier(topic);
      checkTopic(db, id, branch);
      if (area.spaces.some(entry => entry.id !== space.id && entry.name.toLowerCase() === title.toLowerCase())) throw new UserError("Es gibt bereits einen Arbeitsbereich mit diesem Namen.");
      if (creating) area.spaces.push(space);
      else if (space.topic !== branch) {
        // A stale Keep dialog must never silently select another destination.
        db.run(`UPDATE temporary_items SET revision = revision + 1 WHERE project_id = ? AND id IN (
          SELECT CAST(key AS INTEGER) FROM json_each(?) WHERE value = ?)`, id, JSON.stringify(area.assignments), space.id);
      }
      Object.assign(space, { name: title, topic: branch });
    }
    saveState(db, id, state);
    changed(db, id);
    return { workspace: space.id, workspace_revision: revision + 1 };
  });
}
