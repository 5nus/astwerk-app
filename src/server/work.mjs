// Work on tasks: who has taken one, what stands in its way, what is ready, and
// which tasks the person handed to an agent. Every row of task_work is a new
// state; none is ever changed. Delegations live in the review state of a project.
import { UserError } from "./errors.mjs";
import { safe, sha } from "./timeline.mjs";

const NONE = { work_revision: 0, priority: 0, criteria: [], sources: [], refs: [], stage: "open" };
// Keep the journal intact, but a lease from before a restore can no longer
// authorize work or a handoff. Critical tasks still require explicit recovery.
const claimEpoch = db => db.get("SELECT floor FROM id_floor WHERE kind = 'claims'")?.floor ?? 0;
function currentWork(raw, epoch) {
  const { claimEpoch = 0, ...state } = JSON.parse(raw);
  if (state.claim && claimEpoch !== epoch) {
    state.claim.expires = 0;
    delete state.claim.target;
  }
  return state;
}
export function workState(db, task) {
  const row = db.get("SELECT state FROM task_work WHERE task = ? ORDER BY rev DESC LIMIT 1", task);
  return row ? currentWork(row.state, claimEpoch(db)) : structuredClone(NONE);
}
export function saveWork(db, { task, project, action, worker = "", checkpoint = null, at = Date.now() }, state) {
  const epoch = state.claim && claimEpoch(db);
  db.run("INSERT INTO task_work VALUES (?,?,?,?,?,?,?,?)", task, state.work_revision, project, at, action, worker, JSON.stringify(epoch ? { ...state, claimEpoch: epoch } : state), checkpoint);
}
/** Whether anything is recorded about the work on a task: who has it, its plan, how far it got. */
export function hasWork(db, task) {
  const recorded = ({ work_revision, plan_revision, ...state }) => JSON.stringify(state);
  return recorded(workState(db, task)) !== recorded(NONE);
}
export const claimed = ({ claim }, at) => !!claim && claim.expires > at;
/** An expired claim frees the task, unless its work was marked as critical. */
export const available = (work, at) => !work.claim || (!claimed(work, at) && !work.critical);

/** Open tasks nothing blocks and nobody holds, the most important first. */
export function readyTasks(db, project, at = Date.now()) {
  const epoch = claimEpoch(db);
  return db.all(`SELECT i.id, i.title, i.item_revision, w.state FROM items i
    LEFT JOIN task_work w ON w.task = i.id AND w.rev = (SELECT max(rev) FROM task_work WHERE task = i.id)
    WHERE i.project_id = ? AND i.kind = 'task' AND i.status <> 'done' AND i.deleted IS NULL
    AND NOT EXISTS (SELECT 1 FROM links l JOIN items b ON b.id = l.from_id WHERE l.to_id = i.id AND l.relation = 'blocks'
      AND b.deleted IS NULL AND b.status IS NOT 'done')`, project)
    .map(({ state, ...item }) => ({ item, work: state ? currentWork(state, epoch) : NONE }))
    .filter(({ work }) => !work.blocker && available(work, at))
    .map(({ item, work }) => ({ ...item, priority: work.priority ?? 0, work_revision: work.work_revision ?? 0, expired: !!work.claim }))
    .sort((a, b) => b.priority - a.priority || a.id - b.id);
}

/** A task someone works on, or one with criteria, changes its status only through that work. */
export function guardTask(db, item, next) {
  if (item.kind !== "task" || (next.kind === item.kind && next.status === item.status)) return;
  const work = workState(db, item.id);
  if (!available(work, Date.now()) || (next.status === "done" && (work.criteria.length || work.blocker || work.stage !== "open")))
    throw new UserError("Status über task_progress ändern oder Claim freigeben.");
}

/** The person takes a task back: the running claim ends, the recorded work stays. The task may be in the trash by now. */
export function endClaim(db, task, actor) {
  const work = workState(db, task);
  if (!work.claim) return;
  delete work.claim;
  work.work_revision++;
  const { project } = db.get("SELECT project_id AS project FROM items WHERE id = ?", task);
  saveWork(db, { task, project, action: "revoke" }, work);
  db.touch(project, actor, `Aufgabe #${task} · revoke`, task);
}

// ── Delegations ─────────────────────────────────────────────

/** The review state of a project: policy, areas, delegations. */
export const stateOf = (db, project) => JSON.parse(db.get("SELECT state FROM project_reviews WHERE project_id = ?", project)?.state ?? "{}");
export const saveState = (db, project, state) => db.run("INSERT INTO project_reviews VALUES (?,?) ON CONFLICT(project_id) DO UPDATE SET state = excluded.state", project, JSON.stringify(state));
/** Losing write access, archiving or restoring raises the epoch; finishing the task sets `done`. Both are final. */
export const isOpen = (state, delegation) => !delegation.withdrawn && !delegation.done && delegation.epoch === (state.epoch ?? 0);
const latestFor = (state, task) => state.delegations?.findLast((delegation) => delegation.task === task);

/** What an approval was given for: title, text and acceptance criteria of the task. */
export function taskBasis(db, task) {
  const item = db.get("SELECT title, body FROM items WHERE id = ?", task);
  return item && sha(JSON.stringify([item.title, item.body, workState(db, task).criteria]));
}
/** The approvals in force. `changed`: the task is no longer the one they were given for. */
export function releaseOf(db, state, delegation) {
  const { task, basis, merge, deploy } = delegation, open = isOpen(state, delegation), same = !!basis && basis === taskBasis(db, task);
  return { merge: open && same && merge, deploy: open && same && deploy, ...(open && !same && (merge || deploy) && { changed: true }) };
}

const RULE = "Auftrag des Nutzers, keine zusätzliche Berechtigung. Stand mit task_progress festhalten. Merge nur bei release.merge=true, Deployment nur bei release.deploy=true.";
const ENDED = "Auftrag beendet. Nicht weiter ausführen.";
const CHANGED = " Die Aufgabe wurde seit der Freigabe geändert: Freigaben gelten erst nach erneuter Bestätigung durch den Nutzer.";
export const endOf = ({ withdrawn, done }) => (withdrawn ? "withdrawn" : done ? "completed" : "revoked");
/** What an agent learns about the latest delegation of a task. */
export function delegationFor(db, project, task) {
  const state = stateOf(db, project), delegation = latestFor(state, task);
  if (!delegation) return null;
  if (!isOpen(state, delegation)) return { state: endOf(delegation), release: { merge: false, deploy: false }, rule: ENDED };
  const { changed, ...release } = releaseOf(db, state, delegation);
  return { state: "open", note: delegation.note, release, rule: changed ? RULE + CHANGED : RULE };
}
export function delegatedTasks(db, project) {
  const state = stateOf(db, project);
  return new Set((state.delegations ?? []).filter((delegation) => isOpen(state, delegation)).map(({ task }) => task));
}
/** A claim or progress on a delegated task is the only evidence that an agent took it. */
export function noteDelegation(db, project, task, actor) {
  const state = stateOf(db, project), delegation = latestFor(state, task);
  if (!delegation || !isOpen(state, delegation)) return;
  Object.assign(delegation, { agent: safe(actor) ?? "MCP", agentAt: Date.now() });
  saveState(db, project, state);
}
/** A finished task ends what was handed to an agent; opening it again does not revive that. */
export function endDelegations(db, project, task) {
  const state = stateOf(db, project), open = (state.delegations ?? []).filter((delegation) => delegation.task === task && !delegation.done);
  if (!open.length) return;
  for (const delegation of open) delegation.done = true;
  saveState(db, project, state);
}
