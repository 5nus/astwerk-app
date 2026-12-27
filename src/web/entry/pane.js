// What both sheets of an entry do alike. Title, address and text save
// themselves. The text is shown formatted; a click, a key or E turns it into
// Markdown to write in, with the cursor on the letter that was meant and its
// line at the height it had, and Esc turns it back.
import { $, $$, ACTIONS, S, ago, domain, draw, fill, formatDay, guard, hueOf, html, icon, inside, isPinned, item, kindIcon, kindName, markdown, msg, publicView, raw, serverText, t, tc, toggleTask, viewerKind, watch } from "../core.js";
import { textHeight } from "../core/outline.js";
import { here } from "../parts.js";
import { withoutBasis } from "../../shared/basis.mjs";
import { changes, lineOf, locate, markedIn, placeAt, placeOf, startOf } from "./cursor.js";
import { dirty, draftOf, edit, fileChanged, flush, keyOf, newerBoard, onDraft, review } from "./drafts.js";
import { completeMention } from "./links.js";
import { lift, settle } from "./sheet.js";

const has = (text) => /\S/.test(text);
export const part = ({ p, el }, name) => $(`#${p}-${name}`, el);
export const scrollerOf = ({ el }) => $(".ed-scroll", el);
/** The entry in a sheet as it is typed, saved or not. */
const typedIn = ({ id, draft }) => newerBoard(draft) ? item(id) : { ...item(id), ...draft.patch };
const nameOf = ({ id }) => /^(?:ed|be)-(title|body|url)$/.exec(id)?.[1];
const writingIn = (el) => el.contains(document.activeElement) && document.activeElement.matches("input:not([type=checkbox]), textarea");

// ── Pieces of a sheet ───────────────────────────────────────

const PLACEHOLDER = { source: msg("What is this source about? What matters about it?"), task: msg("Task details …"), question: msg("What is open? What do you know already?"), decision: msg("What was decided, and why?"), finding: msg("What did you find out?") };
export const tool = (act, glyph, label, { title = label, size = 18, name = "", id, more } = {}) => html`<button type="button" class="btn ghost icon-only ${name}" data-act="${act}" ${id && html`data-id="${id}"`} ${more} title="${title}" aria-label="${label}">${icon(glyph, size)}</button>`;
export const pinTool = ({ id }) => tool("pin", "pin", t("Pin"), { title: isPinned(id) ? t("Pinned – unpin") : t("Pin"), size: 17, name: "ed-pin", id, more: html`aria-pressed="${isPinned(id)}"` });
export const kindSign = (i, size) => html`<span class="ed-kind k-${i.kind}"><span class="kicon">${icon(kindIcon(i), size)}</span>${kindName(i)}</span>`;
export const writeTool = (act) => html`<button type="button" class="btn small ed-write" data-act="${act}" title="${t("Edit (E)")}">${icon("edit", 14)}<span>${t("Edit")}</span></button>`;
export const readTool = ({ p }, i) => html`<button type="button" class="btn small" data-act="${p}-read" ${!has(i.body) && "disabled"}>${icon("check", 14)}<span>${tc("editor", "Done")}</span></button>`;
/** "Saved" says it once and steps back; what still needs a hand stays. */
export function stateLine({ p, draft }) {
  const open = !!draft.error || fileChanged(draft), busy = dirty(draft);
  return html`<span id="${p}-state" class="ed-state${busy && " busy"}${(publicView || open) && " stays"}" role="status">${publicView ? t("Read only") : newerBoard(draft) ? t("Board changed · Draft kept") : open ? t("Not saved") : busy || draft.saving ? "…" : t("Saved")}</span>${
    draft.error && html`<button type="button" class="btn small" id="${p}-review" data-act="${p}-review">${t("Review")}</button>`}`;
}
/** Who brought an entry and when. What an AI app has added and nobody has looked at yet stands out, with the way to check it. */
export function byline({ id, created, updated, origin, review: open }) {
  const [year, now] = [created, Date.now()].map((at) => new Date(at).getFullYear()), [by, after] = t("by {origin}", { origin: "\n" }).split("\n");
  const who = origin && !["Du", "Astwerk"].includes(origin) ? html`<span><span class="vh">${by}</span><b>${serverText(origin)}</b><span class="vh">${after}</span></span>` : !publicView && html`<b>${t("You")}</b>`;
  const day = html`<time datetime="${created}" title="${t("Created {date}", { date: formatDay(created) })}">${formatDay(created, { day: "numeric", month: "long", ...(year !== now && { year: "numeric" }) })}</time>`;
  const later = Date.parse(updated) - Date.parse(created) > 60_000 && html`<span class="ed-later">${tc("byline", "changed {when}", { when: ago(updated) })}</span>`;
  return html`<p class="ed-by ed-meta${open && " fresh"}">${[who, day, later].filter(Boolean).map((each, k) => html`${k > 0 && raw('<span class="dot" aria-hidden="true"> · </span>')}${each}`)}${
    open && html`<button type="button" class="check-change" data-act="versions" data-id="${id}">${icon("check", 14)}<span>${t("Review change")}</span></button>`}</p>`;
}
// Title and text are empty here: `paint` fills them, so a long text is only looked at when it changed.
export const titleField = ({ p }) => html`<textarea id="${p}-title" class="ed-title" rows="1" aria-label="${t("Title")}" placeholder="${t("Title")}" ${publicView && "readonly"}></textarea>`;
export function addressField({ p }, i) {
  const url = /^https?:\/\//i.test(i.url ?? "") && i.url;
  return (i.kind === "source" || url) && html`<label class="ed-url" data-key="url"><span class="ed-fav">${(domain(url) || "@")[0].toUpperCase()}</span>
    <input id="${p}-url" type="url" value="${i.url}" placeholder="${t("https://… Address of the source")}" aria-label="${t("Address")}" ${publicView && "readonly"}>
    ${url && html`<a class="btn ghost small icon-only" href="${url}" target="_blank" rel="noopener" title="${t("Open source")}" aria-label="${t("Open source")}">${icon("external", 15)}</a>`}</label>`;
}
export function textFields({ p, writing }, i) {
  const reading = !writing && has(i.body);
  return html`${reading && html`<div id="${p}-doc" class="ed-doc md" tabindex="0" role="article" ${publicView ? html`aria-label="${i.title}"` : html`aria-label="${t("Text, click or press E to edit")}" title="${t("Click or press E to edit")}"`}></div>`}
    <textarea id="${p}-body" class="ed-body" aria-label="Text (Markdown)" placeholder="${i.file ? t("Description …") : t(PLACEHOLDER[i.kind] ?? msg("Start writing …"))}" ${reading && "hidden"} ${publicView && "readonly"}></textarea>`;
}
/** The text as it is read. A first heading that only repeats the title says nothing new; `foot` says that a list below the text shows what it rests on. */
function formatted(i, foot) {
  const text = foot ? withoutBasis(i.body) : i.body, headings = [], label = publicView && S.data.guide?.registration?.[i.id], closed = document.documentElement.dataset.signup === "closed";
  let doc = String(markdown(text, { tasks: !publicView, headings, ...inside(item(i.id)) }));
  if (/^<h[12] /.test(doc) && headings[0].text === i.title.trim()) doc = doc.replace(" ", ' class="said" ');
  return html`${raw(doc)}${label && html`<p><a href="${document.documentElement.dataset[closed ? "signIn" : "begin"]}">${closed ? t("Sign in") : label}</a></p>`}`;
}

// ── Drawing ─────────────────────────────────────────────────

const sheets = [];
/**
 * A sheet { p, el, … }: the prefix of its ids and its element; `main` is the one with a grip and a foot. `bar(i, pane)` and
 * `content(i, pane)` give its markup, `begin(i, pane)` runs before it is drawn and `mounted(i, pane)` after, `leave(draft)`
 * when another entry takes its place, `typed()` when its text changed, `pressed(e, pane)`, `marked(e, pane)` and
 * `clicked(e, pane)` get what the text itself did not take. With an entry it has `key`, `id`, `draft` and `writing`.
 */
export function sheet(p, el, parts) {
  const pane = { p, el, key: null, id: null, draft: null, writing: false, late: false, ...parts };
  sheets.push(pane);
  listen(pane);
  watch(el, () => show(pane, item(pane.id)));
  return pane;
}

/** Shows an entry in a sheet, or none. Nothing changes under a cursor, unless `again` says it has to: what is new waits until the field is left. */
export function show(pane, entry, again = false) {
  const { el } = pane, key = entry ? keyOf(entry) : null, same = key === pane.key, held = same && writingIn(el);
  if (same && !entry) return;
  if (held && !again) { pane.late = true; return; }
  if (same) {
    if (!held) pane.draft = draftOf(entry);
    paint(pane);
    pane.late = held && writingIn(el);
    return;
  }
  const left = lift(el);
  if (pane.draft) pane.leave?.(pane.draft);
  Object.assign(pane, { key, id: entry?.id ?? null, draft: entry ? draftOf(entry) : null });
  el.hidden = !entry;
  el.dataset.id = entry?.id ?? "";
  // Another entry opens formatted, one without a text ready to write.
  pane.writing = !!entry && !has(typedIn(pane).body);
  fill(el, entry ? html`${pane.main && html`<span class="ed-grip" aria-hidden="true"></span>`}<header class="ed-bar"></header><div class="${!pane.main && "be-scroll"} ed-scroll"></div>` : "");
  if (entry) paint(pane, 0);
  settle(el, left);
}
/** Draws the sheets again that show such an entry. */
export const refresh = (shows) => { for (const pane of sheets) if (pane.key && shows(pane)) show(pane, item(pane.id), true); };
function paint(pane, initialTop) {
  const { el } = pane, i = typedIn(pane), scroller = scrollerOf(pane), top = initialTop ?? scroller.scrollTop;
  pane.late = false;
  pane.begin?.(i, pane);
  el.toggleAttribute("data-file", !!viewerKind(i));
  el.style.setProperty("--h", hueOf(i.id));
  draw($(".ed-bar", el), pane.bar(i, pane));
  draw(scroller, pane.content(i, pane));
  const doc = part(pane, "doc");
  if (doc) draw(doc, formatted(i, pane.main));
  const held = newerBoard(pane.draft);
  for (const name of ["title", "body", "url"]) {
    const field = part(pane, name);
    if (field) field.readOnly = publicView || held;
  }
  if (held && doc) for (const box of $$("input[data-task]", doc)) box.disabled = true;
  for (const name of ["title", "body"]) {
    const field = part(pane, name), text = i[name].replace(/\r\n?/g, "\n");
    if (field !== document.activeElement && field.value !== text) field.value = text;
    grow(field);
  }
  // Drawn anew, a field has lost its height for a moment, and the sheet its place.
  scroller.scrollTop = top;
  pane.mounted?.(i, pane);
  here.viewer?.mountViewers(el);
  here.viewer?.mountLinkCards(el);
}
onDraft(() => { for (const pane of sheets) if (pane.key && item(pane.id)) draw($(".ed-bar", pane.el), pane.bar(typedIn(pane), pane)); });

// ── Writing ─────────────────────────────────────────────────

const lengths = new WeakMap();
/** A field is as high as its text. Returns whether its height changed. */
function grow(field, typed = false) {
  if (!field || field.hidden) return false;
  const { length } = field.value, longer = typed && length > (lengths.get(field) ?? Infinity), had = field.clientHeight, scroller = field.closest(".ed-scroll"), top = scroller.scrollTop;
  lengths.set(field, length);
  // A longer text shows its height at once. For any other the field gives up its own for a moment, which would pull the sheet up.
  if (!longer) field.style.height = "auto";
  const height = field.scrollHeight;
  if (longer && height <= had) return false;
  field.style.height = `${height}px`;
  scroller.scrollTop = top;
  return height !== had;
}
/** The browser scrolls to the cursor while the field is still too short for a new line, which could end just out of sight. */
function keepCursor(field, scroller) {
  const { top, bottom } = field.getBoundingClientRect(), { value, selectionEnd: at } = field;
  const under = at === value.length ? bottom : top + textHeight(field, `${value.slice(0, at)}\u200b`);
  scroller.scrollTop += Math.max(0, under + 8 - scroller.getBoundingClientRect().bottom);
}
/** Source and formatted text differ in height: scrolls so that the line with the cursor has its middle at the height `y` of the screen. */
export function hold(field, scroller, y) {
  const view = scroller.getBoundingClientRect(), half = parseFloat(getComputedStyle(field).lineHeight) / 2;
  const at = field.getBoundingClientRect().top + textHeight(field, `${field.value.slice(0, field.selectionStart)}\u200b`) - half - (field === scroller ? field.scrollTop : 0);
  scroller.scrollTop += at - Math.min(Math.max(y, view.top + 8 + half), view.bottom - 60 + half);
}

/** Opens the text to write in, at a `place` of it, { at } or as for placeOf(), with its height `y`. Without one the cursor goes to what is being read: the end if that is in view, else the first block in view. */
export function write(pane, place = null) {
  const body = part(pane, "body"), doc = part(pane, "doc"), scroller = scrollerOf(pane);
  if (publicView || !body) return;
  if (newerBoard(pane.draft)) return ACTIONS[pane.p + "-review"]();
  const view = scroller.getBoundingClientRect(), top = scroller.scrollTop;
  if (!place && doc && doc.getBoundingClientRect().bottom > view.bottom) {
    const first = $$("[data-l]", doc).find((block) => block.getBoundingClientRect().top >= view.top);
    if (first) place = { line: Number(first.dataset.l), before: null, y: first.getBoundingClientRect().top + parseFloat(getComputedStyle(first).lineHeight) / 2 };
  }
  doc?.remove();
  pane.writing = true;
  paint(pane);
  body.focus({ preventScroll: true });
  const at = place ? place.at ?? placeOf(body.value, place) : body.value.length;
  body.setSelectionRange(at, at);
  if (place?.y === undefined) scroller.scrollTop = top; else hold(body, scroller, place.y);
}
/** Saves and shows the text formatted again, with the line of the cursor at its height. False if there is no text to show. */
export function read(pane) {
  const body = part(pane, "body"), scroller = scrollerOf(pane);
  if (!body || body.hidden || !has(body.value)) return false;
  const { value, selectionStart: at } = body, line = lineOf(value, at), view = scroller.getBoundingClientRect();
  const under = (text) => body.getBoundingClientRect().top - view.top + textHeight(body, text), cursor = under(`${value.slice(0, at)}\u200b`), y = under(value.slice(0, startOf(value, line)));
  flush();
  pane.writing = false;
  body.blur();
  show(pane, item(pane.id), true);
  const doc = part(pane, "doc"), of = (block) => Number(block.dataset.l);
  doc?.focus({ preventScroll: true });
  const block = doc && cursor > 0 && cursor < view.height && $$("[data-l]", doc).reduce((best, each) => (of(each) > line || (best && of(each) < of(best)) ? best : each), null);
  if (block) scroller.scrollTop += block.getBoundingClientRect().top - view.top - y;
  return true;
}

/** Marked text is changed where it stands in the source: the key acts there on the same words. */
function change(pane, e) {
  const doc = part(pane, "doc"), place = doc && markedIn(doc);
  if (!place) return false;
  const body = part(pane, "body"), found = locate(body.value, place);
  write(pane, { ...place, at: found?.[0] });
  // Not found for certain, as in the title of another entry: the cursor is there, and nothing changes.
  if (found) body.setSelectionRange(...found); else e.preventDefault();
  e.stopPropagation();
  return true;
}
function press(pane, e) {
  const { target: el, key } = e, within = pane.el.contains(el), name = nameOf(el), reading = el === part(pane, "doc"), plain = !e.ctrlKey && !e.metaKey && !e.altKey;
  if ((within || el === document.body) && !el.matches("input, textarea") && !publicView && changes(e) && (change(pane, e) || pane.marked?.(e, pane))) return true;
  if (!within) return false;
  if (!(key === "Enter" ? reading || name === "title" || name === "url" : reading && plain && key.toLowerCase() === "e")) return !!pane.pressed?.(e, pane);
  e.preventDefault();
  e.stopPropagation();
  const address = name === "title" && part(pane, "url");
  if (name === "url") flush();
  if (address && !address.value) address.focus(); else write(pane);
  return true;
}
document.addEventListener("keydown", (e) => { if (!e.isComposing && !$("#dialog").open) sheets.some((pane) => pane.key && press(pane, e)); }, true);

function listen(pane) {
  const { p, el } = pane;
  el.addEventListener("input", ({ target: field, isComposing }) => {
    const name = nameOf(field), { draft } = pane;
    if (!name || newerBoard(draft)) return;
    if (name === "body" && !isComposing) completeMention(field);
    if (name !== "url" && grow(field, name === "body") && name === "body") keepCursor(field, scrollerOf(pane));
    const { value } = field;
    for (const button of $$(`[data-act=${p}-read]`, el)) button.disabled = !has(part(pane, "body").value);
    edit(draft, name, name === "title" ? value.replace(/\s+/g, " ").trim() || draft.base.title : name === "url" ? value.trim() || null : value);
    if (name === "body") pane.typed?.();
  });
  el.addEventListener("focusout", ({ target: field }) => {
    const name = nameOf(field);
    if (name) flush();
    if (name === "title" && !has(field.value)) field.value = typedIn(pane).title;
    if (name && name !== "url") grow(field);
    if (pane.late) setTimeout(() => { if (pane.late) show(pane, item(pane.id)); }, 200);
  });
  el.addEventListener("change", ({ target: box }) => {
    if (!box.matches(".ed-doc input[data-task]") || newerBoard(pane.draft)) return;
    // Only the line of the box changes, whatever else the text holds.
    const { draft } = pane, body = toggleTask(draft.patch.body ?? draft.base.body, Number(box.dataset.task), box.checked);
    if (body === null) return;
    edit(draft, "body", body);
    show(pane, item(pane.id), true);
    flush();
  });
  el.addEventListener("click", (e) => {
    if (e.target.closest("a, input, button, .embed") || has(String(getSelection()))) return;
    const doc = e.target.closest(".ed-doc");
    if (doc) write(pane, placeAt(doc, e)); else pane.clicked?.(e, pane);
  });
  // These end the writing themselves. If the field lost the focus first, the cursor would be gone before its place is known.
  el.addEventListener("mousedown", (e) => { if (e.target.closest("[data-act$=-read], [data-act^=file-]")) e.preventDefault(); });
  let width = 0;
  new ResizeObserver(() => {
    if (el.clientWidth === width || !pane.key) return;
    width = el.clientWidth;
    for (const name of ["title", "body"]) grow(part(pane, name));
  }).observe(el);
  Object.assign(ACTIONS, {
    [`${p}-write`]: () => write(pane), [`${p}-read`]: () => read(pane),
    [`${p}-review`]: guard(() => review(pane.draft, () => show(pane, item(pane.id), true))),
  });
}
