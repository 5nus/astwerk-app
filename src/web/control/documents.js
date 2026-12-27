// Vision and working rules: two long texts, read calmly and written in the
// same place. A draft outlives every new drawing and every change from
// outside, and saving never replaces what somebody else has saved meanwhile.
import { $, $$, ACTIONS, S, api, date, formatDate, go, guard, headingsOf, html, icon, markdown, moves, msg, outlineTree, publicView, reload, rich, scoped, serverText, stored, t, tn, toast, worthOutline } from "../core.js";
import { blockTop, headingAt, textareaTop } from "../core/outline.js";
import { readingTime } from "./figures.js";
import { button, fold, joined, repaint, slot } from "./state.js";
import { TEMPLATES } from "./templates.js";

const DOCS = {
  vision: { title: msg("Vision"), lede: msg("What the project should become."), placeholder: msg("What should this project achieve? …"),
    empty: msg("Describe in a few sentences what should be created, for whom and how to recognize success. The vision applies to everyone working on this project – including AI apps.") },
  rules: { title: msg("Working rules"), lede: msg("How work on the project is done."), placeholder: msg("## How we work\n\n- …"),
    empty: msg("Define which standards apply, how work is reviewed and who approves what. A template helps you start; every line can be changed or deleted.") },
};

// ── The texts ───────────────────────────────────────────────

/** Text and revision come from one answer; the journal only knows who wrote it. */
async function readVision(project) {
  const [{ vision, revision }, log] = await Promise.all([api("GET", `/api/projects/${project}/context/vision`), api("GET", `/api/projects/${project}/journal?type=vision&limit=1`).catch(() => null)]), { at, actor } = log?.events[0] ?? {};
  return { body: vision, revision, at, by: actor };
}
export const visionSlot = () => { const { id, rev } = S.data.project; return slot("vision", rev, () => readVision(id)); };
/** The project has no place for working rules yet, so they stay in this browser. */
const rulesKey = (project) => scoped(`astwerk:rules-draft:${project}`);
export const rulesText = () => stateOf("rules").draft ?? stored.get(rulesKey(S.data.project.id)) ?? "";
export const visionDraft = () => stateOf("vision").draft;

/** Per document and project: `writing`, `saving`, the `draft`, the stored text it began with (`base`), a `conflict` with what is stored now, and the `line` of the section in view. */
const states = new Map();
function stateOf(kind) {
  const project = S.data.project.id, key = `${kind}:${project}`;
  if (!states.has(key)) states.set(key, { kind, project, writing: false, draft: null });
  return states.get(key);
}
function change(own, text) {
  if (own.kind === "rules") stored.set(rulesKey(own.project), text);
  else if (own.draft === null) own.base = visionSlot().value;
  // Whoever takes everything back has no draft.
  own.draft = own.kind === "vision" && text === own.base.body ? null : text;
}
const set = (own, change) => { Object.assign(own, change); repaint(); }, settle = (own) => set(own, { draft: null, conflict: null, writing: false });
// E can arrive before the first answer. A different section or project gets a new body.
const focusOnLoad = new WeakMap();
/** Opens the field, also from the overview. */
async function edit(kind, text) {
  const own = stateOf(kind);
  if (text !== undefined) change(own, text);
  set(own, { writing: true });
  if (S.section !== kind) await go("control", kind);
  const body = $(`.cc-body[data-key="${kind}"]`);
  if (!body || own.project !== S.data?.project.id) return;
  const field = $(".cc-write", body);
  if (field) field.focus({ preventScroll: true });
  else if ($(':scope > [role="status"]', body)) focusOnLoad.set(body, document.activeElement);
}
async function save(own, over) {
  if (own.kind !== "vision" || own.saving || own.draft === null) return;
  const { project, draft } = own, seen = visionSlot(), { body } = (over && own.conflict) || own.base;
  set(own, { saving: true });
  try {
    for (let tries = 0; ; tries++) {
      const now = await readVision(project);
      // Stored, perhaps by an earlier try whose answer was lost.
      if (now.body === draft) { seen.value = now; break; }
      if (now.body !== body) { own.conflict = now; return; }
      if (tries === 3) throw new Error(t("The project is changing continuously right now. Please save again in a moment."));
      // The server refuses as soon as anything in the project has changed.
      await api("PUT", `/api/projects/${project}/context/vision`, { vision: draft, expected_revision: now.revision, confirmed: true }).catch((error) => { if (error.status !== 409) throw error; });
    }
    settle(own);
    toast(t("Vision saved"));
    if (S.data?.project.id === project) await reload();
  } finally { set(own, { saving: false }); }
}

// ── On the page ─────────────────────────────────────────────

function changed({ at, by }) {
  if (!at) return "";
  const today = new Date(at).toDateString() === new Date().toDateString(), vars = { when: today ? formatDate(at, { hour: "2-digit", minute: "2-digit" }) : date(at), name: serverText(by) };
  if (today) return by ? t("changed today at {when} by {name}", vars) : t("changed today at {when}", vars);
  return by ? t("changed on {when} by {name}", vars) : t("changed on {when}", vars);
}
const note = () => html`<p class="cc-note">${icon("lock", 14)}<span>${t("For now, working rules stay as a draft in this browser. They are not part of the project yet.")}</span></p>`;
function start(doc) {
  const way = (act, sign, title, text, template) => button(act, html`${icon(sign, 16)}<span><b>${t(title)}</b><small>${t(text)}</small></span>`, { doc, template }, "cc-start", html`role="listitem"`);
  return html`<div class="cc-empty-doc"><p class="cc-empty-text">${t(DOCS[doc].empty)}</p>
    ${!publicView && html`<div class="cc-starts" role="list">${way("cc-edit", "edit", msg("Start blank"), msg("Free text, Markdown supported"))}${TEMPLATES[doc].map(({ key, title, text }) => way("cc-template", "document", title, text, key))}</div>`}${doc === "rules" && note()}</div>`;
}
const conflict = ({ body, by }) => html`<section class="cc-conflict" role="alert">
  <p><b>${by ? t("The vision has been saved in the meantime – by {name}.", { name: serverText(by) }) : t("The vision has been saved in the meantime.")}</b> ${t("Your draft is kept. Decide which version should apply.")}</p>
  ${fold("conflict", t("Read saved version"), html`<div class="md cc-prose small">${body.trim() ? markdown(body) : html`<p><em>${t("Empty")}</em></p>`}</div>`)}
  <div class="row-btns">${button("cc-take-theirs", t("Use saved version"), { doc: "vision" })}${button("cc-save", t("Save my draft"), { doc: "vision", force: 1 }, "btn small primary")}</div></section>`;
function outline({ kind: doc, line: here }, headings) {
  const branch = (nodes, depth = 0) => html`<ol>${nodes.map(({ line, text, children }) => html`<li>${button("cc-jump", text, { doc, line }, `cc-toc-item ${line === here ? "on" : ""}`, html`style="--lv:${depth}" ${line === here && html`aria-current="location"`}`)}${children.length > 0 && branch(children, depth + 1)}</li>`)}</ol>`;
  // Beside the text it is always open, above it only when asked for.
  return fold(`outline:${doc}`, html`${icon("menu", 14)} ${t("Outline")}`, html`<nav aria-label="${t("Outline: {title}", { title: t(DOCS[doc].title) })}">${branch(outlineTree(headings))}</nav>`, "cc-toc", $("#view").clientWidth > 1080);
}
function hint(local) {
  const key = (name) => html`<kbd>${name}</kbd>`, esc = key("Esc");
  return html`<p class="cc-write-hint">Markdown: <code>${t("## Section")}</code> · <code>${t("- List")}</code> · <code>${t("**bold**")}</code> · <code>[Link](https://…)</code> · ${local ? rich("{esc} to read", { esc }) : rich("{ctrl} {s} saves, {esc} to read", { ctrl: key(t("Ctrl")), s: key("S"), esc })}</p>`;
}

/** `data`: { body, at, by }, for the working rules only their text. */
export function documentPart(doc, data) {
  const own = stateOf(doc), { lede, placeholder } = DOCS[doc], title = t(DOCS[doc].title), local = doc === "rules";
  // What somebody else has saved in the same words is no draft any more.
  if (!local && own.draft === data.body) Object.assign(own, { draft: null, conflict: null });
  const { writing, saving } = own, text = own.draft ?? data.body, filled = !!text.trim(), unsaved = !local && own.draft !== null, bare = !filled && !writing, { words, minutes } = readingTime(text), headings = headingsOf(text);
  const meta = joined(filled && tn(words, "{n} word", "{n} words"), filled && t("{minutes} min read", { minutes }), unsaved ? t("Unsaved changes") : local ? filled && t("Draft in this browser") : changed(data));
  const mode = (act, label, on, more) => button(act, label, { doc }, on ? "on" : "", html`aria-pressed="${on}" ${more}`), wait = saving && "disabled", discard = (label) => button("cc-discard", label, { doc }, "btn small ghost", wait);
  return html`<article class="cc-doc ${writing && "writing"}" data-doc="${doc}" aria-labelledby="cc-doc-${doc}">
    <header class="cc-doc-head"><div class="cc-doc-title"><h2 id="cc-doc-${doc}">${title}</h2><p>${t(lede)}</p></div>${
      !publicView && !bare && html`<div class="seg cc-mode" role="group" aria-label="${t("View")}">${mode("cc-read", t("Read"), !writing)}${mode("cc-edit", t("Edit"), writing, html`title="${t("Edit (E)")}"`)}</div>`}</header>
    ${!bare && meta && html`<p class="cc-doc-meta ${(unsaved || local) && "draft"}">${meta}</p>`}${own.conflict && conflict(own.conflict)}
    ${bare ? start(doc) : html`<div class="cc-doc-grid">${writing
      ? html`<div class="cc-doc-main"><textarea class="cc-write" ${saving && "readonly"} id="cc-write-${doc}" data-doc="${doc}" spellcheck="true" aria-label="${t("Edit {title}", { title })}" placeholder="${t(placeholder)}">
${text}</textarea>${hint(local)}</div>`
      : html`<div class="cc-doc-main"><div class="md cc-prose" id="cc-prose-${doc}">${markdown(text)}</div></div>`}${worthOutline(headings, text.length) && outline(own, headings)}</div>
    ${local && filled && html`${note()}<div class="cc-savebar quiet"><span>${t("Draft in this browser")}</span>${discard(t("Discard draft"))}</div>`}
    ${unsaved && html`<div class="cc-savebar" data-key="${writing ? "writing" : "reading"}" role="region" aria-label="${t("Save changes")}"><span>${saving ? t("Saving …") : t("Unsaved changes")}</span>${discard(t("Discard"))}${button("cc-save", t("Save"), { doc }, "btn small primary", wait)}</div>`}`}</article>`;
}

// ── The outline beside the text ─────────────────────────────

const places = new WeakMap();
/** Where the heading behind a line of the outline stands: in the field, or in the formatted text. */
function placeOf(el) {
  const { doc, line } = el.dataset, scroller = el.closest(".cc"), field = $(`#cc-write-${doc}`), text = field ?? $(`#cc-prose-${doc}`);
  if (!places.has(text)) places.set(text, (field ? textareaTop : blockTop)(text, scroller));
  return places.get(text)(Number(line));
}
/** Marks the section somebody reads. At the very end that is the last one. */
function mark() {
  const lines = S.data ? $$(".cc-toc-item") : [];
  if (!lines.length) return;
  const { scrollTop, clientHeight, scrollHeight } = lines[0].closest(".cc"), own = stateOf(lines[0].dataset.doc), end = scrollTop + clientHeight >= scrollHeight - 2;
  const here = end ? lines.at(-1) : headingAt(lines, placeOf, scrollTop + 120), line = here && Number(here.dataset.line);
  if (line !== own.line) set(own, { line });
}
let pause = 0;
const follow = (wait) => { clearTimeout(pause); pause = setTimeout(mark, wait); };
// Measure the actual wrapping, including the empty line after a trailing newline.
// Keep the document at its current position while allowing the field to shrink.
function fit(field, top) {
  const page = field.closest(".cc");
  top ??= page.scrollTop;
  field.style.height = "auto";
  const height = field.scrollHeight;
  if (height > field.clientHeight) field.style.height = `${height + field.offsetHeight - field.clientHeight}px`;
  page.scrollTop = top;
}
// Observe the fixed viewport. Changing the height of the field itself must
// never schedule another measurement in the same frame.
const resize = new ResizeObserver(entries => {
  for (const { target } of entries) {
    const field = $(".cc-write", target);
    if (target.isConnected && field) fit(field);
    else resize.unobserve(target);
  }
});
/** Finding all headings in a long field takes a while: whoever writes does not wait for it. */
export function followOutline(top) {
  const body = $(".cc-body"), field = $(".cc-write", body);
  if (focusOnLoad.has(body) && (field || !$(':scope > [role="status"]', body))) {
    const previous = focusOnLoad.get(body);
    focusOnLoad.delete(body);
    if (previous === document.activeElement) field?.focus({ preventScroll: true });
  }
  if (field) {
    resize.observe(field.closest(".cc"));
    fit(field, top);
  }
  follow(field ? 250 : 0);
}
document.addEventListener("scroll", ({ target }) => { if (target.matches?.(".cc")) follow(0); }, { capture: true, passive: true });

// ── Writing ─────────────────────────────────────────────────

document.addEventListener("input", ({ target: field }) => {
  if (!field.matches(".cc-write")) return;
  change(stateOf(field.dataset.doc), field.value);
  repaint();
});
/** Ctrl+S or Ctrl+Enter saves, Escape goes back to reading. Tells whether it was one of them. */
export function documentKey(e) {
  const own = e.target.matches?.(".cc-write") && stateOf(e.target.dataset.doc), key = e.key.toLowerCase();
  if (own && key === "escape" && !e.isComposing) set(own, { writing: false });
  else if (own && (e.ctrlKey || e.metaKey) && (key === "s" || key === "enter")) guard(save)(own);
  else return false;
  return true;
}
addEventListener("beforeunload", (e) => { if ([...states.values()].some(({ kind, draft }) => kind === "vision" && draft !== null)) e.preventDefault(); });
// Another window writes the same rules.
addEventListener("storage", ({ key }) => { if (S.data && key === rulesKey(S.data.project.id)) set(stateOf("rules"), { draft: null }); });

Object.assign(ACTIONS, {
  "cc-edit": ({ dataset }) => edit(dataset.doc), "cc-edit-in": ({ dataset }) => edit(dataset.doc),
  "cc-template": ({ dataset }) => edit(dataset.doc, t(TEMPLATES[dataset.doc].find(({ key }) => key === dataset.template).body)),
  "cc-read": ({ dataset }) => set(stateOf(dataset.doc), { writing: false }), "cc-save": guard(({ dataset }) => save(stateOf(dataset.doc), dataset.force)),
  "cc-discard"({ dataset }) { const own = stateOf(dataset.doc); if (own.kind === "rules") stored.set(rulesKey(own.project), ""); settle(own); },
  "cc-take-theirs"() { const own = stateOf("vision"); visionSlot().value = own.conflict; settle(own); },
  "cc-jump"(el) { const top = placeOf(el); if (top !== null) el.closest(".cc").scrollTo({ top: Math.max(0, top - 24), behavior: moves() ? "smooth" : "auto" }); },
});
