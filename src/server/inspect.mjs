// The views of a whole project an AI application reads in pages.
import { sourceEntries, toCsl } from "./bibliography.mjs";
import { toBibtex } from "./bibtex.mjs";
import { missingDescription } from "../shared/descriptions.mjs";
import { descriptionQuestion } from "./descriptions.mjs";
import { deletedEntries } from "./changes.mjs";
import { conflict, missing } from "./errors.mjs";
import { exportProject } from "./exchange.mjs";
import { exportHistory } from "./history.mjs";
import { items as itemsOf, links as linksOf, placesOf } from "./items.mjs";
import { checkHistoryExport } from "./limits.mjs";
import { proposalText } from "./outline-proposals.mjs";
import { project as projectOf, scratchpad } from "./projects.mjs";
import { outline, outlineText } from "./structure.mjs";
import { listTemporary } from "./temporary.mjs";
import { logLines, sha } from "./timeline.mjs";
import { folderNames, liveTodos } from "./todos.mjs";
import { entriesAt } from "../shared/task-topics.mjs";

export const sliceText = (text, start, end) => text.slice(start, end);
const without = (key) => (entry) => { const { [key]: _, ...rest } = entry; return rest; };
/** Texts of one page share a budget, so that the answer stays readable for a model. */
function withTexts(entries, { body_limit: limit = 30_000, body_offset: offset = 0 }, slice) {
  const budget = Math.min(limit, Math.floor(100_000 / Math.max(1, entries.length)));
  return entries.map((entry) => {
    const end = offset + budget;
    return { ...entry, body: slice(entry.body, offset, end), body_offset: offset, next_body_offset: end < entry.body.length ? end : null };
  });
}

function structure({ db, id, a: { within, view }, project, checkKnown, track }) {
  const all = outline(db, id);
  checkKnown(all.nodes);
  const { text, shown } = outlineText(all, { name: project.name, revision: project.rev, folders: folderNames(liveTodos(db, id)), within, check: view === "structure_check" });
  track(id, shown);
  return [text, ...(view === "structure_check" ? proposalText(db, id) : [])].join("\n\n");
}
/** Each gets { db, id, a, page, chosen } and returns what follows the revision, or a text for the reader. */
const VIEWS = {
  structure, structure_check: structure,
  todos({ db, id, page, chosen, topicsOf }) {
    const { folders, assignments } = liveTodos(db, id), { items, ...rest } = page(chosen().filter(({ kind }) => kind === "task"));
    return { folders, ...rest, items: items.map((task) => ({ id: task.id, title: task.title, status: task.status, item_revision: task.item_revision, topics: topicsOf(task), folders: assignments[task.id] ?? [] })) };
  },
  descriptions({ page, chosen }) {
    const { items, ...rest } = page(chosen().filter(missingDescription), 100, 20);
    return { ...rest, items: items.map(entry => {
      const { id, item_revision, title, parent, kind, fileName, mime } = entry;
      return { id, item_revision, title, parent, kind, fileName, mime, question: descriptionQuestion(entry) };
    }) };
  },
  scratchpad: ({ db, id }) => scratchpad(db, id),
  trash: ({ db, id, page }) => page(deletedEntries(db, id)),
  history({ db, id, a: { offset = 0, limit = 50 } }) {
    const { total } = db.get("SELECT count(*) AS total FROM history_log WHERE project_id = ?", id), items = logLines(db, id, { limit, offset }), end = offset + items.length;
    return { items, total, next_offset: end < total ? end : null };
  },
  temporary({ temporary: { revision, items, now, timeZone, workspaces }, a, page, inside, slice }) {
    if (a.within !== undefined) {
      workspaces = workspaces.filter(space => inside(space.topic));
      const ids = new Set(workspaces.map(space => space.id));
      items = items.filter(item => ids.has(item.workspace));
    }
    const { items: shown, ...rest } = page(a.ids ? items.filter((entry) => a.ids.includes(entry.id)) : items, 25);
    return { now, timeZone, workspace_revision: revision, workspaces, ...rest, items: withTexts(shown, a, slice) };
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
  tree({ db, id, a, page, chosen, project, assigned }) {
    const { folders } = liveTodos(db, id), { items, ...rest } = page(chosen());
    // Whoever adds tasks next has to know where they go.
    return { project, ...(folders.length && !a.offset && { folders }), ...rest, items: items.map(without("body")).map(assigned) };
  },
  entries({ a, page, chosen, assigned, slice }) { const { items, ...rest } = page(chosen(), 25, 25); return { ...rest, items: withTexts(items, a, slice).map(assigned) }; },
};
function inParts({ a: { export_chars: size, offset }, project, slice }, data) {
  if (size === undefined && offset === undefined) return { export: data };
  // Every part has to come from the same text, so the time of the export is that of the project.
  const json = JSON.stringify({ ...data, exported: project.updated }), start = offset ?? 0, end = start + (size ?? 100_000);
  return { chunk: slice(json, start, end), next_offset: end < json.length ? end : null };
}

export function inspectProject({ db, track, writes = true, sliceText: slice = sliceText }, id, a) {
  const project = projectOf(db, id);
  if (!writes || project.archived) project.aiAccess = "read";
  const temporary = a.view === "temporary" && listTemporary(db, id, a.workspace);
  // Expiry changes the visible page even before the next sweep bumps temp_rev.
  const rev = temporary ? parseInt(sha(JSON.stringify([temporary.revision, a.within && project.rev, temporary.items.map(({ id }) => id)])).slice(0, 12), 16) : project.rev;
  if (a.expected_revision !== undefined && a.expected_revision !== rev) throw conflict("Projekt wurde geändert. Abfrage mit neuer Revision beginnen.", rev, { project: id });
  const page = (rows, most = 200, usual = 50) => {
    const start = a.offset ?? 0, items = rows.slice(start, start + Math.min(a.limit ?? usual, most)), end = start + items.length;
    return { items, total: rows.length, next_offset: end < rows.length ? end : null };
  };
  const { byId, below, topics } = a.within !== undefined || ["todos", "tree", "entries"].includes(a.view) ? placesOf(db, id) : {};
  const branch = a.within === undefined ? null : entriesAt([a.within], topics, below), inside = (entry) => !branch || branch.has(entry);
  const topicsOf = ({ id: task }) => Array.from(topics.get(task) ?? [], (topic) => ({ id: topic, title: byId.get(topic).title }));
  /** Where a task hangs besides its place in the tree, or its reader would take it for one without a topic. */
  const assigned = (entry) => { const others = topicsOf(entry).filter((topic) => topic.id !== entry.parent); return others.length ? { ...entry, topics: others } : entry; };
  const checkKnown = (known) => { for (const entry of [...(a.view === "sources" ? [] : a.ids ?? []), ...(branch ? [a.within] : [])]) if (!known.has(entry)) throw missing(`Eintrag #${entry} nicht gefunden`); };
  const chosen = () => {
    const items = itemsOf(db, id), ids = a.ids && new Set(a.ids);
    checkKnown(new Set(items.map((entry) => entry.id)));
    return items.filter((entry) => inside(entry.id) && (!ids || ids.has(entry.id)));
  };
  if (a.view === "sources") checkKnown(new Set(itemsOf(db, id).map((entry) => entry.id)));
  if (temporary && a.within !== undefined && !db.get("SELECT 1 FROM items WHERE project_id = ? AND id = ? AND deleted IS NULL", id, a.within)) throw missing(`Eintrag #${a.within} nicht gefunden`);
  const result = VIEWS[a.view]({ db, id, a, page, inside, chosen, checkKnown, topicsOf, assigned, project, track, temporary, slice });
  return typeof result === "string" ? result : { revision: rev, ...result };
}
