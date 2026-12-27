// The open entry: a sheet at the side, never over the map, the dashboard or a
// topic. A document gets the larger part of the window. Where a text comes
// from stands under its place, what it rests on and is linked to below it,
// like the notes of a book.
import { $, ACTIONS, S, draw, go, html, icon, isTopic, item, linkStrip, publicView, render as redraw, stateLabel, t, tc, toast, topicsOfTask, trail, update, viewerKind } from "../core.js";
import { blockTop, textareaTop } from "../core/outline.js";
import { here } from "../parts.js";
import { withoutBasis } from "../../shared/basis.mjs";
import { basisStrip } from "./basis.js";
import { startOf } from "./cursor.js";
import { fileChanged, flush, rescue } from "./drafts.js";
import { fieldsView } from "./fields.js";
import { canWriteFile, editFile, fileActions, media, mountFile, outline, saveFile, typedFile, writing } from "./file.js";
import { addressField, byline, kindSign, part, pinTool, read, readTool, scrollerOf, sheet, show, stateLine, textFields, titleField, tool, write, writeTool } from "./pane.js";
import { drawable } from "./sheet.js";
import "./versions.js";
export { flush };
export { itemMenu, moveItem, pickTopic } from "./menu.js";

const el = $("#editor");
export const canEdit = (i) => !publicView && (!i.file || canWriteFile(i));

// ── The sheet ───────────────────────────────────────────────

function status({ kind, status: now }) {
  if (kind === "task") return html`<button type="button" class="ed-check ${now === "done" && "on"}" data-act="ed-toggle" aria-pressed="${now === "done"}">${icon("check", 13)}<span>${now === "done" ? tc("status", "Done") : tc("status", "Open")}</span></button>`;
  return ["question", "decision"].includes(kind) && html`<select id="ed-status" class="ed-status" aria-label="${tc("question", "Status")}">${["open", "active", "done"].map((each) => html`<option value="${each}" ${now === each && "selected"}>${stateLabel(kind, each)}</option>`)}</select>`;
}
/** Writing is offered in words, not only by a click into the text. Tasks have it at their description. */
function writers(i, pane) {
  if (publicView || i.kind === "task") return false;
  if (pane.draft.file) return html`<button type="button" class="btn small" data-act="file-discard">${t("Cancel")}</button><button type="button" class="btn small primary" data-act="file-save" title="${t("Save (Ctrl+S)")}">${t("Save")}</button>`;
  return i.file ? canWriteFile(i) && writeTool("file-write") : [writeTool("ed-write"), readTool(pane, i)];
}
const bar = (i, pane) => html`${kindSign(i, 15)}${status(i)}<span class="ed-gap"></span>${stateLine(pane)}${writers(i, pane)}${pinTool(i)}${tool("ed-menu", "more", t("More actions"), { name: "ed-more" })}${tool("close-editor", "x", t("Close"), { title: t("Close (Esc)") })}`;

/** Where the entry stands: its topics, or for a task its folders and topics. */
function path({ id, kind, parent }) {
  const step = (act, label, more, target = id) => html`<button type="button" data-act="${act}" data-id="${target}" ${more}>${label}</button>`, between = (sign) => html`<span class="sep">${sign}</span>`;
  if (kind !== "task") {
    const ancestors = trail(parent), long = ancestors.length > 12;
    const steps = (long ? ancestors.slice(-10) : ancestors).map((topic, k) => html`${(long || k > 0) && between("›")}${step("ed-topic", topic.title, "", topic.id)}`);
    return long ? [step("ed-topic", ancestors[0].title, "", ancestors[0].id), between("…"), ...steps] : steps;
  }
  const { assignments, folders } = S.data.todos, mine = assignments[id] ?? [];
  return [step("td-assign", mine.length ? folders.filter((folder) => mine.includes(folder.id)).map(({ name }) => name).join(" · ") : t("Inbox"), html`title="${t("Assign folders")}"`), between("·"),
    step("task-topics", topicsOfTask(id).map(({ title }) => title).join(", ") || t("Assign topic"), html`class="ed-topics" title="${t("Assign topics")}"`)];
}
function lead(i) {
  const places = path(i), label = i.kind === "task" ? t("Show in To-dos") : t("Show on the mind map");
  return html`<div class="ed-lead" data-key="lead"><nav class="ed-path" aria-label="${tc("feature", "Location")}">${places.length ? places : html`<span>${S.data.project.name}</span>`}
    ${!(S.data.guide && i.parent === null) && html`<button type="button" class="ed-tree" data-act="show-in-tree" data-id="${i.id}" title="${label}" aria-label="${label}">${icon("tree", 14)}</button>`}</nav>${byline(i)}</div>`;
}
function content(i, pane) {
  const { sources, present, viewer } = here, address = addressField(pane, i);
  return html`${lead(i)}${titleField(pane)}${sources.reference(i)}${!i.file && [address, viewer.linkCard(i)]}${media(i, pane)}
    ${i.kind === "task" && html`<div class="ed-description" data-key="description"><h3>${t("Description")}</h3><button type="button" data-act="ed-write">${icon("edit", 14)} ${t("Edit")}</button><button type="button" data-act="ed-read" ${!i.body.trim() && "disabled"}>${icon("document", 14)} ${t("Preview")}</button></div>`}
    ${present.deckStrip(i)}${!i.file && html`<div class="ed-outline-slot body" data-key="outline"></div>`}${textFields(pane, i)}
    <div class="ref-help" data-key="help"><button type="button" class="link" data-act="insert-reference">${tc("feature", "Reference")}</button> ${t("or enter [[Title]]")}</div>
    <div class="ed-foot" data-key="foot">${i.file && address}${sources.sourcePanel(i)}${fieldsView(i)}${sources.evidencePanel(i)}${linkStrip(i.id, (link) => sources.isEvidence(i, link))}${basisStrip(i)}${
      !i.metadata?.some(({ value }) => value) && html`<button type="button" class="link ed-add-field" data-act="fields" data-id="${i.id}">${t("Add field")}</button>`}</div>`;
}

let later;
/** The outline of the entry's own text: over the formatted text while reading, over the Markdown while writing. */
function mountOutline() {
  const slot = $(".ed-outline-slot.body", el), body = part(pane, "body"), scroller = scrollerOf(pane), inField = textareaTop(body, scroller);
  clearTimeout(later);
  if (slot) outline(slot, {
    source: withoutBasis(body.value), scroller, keepFocus: () => document.activeElement === body,
    target: (line) => { const doc = part(pane, "doc"); return doc ? blockTop(doc, scroller)(line) : inField(line); },
    onJump: (line) => { if (body.hidden) return; const at = startOf(body.value, line); body.focus({ preventScroll: true }); body.setSelectionRange(at, at); },
  });
}
const pane = sheet("ed", el, {
  main: true, bar, content, ...writing,
  leave(draft) { if (!draft.file?.recovered) saveFile(draft); },
  begin(i) {
    document.body.dataset.sheet = viewerKind(i) ? "file" : "text";
    el.dataset.kind = i.kind;
    el.toggleAttribute("data-writable", canWriteFile(i));
  },
  mounted(i) { mountFile(pane, i); mountOutline(); },
  typed() { clearTimeout(later); later = setTimeout(mountOutline, 250); },
});
fileActions(pane);
drawable(el, () => closeEditor());
el.addEventListener("input", (e) => typedFile(e, pane));
el.addEventListener("change", async ({ target }) => { if (target.id === "ed-status" && !await update(pane.id, { status: target.value })) show(pane, item(pane.id)); });

export function render(again = false) {
  rescue();
  const entry = S.open === null ? undefined : item(S.open);
  document.body.classList.toggle("editing", !!entry);
  show(pane, entry, again);
}

// ── Opening and closing ─────────────────────────────────────

/** What the entry was opened from: closing it with the keyboard goes back there. And the frame that will set the focus. */
let opener = null, frame = 0;
function focus(id, select) {
  const i = item(id), title = part(pane, "title"), body = part(pane, "body");
  frame = 0;
  // The first frame of a sheet can be late. Whoever writes by then keeps the cursor.
  if (S.open !== id || (!select && document.activeElement?.matches("#editor :is(input, textarea), #search, #dialog[open] *"))) return;
  if (select || /^(Neue[rs]?|New) /.test(i.title)) { title.focus(); return title.select(); }
  if (i.kind === "source" && !i.url && !i.file) return part(pane, "url").focus();
  const shown = part(pane, "file") ?? (viewerKind(i) ? $(".vw-body", el) : part(pane, "doc"));
  if (shown || i.file && viewerKind(i)) return shown?.focus({ preventScroll: true });
  body.focus();
  body.setSelectionRange(body.value.length, body.value.length);
}
/** Opens an entry at the side; a topic opens with all its contents instead. `select` marks the title, `keepPlace` leaves the mark on the map. */
export async function openItem(id, { select = false, keepPlace = false } = {}) {
  const i = item(id), from = document.activeElement;
  if (!i) return;
  if (isTopic(i)) { closeEditor(false); return go("topic", i.id); }
  if (S.open === null) opener = from && from !== document.body && !from.closest("#editor, #beside, #menu, #dialog, #search-box") ? { from, ...from.dataset } : null;
  if (!keepPlace) S.cursor = i.id;
  S.open = i.id;
  cancelAnimationFrame(frame);
  frame = -1;
  await redraw("editor");
  if (S.open === i.id) frame = requestAnimationFrame(() => focus(i.id, select));
}
export function closeEditor(again = true) {
  if (S.open === null) return;
  // Drawing can take the opener away before the first frame. Escape in between returns to it all the same.
  const { activeElement: active } = document, inside = el.contains(active) || (frame && (active === document.body || active === opener?.from));
  cancelAnimationFrame(frame);
  frame = 0;
  flush();
  S.open = null;
  if (!again) return;
  redraw("editor");
  if (!inside || !opener) return;
  const { from, act, id } = opener;
  (from.isConnected ? from : act && id && $(`#view [data-act="${act}"][data-id="${id}"]`))?.focus({ preventScroll: true });
}
/** Writes the text of the open entry, with the cursor at the start of a line, or where it is being read. */
export const startWriting = (line = null) => write(pane, line === null ? null : { at: startOf(part(pane, "body").value, line) });
/** Saves and shows the text formatted again; false if there is no text to show. */
export const stopWriting = () => read(pane);
/** Opens an entry ready to write in: its file if that is a text, else its own text. */
export async function editItem(id) {
  const i = item(id);
  if (!i || !canEdit(i)) return;
  await openItem(id, { keepPlace: true });
  if (i.file) return editFile(pane);
  requestAnimationFrame(() => { if (S.open === i.id) write(pane); });
}

Object.assign(ACTIONS, {
  /** A reference to a passage opens the file's entry at that page. */
  passage: ({ dataset: { sha, page } }) => {
    const found = S.data.items.filter(({ file }) => file === sha), target = found.find(({ mime }) => mime === "application/pdf") ?? found[0];
    if (!target) return toast(t("The file of this reference does not exist in this project."), "error");
    here.viewer?.seek(target.file, Number(page));
    return openItem(target.id);
  },
  gallery: ({ dataset: { id } }) => openItem(Number(id), { keepPlace: true }), "close-editor": () => closeEditor(), "ed-topic": (button) => ACTIONS.follow(button),
  "ed-toggle": () => { const { id, status: now } = item(S.open); return update(id, { status: now === "done" ? "open" : "done" }); },
});
