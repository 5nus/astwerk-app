// How agents work on a task: one of them claims it, plans it, saves how far it
// got, proves the criteria and completes it. A checkpoint notes what it was
// based on, so that whoever goes on sees what has changed since.
import { createHash } from "node:crypto";
import { changesSince } from "./activity.mjs";
import { now } from "./database.mjs";
import { UserError, checkItem, conflict } from "./errors.mjs";
import { item as itemOf } from "./items.mjs";
import { project as projectOf } from "./projects.mjs";
import { array, branch, choice, flag, id, label, object, project as projectInput, revision, string, number, variants } from "./schema.mjs";
import { available, claimed, delegatedTasks, delegationFor, endDelegations, noteDelegation, readyTasks, saveWork, workState } from "./work.mjs";

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function rulesOf(db, project, version = null) {
  const row = db.get("SELECT version, at, body FROM work_rules WHERE project_id = ?1 AND (?2 IS NULL OR version = ?2) ORDER BY version DESC LIMIT 1", project, version);
  if (!row && version) throw new UserError("Unbekannte Regelversion.");
  return row ?? { version: 0, body: "" };
}
function taskOf(c, task, write = false) {
  const item = c.item(task, write);
  if (item.kind !== "task") throw new UserError("Aufgabe erforderlich.");
  return item;
}
const blockersOf = (db, task) => db.all(`SELECT i.id, i.title, i.status, i.item_revision FROM links l JOIN items i ON i.id = l.from_id
  WHERE l.to_id = ? AND l.relation = 'blocks' AND i.deleted IS NULL AND i.certainty IS NOT 'outdated' ORDER BY i.id`, task);
const isBlocked = (db, work, task) => !!work.blocker || blockersOf(db, task).some(({ status }) => status !== "done");
/** What a result rests on: the task, its plan, the rules, its sources and what it waits for. A source that is gone is null. */
const basisOf = (db, { id: task, project, item_revision }, work) => ({
  item_revision, plan: work.plan_revision ?? 0, rules: rulesOf(db, project).version,
  sources: work.sources.map((source) => db.get("SELECT id, item_revision FROM items WHERE project_id = ? AND id = ? AND deleted IS NULL", project, source) ?? null),
  dependencies: blockersOf(db, task).map((blocker) => ({ id: blocker.id, item_revision: blocker.item_revision })),
});
function checkpointOf(db, task, rev) {
  if (!rev) return null;
  const stored = db.get("SELECT checkpoint FROM task_work WHERE task = ? AND rev = ?", task, rev)?.checkpoint;
  if (!stored) throw new UserError("Checkpoint fehlt.");
  return JSON.parse(stored);
}
/** The public name of a worker. Only who knows the secret, on this connection and in this project, can act under it. */
const workerOf = (c, project, secret) => createHash("sha256").update(JSON.stringify([c.identity, c.db.get("SELECT remote_key AS key FROM projects WHERE id = ?", project).key, secret])).digest("hex");

// ── The steps ───────────────────────────────────────────────
// Each changes `work`. `step`: { c, db, item, work, next, worker, at, request, lease, stale }.

const again = (work) => { work.stage = "open"; delete work.verification; };
/** Steps on a task nobody holds. */
const FREE = {
  claim({ db, item, work, request, lease, stale }) {
    if (item.status === "done" || isBlocked(db, work, item.id)) throw new UserError("Aufgabe abgeschlossen oder blockiert.");
    if (work.claim && work.critical) stale("Kritische Arbeit erfordert recover.");
    lease();
    if (request.critical) work.critical = true;
  },
  recover({ item, work, request, lease }) {
    if (item.status === "done") throw new UserError("Aufgabe abgeschlossen oder blockiert.");
    if (!work.claim || !work.critical || request.confirmed !== true) throw new UserError("Kritischen Ablauf ausdrücklich prüfen.", 400, "CONFIRMATION_REQUIRED");
    lease();
  },
};
/** Steps of the worker who holds it. */
const HELD = {
  release({ work }) { delete work.claim; },
  renew({ work, until }) { work.claim.expires = Math.max(work.claim.expires, until); },
  cancel({ work }) { delete work.claim.target; },
  handoff({ db, item, work, worker, request: { target } }) {
    if (!checkpointOf(db, item.id, work.head)?.next?.trim() || worker === target) throw new UserError("Checkpoint mit nächstem Schritt und anderes Ziel erforderlich.");
    work.claim.target = target;
  },
  plan({ c, item, work, next, request: { plan } }) {
    if (plan.sources?.some((source) => source === item.id || c.item(source).project !== item.project)) throw new UserError("Ungültige Quelle.");
    Object.assign(work, plan, { plan_revision: next });
    again(work);
  },
  checkpoint({ db, item, work, next, worker, at, request: { progress } }) {
    const base = basisOf(db, item, work);
    if (base.sources.includes(null)) throw new UserError("Quellen aktualisieren.");
    const checkpoint = { ...progress, version: next, previous: work.head ?? null, worker, generation: work.claim.generation, at, project_revision: projectOf(db, item.project).rev, base };
    work.head = next;
    return JSON.stringify(checkpoint);
  },
  implement({ work }) { again(work); work.stage = "implemented"; },
  verify({ db, item, work, worker, at, request: { results } }) {
    const base = basisOf(db, item, work), proven = results.length === work.criteria.length && results.every(({ passed, evidence }, index) => passed && (!work.criteria[index].evidence_required || evidence?.trim()));
    if (work.stage !== "implemented" || base.sources.includes(null) || isBlocked(db, work, item.id) || !proven) throw new UserError("Implementierung, erfüllte Kriterien und erforderliche Nachweise prüfen.");
    Object.assign(work, { verification: { base, worker, at, results }, stage: "verified" });
  },
  complete({ db, item, work, stale }) {
    if (work.stage !== "verified" || !same(work.verification.base, basisOf(db, item, work)) || isBlocked(db, work, item.id)) stale("Aktuelle Prüfung erforderlich.");
    delete work.claim;
    work.stage = "completed";
  },
};

function change(c, request) {
  const { db } = c, item = taskOf(c, request.id, true), { id: task, project } = item, work = workState(db, task), at = Date.now(), { action } = request, next = work.work_revision + 1, worker = workerOf(c, project, request.secret);
  const stale = (message) => { throw conflict(message, work.work_revision, { id: task }); }, foreign = () => { throw new UserError("Claim gehört einer anderen Arbeitsinstanz.", 403); };
  if (request.expected_work_revision !== work.work_revision) stale("task_context erneut lesen.");
  checkItem(item, request.expected_revision);
  const { rev } = projectOf(db, project);
  if (request.project_revision !== undefined && request.project_revision !== rev) throw conflict("Projektbasis prüfen.", rev, { project });
  const until = at + (request.ttl_seconds ?? 1800) * 1000, lease = () => { work.claim = { worker, generation: next, expires: until }; };
  const step = { c, db, item, work, next, worker, at, request, lease, until, stale };
  let checkpoint = null;
  if (Object.hasOwn(FREE, action)) {
    if (claimed(work, at)) stale("Aufgabe bereits übernommen.");
    FREE[action](step);
    if (work.stage === "completed") again(work);
  } else if (action === "unblock") {
    if (!available(work, at)) stale("Blockade über den Claim bearbeiten.");
    if (!work.blocker) throw new UserError("Kein manueller Blockadegrund.");
    delete work.blocker;
    work.plan_revision = next;
  } else if (action === "accept") {
    if (work.claim?.target !== worker) foreign();
    if (!claimed(work, at)) stale("Übergabe abgelaufen.");
    lease();
  } else {
    if (work.claim?.worker !== worker) foreign();
    if (!claimed(work, at)) stale("Claim abgelaufen.");
    if (work.claim.target && action !== "cancel" && action !== "release") stale("Zuerst Übergabe zurücknehmen.");
    if (!Object.hasOwn(HELD, action)) throw new UserError("Unbekannte Aktion.");
    checkpoint = HELD[action](step) ?? null;
  }
  work.work_revision = next;
  if (action === "complete") {
    db.run("UPDATE items SET status = 'done', updated_at = ?, review = 1 WHERE id = ?", now(), task);
    work.completed_revision = itemOf(db, task).item_revision;
  }
  saveWork(db, { task, project, action, worker, checkpoint, at }, work);
  if (!c.person) noteDelegation(db, project, task, c.actor);
  if (action === "complete") endDelegations(db, project, task);
  db.touch(project, c.actor, `Aufgabe #${task} · ${action}`, task);
  return { id: task, work_revision: next, item_revision: itemOf(db, task).item_revision, revision: projectOf(db, project).rev, claim: work.claim ?? null };
}

// ── Reading ─────────────────────────────────────────────────

const PARTS = ["task", "checkpoint", "dependencies", "rules", "sources", "decisions", "verification", "changes"];
/** Everything needed to go on with a task. What exceeds the budget is named and can be read in parts. */
function context(c, { id: task, version, since_revision: since, budget = 12_000, section, offset = 0, expected_revision: expected }) {
  const { db } = c, item = taskOf(c, task), { project, title, body, status, item_revision } = item, { rev } = projectOf(db, project), at = Date.now();
  if ((offset || expected !== undefined) && expected !== rev) throw conflict("Kontext neu laden.", rev, { project });
  if (version && !c.history) throw new UserError("Historienrecht erforderlich.", 403);
  if (offset && !section) throw new UserError("Abschnitt für offset erforderlich.");
  const work = workState(db, task), { verification = null, stage } = work, checkpoint = checkpointOf(db, task, version ?? work.head), base = basisOf(db, item, work), dependencies = blockersOf(db, task), blocked = isBlocked(db, work, task), done = status === "done";
  const sources = work.sources.map((source) => db.get(`SELECT id, kind, title, status, item_revision, url, substr(body, 1, 800) AS excerpt, length(body) > 800 AS truncated FROM items
    WHERE id = ? AND project_id = ? AND deleted IS NULL`, source, project) ?? { unavailable: true });
  c.track(project, [...sources, ...dependencies].map((row) => row.id));
  // Completing the task changed it; that alone does not make its proof stale.
  const proven = verification && { ...verification.base, ...(done && stage === "completed" && { item_revision: work.completed_revision }) };
  const result = {
    id: task, revision: rev, item_revision, work_revision: work.work_revision, head: work.head ?? null, status, stage: done ? "completed" : stage === "completed" ? "open" : stage, critical: !!work.critical,
    claim: work.claim ? { ...work.claim, expired: !claimed(work, at) } : null, blocked, ready: !done && !blocked && available(work, at),
    stale: checkpoint && Object.keys(base).filter((key) => !same(base[key], checkpoint.base[key])), verification_stale: proven && !same(base, proven),
  };
  const delegation = delegationFor(db, project, task);
  if (delegation) result.delegation = delegation;
  // Without the right to read history, entries that are gone stay unnamed.
  if (!c.history) for (const stored of [checkpoint?.base, verification?.base]) for (const key of ["sources", "dependencies"])
    if (stored) stored[key] = stored[key].map((row) => (row && base[key].some((current) => current?.id === row.id) ? row : null));
  const parts = {
    task: { title, body, status, criteria: work.criteria, priority: work.priority, blocker: work.blocker, refs: work.refs }, checkpoint, dependencies, rules: rulesOf(db, project), sources,
    decisions: sources.filter((source) => source.kind === "decision" && source.status === "done"), verification,
    changes: checkpoint || since !== undefined ? changesSince(db, project, since ?? checkpoint.project_revision) : null,
  };
  if (section) {
    const json = JSON.stringify(parts[section]), end = offset + budget;
    return { ...result, section, chunk: json.slice(offset, end), next_offset: end < json.length ? end : null };
  }
  result.omitted = [];
  let left = budget;
  for (const key of PARTS) {
    const { length } = JSON.stringify(parts[key]);
    if (length > left) result.omitted.push(key);
    else { result[key] = parts[key]; left -= length; }
  }
  return result;
}
function ready(c, { project: value, offset = 0, limit = 30 }) {
  const { db } = c, project = c.project(value), rows = readyTasks(db, project), delegated = delegatedTasks(db, project), end = offset + limit;
  const items = rows.slice(offset, end).map((row) => ({ ...row, ...(delegated.has(row.id) && { delegated: true }) }));
  c.track(project, items.map((row) => row.id));
  return { revision: projectOf(db, project).rev, items, next_offset: end < rows.length ? end : null };
}
function updateRules(c, { project: value, expected_revision: expected, body }) {
  const { db } = c, project = c.project(value, true), { rev } = projectOf(db, project), version = rulesOf(db, project).version + 1;
  if (expected !== rev) throw conflict("Regeln erneut lesen.", rev, { project });
  db.run("INSERT INTO work_rules VALUES (?,?,?,?)", project, version, Date.now(), body);
  db.touch(project, c.actor, `Arbeitsregeln · Version ${version}`);
  return { version, revision: projectOf(db, project).rev };
}

// ── As operations ───────────────────────────────────────────

const secret = { type: "string", pattern: "^[0-9a-f]{64}$", description: "Geheime zufällige 32 Bytes als Hex pro Arbeitsinstanz. Nie im Projekt ablegen." };
const worker = { type: "string", pattern: "^[a-f0-9]{64}$" }, ttl_seconds = number(1, 604_800), note = label(4000);
const refs = array(object({ type: choice("branch", "commit", "pull_request", "file", "document"), value: label(1000) }), 32);
const some = (properties) => ({ ...object(properties, []), minProperties: 1 });
const plan = some({ priority: number(0, 100), critical: flag, blocker: string(1000), criteria: array(object({ text: label(500), evidence_required: flag }, ["text"]), 32), refs, sources: { ...array(id, 32), uniqueItems: true } });
const progress = some({ goal: note, completed: note, next: note, questions: note, blockers: note, risks: note, context: note, decisions: array(object({ decision: label(500), reason: label(1000) }), 16), rejected: note,
  tests: array(object({ test: label(500), result: label(1000) }), 16), pending: note, refs });
const step = (action, fields = {}, required = Object.keys(fields)) => branch("action", action, { id, secret, expected_revision: id, expected_work_revision: revision, ...fields }, ["id", "secret", "expected_revision", "expected_work_revision", ...required]);

export const TASK_OPERATIONS = [
  { name: "task_worker", title: "Arbeitsinstanz bestimmen", read: true, description: "Öffentliche Übergabeadresse aus Projekt, authentifizierter Verbindung und eigenem geheimem Zufallswert. Nur worker weitergeben.",
    input: object({ project: projectInput, secret }), run: (c, a) => ({ worker: workerOf(c, c.project(a.project, true), a.secret) }) },
  { name: "ready_tasks", title: "Ausführbare Aufgaben", read: true, description: "Nach Priorität absteigend, dann ID. Ohne Blockaden, aktive Claims und kritische abgelaufene Claims.",
    input: object({ project: projectInput, offset: revision, limit: number(1, 100) }, ["project"]), run: ready },
  { name: "task_context", title: "Aufgabe fortsetzen", read: true,
    description: "Aktueller Stand mit stale-Feldern und Änderungen. budget in UTF-16-Zeichen für Inhalte. omitted über section als JSON-Teile mit offset und expected_revision=revision nachladen. version für ältere Checkpoints mit Historienrecht.",
    input: object({ id, version: id, since_revision: revision, budget: number(256, 64_000), section: choice(...PARTS), offset: revision, expected_revision: revision }, ["id"]), run: context },
  { name: "task_claim", title: "Aufgabe übernehmen oder übergeben",
    description: "Aus task_context item_revision und work_revision verwenden. Standard 1800 Sekunden. handoff an worker aus task_worker, accept durch Ziel. Kritischen Ablauf vor recover prüfen.",
    input: variants("action", step("claim", { ttl_seconds, critical: flag }, []), step("recover", { ttl_seconds, confirmed: { const: true } }, ["confirmed"]), step("renew", { ttl_seconds }), step("release"),
      step("handoff", { target: worker }), step("accept", { ttl_seconds }, []), step("cancel")), run: change },
  { name: "task_progress", title: "Arbeitsstand speichern",
    description: "unblock entfernt freie manuelle Blockade. plan ändert einzelne Felder, ersetzt Listen und setzt Prüfung zurück. sources enthält Eintrags-IDs inkl. Entscheidungen. checkpoint ist ein vollständiger neuer Stand auf project_revision. implement, verify auf project_revision mit einem Ergebnis pro Kriterium in Reihenfolge, complete.",
    input: variants("action", step("unblock"), step("plan", { plan }), step("checkpoint", { progress, project_revision: revision }), step("implement"),
      step("verify", { project_revision: revision, results: array(object({ passed: flag, evidence: note }, ["passed"]), 32) }), step("complete")), run: change },
  { name: "work_rules", title: "Arbeitsregeln lesen", read: true, description: "Deklarativ. Frühere version nur mit Historienrecht.", input: object({ project: projectInput, version: id }, ["project"]),
    run(c, { project: value, version }) {
      if (version && !c.history) throw new UserError("Historienrecht erforderlich.", 403);
      const project = c.project(value);
      return { revision: projectOf(c.db, project).rev, ...rulesOf(c.db, project, version) };
    } },
  { name: "update_work_rules", title: "Arbeitsregeln ersetzen", description: "Neue Version auf Basis der Projektrevision. Keine Berechtigungsvergabe.",
    input: object({ project: projectInput, expected_revision: revision, body: string(16_000) }), run: updateRules },
];
