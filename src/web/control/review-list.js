// Entries awaiting a person's review, grouped by the current branch. Fetch
// only the visible page, without loading every revision of every entry.
import { $, ACTIONS, S, ago, api, familyOf, html, isTopic, item, kindLabel, msg, serverText, t } from "../core.js";
import { changeText } from "./changes.js";
import { choice, fieldLines, fieldName } from "./journal-model.js";
import { ask, button, count, joined, repaint, slot } from "./state.js";

const PAGE = 24;
const OP = { created: msg("Created"), updated: msg("Edited"), restored: msg("Restored"), moved: msg("Moved") };
const groupOf = ({ id }) => { const parent = item(familyOf(id)); return isTopic(parent) ? parent.id : 0; };
const groupName = id => item(id)?.title ?? t("Project level");
let filter;

function line(entry, change) {
  const { id, title, origin, updated, kind } = entry;
  const { op, detail, fields = [], preview, reason, check, actors, at } = change ?? {};
  const person = actors?.filter(actor => actor !== "Du").join(", ") || origin;
  const targets = { [detail?.parent?.from]: item(detail?.parent?.from), [detail?.parent?.to]: item(detail?.parent?.to) };
  const details = change ? fieldLines({ ...change, op: op === "moved" ? "updated" : op,
    detail: preview ? { ...detail, body: undefined } : detail }, targets) : [];
  const other = fields.filter(name => !["title", "kind", "status", "parent", "position", "body", "url", "fileName"].includes(name));
  const summary = change && changeText(change);
  return html`<li data-key="${id}">
    <button class="cc-row review-line" type="button" data-act="versions" data-id="${id}">
      <span class="review-heading"><b>${title}</b><small>${joined(person && serverText(person), ago(at ?? updated))}</small></span>
      <span class="review-meta">${joined(op && t(OP[op]), kindLabel(change?.kind ?? kind), ...details, ...other.map(fieldName), change?.later && t("Edited again since then"))}</span>
      ${summary}${reason && html`<span class="review-reason">${t("Rationale")} · ${reason}</span>`}
    </button>${check && html`<details class="review-vision"><summary>${t("Comparison with the vision")}</summary><q>${check.reference}</q>
      <p><b>${t("Approach")}</b> · ${check.approach}</p><p><b>${t("Result")}</b> · ${check.result}</p></details>`}</li>`;
}

function pagination(total) {
  const pages = Math.ceil(total / PAGE);
  if (!pages) return html`<p class="cc-quiet" role="status">${t("No changes match these filters.")}</p>`;
  const step = (direction, label, disabled) => button("change-page", label, { direction }, "btn small", disabled && "disabled");
  return html`<div class="review-pages">${pages > 1 && step(-1, t("Previous"), filter.page === 0)}
    <span role="status">${t("{start}–{end} of {total}", { start: filter.page * PAGE + 1, end: Math.min(total, (filter.page + 1) * PAGE), total })}</span>
    ${pages > 1 && step(1, t("Next"), filter.page + 1 === pages)}</div>`;
}

export function reviewList(entries) {
  const { project: { id, rev }, generation } = S.data;
  if (filter?.project !== id || filter.generation !== generation) filter = { project: id, generation, branch: "", kind: "", page: 0 };
  const branches = Map.groupBy(entries, groupOf), kinds = Map.groupBy(entries, entry => entry.kind);
  if (!branches.has(Number(filter.branch))) filter.branch = "";
  if (!kinds.has(filter.kind)) filter.kind = "";
  const matches = (filter.branch ? branches.get(Number(filter.branch)) : entries).filter(entry => !filter.kind || entry.kind === filter.kind);
  filter.page = Math.max(0, Math.min(filter.page, Math.ceil(matches.length / PAGE) - 1));
  const visible = matches.slice(filter.page * PAGE, (filter.page + 1) * PAGE);
  const query = new URLSearchParams(visible.map(({ id }) => ["item", id]));
  const key = [generation, rev, query].join("/");
  const { value, error } = visible.length ? slot("review-list", key, async () => {
    const data = await api("GET", `/api/projects/${id}/history/review?${query}`);
    return { key, changes: new Map(data.map(change => [change.id, change])) };
  }) : {};
  // An answer to a previous filter must never appear under the new selection.
  const changes = value?.key === key && value.changes;
  const branchCount = (id, n) => {
    const all = branches.get(id), total = filter.kind ? all.filter(entry => entry.kind === filter.kind).length : all.length;
    return count(n === total ? n : t("{n} of {total}", { n, total }));
  };
  const options = (label, groups, name) => [["", label], ...Array.from(groups, ([id, group]) => [String(id), `${name(id)} (${group.length})`])];
  return html`<div class="review-queue">
    <div class="diary-bar">
      ${choice(html`data-review-filter="branch"`, t("Topic filter"), options(t("All branches"), branches, groupName), filter.branch)}
      ${choice(html`data-review-filter="kind"`, t("Entry type"), options(t("All entry types"), kinds, kindLabel), filter.kind)}
      ${pagination(matches.length)}
    </div>
    ${error && html`<p class="error-box" role="alert">${error.message} ${button("retry-changes", t("Try again"), {}, "link")}</p>`}
    ${!error && !changes && visible.length > 0 && html`<p class="cc-dim" role="status">${t("Loading changes …")}</p>`}
    ${Array.from(Map.groupBy(visible, groupOf), ([branch, group]) => html`<section class="review-branch" data-key="branch-${branch}">
      <h4>${groupName(branch)}${branchCount(branch, group.length)}</h4><ul class="cc-rows">${group.map(entry => line(entry, changes && changes.get(entry.id)))}</ul>
    </section>`)}
    ${matches.length > PAGE && pagination(matches.length)}
  </div>`;
}

document.addEventListener("change", ({ target }) => {
  const key = target.dataset?.reviewFilter;
  if (!filter || !["branch", "kind"].includes(key)) return;
  filter[key] = target.value;
  filter.page = 0;
  repaint();
});
ACTIONS["change-page"] = ({ dataset: { direction } }) => {
  filter.page += Number(direction);
  repaint();
  const top = $(".review-queue .diary-bar");
  top?.scrollIntoView({ block: "nearest" });
  $("select", top)?.focus({ preventScroll: true });
};
ACTIONS["retry-changes"] = () => { ask("review-list"); repaint(); };
