// The project assistant of the control center: what the person set for it, the
// requests sent so far, what a companion program reports, and tasks handed to
// agents. Nothing here calls a model.
import { randomUUID } from "node:crypto";
import { overrides, withoutChoices } from "../shared/rules.mjs";
import { adapted } from "./conventions.mjs";
import { UserError } from "./errors.mjs";
import { project as projectOf } from "./projects.mjs";
import { skillCatalog } from "./skills.mjs";
import { claimed, endClaim, endOf, isOpen, releaseOf, taskBasis, workState } from "./work.mjs";
import { rulesOf } from "./work-rules.mjs";

/** A run that takes longer has failed. */
export const RUN_MS = 30 * 60_000;
/** A watching companion asks every five minutes. */
const SEEN_MS = 11 * 60_000;
const KEPT = 20, DELEGATED = 10, SKILL_TEXT = 6000;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,99}$/;

const needsWrite = (db, id) => { if (projectOf(db, id).aiAccess !== "write") throw new UserError("KI-Schreibzugriff fehlt.", 403); };

export function configureAssistant(db, id, state, { prompt, skills, relay, provider, agent_model: model }) {
  if (!prompt.isWellFormed() || prompt.includes("\0")) throw new UserError("Aussagekräftigen Text angeben.");
  if (skills.some((name) => !skillCatalog().skills.some((skill) => skill.name === name))) throw new UserError("Unbekannter Skill.");
  if (relay && !provider) throw new UserError("Client auswählen.");
  if (relay) needsWrite(db, id);
  const same = state.assistant?.provider === provider && state.assistant.model === model;
  if (model && !same && !state.companions?.[provider]?.models.includes(model)) throw new UserError("Der Companion meldet dieses Modell nicht.");
  state.assistant = { prompt: prompt.trim(), skills: [...new Set(skills)], relay, provider, model };
}
export function rememberCompanion(state, provider, { models = [], watch, model }) {
  state.companions = { ...state.companions, [provider]: { at: Date.now(), models: [...new Set(models)].filter((name) => MODEL.test(name)).slice(0, 50), watch: !!watch, ...(model && { model }) } };
}

export const remember = (state, request) => { state.requests = [...state.requests ?? [], request].slice(-KEPT); };
export const settle = (state, run, result) => { const request = state.requests?.findLast(({ id }) => id === run); if (request) Object.assign(request, result); };

// ── Delegations ─────────────────────────────────────────────

const byId = (state, id) => state.delegations?.find((delegation) => delegation.id === id);
/** Whether a change of the approvals gives an agent something it does not have now. */
export function grants(db, state, { delegation: id, merge, deploy }) {
  const delegation = byId(state, id), now = delegation && releaseOf(db, state, delegation);
  return !now || (!!merge && !now.merge) || (!!deploy && !now.deploy);
}
function approved({ merge, deploy }, confirmed) {
  if ((merge || deploy) && confirmed !== true) throw new UserError("Merge oder Deployment ausdrücklich bestätigen.", 400, "CONFIRMATION_REQUIRED");
  return { merge, deploy };
}
function delegate(db, id, state, { task, note, confirmed, ...release }) {
  const known = state.delegations ?? [], item = db.get("SELECT kind, status FROM items WHERE project_id = ? AND id = ? AND deleted IS NULL", id, task);
  if (item?.kind !== "task" || item.status === "done") throw new UserError("Offene Aufgabe auswählen.");
  needsWrite(db, id);
  if (known.some((each) => each.task === task && isOpen(state, each))) throw new UserError("Aufgabe ist bereits delegiert.", 409);
  if (claimed(workState(db, task), Date.now())) throw new UserError("Aufgabe bereits übernommen.", 409);
  const open = known.filter((each) => isOpen(state, each) && db.get("SELECT 1 FROM items WHERE id = ? AND deleted IS NULL AND status IS NOT 'done'", each.task));
  if (open.length >= DELEGATED) throw new UserError("Zuerst offene Aufträge abschließen oder zurückziehen.");
  const delegation = { id: randomUUID(), task, at: Date.now(), note: note.trim(), epoch: state.epoch ?? 0, basis: taskBasis(db, task), ...approved(release, confirmed) };
  // The list stays short, but an assignment still running is never dropped from it.
  const kept = new Set([...open, ...known.filter((each) => !open.includes(each)).slice(-(KEPT - open.length - 1))]);
  state.delegations = [...known.filter((each) => kept.has(each)), delegation];
  return delegation;
}
/** The person hands a task over, changes what is approved, or takes it back. */
export function manageDelegation(db, id, state, request, actor) {
  if (request.action === "delegate") return delegate(db, id, state, request);
  const delegation = byId(state, request.delegation), releasing = request.action === "release", granting = releasing && grants(db, state, request);
  // Taking an approval back works even when the delegation is over.
  if (!delegation || (!isOpen(state, delegation) && (!releasing || granting))) throw new UserError("Auftrag nicht mehr offen.", 409);
  if (!releasing) {
    delegation.withdrawn = Date.now();
    endClaim(db, delegation.task, actor);
    return delegation;
  }
  // Granting renews what the approvals rest on, so one that has lapsed is not carried along.
  const now = granting ? releaseOf(db, state, delegation) : delegation, next = { merge: request.merge ?? now.merge, deploy: request.deploy ?? now.deploy };
  return Object.assign(delegation, granting ? { ...approved(next, request.confirmed), basis: taskBasis(db, delegation.task) } : next);
}

function statusOf(state, delegation, item, work) {
  if (!isOpen(state, delegation)) return endOf(delegation);
  if (!item || item.deleted) return "removed";
  if (item.status === "done") return "completed";
  if (["implemented", "verified"].includes(work.stage)) return work.stage;
  if (work.claim) return claimed(work, Date.now()) ? "working" : "stalled";
  return delegation.agent ? "released" : "waiting";
}
function delegationView(db, id, state, delegation) {
  const { task, at, epoch, basis, done, ...shown } = delegation, item = db.get("SELECT title, status, deleted FROM items WHERE project_id = ? AND id = ?", id, task), work = item ? workState(db, task) : {};
  const status = statusOf(state, delegation, item, work), checkpoint = work.head && JSON.parse(db.get("SELECT checkpoint FROM task_work WHERE task = ? AND rev = ?", task, work.head)?.checkpoint ?? "null");
  const view = { ...shown, task, at, ...releaseOf(db, state, delegation), title: item?.title ?? "", status };
  if (status === "working") view.until = work.claim.expires;
  // Only what was recorded after the task was handed over is a result of that.
  if (checkpoint?.at >= at) view.result = Object.fromEntries(["completed", "next", "blockers", "questions", "tests", "refs", "at"].map((key) => [key, checkpoint[key]]));
  if (work.verification?.at >= at) view.evidence = work.verification.results.map((result, index) => ({ text: work.criteria?.[index]?.text, ...result }));
  return view;
}

/** A result can be far longer than a whole packet may be. What is cut says so. */
function shortened(view) {
  let cut = false;
  const clip = (value, characters, entries) => {
    if (typeof value === "string" && value.length > characters) { cut = true; return `${value.slice(0, characters).toWellFormed()} … [gekürzt]`; }
    if (Array.isArray(value)) { cut ||= value.length > entries; return value.slice(0, entries).map((each) => clip(each, characters, entries)); }
    return value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, each]) => [key, clip(each, characters, entries)])) : value;
  };
  let short = clip(view, 600, 8);
  if (JSON.stringify(short).length > 12_000) short = clip(view, 200, 4);
  return cut ? { ...short, truncated: true } : short;
}

/**
 * What the person's settings add to a review packet. It guides the work and
 * never grants anything. A companion hands the packet to a model without any
 * tools: how to write is the one part of the standard it can use, without the
 * defaults the person's own rules replace.
 */
export function assistantPacket(db, id, state, { standard = false, catalogOf = skillCatalog }) {
  const { prompt, skills: chosen = [] } = state.assistant ?? {}, { core, skills } = catalogOf({ refreshExternal: true }), told = ({ name, body }) => ({ name, text: body.slice(0, SKILL_TEXT) });
  const rules = rulesOf(db, id).body, selected = skills.filter(({ name }) => chosen.includes(name));
  const replaced = overrides([rules, prompt, ...selected.filter(({ origin }) => origin === "external").map((skill) => told(skill).text)].join("\n"));
  const effective = (skill) => told(adapted(skill, replaced)), guides = selected.map(effective);
  const { task } = state.pending, delegation = task && state.delegations?.findLast((each) => each.task === task);
  return { ...(prompt && { instructions: prompt }), ...(guides.length && { skills: guides }), ...(standard && { standard: core.filter(({ name }) => name === "astwerk-writing").map(effective) }),
    ...(rules && { work_rules: withoutChoices(rules) }), ...(delegation && { task_result: shortened(delegationView(db, id, state, delegation)) }) };
}

/** For the board: settings, companions, and the newest requests and delegations first. */
export function assistantBoard(db, id, state) {
  const now = Date.now(), { pending } = state;
  const requests = (state.requests ?? []).map((request) => {
    if (!["waiting", "running"].includes(request.state)) return request;
    if (pending?.run !== request.id) return { ...request, state: "cancelled" };
    const since = pending.claimed ?? (pending.auto ? pending.at : now);
    return now - since > RUN_MS ? { ...request, state: "expired" } : request;
  });
  return { assistant: state.assistant, requests: requests.reverse(), delegations: (state.delegations ?? []).map((each) => delegationView(db, id, state, each)).reverse(),
    companions: Object.entries(state.companions ?? {}).map(([provider, seen]) => ({ provider, ...seen, running: seen.watch && now - seen.at < SEEN_MS })) };
}
