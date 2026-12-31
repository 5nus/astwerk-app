// Project reviews: someone asks an AI application to hold the vision against
// the state of a project. It gets a bounded packet and answers once with an
// assessment and suggestions; the person decides about those. With permission
// a companion program may also start a review by itself.
import { randomUUID } from "node:crypto";
import { currentVision } from "./guidance.mjs";
import { summary, vision } from "./activity.mjs";
import { RUN_MS, assistantBoard, assistantPacket, configureAssistant, grants, manageDelegation, remember, rememberCompanion, settle } from "./assistant.mjs";
import { appendEntry } from "./diary.mjs";
import { UserError, conflict } from "./errors.mjs";
import { END } from "./half-sentences.mjs";
import { addItem, placesOf } from "./items.mjs";
import { project as projectOf } from "./projects.mjs";
import { forCompanion } from "./review-budget.mjs";
import { safe, sha } from "./timeline.mjs";
import { changeTodos, liveTodos } from "./todos.mjs";
import { saveState, stateOf } from "./work.mjs";
import { mentionOf } from "../shared/references.mjs";

const HOUR = 3_600_000;
/** After this many failures on the same content, asking again would only cost quota. */
const TRIES = 3;
export const reviewState = (db, id) => ({ policy: { trigger: "off", tasks: false, hours: 24, limit: 1 }, skills: false, ...stateOf(db, id) });
const denied = (message) => new UserError(message, 403);

/** The last event that is worth a review. Reading, settings and reviews with their own tasks are not. */
const signalOf = (db, id, history) => db.get(`SELECT max(id) AS id FROM history_events WHERE project_id = ? AND changed = 1 AND outcome = 'ok' AND operation NOT IN ('submit_project_review','manage_review')
  AND (json_extract(data, '$.contentChanged') = 1 OR (? AND json_extract(data, '$.outcomeNote') IS NOT NULL))`, id, Number(history)).id ?? 0;
const revisionOf = (db, id, item) => db.get("SELECT item_revision AS revision FROM items WHERE project_id = ? AND id = ? AND deleted IS NULL", id, item)?.revision;
/** What it was based on has changed since. */
function outdated(db, id, { signal, history, evidence = [] }, signals = new Map()) {
  if (!signals.has(history)) signals.set(history, signalOf(db, id, history));
  return signal !== signals.get(history) || evidence.some((entry) => revisionOf(db, id, entry.id) !== entry.item_revision);
}
export function checkRevision(db, id, expected) {
  const { rev } = projectOf(db, id);
  if (rev !== expected) throw conflict("Projekt geändert. Stand erneut lesen.", rev, { project: id });
}
const waiting = ({ status }) => status === "open" || status === "later";

export function reviewBoard(db, id) {
  const state = reviewState(db, id), signals = new Map(), { companions, requests, delegations, epoch, failures, outline, rules, temporary, ...shown } = state;
  const suggestions = db.all(`SELECT id, status, task, data FROM project_suggestions WHERE project_id = ? AND status <> 'filing'
    ORDER BY status IN ('open','later') DESC, status = 'open' DESC, json_extract(data, '$.at') DESC, coalesce(json_extract(data, '$.rank'), rowid) LIMIT 60`, id)
    .map(({ data, ...row }) => ({ ...JSON.parse(data), ...row })).map((row) => ({ ...row, stale: outdated(db, id, row, signals) }));
  return { ...shown, ...assistantBoard(db, id, state), stale: !!state.last && outdated(db, id, state.last, signals), suggestions };
}
export function reviewSummary(c, id) {
  if (!c.history) throw denied("Historienrecht erforderlich.");
  const { last = null, stale, suggestions } = reviewBoard(c.db, id), open = suggestions.filter(waiting);
  return { last, stale, total: open.length, suggestions: open.slice(0, 5).map(({ action, reason, benefit, task, status, evidence, uncertainty, stale }) =>
    ({ action, reason, benefit, task, status, items: evidence.map((entry) => entry.id), uncertainty, stale })) };
}

// ── Suggestions and their tasks ─────────────────────────────

/** Two titles that differ only in case and punctuation are the same. */
export const titleKey = (title) => title.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
function said(value) {
  if (!value.trim() || !value.isWellFormed() || value.includes("\0")) throw new UserError("Aussagekräftigen Text angeben.");
  return value.trim();
}
function live(db, id, item) {
  const row = db.get("SELECT id, kind, status, item_revision, title FROM items WHERE project_id = ? AND id = ? AND deleted IS NULL", id, item);
  if (!row) throw new UserError("Beleg fehlt im aktuellen Projekt.");
  return row;
}
/** The lowest topic all of the evidence belongs to. What concerns several branches belongs to the whole project. */
function sharedTopic(db, id, evidence) {
  const { byId, topics } = placesOf(db, id);
  // For each entry: every topic it stands at or is assigned to with all above it, and how deep each of them lies.
  const [first = new Map(), ...others] = evidence.map((entry) => {
    const own = byId.get(entry.id), depths = new Map();
    for (const start of own?.kind === "topic" ? [own.id] : [own?.parent, ...topics.get(entry.id) ?? []]) {
      const path = new Set();
      for (let at = start; at && !path.has(at); at = byId.get(at)?.parent) path.add(at);
      [...path].forEach((topic, up) => depths.set(topic, path.size - up));
    }
    return depths;
  });
  const shared = [...first].filter(([topic]) => byId.get(topic)?.kind === "topic" && others.every((depths) => depths.has(topic)));
  return shared.sort(([, a], [, b]) => b - a)[0]?.[0] ?? null;
}
const ended = (text) => (/[.!?…]["“”»)]*$/.test(text) ? text : `${text}.`);
/** Puts a new task into the to-do folder of its topic, if all filed tasks there lie in the same one. */
function fileBeside(db, id, task, topic, actor) {
  const { topics } = placesOf(db, id), { assignments } = liveTodos(db, id), folders = new Set([...topics].filter(([other, own]) => other !== task.id && own.has(topic)).flatMap(([other]) => assignments[other] ?? []));
  if (folders.size === 1) changeTodos(db, id, { op: "file_task", id: task.id, folders: [...folders] }, actor);
}
/** The task of a suggestion: an open one it names, or a new one that says where it comes from. */
function taskFor(c, id, { action, reason, benefit, goal, evidence, uncertainty, at }, task) {
  if (task) {
    const { kind, status } = live(c.db, id, task);
    if (kind !== "task" || status === "done") throw new UserError("Nur offene Aufgaben verknüpfen.");
    c.track(id, [task]);
    return task;
  }
  const entries = evidence.map((entry) => mentionOf(entry.id)), based = entries.length ? new Intl.ListFormat("de").format(entries) : "die Vision des Projekts";
  const source = `Diese Aufgabe stammt aus dem Projektabgleich vom ${new Date(at).toLocaleDateString("de-DE", { dateStyle: "long" })} und stützt sich auf ${based}.`;
  // The first sentence is the title, without its full stop. Goal and benefit are what somebody hopes for, not facts, so the text says whose words they are.
  const end = END.exec(action)?.index ?? action.length, said = (text) => `„${ended(text)}“`;
  const body = [[ended(reason), action.slice(end + 1).trim() && `Vorgeschlagen ist: ${said(action)}`, `Der Vorschlag dient diesem Ziel: ${said(goal)}`, benefit !== goal && `Er soll bewirken: ${said(benefit)}`].filter(Boolean).join(" "), uncertainty && ended(uncertainty), source].filter(Boolean).join("\n\n");
  const parent = sharedTopic(c.db, id, evidence), created = addItem(c.db, id, { parent, kind: "task", title: action.slice(0, end) + (action[end] ?? "").replace(".", ""), body }, { actor: c.actor, review: !c.person });
  fileBeside(c.db, id, created, parent, c.actor);
  c.changes.created.push(created);
  return created.id;
}
function checkNewTask(db, id, key, task) {
  if (db.all("SELECT id, title FROM items WHERE project_id = ? AND deleted IS NULL AND kind = 'task'", id).some((row) => row.id !== task && titleKey(row.title) === key))
    throw new UserError("Aufgabe existiert bereits. Vorhandene offene Aufgabe verknüpfen.");
}
function decide(c, id, { action, suggestion }) {
  const row = c.db.get("SELECT * FROM project_suggestions WHERE project_id = ? AND id = ?", id, suggestion);
  if (!row || !waiting(row)) throw new UserError("Vorschlag nicht mehr offen.", 409);
  let { task } = row;
  if (action === "accept") {
    const proposal = JSON.parse(row.data);
    if (proposal.evidence.some((entry) => live(c.db, id, entry.id).item_revision !== entry.item_revision)) throw new UserError("Belege geändert. Neu abgleichen.", 409);
    if (outdated(c.db, id, proposal)) throw new UserError("Projektstand geändert. Neu abgleichen.", 409);
    checkNewTask(c.db, id, row.normalized, task);
    task = taskFor(c, id, proposal, task);
  }
  c.db.run("UPDATE project_suggestions SET status = ?, task = ? WHERE id = ?", action, task, row.id);
}

// ── What the person does ────────────────────────────────────

function drop(state) {
  settle(state, state.pending.run, { state: "cancelled", finished: Date.now() });
  delete state.pending;
}
/** Each changes `state` and returns what of it belongs into the record. */
const MANAGE = {
  request({ db }, id, state, { focus, relay, task }) {
    const { relay: allowed, provider, model } = state.assistant ?? {}, run = randomUUID(), at = Date.now();
    if (projectOf(db, id).aiAccess === "none") throw denied("KI-Zugriff ist gesperrt.");
    if (relay && !allowed) throw denied("Übergabe an den Companion ist nicht freigegeben.");
    if (task) live(db, id, task);
    state.pending = { run, focus: said(focus), at, auto: false, ...(task && { task }), ...(relay && { relay: { provider, ...(model && { model }) } }) };
    remember(state, { id: run, at, focus: state.pending.focus, state: "waiting", via: relay ? "companion" : "copy", ...(relay && { provider }), ...(task && { task }) });
  },
  cancel(c, id, state) {
    if (state.pending?.auto) state.since = state.pending.signal;
    if (state.pending) drop(state);
  },
  configure({ db }, id, state, { trigger, tasks, hours, limit, quiet, daily, companion }) {
    const onStart = trigger === "startup" || trigger === "session";
    if (tasks && trigger === "off") throw new UserError("Automatische Aufgaben setzen einen aktiven Auslöser voraus.");
    if (trigger !== "off" && projectOf(db, id).aiAccess !== "write") throw denied("KI-Schreibzugriff fehlt.");
    if ((onStart || trigger === "interval") && !companion) throw new UserError("Client auswählen.");
    if (!hours && !onStart) throw new UserError("Mindestens eine Stunde Abstand einstellen.");
    state.policy = { trigger, tasks, hours, limit, ...(quiet && { quiet }), ...(daily && !companion && { daily }), ...(trigger !== "off" && companion && { companion }) };
    state.since = signalOf(db, id, true);
    for (const key of ["failure", "failures", "armed"]) delete state[key];
    if (state.pending?.auto) delete state.pending;
    return { policy: state.policy };
  },
  assistant({ db }, id, state, request) {
    configureAssistant(db, id, state, request);
    const route = state.pending?.relay, { prompt, relay, provider, model, ...rest } = state.assistant;
    // A request on its way to another program or model is no longer what the person wants.
    if (route && (!relay || route.provider !== provider || (route.model ?? "") !== (model ?? ""))) drop(state);
    return { assistant: { ...rest, relay, provider, model, promptLength: prompt.length } };
  },
  delegate: delegation, release: delegation, withdraw: delegation,
  skills(c, id, state, { enabled }) { state.skills = enabled; },
  accept: (c, id, state, request) => decide(c, id, request), reject: (c, id, state, request) => decide(c, id, request), later: (c, id, state, request) => decide(c, id, request),
};
function delegation(c, id, state, request) {
  const { id: known, task, merge, deploy } = manageDelegation(c.db, id, state, request, c.actor);
  c.track(id, [task]);
  return { delegation: { id: known, task, merge, deploy } };
}
export function manageReview(c, request) {
  const { db } = c, { action, suggestion } = request, id = c.project(request.project, true), state = reviewState(db, id);
  // Taking something back never depends on the page being current.
  if (action !== "withdraw" && !(action === "release" && !grants(db, state, request))) checkRevision(db, id, request.expected_revision);
  if (action === "skills" && state.skills === request.enabled) return { skills: state.skills };
  if (!Object.hasOwn(MANAGE, action)) throw new UserError("Unbekannte Aktion.");
  c.audit.review = { action, suggestion, ...MANAGE[action](c, id, state, request) };
  saveState(db, id, state);
  db.touch(id, c.actor, `Projektabgleich · ${action}`);
  return { revision: projectOf(db, id).rev };
}

// ── The packet ──────────────────────────────────────────────

const snapshotOf = (c, id, run) => sha(JSON.stringify([run, c.history, signalOf(c.db, id, c.history), projectOf(c.db, id).rev]));
const GROUPS = { open: "kind = 'task' AND status IS NOT 'done'", done: "kind = 'task' AND status = 'done'", topics: "kind = 'topic'", notes: "kind NOT IN ('topic','task')" };
function group({ db }, id, which) {
  const from = `FROM items WHERE project_id = ? AND deleted IS NULL AND ${which}`, { total } = db.get(`SELECT count(*) AS total ${from}`, id);
  const items = db.all(`SELECT id, item_revision, status, parent_id AS parent, substr(title, 1, 120) AS title, substr(body, 1, 140) AS excerpt, length(substr(body, 1, 141)) > 140 AS clipped
    ${from} ORDER BY updated_at DESC, id DESC LIMIT 6`, id);
  return { total, items, truncated: items.length < total };
}
/** What blocks unfinished work. */
const blockades = ({ db }, id) => db.all(`SELECT l.from_id AS source, l.to_id AS target, l.relation FROM links l JOIN items a ON a.id = l.from_id JOIN items b ON b.id = l.to_id
  WHERE l.project_id = ? AND a.deleted IS NULL AND b.deleted IS NULL AND l.relation = 'blocks' AND a.status IS NOT 'done' AND b.status IS NOT 'done' ORDER BY l.id DESC LIMIT 13`, id);
const recentEvents = ({ db }, id) => db.all(`SELECT id, at, operation, version, json_extract(data, '$.items') AS items, json_extract(data, '$.outcomeNote') AS note FROM history_events
  WHERE project_id = ? AND changed = 1 AND outcome = 'ok' AND (json_extract(data, '$.contentChanged') = 1 OR json_extract(data, '$.outcomeNote') IS NOT NULL) ORDER BY id DESC LIMIT 8`, id)
  .map(({ items, note, ...event }) => {
    const { text, revises } = JSON.parse(note) ?? {};
    return { ...event, items: JSON.parse(items).slice(0, 8), ...(note && { outcome: { text: text.slice(0, 240), revises } }) };
  });

function packetOf(c, id, state) {
  const { db, history } = c, { pending, policy } = state, unattended = pending.auto, { revision, vision: goal } = vision(db, id);
  const groups = Object.fromEntries(Object.entries(GROUPS).map(([name, choice]) => [name, group(c, id, choice)])), links = blockades(c, id), recent = history ? summary(db, id) : null;
  c.track(id, [...Object.values(groups).flatMap(({ items }) => items.map((entry) => entry.id)), ...links.slice(0, 12).flatMap(({ source, target }) => [source, target])]);
  return {
    ...assistantPacket(db, id, state, { standard: !!c.reviewProject, catalogOf: c.catalogOf }), project: id, revision, snapshot: snapshotOf(c, id, pending.run), run: pending.run, focus: pending.focus, ...currentVision(db, id), groups,
    links: links.slice(0, 12), links_truncated: links.length > 12, history, events: history ? recentEvents(c, id) : null,
    previous: history ? db.all("SELECT status, task, json_extract(data, '$.action') AS action FROM project_suggestions WHERE project_id = ? AND status <> 'filing' ORDER BY rowid DESC LIMIT 12", id) : undefined,
    summary: recent?.markdown.slice(0, 2000), summary_truncated: recent?.markdown.length > 2000, days: recent?.days, limit: unattended ? policy.limit : 5,
    // New tasks only with a goal to serve, and only if the packet showed every task there is.
    automatic_tasks: unattended && policy.tasks && !!goal.trim() && !groups.open.truncated && !groups.done.truncated,
  };
}
const shownIn = ({ groups }) => Object.values(groups).flatMap(({ items }) => items.map((entry) => entry.id));

export function getReview(c, { project }) {
  const id = c.project(project), state = reviewState(c.db, id);
  return state.pending && !state.pending.auto ? packetOf(c, id, state) : { pending: false };
}

// ── Runs of a companion program ─────────────────────────────

const NOTHING = { pending: false };
/** The person sent this request to the companion. It is handed out once. */
function claimRequest(c, id, state, provider, event) {
  const { db } = c, { pending } = state, now = Date.now();
  if (pending.claimed) {
    if (now - pending.claimed > RUN_MS) {
      settle(state, pending.run, { state: "expired", finished: now });
      delete state.pending;
      saveState(db, id, state);
    }
    return NOTHING;
  }
  const { model } = pending.relay, named = model && { model };
  Object.assign(pending, { claimed: now, signal: signalOf(db, id, c.history), provider, event, ...named });
  db.touch(id, c.actor, "Auftrag vom Companion abgerufen");
  const packet = { ...packetOf(c, id, state), ...named };
  if (pending.task) c.track(id, [pending.task]);
  pending.allowed = [...shownIn(packet), ...(pending.task ? [pending.task] : [])];
  settle(state, pending.run, { state: "running", started: now, ...named });
  c.audit.review = { action: "claim", provider, model, event, focus: pending.focus };
  saveState(db, id, state);
  return c.reviewProject ? forCompanion(packet) : packet;
}
/** Whether the rules the person set call for a review now. */
function due(db, state, { event, current, changed, attempts, now }) {
  const { policy: { trigger, hours, quiet = 0, companion, daily = companion?.daily }, pending, failure, failures, last, started = 0 } = state;
  const wanted = trigger === "change" || trigger === "open" ? current > state.since && current > (last?.signal ?? 0) && (trigger === "change" || state.armed >= current)
    : (trigger === "interval" || trigger === event) && (changed || companion.always);
  const busy = pending && (!pending.auto || now - pending.at < RUN_MS), exhausted = failure?.paused || (failures?.signal === current && failures.count >= TRIES) || (daily && attempts >= daily);
  if (!wanted || busy || exhausted || now - started < hours * HOUR) return false;
  // A burst of edits is reviewed once, after it has ended.
  return !quiet || !current || now - Date.parse(db.get("SELECT at FROM history_events WHERE id = ?", current)?.at) >= quiet * 60_000;
}
/** The claim is stored before any content leaves for the other program. */
export function beginReview(c, { project, event = "poll", provider, run, companion: report }) {
  const { db } = c, id = c.project(project, true), state = reviewState(db, id), { policy: { trigger, companion }, assistant, pending } = state;
  const relay = !!assistant?.relay && provider === assistant.provider, autonomous = trigger !== "off" && provider === companion?.provider;
  if (!relay && !autonomous) throw denied("Autonomer Abgleich für diesen Client gesperrt.");
  if (run) {
    // Asked every few seconds during a run; as events these would bury everything else.
    c.audit.silent = true;
    return { valid: pending?.run === run && (pending.auto ? autonomous : relay) };
  }
  if (provider && report) {
    rememberCompanion(state, provider, report);
    saveState(db, id, state);
  }
  if (pending?.relay && !pending.auto) return relay && pending.relay.provider === provider ? claimRequest(c, id, state, provider, event) : NOTHING;
  if (!autonomous) return NOTHING;
  const now = Date.now(), day = new Date(now).toISOString().slice(0, 10), current = signalOf(db, id, c.history), changed = !state.last || current > state.last.signal, attempts = state.usage?.day === day ? state.usage.attempts : 0;
  if (!due(db, state, { event, current, changed, attempts, now })) return NOTHING;
  const model = assistant?.provider === (provider ?? "") && assistant.model, named = model && { model }, focus = "Vision und nächste Schritte";
  state.pending = { run: randomUUID(), focus, auto: true, at: now, signal: current, provider, event, refresh: !changed, ...named };
  Object.assign(state, { started: now, usage: { day, attempts: attempts + 1 } });
  delete state.failure;
  db.touch(id, c.actor, "Autonomer Abgleich abgerufen");
  // Nothing new: only the assessment may be renewed.
  const packet = { ...packetOf(c, id, state), ...named, ...(!changed && { limit: 0, automatic_tasks: false }) };
  Object.assign(state.pending, { tasks: packet.automatic_tasks, allowed: shownIn(packet) });
  remember(state, { id: state.pending.run, at: now, focus, state: "running", via: "automatic", ...(provider && { provider }), ...named });
  c.audit.review = { action: "begin", provider, model: model || undefined, event, trigger };
  saveState(db, id, state);
  return c.reviewProject ? forCompanion(packet) : packet;
}
export function failReview(c, { project, run, failure }) {
  const { db } = c, id = c.project(project, true), state = reviewState(db, id), { pending } = state;
  if (pending?.run !== run || !(pending.auto || pending.claimed)) throw denied("Kein passender Lauf.");
  const paused = ["quota", "login", "client", "too_large"].includes(failure);
  if (pending.auto) {
    state.failure = { at: Date.now(), reason: failure, paused };
    state.failures = { signal: pending.signal, count: (state.failures?.signal === pending.signal ? state.failures.count : 0) + 1 };
  }
  settle(state, run, { state: "failed", reason: failure, finished: Date.now() });
  delete state.pending;
  c.audit.review = { action: "fail", reason: failure, provider: pending.provider };
  saveState(db, id, state);
  db.touch(id, c.actor, `Projektabgleich fehlgeschlagen · ${failure}`);
  return { paused: pending.auto && paused };
}
/** The person opened the project: a review waiting for that may start. */
export function armReview(db, id) {
  const state = reviewState(db, id);
  if (state.policy.trigger !== "open") return;
  const current = signalOf(db, id, true);
  if (current > state.since && current !== state.armed) saveState(db, id, { ...state, armed: current });
}

// ── The answer ──────────────────────────────────────────────

function saveSuggestion(c, id, state, suggestion, provenance, saved) {
  const { db } = c, { pending, policy } = state, { action, reason, goal, benefit, uncertainty = "-", items, task: named, create } = suggestion;
  for (const text of [action, reason, goal, benefit, uncertainty]) said(text);
  const key = titleKey(action), refs = [...new Set([...items, ...(named ? [named] : [])])];
  if (!key) throw new UserError("Konkrete Handlung fehlt.");
  if (c.reviewProject && refs.some((entry) => !pending.allowed.includes(entry))) throw denied("Nur Belege aus dem Auftrag verwenden.");
  const evidence = refs.map((entry) => live(db, id, entry));
  if (!evidence.length && !vision(db, id).vision.trim()) throw new UserError("Eintrag oder Vision als Beleg erforderlich.");
  c.track(id, refs);
  // The same suggestion may come again once what it rested on has changed.
  const prior = db.get("SELECT id, status, task, data FROM project_suggestions WHERE project_id = ? AND normalized = ?", id, key);
  if (prior && (!waiting(prior) || prior.task !== (named ?? null) || create || saved.some((each) => each.suggestion === prior.id) || !outdated(db, id, JSON.parse(prior.data)))) throw new UserError("Vorschlag bereits erfasst oder verworfen.");
  checkNewTask(db, id, key, named);
  if (create && !(provenance.auto && policy.tasks && pending.tasks)) throw denied("Automatische Anlage nicht freigegeben oder unzureichend belegt.");
  // Where something is in doubt, the person decides: then it is a suggestion like any other.
  const certain = create && !named && !suggestion.uncertainty && evidence.length > 0;
  const data = { ...suggestion, ...provenance, evidence, rank: saved.length }, task = certain || named ? taskFor(c, id, data, named) : null, ref = prior?.id ?? randomUUID();
  db.run("INSERT INTO project_suggestions VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET data = excluded.data", ref, id, key, certain ? "accept" : "open", task, JSON.stringify(data));
  return { suggestion: ref, task };
}
export function submitReview(c, { project, run, snapshot, assessment, suggestions, expected_revision: expected }) {
  const { db, history } = c, id = c.project(project, true), state = reviewState(db, id), { pending, policy } = state, auto = !!pending?.auto, unattended = !!c.reviewProject;
  const allowed = unattended ? (auto ? policy.trigger !== "off" : pending?.claimed && state.assistant?.relay) : !auto;
  if (!pending || pending.run !== run || !allowed) throw denied("Kein passender Abgleich freigegeben.");
  checkRevision(db, id, expected);
  if (snapshot !== snapshotOf(c, id, run)) throw conflict("Kontext erneut lesen.", expected, { project: id });
  const signal = signalOf(db, id, history), at = Date.now();
  if (unattended && (at - (pending.claimed ?? pending.at) > RUN_MS || signal !== pending.signal)) throw new UserError("Abgleich abgelaufen oder überholt.", 409);
  if (auto && pending.refresh && suggestions.length) throw new UserError("Unveränderter Stand. Nur Einschätzung aktualisieren.");
  if (auto && suggestions.length > policy.limit) throw new UserError("Vorschlagsbudget überschritten.");
  const { provider, event, model, focus } = pending, saved = [];
  const provenance = { ...(unattended && provider && { provider, event }), ...(unattended && model && { model }), actor: safe(c.actor) ?? "MCP", revision: expected, at, auto, signal, history };
  for (const suggestion of suggestions) saved.push(saveSuggestion(c, id, state, suggestion, provenance, saved));
  if (db.get("SELECT count(*) AS n FROM project_suggestions WHERE project_id = ? AND status IN ('open','later')", id).n > 40) throw new UserError("Zuerst offene Vorschläge prüfen.");
  state.last = { ...provenance, assessment: said(assessment), focus };
  // Why each suggestion was made belongs to the record, not only to the board.
  c.audit.review = { action: "submit", auto, provider: provenance.provider, model: provenance.model, event: provenance.event, focus,
    saved: saved.map((each, index) => ({ ...each, reason: suggestions[index].reason.slice(0, 300) })) };
  settle(state, run, { state: "done", finished: at, actor: provenance.actor, assessment: state.last.assessment.slice(0, 600), suggestions: saved.length });
  if (auto && policy.companion?.journal && !pending.refresh)
    appendEntry(c, id, [`## Automatischer Projektabgleich · R${expected} · ${provider}`, state.last.assessment, ...suggestions.map(({ action, items }) => `- ${action} (${items.map((entry) => `#${entry}`).join(", ") || "Vision"})`)].join("\n\n"));
  for (const key of ["pending", ...(auto ? ["failure", "failures"] : [])]) delete state[key];
  saveState(db, id, state);
  db.touch(id, c.actor, `Projektabgleich · ${saved.length} Vorschläge`);
  return { saved, revision: projectOf(db, id).rev };
}
