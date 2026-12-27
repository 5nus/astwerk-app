// The views of a whole project an AI application reads in pages.
import { sourceEntries, toCsl } from "./bibliography.mjs";
import { toBibtex } from "./bibtex.mjs";
import { deletedEntries } from "./changes.mjs";
import { conflict, missing } from "./errors.mjs";
import { exportProject } from "./exchange.mjs";
import { exportHistory } from "./history.mjs";
import { descendants, items as itemsOf, links as linksOf } from "./items.mjs";
import { checkHistoryExport } from "./limits.mjs";
import { project as projectOf, scratchpad } from "./projects.mjs";
import { listTemporary } from "./temporary.mjs";
import { logLines, sha } from "./timeline.mjs";
import { liveTodos } from "./todos.mjs";

const without = (key) => (entry) => { const { [key]: _, ...rest } = entry; return rest; };
/** Texts of one page share a budget, so that the answer stays readable for a model. */
function withTexts(entries, { body_limit: limit = 30_000, body_offset: offset = 0 }) {
  const budget = Math.min(limit, Math.floor(100_000 / Math.max(1, entries.length)));
  return entries.map((entry) => {
    const end = offset + budget;
    return { ...entry, body: entry.body.slice(offset, end), body_offset: offset, next_body_offset: end < entry.body.length ? end : null };
  });
}

/** Each gets { db, id, a, page, chosen } and returns what follows the revision. */
const VIEWS = {
  todos({ db, id, page }) {
    const { folders, assignments } = liveTodos(db, id);
    return { folders, ...page(itemsOf(db, id).filter(({ kind }) => kind === "task").map(({ id: task, title, status, item_revision }) => ({ id: task, title, status, item_revision, folders: assignments[task] ?? [] }))) };
  },
  scratchpad: ({ db, id }) => scratchpad(db, id),
  trash: ({ db, id, page }) => page(deletedEntries(db, id)),
  history({ db, id, a: { offset = 0, limit = 50 } }) {
    const { total } = db.get("SELECT count(*) AS total FROM history_log WHERE project_id = ?", id), items = logLines(db, id, { limit, offset }), end = offset + items.length;
    return { items, total, next_offset: end < total ? end : null };
  },
  temporary({ temporary: { items, now, timeZone }, a, page }) {
    const { items: shown, ...rest } = page(a.ids ? items.filter((entry) => a.ids.includes(entry.id)) : items, 25);
    return { now, timeZone, ...rest, items: withTexts(shown, a) };
  },
  sources({ db, id, a: { ids, offset = 0, format }, page, inside, track }) {
    const found = sourceEntries(itemsOf(db, id)).filter((entry) => inside(entry.id) && (!ids || ids.includes(entry.id))), { items, ...rest } = page(found), end = offset + items.length;
    track(id, items.map((entry) => entry.id));
    // Keys must not repeat across the pages of one list, so the earlier pages count too.
    if (format === "bibtex") return { bibtex: toBibtex(found.slice(0, end), offset), ...rest };
    if (format === "csljson") return { records: toCsl(found.slice(0, end)).slice(offset), ...rest };
    const supports = Map.groupBy(linksOf(db, id).filter(({ relation }) => relation === "supports"), ({ from }) => from);
    return { ...rest, items: items.map(without("body")).map((entry) => ({ ...entry, supports: (supports.get(entry.id) ?? []).map(({ to }) => to) })) };
  },
  export: (view) => inParts(view, exportProject(view.db, view.id, { json: true })),
  history_export(view) { checkHistoryExport(view.db, view.id); return inParts(view, exportHistory(view.db, view.id)); },
  links({ db, id, page, chosen }) { const ends = new Set(chosen().map((entry) => entry.id)); return page(linksOf(db, id).filter(({ from, to }) => ends.has(from) || ends.has(to))); },
  tree: ({ page, chosen, project }) => ({ project, ...page(chosen().map(without("body"))) }),
  entries({ a, page, chosen }) { const { items, ...rest } = page(chosen(), 25, 25); return { ...rest, items: withTexts(items, a) }; },
};
function inParts({ a: { export_chars: size, offset }, project }, data) {
  if (size === undefined && offset === undefined) return { export: data };
  // Every part has to come from the same text, so the time of the export is that of the project.
  const json = JSON.stringify({ ...data, exported: project.updated }), start = offset ?? 0, end = start + (size ?? 100_000);
  return { chunk: json.slice(start, end), next_offset: end < json.length ? end : null };
}

export function inspectProject({ db, track, writes = true }, id, a) {
  const project = projectOf(db, id);
  if (!writes || project.archived) project.aiAccess = "read";
  const temporary = a.view === "temporary" && listTemporary(db, id);
  // Expiry changes the visible page even before the next sweep bumps temp_rev.
  const rev = temporary ? parseInt(sha(JSON.stringify([temporary.revision, temporary.items.map(({ id }) => id)])).slice(0, 12), 16) : project.rev;
  if (a.expected_revision !== undefined && a.expected_revision !== rev) throw conflict("Projekt wurde geändert. Abfrage mit neuer Revision beginnen.", rev, { project: id });
  const page = (rows, most = 200, usual = 50) => {
    const start = a.offset ?? 0, items = rows.slice(start, start + Math.min(a.limit ?? usual, most)), end = start + items.length;
    return { items, total: rows.length, next_offset: end < rows.length ? end : null };
  };
  const branch = a.within === undefined ? null : new Set([a.within, ...descendants(db, a.within)]), inside = (entry) => !branch || branch.has(entry);
  const checkKnown = (known) => { for (const entry of [...(a.view === "sources" ? [] : a.ids ?? []), ...(branch ? [a.within] : [])]) if (!known.has(entry)) throw missing(`Eintrag #${entry} nicht gefunden`); };
  const chosen = () => {
    const items = itemsOf(db, id), ids = a.ids && new Set(a.ids);
    checkKnown(new Set(items.map((entry) => entry.id)));
    return items.filter((entry) => inside(entry.id) && (!ids || ids.has(entry.id)));
  };
  if (a.view === "sources") checkKnown(new Set(itemsOf(db, id).map((entry) => entry.id)));
  return { revision: rev, ...VIEWS[a.view]({ db, id, a, page, inside, chosen, project, track, temporary }) };
}
