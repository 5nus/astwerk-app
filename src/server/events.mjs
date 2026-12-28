// The access events of a project as the board lists them: each with what its
// version changed, and where the entries it names are today. Nothing here is
// stored or inferred; what the record does not say stays null.
import { UserError } from "./errors.mjs";
import { parseTime } from "./history.mjs";

/** What a person can filter by, as operations of the change index. */
const TYPES = { created: ["created"], updated: ["updated"], status: [], moved: ["moved"], deleted: ["deleted"], restored: ["restored"], linked: ["linked", "unlinked"], vision: ["vision"],
  project: ["project-created", "project-renamed", "project-trashed", "project-restored"] };
const CHANGES = 40, READ_ITEMS = 12;

function changesOf(db, project, version, named) {
  const { total } = db.get("SELECT count(*) AS total FROM history_changes WHERE project_id = ? AND version = ?", project, version);
  const rows = db.all(`SELECT c.op, c.item_id AS item, c.kind, c.title, c.fields, c.detail, json_extract(o.json, '$.status') AS status FROM history_changes c
    LEFT JOIN history_objects o ON o.id = c.after_object AND o.project_id = c.project_id WHERE c.project_id = ? AND c.version = ? ORDER BY c.id LIMIT ?`, project, version, CHANGES);
  return { total, changes: rows.map((row) => {
    const change = { ...row, fields: JSON.parse(row.fields), detail: JSON.parse(row.detail) };
    for (const id of [change.item, change.op.endsWith("linked") && change.detail?.to, change.detail?.parent?.from, change.detail?.parent?.to]) if (Number.isSafeInteger(id)) named.add(id);
    return change;
  }) };
}
/** Whoever the record names for this project. */
export const agents = (db, project) => db.all(`SELECT json_extract(data, '$.actor') AS actor, max(json_extract(data, '$.channel')) AS channel FROM history_events
  WHERE project_id = ? AND json_extract(data, '$.actor') IS NOT NULL GROUP BY 1 ORDER BY count(*) DESC LIMIT 50`, project);

export function listEvents(db, project, { types = [], agent, reads, before, ...options } = {}) {
  const where = ["e.project_id = ?"], values = [project], add = (sql, ...given) => { where.push(sql); values.push(...given); };
  const since = parseTime(options.since, "since"), until = parseTime(options.until, "until"), limit = Math.min(Math.max(Number(options.limit) || 40, 1), 100);
  if (since && until && since >= until) throw new UserError("Der Beginn muss vor dem Ende liegen.");
  if (since) add("e.at >= ?", since);
  if (until) add("e.at < ?", until);
  if (before !== null && before !== undefined) add("e.id < ?", Number(before));
  if (!reads) add("e.changed = 1");
  if (agent) add("json_extract(e.data, '$.actor') = ?", String(agent));
  const known = types.filter((type) => Object.hasOwn(TYPES, type));
  if (types.length && !known.length) throw new UserError("Unbekannte Änderungsart.");
  if (known.length) add(`EXISTS (SELECT 1 FROM history_changes c WHERE c.project_id = e.project_id AND c.version = e.version AND json_extract(e.data, '$.contentChanged') = 1
    AND (c.op IN (SELECT value FROM json_each(?)) OR (? AND c.op = 'updated' AND instr(c.fields, '"status"') > 0)))`, JSON.stringify(known.flatMap((type) => TYPES[type])), Number(known.includes("status")));
  const rows = db.all(`SELECT e.* FROM history_events e WHERE ${where.join(" AND ")} ORDER BY e.id DESC LIMIT ?`, ...values, limit + 1), named = new Set(), versions = {};
  const events = rows.slice(0, limit).map(({ data, id, at, operation, outcome, version, changed }) => {
    const { items = [], outcomeNote, visionCheck, journal, channel = null, actor = null, client = null, purpose = null, reason = null, view = null, errorStatus = null, changeCount = null, itemCount = items.length, contentChanged = false } = JSON.parse(data);
    const shown = contentChanged ? [] : items.filter(Number.isSafeInteger).slice(0, READ_ITEMS);
    for (const item of shown) named.add(item);
    // Many events can share one version, as a burst of saves does.
    if (contentChanged && version !== null) versions[version] ??= changesOf(db, project, version, named);
    return { id, at, operation, outcome, version, changed: !!changed, contentChanged: !!contentChanged, channel, outcomeNote, visionCheck, journal, actor, client, purpose, reason, view, errorStatus, changeCount, items: shown, itemCount };
  });
  const targets = Object.fromEntries(Array.from(named, (id) => [id, { state: "gone" }]));
  for (const { id, deleted, file, ...row } of db.all("SELECT id, kind, title, url, file, deleted FROM items WHERE project_id = ? AND id IN (SELECT value FROM json_each(?))", project, JSON.stringify([...named])))
    targets[id] = { ...row, file: !!file, state: deleted ? "trash" : "live" };
  return { events, versions, targets, next_before: rows.length > limit ? events.at(-1).id : null, agents: before === null || before === undefined ? agents(db, project) : undefined };
}
