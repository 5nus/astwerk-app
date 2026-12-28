// The open project: its entries and what follows from them, where the person is
// in it, and how entries change. Every view reads the same state from here.
import { branches } from "../../shared/tree.mjs";
import { byPosition } from "../../shared/vocabulary.mjs";
import { api, createOnce, setGeneration } from "./api.js";
import { integrations, publicView, scoped, stored } from "./config.js";
import { $, html } from "./dom.js";
import { t, tn } from "./i18n.js";
import { kindLabel } from "./labels.js";
import { byName } from "./text.js";
import { guard, toast } from "./ui.js";

/**
 * view     tree | dashboard | control | contents | compose | learn | topic, or a page: settings | integrations | trash | archive
 * focus    the topic the map stands on, lastFocus the one it returns to; cursor the entry marked there
 * topic    the topic of the views that show one branch; topicHome the tab the topic belongs to
 * section  the part of the control center
 * open     the entry in the editor; trashing, restoring: polling waits for these steps
 */
export const S = { projects: [], archive: [], trash: [], data: null, temporary: null, view: "tree", dashboardVisit: 0, focus: null, lastFocus: null, cursor: null, topic: null, topicHome: "tree", section: null, open: null, trashing: null, restoring: false };
/** What a [data-act] button does; it gets the button. Every part of the app adds its own. */
export const ACTIONS = {};
let show = () => {};
export const onRender = (run) => { show = run; };
/** Without a hint everything can have changed. "board" is a camera move, "editor" a change of sheet. */
export const render = (change) => show(change);

/** Very long lists are drawn in steps: thousands of rows at once only make the page heavy. */
const STEP = 200, drawn = new Map();
export function paged(key, list, row) {
  const limit = drawn.get(key) ?? STEP, rest = list.length - limit;
  return html`${list.slice(0, limit).map(row)}${rest > 0 && html`<button type="button" class="btn small list-more" data-act="list-more" data-key="${key}">${t("Show more ({rest} remaining)", { rest })}</button>`}`;
}
ACTIONS["list-more"] = ({ dataset: { key } }) => {
  drawn.set(key, (drawn.get(key) ?? STEP) + STEP);
  render();
  $(`.list-more[data-key="${key}"]`)?.focus({ preventScroll: true });
};

// ── Entries ─────────────────────────────────────────────────

/** Calm, distinct hues for the main topics, in order. */
const HUES = [262, 192, 150, 34, 334, 214, 88, 12, 292, 172];
let index = { byId: new Map(), below: new Map(), place: new Map(), hue: new Map() };

export const isTopic = (entry) => entry?.kind === "topic";
/** Written entries show recent work first until somebody orders them. */
const inOrder = (a, b) => (!isTopic(a) && !isTopic(b) && a.position == null && b.position == null ? b.updated.localeCompare(a.updated) || a.id - b.id : byPosition(a, b));

function reindex() {
  setGeneration(S.data.generation);
  const { items } = S.data, byId = new Map(items.map((entry) => [entry.id, entry]));
  const below = Map.groupBy(items, ({ parent }) => (byId.has(parent) ? parent : null)), place = new Map();
  for (const list of below.values()) list.sort(inOrder);
  const order = [];
  for (const { entry, parent, depth } of branches(below)) {
    place.set(entry.id, { depth, top: place.get(parent)?.top ?? entry.id, inside: 0 });
    order.push(entry);
  }
  for (const entry of order.reverse()) {
    const parent = place.get(entry.parent);
    if (parent) parent.inside += place.get(entry.id).inside + Number(!isTopic(entry));
  }
  // Colours follow the order of creation: a family keeps its colour when the families are sorted.
  const hue = new Map((below.get(null) ?? []).filter(isTopic).sort((a, b) => a.id - b.id).map(({ id }, k) => [id, HUES[k % HUES.length]]));
  index = { byId, below, place, hue };
  if (!byId.has(S.cursor)) S.cursor = null;
  if (!byId.has(S.open)) S.open = null;
}

export const item = (id) => index.byId.get(Number(id));
export const kids = (id) => index.below.get(id ?? null) ?? [];
export const topicsIn = (id) => kids(id).filter(isTopic);
export const contentsOf = (id) => kids(id).filter((entry) => !isTopic(entry));
export const families = () => topicsIn(null);
export const depthOf = (id) => index.place.get(Number(id))?.depth ?? 0;
export const familyOf = (id) => index.place.get(Number(id))?.top;
export const hueOf = (id) => index.hue.get(familyOf(id)) ?? HUES[0];
/** The entry with everything above it, from the outside in. */
export function trail(id) {
  const path = [];
  for (let entry = item(id); entry && path.length < index.byId.size; entry = item(entry.parent)) path.push(entry);
  return path.reverse();
}
/** Everything below a topic, or the whole project. */
export function subtree(id, found = []) {
  for (const { entry } of branches(index.below, id ?? null)) found.push(entry);
  return found;
}
/** How many entries, topics aside, lie below a topic. */
export const entriesIn = (id) => index.place.get(Number(id))?.inside ?? 0;

/** Compact labels for selectors and lists only. Keep the end of long paths
 * and identify the destination even when the visible titles all match. */
export function pathLabel(id, lookup = item, title = entry => entry.title) {
  const names = [];
  for (let entry = lookup(id); entry; entry = lookup(entry.parent)) {
    if (names.length === 10) { names.push(`… #${id}`); break; }
    names.push(title(entry));
  }
  return names.reverse();
}
export const pathOf = id => pathLabel(id).join(" › ");

export const isImage = ({ file, mime }) => !!file && /^image\//.test(mime ?? "");
export const isPdf = ({ file, mime }) => !!file && mime === "application/pdf";
const DOCUMENTS = { "wordprocessingml.document": "docx", "presentationml.presentation": "pptx", "spreadsheetml.sheet": "xlsx" };
/** How the file of an entry is shown inside Astwerk: pdf, image, docx, pptx, xlsx or table, else null. */
export function viewerKind(entry) {
  const mime = entry?.file ? entry.mime ?? "" : "";
  if (/^image\/(png|jpeg|webp|gif|avif|bmp)$/.test(mime)) return "image";
  return { "application/pdf": "pdf", "text/csv": "table", "text/tab-separated-values": "table" }[mime] ?? DOCUMENTS[/^application\/vnd\.openxmlformats-officedocument\.(.+)$/.exec(mime)?.[1]] ?? null;
}
/** What people recognise an entry by: an image, a PDF, a link, a note … */
export const kindIcon = (entry) => (isImage(entry) ? "image" : isPdf(entry) ? "pdf" : entry.file && entry.kind !== "document" ? "file" : entry.kind);
export const kindName = (entry) => ({ image: t("Image"), pdf: t("PDF"), file: t("File") })[kindIcon(entry)] ?? kindLabel(entry.kind);
/** Topics are the structure, tasks the to-do list, links and files the sources, everything written the notes. */
export const area = (entry) => (isTopic(entry) ? "structure" : entry.kind === "task" ? "todo" : entry.kind === "source" || entry.file ? "sources" : "notes");
export const entryLine = (n) => tn(n, "{n} Entry", "{n} Entries", { n });

/** All topics with their path, in alphabetical order: [{ id, path }]. */
export function topicPaths(items = S.data.items) {
  const byId = items === S.data?.items ? index.byId : new Map(items.map(entry => [entry.id, entry]));
  const topics = items.filter(isTopic).map(({ id }) => ({ id, path: pathLabel(id, key => byId.get(key)).join(" › ") }));
  for (const group of Map.groupBy(topics, topic => topic.path).values())
    if (group.length > 1) for (const topic of group) topic.path += ` · #${topic.id}`;
  return topics.sort((a, b) => byName(a.path, b.path));
}
/** The places an entry can go, as options of a select. `selected`: "auto", null for the project level, or a topic. */
export const topicOptions = (selected) => html`<option value="auto" ${selected === "auto" && "selected"}>${t("Automatic filing")}</option><option value="" ${selected === null && "selected"}>${t("Project level")}</option>
  ${topicPaths().map(({ id, path }) => html`<option value="${id}" ${id === selected && "selected"}>${path}</option>`)}`;

// ── Places ──────────────────────────────────────────────────
//   #/p/<project>[/tree[/<topic>]]                      the whiteboard
//   #/p/<project>/dashboard | topic/<topic> | control[/<section>]
//   #/p/<project>/contents | compose | learn[/<topic>]  the project or one branch
//   #/settings | integrations | trash | archive         pages without a project

const PAGE = /^#\/(settings|integrations|trash|archive)/, PLACE = /^#\/p\/(\d+)(?:\/(tree|topic|dashboard|control|contents|compose|learn))?(?:\/(\d+|[a-z]+))?/;
/** Views of the whole project or of one topic with everything below it. */
export const SCOPED = ["contents", "compose", "learn"];
export const inDashboardTopic = () => S.view === "topic" && S.topicHome === "dashboard";

export function route(hash = location.hash) {
  const page = PAGE.exec(hash)?.[1];
  if (page && !publicView) return { page: page === "integrations" && !integrations ? "settings" : page };
  const [, project, view = "tree", rest] = PLACE.exec(hash) ?? [];
  if (publicView && ["learn", "compose"].includes(view)) return { project: 1, view: "tree", id: null, section: null };
  const id = /^\d+$/.test(rest ?? "") && !["dashboard", "control"].includes(view) ? Number(rest) : null;
  return { project: project ? Number(project) : null, view, id, section: view === "control" && /^[a-z]+$/.test(rest ?? "") ? rest : null };
}
export function hashFor(view, id, project) {
  if (PAGE.test(`#/${view}`)) return `#/${view}`;
  if (!project) return "#/";
  return `#/p/${project}/${view}${id && view !== "dashboard" ? `/${id}` : ""}`;
}

/** Goes to a view, at a topic or a section. Inside the open project nothing is fetched. */
export function go(view = S.view, id = null, project = S.data?.project.id ?? null, replace = false) {
  const hash = hashFor(view, id, project);
  const sameProject = project === S.data?.project.id;
  if (location.hash !== hash) {
    // Keep the origin across reload and back/forward without changing shared topic links.
    const fromDashboard = sameProject && view === "topic" && (S.view === "dashboard" || inDashboardTopic());
    history[replace ? "replaceState" : "pushState"](fromDashboard ? { fromDashboard } : null, "", hash);
  }
  const here = sameProject && (view === "control" || (view === "dashboard" && inDashboardTopic()) ||
    ((view === "tree" || SCOPED.includes(view)) && (!id || isTopic(item(id)))));
  if (!here) return sync();
  step++;
  const within = view === "tree" && S.view === "tree" && S.open === null;
  S.view = view;
  if (view === "dashboard") S.dashboardVisit = step;
  S.topic = SCOPED.includes(view) ? id : null;
  if (view !== "tree") S.section = view === "control" ? id : null;
  else { S.focus = S.lastFocus = id; S.cursor = S.open ?? id; }
  return Promise.resolve(render(within && "board"));
}

// HTML collapses spaces, and a name can itself look like an annotated choice.
// Put the ID first so even a narrow selector tells long matching names apart.
const visibleName = name => name.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();
let ambiguous = new Set();
export function projectLabel({ id, name }) {
  const key = visibleName(name);
  return Number.isSafeInteger(id) && (ambiguous.has(key) || /^#\d+ · /.test(key)) ? `#${id} · ${name}` : name;
}

/** Active projects make up the workspace; archived ones only wait in the archive. */
export function setProjects(list) {
  const groups = Map.groupBy(list, ({ name }) => visibleName(name));
  ambiguous = new Set([...groups].filter(([, values]) => values.length > 1).map(([key]) => key));
  S.projects = list.filter((project) => !project.archived);
  S.archive = list.filter((project) => project.archived);
}
export const allProjects = () => [...S.projects, ...S.archive];
const LAST = scoped("astwerk:last");
export const lastProject = () => S.projects.find(({ id }) => id === Number(stored.read(LAST))) ?? S.projects[0];
const boardOf = (id, query = "") => Promise.all([api("GET", `/api/projects/${id}${query}`), api("GET", `/api/projects/${id}/temporary`)]);
const projectList = () => api("GET", "/api/projects");

// Counts the steps from place to place: an answer that comes after the next step is no longer wanted.
let step = 0;
/** A new address can already be loading while the previous view is still visible. */
export function atSamePlace() {
  const at = step, hash = location.hash;
  return () => step === at && location.hash === hash;
}
/** Resolve the address without changing the displayed project while the frame is loading. */
async function readPlace(asked, mine) {
  const [{ projects, generation }, trash] = await Promise.all([
    publicView ? projectList().then(projects => ({ projects })) : api("GET", "/api/projects?generation=1"), api("GET", "/api/trash"),
  ]);
  // The address of a published project stays as it is until somebody goes somewhere.
  const project = asked.project ?? (publicView ? projects.find(entry => !entry.archived)?.id : null);
  const board = mine === step && project && projects.some(entry => entry.id === project) ? await boardOf(project) : null;
  return { projects, trash, project, board, generation };
}
/** Reads what the address asks for and shows it once the controls are ready. */
export async function sync(ready) {
  const mine = ++step, asked = route();
  const [{ projects, trash, project, board, generation }] = await Promise.all([readPlace(asked, mine), ready]);
  if (mine !== step) return;
  setGeneration(board?.[0].generation ?? generation);
  setProjects(projects);
  S.trash = trash;
  if (asked.page) { Object.assign(S, { view: asked.page, data: null, open: null }); return render(); }
  if (!project && S.projects.length) return go("tree", null, lastProject().id, true);
  if (project && !board) return go("tree", null, S.projects[0]?.id ?? null, true);
  if (!project) { Object.assign(S, { view: "tree", data: null, open: null, cursor: null, focus: null, topic: null }); return render(); }
  const [data, temporary] = board;
  const other = S.data?.project.id !== project;
  if (other && !publicView && data.review?.policy.trigger === "open") api("POST", `/api/projects/${project}/review-open`, {}).catch((error) => toast(error.message, "error"));
  if (other) S.open = S.lastFocus = null;
  if (other || data.project.rev >= S.data.project.rev) Object.assign(S, { data, temporary });
  if (!publicView) stored.write(LAST, project);
  reindex();
  const { view, id, section } = asked, topic = isTopic(item(id));
  const topicHome = view === "topic" && history.state?.fromDashboard ? "dashboard" : "tree";
  if (view === "topic" && !topic) return go(topicHome, null, project, true);
  if (id !== null && !topic) return go(SCOPED.includes(view) ? view : "tree", null, project, true);
  const focus = view === "tree" ? id : null;
  Object.assign(S, { view, focus, section, topicHome, cursor: focus ?? S.open, topic: view === "tree" ? null : id });
  if (view === "tree" || view === "topic") S.lastFocus = id;
  if (view === "dashboard") S.dashboardVisit = mine;
  return render();
}

/**
 * Reads the open project again. `busy()` keeps back a state that arrives while somebody is in the middle of
 * something. `known` { project, rev, items } are entries already here; the server says whether they still hold.
 */
export async function reload(busy, known) {
  if (!S.data) return sync();
  const { id } = S.data.project, reuse = known?.project === id;
  const [[board, temporary], projects] = await Promise.all([boardOf(id, reuse ? `?items_at=${known.rev}` : ""), projectList()]);
  if (S.data?.project.id !== id || board.project.rev < S.data.project.rev || busy?.()) return;
  if (board.items === null) {
    if (!reuse || board.project.rev !== known.rev) return reload(busy);
    board.items = known.items;
  }
  Object.assign(S, { data: board, temporary });
  setProjects(projects);
  reindex();
  if (S.lastFocus !== null && !isTopic(item(S.lastFocus))) S.lastFocus = null;
  if ([S.focus, S.topic].some((topic) => topic !== null && !isTopic(item(topic)))) return go(inDashboardTopic() ? "dashboard" : "tree", null, id, true);
  return render();
}

// ── Changes ─────────────────────────────────────────────────

/** What a message offers after a change set: to take it back. */
export const undoing = (project, undo_token) => ({ label: t("Undo"), run: guard(async () => { await api("POST", `/api/projects/${project}/undo`, { undo_token }); await reload(); }) });

/** Puts an entry before or after another one of the same level. Sorting topics leaves the order of the written entries alone. */
export const placeSibling = guard(async (id, target, after = false) => {
  const entry = item(id), other = item(target);
  if (!entry || !other || entry === other || isTopic(entry) !== isTopic(other) || entry.parent !== other.parent) return;
  const { id: project, rev } = S.data.project, topicsOnly = isTopic(entry);
  const ids = kids(entry.parent).toSorted(byPosition).map((each) => each.id).filter((each) => each !== entry.id);
  ids.splice(ids.indexOf(other.id) + Number(after), 0, entry.id);
  const { undo_token } = await api("PUT", `/api/projects/${project}/order`, { parent: entry.parent, ids, expected_revision: rev, topicsOnly })
    .catch(async (error) => { if (error.status === 409 && S.data?.project.id === project) await reload(); throw error; });
  if (S.data?.project.id !== project) return;
  await reload();
  if (undo_token) toast(topicsOnly ? t("Topics sorted") : t("Entries sorted"), "", undoing(project, undo_token));
});
/** The topic before (-1) or after (+1) this one at its level. */
export function besideTopic(id, by) {
  const list = topicsIn(item(id)?.parent), at = list.findIndex((topic) => topic.id === Number(id));
  return at < 0 ? undefined : list[at + by];
}
export const shiftTopic = (id, by) => { const other = besideTopic(id, by); return other && placeSibling(Number(id), other.id, by > 0); };

/** Saves fields of an entry. `known` holds the entries for reload(), if the server confirmed what they were based on. */
export async function patchEntry(id, patch) {
  const base = S.data;
  const { items_at: rev, ...next } = await api("PATCH", `/api/items/${id}`, { ...patch, known_project_revision: base?.project.rev });
  const { project, ...entry } = next, holds = base && base === S.data && base.project.id === project && Number.isSafeInteger(rev) && item(next.id);
  return { next, known: holds ? { project, rev, items: base.items.map((each) => (each.id === next.id ? entry : each)) } : undefined };
}
export const update = guard(async (id, patch) => {
  const { next, known } = await patchEntry(id, { expected_revision: item(id)?.item_revision, ...patch });
  await reload(undefined, known);
  return next;
});
/** An immediate add has no dialog to lock while the button is still visible. */
export function quickAdd(run) {
  let pending = false;
  return guard(async (...args) => {
    if (pending) return;
    pending = true;
    try { await run(...args); } finally { pending = false; }
  });
}
export const insertItem = fields => createOnce("POST", `/api/projects/${S.data.project.id}/items`, fields);
export async function create(fields) {
  const created = await insertItem(fields);
  try { await reload(); }
  catch (error) { toast(t("The board could not be updated. {error}", { error: error.message }), "error"); }
  return created;
}
// A dialog may offer another attempt only when the write itself failed.
// After confirmation, report a refresh error and close without navigating.
export async function saveAndReload(write) {
  const saved = await write;
  try { await reload(undefined, saved?.known); return saved; }
  catch (error) { toast(error.message, "error"); }
}
/** Capture the state shown when opening the menu. A refresh during a
 * reference check or a confirmation cannot authorize deleting newer data. */
export function deletionBasis(id) {
  const { project, generation } = S.data;
  return { project: project.id, revision: project.rev, generation, created: item(id)?.created };
}
const sameProject = basis => Number(basis.project) === S.data?.project.id && Number(basis.generation) === S.data?.generation;
export const remove = guard(async (id, basis = deletionBasis(id)) => {
  const { hasUnsavedEntries } = await import("../entry/drafts.js");
  const original = item(id);
  if (!sameProject(basis) || !original || original.created !== basis.created || S.data.project.rev !== Number(basis.revision))
    throw new Error(t("The project has changed in the meantime. Check the current state and confirm again."));
  const affected = new Set([original.id, ...subtree(original.id).map(entry => entry.id)]);
  if (hasUnsavedEntries(affected)) throw new Error(t("Save or review the draft in this branch before deleting it."));
  const visible = [...document.querySelectorAll('#view [data-act="open"]')].filter(el => el.getClientRects().length);
  const position = visible.findIndex(el => Number(el.dataset.id) === original.id);
  const { activeElement: active } = document;
  const { token, count } = await api("DELETE", `/api/items/${original.id}?expected_revision=${basis.revision}`, undefined, undefined, basis.generation);
  if (sameProject(basis) && affected.has(S.open)) S.open = null;
  if (sameProject(basis) && (affected.has(S.focus) || affected.has(S.topic))) {
    if (inDashboardTopic()) await go("dashboard", null, S.data.project.id, true);
    else await go("tree", original.parent, S.data.project.id, true);
  }
  if (sameProject(basis)) await reload();
  if (sameProject(basis) && (document.activeElement === document.body || document.activeElement === active) && !$("#dialog")?.open) {
    const next = [...document.querySelectorAll('#view [data-act="open"]')].filter(el => el.getClientRects().length);
    const focus = next[Math.min(Math.max(0, position), next.length - 1)] ?? $("#view .stage, #view button:not([disabled])") ?? $("#top [data-act=home]");
    focus?.focus({ preventScroll: true });
  }
  const { title } = original;
  toast(count > 1 ? tn(count - 1, "“{title}” and {n} entry below it deleted", "“{title}” and {n} entries below it deleted", { title }) : t("“{title}” deleted", { title }), "",
    { label: t("Undo"), run: guard(async () => { await api("POST", "/api/restore", { token }, undefined, basis.generation); await reload(); }) });
});
