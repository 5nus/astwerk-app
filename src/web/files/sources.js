// Sources and what rests on them, in the sheet of an open entry: the details of
// a source, what supports a finding or a decision, how sure it is and what
// replaced it. Everything is read from the entries; there is no second list.
import { $, $$, ACTIONS, S, api, ask, byName, guard, html, hueOf, icon, item, kindIcon, kindName, openDialog, patchEntry, pathOf, reload, t, tc, toast, update } from "../core.js";
import { hasCertainty } from "../../shared/vocabulary.mjs";
import { here } from "../parts.js";
import { citation, dateName, isSource, joined, people, typeName, typedDate, typedName, types, unknown } from "./bibliography.js";
import { openOverview } from "./overview.js";

/** An action on what a button names. What somebody is still writing is saved first: it is no change in the meantime. */
const on = (run) => guard(async (el) => { await here.editor?.flush(); return run(Number(el.dataset.id), el); });
/** An unrelated edit may be retried after a warning. A changed field is
 * never accepted as a basis, even if it is first touched on a later retry. */
function saver(id) {
  const base = item(id), { project, generation } = S.data;
  let revision = base.item_revision;
  return async (patch) => {
    const current = item(id), conflict = () => new Error(t("The entry has changed in the meantime. Copy your draft and reopen the entry to review the current version."));
    if (!current || S.data.project.id !== project.id || S.data.generation !== generation || current.created !== base.created) throw conflict();
    if (current.item_revision !== base.item_revision) {
      const overlaps = patch.bibliography
        ? Object.keys(patch.bibliography).some(key => JSON.stringify(current.bibliography?.[key]) !== JSON.stringify(base.bibliography?.[key]))
        : current.successor !== base.successor;
      if (overlaps) throw conflict();
    }
    try {
      const { known } = await patchEntry(id, { ...patch, expected_revision: revision });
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
    await save({ bibliography: patch });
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

// ── What supports a finding or a decision ───────────────────

/** Links the panel lists itself; the strip of links leaves them out. */
export const isEvidence = ({ id, kind }, { to, relation }) => relation === "supports" && to === id && hasCertainty(kind);
const evidenceOf = (entry) => S.data.links.filter((link) => isEvidence(entry, link) && item(link.from));
const chip = (peer, remove) => html`<span class="ev-chip"><button type="button" data-act="follow" data-id="${peer.id}">${icon(kindIcon(peer), 13)}<span>${peer.title}</span></button>${remove}</span>`;

export function evidencePanel(entry) {
  const { id, certainty, successor } = entry, basis = evidenceOf(entry), next = item(successor), replaced = S.data.items.filter((other) => other.successor === id), nothing = (words) => html`<span class="unknown">${words}</span>`;
  const row = (label, content) => html`<div class="ev-row"><span class="ev-label">${label}</span>${content}</div>`;
  return hasCertainty(entry.kind) && html`<section class="evidence" aria-label="${t("Origin and assessment")}">
    ${row(t("Supported by"), html`${basis.length ? basis.map(({ id: link, from }) => chip(item(from), html`<button type="button" class="ev-remove" data-act="ev-remove" data-id="${link}" aria-label="${t("Remove evidence “{name}”", { name: item(from).title })}" title="${t("Remove evidence")}">${icon("x", 12)}</button>`)) : nothing(t("No evidence"))}
      <button type="button" class="ev-add" data-act="ev-add" data-id="${id}" title="${t("Add evidence")}">${icon("plus", 13)}<span class="vh">${t("Evidence")}</span></button>`)}
    <div class="ev-row"><label class="ev-label" for="ev-certainty">${t("Assessment")}</label>
      <select id="ev-certainty" data-id="${id}"><option value="">${t("Not marked")}</option>${[["confirmed", t("confirmed")], ["uncertain", t("uncertain")], ["outdated", t("outdated")]].map(([value, label]) => html`<option value="${value}" ${value === certainty && "selected"}>${label}</option>`)}</select></div>
    ${certainty === "outdated" && row(t("Replaced by"), html`${next ? chip(next) : nothing(successor ? t("#{id} Not available", { id: successor }) : t("No successor specified"))}
      <button type="button" class="ev-add" data-act="ev-successor" data-id="${id}">${next ? t("Change") : t("Choose")}</button>`)}
    ${replaced.length > 0 && row(t("Replaced"), replaced.map((peer) => chip(peer)))}
  </section>`;
}

/** Asks for one entry or `many`; `save` gets their ids, `clear` names a way to choose none. Otherwise the dialog waits for a choice. */
function pick(title, entries, many, save, clear) {
  const closed = openDialog(html`<h2>${title}</h2><input id="pick-filter" type="search" placeholder="${t("Search…")}" autocomplete="off" autofocus>
    <div class="pick-list ev-picks" id="pick-list">${entries.map((entry) => {
    const place = pathOf(entry.parent) || S.data.project.name, cited = citation(entry.bibliography);
    return html`<label class="pick" style="--h:${hueOf(entry.id)}" data-text="${`${place} ${entry.title} ${cited}`.toLocaleLowerCase("de")}"><input type="${many ? "checkbox" : "radio"}" name="peer" value="${entry.id}"><span><b>${entry.title}</b><small>${kindName(entry)} · ${cited || place}</small></span></label>`;
  })}</div>
    <div class="actions"><button value="cancel" class="btn" formnovalidate>${t("Cancel")}</button>${clear && html`<button value="clear" class="btn">${clear}</button>`}<button value="go" class="btn primary">${t("Apply")}</button></div>`, false, (answer) => {
    const chosen = answer === "clear" ? [null] : $$("#pick-list :checked").map(({ value }) => Number(value));
    if (chosen.length) return save(chosen);
    $("#pick-list .pick:not([hidden]) input")?.focus();
    return false;
  });
  $("#pick-filter").addEventListener("input", ({ target }) => { const words = target.value.trim().toLocaleLowerCase("de"); for (const row of $$("#pick-list .pick")) row.toggleAttribute("hidden", !row.dataset.text.includes(words)); });
  return closed;
}
async function addEvidence(id) {
  const linked = new Set(evidenceOf(item(id)).map(({ from }) => from)), rank = ({ kind, file }) => (kind === "source" ? 0 : file ? 1 : 2);
  const entries = S.data.items.filter((entry) => entry.id !== id && !linked.has(entry.id) && (["source", "note", "document"].includes(entry.kind) || entry.file || entry.bibliography)).sort((a, b) => rank(a) - rank(b) || byName(a.title, b.title));
  if (!entries.length) return toast(t("No source, file or note in the project yet."));
  await pick(t("Add evidence"), entries, true, async (sources) => {
    const { id: project, rev } = S.data.project;
    try { await api("PUT", `/api/projects/${project}/evidence`, { to: id, sources, expected_revision: rev }); } finally { await reload(); }
  });
}
async function removeEvidence(id) {
  const link = S.data.links.find((each) => each.id === id), { id: project, rev } = S.data.project;
  if (!link) return;
  const { from, to, relation } = link;
  await api("DELETE", `/api/links/${id}?project=${project}&expected_revision=${rev}`);
  await reload();
  // The button that was pressed is gone; the keyboard goes on at the next one.
  if (document.activeElement === document.body) $(".ev-add")?.focus({ preventScroll: true });
  toast(t("Evidence removed"), "", { label: t("Undo"), run: guard(async () => { await api("POST", "/api/links", { from, to, relation }); await reload(); }) });
}
async function chooseSuccessor(id) {
  const { successor: now } = item(id), save = saver(id), entries = S.data.items.filter((entry) => entry.id !== id && hasCertainty(entry.kind) && entry.certainty !== "outdated").sort((a, b) => b.created.localeCompare(a.created));
  if (!entries.length && !now) return toast(t("There is no other knowledge or decision yet."));
  await pick(t("What replaces this entry?"), entries, false, ([successor]) => save({ successor }), now && t("Remove reference"));
}
document.addEventListener("change", ({ target }) => {
  const { id, value } = target;
  if (id === "ev-certainty") on(async (entry) => { if (!await update(entry, { certainty: value || null })) target.value = item(entry)?.certainty ?? ""; })(target);
});

Object.assign(ACTIONS, {
  "sources-overview": guard(openOverview),
  "src-edit": on(editSource),
  "src-fetch": on(fetchDetails),
  "ev-add": on(addEvidence),
  "ev-remove": on(removeEvidence),
  "ev-successor": on(chooseSuccessor),
});
