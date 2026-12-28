// How an AI application calls an operation: on which projects it may, and what
// is recorded of it. It sees the projects whose AI access allows it and writes
// only where that says so; what it changes is marked for review and carries
// its name. The person at the board needs none of this (board-api.mjs).
import { now } from "./database.mjs";
import { settleFolder, understood } from "./former-kinds.mjs";
import { problemsOf } from "./schema.mjs";
import { UserError, checkItem, missing, operational } from "./errors.mjs";
import { fileRoots } from "./file-input.mjs";
import { item as itemOf } from "./items.mjs";
import { projects, trashedProjects } from "./projects.mjs";
import { receiptFor } from "./receipts.mjs";
import { recordEvents, safe } from "./timeline.mjs";
import { checkDescriptions } from "./descriptions.mjs";
import { completionChecks, visionCheck } from "./vision-check.mjs";
import { isObject, quoted } from "./values.mjs";

const denied = (message) => new UserError(message, 403), on = (name) => process.env[name] === "on";
/** Rights whoever runs Astwerk grants beyond single projects. */
const rights = () => ({ history: on("ASTWERK_MCP_HISTORY"), trash: on("ASTWERK_MCP_TRASH"), purge: on("ASTWERK_MCP_PURGE") });
const REVIEWING = ["begin_project_review", "submit_project_review", "fail_project_review"];

/**
 * An AI application on this computer. `localFiles`: it may name files by their
 * path, below `roots`. `reviewProject`: it may only review that one project.
 * `connection` with `writes`, `creates`, `history` and `only` (keys of
 * projects) is what the person allowed this app (connections.mjs).
 */
export function aiCaller(db, { reviewProject = null, localFiles = false, roots = fileRoots(), connection = "local", ...given } = {}) {
  return { db, reviewProject, localFiles, roots, writes: true, creates: true, only: null, ...rights(), ...given, identity: { principal: "owner", connection: reviewProject ? "review-only" : connection, authorizedClient: null } };
}
/** Whether the app may know of a project at all, as SQL over its key. */
const within = ({ only }, column = "remote_key") => (only ? `AND ${column} IN (SELECT value FROM json_each('${JSON.stringify(only).replaceAll("'", "''")}'))` : "");

/** Projects the caller sees, as in the project bar. */
function visibleProjects(c, trashed = false) {
  const { db, only } = c, chosen = only && new Set(db.all(`SELECT id FROM projects WHERE 1 ${within(c)}`).map(({ id }) => id));
  // A read-only grant limits the whole list, even on projects other apps may edit.
  return (trashed ? trashedProjects(db) : projects(db)).filter(({ id, aiAccess }) => aiAccess !== "none" && (!chosen || chosen.has(id))).map((project) => (!c.writes || (project.archived && !trashed) ? { ...project, aiAccess: "read" } : project));
}
/** id → name of the projects the caller may read. Unlike `visibleProjects` it counts no entries and leaves no trace. */
export const readableProjects = (c) => new Map(c.db.all(`SELECT id, name FROM projects WHERE trashed_at IS NULL AND ai_access <> 'none' ${within(c)}`).map(({ id, name }) => [id, name]));

const spoken = (name) => name.trim().replace(/^(?:projekt|project)\s+/i, "").toLowerCase();
function resolveProject(c, value, write, trashed) {
  const { db } = c;
  if (c.reviewProject && (value !== c.reviewProject || !db.get(`SELECT 1 FROM projects p JOIN project_reviews r ON r.project_id = p.id WHERE p.id = ? AND p.trashed_at IS NULL AND p.archived_at IS NULL AND p.ai_access = 'write'
    AND (json_extract(r.state, '$.policy.trigger') <> 'off' OR json_extract(r.state, '$.assistant.relay') = 1)`, value))) throw denied("Autonomer Abgleich gesperrt.");
  const known = db.all(`SELECT id, name, ai_access AS access, archived_at AS archived FROM projects WHERE trashed_at IS ${trashed ? "NOT NULL" : "NULL"} AND ai_access <> 'none' ${within(c)}`);
  let found = known.filter(({ id, name }) => (typeof value === "string" ? name : id) === value);
  // Somebody asks for "the project Radverleih", and an app passes just that.
  if (!found.length && typeof value === "string") found = known.filter(({ name }) => spoken(name) === spoken(value));
  // A name shared with archived projects means the one in use.
  if (found.length > 1) found = found.filter(({ archived }) => !archived);
  if (found.length !== 1) throw denied(`Projekt ${quoted(String(value))} nicht gefunden (list_projects zeigt alle freigegebenen)`);
  const [{ id, name, access, archived }] = found, frozen = archived && !trashed;
  if (write && (frozen || access !== "write" || !c.writes))
    throw denied(frozen ? `Projekt ${quoted(name)} ist archiviert und für KI-Anwendungen nur lesbar. Aus dem Archiv holt es der Mensch in Astwerk.` : `Projekt ${quoted(name)} ist für KI-Anwendungen nur lesbar`);
  return id;
}
function resolveItem(c, id, write) {
  const found = itemOf(c.db, id);
  // An entry of a closed project is answered like a missing one.
  if (!readableProjects(c).has(found.project)) throw missing(`Eintrag #${id} nicht gefunden`);
  resolveProject(c, found.project, write);
  return found;
}

// ── What is recorded ────────────────────────────────────────

const VERSIONS = { history_compare: ["from", "to"], history_changes: ["from_version", "to_version"], history_snapshot: ["version"] };
/** The checks of a caller, noting for the record which projects and entries they let through. */
function tracked(c, operation, input, { actor, client }) {
  const direct = new Set();
  const { name } = operation, versions = VERSIONS[name] ?? (name === "project_context" && input.view === "vision" ? ["version"] : []), stated = (field) => safe(input[field]);
  const audit = {
    actor: safe(actor), client: safe(client), identity: c.identity, operation: name, channel: "mcp", reads: !!operation.read,
    model: stated("model"), instance: stated("instance_id"), work: stated("work_id"), purpose: stated("purpose"), reason: stated("reason"),
    view: operation.input?.properties?.view?.enum?.includes(input.view) ? input.view : null, preview: input.preview === true || input.dry === true,
    versions: versions.map((field) => input[field]).filter(Number.isSafeInteger), targets: new Map(), keys: new Map(), writes: new Set(),
  };
  const track = (id, items = []) => {
    const row = c.db.get("SELECT remote_key AS key, rev FROM projects WHERE id = ?", id), key = row?.key;
    if (audit.reads) (audit.revisions ??= new Map()).set(id, row?.rev);
    if (audit.keys.has(id) && audit.keys.get(id) !== key) throw new UserError("Projekt wurde ersetzt.", 409);
    audit.keys.set(id, key);
    if (!audit.targets.has(id)) audit.targets.set(id, new Set());
    for (const each of items) if (Number.isSafeInteger(each)) audit.targets.get(id).add(each);
    return id;
  };
  return {
    audit, track, direct,
    project(value, write = false, trashed = false, explicit = true) {
      const id = resolveProject(c, value, write, trashed);
      if (!trashed && explicit) direct.add(id);
      if (write) audit.writes.add(id);
      return track(id);
    },
    item(id, write = false) {
      const found = resolveItem(c, id, write);
      direct.add(found.project);
      if (write) audit.writes.add(found.project);
      track(found.project, [found.id]);
      return found;
    },
    visible(trashed) {
      const found = visibleProjects(c, trashed);
      if (name !== "create_project") for (const { id } of found) track(id);
      return found;
    },
  };
}
/** A refused call is filed under the project it was meant for, if the caller may know that one. */
function meant(call, name, { project, operation, id, from, ids }) {
  const attempt = (check) => { try { check(); } catch (error) { if (!(error instanceof UserError)) throw error; } };
  if (typeof project === "string" || Number.isSafeInteger(project)) {
    const trashed = name === "manage_project" && ["restore", "purge"].includes(operation);
    if (!trashed || call.trash) attempt(() => call.project(project, false, trashed));
  } else for (const each of name === "read_files" && Array.isArray(ids) ? ids.slice(0, 10) : [id ?? from]) if (Number.isSafeInteger(each)) attempt(() => call.item(each));
}

// ── The call ────────────────────────────────────────────────

const offered = (c, operation) => (!c.reviewProject || REVIEWING.includes(operation.name)) && (operation.offered?.(c) ?? true) && (operation.read || c.writes);
/** The operations a caller may use, each with the input that applies to it. */
export const offeredTo = (c, operations) => operations.filter((operation) => offered(c, operation)).map((operation) => ({ ...operation, ...operation.variant?.(c) }));

function checkInput(call, operation, args) {
  const problems = problemsOf(operation.input, args);
  if (!problems) return;
  // The most common mistake gets the answer that helps: which revision the entry has.
  if (operation.name === "update_item" && args.expected_revision === undefined && Number.isSafeInteger(args.id)) call.db.read(() => checkItem(call.item(args.id, true)));
  throw new UserError(`Ungültige Eingabe: ${problems}`);
}
/** What needs the right to read history, even inside operations that otherwise do not. */
function checkHistory({ history }, { name, history: only }, { view, version, operations }) {
  if (!history && (only || name === "undo_project_changes" || (name === "inspect_project" && ["history", "history_export", "trash"].includes(view)) || (name === "project_context" && (version !== undefined || view === "activity"))
    || (name === "apply_project_changes" && operations.some(({ op }) => op === "restore")))) throw denied("Versionshistorie ist für diese Verbindung nicht freigegeben.");
}
const seen = (db, name) => db.run("INSERT INTO clients(name, first_seen, last_seen, calls) VALUES (?1,?2,?2,1) ON CONFLICT(name) DO UPDATE SET last_seen = excluded.last_seen, calls = calls + 1", name, now());

/**
 * A lookup may follow references outside audit.targets. Keep the WAL snapshot
 * while computing, then validate access under the short lock recording this
 * read. Only a pure search targeting an ID may repeat on a newer revision.
 */
async function readSnapshot(call, operation, args, generation) {
  const { db, audit } = call;
  const access = () => JSON.stringify(db.all(`SELECT id, remote_key, ai_access, archived_at, trashed_at FROM projects WHERE ai_access <> 'none' ${within(call)} ORDER BY id`));
  let permissions;
  function check() {
    const current = access();
    if (generation !== db.generation() || (permissions !== undefined && current !== permissions) || call.grantChanged?.())
      throw denied("Freigabe oder Bestand wurde während des Lesens geändert.");
    permissions = current;
  }
  const retry = !operation.io && Number.isSafeInteger(args.project) && ["search", "find_duplicates"].includes(operation.name);
  const stale = new UserError("Projekt wurde während des Lesens geändert. Bitte erneut lesen.", 409), until = performance.now() + 400;
  for (let attempt = 0; ; attempt++) {
    const prepared = db.read(() => {
      check();
      return operation.io ? operation.prepare(call, args) : operation.run(call, args);
    });
    let value = prepared;
    if (operation.io) {
      // Do not retain a transaction while waiting for the reader. A failure
      // can reveal a private attachment just as a successful response can.
      const checkAccess = () => db.read(check);
      try { value = await operation.run(call, args, prepared, checkAccess); }
      catch (error) { checkAccess(); throw error; }
    }
    try {
      return call.write(() => {
        check();
        for (const [id, rev] of audit.revisions ?? []) {
          if (db.get("SELECT rev FROM projects WHERE id = ?", id)?.rev !== rev) throw stale;
        }
        return value;
      });
    } catch (error) {
      if (error !== stale || !retry || attempt >= 2 || performance.now() >= until) throw error;
      // The failed transaction left no access record. Keep the original
      // project keys pinned, recording only the hits actually returned.
      audit.targets.clear();
      audit.revisions.clear();
    }
  }
}

/**
 * Runs an operation for a caller. `actor` is who did it as the activity shows
 * it, `changes` collects what was stored, `about` the projects the call itself
 * named and those it wrote to. `onProject` hears of the former as well.
 * An operation gets `call.write`, the transaction that records the call.
 * Synchronous reads use a separate snapshot.
 */
export async function invoke(c, operation, input, { actor, client = null, onProject, changes = { created: [], updated: [] }, about = {} } = {}) {
  const { name } = operation, { db } = c;
  if (!offered(c, operation)) throw denied(`${name} ist für diese Verbindung nicht freigegeben.`);
  if (!isObject(input)) throw new UserError("Objekt als Eingabe erwartet");
  settleFolder(db);
  const call = { ...c, visionCheck: input.vision_check, ...tracked(c, operation, input, { actor, client }), actor, changes, keyed: input.request_id !== undefined }, { audit } = call;
  // A file import can wait before acquiring the writer lock. Grants live
  // outside SQLite and can also change while a large transaction is recorded.
  const generation = db.generation();
  Object.assign(about, { read: call.direct, written: audit.writes });
  const checkGrant = () => {
    if (c.grantChanged?.()) throw denied("Die Zugriffsrechte haben sich geändert. Bitte erneut verbinden.");
  };
  // Keep the scope of first access narrow. Listings, indirect references,
  // failed calls and review-only probes must not deliver project policy.
  if (c.grantChanged || onProject) audit.beforeCommit = () => {
    if (onProject && !c.reviewProject) for (const id of call.direct) {
      const row = db.get("SELECT remote_key FROM projects WHERE id = ? AND trashed_at IS NULL AND ai_access <> 'none'", id);
      if (row && audit.keys.get(id) === row.remote_key) onProject(id);
    }
    checkGrant();
  };
  let receipt = null, stored = false;
  call.write = (run) => {
    const result = db.write(() => {
      if (!operation.read) {
        if (generation !== db.generation()) throw new UserError("Bestand wiederhergestellt. Bitte neu laden.", 409, "REVISION_CONFLICT");
        checkGrant();
      }
      seen(db, actor);
      const known = receipt?.find();
      if (known) return known.value;
      const value = run();
      // The result of a conversation names its event, which only exists once everything is recorded.
      if (audit.outcomeNote) audit.afterRecord = () => { value.event = audit.outcomeId; receipt.save(value); };
      else receipt?.save(value);
      return value;
    }, { audit });
    stored = true;
    return result;
  };
  try {
    checkGrant();
    input = understood(name, input);
    const { purpose, reason, request_id, model, instance_id, work_id, vision_check, ...args } = input;
    if (!operation.read) audit.beforeEvents = projects => {
      checkDescriptions(name, projects, changes.updated);
      completionChecks(call, name, args, projects);
    };
    if ([purpose, reason, model, instance_id, work_id].some((value) => value !== undefined && (typeof value !== "string" || value.length > 200))) throw new UserError("Ungültige Zugriffsmetadaten");
    if (name === "update_vision" && args.confirmed !== true) throw new UserError("Strategische Änderung ausdrücklich bestätigen.", 400, "CONFIRMATION_REQUIRED");
    const wrong = vision_check !== undefined && (operation.read ? "gehört nur zu Werkzeugen, die etwas ändern" : problemsOf(visionCheck, vision_check));
    if (wrong) throw new UserError(`Ungültiger vision_check: ${wrong}. ${visionCheck.description}`);
    if (operation.input) checkInput(call, operation, args);
    checkHistory(c, operation, args);
    if (c.reviewProject && request_id !== undefined) throw new UserError("Für autonome Läufe nur run verwenden.");
    receipt = receiptFor(call, operation, input);
    if (operation.read) return await readSnapshot(call, operation, args, generation);
    if (!operation.io) return call.write(() => operation.run(call, args));
    // A repeat is answered before files are read again; they may be gone by now.
    if (receipt && db.read(() => receipt.find())) return call.write(() => { throw new UserError("Auftrag abgelaufen.", 409); });
    return await operation.run(call, args);
  } catch (error) {
    let failure = operational(error);
    // A revision hint or an item error can itself reveal protected data.
    try { checkGrant(); } catch (revoked) { failure = operational(revoked); }
    // Once stored, a later error in presenting the result is no failed access.
    if (!stored && failure.code !== "TEMPORARY_FAILURE") db.write(() => {
      if (db.generation() !== generation) return;
      seen(db, actor);
      if (!audit.targets.size) meant(call, name, input);
      recordEvents(db, new Map(), audit, failure);
    });
    throw failure;
  }
}
