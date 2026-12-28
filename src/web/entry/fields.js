// Optional details of an entry: shown only where there is a value, changed in
// one small dialog, never asked for.
import { $, $$, ACTIONS, S, actions, byName, fill, guard, html, icon, item, openDialog, patchEntry, reload, t } from "../core.js";
import { describes, summaryOf } from "../../shared/descriptions.mjs";
import { tool } from "./pane.js";

/** The details of an entry as a list; nothing at all without a value. */
export function fieldsView(i, editable = true) {
  const summary = describes(i) && summaryOf(i);
  const filled = (i.metadata ?? []).filter(field => field.value && field !== summary);
  return filled.length > 0 && html`<section class="ed-fields" aria-label="${t("Fields")}"><dl>${filled.map(({ name, value }) => html`<div><dt>${name}</dt><dd>${value}</dd></div>`)}</dl>${
    editable && tool("fields", "edit", t("Edit fields"), { id: i.id, size: 14 })}</section>`;
}

const input = (name, max, value, label, title) => html`<input class="field-${name}" ${name === "name" && html`list="field-names"`} maxlength="${max}" autocomplete="off" value="${value}" placeholder="${label}" aria-label="${title}">`;
const row = ({ name, value, note }) => html`<div class="field-row" ${name && !value && "data-suggested"}>${input("name", 80, name, t("Name"), t("Name of the field"))}
  ${input("value", 1000, value, t("Value"), t("Value of the field"))}
  <button type="button" class="btn ghost icon-only" data-remove-field title="${t("Remove field")}" aria-label="${t("Remove field")}">${icon("x", 15)}</button>${note && html`<p class="hint field-note">${note}</p>`}</div>`;
/** What the rows hold. One without a value is dropped, unless it arrived empty as a suggestion. */
const typed = () => $$("#field-rows .field-row").map((el) => ({ kept: "suggested" in el.dataset, name: $(".field-name", el).value.trim(), value: $(".field-value", el).value.trim() }))
  .flatMap(({ kept, name, value }) => (value || (kept && name) ? { name, value } : []));

/**
 * What the person typed together with what somebody else saved meanwhile, both made from `base`. Nothing of either is
 * dropped unseen: where both changed one field, its row names what is stored.
 */
function merge(base, mine, theirs) {
  const [was, own, now] = [base, mine, theirs].map((list) => new Map(list.map((each) => [each.name.toLocaleLowerCase("de"), each]))), same = (a, b) => a?.name === b?.name && a?.value === b?.value;
  return [...new Set([...now.keys(), ...own.keys()])].flatMap((key) => {
    const before = was.get(key), here = own.get(key), stored = now.get(key);
    if (same(here, before)) return stored ?? [];
    if (same(stored, before) || same(stored, here)) return here ?? [];
    if (!here) return { ...stored, note: t("Changed in the meantime; you had removed it.") };
    return { ...here, note: stored ? t("Saved in the meantime: “{value}”", { value: stored.value }) : t("Removed by someone else in the meantime.") };
  });
}

async function change(id) {
  // `from` is the state the rows were made from: nothing newer is overwritten.
  let from = item(id);
  const names = new Set(S.data.items.flatMap(({ metadata }) => metadata?.map(({ name }) => name) ?? []));
  const show = (fields) => fill($("#field-rows"), html`${(fields.length ? fields : [{}]).map(row)}`), unchanged = (fields) => JSON.stringify(fields) === JSON.stringify(from.metadata ?? []);
  const closed = openDialog(html`<h2>${t("Fields")}</h2><p class="hint">${t("Your own fields for “{title}”. All of them are optional.", { title: from.title })}</p>
    <div id="field-rows"></div><datalist id="field-names">${[...names].sort(byName).map((name) => html`<option value="${name}">`)}</datalist>
    <button type="button" class="link" data-add-field>${icon("plus", 14)} ${t("Another field")}</button>${actions(t("Save"))}`, false, async () => {
    const fields = typed();
    if (fields.some(({ name }) => !name)) throw new Error(t("Every value needs a name."));
    for (let tries = 1; !unchanged(fields); tries++) {
      try { return await patchEntry(id, { metadata: fields, expected_revision: from.item_revision }); }
      catch (error) {
        if (error.status === 409) await reload();
        const now = item(id), before = from.metadata ?? [];
        if (error.status !== 409 || !now) throw error;
        // Often only the text of the entry moved on, by its own saving: just try again.
        const again = unchanged(now.metadata ?? []) && tries < 3;
        from = now;
        if (again) continue;
        show(merge(before, fields, now.metadata ?? []));
        throw new Error(t("This entry was changed by someone else in the meantime. Their fields are shown here together with yours. Check them and save again."));
      }
    }
  });
  show(from.metadata ?? []);
  const rows = $("#field-rows"), more = $("#dialog [data-add-field]"), first = $(".field-name", rows);
  (first.value ? $(".field-value", rows) : first).focus();
  more.onclick = () => { rows.insertAdjacentHTML("beforeend", row({})); $(".field-name", rows.lastElementChild).focus(); };
  rows.onclick = ({ target }) => { if (target.closest("[data-remove-field]")) { target.closest(".field-row").remove(); more.focus(); } };
  if (await closed === "go") await reload();
}

ACTIONS.fields = guard(({ dataset: { id } }) => change(Number(id)));
