// What happened to a project and where it is heading: the access events, the
// vision, and a short summary of both for chat apps.
import { UserError, conflict, missing } from "./errors.mjs";
import { visionText } from "./exchange.mjs";
import { parseTime } from "./history.mjs";
import { project as projectOf } from "./projects.mjs";
import { DIRECTORY } from "./timeline.mjs";

/** Conditions of a WHERE clause; one without a value is left out. */
function filter() {
  const parts = [], values = [];
  return { add(sql, ...given) { if (given.every((value) => value !== null && value !== undefined)) { parts.push(sql); values.push(...given); } }, get sql() { return parts.join(" AND "); }, values };
}
function boundary(value, name) {
  if (value === undefined) return null;
  const day = /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i.exec(value)?.[1];
  if (!day || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) throw new UserError(`${name} muss ein gültiges ISO-Datum sein.`);
  return parseTime(value, name);
}

/** One page of access events, newest first. */
export function activity(db, project, options) {
  const where = filter(), since = boundary(options.since, "since"), until = boundary(options.until, "until"), limit = options.limit ?? 20;
  if (since && until && since >= until) throw new UserError("since muss vor until liegen.");
  // Few events name one entry: start from those. Sorting by the event's own id would read all of the project's.
  const [source, cursor] = options.item ? ["history_targets t CROSS JOIN history_events e ON e.id = t.event", "t.event"] : ["history_events e", "e.id"];
  where.add("e.project_id = ?", project);
  where.add(`${cursor} < ?`, options.before);
  where.add("e.at >= ?", since);
  where.add("e.at < ?", until);
  where.add("e.operation = ?", options.operation);
  where.add("e.version = ?", options.version);
  where.add("e.changed = ?", options.changed === undefined ? null : Number(options.changed));
  where.add("t.item = ?", options.item);
  const rows = db.all(`SELECT e.* FROM ${source} WHERE ${where.sql} ORDER BY ${cursor} DESC LIMIT ?`, ...where.values, limit + 1);
  return { events: rows.slice(0, limit).map(({ data, changed, ...row }) => ({ ...JSON.parse(data), ...row, changed: !!changed })), next_before: rows.length > limit ? rows[limit - 1].id : null };
}

/** Which entries changed since a revision; never earlier values, deleted ids or notes. */
export function changesSince(db, project, since) {
  const { rev } = projectOf(db, project);
  if (!Number.isSafeInteger(since) || since < 0 || since > rev) throw new UserError("Ungültige Ausgangsrevision.");
  const items = db.all(`SELECT DISTINCT i.id, i.item_revision FROM history_events e JOIN history_targets t ON t.event = e.id JOIN items i ON i.id = t.item AND i.project_id = e.project_id
    WHERE e.project_id = ? AND e.changed = 1 AND e.revision > ? AND i.deleted IS NULL ORDER BY i.id LIMIT 201`, project, since);
  return { revision: rev, items: items.slice(0, 200), truncated: items.length > 200 };
}

export function vision(db, project, version) {
  if (version === undefined) return db.get("SELECT vision, rev AS revision FROM projects WHERE id = ?", project);
  const row = db.get("SELECT version, coalesce(json_extract(manifest, '$.project.vision'), '') AS vision FROM history_versions WHERE project_id = ? AND version = ?", project, version);
  if (!row) throw missing("Version nicht gefunden");
  return row;
}
export function updateVision(db, project, { vision: next, expected_revision: expected, confirmed }, actor) {
  visionText(next);
  const current = vision(db, project);
  if (current.revision !== expected) throw conflict("Projekt wurde geändert. Vision erneut lesen.", current.revision, { project });
  if (confirmed !== true) throw new UserError("Strategische Änderung ausdrücklich bestätigen.");
  if (next !== current.vision) {
    db.run("UPDATE projects SET vision = ? WHERE id = ?", next, project);
    db.touch(project, actor, "Projektvision geändert");
  }
  return vision(db, project);
}

// ── The summary ─────────────────────────────────────────────

const WORKING = `operation NOT IN (${DIRECTORY.map((name) => `'${name}'`).join(",")})`;
const plain = (text) => text.replace(/\s+/g, " ").slice(0, 150).replace(/[<>*_`[\]\\]/g, "\\$&");
const CHANGE = { created: "angelegt", updated: "geändert", deleted: "entfernt", restored: "wiederhergestellt", linked: "verknüpft", unlinked: "Verknüpfung entfernt", moved: "verschoben", vision: "Vision geändert",
  "project-created": "Projekt angelegt", "project-renamed": "Projekt umbenannt", "project-trashed": "Projekt in den Papierkorb gelegt", "project-restored": "Projekt wiederhergestellt" };
const STATE = { done: "erledigt", open: "offen", active: "in Arbeit" };
const OUTCOME = { ok: "erfolgreich", error: "fehlgeschlagen", preview: "Vorschau" };
function changeText({ op, item_id: item, title, kind, status, fields }) {
  const state = status === "done" && kind === "decision" ? "entschieden" : STATE[status];
  return [CHANGE[op] ?? op, item && `#${item}`, title && plain(title), state, JSON.parse(fields).filter((field) => field !== "status" || !state).join(", ")].filter(Boolean).join(" ");
}
function eventLine(db, project, event, told) {
  const data = JSON.parse(event.data), first = data.contentChanged && event.version && !told.has(event.version);
  // A burst of saves can have several events for one version; it is described once.
  if (first) told.add(event.version);
  const details = first ? db.all(`SELECT c.op, c.item_id, c.title, c.kind, c.fields, json_extract(o.json, '$.status') AS status FROM history_changes c
    LEFT JOIN history_objects o ON o.id = c.after_object AND o.project_id = c.project_id WHERE c.project_id = ? AND c.version = ? ORDER BY c.id LIMIT 3`, project, event.version).map(changeText).join(" · ") : "";
  const what = data.journal ? "Tagebuch gepflegt" : event.changed ? "Projekt aktualisiert" : "kein Projektinhalt geändert";
  const fallback = [data.items?.slice(0, 3).map((id) => `#${id}`).join(" "), what].filter(Boolean).join(" ");
  return `- ${[`E${event.id} · ${event.operation}${data.view ? `/${plain(data.view)}` : ""} (${OUTCOME[event.outcome]}) · V${event.version ?? "?"}`,
    (data.outcomeNote ? plain(`${data.outcomeNote.stage} · ${data.outcomeNote.text}`) : details || fallback) + (data.changeCount > 3 ? " …" : ""),
    data.purpose || data.reason ? `Clientangabe „${plain(data.purpose ?? "Zweck unbekannt")} – ${plain(data.reason ?? "Grund unbekannt")}“` : "Zweck und Grund unbekannt"].join(" · ")}`;
}

/** The state of a project and its last seven active days as Markdown. */
export function summary(db, id) {
  const { name, rev } = projectOf(db, id);
  const { entries, tasks, done } = db.get(`SELECT count(*) AS entries, count(*) FILTER (WHERE kind = 'task') AS tasks, count(*) FILTER (WHERE kind = 'task' AND status = 'done') AS done
    FROM items WHERE project_id = ? AND deleted IS NULL`, id);
  const lines = [`# ${plain(name)} · Stand R${rev}`, "", "Auswahl der jüngsten Änderungen und Zugriffe. E = Ereignis, V = Inhaltsversion.", `${entries} Einträge · ${done} von ${tasks} Aufgaben erledigt`];
  for (const [title, kind, finished] of [["Entschieden", "decision", 1], ["Vorgeschlagen", "decision", 0], ["Offene Aufgaben", "task", 0], ["Offene Fragen", "question", 0]]) {
    const rows = db.all(`SELECT id, title, status, certainty FROM items WHERE project_id = ? AND deleted IS NULL AND kind = ? AND (status IS 'done') = ?
      AND certainty IS NOT 'outdated' ORDER BY id DESC LIMIT 7`, id, kind, finished);
    lines.push("", `## ${title}`, ...rows.slice(0, 6).map((row) => `- #${row.id} ${plain(row.title)}${row.status === "active" ? " (in Arbeit)" : ""}${row.certainty === "uncertain" ? " (unsicher)" : ""}`));
    if (!rows.length) lines.push("Keine erfasst.");
    if (rows.length > 6) lines.push("- Weitere Einträge im Projekt");
  }
  const days = [];
  for (let before = "9999-12-31"; days.length < 7; before = days.at(-1)) {
    const row = db.get(`SELECT substr(at, 1, 10) AS day FROM history_events WHERE project_id = ? AND at < ? AND ${WORKING} ORDER BY at DESC LIMIT 1`, id, before);
    if (!row) break;
    days.push(row.day);
    lines.push("", `## ${row.day} (UTC)`);
    for (const [changed, limit] of [[1, 6], [0, 3]]) {
      const events = db.all(`SELECT * FROM history_events WHERE project_id = ? AND substr(at, 1, 10) = ? AND changed = ? AND ${WORKING} ORDER BY id DESC LIMIT ?`, id, row.day, changed, limit + 1), told = new Set();
      lines.push(...events.slice(0, limit).map((event) => eventLine(db, id, event, told)));
      if (events.length > limit) lines.push("- Weitere Ereignisse im Aktivitätsprotokoll");
    }
  }
  return { revision: rev, days, markdown: lines.join("\n") };
}
