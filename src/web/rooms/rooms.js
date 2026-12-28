// The rooms beside the map: which there are and what their frames say, their
// surfaces, and what fills them once somebody comes near. Sources and files are
// two shelves of the same entries, with the topics of the project as folders.
import { $, $$, S, guard, html, isImage, isTopic, language, locale, msg, observeCovers, shows, t, tn, trail, viewerKind } from "../core.js";
import { part } from "../parts.js";
import { branch } from "./folders.js";
import { bindLibrary } from "./library.js";
import { temporaryRoom, temporarySurface } from "./temporary.js";
import { bindTodos, todoRoom, todoSurface } from "./todos.js";

// ── What there is ───────────────────────────────────────────

const FORMATS = {
  image: [msg("Images"), "image"], pdf: ["PDFs", "pdf"], link: [msg("Links"), "source"], xlsx: [msg("Spreadsheets"), "file"], docx: ["Word", "document"],
  pptx: [msg("Presentations"), "file"], document: [msg("Documents"), "document"], other: [msg("Other sources"), "source"],
};
const ALIKE = { table: "xlsx", csv: "xlsx", tsv: "xlsx", xls: "xlsx", doc: "docx", ppt: "pptx" };
function formatOf(entry) {
  const kind = isImage(entry) ? "image" : viewerKind(entry);
  if (kind) return ALIKE[kind] ?? kind;
  if (!entry.file) return entry.url ? "link" : entry.kind === "document" ? "document" : "other";
  const ending = /\.([a-z0-9]{1,10})$/i.exec(entry.fileName ?? "")?.[1].toLowerCase();
  return ALIKE[ending] ?? (ending ? `ext-${ending}` : "other");
}

const entries = (n) => tn(n, "{n} entry", "{n} entries");
let index = {};
/** The shelves of sources and files with their folders: `folders` has the topics below a topic, `way(entry)` those above an entry, `tally(topic)` counts what lies in one. They stay until the entries change. */
function shelves() {
  const { items } = S.data;
  if (index.items === items && index.language === language()) return index.shelves;
  const names = new Intl.Collator(locale(), { numeric: true }), ways = new Map(), way = ({ parent }) => ways.get(parent) ?? ways.set(parent, trail(parent).filter(isTopic)).get(parent);
  // An order made by hand holds here too, the rest is alphabetical.
  const topics = items.filter(isTopic).sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity) || names.compare(a.title, b.title)), folders = Map.groupBy(topics, (topic) => way(topic).at(-1)?.id ?? null);
  const shelf = (key, label, sign, empty, holds) => {
    const list = items.filter(holds), n = list.length, groups = Map.groupBy(list, formatOf), inside = Map.groupBy(list.flatMap(way), ({ id }) => id);
    const formats = [...groups.keys()].sort().map((id) => { const [name, glyph] = FORMATS[id] ?? [id.slice(4).toUpperCase(), "file"]; return { id, name: t(name), sign: glyph, items: groups.get(id) }; });
    const summary = !n ? empty : key === "documents" && formats.length > 1 ? t("{n} Files · {m} Formats", { n, m: formats.length }) : entries(n);
    return { key, label, sign, list, summary, formats, folders, way, tally: (id) => inside.get(id)?.length ?? 0 };
  };
  index = { items, language: language(), shelves: [shelf("sources", t("Sources"), "source", t("Add a source"), ({ kind }) => kind === "source"),
    shelf("documents", t("Files"), "document", t("Import files"), (entry) => entry.kind === "document" || !!entry.file)] };
  return index.shelves;
}

/** The rooms of the project in the order they are placed. The frame of an empty one names the first step. */
export function rooms({ portrait }) {
  const { suggestions = [], skillNames = [] } = S.data.review ?? {}, open = suggestions.filter(({ status }) => status === "open" || status === "later");
  const room = (each, width, height, tall) => ({ ...each, count: each.list.length, width: portrait ? 1040 : width, height: portrait ? tall : height });
  return [
    shows("todo") && todoRoom({ portrait }),
    ...[...shelves().filter(({ key }) => shows(key)), shows("temporary") && temporaryRoom()].map((each) => each && room(each, 2420, 1696, 1120)),
    shows("suggestions") && room({ key: "suggestions", label: t("Suggestions"), sign: "task", list: open, summary: open.length ? entries(open.length) : t("Request a project review") }, 2000, 1500, 1200),
    skillNames.length > 0 && room({ key: "skills", label: "Skills", sign: "document", list: skillNames, summary: entries(skillNames.length) }, 2000, 1500, 1200),
  ].filter(Boolean);
}
export function surface(room, { style }) {
  if (room.key === "todo") return todoSurface(room, { style });
  if (room.key === "temp") return temporarySurface(room, { style });
  return html`<section class="collection" data-section="${room.key}" tabindex="-1" aria-label="${room.label}" style="${style}"><div class="library"></div></section>`;
}

// ── What fills them ─────────────────────────────────────────

/** A longer list waits until somebody goes in. */
const LARGE = 50, SCROLLS = ".board-scroll, .pr-area";
/** What the rooms would lose while the board is drawn anew, by their keys. */
let kept = {};
/** How far a room is scrolled, and how to find what has the focus: itself again, or what then stands at its place. */
function keep(root) {
  const el = document.activeElement, tops = $$(SCROLLS, root).map(({ scrollTop }) => scrollTop);
  if (!root.contains(el)) return { tops };
  const marks = (...names) => names.filter((name) => el.hasAttribute(name)).map((name) => `[${name}="${CSS.escape(el.getAttribute(name))}"]`).join("");
  const like = `${el.localName}${el.classList[0] ? `.${el.classList[0]}` : ""}${marks("data-act", "data-lib")}`, selectors = el === root ? [] : [like + marks("data-id", "data-folder-id"), like];
  return { tops, places: selectors.map((selector) => [selector, $$(selector, root).indexOf(el)]), selection: el.localName === "input" && [el.selectionStart, el.selectionEnd] };
}
function restore(root, { tops, places, selection }) {
  $$(SCROLLS, root).forEach((el, k) => { if (tops[k]) el.scrollTop = tops[k]; });
  if (!places || document.activeElement !== document.body) return;
  const [found = root] = places.flatMap(([selector, k], last) => { const all = $$(selector, root); return all[k] ?? all.at(last ? -1 : all.length) ?? []; });
  found.focus({ preventScroll: true });
  if (selection) found.setSelectionRange(...selection);
}

/** What a library remembers. In another branch of the map it begins with what belongs there; up and back lead to all the rest. */
function viewIn(before = {}) {
  const here = branch(), { gallery, alpha } = before;
  return here === (before.branch ?? null) ? before : { gallery, alpha, branch: here, at: String(here ?? "all"), history: here === null ? ["all"] : ["all", String(here)], step: Number(here !== null) };
}
/**
 * Fills the rooms of a new board as soon as somebody sees them. `state`: what the board remembers per project; `frame(room)` moves its camera there;
 * `remember()` keeps a change of the state; `again`: the same project was open before. Answers `{ show(key, filter), task(id), close() }`.
 */
export function furnish(stage, rooms, { state, frame, remember, again }) {
  const views = (state.collections ??= new Map()), covers = observeCovers(stage), open = new Map(), before = again ? kept : {};
  const rootOf = ({ key }) => $(key === "temp" ? ".board-temp" : `.collection[data-section="${key}"]`, stage), settle = (room) => { if (before[room.key]) restore(rootOf(room), before[room.key]); };
  /** The library of a room, filled when it is first needed. */
  function enter(room) {
    if (!room?.formats || open.has(room.key)) return open.get(room?.key);
    const { key } = room, view = viewIn(views.get(key));
    views.set(key, view);
    open.set(key, bindLibrary(rootOf(room), room, view, { covers, remember, enter: () => { if (stage.dataset.room !== key) frame(room); } }));
    settle(room);
    return open.get(key);
  }
  const todos = $(".board-todos .td-browser", stage), task = todos ? bindTodos(todos, state, again) : () => {};
  for (const room of rooms) {
    if (room.key === "todo") continue;
    if (room.key === "temp") settle(room);
    else if (!room.formats) guard(async () => { await (await part("review")).reviewRoom($(".library", rootOf(room)), room.key); settle(room); })();
    else if (room.list.length < LARGE || stage.dataset.room === room.key) enter(room);
  }
  const entering = new MutationObserver(() => enter(rooms.find(({ key }) => key === stage.dataset.room)));
  entering.observe(stage, { attributeFilter: ["data-room"] });
  return {
    task,
    show(key, target) {
      const room = rooms.find((each) => each.key === key), library = enter(room);
      if (library) library.show(target);
      else if (room) frame(room);
    },
    close() {
      kept = Object.fromEntries(rooms.flatMap((room) => { const root = rootOf(room); return root ? [[room.key, keep(root)]] : []; }));
      entering.disconnect();
      covers.disconnect();
      for (const library of open.values()) library.close();
    },
  };
}

// ── Drawings ────────────────────────────────────────────────

const wave = (k, u) => html`<path d="M-23 ${-5 + u * 9} Q-8 ${26 + u * 8} 0 ${8 + u * 9} T24 ${-21 + u * 12}"/>`;
const FOLDS = {
  todo: wave, suggestions: wave, skills: wave, temp: () => "", sources: (k) => html`<ellipse rx="25" ry="13" transform="rotate(${k * 5 - 56})"/>`,
  documents: (k, u) => html`<rect x="-15" y="-20" width="30" height="38" rx="4" transform="translate(${u * 9 - 5} ${u * 6 - 3}) rotate(${3 * k - 24})"/>`,
};
/** The sign of a room: the fine strands of the map, folded differently for each, whatever it holds. */
export function roomMark(key) {
  if (!FOLDS[key]) return "";
  const strands = Array.from({ length: 13 }, (_, k) => FOLDS[key](k, k / 12));
  return html`<svg class="room-mark" viewBox="-32 -32 64 64" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round">
    <g class="room-etching" stroke-width=".42"><circle r="42" stroke-dasharray=".35 2.1" opacity=".58"/><circle r="45" stroke-dasharray="34 7 11 100" opacity=".5"/><circle r="48" stroke-dasharray=".35 4" opacity=".34"/></g>${
    key === "temp" ? html`<g stroke-dasharray="3 4">${[29, 22, 15, 8].map((r) => html`<circle r="${r}"/>`)}</g><path d="M0 -12V0L9 6" stroke-width="2.4"/>`
      : key === "todo" ? html`<circle r="29" opacity=".22" stroke-width="2"/><circle class="room-progress" r="29" pathLength="100" transform="rotate(-90)" stroke-width="2.5"/><g transform="scale(.68)">${strands}</g>` : strands}</svg>`;
}
/** Hills for a web page without a picture, a little different for each entry. */
export function addressArt(id) {
  const crest = 110 + (id % 7) * 18, line = (_, k) => { const y = 16 + k * 3; return html`<path d="M-2 ${y + 22} C80 ${y - 24} ${crest - k * 2} ${97 - k * 4} 216 ${36 + k * 2} S300 ${-12 + k * 4} 362 ${y - 8}"/>`; };
  return html`<svg class="address-art" viewBox="0 0 360 96" preserveAspectRatio="none" aria-hidden="true" fill="none" stroke="currentColor" stroke-width=".85">${Array.from({ length: 19 }, line)}</svg>`;
}
