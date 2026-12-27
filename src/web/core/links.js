// References between entries, also of other projects: the entry behind a
// number, its text where another one shows it, and who refers to an entry. A
// document stays in one project; every other place holds only ![[#12]] or
// ![[#12#Section]] and reads the text it has now. The server decides what may
// be seen; what it answered is kept here for a moment.
import { backlinks, mapMentions, mentionOf } from "../../shared/references.mjs";
import { api } from "./api.js";
import { html, raw } from "./dom.js";
import { t } from "./i18n.js";
import { icon } from "./icons.js";
import { relationLabel } from "./labels.js";
import { headingsOf, markdown } from "./markdown.js";
import { S, hueOf, isImage, isTopic, item, kindIcon, trail } from "./model.js";
import { fileUrl } from "./signs.js";
import { ago } from "./text.js";
import { guard } from "./ui.js";

const FRESH = 5000, MOST = 200;
const found = new Map(), users = new Map(), asked = new Map(), watching = new Map(), late = new Set();
let asking = null;

// ── Asking and drawing again ────────────────────────────────

/** Draws something again once the references in it are known, for as long as it is on the page. */
export const watch = (el, run) => watching.set(el, run);
/** What somebody writes in is only drawn again when the cursor has left it. */
const writing = (el) => el.contains(document.activeElement) && document.activeElement.matches("input:not([type=checkbox]), textarea");
function redraw() {
  for (const [el, run] of watching) {
    if (!el.isConnected) watching.delete(el);
    else if (writing(el)) late.add(el);
    else { late.delete(el); run(); }
  }
}
globalThis.document?.addEventListener("focusout", () => setTimeout(() => { if ([...late].some((el) => !writing(el))) redraw(); }));

/** Fetches entries, given as id → whether with their text. Says whether an answer was news. */
async function fetchEntries(wanted) {
  const all = [...wanted];
  let news = false;
  for (let k = 0; k < all.length; k += MOST) {
    const part = all.slice(k, k + MOST), { entries } = await api("GET", `/api/references?ids=${part.map(([id]) => id)}&texts=${part.filter(([, text]) => text).map(([id]) => id)}`);
    for (const entry of entries) {
      news ||= JSON.stringify(found.get(entry.id)?.entry) !== JSON.stringify(entry);
      found.set(entry.id, { entry, text: wanted.get(entry.id), at: Date.now() });
    }
  }
  return news;
}
const answerAll = guard(async () => {
  const wanted = new Map(asked);
  asking = null;
  asked.clear();
  if (await fetchEntries(wanted)) redraw();
});
const old = (kept) => !kept || Date.now() - kept.at > FRESH;

/** An entry of any project. One that is not known yet is asked for and drawn when it arrives. */
export function anywhere(id, { text = false } = {}) {
  const own = item(id), kept = found.get(id);
  if (own) return own;
  if (old(kept) || (text && !kept.text)) {
    asked.set(id, text || !!kept?.text || !!asked.get(id));
    asking ??= setTimeout(answerAll);
  }
  return kept && (!text || kept.text || kept.entry.gone) ? kept.entry : { id, title: `#${id}`, pending: true };
}
/** The entries of other projects that refer to this one. */
export function usersOf(id) {
  const before = users.get(id);
  if (old(before)) {
    users.set(id, { entries: before?.entries ?? [], at: Date.now() });
    api("GET", `/api/items/${id}/elsewhere`).then(({ entries }) => {
      users.set(id, { entries, at: Date.now() });
      if (JSON.stringify(entries) !== JSON.stringify(before?.entries ?? [])) redraw();
    }, () => { /* deleted meanwhile; the next drawing asks again */ });
  }
  return users.get(id).entries;
}
/** Somebody just changed who refers to this entry. */
export function forgetUsers(id) { users.delete(id); redraw(); }

/** Entries linked with this one: [{ peer, link, label }]. */
export const references = (id) => S.data.links.flatMap((link) => {
  const peer = link.from === id ? item(link.to) : link.to === id && item(link.from);
  return peer ? [{ peer, link, label: relationLabel(link.relation, link.from !== id) }] : [];
});

/** Where an entry is linked, mentioned or shown, as buttons that lead there. `skip(link)` leaves a link out. */
export function linkStrip(id, skip = () => false) {
  const links = [...references(id).filter(({ link }) => !skip(link)), ...backlinks(S.data.items, id).map((peer) => ({ peer, label: t("Mentioned in") })),
    ...usersOf(id).map((peer) => ({ peer, label: peer.embed ? t("Shown in · {project}", { project: peer.projectName }) : t("Mentioned in · {project}", { project: peer.projectName }) }))];
  return links.length > 0 && html`<nav class="link-strip" aria-label="${t("Links")}">${links.map(({ peer, label }) => html`<button type="button" data-act="follow" data-id="${peer.id}">
    ${icon(kindIcon(peer), 15)}<span><small>${label}</small>${peer.title}</span>${icon("chevron", 14)}</button>`)}</nav>`;
}

// ── Sections of a text ──────────────────────────────────────

/** A heading as it can stand in a reference; two with the same key are the same to a reader. */
const sectionName = (text) => text.replace(/[[\]\r\n]/g, " ").replace(/\s+/g, " ").trim().slice(0, 450);
const key = (text) => sectionName(text).replace(/[*_`~]/g, "").normalize("NFC").toLocaleLowerCase("de");
/** The sections a text offers. Of several with one name the first counts, as it does when reading. */
export function sectionsOf(body) {
  const seen = new Set();
  return headingsOf(body).map((heading) => ({ ...heading, name: sectionName(heading.text) })).filter(({ name }) => name && !seen.has(key(name)) && seen.add(key(name)));
}
/** A text without a first heading that only repeats the title of its entry. */
export function withoutTitle({ title, body }) {
  const text = body.trim(), [first] = headingsOf(text);
  return first?.line === 0 && key(first.text) === key(title) ? text.split("\n").slice(1).join("\n").trim() : text;
}
/** The line of the source a section starts at, or null. */
export const sectionLine = (body, name) => headingsOf(body).find(({ text }) => key(text) === key(name))?.line ?? null;
/** A section with its heading and everything below it, or null. */
export function sectionOf(body, name) {
  const all = headingsOf(body), at = all.findIndex(({ text }) => key(text) === key(name));
  if (at < 0) return null;
  const end = all.slice(at + 1).find(({ level }) => level <= all[at].level)?.line;
  return body.replace(/\r\n?/g, "\n").split("\n").slice(all[at].line, end).join("\n").trim();
}
const partOf = (entry, section) => (section ? sectionOf(entry.body, section) : withoutTitle(entry));

// ── Texts with references ───────────────────────────────────

/** The name behind a number for markdown(), or nothing if it leads nowhere. */
const lookup = (id) => { const entry = anywhere(id); return entry.gone ? null : entry; };
/** Finds the entry behind [[a name]] as Obsidian does: by its title or the name of its file; of several, the one in the folder named with it. */
function byName() {
  const low = (text) => text.toLocaleLowerCase("de");
  let names;
  return (name) => {
    names ??= Map.groupBy(S.data.items.flatMap((entry) => [entry.title, entry.fileName].filter(Boolean).map((each) => [low(each), entry])), ([each]) => each);
    const folders = low(name).split("/"), hits = (names.get(folders.pop().replace(/\.md$/, "")) ?? []).map(([, entry]) => entry);
    return (hits.find(({ parent }) => folders.length && low(item(parent)?.title ?? "") === folders.at(-1)) ?? hits[0])?.id ?? null;
  };
}
const wayTo = (entry) => (entry.projectName ? [entry.projectName, ...entry.path] : trail(entry.parent).map(({ title }) => title));
/** Shown somewhere else, a text has no lines to click into. */
export const flat = (markup) => raw(String(markup).replace(/ data-(?:l|task)="\d+"/g, ""));

/** The text of another entry inside `host`, with where it comes from and whether it moved on. */
const embedIn = (host) => (id, section, width) => {
  if (id === host.id) return "";
  const entry = anywhere(id, { text: true }), { title, projectName } = entry;
  if (entry.pending) return html`<div class="embed" data-from="${id}"><p class="muted">${t("Loading text…")}</p></div>`;
  if (entry.gone) return html`<div class="embed lost" data-from="${id}"><p>${icon("document", 15)} ${entry.gone === "trash" ? t("“{title}” from “{project}” is in the trash.", { title, project: projectName }) : t("Entry #{id} does not exist.", { id })}</p></div>`;
  const text = partOf(entry, section), noted = (words) => html`<p class="embed-note">${words}</p>`;
  // What stands inside is shown one level deep: texts that show each other must come to an end.
  const body = text ? flat(markdown(text, { lookup, named: byName() }))
    : section ? noted(t("The section “{section}” is no longer available. It may have been renamed.", { section }))
      : isImage(entry) ? html`<img src="${fileUrl(entry)}" alt="${title}" ${width && html`style="width:${width}px"`}>`
        : noted(entry.fileName ?? entry.url ?? (isTopic(entry) ? t("A topic without its own text.") : t("There is no text there yet.")));
  const newer = Date.parse(entry.updated) > Date.parse(host.updated);
  return html`<div class="embed" data-from="${id}" ${!projectName && html`style="--h:${hueOf(id)}"`}><div class="embed-from">
      <button type="button" data-act="follow" data-id="${id}" ${section && html`data-section="${section}"`} title="${[...wayTo(entry), title].join(" › ")}">${icon(kindIcon(entry), 14)}<span>${title}</span></button>
      ${projectName && html`<span>${projectName}</span>`}${newer && html`<button type="button" class="embed-newer" data-act="versions" data-id="${id}" data-title="${title}" ${projectName && html`data-project="${entry.project}"`} title="${t("Compare versions")}">${t("changed {when}", { when: ago(entry.updated) })}</button>`}</div>
    <div class="embed-text">${body}</div></div>`;
};
/** What markdown() needs to show the references in the text of `host`. */
export const inside = (host) => ({ lookup, embed: embedIn(host), named: byName() });

/** Fetches what some texts refer to, for a use that cannot be drawn again: paper, a slide, a copied text. */
export async function gather(texts) {
  const wanted = new Map();
  for (const text of texts) mapMentions(text, (id, _title, _at, _raw, { embed }) => { if (id && !item(id)) wanted.set(id, embed || !!wanted.get(id)); });
  await fetchEntries(wanted);
}
/** A text for a reader outside Astwerk: titles instead of numbers, and shown texts written out. Projects closed to AI apps stay out of it. */
export function spelledOut(host) {
  const closed = ({ project, projectName }) => !!projectName && S.projects.find(({ id }) => id === project)?.aiAccess === "none";
  const readable = (id, text) => { const entry = anywhere(id, { text }); return entry.pending || entry.gone || closed(entry) ? null : entry; };
  const named = ({ title }, section) => t("“{title}”", { title: section ? `${title} › ${section}` : title }), left = (id) => t("(Entry #{id}, not included)", { id });
  const inner = (text) => mapMentions(text, (id, _title, _at, _raw, { section }) => { if (!id) return; const entry = readable(id, false); return entry ? named(entry, section) : left(id); });
  return mapMentions(host.body, (id, _title, _at, _raw, { embed, section }) => {
    if (!id) return;
    const entry = readable(id, embed);
    if (!entry) return left(id);
    const text = embed && id !== host.id && partOf(entry, section), name = named(entry, section);
    return text ? `${entry.projectName ? t("From {name} in project “{project}”:", { name, project: entry.projectName }) : t("From {name}:", { name })}\n\n${inner(text)}\n` : name;
  });
}
export { mentionOf };

// Another project changes without this one noticing: look again while its text is on the page.
function lookAgain() {
  if (document.hidden || !S.data) return;
  if (late.size) redraw();
  for (const el of document.querySelectorAll(":is(#editor, .tp-desc) .embed[data-from]")) anywhere(Number(el.dataset.from), { text: true });
}
if (globalThis.document) {
  setInterval(lookAgain, 10_000);
  document.addEventListener("visibilitychange", lookAgain);
}
