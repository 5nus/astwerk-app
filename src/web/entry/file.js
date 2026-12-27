// The file of an entry: shown in its viewer or as text, and written where it
// is shown if it is a text. Unlike the words of the entry it is saved in one
// go, by the button, Ctrl+S, Esc or on leaving: every save is a version of the
// file, and half-typed JSON would be refused.
import { $, ACTIONS, S, api, draw, fileUrl, guard, html, icon, isImage, item, language, markdown, notice, openDialog, publicView, reason, reload, retryable, serverText, t, viewerKind } from "../core.js";
import { blockTop, mountOutline } from "../core/outline.js";
import { here } from "../parts.js";
import { locate, markedIn, placeAt, placeOf } from "./cursor.js";
import { fileChanged, keep, later } from "./drafts.js";
import { hold, part, refresh, show } from "./pane.js";

const isMarkdown = ({ mime, fileName }) => /^text\/(x-)?markdown$/.test(mime ?? "") || /\.(md|markdown)$/i.test(fileName ?? "");
const READABLE = /^(text\/|application\/(json|xml|yaml|x-tex|x-bibtex)$|application\/vnd\.(openxmlformats-officedocument|oasis\.opendocument)\.)/, OPEN_DOCUMENT = /^application\/vnd\.oasis\.opendocument\./;
const EDITABLE = /^(text\/(plain|markdown|csv|tab-separated-values|html)|application\/(json|xml|yaml|x-tex|x-bibtex))$/;
export const canWriteFile = (i) => !publicView && !!i?.file && EDITABLE.test(i.mime ?? "");

// ── Shown ───────────────────────────────────────────────────

/** The texts of files by their checksum, the last ones asked for. */
const texts = new Map(), asked = new WeakMap(), KEPT = 20;
const wordsOf = (i) => texts.get(i.file)?.text?.trim();
export const fileLink = (i) => html`<a class="ed-file" data-key="file" href="${fileUrl(i)}" target="_blank" rel="noopener">${icon("file", 20)}<span><b>${i.fileName}</b><small>${i.mime ?? t("File")}</small></span>${icon("download", 16)}</a>`;
/** The place the text of a file is shown in; `quiet` keeps it hidden until there is one. */
export const fileText = (i, quiet = false) => { const more = html`data-key="text" data-text-of="${i.id}" aria-label="${t("File contents")}" ${quiet && !wordsOf(i) && "hidden"}`; return isMarkdown(i) ? html`<div class="ed-filetext md" data-md ${more}></div>` : html`<pre class="ed-filetext" ${more}></pre>`; };

function gallery(i) {
  const images = S.data.items.filter((entry) => viewerKind(entry) === "image").sort((a, b) => b.updated.localeCompare(a.updated)), at = images.findIndex(({ id }) => id === i.id), total = images.length;
  const step = (by, label, sign) => { const { id, title } = images.at((at + by) % total); return html`<button type="button" class="vw-tool" data-act="gallery" data-id="${id}" aria-label="${label}" title="${title}">${icon(sign)}</button>`; };
  return total > 1 && html`<nav class="gallery" aria-label="${t("Images in the project")}">${step(-1, t("Previous image"), "back")}${t("{position} of {total}", { position: at + 1, total })}${step(1, t("Next image"), "chevron")}</nav>`;
}
/** What the sheet shows of a file. */
export function media(i, { draft }) {
  const kind = viewerKind(i), url = i.file && fileUrl(i), known = texts.get(i.file), note = (words) => html`<p class="vw-note">${words}</p>`;
  if (draft.file) return html`${draft.file.recovered && html`<p class="hint" role="status">${t("Recovered file draft. Review it and choose Save to apply it.")}</p>`}
    ${draft.file.file !== i.file && html`<p class="hint" role="status">${t("The file changed elsewhere")}</p>`}
    ${draft.file.conversion && html`<p class="hint" role="status">${t("This table uses Windows-1252. Saving changes converts it to UTF-8.")}</p>`}
    <textarea id="ed-file" class="ed-file-text" spellcheck="${String(isMarkdown(i) || i.mime === "text/plain")}" aria-label="${t("Text of the file: {name}", { name: i.fileName })}"></textarea>`;
  if (!i.file) return false;
  if (kind === "image") return here.viewer.viewer(i, gallery(i));
  if (kind) return here.viewer.viewer(i);
  if (isImage(i)) return html`<figure class="ed-media" data-key="file"><a href="${url}" target="_blank" rel="noopener" title="${t("Open in full size")}"><img src="${url}" alt="${i.title}"></a></figure>`;
  if (!isMarkdown(i) && !READABLE.test(i.mime ?? "")) return html`${fileLink(i)}${notice({ title: t("No preview for this file format"), detail: t("The file can be opened and downloaded.") })}`;
  return html`${fileLink(i)}${isMarkdown(i) ? html`<div class="ed-outline-slot file" data-key="file-outline"></div>` : OPEN_DOCUMENT.test(i.mime) && note(t("Astwerk shows the text of OpenDocument files. Layout, images and sheets are in the original."))}
    ${known?.error && !wordsOf(i) ? notice({ tone: "error", title: t("Preview not available"), detail: serverText(known.error) }) : fileText(i)}${known?.truncated && note(t("Only the beginning is shown; the rest is in the original."))}`;
}

const outlines = new WeakMap();
/** Keeps the outline above a text up to date; it is only made anew where the text changed. */
export function outline(slot, options) {
  const { source } = options, key = `${language()}\n${source}`;
  if (draw(slot, "")) outlines.set(slot, { nav: mountOutline(slot, options), key });
  const now = outlines.get(slot);
  if (now.key === key) return now.nav.refresh();
  now.key = key;
  now.nav.update(source);
}
/** Fills the place of a file with its text, once that is here. */
export async function mountText(pane, i) {
  const place = $("[data-text-of]", pane.el), known = texts.get(i.file), words = wordsOf(i);
  if (!place) return;
  if (known) {
    const md = isMarkdown(i) && words;
    draw(place, md ? markdown(known.text) : html`${words || t("The file contains no text.")}`);
    const slot = md && $(".ed-outline-slot.file", pane.el);
    if (slot) outline(slot, { source: known.text, scroller: place, target: blockTop(place, place) });
    return;
  }
  if (asked.get(place) === i.file) return;
  asked.set(place, i.file);
  draw(place, here.viewer.waitingSheet("text", t("Loading contents …")));
  try {
    texts.set(i.file, await api("GET", `/api/items/${i.id}/text`));
    if (texts.size > KEPT) texts.delete(texts.keys().next().value);
    refresh(({ id }) => item(id).file === i.file);
  } catch (error) {
    draw(place, notice({ tone: "error", title: t("Preview not available"), detail: reason(error), retry: retryable(error) }));
    const retry = $("[data-retry]", place);
    if (retry) retry.onclick = () => { asked.delete(place); mountText(pane, i); };
  }
}

// ── Written ─────────────────────────────────────────────────

/** The line of the file behind a line of what is shown: blank lines at its start are left out there, and a record of a table can take several. */
function lineIn(text, line, shown) {
  if (shown.matches("pre")) return line + text.slice(0, text.search(/\S|$/)).split("\n").length - 1;
  if (!shown.matches(".vw-body")) return line;
  let at = 0, quoted = false;
  if (/^sep=.\n/i.test(text)) line++;
  for (const c of text) {
    if (line < 1) break;
    if (c === '"') quoted = !quoted;
    if (c === "\n") { at++; line -= Number(!quoted); }
  }
  return at;
}
/** Opens the file to write in, at a `place` of what is `shown` of it. Resolves with the field. */
async function writeFile(pane, place = null, shown = null) {
  const { draft, key, id } = pane;
  if (!canWriteFile(item(id))) return null;
  if (!draft.file) {
    const { text, file, conversion } = await api("GET", `/api/items/${id}/source`);
    if (pane.key !== key) return null;
    draft.file ??= { file, base: text, text, conversion };
    keep(draft);
  }
  show(pane, item(id), true);
  const field = part(pane, "file");
  if (place) place.line = lineIn(field.value, place.line, shown);
  const at = place ? placeOf(field.value, place) : 0;
  field.focus({ preventScroll: true });
  field.setSelectionRange(at, at);
  if (place) hold(field, field, place.y); else field.scrollTop = 0;
  return field;
}
/** Ends the writing and shows the file as it is stored. */
function end(draft) {
  draft.file = null;
  keep(draft);
  refresh((pane) => pane.draft === draft);
}
async function store(draft) {
  const { id, project, generation, created, file: open } = draft, { text } = open, url = `/api/items/${id}/source`;
  const send = file => api("PUT", url, { text, file, generation, project, created }, undefined, generation);
  const unchanged = () => draft.file === open && open.text === text && generation === S.data?.generation && project === S.data?.project.id;
  if (text !== open.base) {
    let saved;
    try { saved = await send(open.file); }
    catch (error) {
      if (error.status !== 409 || error.details?.id !== id || error.details.project !== draft.project || draft.generation !== S.data?.generation) throw error;
      const now = await api("GET", url);
      if (!unchanged() || $("#dialog").open) throw error;
      const choice = now.text === text ? "same" : await openDialog(html`<h2>${t("The file changed elsewhere")}</h2>
        <p>${t("Your text is based on an older version. Overwriting keeps the newer version in the version history.")}</p>
        <p>${t("On the board")}</p><pre>${now.text}</pre><p>${t("Your draft")}</p><pre>${text}</pre>
        <div class="actions"><button class="btn" value="cancel" autofocus>${t("Cancel")}</button><button class="btn" value="discard">${t("Discard draft")}</button><button class="btn danger" value="save">${t("Overwrite file")}</button></div>`, true);
      if (choice === "discard") {
        await reload();
        if (unchanged()) end(draft);
        return;
      }
      if (!["same", "save"].includes(choice)) return;
      if (!unchanged()) throw error;
      // The confirmation applies to this submission alone. A failed
      // overwrite must leave the draft based on its original file.
      saved = choice === "same" ? now : await send(now.file);
    }
    Object.assign(open, { file: saved.file, base: text, conversion: saved.conversion });
    keep(draft);
    await reload();
  }
  // What was typed while it was being saved stays open.
  if (open.text === open.base) end(draft); else later(draft);
}
export const saveFile = guard((draft) => { const open = draft.file; return open && (open.saving ??= store(draft).finally(() => { open.saving = null; })); });

/** The keys typed on marked text of a file until its source is here. */
let keys = null;
async function strike(pane, place, shown) {
  try {
    const field = await writeFile(pane, place, shown), found = field && locate(field.value, place);
    if (!found) return;
    field.setSelectionRange(...found);
    for (const { key, ctrlKey, metaKey } of keys) if (!ctrlKey && !metaKey) {
      const { selectionStart: from, selectionEnd: to } = field;
      field.setRangeText(key.length > 1 ? "" : key, key === "Backspace" && from === to ? Math.max(0, from - 1) : from, to, "end");
    }
    field.dispatchEvent(new Event("input", { bubbles: true }));
  } finally { keys = null; }
}

/** What the sheet does with a file, for `sheet()`. */
export const writing = {
  clicked(e, pane) {
    const shown = e.target.closest(".ed-filetext, .vw-table .vw-body");
    if (shown) guard(writeFile)(pane, placeAt(shown, e), shown);
  },
  marked(e, pane) {
    const shown = $(".ed-filetext", pane.el), place = keys ? null : canWriteFile(item(pane.id)) && markedIn(shown);
    if (!keys && !place) return false;
    e.preventDefault();
    e.stopPropagation();
    if (keys) keys.push(e); else { keys = [e]; guard(strike)(pane, place, shown); }
    return true;
  },
  pressed(e, { draft }) {
    if (e.target.id !== "ed-file" || !(e.key === "Escape" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s"))) return false;
    e.preventDefault();
    e.stopPropagation();
    saveFile(draft);
    return true;
  },
};
/** Opens the file of the entry in a sheet to write in. */
export const editFile = guard((pane) => writeFile(pane));
export const fileActions = (pane) => Object.assign(ACTIONS, {
  "file-write": () => editFile(pane),
  "file-save": () => saveFile(pane.draft),
  "file-discard": () => {
    const { draft } = pane;
    if (draft.file?.saving || (fileChanged(draft) && !window.confirm(t("Discard draft") + "?"))) return;
    end(draft);
  },
});
export function mountFile(pane, i) {
  const field = part(pane, "file");
  if (field && field !== document.activeElement && field.value !== pane.draft.file.text) field.value = pane.draft.file.text;
  mountText(pane, i);
}
export function typedFile({ target: field }, { draft }) {
  if (field.id !== "ed-file") return;
  draft.file.text = field.value;
  keep(draft);
  later(draft);
}
