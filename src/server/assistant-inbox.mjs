// An explicit per-project grant belongs to the tested assistant on this
// computer. No grant, queue or preview travels with a project export.
import { assistantGuidance } from "./guidance.mjs";
import { randomUUID } from "node:crypto";
import { arrange, excerpts } from "./assistant-filing.mjs";
import { epoch, saveGrant } from "./assistant-queue.mjs";
import { once } from "./board-receipts.mjs";
import { now } from "./database.mjs";
import { UserError } from "./errors.mjs";
import { checkRevision, project } from "./projects.mjs";
import { PAGE, automaticBatch, catalogue, filePlan, invalidPlan } from "./task-filing.mjs";

const changed = () => { throw new UserError("Freigabe geändert.", 403); };
const needsHelp = rows => rows.some(row => !row.targets.length && row.source !== "assigned");
const paused = grant => grant?.failures >= 3;

export function inboxAssistant(db, { configuration, granted, run, cancel, busy, closing }) {
  const plans = new Map();
  let timer, previous;
  function access(id) {
    const { provider, model, generation, read, filing } = configuration(db), { rev, aiAccess, archived } = project(db, id);
    const allowed = !!read && !!granted(db, id), writable = aiAccess === "write" && !archived;
    const grant = allowed && writable && filing?.[id]?.epoch === epoch(db, id) ? filing[id] : null;
    return { allowed, writable, archived, provider, model, generation, rev, grant };
  }
  const status = id => db.read(() => {
    const { allowed, writable, provider, model, generation, grant } = access(id);
    return { allowed, writable, provider: allowed ? provider : null, model: allowed ? model : null,
      generation, automatic: !!grant, running: busy(id), last: grant?.last ?? null, error: grant?.error ?? null,
      paused: paused(grant),
      pending: !!grant && !!(Object.keys(grant.tasks).length || Object.keys(grant.uploads).length) };
  });
  function permission(id, { enabled, confirmed, generation, expected_revision }) {
    db.write(() => {
      const current = access(id);
      if (current.generation !== generation) changed();
      if (enabled) {
        checkRevision(db, id, expected_revision);
        if (!confirmed || !current.allowed || !current.writable) changed();
        if (current.grant) return;
        // The existing revocation trigger increments this epoch even if the
        // project is reopened or its write access given back immediately.
        db.run("INSERT OR IGNORE INTO project_reviews VALUES (?, '{}')", id);
        saveGrant(db, id, { epoch: epoch(db, id), tasks: {}, uploads: {} }, 1);
      } else saveGrant(db, id, null, 1);
    });
    cancel(id);
    watch();
    return status(id);
  }
  function retry(id, { generation, expected_revision }) {
    db.write(() => {
      const current = access(id);
      if (!current.grant?.error || current.generation !== generation) changed();
      checkRevision(db, id, expected_revision);
      const { epoch, tasks, uploads, last } = current.grant;
      saveGrant(db, id, { epoch, tasks, uploads, last });
    });
    return status(id);
  }
  function guard(id, base, useModel, automatic = false) {
    if (closing.aborted || base.restore !== db.generation()) changed();
    const current = access(id);
    if (current.archived || (useModel && (!current.allowed || current.generation !== base.generation)) ||
        (automatic && !current.grant)) changed();
    checkRevision(db, id, base.rev);
    return current;
  }
  async function preview(id, { expected_revision: rev, generation, use_model: useModel, offset = 0 }) {
    const base = { rev, generation, restore: db.generation() }, check = () => guard(id, base, useModel);
    const pool = db.read(() => { check(); return catalogue(db, id); });
    const rows = pool.inbox.slice(offset, offset + PAGE).map(pool.matchTask);
    if (useModel && needsHelp(rows)) await run(id, check, ask => arrange(pool, rows, [], ask, assistantGuidance(db, id)));
    check();
    const token = randomUUID();
    for (const [key, plan] of plans) if (plan.until <= Date.now()) plans.delete(key);
    if (plans.size >= 12) plans.delete(plans.keys().next().value);
    plans.set(token, { id, base, useModel, rows, until: Date.now() + 15 * 60_000 });
    return { token, rows, offset, total: pool.inbox.length, size: PAGE };
  }
  function apply(id, input) {
    return once(db, "file_inbox", { ...input, project: id }, () => db.write(() => {
      const { token, selected, confirmed, expected_revision } = input, plan = plans.get(token);
      if (!confirmed || plan?.id !== id || plan.until <= Date.now() || plan.base.rev !== expected_revision) invalidPlan();
      guard(id, plan.base, plan.useModel);
      const rows = plan.rows.filter(row => row.targets.length && selected.includes(row.id));
      if (!rows.length || rows.length !== selected.length) invalidPlan();
      const result = filePlan(db, id, expected_revision, catalogue(db, id), rows);
      plans.delete(token);
      return result;
    }));
  }

  // Capture and commit on the same revision. A concurrent edit leaves the
  // queue untouched so the next run sees the person's latest assignments.
  function next() {
    const { filing } = configuration(db), ids = Object.keys(filing ?? {}).map(Number);
    const start = ids.indexOf(previous) + 1;
    for (const id of [...ids.slice(start), ...ids.slice(0, start)]) {
      const pending = filing[id], localOnly = paused(pending) || pending.retryAt > Date.now();
      const tasks = new Set(Object.keys(pending.tasks).slice(0, localOnly ? Infinity : PAGE).map(Number));
      const files = localOnly ? [] : Object.keys(pending.uploads).slice(0, 2).map(Number);
      if ((!tasks.size && !files.length) || !granted(db, id)) continue;
      const base = access(id);
      if (!base.grant || (localOnly && pending.localRev === base.rev)) continue;
      previous = id;
      const pool = catalogue(db, id);
      const rows = [];
      for (const task of pool.inbox) {
        if (!tasks.has(task.id)) continue;
        const row = pool.matchTask(task);
        if (!localOnly || row.targets.length) rows.push(row);
        if (rows.length === PAGE) break;
      }
      return { id, base: { ...base, restore: db.generation() }, rows, pool, files, tasks, localOnly };
    }
  }
  async function tick() {
    if (closing.aborted || busy()) return;
    const job = db.read(next);
    if (!job) return;
    const { id, base, rows, pool, files, tasks, localOnly } = job, check = () => guard(id, base, true, true);
    try {
      let sources = new Set(), review = { checks: [], incomplete: false };
      if (files.length || needsHelp(rows)) {
        await run(id, check, async ask => {
          const uploads = await excerpts(db, id, pool, files, base.grant.uploads, check);
          sources = new Set(uploads.map(entry => entry.id));
          if (uploads.length || needsHelp(rows)) review = await arrange(pool, rows, uploads, ask, assistantGuidance(db, id));
        });
      }
      db.write(() => {
        check();
        const grant = { ...(localOnly ? base.grant : {}), epoch: base.grant.epoch, tasks: { ...base.grant.tasks }, uploads: { ...base.grant.uploads }, last: base.grant.last };
        if (localOnly) grant.localRev = base.rev;
        const { ready, deferred } = automaticBatch(pool, rows);
        for (const task of localOnly ? ready.map(row => row.id) : tasks) if (!deferred.has(task)) delete grant.tasks[task];
        for (const file of files) delete grant.uploads[file];
        if (rows.length || files.length) {
          const result = filePlan(db, id, base.rev, pool, ready, sources);
          grant.last = { ...result, ...review, checked: sources.size, unreadable: files.length - sources.size, at: now(),
            remaining: ready.filter(row => !row.targets.length).length };
        }
        saveGrant(db, id, grant);
      });
    } catch (error) {
      if (closing.aborted) return;
      db.write(() => {
        try { check(); } catch { return; }
        // Keep the work for two retries and then wait for the person. Tasks
        // with a clear local destination can still proceed between attempts.
        const resume = error.details?.resume, failures = resume ? 0 : (base.grant.failures ?? 0) + 1;
        saveGrant(db, id, { ...base.grant, failures, localRev: localOnly ? base.rev : null,
          errorAt: base.grant.errorAt ?? now(), retryAt: resume ?? Date.now() + (failures === 1 ? 60_000 : 300_000),
          error: error instanceof UserError ? error.message : "Modellantwort konnte nicht verarbeitet werden." });
      });
      if (!(error instanceof UserError)) throw error;
    }
  }
  function watch() {
    clearInterval(timer);
    if (!closing.aborted && Object.keys(configuration(db).filing ?? {}).length)
      timer = setInterval(() => tick().catch(error => console.error(error)), 5_000).unref();
  }
  closing.addEventListener("abort", () => { clearInterval(timer); plans.clear(); });
  return { status, permission, retry, preview, apply, tick, watch };
}
