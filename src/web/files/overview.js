// All sources of the project in one dialog: narrowed by what is known about
// them, with filters kept under a name, and exported as BibTeX or CSL-JSON.
import { $, $$, S, api, byName, date, download, draw, guard, html, icon, item, kindName, openDialog, pathOf, scoped, stored, t, tn, toast, trail } from "../core.js";
import { openItem } from "../parts.js";
import { citation, gaps, isSource, joined, people, typeName, unknown, yearOf } from "./bibliography.js";

const PAGE = 100, EMPTY = { q: "", type: "", year: "", topic: "", gaps: "", files: false };
/** What an entry is found by: its words, and for every choice the values it answers to. */
function facts(entry) {
  const { id, title, url, fileName, body, bibliography: bib = {} } = entry;
  return { entry, source: isSource(entry), type: [bib.type ?? "-"], year: [String(yearOf(bib.issued) ?? "-")], topic: trail(id).map((place) => String(place.id)), gaps: [gaps(entry).length ? "missing" : "complete"],
    text: joined([title, url, fileName, body, ...people(bib.author), ...people(bib.editor), bib["container-title"], bib.publisher, bib.DOI, bib.ISBN, bib.keyword], "\n").toLocaleLowerCase("de") };
}

export async function openOverview() {
  const { id: project, name } = S.data.project, KEY = scoped(`astwerk:sources:${project}`), SAVED = `${KEY}:saved`, saved = new Map(stored.read(SAVED, []));
  const all = S.data.items.filter((entry) => isSource(entry) || entry.file).sort((a, b) => byName(a.title, b.title)).map(facts), sources = all.filter(({ source }) => source);
  const uses = Map.groupBy(S.data.links.filter(({ relation }) => relation === "supports"), ({ from }) => from);
  const values = (key, none, label) => [...new Set(sources.flatMap((each) => each[key]))].sort().map((value) => [value, value === "-" ? none : label(value)]);
  /** What the list can be narrowed to: name, words for all of it, [value, words]. */
  const choices = { type: [t("Publication type"), t("All types"), values("type", t("Type unknown"), typeName)], year: [t("Year"), t("All years"), values("year", t("Year unknown"), String).reverse()],
    topic: [t("Topic"), t("All topics"), [...new Set(all.flatMap(({ topic }) => topic.slice(0, -1)))].map((id) => [id, pathOf(id)]).sort((a, b) => byName(a[1], b[1]))],
    gaps: [t("Completeness"), t("All information"), [["missing", t("Missing information")], ["complete", t("Complete")]]] };
  let filter, shown, limit, current = "", form;

  const row = ({ entry }) => {
    const { id, title, parent, bibliography: bib } = entry, missing = gaps(entry), used = uses.get(id)?.length;
    return html`<li><button type="button" data-source="${id}">
      <b>${title}</b>
      <small>${joined([citation(bib), typeName(bib?.type), item(parent)?.title, used && t("Evidence for {n}", { n: used })]) || kindName(entry)}</small>
      ${missing.length > 0 && html`<small class="unknown">${missing.join(", ")} ${unknown()}</small>`}</button></li>`;
  };
  const view = () => {
    const n = (filter.files ? all : sources).length;
    return html`<h2 id="dialog-heading">${t("Sources · {project}", { project: name })}</h2>
    <div class="src-filters">
      <input type="search" data-f="q" value="${filter.q}" placeholder="${t("Title, author, DOI…")}" aria-label="${t("Search sources")}" autocomplete="off">
      ${Object.entries(choices).map(([key, [label, every, list]]) => html`<select data-f="${key}" aria-label="${label}"><option value="">${every}</option>${list.map(([value, words]) => html`<option value="${value}" ${value === filter[key] && "selected"}>${words}</option>`)}</select>`)}
      <label class="src-check"><input type="checkbox" data-f="files" ${filter.files && "checked"}> ${t("Files without details")}</label>
    </div>
    <div class="src-presets">
      <select aria-label="${t("Saved filters")}"><option value="">${t("Saved filters")}</option>${[...saved.keys()].map((key) => html`<option value="${key}" ${key === current && "selected"}>${key}</option>`)}</select>
      <input maxlength="60" aria-label="${t("Filter name")}" placeholder="${t("Filter name")}" value="${current}">
      <button type="button" class="btn small" data-save>${t("Save")}</button>
      <button type="button" class="btn small" data-drop ${!current && "disabled"}>${t("Delete")}</button>
    </div>
    <p class="src-count" role="status">${tn(n, "{shown} of {n} Source", "{shown} of {n} Sources", { shown: shown.length, n })}</p>
    <ul class="src-list">${shown.slice(0, limit).map(row)}${!shown.length && html`<li class="src-empty">${all.length ? t("No source matches the filters.") : t("No sources in the project yet.")}</li>`}</ul>
    ${shown.length > limit && html`<button class="btn small" type="button" data-more>${t("More sources")}</button>`}
    <div class="actions"><button value="cancel" class="btn">${t("Close")}</button>
      ${[["bibtex", "BibTeX"], ["csljson", "CSL-JSON"]].map(([format, label]) => html`<button type="button" class="btn" data-export="${format}" ${!shown.length && "disabled"}>${icon("download", 14)} ${label}</button>`)}</div>`;
  };
  const show = () => draw(form, view());
  function narrow(next) {
    filter = { ...EMPTY, ...next };
    // A choice that no longer exists would hide everything without saying so.
    for (const key in choices) if (!choices[key][2].some(([value]) => value === filter[key])) filter[key] = "";
    const words = filter.q.toLocaleLowerCase("de").split(/\s+/);
    shown = (filter.files ? all : sources).filter((each) => Object.keys(choices).every((key) => !filter[key] || each[key].includes(filter[key])) && words.every((word) => each.text.includes(word)));
    limit = PAGE;
    stored.write(KEY, filter);
    if (form) { show(); $(".src-list", form).scrollTop = 0; }
  }
  const keep = (key) => { current = key; show(); if (!stored.write(SAVED, [...saved])) toast(t("Could not save this filter.")); };
  const press = {
    source: (id) => $("#dialog").close(id),
    // The button goes with the last page, so the focus moves on to what is new.
    more() { const first = limit; limit += PAGE; show(); if (limit >= shown.length) $$(".src-list button", form)[first].focus(); },
    save() { const field = $(".src-presets input", form), key = field.value.trim(); if (!key) return field.focus(); saved.set(key, filter); keep(key); },
    drop() { saved.delete(current); keep(""); },
    async export(format) {
      const { content, name: file } = await api("POST", `/api/projects/${project}/sources/export?format=${format}`, { ids: shown.map(({ entry }) => entry.id) }), bibtex = format === "bibtex";
      download(`${file.replace(/[^\p{L}\p{N}\-_ ]/gu, "").trim() || "quellen"}.${bibtex ? "bib" : "json"}`, content, bibtex ? "application/x-bibtex" : "application/json");
      toast(tn(shown.length, "{n} Source exported (as of {date})", "{n} Sources exported (as of {date})", { date: date(Date.now()) }));
    },
  };

  narrow(stored.read(KEY));
  const closed = openDialog(view(), true);
  form = $("#dialog form");
  form.addEventListener("input", ({ target: { dataset: { f }, type, checked, value } }) => { if (f) narrow({ ...filter, [f]: type === "checkbox" ? checked : value }); });
  form.addEventListener("change", ({ target }) => { if (target.matches(".src-presets select")) { current = target.value; narrow(saved.get(current)); } });
  // Enter in a field closes nothing: the search is done already, and a name is there to be saved.
  form.addEventListener("keydown", (e) => { if (e.key !== "Enter" || !e.target.matches("input")) return; e.preventDefault(); if (e.target.matches(".src-presets input")) press.save(); });
  form.addEventListener("click", guard(async ({ target }) => { for (const [key, value] of Object.entries(target.closest("button")?.dataset ?? {})) await press[key]?.(value); }));
  const id = Number(await closed);
  if (item(id)) openItem(id);
}
