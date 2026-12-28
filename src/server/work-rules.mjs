// The rules a person sets for the work in one project. A version is active
// only after a person saved it on the board; an AI application can only
// propose one. Older installations allowed AI apps to write directly into
// work_rules. Show the last such version to the person for review, never send
// it as instructions.
import { gapes, ruleLines, visibleRules } from "../shared/rules.mjs";
import { UserError, conflict } from "./errors.mjs";
import { project as projectOf } from "./projects.mjs";
import { text } from "./values.mjs";
import { saveState, stateOf } from "./work.mjs";

const last = (db, project) => db.get("SELECT version, at, body FROM work_rules WHERE project_id = ? ORDER BY version DESC LIMIT 1", project);
const active = (db, project) => db.get("SELECT json_extract(state, '$.rules.version') AS version FROM project_reviews WHERE project_id = ?", project)?.version;
export function rulesOf(db, project, version = active(db, project)) {
  if (!version) return { version: 0, body: "" };
  const row = db.get("SELECT version, at, body FROM work_rules WHERE project_id = ? AND version = ?", project, version);
  if (!row) throw new UserError("Unbekannte Regelversion.");
  return { ...row, body: ruleLines(row.body) };
}
function proposalOf(db, project, rules) {
  if (rules) return rules.proposal;
  const previous = last(db, project);
  return previous && { body: previous.body, at: previous.at, legacy: true, base: 0 };
}
export function readRules(c, { project: value, version }) {
  if (version && !c.history) throw new UserError("Historienrecht erforderlich.", 403);
  const { db } = c, project = c.project(value), result = { revision: projectOf(db, project).rev, ...rulesOf(db, project, version) };
  if (c.person) {
    const proposal = proposalOf(db, project, stateOf(db, project).rules);
    if (proposal) result.proposal = { ...proposal, body: ruleLines(proposal.body) };
  }
  return result;
}

/** The person decides about what they see. So a proposal holds nothing that does not show. */
function readable(body) {
  if (visibleRules(body) !== body) throw new UserError("Der Text enthält Zeichen, die niemand sieht. Schlage ihn ohne sie vor, damit die Person genau das liest, was danach gilt.");
  if (gapes(body)) throw new UserError("Der Text enthält große Lücken. Schlage ihn ohne sie vor, damit die Person sieht, wo er weitergeht.");
  return body;
}

/** The MCP operation deliberately has no approval or rejection parameter.
 * A person may edit a proposal before accepting it. Even a rejection refers
 * to the exact project revision they saw. */
export function updateRules(c, { project: value, expected_revision: expected, body, decision }) {
  const { db } = c, project = c.project(value, true), { rev } = projectOf(db, project);
  const stale = () => { throw conflict("Regeln erneut lesen.", rev, { project }); };
  if (expected !== rev) stale();
  const state = stateOf(db, project), previous = rulesOf(db, project), proposal = proposalOf(db, project, state.rules);
  const rules = state.rules = { version: previous.version, proposal };
  let note;
  if (typeof body === "string") body = ruleLines(body);
  if (!c.person) {
    if (proposal) throw new UserError("Ein Regelvorschlag wartet im Kontrollzentrum auf Bestätigung.", 409);
    rules.proposal = { at: Date.now(), by: c.actor, body: readable(text(body, "Arbeitsregeln", 16_000)), base: rules.version };
    note = "Arbeitsregeln vorgeschlagen";
  } else {
    if (decision !== undefined) {
      if (!["accept", "reject"].includes(decision)) throw new UserError("Ungültige Entscheidung.");
      if (!proposal) stale();
      delete rules.proposal;
    }
    if (decision !== "reject" && readable(text(body, "Arbeitsregeln", 16_000)) !== previous.body) {
      rules.version = (last(db, project)?.version ?? 0) + 1;
      db.run("INSERT INTO work_rules VALUES (?,?,?,?)", project, rules.version, Date.now(), body);
      note = `Arbeitsregeln · Version ${rules.version}`;
    } else if (decision) note = decision === "reject" ? "Regelvorschlag verworfen" : "Regelvorschlag übernommen";
  }
  if (note) {
    saveState(db, project, state);
    db.touch(project, c.actor, note);
  }
  return { version: rules.version, revision: projectOf(db, project).rev, ...(!c.person && { pending: true, note: "Das ist ein Vorschlag. Er gilt erst, wenn die Person ihn in Astwerk im Kontrollzentrum unter Arbeitsregeln übernimmt. Sag ihr das." }) };
}
