// The JSON API of the board: what the person does, as [method, path, handler].
// A handler gets { params, body, query, lang } and returns the answer. The
// person may do everything here, so there are no rights to check.
import { hash } from "node:crypto";
import { activity, summary, updateVision, vision } from "./activity.mjs";
import { allProjects, findElsewhere, mentionedElsewhere, mergeAcross, resolveReferences, undoAcross } from "./across.mjs";
import { AREAS } from "../shared/areas.mjs";
import { mentionOf } from "../shared/references.mjs";
import { areaBoard, setArea } from "./areas.mjs";
import { inkRevision } from "./assistant-notes.mjs";
import { filingNotice } from "./assistant-queue.mjs";
import { sourceEntries, toCsl } from "./bibliography.mjs";
import { toBibtex } from "./bibtex.mjs";
import { once } from "./board-receipts.mjs";
import { board, briefing } from "./board.mjs";
import { attach, capture, projectFromAnswer, saveClip } from "./capture.mjs";
import { reviewChanges } from "./change-preview.mjs";
import { applyChanges, deletedEntries } from "./changes.mjs";
import { splitAnswer } from "./classify.mjs";
import { change as changeGrant } from "./connections.mjs";
import { development, diaryStatus, editDiary, listEditions, openDay, readEdition, updateDiary } from "./diary.mjs";
import { UserError, checkItem, conflict, missing, operational } from "./errors.mjs";
import { listEvents } from "./events.mjs";
import { exportProject, importProject } from "./exchange.mjs";
import { settleFolder } from "./former-kinds.mjs";
import { exportHistory, itemHistory, listChanges, listVersions, snapshot } from "./history.mjs";
import { listInbox } from "./inbox.mjs";
import { PERSON, accept, addItem, deleteItem, item, link, restoreItems, unlink, updateItem } from "./items.mjs";
import { readLayout, saveLayout } from "./layout.mjs";
import { exportLearning, forgetLearning, gradeCard, importLearning, markRead, readLearning } from "./learning.mjs";
import { checkHistoryExport } from "./limits.mjs";
import { acceptOutline, discardOutline, outlineProposal, previewOutline } from "./outline-proposals.mjs";
import * as projects from "./projects.mjs";
import { receiptFor } from "./receipts.mjs";
import { armReview, manageReview, reviewBoard } from "./reviews.mjs";
import { array, branch, choice, flag, id as idOf, label, number as count, problemsOf, revision, string, token, variants } from "./schema.mjs";
import { Answer, download } from "./routes.mjs";
import { find } from "./search.mjs";
import { skillCatalog, skillsOn } from "./skills.mjs";
import { deleteTemplate, getTemplate, listTemplates } from "./templates.mjs";
import { changeSpace } from "./temporary-spaces.mjs";
import { addTemporary, deleteTemporary, keepTemporary, listTemporary, sweepTemporary, temporaryEntry, temporaryRevision, updateTemporary } from "./temporary.mjs";
import { readTextFile, saveTextFile } from "./text-files.mjs";
import { openAssignments } from "./task-work.mjs";
import { readRules, updateRules } from "./work-rules.mjs";
import { recordEvents } from "./timeline.mjs";
import { decimal, identifier, isObject, text as checkedText } from "./values.mjs";

const { project, onRevision } = projects;
const integer = Number.isSafeInteger;
const revisionOf = (body) => {
  if (!integer(body.expected_revision) || body.expected_revision < 0) throw new UserError("expected_revision fehlt oder ist ungültig");
  return body.expected_revision;
};
const parentOf = ({ parent }) => {
  if (parent !== null && !integer(parent)) throw new UserError("Ungültige übergeordnete ID");
  return parent;
};
const listOf = (value, valid, most, message) => {
  if (!Array.isArray(value) || !value.length || value.length > most || !value.every(valid)) throw new UserError(message);
  return value;
};
const number = (query, name) => (query.has(name) ? Number(query.get(name)) : undefined);
const expected = (query, name = "expected_revision") => query.getAll(name).length === 1 ? decimal(query.get(name)) : NaN;

/** What a pasted answer of a chat app would become, before anything is stored. */
function outline(answer) {
  const { name, intro, branches } = splitAnswer(answer);
  const entries = [...intro, ...branches.flatMap((branch) => branch.entries)].flatMap((entry) => [entry, ...entry.children]), tasks = entries.filter(({ kind }) => kind === "task").length;
  return { name, branches: branches.length, entries: entries.length - tasks, tasks };
}
/** The trash across projects. Undoing can put several branches under one token; they return together. */
function trashedItems(db) {
  return db.read(() => db.all(`SELECT id, name FROM projects p WHERE trashed_at IS NULL
    AND EXISTS (SELECT 1 FROM items WHERE project_id = p.id AND deleted IS NOT NULL) ORDER BY name COLLATE NOCASE`)
    .flatMap((owner) => Array.from(Map.groupBy(deletedEntries(db, owner.id), ({ token }) => token), ([token, [first, ...more]]) =>
      ({ token, project: owner, id: first.id, titles: [first, ...more].map(({ title }) => title), count: first.count }))));
}
function checkDraft(db, before, patch) {
  if (patch.generation !== undefined && (patch.generation !== db.generation() || patch.created !== before.created || patch.project !== before.project))
    throw new UserError("Der Eintrag gehört zu einem anderen Bestand. Bitte den Entwurf sichern.", 409, "REVISION_CONFLICT");
}

/** An edit names what it was made on: each old value, or the revision of the entry. */
function editItem(db, id, patch) {
  return db.write(() => {
    const before = item(db, id), { rev } = project(db, before.project), previous = isObject(patch.previous) ? patch.previous : {}, has = (key) => Object.hasOwn(patch, key);
    checkDraft(db, before, patch);
    const compared = ["title", "body", "parent", "status", "url"].filter(has).every((key) => Object.hasOwn(previous, key));
    if (patch.expected_revision !== undefined || !compared || ["kind", "bibliography", "metadata", "description"].some(has)) checkItem(before, patch.expected_revision);
    const next = updateItem(db, id, patch, { ownerCompletion: patch.status === "done" });
    // Only an edit of texts on the state the browser shows leaves its other entries as they are.
    const simple = Object.keys(patch).every((key) => ["title", "body", "url", "previous", "expected_revision", "known_project_revision", "created", "generation", "project"].includes(key));
    return simple && patch.known_project_revision === rev ? { ...next, items_at: project(db, before.project).rev } : next;
  });
}
function exportSources(db, id, format, ids) {
  if (format !== "bibtex" && format !== "csljson") throw new UserError("Format bibtex oder csljson angeben.");
  return db.read(() => {
    const { project: { name }, items } = board(db, id), chosen = ids && new Set(ids), listed = chosen ? items.filter((entry) => chosen.has(entry.id)) : sourceEntries(items);
    return { count: listed.length, name, content: format === "bibtex" ? toBibtex(listed) : `${JSON.stringify(toCsl(listed), null, 2)}\n` };
  });
}
/** A call of the person that is recorded like one of an AI application: vision and diary. */
function recorded(db, operation, run) {
  const audit = { actor: PERSON, channel: "board", operation, model: null, instance: null, work: null, identity: { principal: "owner", connection: "board", authorizedClient: null }, targets: new Map(), keys: new Map() };
  const track = (id, items = []) => { audit.keys.set(id, db.get("SELECT remote_key AS key FROM projects WHERE id = ?", id).key); audit.targets.set(id, new Set([...(audit.targets.get(id) ?? []), ...items])); return id; };
  const own = (id) => track(project(db, id).id);
  try { return db.write(() => run({ db, audit, track, person: true, history: true, actor: PERSON, project: own, changes: { created: [], updated: [] } }), { audit }); }
  catch (error) {
    // What was refused is recorded too, unless the database itself was busy.
    const failure = operational(error);
    if (failure.code !== "TEMPORARY_FAILURE" && audit.targets.size) db.write(() => recordEvents(db, new Map(), audit, failure));
    throw failure;
  }
}
// ── Reviews by an AI application ────────────────────────────

const agent = ["codex", "claude", "ollama"], perDay = count(1, 24);
/** What the person can decide about a review, checked before it reaches the state. */
const onReview = (action, fields = {}, required) => branch("action", action, { project: idOf, expected_revision: revision, ...fields }, ["project", "expected_revision", ...(required ?? Object.keys(fields))]);
const REVIEW = variants("action", onReview("skills", { enabled: flag }), onReview("area", { area: choice(...AREAS), enabled: flag }), onReview("request", { focus: label(500), relay: flag, task: idOf }, ["focus"]),
  onReview("assistant", { prompt: string(2000), skills: array(label(64), 4), relay: flag, provider: choice("", ...agent), agent_model: string(100) }),
  onReview("delegate", { task: idOf, note: string(1000), merge: flag, deploy: flag, confirmed: flag }, ["task", "note", "merge", "deploy"]), onReview("release", { delegation: token, merge: flag, deploy: flag, confirmed: flag }, ["delegation"]), onReview("withdraw", { delegation: token }), onReview("cancel"),
  onReview("configure", { trigger: choice("off", "open", "change", "startup", "session", "interval"), tasks: flag, hours: count(0, 168), limit: count(1, 5), daily: perDay, quiet: count(0, 60),
    companion: { type: "object", properties: { provider: choice(...agent), daily: perDay, always: flag, journal: flag }, required: ["provider", "daily", "always", "journal"], additionalProperties: false } }, ["trigger", "tasks", "hours", "limit"]),
  ...["accept", "reject", "later"].map((action) => onReview(action, { suggestion: token })));
function reviewRequest(db, request) {
  return recorded(db, "manage_review", (c) => {
    c.project(request.project);
    const problems = problemsOf(REVIEW, request);
    if (problems) throw new UserError(`Ungültige Eingabe: ${problems}`);
    return request.action === "area" ? setArea(c, request) : manageReview(c, request);
  });
}
/** The state of reviews, for a project where there is one. */
function shownReview(db, id) {
  const review = reviewBoard(db, id);
  if (review.skills) review.skillNames = skillsOn() ? skillCatalog().skills.map(({ name }) => name) : [];
  review.outline = outlineProposal(db, id);
  return review.skills || review.pending || review.last || review.assistant || review.outline || review.policy.trigger !== "off" || [review.requests, review.delegations, review.companions].some((list) => list.length) ? { review } : {};
}

/** What the person does with a proposal for the outline: look at the chosen points, take them over, or put it away. */
const OUTLINE = variants("action", branch("action", "preview", { findings: array(count(0, 19), 20, 1) }), branch("action", "accept", { findings: array(count(0, 19), 20, 1), expected_revision: revision, preview_key: label(64) }, ["findings", "expected_revision"]), branch("action", "discard", { expected_revision: revision }));
function outlineRequest(db, id, request) {
  const problems = problemsOf(OUTLINE, request), { action, ...rest } = request;
  if (problems) throw new UserError(`Ungültige Eingabe: ${problems}`);
  if (action === "preview") return previewOutline(db, id, rest.findings);
  return action === "accept" ? recorded(db, "apply_project_changes", (c) => acceptOutline(c, { ...rest, project: id })) : recorded(db, "manage_review", (c) => discardOutline(c, { ...rest, project: id }));
}

/** Retry a file import against its original destination and exact file bytes. */
export function createAttachment(db, project, file, request_id) {
  if (request_id === undefined) return attach(db, project, file);
  const { bytes, ...fields } = file;
  const input = { project, request_id, ...fields, sha256: hash("sha256", bytes, "hex") };
  return db.write(() => once(db, "attachment", input, () => attach(db, project, file).map(entry => entry.id)).map(id => item(db, id)));
}

/** Remember only the ID. A retry must not revive an expired entry or
 * keep a temporary text or attachment in the receipts table. */
export function createTemporary(db, project, fields, request_id, options) {
  if (request_id === undefined) return addTemporary(db, project, fields, options);
  const { file, ...text } = fields;
  const input = { ...text, project, request_id, file: file && { name: file.name, mime: file.mime, sha256: hash("sha256", file.bytes, "hex") } };
  return db.write(() => {
    const id = once(db, "temporary", input, () => addTemporary(db, project, fields, options).id);
    return temporaryEntry(db, project, id);
  });
}

/**
 * Stores an entry. The browser names the attempt, so that repeating it after a
 * lost answer gives the entry already stored; `confirm` only asks for that.
 */
function createItem(db, id, body, confirm = false) {
  const store = () => {
    const owner = { principal: "owner", connection: "board", authorizedClient: null }, receipt = receiptFor({ db, identity: owner, history: true, project: (value) => project(db, value).id, audit: { targets: new Map([[id, new Set()]]), writes: new Set([id]) } }, { name: "create_entry" }, { ...body, project: id });
    const known = receipt?.find()?.value;
    if (known) {
      const current = item(db, known.id);
      return { ...current, placedUnder: current.parent === known.placedUnder?.id ? known.placedUnder : null };
    }
    if (confirm) throw missing("Keine Bestätigung gefunden.");
    if (body.expected_revision !== undefined) projects.checkRevision(db, id, revisionOf(body));
    if (body.templateId != null) throw new UserError("Vorlagen werden nicht mehr unterstützt.");
    const { request_id: _, ...fields } = body, entry = addItem(db, id, { ...fields, file: null, fileName: null, mime: null });
    receipt?.save({ id: entry.id, placedUnder: entry.placedUnder });
    return entry;
  };
  return confirm ? db.read(store) : db.write(store);
}
/** The parameters of an address as the values the domain expects; unknown ones are an error. */
function filters(query, { numbers = [], texts = [], flags = [] }) {
  const input = {};
  for (const [key, value] of query) {
    if (key === "account") continue;
    if (numbers.includes(key) && /^[1-9]\d*$/.test(value) && integer(Number(value))) input[key] = Number(value);
    else if (texts.includes(key) && value.length <= 80) input[key] = value;
    else if (flags.includes(key) && ["true", "false"].includes(value)) input[key] = value === "true";
    else throw new UserError(`Ungültige Eingabe: ${key}`);
  }
  if (input.limit > 100) throw new UserError("Ungültige Eingabe: limit");
  return input;
}
const context = {
  activity: (db, id, query) => activity(db, id, filters(query, { numbers: ["item", "version", "before", "limit"], texts: ["since", "until", "operation"], flags: ["changed"] })),
  vision: (db, id, query) => vision(db, id, filters(query, { numbers: ["version"] }).version),
  summary: (db, id, query) => { filters(query, {}); return summary(db, id); },
};
const diary = {
  status: diaryStatus, index: listEditions, context: (db, id) => openDay(db, id, undefined, true),
  development: (db, id, query) => development(db, id, filters(query, { numbers: ["within", "before", "event", "offset"], texts: ["since", "until", "category"] }), true),
  entry(db, id, query) {
    const found = readEdition(db, id, query.get("day"), query.get("entry"), query.get("revision"));
    if (!found) throw missing("Fassung nicht gefunden.");
    return found;
  },
};

// One snapshot per local server, only for the read-only HTTP response. SQLite
// counts our own writes and reports commits from other connections separately.
// Check both inside the same read transaction, including after a restore that
// kept the project number and revision. Time-sensitive parts are read afresh.
function latestBoard(db) {
  let last;
  return (id, itemsAt) => {
    if (db.change) return board(db, id, { itemsAt });
    const { own, external } = db.get("SELECT total_changes() AS own, data_version AS external FROM pragma_data_version");
    if (last?.id === id && last.own === own && last.external === external) {
      return itemsAt === last.data.project.rev ? { ...last.data, items: null } : last.data;
    }
    last = null;
    const data = board(db, id, { itemsAt });
    if (data.items && data.items.length <= 10_000 && data.items.reduce((n, item) => n + item.title.length + item.body.length, 0) <= 8_000_000)
      last = { id, own, external, data };
    return data;
  };
}

/** `connections`, `updates` and `support` belong to the app on a computer: it connects others there, renews itself and can say what went wrong. */
export function boardRoutes(on, db, { connections, updates, support, assistant } = {}) {
  const readBoard = latestBoard(db);
  const change = (id, body, operations) => applyChanges(db, id, { ...body, expected_revision: revisionOf(body), operations }, { actor: PERSON, review: false });
  const move = (id, body, entries) => change(id, { expected_revision: body.expected_revision }, [{ op: "move", entries }]);
  const onSeen = (id, { expected_revision: seen }, fn, options) => onRevision(db, id, seen, fn, options);
  const temporary = ({ title, body, url, expiresAt, expiresInMinutes, workspace }) => ({ title, body, url, expiresAt, expiresInMinutes, workspace });
  const file = ({ data, suffix }) => new Answer(JSON.stringify(data, null, 1), "application/json; charset=utf-8", { headers: download(`${data.project.name.replace(/[^\p{L}\p{N}\-_ ]/gu, "").trim() || "projekt"}.${suffix}.json`) });

  // ── Workspace and templates ───────────────────────────────
  on("GET", "/workspace/layout", () => db.read(() => readLayout(db)));
  on("PUT", "/workspace/layout", ({ body }) => saveLayout(db, body));
  on("GET", "/workspace/skills", ({ query }) => {
    if (!skillsOn()) return [];
    return skillCatalog({ refreshExternal: true }).skills.map(({ name, description, version, origin, delivery, files, uri, body: ruleText }) => ({ name, description, version, origin, delivery, ...(query.get("full") === "1" && { body: files.get(uri).bytes.toString("utf8"), ...(origin === "external" && { ruleText }) }) }));
  });
  on("GET", "/templates", () => listTemplates(db));
  on("GET", "/templates/:id", ({ params: [id] }) => getTemplate(db, id));
  on("DELETE", "/templates/:id", ({ params: [id], query }) => deleteTemplate(db, id, expected(query)));

  // ── Projects ──────────────────────────────────────────────
  on("GET", "/projects", ({ query }) => query.get("generation") === "1"
    ? db.read(() => ({ projects: projects.projects(db), generation: db.generation() })) : projects.projects(db));
  on("POST", "/projects", ({ body }) => once(db, "create_project", body, () => {
    if (body.template || body.templateId != null) throw new UserError("Vorlagen werden nicht mehr unterstützt.");
    const create = () => projects.createProject(db, body.name, { topicsFrom: body.topicsFrom });
    return body.topicsFrom == null ? create() : onRevision(db, body.topicsFrom, revisionOf(body), create);
  }));
  on("POST", "/projects/from-answer", ({ body }) => {
    const { text = "", name, origin, dry } = body;
    return dry ? outline(checkedText(text, "Text")) : once(db, "from_answer", body, () => projectFromAnswer(db, text, { name, origin: origin || undefined }));
  });
  on("POST", "/import", ({ body }) => once(db, "import_project", body, () => importProject(db, body)));
  on("POST", "/clips", ({ body }) => db.write(() => item(db, once(db, "clip", body, () => saveClip(db, body).id))));
  on("GET", "/projects/:id", ({ params: [id], query }) => {
    settleFolder(db);
    return db.read(() => ({ ...readBoard(id, number(query, "items_at")), generation: db.generation(), ...shownReview(db, id), areas: areaBoard(db, id) }));
  });
  on("PATCH", "/projects/:id", ({ params: [id], body }) => onSeen(id, body, () => projects.updateProject(db, id, body)));
  on("DELETE", "/projects/:id", ({ params: [id], query }) => onRevision(db, id, expected(query), () => projects.purgeProject(db, id), { trashed: true }));
  on("POST", "/projects/:id/trash", ({ params: [id], body }) => onSeen(id, body, () => ({ ...projects.trashProject(db, id), rev: project(db, id, { trashed: true }).rev })));
  on("POST", "/projects/:id/restore", ({ params: [id], body }) => onSeen(id, body, () => projects.restoreProject(db, id), { trashed: true }));
  on("POST", "/projects/:id/archive", ({ params: [id], body }) => onSeen(id, body, () => projects.setArchived(db, id, true)));
  on("POST", "/projects/:id/unarchive", ({ params: [id], body }) => onSeen(id, body, () => projects.setArchived(db, id, false)));
  on("GET", "/projects/:id/rev", ({ params: [id] }) => {
    sweepTemporary(db); // open views notice within a second that something expired
    return db.read(() => {
      const { rev } = project(db, id);
      return { rev, temporaryRevision: temporaryRevision(db, id), workspaceRevision: db.get("SELECT rev FROM workspace_layout WHERE id = 1")?.rev ?? 0,
        inkRevision: assistant ? inkRevision(db, id, rev) : undefined, filing: assistant ? filingNotice(db, id) : undefined };
    });
  });
  on("GET", "/projects/:id/briefing", ({ params: [id], query }) => briefing(db, id, query.get("focus")));
  on("GET", "/projects/:id/scratchpad", ({ params: [id] }) => projects.scratchpad(db, id));
  on("PUT", "/projects/:id/scratchpad", ({ params: [id], body }) => projects.saveScratchpad(db, id, body));
  on("POST", "/projects/:id/review", ({ params: [id], body }) => onSeen(id, body, () => {
    if (body.all === true && !Object.hasOwn(body, "ids")) return { accepted: accept(db, id) };
    if (body.all !== undefined || !Array.isArray(body.ids) || !body.ids.length || !body.ids.every((id) => Number.isSafeInteger(id) && id > 0))
      throw new UserError("Einträge ausdrücklich auswählen.");
    return { accepted: accept(db, id, body.ids) };
  }));
  on("POST", "/projects/:id/review-request", ({ params: [id], body }) => reviewRequest(db, { ...body, project: id }));
  on("POST", "/projects/:id/outline-proposal", ({ params: [id], body }) => outlineRequest(db, id, body));
  on("POST", "/projects/:id/review-open", ({ params: [id] }) => db.write(() => { armReview(db, project(db, id).id); return { ok: true }; }));
  on("GET", "/trash", () => projects.trashedProjects(db));
  on("GET", "/trash/items", () => trashedItems(db));

  // ── What happened: context, diary, history ────────────────
  on("GET", "/projects/:id/context/(activity|summary|vision)", ({ params: [id, view], query }) => db.read(() => context[view](db, project(db, id).id, query)));
  on("GET", "/projects/:id/context/rules", ({ params: [id] }) => db.read(() => readRules({ db, person: true, project: value => project(db, value).id }, { project: id })));
  on("PUT", "/projects/:id/context/rules", ({ params: [id], body }) => recorded(db, "update_work_rules", (c) =>
    updateRules(c, { project: id, expected_revision: revisionOf(body), body: body.body, decision: body.decision })));
  on("PUT", "/projects/:id/context/vision", ({ params: [id], body }) => recorded(db, "update_vision", (c) => updateVision(db, c.project(id), body, PERSON)));
  on("GET", "/projects/:id/diary/(status|index|entry|context|development)", ({ params: [id, view], query }) => db.read(() => diary[view](db, project(db, id).id, query)));
  on("PUT", "/projects/:id/diary/edit", ({ params: [id], body }) => recorded(db, "edit_journal", (c) => editDiary(c, { ...body, project: id })));
  on("PUT", "/projects/:id/diary/update", ({ params: [id], body }) => {
    if (typeof body.batch !== "string" || !integer(body.through)) throw new UserError("batch und through fehlen.");
    return recorded(db, "update_project_journal", (c) => updateDiary(c, { ...body, project: id }));
  });
  on("GET", "/projects/:id/journal", ({ params: [id], query }) => db.read(() => listEvents(db, project(db, id).id, { since: query.get("since"), until: query.get("until"),
    types: query.getAll("type"), agent: query.get("agent"), reads: query.get("reads") === "1", before: query.get("before"), limit: query.get("limit") })));
  const range = (query) => ({ since: query.get("since"), until: query.get("until"), limit: query.get("limit"), offset: query.get("offset") });
  on("GET", "/projects/:id/history", ({ params: [id], query }) => db.read(() => listVersions(db, project(db, id).id, { ...range(query), order: query.get("order") })));
  on("GET", "/projects/:id/work", ({ params: [id] }) => db.read(() => openAssignments(db, project(db, id).id)));
  on("GET", "/projects/:id/history/review", ({ params: [id], query }) => db.read(() => reviewChanges(db, project(db, id).id, query.getAll("item"))));
  on("GET", "/projects/:id/history/changes", ({ params: [id], query }) => db.read(() => listChanges(db, project(db, id).id, { ...range(query),
    ops: query.getAll("op"), kinds: query.getAll("kind"), actor: query.get("actor"), item: query.get("item") ?? undefined })));
  on("GET", "/projects/:id/history/items/:id", ({ params: [id, entry], query }) => db.read(() => itemHistory(db, project(db, id).id, entry, { limit: 8, offset: query.get("offset") ?? 0, maxText: 20_000 })));
  on("GET", "/projects/:id/export", ({ params: [id], query }) => file({ data: db.read(() => exportProject(db, id, { json: true, expected: query.get("version") })), suffix: "astwerk" }));
  on("GET", "/projects/:id/history/export", ({ params: [id] }) => file({ suffix: "astwerk-history", data: db.read(() => { const { id: own } = project(db, id); checkHistoryExport(db, own); return exportHistory(db, own); }) }));
  on("GET", "/projects/:id/history/:id", ({ params: [id, version] }) => db.read(() => snapshot(db, project(db, id).id, { version })));

  // ── Entries ───────────────────────────────────────────────
  on("POST", "/projects/:id/items", ({ params: [id], body }) => createItem(db, id, body));
  on("POST", "/projects/:id/items/confirmation", ({ params: [id], body }) => createItem(db, id, body, true));
  // The dialog showed an entry in one project and a destination in another.
  // Validate both inside the same write, after checking for a lost reply.
  on("POST", "/projects/:id/include", ({ params: [id], body }) => db.write(() => {
    const stored = once(db, "include", { ...body, project: id }, () => onRevision(db, id, revisionOf(body), () => {
      const source = item(db, body.source), parent = parentOf(body);
      checkItem(source, body.source_revision);
      if (source.project !== body.source_project || source.project === id || ["topic", "task"].includes(source.kind))
        throw conflict("Verbindung erneut prüfen.", source.item_revision, { id: source.id });
      if (parent !== null && item(db, parent).kind !== "topic") throw new UserError("Ungültige übergeordnete ID");
      const kind = source.kind === "document" || source.file ? "document" : "note";
      return addItem(db, id, { kind, title: source.title, body: mentionOf(source.id, { embed: true }), parent }).id;
    }));
    return item(db, stored);
  }));
  on("POST", "/projects/:id/capture", ({ params: [id], body }) => {
    const { text = "", parent, origin, dry } = body;
    const run = () => capture(db, id, text, { parent, origin: origin || undefined, dry: !!dry });
    if (dry || body.request_id === undefined) return run();
    return db.write(() => once(db, "capture", { ...body, project: id }, () => run().map(({ id }) => id)).map((key) => item(db, key)));
  });
  on("PATCH", "/items/:id", ({ params: [id], body }) => editItem(db, id, body));
  on("DELETE", "/items/:id", ({ params: [id], query }) => db.write(() => {
    const { project: owner } = item(db, id), { rev } = project(db, owner);
    if (rev !== expected(query)) throw conflict("Ast erneut prüfen.", rev, { project: owner });
    return deleteItem(db, id);
  }));
  on("POST", "/restore", ({ body }) => restoreItems(db, body.token));
  on("GET", "/items/:id/source", ({ params: [id] }) => readTextFile(db, id));
  on("PUT", "/items/:id/source", ({ params: [id], body }) => db.write(() => {
    checkDraft(db, item(db, id), body);
    return saveTextFile(db, id, body);
  }));
  on("POST", "/links", ({ body: { from, to, relation } }) => link(db, from, to, relation));
  on("DELETE", "/links/:id", ({ params: [id], query }) => db.write(() => {
    const owner = db.get("SELECT project_id AS id FROM links WHERE id = ?", id)?.id;
    if (!owner || owner !== expected(query, "project")) throw missing("Verbindung nicht gefunden");
    const { rev } = project(db, owner);
    if (rev !== expected(query)) throw conflict("Verbindung erneut prüfen.", rev, { project: owner });
    unlink(db, id);
  }));

  // ── Changes of several entries, each one step to take back ─
  on("PUT", "/projects/:id/order", ({ params: [id], body }) => {
    if (body.topicsOnly !== undefined && typeof body.topicsOnly !== "boolean") throw new UserError("topicsOnly muss true oder false sein");
    return change(id, { expected_revision: revisionOf(body) }, [{ op: "sort", parent: parentOf(body), ids: listOf(body.ids, integer, Infinity, "Ungültige Sortierliste"), topicsOnly: body.topicsOnly === true }]);
  });
  on("PUT", "/projects/:id/place", ({ params: [id], body }) => {
    revisionOf(body);
    const parent = parentOf(body);
    return move(id, body, listOf(body.ids, integer, 5000, "Ungültige Auswahl").map((entry) => ({ id: entry, parent })));
  });
  on("GET", "/projects/:id/inbox", ({ params: [id] }) => listInbox(db, id));
  on("PUT", "/projects/:id/inbox", ({ params: [id], body }) => {
    revisionOf(body);
    return move(id, body, listOf(body.moves, (each) => integer(each?.id) && integer(each.parent), 500, "Ungültige Auswahl").map(({ id: entry, parent }) => ({ id: entry, parent })));
  });
  on("PUT", "/projects/:id/todos", ({ params: [id], body }) => {
    const valid = (each) => ["create_folder", "edit_folder", "remove_folder", "file_task", "assign_task"].includes(each?.op) || (each?.op === "create" && each.fields?.kind === "task");
    return once(db, "todos", { ...body, project: id }, () =>
      change(id, { expected_revision: body.expected_revision }, listOf(body.operations, valid, 500, "Ungültige To-do-Änderung")));
  });
  on("POST", "/projects/:id/merge", ({ params: [id], body: { source, target, expected_revision, status, title, preview, references } }) => {
    if (![source, target, expected_revision].every(integer)) throw new UserError("source, target und expected_revision fehlen");
    const operations = [...(status === undefined ? [] : [source, target].map((entry) => ({ op: "edit", id: entry, fields: { status } }))),
      { op: "merge", id: source, into: target }, ...(title === undefined ? [] : [{ op: "edit", id: target, fields: { title } }])];
    return mergeAcross(db, id, { expected_revision, preview: preview === true, operations }, references);
  });
  on("POST", "/projects/:id/undo", ({ params: [id], body }) => {
    if (typeof body.undo_token !== "string") throw new UserError("Undo-Token fehlt");
    return undoAcross(db, id, body.undo_token, body.related ?? undefined);
  });

  // ── Finding and referring ─────────────────────────────────
  on("GET", "/projects/:id/search", ({ params: [id], query }) => find(db, id, { query: query.get("q") ?? "", within: query.getAll("within"), exclude: query.getAll("exclude"),
    kinds: query.getAll("kind"), excludeKinds: query.getAll("notKind"), titlesOnly: query.get("titles") === "1", limit: query.get("limit") ?? undefined,
    offset: query.has("offset") ? expected(query, "offset") : 0,
    expected_revision: query.has("expected_revision") ? identifier(expected(query), "expected_revision fehlt oder ist ungültig") : undefined }));
  on("GET", "/references", ({ query }) => {
    const [ids, texts] = ["ids", "texts"].map((name) => (query.get(name) ?? "").split(",").filter(Boolean).map(value => identifier(value)));
    return resolveReferences(db, allProjects(db), ids, texts, { person: true });
  });
  on("GET", "/items/:id/elsewhere", ({ params: [id] }) => ({ entries: mentionedElsewhere(db, allProjects(db), id) }));
  on("GET", "/projects/:id/elsewhere", ({ params: [id], query }) => findElsewhere(db, allProjects(db), id, query.get("q")));
  on("GET", "/projects/:id/sources/export", ({ params: [id], query }) => exportSources(db, id, query.get("format"), query.get("ids")?.split(",").map(value => identifier(value))));
  on("POST", "/projects/:id/sources/export", ({ params: [id], body, query }) => {
    if (!Array.isArray(body.ids)) throw new UserError("Liste der Quellen fehlt.");
    return exportSources(db, id, query.get("format"), body.ids);
  });

  // ── Temporary entries and learning ────────────────────────
  on("GET", "/projects/:id/temporary", ({ params: [id], query }) => {
    sweepTemporary(db);
    const workspace = query.get("workspace");
    return db.read(() => listTemporary(db, id, workspace === null ? undefined : workspace || null));
  });
  on("POST", "/projects/:id/temporary/spaces", ({ params: [id], body }) => changeSpace(db, id, body));
  on("POST", "/projects/:id/temporary", ({ params: [id], body }) => createTemporary(db, id, temporary(body), body.request_id));
  on("PATCH", "/projects/:id/temporary/:id", ({ params: [id, entry], body }) => updateTemporary(db, id, entry, temporary(body), body.revision));
  on("DELETE", "/projects/:id/temporary/:id", ({ params: [id, entry], query }) => deleteTemporary(db, id, entry, expected(query, "revision")));
  on("POST", "/projects/:id/temporary/:id/keep", ({ params: [id, entry], body: { parent, kind, title, revision, description } }) => keepTemporary(db, id, entry, { parent, kind, title, description }, revision));
  on("GET", "/projects/:id/learning", ({ params: [id] }) => readLearning(db, id, { revision: true }));
  on("GET", "/projects/:id/learning/export", ({ params: [id] }) => exportLearning(db, id));
  on("PUT", "/projects/:id/learning/import", ({ params: [id], body, query }) =>
    importLearning(db, id, body, { allowLegacy: query.getAll("confirm_legacy").length === 1 && query.get("confirm_legacy") === "1" }));
  on("PUT", "/projects/:id/learning/reset", ({ params: [id], body }) => forgetLearning(db, id, body));
  for (const [name, run] of Object.entries({ card: gradeCard, read: markRead }))
    on("PUT", `/projects/:id/learning/${name}`, ({ params: [id], body }) => run(db, id, { previous: null, ...body }));
  on("GET", "/clients", () => db.all("SELECT name, first_seen AS firstSeen, last_seen AS lastSeen, calls FROM clients ORDER BY last_seen DESC"));
  if (connections) {
    on("GET", "/connect", () => connections.state());
    on("GET", "/connect/pending", () => ({ requests: [] }));
    if (connections.pair) on("POST", "/connect/web", ({ body }) => connections.pair(body));
    on("POST", "/connect/app", ({ body }) => connections.connect(body));
    on("POST", "/connect/test", ({ body }) => connections.test(body.app));
    on("PATCH", "/connect/grants/([a-z-]+)", ({ params: [app], body }) => { changeGrant(db, app, body); return connections.state(); });
    on("DELETE", "/connect/grants/([a-z-]+)", ({ params: [app], query }) => {
      const versions = query.getAll("expected_grant");
      if (versions.length > 1 || versions[0] === "") throw new UserError("Ungültige Eingabe: expected_grant");
      const { expected_grant } = filters(query, { texts: ["expected_grant"] });
      return connections.disconnect(app, expected_grant);
    });
  }
  if (support) on("GET", "/support", support);
  if (updates) {
    on("GET", "/updates", () => updates.state());
    on("PATCH", "/updates", ({ body }) => updates.change(body));
    on("POST", "/updates/check", () => updates.check());
    // Loading takes minutes: the board asks for the state meanwhile.
    on("POST", "/updates/download", () => { updates.download(); return updates.state(); });
    on("POST", "/updates/install", () => updates.install());
  }
}
