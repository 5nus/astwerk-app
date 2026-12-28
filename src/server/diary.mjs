// The project diary: what a day brought, written from the access events. An
// edition is never changed; the next one of a day follows it. The edition also
// holds the last event it covers, so the diary knows where to go on.
import { randomUUID } from "node:crypto";
import { UserError, conflict, missing } from "./errors.mjs";
import { previewOf } from "./change-preview.mjs";
import { parseTime } from "./history.mjs";
import { descendants } from "./items.mjs";
import { timeZoneOf } from "./temporary.mjs";
import { sha } from "./timeline.mjs";

const EVENTS = 40, SIZE = 32_000;
const TOLD = "(e.operation = 'legacy_log' OR json_extract(e.data, '$.contentChanged') = 1 OR json_extract(e.data, '$.outcomeNote') IS NOT NULL)";
const PENDING = `e.project_id = ? AND e.changed = 1 AND e.outcome = 'ok' AND e.id > ? AND ${TOLD}`;
const calendar = (timeZone) => new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
const covered = (db, project) => db.get("SELECT max(through_id) AS id FROM journal_editions WHERE project_id = ?", project).id ?? 0;
const changed = () => conflict("Der Stand hat sich geändert. Bitte neu laden und den Text abgleichen.", null, {});
function checkText(value, limit) {
  if (typeof value !== "string" || !value.trim() || !value.isWellFormed() || value.includes("\0") || value.length > limit) throw new UserError(`Gültigen Text mit bis zu ${limit} Zeichen angeben.`);
  return value;
}

/** The result of a conversation becomes an event of its own, without the conversation. */
export function recordOutcome(c, { project: value, ...note }) {
  const project = c.project(value, true), exists = (sql, ...values) => !!c.db.get(sql, project, ...values);
  if (!c.keyed) throw new UserError("Für Gesprächsergebnisse request_id angeben.");
  checkText(note.text, 1200);
  if (note.rationale !== undefined) checkText(note.rationale, 1200);
  if (note.revises !== undefined) {
    if (!c.history) throw new UserError("Historienrecht erforderlich.", 403);
    if (!exists("SELECT 1 FROM history_events WHERE project_id = ? AND id = ? AND json_extract(data, '$.outcomeNote') IS NOT NULL", note.revises)) throw new UserError("Früheres Ergebnis in diesem Projekt nicht gefunden.");
  }
  for (const item of note.items ?? []) if (!exists("SELECT 1 FROM items WHERE project_id = ? AND id = ? AND deleted IS NULL", item)) throw new UserError("Eintrag im Projekt nicht gefunden.");
  // What a result rests on is stated, never concluded from other changes or links.
  for (const source of note.sources ?? []) if (!exists(`SELECT 1 FROM items WHERE project_id = ? AND id = ? AND deleted IS NULL
    AND (kind IN ('source','document','note') OR file IS NOT NULL OR bibliography IS NOT NULL)`, source)) throw new UserError("Quelle, Datei oder Notiz im Projekt nicht gefunden.");
  c.track(project, [...note.items ?? [], ...note.sources ?? []]);
  c.audit.outcomeNote = note;
  return { recorded: true };
}

export function diaryStatus(db, project) {
  const zone = timeZoneOf(db, project);
  return { zone, today: calendar(zone).format(new Date()), pending: db.get(`SELECT count(*) AS n FROM history_events e WHERE ${PENDING}`, project, covered(db, project)).n,
    updated: db.get("SELECT max(at) AS at FROM journal_editions WHERE project_id = ?", project).at };
}
export const listEditions = (db, project) => db.all("SELECT day, entry, max(revision) AS revision FROM journal_editions WHERE project_id = ? GROUP BY day, entry ORDER BY day DESC, max(at) DESC, max(rowid) DESC", project);
export function readEdition(db, project, day, entry, revision = null) {
  const row = db.get(`SELECT day, entry, revision, stamp, at, actor, markdown, protected, sources FROM journal_editions
    WHERE project_id = ?1 AND day = ?2 AND entry = ?3 AND (?4 IS NULL OR revision = ?4) ORDER BY revision DESC LIMIT 1`, project, day, entry, revision);
  return row ? { ...row, sources: JSON.parse(row.sources), legacy: !!db.get("SELECT 1 FROM history_events WHERE project_id = ? AND operation = 'legacy_log' AND id IN (SELECT value FROM json_each(?)) LIMIT 1", project, row.sources) } : null;
}

/** One event with what it changed, as evidence for whoever writes. `only` narrows the changes: { sql, values }. */
function evidence(db, project, { id, at, version, operation, data }, only = { sql: "", values: [] }, decorate) {
  const { actor, purpose, reason, outcomeNote, items, contentChanged, logId } = JSON.parse(data);
  const changes = !contentChanged || !version ? [] : db.all(`SELECT c.op, c.item_id, c.kind, c.title, c.fields, c.detail, c.before_object, c.after_object, json_extract(o.json, '$.status') AS status, json_extract(o.json, '$.fileName') AS file,
    CASE WHEN instr(c.fields, '"body"') THEN substr(json_extract(b.json, '$.body'), 1, 400) END AS previousExcerpt, substr(json_extract(o.json, '$.body'), 1, 400) AS excerpt
    FROM history_changes c LEFT JOIN history_objects o ON o.project_id = c.project_id AND o.id = c.after_object LEFT JOIN history_objects b ON b.project_id = c.project_id AND b.id = c.before_object
    WHERE c.project_id = ? AND c.version = ? ${only.sql} ORDER BY c.id LIMIT ? OFFSET ?`, project, version, ...only.values, EVENTS + 1, only.offset ?? 0);
  return {
    legacy: logId ? db.get("SELECT summary FROM history_log WHERE project_id = ? AND id = ?", project, logId)?.summary : undefined,
    visionAtVersion: changes.some(({ op }) => op === "vision") ? db.get("SELECT json_extract(manifest, '$.project.vision') AS vision FROM history_versions WHERE project_id = ? AND version = ?", project, version)?.vision : undefined,
    id, at, version, operation, actor, purpose, reason, outcomeNote,
    // Named as in the version of the event; a source may be gone since.
    sources: outcomeNote?.sources?.length && version ? db.all(`SELECT json_extract(m.value, '$[0]') AS id, json_extract(o.json, '$.title') AS title FROM history_versions v, json_each(v.manifest, '$.items') m
      JOIN history_objects o ON o.project_id = v.project_id AND o.id = json_extract(m.value, '$[1]') WHERE v.project_id = ? AND v.version = ? AND json_extract(m.value, '$[0]') IN (SELECT value FROM json_each(?))`,
    project, version, JSON.stringify(outcomeNote.sources)) : undefined,
    previousOutcome: outcomeNote?.revises ? JSON.parse(db.get("SELECT json_extract(data, '$.outcomeNote') AS note FROM history_events WHERE project_id = ? AND id = ?", project, outcomeNote.revises)?.note ?? "null") : undefined,
    items, changes: changes.slice(0, EVENTS).map(({ before_object, after_object, ...change }) => {
      const fields = JSON.parse(change.fields);
      const result = { ...change, fields, detail: JSON.parse(change.detail) };
      decorate?.(() => Object.assign(result, previewOf(db, project, before_object, after_object, fields)));
      return result;
    }),
    ...(changes.length > EVENTS && { more: "history_changes", from_version: version, to_version: version, offset: EVENTS }), limited: !outcomeNote?.rationale && !reason,
  };
}

/** The oldest day the diary does not cover yet. `through` limits it to what the writer has read, even if more happened since. */
export function openDay(db, project, through = Number.MAX_SAFE_INTEGER, previews = false) {
  const after = covered(db, project), zone = timeZoneOf(db, project), dayOf = ({ at }) => calendar(zone).format(new Date(at));
  const rows = db.all(`SELECT e.* FROM history_events e WHERE ${PENDING} AND e.id <= ? ORDER BY e.id LIMIT ?`, project, after, through, EVENTS + 1);
  if (!rows.length) return { after, events: [] };
  const day = dayOf(rows[0]), events = [], later = [];
  let size = 0;
  for (const row of rows.slice(0, EVENTS)) {
    if (dayOf(row) !== day) break;
    const event = evidence(db, project, row, undefined, previews ? add => later.push(add) : null);
    size += JSON.stringify(event).length;
    if (size > SIZE && events.length) break;
    events.push(event);
  }
  const current = readEdition(db, project, day, "daily"), last = events.at(-1).id, { remote_key: key, name, vision } = db.get("SELECT remote_key, name, vision FROM projects WHERE id = ?", project);
  // The board's extra display text must never change which events a save confirms.
  const batch = sha(JSON.stringify([key, zone, after, day, current?.stamp, events]));
  for (const add of later) add();
  return { after, through: last, day, zone, batch, name, currentVision: vision, events, current,
    more: !!db.get(`SELECT 1 FROM history_events e WHERE ${PENDING} LIMIT 1`, project, last) };
}

function publish(c, project, { day, entry, markdown, protect = false }, previous, group) {
  checkText(markdown, 60_000);
  const stamp = randomUUID(), revision = (previous?.revision ?? 0) + 1, sources = group?.events.map(({ id }) => id) ?? [];
  c.db.run("INSERT INTO journal_editions VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", project, day, entry, revision, stamp, new Date().toISOString(), c.audit.actor, markdown, Number(protect), group?.through ?? null, JSON.stringify(sources), group?.batch ?? null);
  c.audit.journal = { day, entry, revision, sources };
  return { ...c.audit.journal, stamp };
}
/** An entry beside the daily one; it neither moves the diary on nor touches what a person wrote. */
export const appendEntry = (c, project, markdown) => publish(c, project, { day: calendar(timeZoneOf(c.db, project)).format(new Date()), entry: randomUUID(), markdown, protect: true });

export function updateDiary(c, { project: value, batch, through, markdown }) {
  const project = c.project(value, true), done = c.db.get("SELECT * FROM journal_editions WHERE project_id = ? AND batch = ?", project, batch);
  if (done) {
    if (done.markdown !== markdown || done.through_id !== through) throw changed();
    return { day: done.day, entry: done.entry, revision: done.revision, stamp: done.stamp, sources: JSON.parse(done.sources) };
  }
  const group = openDay(c.db, project, through);
  if (group.batch !== batch || group.through !== through) throw changed();
  if (group.current?.protected && !c.person) throw new UserError("Manuell geschützte Tagesfassung. Im Kontrollzentrum abgleichen.", 409);
  if (group.current?.markdown.trim() === markdown.trim()) throw new UserError("Bitte die neuen Ereignisse in die Fassung einarbeiten.");
  const paragraphs = markdown.trim().split(/\n(?:[ \t\r]*\n)+/).map((paragraph) => paragraph.replace(/\s+/g, " ").trim());
  if (new Set(paragraphs).size !== paragraphs.length) throw new UserError("Wiederholte Absätze entfernen.");
  return publish(c, project, { day: group.day, entry: "daily", markdown, protect: c.person }, group.current, group);
}

/** The person writes: the time zone of the diary, a day, or an entry of their own. */
export function editDiary(c, { project: value, zone, previous, day, entry, stamp, markdown, protect }) {
  const project = c.project(value, true);
  if (zone !== undefined && zone !== null) {
    try { calendar(typeof zone === "string" && zone.length <= 100 ? zone : "-"); } catch { throw new UserError("Ungültige Zeitzone."); }
    if (timeZoneOf(c.db, project) !== previous) throw changed();
    c.db.run("INSERT OR REPLACE INTO journal_settings VALUES (?,?)", project, zone);
    c.audit.journal = { zone };
    return c.audit.journal;
  }
  if (typeof day !== "string" || !/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) throw new UserError("Ungültiger Kalendertag.");
  const known = entry === undefined || entry === null ? null : readEdition(c.db, project, day, entry);
  if (entry !== undefined && entry !== null && known?.stamp !== stamp) throw changed();
  return publish(c, project, { day, entry: entry ?? randomUUID(), markdown, protect: protect !== false }, known);
}

// ── How something developed ─────────────────────────────────

// The history still names the former kinds.
const CATEGORY = { knowledge: "c.kind IN ('note','document','source','finding','decision')", work: "c.kind IN ('task','question')", relations: "c.op IN ('linked','unlinked')" };
/** The same evidence for reading, newest first, also of days the diary covers. `within` means the branch as it is today. */
export function development(db, project, { within, since, until, category, before, event: selected, offset }, previews = false) {
  const where = ["e.project_id = ? AND e.changed = 1 AND e.outcome = 'ok' AND e.id < ?", TOLD], values = [project, before ?? Number.MAX_SAFE_INTEGER], add = (sql, ...given) => { where.push(sql); values.push(...given); };
  const from = parseTime(since, "since"), to = parseTime(until, "until"), only = { sql: "", values: [] };
  if (selected || offset) {
    if (!previews || !selected || !offset) throw new UserError("Ereignis und Versatz zusammen angeben.");
    add("e.id = ?", selected);
    only.offset = offset;
  }
  if (from && to && from >= to) throw new UserError("Der Beginn muss vor dem Ende liegen.");
  if (from) add("e.at >= ?", from);
  if (to) add("e.at < ?", to);
  if (within) {
    if (!db.get("SELECT 1 FROM items WHERE project_id = ? AND id = ? AND deleted IS NULL", project, within)) throw missing("Eintrag im Projekt nicht gefunden.");
    const scope = JSON.stringify([within, ...descendants(db, within)]), inside = "IN (SELECT value FROM json_each(?))";
    add(`EXISTS (SELECT 1 FROM history_targets t WHERE t.event = e.id AND t.item ${inside})`, scope);
    only.sql = `AND (c.item_id ${inside} OR (c.op IN ('linked','unlinked') AND json_extract(c.detail, '$.to') ${inside}))`;
    only.values.push(scope, scope);
  }
  if (category === "outcomes") add("json_extract(e.data, '$.outcomeNote') IS NOT NULL");
  else if (category) {
    if (!Object.hasOwn(CATEGORY, category)) throw new UserError("Unbekannte Auswahl.");
    only.sql += ` AND (${CATEGORY[category]})`;
  }
  if (only.sql) {
    const matches = `json_extract(e.data, '$.contentChanged') = 1 AND EXISTS (SELECT 1 FROM history_changes c WHERE c.project_id = e.project_id AND c.version = e.version ${only.sql})`;
    add(category && category !== "outcomes" ? matches : `(e.operation IN ('record_project_outcome','legacy_log') OR (${matches}))`, ...only.values);
  }
  // Many saves can end in one version; only its last event is listed, also across pages.
  add(`(e.version IS NULL OR e.operation IN ('legacy_log','record_project_outcome') OR NOT EXISTS (SELECT 1 FROM history_events newer WHERE newer.project_id = e.project_id
    AND newer.version = e.version AND newer.id > e.id AND newer.changed = 1 AND json_extract(newer.data, '$.contentChanged') = 1))`);
  const rows = db.all(`SELECT e.* FROM history_events e WHERE ${where.join(" AND ")} ORDER BY e.id DESC LIMIT 26`, ...values), zone = timeZoneOf(db, project), events = [];
  let size = 0;
  for (const row of rows.slice(0, 25)) {
    const event = evidence(db, project, row, only, previews ? add => add() : null);
    if (event.more && previews) {
      // Include the complete, filtered tally without reading more texts.
      event.offset = (only.offset ?? 0) + event.changes.length;
      if (!selected) {
        const counts = db.all(`SELECT c.op, count(*) AS n FROM history_changes c
          WHERE c.project_id = ? AND c.version = ? ${only.sql} GROUP BY c.op`, project, event.version, ...only.values);
        event.totals = Object.fromEntries(counts.map(({ op, n }) => [op, n]));
      }
    } else if (event.more && only.sql) event.offset = 0; // MCP history_changes is unfiltered
    size += JSON.stringify(event).length;
    if (events.length && size > 48_000) break;
    events.push({ ...event, day: calendar(zone).format(new Date(row.at)) });
  }
  return { zone, within, events, next_before: events.length < rows.length ? events.at(-1).id : null };
}
