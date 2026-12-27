// The person's own templates: a project or a document saved as one, offered in
// the dialogs for something new, renamed and deleted in the settings.
import { $, ACTIONS, S, api, ask, createOnce, go, guard, html, icon, item, t, tn, toast } from "../core.js";
import { prefix } from "../../shared/unicode.mjs";

const read = () => api("GET", "/api/templates");
/** Offers the own templates of a kind in a select, as "own:ID", above its other groups. The dialog never waits for them; if they cannot be read there are none. */
export async function addOwnTemplates(select, kind) {
  const list = (await read().catch(() => [])).filter((template) => template.kind === kind), groups = $("optgroup", select);
  if (list.length) (groups ?? select).insertAdjacentHTML(groups ? "beforebegin" : "beforeend", html`<optgroup label="${t("Your templates")}">${list.map(({ id, name }) => html`<option value="own:${id}">${name}</option>`)}</optgroup>`);
}

/** Asks for a name and saves what `fields()` says under it. */
const saveAs = (heading, name, more, fields) => ask(heading, html`<label class="field"><span>${t("Name of the template")}</span><input id="tpl-name" required maxlength="100" autocomplete="off" value="${prefix(name, 100)}"></label>
  ${more}`, t("Save template"), { async save() {
  const saved = await createOnce("POST", "/api/templates", { ...fields(), name: $("#tpl-name").value });
  toast(t("Saved as template “{name}”", saved), "", { label: t("Manage"), run: guard(() => go("settings", null, S.data?.project.id)) });
} });

/** The card in the settings. */
export const templatesCard = (list) => html`<section class="set-card" data-section="templates"><h2>${icon("copy", 17)} ${t("Your templates")}</h2>
  ${list.length ? html`<div class="data-rows">${list.map(({ id, kind, name, revision, contents, entries }) => {
  const button = (act, label, look) => html`<button type="button" class="btn small ${look}" data-act="template-${act}" data-id="${id}" data-revision="${revision}" data-name="${name}">${label}</button>`;
  return html`<div class="data-row"><span><b>${name}</b><small>${kind === "document" ? t("Document") : html`${contents ? t("Project with entries") : t("Project structure")} · ${tn(entries, "{n} entry", "{n} entries")}`}</small></span>
    <span class="row-btns">${button("rename", t("Rename"))} ${button("delete", t("Delete"), "danger")}</span></div>`;
})}</div>` : html`<p class="set-lead">${t("None yet. Choose “Save as template” in the menu of a project or a document.")}</p>`}</section>`;
/** Changes a template. The card then shows what there is, even if somebody else was faster. */
async function change(...request) {
  try { await api(...request); }
  finally { const card = $('[data-section="templates"]'), list = card && await read(); if (list) card.outerHTML = templatesCard(list); }
}

Object.assign(ACTIONS, {
  "template-save-project": guard(() => {
    const { id, rev, name } = S.data.project;
    return saveAs(t("Save project as template"), name, html`<label class="check-line"><input type="checkbox" id="tpl-contents"><span>${t("Include entries and their texts")}<small>${t("Without this, only the topics, the names of their fields and the to-do folders are kept. Attached files are never included.")} ${t("What you include stays in the template even if you delete the entries or the project later.")}</small></span></label>`,
      () => ({ kind: "project", project: id, expected_revision: rev, contents: $("#tpl-contents").checked }));
  }),
  "template-save-document": guard(({ dataset: { id } }) => {
    const { title, item_revision } = item(id);
    return saveAs(t("Save document as template"), title, html`<p class="hint">${t("The text becomes the starting text of new documents. Fields keep their names, not their values.")} ${t("It stays in the template even if you delete the document later.")}</p>`,
      () => ({ kind: "document", item: Number(id), expected_revision: item_revision }));
  }),
  "template-rename": guard(({ dataset: { id, revision, name } }) => ask(t("Rename template"), html`<input id="tpl-name" required maxlength="100" autocomplete="off" value="${name}" aria-label="${t("Name of the template")}">`, t("Save"),
    { save: () => change("PATCH", `/api/templates/${id}`, { name: $("#tpl-name").value, expected_revision: Number(revision) }) })),
  "template-delete": guard(async ({ dataset: { id, revision, name } }) => {
    if (await ask(t("Delete template?"), html`<p>${t("“{name}” is deleted permanently. Projects and documents created from it stay as they are.", { name })}</p>`, t("Delete"), { danger: true })) await change("DELETE", `/api/templates/${id}?expected_revision=${revision}`);
  }),
});
