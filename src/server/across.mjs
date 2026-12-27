// References from one project into another. The number of an entry is unique,
// so [[#12]] may name any; what it leads to depends on who asks. `readable`
// maps the projects the caller may read to their names. Any other target is
// answered like one that never existed.
import { applyChanges, changeProject, groupUndo, undoChange } from "./changes.mjs";
import { UserError } from "./errors.mjs";
import { PERSON, item as itemOf, updateItem } from "./items.mjs";
import { project as projectOf } from "./projects.mjs";
import { isObject } from "./values.mjs";
import { mapMentions, remapMentions } from "../shared/references.mjs";

const MOST = 200, EXCERPT = 240;
export const allProjects = (db) => new Map(db.all("SELECT id, name FROM projects WHERE trashed_at IS NULL").map(({ id, name }) => [id, name]));
const pathOf = (db, id) => db.all(`WITH RECURSIVE up(title, parent, depth) AS (SELECT title, parent_id, 0 FROM items WHERE id = ?
  UNION ALL SELECT i.title, i.parent_id, depth + 1 FROM up JOIN items i ON i.id = up.parent WHERE depth < 100) SELECT title FROM up ORDER BY depth DESC`, id).map(({ title }) => title);

/** The entries behind some numbers, those in `texts` with their whole text. A person also learns what lies in the trash. */
export function resolveReferences(db, readable, ids, texts = ids, { person = false } = {}) {
  if (ids.length > MOST || !ids.every((id) => Number.isSafeInteger(id) && id > 0)) throw new UserError("Ungültige Verweise");
  return db.read(() => ({ entries: [...new Set(ids)].map((id) => {
    const row = db.get("SELECT i.title, i.project_id AS project, i.parent_id AS parent, i.deleted, p.name FROM items i JOIN projects p ON p.id = i.project_id WHERE i.id = ?", id);
    if (row && !row.deleted && readable.has(row.project)) {
      const item = itemOf(db, id);
      return { ...item, body: texts.includes(id) ? item.body : item.body.slice(0, EXCERPT), projectName: row.name, path: pathOf(db, row.parent) };
    }
    return row && person ? { id, gone: "trash", title: row.title, projectName: row.name } : { id, gone: "missing" };
  }) }));
}

/** Entries of other projects whose text refers to this one or shows it. */
export function mentionedElsewhere(db, readable, id) {
  return db.read(() => {
    const { id: target, project } = itemOf(db, id), others = [...readable.keys()].filter((each) => each !== project);
    return db.all(`SELECT id, project_id AS project, parent_id AS parent, kind, title, body, file, mime FROM items
      WHERE deleted IS NULL AND project_id IN (SELECT value FROM json_each(?)) AND instr(body, ?) ORDER BY project_id, id`, JSON.stringify(others), `[[#${target}`).flatMap(({ body, parent, ...row }) => {
      const forms = [];
      mapMentions(body, (mentioned, _title, _at, _raw, form) => { if (mentioned === target) forms.push(form); });
      return forms.length ? [{ ...row, projectName: readable.get(row.project), path: pathOf(db, parent), embed: forms.some(({ embed }) => embed) }] : [];
    });
  });
}

/** Entries of other projects by words of their title, their number or their project. */
export function findElsewhere(db, readable, project, query, limit = 30) {
  const words = String(query ?? "").trim().toLocaleLowerCase("de").split(/\s+/).filter(Boolean).slice(0, 12), entries = [];
  if (!words.length) return { entries };
  return db.read(() => {
    const { id: own } = projectOf(db, project), others = [...readable.keys()].filter((each) => each !== own);
    for (const { parent, ...row } of db.all(`SELECT id, project_id AS project, parent_id AS parent, kind, title, file, mime FROM items
      WHERE deleted IS NULL AND project_id IN (SELECT value FROM json_each(?)) ORDER BY updated_at DESC, id DESC`, JSON.stringify(others))) {
      const projectName = readable.get(row.project), text = `${row.title} #${row.id} ${projectName}`.toLocaleLowerCase("de");
      if (words.every((word) => text.includes(word)) && entries.push({ ...row, projectName, path: pathOf(db, parent) }) === limit) break;
    }
    return { entries };
  });
}

/**
 * The person merges two entries. `selection` lists the other projects whose
 * references shall follow, each with the revision they saw. What refers is
 * looked up again in this transaction, never taken from the browser.
 */
export function mergeAcross(db, id, request, selection) {
  const { id: from, into } = request.operations.find(({ op }) => op === "merge");
  return db.write(() => {
    const { id: project } = projectOf(db, id), groups = new Map();
    if (request.preview || selection?.length) for (const { project: other, projectName: name, id: entry } of mentionedElsewhere(db, allProjects(db), from)) {
      const { rev: revision, archived } = projectOf(db, other);
      if (archived) continue;
      if (!groups.has(other)) groups.set(other, { project: other, revision, name, entries: [] });
      groups.get(other).entries.push(entry);
    }
    const result = applyChanges(db, project, request, { actor: PERSON, review: false });
    if (request.preview) return { ...result, references: Array.from(groups.values(), ({ entries, ...group }) => ({ ...group, count: entries.length })) };
    if (selection === undefined) return result;
    if (!Array.isArray(selection)) throw new UserError("Ungültige Auswahl");
    const related = [], target = new Map([[from, into]]);
    for (const choice of selection) {
      const group = groups.get(choice?.project);
      if (group?.revision !== choice?.revision || !groups.delete(choice?.project)) throw new UserError("Die Verweise haben sich geändert. Bitte erneut prüfen.", 409);
      const { undo_token } = changeProject(db, group.project, group.revision, () => {
        for (const entry of group.entries) {
          const { body, review } = itemOf(db, entry), next = remapMentions(body, target, true);
          if (next !== body) updateItem(db, entry, { body: next }, { review });
        }
        return {};
      });
      if (undo_token) related.push({ project: group.project, undo_token });
    }
    if (related.length) groupUndo(db, { project, undo_token: result.undo_token }, related);
    return { ...result, related };
  });
}
export function undoAcross(db, project, token, related = []) {
  if (!Array.isArray(related) || !related.every((each) => isObject(each) && Number.isSafeInteger(each.project) && typeof each.undo_token === "string")) throw new UserError("Ungültige Auswahl");
  const members = related.map(({ project: other, undo_token }) => ({ project: other, undo_token }));
  return db.write(() => {
    const result = undoChange(db, project, token, PERSON, members.length ? { related: members } : undefined);
    for (const { project: other, undo_token } of members) undoChange(db, other, undo_token, PERSON, { parent: token });
    return result;
  });
}
