// How agents work on a task: one of them claims it, plans it, saves how far it
// got, proves the criteria and completes it. A checkpoint notes what it was
// based on, so that whoever goes on sees what has changed since.
import { createHash } from "node:crypto";
import { changesSince } from "./activity.mjs";
import { now } from "./database.mjs";
import { UserError, checkItem, conflict } from "./errors.mjs";
import { currentVision } from "./guidance.mjs";
import { item as itemOf } from "./items.mjs";
import { project as projectOf } from "./projects.mjs";
import { array, branch, choice, flag, id, label, object, project as projectInput, revision, string, number, variants } from "./schema.mjs";
import { compareVision } from "./vision-check.mjs";
import { readRules, rulesOf, updateRules } from "./work-rules.mjs";
import { available, claimed, delegatedTasks, delegationFor, endDelegations, noteDelegation, readyTasks, saveWork, workState } from "./work.mjs";

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function taskOf(c, task, write = false) {
  const item = c.item(task, write);
  if (item.kind !== "task") throw new UserError("Aufgabe erforderlich.");
  return item;
}
const blockersOf = (db, task) => db.all(`SELECT i.id, i.title, i.status, i.item_revision FROM links l JOIN items i ON i.id = l.from_id
  WHERE l.to_id = ? AND l.relation = 'blocks' AND i.deleted IS NULL ORDER BY i.id`, task);
const isBlocked = (db, work, task) => !!work.blocker || blockersOf(db, task).some(({ status }) => status !== "done");
/** What a result rests on: the task, its plan, the rules, its sources and what it waits for. A source that is gone is null. */
const basisOf = (db, { id: task, project, item_revision }, work) => ({
  item_revision, plan: work.plan_revision ?? 0, rules: rulesOf(db, project).version, vision: currentVision(db, project).vision_key,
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
  verify({ c, db, item, work, worker, at, request: { results } }) {
    const base = basisOf(db, item, work), proven = results.length === work.criteria.length && results.every(({ passed, evidence }, index) => passed && (!work.criteria[index].evidence_required || evidence?.trim()));
    if (work.stage !== "implemented" || base.sources.includes(null) || isBlocked(db, work, item.id) || !proven) throw new UserError("Implementierung, erfüllte Kriterien und erforderliche Nachweise prüfen.");
    const vision_check = compareVision(db, item.project, c.visionCheck);
    Object.assign(work, { verification: { base, worker, at, results, vision_check }, stage: "verified" });
  },
  complete({ c, db, item, work, worker, stale }) {
    if (work.stage !== "verified" || !same(work.verification.base, basisOf(db, item, work)) || isBlocked(db, work, item.id)) stale("Aktuelle Prüfung erforderlich.");
    if (work.verification.vision_check) {
      if (work.verification.worker !== worker) stale("Die übernehmende Instanz muss die Vision selbst prüfen.");
      c.visionCheck = work.verification.vision_check;
    }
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

/** A small board view of current assignments. Never disclose worker
 * identifiers, lease tokens, drafts of rules or the whole progress log. */
export function openAssignments(db, project) {
  const rows = db.all(`SELECT i.id, i.title, i.item_revision, w.at, count(*) OVER () AS total,
      (SELECT json_extract(checkpoint, '$.next') FROM task_work WHERE task = i.id AND rev = json_extract(w.state, '$.head')) AS next
    FROM items i JOIN task_work w ON w.task = i.id AND w.rev = (SELECT max(rev) FROM task_work WHERE task = i.id)
    WHERE i.project_id = ? AND i.deleted IS NULL AND i.kind = 'task' AND i.status <> 'done'
      AND (json_type(w.state,'$.claim') = 'object' OR json_extract(w.state,'$.stage') IN ('implemented','verified'))
    ORDER BY w.at DESC, i.id LIMIT 20`, project);
  return { total: rows[0]?.total ?? 0, items: rows.map(({ id, title, item_revision, at, next }) => {
    const work = workState(db, id), { claim, stage } = work;
    const stale = stage === "verified" && (!same(work.verification.base, basisOf(db, { id, project, item_revision }, work))
      || isBlocked(db, work, id) || (!!work.verification.vision_check && work.verification.worker !== claim?.worker));
    return { id, title, at: new Date(at).toISOString(), stage, stale, next, expires: claim?.expires, handoff: !!claim?.target };
  }) };
}

const PARTS = ["task", "checkpoint", "dependencies", "rules", "sources", "verification", "changes"];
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
    id: task, revision: rev, vision_key: base.vision, item_revision, work_revision: work.work_revision, head: work.head ?? null, status, stage: done ? "completed" : stage === "completed" ? "open" : stage, critical: !!work.critical,
    claim: work.claim ? { ...work.claim, expired: !claimed(work, at) } : null, blocked, ready: !done && !blocked && available(work, at),
    stale: checkpoint && Object.keys(base).filter((key) => !same(base[key], checkpoint.base[key])), verification_stale: proven && !same(base, proven),
  };
  const delegation = delegationFor(db, project, task);
  if (delegation) result.delegation = delegation;
  // A stale comparison quotes an older vision. Apply the same restriction
  // to the full context and every paged section before serialization.
  if (!c.history) {
    if (verification?.vision_check && verification.vision_check.vision_key !== base.vision) delete verification.vision_check;
    for (const stored of [checkpoint?.base, verification?.base]) if (stored) {
      if (stored.vision !== base.vision) delete stored.vision;
      for (const key of ["sources", "dependencies"]) stored[key] = stored[key].map((row) => (row && base[key].some((current) => current?.id === row.id) ? row : null));
    }
  }
  const parts = {
    task: { title, body, status, criteria: work.criteria, priority: work.priority, blocker: work.blocker, refs: work.refs }, checkpoint, dependencies, rules: rulesOf(db, project), sources,
    verification,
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

// ── As operations ───────────────────────────────────────────

const secret = { type: "string", pattern: "^[0-9a-f]{64}$", description: "Ein geheimer Zufallswert aus 64 Hexadezimalziffern. Denk ihn dir einmal für diese Unterhaltung aus und gib ihn überall gleich an. Speichere ihn nie im Projekt." };
const worker = { type: "string", pattern: "^[a-f0-9]{64}$" }, ttl_seconds = number(1, 604_800), note = label(4000);
const refs = array(object({ type: choice("branch", "commit", "pull_request", "file", "document"), value: label(1000) }), 32);
const some = (properties) => ({ ...object(properties, []), minProperties: 1 });
const plan = some({ priority: number(0, 100), critical: flag, blocker: string(1000), criteria: array(object({ text: label(500), evidence_required: flag }, ["text"]), 32), refs, sources: { ...array(id, 32), uniqueItems: true } });
const progress = some({ goal: note, completed: note, next: note, questions: note, blockers: note, risks: note, context: note, decisions: array(object({ decision: label(500), reason: label(1000) }), 16), rejected: note,
  tests: array(object({ test: label(500), result: label(1000) }), 16), pending: note, refs });
const step = (action, fields = {}, required = Object.keys(fields)) => branch("action", action, { id, secret, expected_revision: id, expected_work_revision: revision, ...fields }, ["id", "secret", "expected_revision", "expected_work_revision", ...required]);

const MONTH = 30 * 86_400_000;
/** Taking turns is of use once several AI applications work here, or a task was already shared or handed over. */
const sharing = ({ db }) => db.all("SELECT 1 FROM clients WHERE last_seen > ? LIMIT 2", new Date(Date.now() - MONTH).toISOString()).length > 1
  || !!db.get("SELECT 1 FROM task_work UNION ALL SELECT 1 FROM project_reviews WHERE json_array_length(state, '$.delegations') > 0 LIMIT 1");

export const TASK_OPERATIONS = [
  { name: "task_worker", title: "Arbeitsinstanz bestimmen", read: true, shown: sharing, description: "Nennt die Adresse, unter der dir eine andere KI eine Aufgabe übergeben kann. Sie ergibt sich aus Projekt, Verbindung und secret. Gib nur worker weiter, nie secret.",
    input: object({ project: projectInput, secret }), run: (c, a) => ({ worker: workerOf(c, c.project(a.project, true), a.secret) }) },
  { name: "ready_tasks", title: "Ausführbare Aufgaben", read: true, shown: sharing, description: "Nennt die offenen Aufgaben, die gerade jemand übernehmen kann, die wichtigsten zuerst. Was blockiert ist oder woran schon jemand arbeitet, fehlt darin.",
    input: object({ project: projectInput, offset: revision, limit: number(1, 100) }, ["project"]), run: ready },
  { name: "task_context", title: "Aufgabe fortsetzen", read: true, shown: sharing,
    description: "Liest alles, was man braucht, um an einer Aufgabe weiterzuarbeiten, auch wenn eine andere KI sie begonnen hat. stale nennt, was sich seit dem letzten Zwischenstand geändert hat. Was nicht in budget (Zeichen) passt, steht in omitted; section lädt es nach, mit offset und expected_revision=revision. Eine frühere version des Zwischenstands braucht das Historienrecht.",
    input: object({ id, version: id, since_revision: revision, budget: number(256, 64_000), section: choice(...PARTS), offset: revision, expected_revision: revision }, ["id"]), run: context },
  { name: "task_claim", title: "Aufgabe übernehmen oder übergeben", shown: sharing,
    description: "Übernimmt eine Aufgabe, damit nicht zwei KIs zugleich daran arbeiten, oder gibt sie weiter. expected_revision und expected_work_revision sind item_revision und work_revision aus task_context. claim belegt sie für ttl_seconds, sonst für 30 Minuten. renew verlängert das, release gibt sie frei. handoff übergibt sie an den worker einer anderen KI, sobald ein Zwischenstand mit dem nächsten Schritt gespeichert ist. Diese nimmt mit accept an, cancel nimmt die Übergabe zurück. recover übernimmt eine als critical markierte Aufgabe, deren Zeit abgelaufen ist. Prüfe vorher, was daran schon geschehen ist.",
    input: variants("action", step("claim", { ttl_seconds, critical: flag }, []), step("recover", { ttl_seconds, confirmed: { const: true } }, ["confirmed"]), step("renew", { ttl_seconds }), step("release"),
      step("handoff", { target: worker }), step("accept", { ttl_seconds }, []), step("cancel")), run: change },
  { name: "task_progress", title: "Arbeitsstand speichern", shown: sharing,
    description: "Hält fest, wie weit die Arbeit an einer übernommenen Aufgabe ist. plan setzt Kriterien, Priorität und in sources die Einträge, auf die sie sich stützt; eine Liste ersetzt die bisherige, und danach ist neu zu prüfen. checkpoint speichert den ganzen Zwischenstand, nicht nur das Neue. Fertig wird eine Aufgabe in drei Schritten: implement, dann verify mit einem Ergebnis je Kriterium in derselben Reihenfolge und, wenn das Projekt eine Vision hat, mit vision_check, dann complete. unblock hebt einen von Hand gesetzten blocker an einer freien Aufgabe auf.",
    input: variants("action", step("unblock"), step("plan", { plan }), step("checkpoint", { progress, project_revision: revision }), step("implement"),
      step("verify", { project_revision: revision, results: array(object({ passed: flag, evidence: note }, ["passed"]), 32) }), step("complete")), run: change },
  { name: "work_rules", title: "Arbeitsregeln lesen", read: true, description: "Liest die Regeln, die die Person für die Arbeit an diesem Projekt festgelegt hat. Sie kommen auch von selbst mit der ersten Antwort aus dem Projekt. Arbeitsregeln erteilen keine Rechte. Eine frühere version braucht das Historienrecht.", input: object({ project: projectInput, version: id }, ["project"]),
    run: readRules },
  { name: "update_work_rules", title: "Arbeitsregeln vorschlagen", description: "Schlägt neue Arbeitsregeln für das Projekt vor. Nur auf Auftrag. body ist der ganze Text, der die bisherigen Regeln ersetzen soll. Bis die Person ihn in Astwerk übernimmt, gelten die bisherigen weiter.",
    input: object({ project: projectInput, expected_revision: revision, body: string(16_000) }), run: updateRules },
];
