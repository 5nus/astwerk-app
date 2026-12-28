// What each area of a project holds, and what of it the control center shows.
import { now } from "./database.mjs";
import { UserError } from "./errors.mjs";
import { project as projectOf } from "./projects.mjs";
import { checkRevision, reviewState } from "./reviews.mjs";
import { todosOf } from "./todos.mjs";
import { saveState, stateOf } from "./work.mjs";
import { areaShown } from "../shared/areas.mjs";

const any = (db, sql, ...values) => !!db.get(`SELECT 1 FROM ${sql} LIMIT 1`, ...values);
const entry = (condition) => (db, id) => any(db, `items WHERE project_id = ? AND deleted IS NULL AND (${condition})`, id);

export const FILLED = {
  todo: (db, id) => entry("kind = 'task'")(db, id) || todosOf(db, id).folders.length > 0,
  sources: entry("kind = 'source' AND file IS NULL"),
  documents: entry("kind = 'document' OR file IS NOT NULL"),
  temporary: (db, id) => any(db, "temporary_items WHERE project_id = ? AND expires_at > ?", id, now()) || !!stateOf(db, id).temporary?.spaces.length,
  suggestions: (db, id) => any(db, "project_suggestions WHERE project_id = ? AND status IN ('open','later')", id),
  skills: (db, id) => !!stateOf(db, id).skills,
  // Editions, or anything whose history can be told.
  journal: (db, id) => any(db, "journal_editions WHERE project_id = ?", id) || any(db, "items WHERE project_id = ?", id)
    || any(db, "history_events WHERE project_id = ? AND json_extract(data, '$.outcomeNote') IS NOT NULL", id),
  review(db, id) {
    const { pending, last, assistant, outline, requests, delegations, policy } = stateOf(db, id);
    return !!(pending || last || assistant || outline || requests?.length || delegations?.length || (policy && policy.trigger !== "off")) || any(db, "project_suggestions WHERE project_id = ?", id);
  },
  work: (db, id) => entry("kind = 'task' OR review = 1")(db, id) || any(db, "links WHERE project_id = ? AND relation = 'blocks'", id),
};

export function areaBoard(db, id) {
  const { areas: { demand = false, on = [], off = [] } = {}, skills = false } = stateOf(db, id), config = { demand, on, off, skills }, modules = ["journal", "review", "work"];
  const filled = modules.filter((area) => FILLED[area](db, id));
  return { ...config, modules: Object.fromEntries(modules.map((area) => [area, areaShown(config, area, filled.includes(area))])), filled };
}

/** Shows or hides one area. What holds something stays visible, and nothing is ever deleted. */
export function setArea(c, { project, expected_revision: expected, area, enabled }) {
  const { db } = c, id = c.project(project, true);
  checkRevision(db, id, expected);
  const config = areaBoard(db, id), filled = FILLED[area](db, id), visible = areaShown(config, area, filled), answer = (changed) => ({ area, visible: enabled, changed, revision: projectOf(db, id).rev });
  if (!enabled && filled && area !== "skills") throw new UserError("Der Bereich enthält etwas und bleibt sichtbar. Ausblenden löscht nie Inhalte.", 409);
  if (visible === enabled) return answer(false);
  const state = reviewState(db, id), others = (list = []) => list.filter((each) => each !== area);
  if (area === "skills") state.skills = enabled;
  else {
    state.areas = { ...state.areas, on: others(state.areas?.on), off: others(state.areas?.off) };
    state.areas[enabled ? "on" : "off"].push(area);
  }
  c.audit.review = { action: "area", area, enabled };
  saveState(db, id, state);
  db.touch(id, c.actor, `Bereich ${area} ${enabled ? "eingeblendet" : "ausgeblendet"}`);
  return answer(true);
}

/** Tells an AI application what there is and how each area is filled, so that it need not invent entries for them. */
export function projectAreas(c, id) {
  const { db } = c, { rev, aiAccess, archived } = projectOf(db, id), writable = !archived && c.writes && aiAccess === "write", config = areaBoard(db, id), { pending } = stateOf(db, id);
  const area = (key, type, purpose, operation) => {
    const inUse = FILLED[key](db, id);
    return { type, purpose, inUse, visible: areaShown(config, key, inUse), ...(writable && operation && { operation }), ...(writable && { show: "set_project_area" }) };
  };
  const history = (operation) => (c.history ? operation : null);
  return {
    revision: rev, writable, rule: "Leere Bereiche nur auf Nutzerauftrag einblenden. Bereiche mit Inhalt sind immer sichtbar; Ausblenden löscht nichts.",
    whiteboard: {
      map: { type: "canvas", purpose: "Wissensbaum", inUse: entry("kind <> 'task'")(db, id), visible: true, ...(writable && { operation: "add_items" }) },
      todo: area("todo", "tasks", "Aufgaben", "add_items kind=task parent=Themen-ID"),
      sources: area("sources", "collection", "Quellen mit Adresse", "add_items kind=source"),
      documents: area("documents", "collection", "Dokumente und Dateien", "save_files"),
      scratchpad: { type: "dialog", purpose: "Kritzelblock, ohne eigene Fläche auf der Leinwand", visible: true, inUse: any(db, "projects WHERE id = ? AND scratchpad <> ''", id), ...(writable && { operation: "apply_project_changes op=scratchpad" }) },
      suggestions: area("suggestions", "review", "Vorschläge aus einem Abgleich", pending && !pending.auto && "submit_project_review"),
      skills: area("skills", "instructions", "Arbeitsanweisungen"),
      temporary: { available: true, ...area("temporary", "temporary", "Temporäre Inhalte", "temporary_workspace") },
    },
    modules: {
      journal: area("journal", "control", "Projekttagebuch mit Tagesfassungen", history("update_project_journal")),
      review: area("review", "control", "Projektassistent und Abgleich"),
      work: area("work", "control", "Offene Arbeit, Blockaden und Durchsicht"),
    },
    control: { rules: "work_rules, Vorschläge über update_work_rules", review: "Im Kontrollzentrum anfordern, dann get_project_review", vision: "project_context view=vision", activity: history("project_context view=activity"), summary: "project_context view=summary", journal: history("get_project_journal_context") },
  };
}
