// The record of what happened to a project. Every transaction that changes a
// project adds, before it commits: its log lines, a version if the content
// changed, the index of what changed, and an access event.
//
// A version names every entry's state by its hash. The newest version of a
// project stays in memory, so a save only reads the entries it touched. That
// copy is used only while the stored version, its hash and the revision still
// match; a write by another process makes it load again.
import { hash } from "node:crypto";
import { queueChanges } from "./assistant-queue.mjs";
import { UserError } from "./errors.mjs";
import { now } from "./database.mjs";

export const sha = (text) => hash("sha256", text, "hex");
const TEXTS = new Set(["title", "body", "url"]);
/** Typing saves several times a minute. Such edits of one entry's text by the person stay one version. */
const TYPING_MS = 2 * 60 * 1000;
const PERSON = "Du";

// The order of these properties is part of the stored hashes. The later ones only appear when set.
const ALWAYS = [["id"], ["parent", "parent_id"], ["kind"], ["title"], ["body"], ["status"], ["origin"], ["url"], ["file"], ["fileName", "file_name"], ["mime"], ["created", "created_at"]];
const WHEN_SET = [["position"], ["bibliography"], ["certainty"], ["successor", "successor_id"], ["metadata"]];
const FIELDS = [...ALWAYS, ...WHEN_SET].map(([name]) => name);
const DETAILED = ["title", "kind", "status", "parent", "url", "fileName", "position", "certainty", "successor"];

export function stateOf(row) {
  const state = {};
  for (const [name, column = name] of ALWAYS) state[name] = row[column];
  for (const [name, column = name] of WHEN_SET) if (row[column] !== null) state[name] = row[column];
  return state;
}
export const projectState = ({ name, vision, trashed_at }) => ({ name, trashed: !!trashed_at, ...(vision && { vision }) });
export const versionHash = (project, items, links) => `sha256:${sha(JSON.stringify({ project, items, links }))}`;
export const linkKey = ([, from, to, relation]) => `${from}>${to}:${relation}`;
const visibleLinks = (db, project) => db.all(`SELECT l.id, from_id, to_id, relation FROM links l
  JOIN items a ON a.id = from_id AND a.deleted IS NULL JOIN items b ON b.id = to_id AND b.deleted IS NULL
  WHERE l.project_id = ? ORDER BY l.id`, project).map((link) => [link.id, link.from_id, link.to_id, link.relation]);

const KEEP = 16;
const latest = new WeakMap();
const cacheOf = (db) => { if (!latest.has(db)) latest.set(db, new Map()); return latest.get(db); };

/** The newest version: { version, at, hash, rev, project, links, items: id → [hash, object] }, or null. */
export function newest(db, project) {
  const row = db.get("SELECT version, at, trigger, actors, stats, hash, rev FROM history_versions WHERE project_id = ? ORDER BY version DESC LIMIT 1", project);
  if (!row) return null;
  // An external writer can change a payload without updating a version row.
  const cached = cacheOf(db).get(project);
  const known = cached?.stamp === db.get("PRAGMA data_version").data_version ? cached.value : null;
  if (known?.version === row.version && known.hash === row.hash && known.rev === row.rev) return { ...known, ...row };
  const damaged = () => new UserError(`Historie von Projekt #${project} beschädigt. Bitte Sicherung prüfen.`, 409);
  const raw = db.get("SELECT manifest FROM history_versions WHERE project_id = ? AND version = ?", project, row.version).manifest;
  let manifest;
  try { manifest = JSON.parse(raw); } catch { throw damaged(); }
  if (!Array.isArray(manifest?.items) || !manifest.items.every(Array.isArray) || !Array.isArray(manifest.links)) throw damaged();
  const hashes = new Map(), repairs = new Map();
  // On a cache miss verify each referenced payload independently. Only the
  // stored version digest can corroborate a replacement object digest.
  for (const { id, hash, json } of db.sql.prepare(`SELECT o.id, o.hash, o.json FROM json_each(?) wanted
    CROSS JOIN history_objects o ON o.id = wanted.value WHERE o.project_id = ?`).iterate(
    JSON.stringify(manifest.items.map(([, object]) => object)), project)) {
    const actual = sha(json);
    hashes.set(id, actual);
    if (actual !== hash) repairs.set(id, actual);
  }
  const items = new Map(manifest.items.map(([id, object]) => [id, [hashes.get(object), object]]));
  if (versionHash(manifest.project, [...items].map(([id, [state]]) => [id, state]), manifest.links) !== row.hash)
    throw damaged();
  if (repairs.size && db.change) {
    for (const [id, digest] of repairs) {
      if (db.get("SELECT 1 FROM history_objects WHERE project_id = ? AND hash = ?", project, digest)) throw damaged();
      db.run("UPDATE history_objects SET hash = ? WHERE project_id = ? AND id = ?", digest, project, id);
    }
    db.run("INSERT INTO history_log(project_id,version,at,actor,summary) VALUES (?,?,?,?,?)",
      project, row.version, now(), "Astwerk", "Prüfsumme anhand der vollständigen Version wiederhergestellt");
  }
  return { ...row, project: manifest.project, links: manifest.links, items };
}

const objectState = (db, id) => JSON.parse(db.get("SELECT json FROM history_objects WHERE id = ?", id).json);

function storeState(db, project, state) {
  const json = JSON.stringify(state), digest = sha(json);
  const known = db.get("SELECT id FROM history_objects WHERE project_id = ? AND hash = ?", project, digest);
  return [digest, known?.id ?? Number(db.run("INSERT INTO history_objects(project_id, hash, json) VALUES (?,?,?)", project, digest, json).lastInsertRowid)];
}

export function fieldChanges(before, after) {
  const fields = FIELDS.filter((name) => before[name] !== after[name]);
  const detail = {};
  for (const name of DETAILED) if (fields.includes(name)) detail[name] = { from: before[name] ?? null, to: after[name] ?? null };
  if (fields.includes("body")) detail.body = { fromLength: before.body.length, toLength: after.body.length };
  return { fields, detail };
}

/**
 * What differs between two versions; `changed` lists the entries that do as
 * { item, state, previous: [hash, object], current }, by id. `named` tells
 * kind and title of an entry, `was` its earlier state, `returned` whether an
 * entry that appears existed before.
 */
export function compareVersions(before, after, changed, { named, was, returned }) {
  const changes = [], { name, trashed, vision } = after.project;
  if (!before) changes.push({ op: "project-created", detail: { name } });
  else {
    if (before.project.name !== name) changes.push({ op: "project-renamed", detail: { from: before.project.name, to: name } });
    if (before.project.trashed !== trashed) changes.push({ op: trashed ? "project-trashed" : "project-restored", detail: { name } });
  }
  if (before?.project.vision !== vision) changes.push({ op: "vision", fields: ["vision"] });
  const removed = [];
  for (const { item, state, previous, current } of changed) {
    if (!state) removed.push({ op: "deleted", item: was(previous[1]), before: previous[1] });
    else if (previous) {
      const { fields, detail } = fieldChanges(was(previous[1]), state);
      changes.push({ op: fields.includes("parent") && fields.every(field => field === "parent" || field === "position") ? "moved" : "updated", item: state, fields, detail, before: previous[1], after: current[1] });
    } else changes.push({ op: returned(item, state) ? "restored" : "created", item: state, after: current[1] });
  }
  changes.push(...removed);
  for (const change of changes) {
    const { successor } = change.item ?? {};
    if (!successor || !(change.op === "created" || change.op === "restored" || change.detail?.successor)) continue;
    change.detail = { successor: { from: null, to: successor }, ...change.detail, successorTitle: named(successor)?.title ?? null };
  }
  const linked = (op, [, from, to, relation]) => ({ op, itemId: from, kind: named(from)?.kind, title: named(from)?.title,
    detail: { from, to, toTitle: named(to)?.title ?? null, relation } });
  if (before?.links !== after.links) {
    const had = new Set((before?.links ?? []).map(linkKey)), has = new Set(after.links.map(linkKey));
    for (const link of after.links) if (!had.has(linkKey(link))) changes.push(linked("linked", link));
    for (const link of before?.links ?? []) if (!has.has(linkKey(link))) changes.push(linked("unlinked", link));
  }
  return changes;
}

const typed = (change) => change.op === "updated" && change.fields.every((name) => TEXTS.has(name));

/** Extends the last version by further typing. Returns undefined if this change is a version of its own, null if it took the last one back. */
function extend(db, project, last, changes, actors, next) {
  const [change] = changes;
  if (changes.length !== 1 || !typed(change) || actors.join() !== PERSON) return undefined;
  const start = JSON.parse(last.stats).typingSince ?? last.at;
  const elapsed = Date.parse(next.at) - Date.parse(start);
  const body = change.detail?.body;
  if (body && body.fromLength - body.toLength >= 50 && body.toLength <= body.fromLength / 2) return undefined;
  if (last.trigger !== "change" || JSON.parse(last.actors).join() !== PERSON || Object.hasOwn(JSON.parse(last.stats), "legacySummary") || elapsed < 0 || elapsed >= TYPING_MS) return undefined;
  if (db.get(`SELECT 1 FROM history_events WHERE project_id = ? AND version = ? AND (json_extract(data,'$.channel') = 'mcp'
    OR json_extract(data,'$.journal') IS NOT NULL OR json_extract(data,'$.outcomeNote') IS NOT NULL) LIMIT 1`, project, last.version)) return undefined;
  const rows = db.all("SELECT * FROM history_changes WHERE project_id = ? AND version = ? LIMIT 2", project, last.version);
  if (rows.length !== 1 || rows[0].item_id !== change.item.id || !typed({ op: rows[0].op, fields: JSON.parse(rows[0].fields) })) return undefined;
  const [row] = rows;
  const earlier = db.get("SELECT hash FROM history_versions WHERE project_id = ? AND version = ?", project, last.version - 1);
  let version = last.version;
  if (earlier?.hash === next.hash) {
    for (const table of ["history_events", "history_log"]) db.run(`UPDATE ${table} SET version = NULL WHERE project_id = ? AND version = ?`, project, version);
    db.run("DELETE FROM history_versions WHERE project_id = ? AND version = ?", project, version);
    version = null;
  } else {
    const { fields, detail } = fieldChanges(objectState(db, row.before_object), change.item);
    next.stats = JSON.stringify({ ...JSON.parse(next.stats), typingSince: start });
    db.run("UPDATE history_versions SET at = ?, hash = ?, manifest = ?, stats = ? WHERE project_id = ? AND version = ?", next.at, next.hash, next.manifest, next.stats, project, version);
    db.run("UPDATE history_changes SET at = ?, title = ?, fields = ?, detail = ?, after_object = ? WHERE id = ?",
      next.at, change.item.title, JSON.stringify(fields), JSON.stringify(detail), change.after, row.id);
  }
  // The text in between is kept only if something else refers to it. A version holds a state either through
  // one of its changes or because the first version began with it, so no other manifest has to be searched.
  const between = row.after_object;
  db.run(`DELETE FROM history_objects WHERE id = ?1 AND project_id = ?2
    AND NOT EXISTS (SELECT 1 FROM history_changes WHERE project_id = ?2 AND item_id = ?3 AND (before_object = ?1 OR after_object = ?1))
    AND NOT EXISTS (SELECT 1 FROM history_versions WHERE project_id = ?2 AND version = 1 AND trigger = 'initial' AND instr(manifest, ?4) > 0)`,
  between, project, change.item.id, `,${between}]`);
  return version;
}

function recordProject(db, id, info, started) {
  const row = db.get("SELECT name, vision, trashed_at, rev FROM projects WHERE id = ?", id);
  if (!row) return null; // deleted for good in this transaction
  const before = newest(db, id);
  // Written without the timeline (another program, an older version): every entry may differ.
  const untracked = !!before && before.rev !== null && before.rev + info.touches !== row.rev;
  const touched = before && !untracked ? db.touched(id)
    : [0, ...new Set([...before?.items.keys() ?? [], ...db.all("SELECT id FROM items WHERE project_id = ? AND deleted IS NULL", id).map((item) => item.id)])];
  const changed = [];
  let relinked = touched.includes(0);
  for (const item of touched.sort((a, b) => a - b)) {
    if (!item) continue;
    const live = db.get("SELECT * FROM items WHERE id = ? AND project_id = ? AND deleted IS NULL", item, id);
    const previous = before?.items.get(item), state = live && stateOf(live);
    if (!state !== !previous) relinked = true;
    if (!state && !previous) continue;
    const current = state && storeState(db, id, state);
    if (current?.[0] !== previous?.[0]) changed.push({ item, state, previous, current });
  }
  const items = new Map(before?.items);
  for (const { item, current } of changed) if (current) items.set(item, current); else items.delete(item);
  // Restored entries return between the others; the hash covers entries in the order of their ids.
  const ordered = changed.some(({ previous, state }) => state && !previous) ? new Map([...items].sort((a, b) => a[0] - b[0])) : items;
  const links = relinked ? visibleLinks(db, id) : before.links;
  const project = projectState(row);
  const next = { at: now(), project, links, items: ordered,
    hash: versionHash(project, Array.from(ordered, ([item, [state]]) => [item, state]), links) };
  let version = null;
  info.changes = [];
  if (before?.hash !== next.hash) {
    const changes = info.changes = compareVersions(before, next, changed, {
      named: (item) => db.get("SELECT kind, title FROM items WHERE id = ?", item),
      was: (object) => objectState(db, object),
      returned: (item, state) => state.created < started || !!db.get("SELECT 1 FROM history_changes WHERE project_id = ? AND item_id = ? AND op IN ('created','restored') LIMIT 1", id, item),
    });
    const actors = [...info.actors];
    next.manifest = JSON.stringify({ project, items: Array.from(ordered, ([item, [, object]]) => [item, object]), links });
    next.stats = JSON.stringify({ items: ordered.size, links: links.length, changes: changes.length });
    version = before && !info.changeSet ? extend(db, id, before, changes, actors, next) : undefined;
    if (version === undefined) {
      version = (before?.version ?? 0) + 1;
      db.run("INSERT INTO history_versions(project_id, version, at, trigger, actors, hash, manifest, stats, untracked, rev) VALUES (?,?,?,'change',?,?,?,?,?,?)",
        id, version, next.at, JSON.stringify(actors), next.hash, next.manifest, next.stats, Number(untracked), row.rev);
      for (const change of changes) {
        db.run(`INSERT INTO history_changes(project_id, version, at, actors, op, item_id, kind, title, fields, detail, before_object, after_object)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, id, version, next.at, JSON.stringify(actors), change.op, change.item?.id ?? change.itemId ?? null, change.item?.kind ?? change.kind ?? null,
        change.item?.title ?? change.title ?? null, JSON.stringify(change.fields ?? []), change.detail ? JSON.stringify(change.detail) : null, change.before ?? null, change.after ?? null);
      }
    }
  }
  for (const line of info.lines) db.run("INSERT INTO history_log(project_id, version, item_id, at, actor, summary) VALUES (?,?,?,?,?,?)", id, version, line.item, line.at, line.actor, line.summary);
  const current = db.get("SELECT max(version) AS n FROM history_versions WHERE project_id = ?", id).n;
  db.run("UPDATE history_versions SET rev = ? WHERE project_id = ? AND version = ?", row.rev, id, current);
  // An edit taken back to the state before has no version to name.
  info.version = info.changes.length ? version : current;
  return { version: current, rev: row.rev, hash: next.hash, project, links, items: ordered };
}

// Only short, plain notes are kept: never an address, a key or anything that could be one.
const SENSITIVE = /https?:|@|bearer|password|passwort|secret|token|api[_ -]?key|(?:sk|ghp|github_pat|xox[baprs])[-_]|[\w-]{32,}|[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/iu;
export function safe(value) {
  if (typeof value !== "string" || value.length > 200 || !value.isWellFormed() || SENSITIVE.test(value.normalize("NFKC"))) return null;
  return value.replace(/\s+/g, " ").trim() || null;
}
/** Calls about several projects or none in particular: a stated purpose cannot be filed under one of them. */
export const DIRECTORY = ["list_projects", "resources/list", "get_workspace_layout", "organize_workspace"];

/** One access event per project a transaction changed or an AI application's call read. */
export function recordEvents(db, projects, audit, failure = null) {
  if (audit?.silent && !projects.size && !failure) return;
  const ids = new Set([...projects.keys(), ...(audit?.targets.keys() ?? [])]);
  for (const id of ids) {
    const row = db.get("SELECT rev, remote_key FROM projects WHERE id = ?", id);
    if (!row) continue; // deleted for good, with its record
    if (audit?.keys.has(id) && audit.keys.get(id) !== row.remote_key) {
      if (failure) continue;
      throw new UserError("Projekt wurde ersetzt.", 409);
    }
    const info = projects.get(id), changes = info?.changes ?? [];
    const items = new Set(audit?.targets.get(id));
    for (const { item } of info?.lines ?? []) if (item) items.add(item);
    for (const { item, itemId, op, detail } of changes)
      for (const each of [item?.id, detail?.successor?.from, item?.successor, itemId, op.endsWith("linked") && detail.to]) if (each) items.add(each);
    const noted = !failure && ids.size === 1 && !DIRECTORY.includes(audit?.operation);
    const kept = failure ? {} : { outcomeNote: audit?.outcomeNote, review: audit?.review, journal: audit?.journal };
    const event = db.run("INSERT INTO history_events(project_id, at, operation, outcome, version, revision, changed, data) VALUES (?,?,?,?,?,?,?,?)",
      id, now(), audit?.operation ?? "board", failure ? "error" : audit?.preview ? "preview" : "ok",
      info ? info.version : db.get("SELECT max(version) AS n FROM history_versions WHERE project_id = ?", id).n, row.rev,
      Number(!!(info || kept.outcomeNote || kept.journal)), JSON.stringify({
        ...kept, actor: audit ? audit.actor : safe([...info.actors].join(", ")), client: audit?.client ?? null, model: audit?.model ?? null,
        identity: audit?.identity, instance: audit?.instance, work: audit?.work, channel: audit?.channel ?? "board",
        purpose: (noted && audit?.purpose) || null, reason: (noted && audit?.reason) || null, view: audit?.view ?? null,
        requestedVersions: failure ? [] : audit?.versions ?? [], errorStatus: failure ? (failure instanceof UserError ? failure.status : 500) : null,
        contentChanged: changes.length > 0, changeCount: changes.length, changes: changes.slice(0, 12).map(eventChange),
        items: [...items].slice(0, 100), itemCount: items.size,
      })).lastInsertRowid;
    if (kept.outcomeNote) audit.outcomeId = event;
    for (const item of items) db.run("INSERT INTO history_targets VALUES (?,?)", event, item);
  }
}
const eventChange = ({ op, item, itemId, kind, detail, fields }) => ({
  op, item: item?.id ?? itemId ?? null, kind: item?.kind ?? kind ?? null,
  ...(item && { parent: item.parent, statusAtEvent: item.status, fileName: item.fileName }),
  ...(item?.certainty && { certaintyAtEvent: item.certainty }), ...(item?.successor && { successorAtEvent: item.successor }),
  ...(detail?.certainty && { certainty: detail.certainty }), ...(detail?.successor && { successor: detail.successor }),
  ...(detail?.relation && { link: detail }), fields: fields ?? [], ...(detail?.status && { status: detail.status }),
});

/** Before the commit: the versions, log lines and events of a change. */
export function record(db, change) {
  change.newest = new Map();
  if (change.projects.size) change.stamp = db.get("PRAGMA data_version").data_version;
  for (const [id, info] of change.projects) {
    change.newest.set(id, recordProject(db, id, info, change.started));
    queueChanges(db, id, info);
  }
  recordEvents(db, change.projects, change.audit);
  change.audit?.afterRecord?.();
}

/** After the commit: the next save starts from the versions just written. */
export function remember(db, { newest: versions, stamp }) {
  const cache = cacheOf(db);
  for (const [id, version] of versions) {
    cache.delete(id);
    if (version) cache.set(id, { stamp, value: version });
  }
  while (cache.size > KEEP) cache.delete(cache.keys().next().value);
}

export const logLines = (db, project, { limit = 200, offset = 0 } = {}) =>
  db.all("SELECT id, item_id AS item, at, actor, summary FROM history_log WHERE project_id = ? ORDER BY id DESC LIMIT ? OFFSET ?", project, limit, offset);

/** Checks every stored state and version of a project; returns the problems found. */
export function verify(db, project) {
  const problems = [];
  const hashes = new Map();
  for (const { id, hash: digest, json } of db.all("SELECT id, hash, json FROM history_objects WHERE project_id = ?", project)) {
    hashes.set(id, digest);
    if (sha(json) !== digest) problems.push(`Objekt ${id}: Prüfsumme stimmt nicht`);
  }
  let index = 0;
  for (const row of db.all("SELECT version, manifest, hash FROM history_versions WHERE project_id = ? ORDER BY version", project)) {
    if (row.version !== ++index) problems.push(`Version ${row.version}: Lücke in der Nummerierung`);
    let manifest;
    try { manifest = JSON.parse(row.manifest); } catch { /* reported below */ }
    if (!Array.isArray(manifest?.items) || !manifest.items.every(Array.isArray) || !Array.isArray(manifest.links)) {
      problems.push(`Version ${row.version}: Manifest beschädigt`);
      continue;
    }
    const { project: state, items, links } = manifest;
    if (items.some(([, object]) => !hashes.has(object))) problems.push(`Version ${row.version}: Objekte fehlen`);
    else if (versionHash(state, items.map(([id, object]) => [id, hashes.get(object)]), links) !== row.hash) problems.push(`Version ${row.version}: Prüfsumme stimmt nicht`);
  }
  return problems;
}
