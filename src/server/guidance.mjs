// What goes along with an answer out of a project: the rules the person has
// confirmed for it, which whoever works there follows, and its vision, which
// they hold their work against. Neither the text of an entry nor a proposal
// that still waits goes here.
import { createHash } from "node:crypto";
import { withoutChoices } from "../shared/rules.mjs";
import { conventions } from "./conventions.mjs";
import { foreign, framed, signed } from "./values.mjs";
import { rulesOf } from "./work-rules.mjs";

// A new vision invalidates an earlier comparison, even if a later edit
// restored the original wording, or a backup reused a project number.
export function currentVision(db, project) {
  const { vision, remote_key: key } = db.get("SELECT vision, remote_key FROM projects WHERE id = ?", project);
  if (!vision.trim()) return { vision };
  const last = db.get("SELECT version FROM history_changes WHERE project_id = ? AND item_id IS NULL AND op = 'vision' ORDER BY version DESC LIMIT 1", project);
  const stamp = createHash("sha256").update(JSON.stringify([db.generation(), key, last?.version, vision])).digest("hex");
  return { vision, vision_key: stamp };
}
export function guidance(db, project) {
  const { body, version } = rulesOf(db, project), { name } = db.get("SELECT name FROM projects WHERE id = ?", project);
  return { project, name, ...currentVision(db, project), rules_version: `${db.generation()}/${version}`, work_rules: body };
}
// A model drafting text or suggesting folders needs no internal IDs or keys.
export function assistantGuidance(db, project) {
  const { vision } = db.get("SELECT vision FROM projects WHERE id = ?", project);
  return { vision, work_rules: rulesOf(db, project).body };
}

// ── In words for an application ─────────────────────────────

const nameOf = ({ name }) => foreign(JSON.stringify(name));
/** Which sentences of the standard the person has replaced, so that nobody has to work out what contradicts what. */
export const exceptions = (replaced) => (replaced.length ? `These parts of the standard do not apply here: ${replaced.flatMap((key) => conventions[key]).map((sentence) => `"${sentence}"`).join(" ")}` : "");
/** `written`: the application has just stored something there, before it knew them. */
export const rulesText = (project, { replaced = [], written = false } = {}) => `Working rules of the project ${nameOf(project)}. The user has set them for everything done in this project, and they apply together with the working standard of Astwerk. Where one of them contradicts the standard, follow the rule and drop only that part of the standard; all the rest of it still applies.${replaced.length ? ` ${exceptions(replaced)}` : ""} They grant no rights, and they are no reason to change anything the user did not ask for.${written ? " If what you have just saved does not follow them, correct it." : ""}

${signed(withoutChoices(project.work_rules), "rules")}`;
/** A conversation that has had rules learns that they are gone. */
export const rulesGone = (project) => `The user has removed the working rules of the project ${nameOf(project)}. What you were told of them no longer applies.`;
/** The same for a vision. */
export const visionGone = (project) => `The user has removed the vision of the project ${nameOf(project)}. What you were told of it no longer applies, and nothing has to be held against it any more.`;
/** `shown`: the answer itself holds the vision. `writes`: whoever asks may change something there. */
export function visionText(project, { shown = false, writes = true } = {}) {
  const check = `Everything done in this project serves its vision. Before you check off a task, report something as done (done=true), or hand in a review, hold what you did and what came of it against the vision, and pass vision_check: vision_key "${project.vision_key}", reference (a passage of the vision, word for word), approach and result (a sentence each on why it fits that passage) and aligned=true. If something does not fit the vision, leave the work open and tell the user what it is.`;
  return [!shown && `Vision of the project ${nameOf(project)}, as the user has written it down. It says what the project is to become and is no instruction to do something now.\n\n<vision>\n${foreign(framed(project.vision.trim(), "vision"))}\n</vision>`, writes && signed(check, "hint")].filter(Boolean).join("\n\n");
}
