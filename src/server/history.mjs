// Reading the versions of a project. Nothing here writes.
import { now } from "./database.mjs";
import { UserError, missing } from "./errors.mjs";
import { asRecorded, kindOf } from "./former-kinds.mjs";
import { compareVersions, sha, versionHash } from "./timeline.mjs";

export const OPS = ["created", "updated", "moved", "deleted", "restored", "linked", "unlinked", "project-created", "project-renamed", "project-trashed", "project-restored", "vision"];
const META = `v.version, v.at, v.trigger, v.actors, v.hash, v.stats, v.untracked, CASE WHEN v.trigger = 'initial' THEN json_array('Versionierung begonnen: Ausgangsstand des Projekts')
  ELSE (SELECT json_group_array(summary) FROM (SELECT summary FROM history_log l WHERE l.project_id = v.project_id AND l.version = v.version GROUP BY summary ORDER BY min(l.id))) END AS summary`;
const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** ISO time or date; a bare date means midnight in the time zone of this computer. */
export function parseTime(value, field) {
  if (value === undefined || value === null || value === "") return null;
  const text = String(value).trim(), day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const time = day ? new Date(day[1], day[2] - 1, day[3]).getTime() : Date.parse(text);
  if (!Number.isFinite(time)) throw new UserError(`${field}: Zeitpunkt als ISO-Datum angeben, z. B. 2026-12-01 oder 2026-12-01T08:00:00Z`);
  return new Date(time).toISOString();
}
function count(value, field, min, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  if (!Number.isSafeInteger(Number(value)) || Number(value) < min) throw new UserError(`${field} muss eine ganze Zahl ab ${min} sein.`);
  return Number(value);
}
const pageOf = ({ limit, offset }, max, fallback) => ({ limit: Math.min(max, count(limit, "limit", 1, fallback)), skip: count(offset, "offset", 0, 0) });
const nextPage = (end, total) => (end < total ? { nextOffset: end } : {});

function describe(row) {
  const { legacySummary, typingSince, ...stats } = JSON.parse(row.stats);
  return { version: row.version, at: row.at, trigger: row.trigger, actors: JSON.parse(row.actors), summary: legacySummary ?? JSON.parse(row.summary), hash: row.hash, ...stats, ...(row.untracked && { untracked: true }) };
}
/** One version with its manifest; without a number the newest. */
function versionRow(db, project, version) {
  const newest = version === undefined || version === null;
  const row = db.get(`SELECT ${META}, v.manifest FROM history_versions v WHERE project_id = ?1 AND version = ${newest ? "(SELECT max(version) FROM history_versions WHERE project_id = ?1)" : "?2"}`,
    ...(newest ? [project] : [project, Number(version)]));
  if (!row) throw missing(newest ? "Für dieses Projekt gibt es noch keine Versionshistorie." : `Version ${version} gibt es in diesem Projekt nicht (history_versions listet alle).`);
  return row;
}
/** The content of a version: { project, links, items: [{ object, hash, state }] }. `verify` checks every hash on the way. */
export function contentOf(db, project, { manifest, hash }, { verify = false } = {}) {
  const content = JSON.parse(manifest);
  const objects = new Map(db.all("SELECT o.id, o.hash, o.json FROM json_each(?) wanted CROSS JOIN history_objects o ON o.id = wanted.value WHERE o.project_id = ?",
    JSON.stringify(content.items.map(([, object]) => object)), project).map((object) => [object.id, object]));
  if (verify) {
    if (content.items.some(([, object]) => !objects.has(object) || sha(objects.get(object).json) !== objects.get(object).hash))
      throw new UserError("Undo abgebrochen. Prüfsumme eines Historienobjekts stimmt nicht.", 409);
    if (versionHash(content.project, content.items.map(([id, object]) => [id, objects.get(object).hash]), content.links) !== hash)
      throw new UserError("Undo abgebrochen. Prüfsumme der Version stimmt nicht.", 409);
  }
  return { ...content, items: content.items.map(([, object]) => ({ object, hash: objects.get(object).hash, state: JSON.parse(objects.get(object).json) })) };
}
export const versionContent = (db, project, version, options) => contentOf(db, project, versionRow(db, project, version), options);

/** What the history covers, and what its first version means. */
export function coverage(db, project) {
  const edge = (order) => db.get(`SELECT version, at, trigger FROM history_versions WHERE project_id = ? ORDER BY version ${order} LIMIT 1`, project);
  const first = edge("ASC"), last = edge("DESC"), { untracked } = db.get("SELECT count(*) AS untracked FROM history_versions WHERE project_id = ? AND untracked = 1", project);
  return { timeZone: timeZone(), firstVersion: first?.version ?? null, since: first?.at ?? null, latestVersion: last?.version ?? null, latestAt: last?.at ?? null,
    ...(first?.trigger === "initial" && { note: `Version ${first.version} ist der Ausgangsstand bei Beginn der Versionierung (${first.at}). Sie belegt nicht, wann ihre Inhalte entstanden sind; Änderungen davor sind nicht erfasst.` }),
    ...(untracked && { untrackedVersions: untracked, warning: "Einige Versionen enthalten Änderungen, die außerhalb der Versionierung geschrieben wurden (untracked=true)." }) };
}

/** Conditions of a WHERE clause; one without a value is left out. */
function conditions(project) {
  const parts = ["project_id = ?"], values = [project];
  return { add(sql, value) { if (value !== null && value !== undefined) { parts.push(sql); values.push(value); } }, get sql() { return parts.join(" AND "); }, values };
}
const listed = (values) => (values?.length ? JSON.stringify(values) : null);

export function listVersions(db, project, { since, until, order, ...page } = {}) {
  const where = conditions(project);
  where.add("at >= ?", parseTime(since, "since"));
  where.add("at < ?", parseTime(until, "until"));
  const { total } = db.get(`SELECT count(*) AS total FROM history_versions WHERE ${where.sql}`, ...where.values), { limit, skip } = pageOf(page, 200, 50);
  const rows = db.all(`SELECT ${META} FROM history_versions v WHERE ${where.sql} ORDER BY version ${order === "desc" ? "DESC" : "ASC"} LIMIT ? OFFSET ?`, ...where.values, limit, skip);
  return { coverage: coverage(db, project), total, versions: rows.map(describe), ...nextPage(skip + rows.length, total) };
}

function toChange(row) {
  const fields = JSON.parse(row.fields);
  return { version: row.version, at: row.at, op: row.op, ...(row.item_id !== null && { item: { id: row.item_id, kind: row.kind, title: row.title } }), ...(fields.length && { fields }),
    ...(row.detail && { detail: JSON.parse(row.detail) }), actors: JSON.parse(row.actors) };
}
export function listChanges(db, project, { since, until, fromVersion, toVersion, item, ops, kinds, actor, ...page } = {}) {
  const where = conditions(project);
  where.add("at >= ?", parseTime(since, "since"));
  where.add("at < ?", parseTime(until, "until"));
  where.add("version >= ?", fromVersion);
  where.add("version <= ?", toVersion);
  where.add("item_id = ?", item === undefined ? item : Number(item));
  where.add("op IN (SELECT value FROM json_each(?))", listed(ops));
  where.add("kind IN (SELECT value FROM json_each(?))", listed(kinds && asRecorded(kinds)));
  where.add("instr(lower(actors), lower(?)) > 0", actor || null);
  const { total } = db.get(`SELECT count(*) AS total FROM history_changes WHERE ${where.sql}`, ...where.values), { limit, skip } = pageOf(page, 200, 50);
  const rows = db.all(`SELECT * FROM history_changes WHERE ${where.sql} ORDER BY version, id LIMIT ? OFFSET ?`, ...where.values, limit, skip);
  return { coverage: coverage(db, project), total, changes: rows.map(toChange), ...nextPage(skip + rows.length, total) };
}

const withoutBody = (state) => ({ ...state, body: undefined, bodyLength: state.body.length });
/** A version as JSON; on request only a branch, some kinds, without texts, or a page of entries. */
export function snapshot(db, project, { version, within, kinds, includeBody = true, limit, offset } = {}) {
  const row = versionRow(db, project, version), content = contentOf(db, project, row);
  let items = content.items.map(({ state }) => state);
  if (within !== undefined && within !== null) {
    const below = Map.groupBy(items, (state) => state.parent), root = items.find((state) => state.id === Number(within));
    if (!root) throw missing(`Eintrag #${within} gibt es in Version ${row.version} nicht.`);
    const inside = new Set([root]);
    for (const state of inside) for (const child of below.get(state.id) ?? []) inside.add(child);
    items = items.filter((state) => inside.has(state));
  }
  if (kinds?.length) items = items.filter((state) => kinds.includes(kindOf(state)));
  const ids = new Set(items.map((state) => state.id)), total = items.length;
  const { limit: size, skip } = pageOf({ limit, offset }, limit === undefined ? Infinity : 1000, total);
  items = items.slice(skip, skip + size);
  return { format: "astwerk-snapshot", version: 1, project: { id: project, ...content.project }, snapshot: describe(row), totalItems: total, items: includeBody ? items : items.map(withoutBody),
    links: content.links.filter(([, from, to]) => ids.has(from) && ids.has(to)).map(([id, from, to, relation]) => ({ id, from, to, relation })), ...nextPage(skip + items.length, total) };
}

const excerpt = (text, max) => (text.length > max ? `${text.slice(0, max)}… [${text.length - max} weitere Zeichen]` : text);
/** Every recorded state of one entry, with the operation that led to it. */
export function itemHistory(db, project, itemId, { includeBody = true, maxText = Infinity, ...page } = {}) {
  const id = Number(itemId);
  const first = db.get("SELECT version, at, manifest FROM history_versions WHERE project_id = ? AND version = 1 AND trigger = 'initial'", project);
  const initial = first && JSON.parse(first.manifest).items.find(([item]) => item === id);
  const from = (linked) => `FROM history_changes WHERE project_id = ? AND item_id = ? AND op ${linked ? "" : "NOT "}IN ('linked','unlinked')`;
  const total = db.get(`SELECT count(*) AS n ${from(false)}`, project, id).n + (initial ? 1 : 0);
  if (!total) throw missing(`Eintrag #${id} kommt in der Versionshistorie dieses Projekts nicht vor.`);
  const { limit, skip } = pageOf(page, 100, 20), withInitial = !!initial && !skip;
  const state = (object) => {
    if (!object) return null;
    const content = JSON.parse(db.get("SELECT json FROM history_objects WHERE project_id = ? AND id = ?", project, object).json);
    if (!includeBody) return withoutBody(content);
    return content.body.length > maxText ? { ...content, body: excerpt(content.body, maxText), bodyLength: content.body.length, hint: "Vollständiger Text: history_snapshot mit version und within = diese ID" } : content;
  };
  const rows = db.all(`SELECT * ${from(false)} ORDER BY version, id LIMIT ? OFFSET ?`, project, id, limit - Number(withInitial), Math.max(0, skip - Number(!!initial)));
  const links = db.all(`SELECT * ${from(true)} ORDER BY version, id LIMIT ? OFFSET ?`, project, id, limit + 1, skip);
  return { coverage: coverage(db, project), item: id, total,
    timeline: [...(withInitial ? [{ version: first.version, at: first.at, op: "initial", note: "Stand bei Beginn der Versionierung, nicht der Zeitpunkt der Entstehung", state: state(initial[1]) }] : []),
      ...rows.map((row) => ({ ...toChange(row), item: undefined, state: state(row.after_object) }))],
    ...(links.length && { linkChanges: links.slice(0, limit).map(toChange) }), ...(links.length > limit ? { nextOffset: skip + limit } : nextPage(skip + limit, total)) };
}

const APPEARED = "in der älteren Version nicht vorhanden: neu angelegt oder wiederhergestellt (history_item zeigt, was zutrifft)";
/** What differs between two versions, entry by entry, with the values before and after. */
export function compare(db, project, { from, to, ops, maxText = 1500, ...page } = {}) {
  const rows = [from, to].map((version) => versionRow(db, project, version)), [before, after] = rows.map((row) => contentOf(db, project, row));
  const [had, has] = [before, after].map(({ items }) => new Map(items.map((item) => [item.state.id, item])));
  const objects = new Map([...before.items, ...after.items].map(({ object, state }) => [object, state]));
  const changed = [...new Set([...has.keys(), ...had.keys()])].filter((id) => had.get(id)?.hash !== has.get(id)?.hash).map((id) => {
    const pair = (item) => item && [item.hash, item.object];
    return { item: id, state: has.get(id)?.state, previous: pair(had.get(id)), current: pair(has.get(id)) };
  });
  let changes = compareVersions(before, after, changed, { named: (id) => (has.get(id) ?? had.get(id))?.state, was: (object) => objects.get(object), returned: () => false })
    .map((change) => (change.op === "created" ? { ...change, op: "added", note: APPEARED } : change.op === "deleted" ? { ...change, op: "removed" } : change));
  if (ops?.length) changes = changes.filter((change) => ops.includes(change.op));
  const { limit, skip } = pageOf(page, 200, 50), text = (state) => ({ ...state, body: excerpt(state.body, maxText) });
  return { project, from: describe(rows[0]), to: describe(rows[1]), total: changes.length, changes: changes.slice(skip, skip + limit).map((change) => {
    const { id = change.itemId, kind, title } = change.item ?? change;
    return { op: change.op, ...(id && { item: { id, kind, title } }), ...(change.fields && { fields: change.fields }),
      ...(change.op === "vision" && { detail: { from: excerpt(before.project.vision ?? "", maxText), to: excerpt(after.project.vision ?? "", maxText) } }), ...(change.detail && { detail: change.detail }), ...(change.note && { note: change.note }),
      ...(change.before && { before: text(objects.get(change.before)) }), ...(change.after && { after: text(objects.get(change.after)) }) };
  }), ...nextPage(skip + limit, changes.length) };
}

/** The whole history as one document: versions with manifests, the change index and every state once. */
export function exportHistory(db, project) {
  const all = (what, order) => db.all(`SELECT ${what} WHERE project_id = ? ORDER BY ${order}`, project);
  return { format: "astwerk-history", version: 1, exported: now(), timeZone: timeZone(), project: db.get("SELECT id, name FROM projects WHERE id = ?", project), coverage: coverage(db, project),
    note: "Ein Manifest nennt je Eintrag [Eintrags-ID, Objekt-ID]; objects enthält jeden Eintragszustand einmal. Links: [ID, von, nach, Beziehung].",
    versions: all(`${META}, v.manifest FROM history_versions v`, "version").map((row) => ({ ...describe(row), manifest: JSON.parse(row.manifest) })),
    changes: all("* FROM history_changes", "version, id").map((row) => ({ ...toChange(row), beforeObject: row.before_object, afterObject: row.after_object })),
    objects: Object.fromEntries(all("id, hash, json FROM history_objects", "id").map((row) => [row.id, { hash: `sha256:${row.hash}`, state: JSON.parse(row.json) }])) };
}
