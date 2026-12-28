// Searching and comparing the entries of a project. They stay in memory
// between two questions; each question first asks SQLite what has changed, so
// the answer is always that of the stored state.
import { UserError, conflict, missing } from "./errors.mjs";
import { links as linksOf, toItem } from "./items.mjs";
import { alpha } from "./limits.mjs";
import { project as projectOf } from "./projects.mjs";
import { identifier, text } from "./values.mjs";
import { LEVELS, comparator, findDuplicates } from "../shared/duplicates.mjs";
import { rankItems, searchTree } from "../shared/search.mjs";
import { KINDS, STATUS } from "../shared/vocabulary.mjs";

/** Projects kept per data folder. The web app holds many accounts in one process. */
const KEPT = alpha() ? 1 : 8;
const caches = new WeakMap();
// Not every column raises the revision of an entry, so the small ones are compared themselves.
const MARK = "id, item_revision, bibliography, metadata";
const markOf = (row) => [row.item_revision, row.bibliography, row.metadata].join("\0");

/** { items, tree } of a project. The entries are shared: nobody may change them. */
export function entriesOf(db, project) {
  if (!caches.has(db)) caches.set(db, new Map());
  const cache = caches.get(db), known = cache.get(project);
  const { rev, remote_key: key } = db.get("SELECT rev, remote_key FROM projects WHERE id = ?", project);
  if (known?.rev === rev && known.key === key && !db.change) return known;
  const before = known?.key === key ? known.entries : new Map(), entries = new Map(), wanted = [];
  if (!before.size) for (const row of db.all("SELECT * FROM items WHERE project_id = ? AND deleted IS NULL ORDER BY id", project)) entries.set(row.id, { mark: markOf(row), item: toItem(row) });
  else {
    for (const row of db.all(`SELECT ${MARK} FROM items WHERE project_id = ? AND deleted IS NULL ORDER BY id`, project)) {
      const mark = markOf(row), had = before.get(row.id);
      entries.set(row.id, had?.mark === mark ? had : { mark, item: null });
      if (had?.mark !== mark) wanted.push(row.id);
    }
    for (const row of db.all("SELECT * FROM items WHERE id IN (SELECT value FROM json_each(?))", JSON.stringify(wanted))) entries.get(row.id).item = toItem(row);
  }
  const items = Array.from(entries.values(), ({ item }) => item), found = { rev, key, entries, items, tree: searchTree(items, linksOf(db, project)) };
  // What a running change has not committed yet stays its own.
  if (!db.change) {
    cache.delete(project);
    cache.set(project, found);
    while (cache.size > KEPT) cache.delete(cache.keys().next().value);
  }
  return found;
}

function listOf(value, field) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 50) throw new UserError(`${field} muss eine Liste sein`);
  return value;
}
// A page can include the same long path up to a hundred times. Return at
// least one complete hit, then continue on the next page instead of cutting
// an ancestor list or multiplying a single very large path by the page size.
const PAGE_PATH_BYTES = 2 * 1024 ** 2;
function describePage(hits, includePath) {
  const results = [], sizes = new Map();
  let bytes = 0;
  for (const hit of hits) {
    const result = hit.describe({ includePath });
    for (const part of result.path ?? []) {
      if (!sizes.has(part.id)) sizes.set(part.id, Buffer.byteLength(JSON.stringify(part)) + 1);
      bytes += sizes.get(part.id);
    }
    if (results.length && bytes > PAGE_PATH_BYTES) break;
    results.push(result);
  }
  return results;
}

/** Returns { revision, total, results: [{ item, path, excerpt, … }], next_offset? }. */
export function find(db, id, options = {}) {
  const query = text(options.query ?? "", "Suche", 200).trim();
  const kinds = listOf(options.kinds, "kinds"), excludeKinds = listOf(options.excludeKinds, "excludeKinds"), statuses = listOf(options.status, "status");
  for (const kind of [...kinds, ...excludeKinds]) if (!KINDS.includes(kind)) throw new UserError(`Unbekannte Art: ${kind}`);
  for (const status of statuses) if (!STATUS.includes(status)) throw new UserError(`Unbekannter Status: ${status}`);
  const branches = name => listOf(options[name], name).map(value => identifier(value));
  const filters = { query, kinds, excludeKinds, statuses, within: branches("within"), exclude: branches("exclude"),
    titlesOnly: options.titlesOnly === true, limit: Math.max(1, Math.min(100, Number(options.limit) || 30)), offset: identifier(options.offset ?? 0, "Ungültige Position.") };
  return db.read(() => {
    const { id: project, rev } = projectOf(db, id);
    if (options.expected_revision !== undefined && options.expected_revision !== rev) throw conflict("Projekt wurde geändert. Abfrage mit neuer Revision beginnen.", rev, { project });
    const { items, tree } = entriesOf(db, project);
    for (const branch of [...filters.within, ...filters.exclude]) if (!tree.byId.has(branch)) throw missing(`Bereich #${branch} nicht gefunden`);
    const { total, results: hits } = rankItems(items, filters, tree);
    const results = describePage(hits, !options.fields?.length || options.fields.includes("path"));
    const next = filters.offset + results.length;
    return { revision: rev, total, results, ...(next < total && { next_offset: next }) };
  });
}

/** Prepared once for several entries: similarTo(id) names what may be the same. */
export function similarity(db, project) {
  return comparator(entriesOf(db, project).items, { links: linksOf(db, project) });
}
/** Entries that may be duplicates, the closest first; with `id` only those like that entry. */
export function duplicates(db, project, { id, level = "probable", limit = 20, offset = 0 } = {}) {
  if (!LEVELS.includes(level)) throw new UserError(`Unbekannte Stufe: ${level}`);
  const { items, tree } = entriesOf(db, project), links = linksOf(db, project);
  if (id === undefined) return findDuplicates(items, { links, minLevel: level, limit, offset });
  if (!tree.byId.has(Number(id))) throw missing(`Eintrag #${id} nicht gefunden`);
  const all = comparator(items, { links }).similarTo(id, { minLevel: level, limit: 500 });
  return { total: all.length, pairs: all.slice(offset, offset + limit) };
}
