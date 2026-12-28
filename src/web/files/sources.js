// Sources in the sheet of an open entry: what is known about one, and how it is
// filled in or looked up. Everything is read from the entry; there is no second
// list.
import { $$, ACTIONS, S, api, ask, guard, html, icon, item, patchEntry, reload, t, tc, toast, update } from "../core.js";
import { here } from "../parts.js";
import { citation, dateName, isSource, joined, people, typeName, typedDate, typedName, types, unknown } from "./bibliography.js";
import { openOverview } from "./overview.js";

/** An action on what a button names. What somebody is still writing is saved first: it is no change in the meantime. */
const on = (run) => guard(async (el) => { await here.editor?.flush(); return run(Number(el.dataset.id), el); });
/** Saves details of a source. An unrelated edit may be retried after a warning.
 * A changed detail is never accepted as a basis, even if it is first touched on a later retry. */
function saver(id) {
  const base = item(id), { project, generation } = S.data;
  let revision = base.item_revision;
  return async (bibliography) => {
    const current = item(id), conflict = () => new Error(t("The entry has changed in the meantime. Copy your draft and reopen the entry to review the current version."));
    if (!current || S.data.project.id !== project.id || S.data.generation !== generation || current.created !== base.created) throw conflict();
    if (current.item_revision !== base.item_revision && Object.keys(bibliography).some((key) => JSON.stringify(current.bibliography?.[key]) !== JSON.stringify(base.bibliography?.[key]))) throw conflict();
    try {
      const { known } = await patchEntry(id, { bibliography, expected_revision: revision });
      await reload(undefined, known);
    } catch (error) {
      if (error.status !== 409) throw error;
      await reload();
      revision = item(id)?.item_revision;
      throw new Error(t("The entry has changed in the meantime. Review the current version before trying again."));
    }
  };
}

// ── What is known about a source ────────────────────────────

/** Right below the title: who wrote it, when and where. */
export function reference({ bibliography: bib = {} }) {
  const { "container-title": container, publisher, page } = bib, who = people(bib.author ?? bib.editor);
  if (!who.length && !bib.issued && !container) return false;
  const names = who.length > 3 ? t("{names} and others", { names: who.slice(0, 3).join(", ") }) : who.join(", ");
  return html`<p class="src-cite">${names && html`<b>${names}</b>`}<span>${joined([dateName(bib.issued), typeName(bib.type), joined([container, joined([bib.volume, bib.issue], "/")], " "), publisher !== container && publisher, page && t("pages {pages}", { pages: page })])}</span></p>`;
}

const opened = new Set();
document.addEventListener("toggle", ({ target }) => { if (target.matches?.(".src-panel")) opened[target.open ? "add" : "delete"](Number(target.dataset.source)); }, true);
export const hasSourcePanel = isSource;
export function sourcePanel(entry) {
  const { id, url, bibliography: bib = {} } = entry, linked = /^https?:\/\/(?:dx\.)?doi\.org\/(10\..+)$/i.exec(url ?? "")?.[1], doi = bib.DOI ?? linked;
  // What every source should say is listed even if it is missing.
  const rows = [[t("Authors"), people(bib.author).join("; "), true], [t("Published"), dateName(bib.issued), true], [t("Publication type"), typeName(bib.type), true], [t("Publisher or imprint"), bib.publisher, true],
    [t("Editors"), people(bib.editor).join("; ")], [t("Published in"), bib["container-title"]], [t("Volume/issue"), joined([bib.volume, bib.issue], " / ")], [t("Pages"), bib.page],
    ["DOI", doi && html`<a href="https://doi.org/${bib.DOI ? encodeURI(doi) : doi}" target="_blank" rel="noopener">${doi}</a>`, true], ["ISBN", bib.ISBN], [t("Accessed"), dateName(bib.accessed), true]];
  return isSource(entry) && html`<details class="src-panel" data-source="${id}" ${opened.has(id) && "open"}>
    <summary>${icon("chevron", 13)}<span>${t("Source information")}</span><small>${citation(bib) || t("No details yet")}</small></summary>
    <dl>${rows.map(([label, value, always]) => (value || always) && html`<dt>${label}</dt><dd class="${!value && "unknown"}">${value || unknown()}</dd>`)}</dl>
    <div class="src-actions">
      <button type="button" class="btn small" data-act="src-edit" data-id="${id}">${icon("edit", 13)} ${t("Edit")}</button>
      ${(url || doi) && html`<button type="button" class="btn small ghost" data-act="src-fetch" data-id="${id}" title="${t("Look up publication details using the DOI or the source page.")}">${icon("download", 13)} ${t("Fetch details")}</button>`}
    </div></details>`;
}

const labels = () => ({ author: t("Authors"), editor: t("Editors"), issued: tc("detail", "Date"), type: t("Publication type"), publisher: t("Publisher"), "container-title": t("Published in"), volume: t("Volume"), issue: t("Issue"), page: t("Pages"),
  DOI: "DOI", ISBN: "ISBN", ISSN: "ISSN", accessed: t("Accessed"), abstract: tc("detail", "Summary"), language: t("Language") });
/** A detail as somebody would type it: one person per line, a date by its numbers. */
const typed = (value) => (Array.isArray(value) ? value.map(typedName).join("\n") : typeof value === "object" ? typedDate(value) : String(value ?? "")).trim();

async function editSource(id) {
  const save = saver(id), bib = item(id).bibliography ?? {}, words = labels(), kinds = types(), empty = unknown();
  if (bib.type) kinds[bib.type] ??= bib.type;
  const field = (key, label = words[key], hint = empty) => html`<label class="field"><span>${label}</span><input data-bib="${key}" value="${typed(bib[key])}" placeholder="${hint}" autocomplete="off"></label>`;
  const names = (key) => html`<label class="field"><span>${words[key]} <small>${t("one person per line: surname, first name")}</small></span><textarea data-bib="${key}" rows="2" placeholder="${empty}">${typed(bib[key])}</textarea></label>`;
  await ask(t("Source information"), html`<p class="hint">${t("All fields are optional. Empty fields will show “{unknown}”.", { unknown: empty })}</p>
    ${names("author")}
    <div class="src-grid">
      <label class="field"><span>${words.type}</span><select data-bib="type"><option value="">${empty}</option>${Object.entries(kinds).map(([type, label]) => html`<option value="${type}" ${type === bib.type && "selected"}>${label}</option>`)}</select></label>
      ${field("issued", t("Published"), t("YYYY-MM-DD, YYYY-MM or YYYY"))}${field("publisher", t("Publisher or imprint"))}${field("container-title", t("Magazine, book or website"))}
      ${["volume", "issue", "page", "DOI", "ISBN"].map((key) => field(key))}${field("accessed", t("Access date"), t("YYYY-MM-DD"))}
    </div>
    ${names("editor")}`, t("Save"), { wide: true, async save() {
    const patch = {};
    for (const { dataset: { bib: key }, localName, value } of $$("#dialog [data-bib]")) {
      const text = value.trim(), known = (line) => bib[key]?.find((name) => typedName(name) === line) ?? line;
      // Only what somebody changed is sent, and a name nobody touched keeps the parts a line cannot show.
      if (text !== typed(bib[key])) patch[key] = text ? (localName === "textarea" ? text.split(/\s*\n\s*/).map(known) : text) : null;
    }
    if (!Object.keys(patch).length) return;
    opened.add(id);
    await save(patch);
  } });
}
async function fetchDetails(id, button) {
  button.disabled = true;
  try {
    const { added, suggestedTitle } = await api("POST", `/api/items/${id}/metadata`, {});
    opened.add(id);
    if (added.length) await reload();
    if (suggestedTitle && await ask(t("Use the publication title?"), html`<p>${suggestedTitle}</p>`, t("Apply"), { cancel: t("Keep your own title") })) await update(id, { title: suggestedTitle });
    toast(added.length ? t("Added: {details}", { details: added.map((key) => labels()[key] ?? key).join(", ") }) : t("No new information was found."));
  } finally { button.disabled = false; }
}

Object.assign(ACTIONS, {
  "sources-overview": guard(openOverview),
  "src-edit": on(editSource),
  "src-fetch": on(fetchDetails),
});
