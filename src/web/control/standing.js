// Where a topic stands today, from its entries and links as they are now:
// what was replaced, what speaks against it, and what is unresolved. Nothing
// is judged here; a contradiction stays open until a person settles it.
import { S, html, item, rich, subtree, t, tn } from "../core.js";

const LIMIT = 8;
/** An entry in the middle of a sentence, by the title it had then or else has now; `linked` is also the way to it. */
export const titled = (id, title) => { const name = title ?? item(id)?.title; return name ? t("“{title}”", { title: name }) : id ? `#${id}` : t("an entry without a recorded title"); };
export const linked = (id, title) => (item(id) ? html`<button class="jr-ref" data-act="jr-open" data-id="${id}">${titled(id, title)}</button>` : id ? html`<span class="unknown">${t("{entry} (not available)", { entry: titled(id, title) })}</span>` : titled(id, title));
export const listed = (ids, named = linked) => ids.map((id, k) => [k > 0 && ", ", named(id)]);
const judged = ({ certainty }) => ({ confirmed: t("marked as confirmed"), uncertain: t("marked as uncertain"), outdated: t("marked as outdated") })[certainty] ?? t("not assessed");

/** What was replaced among some entries, then the contradictions that are still open. */
function developments(items, links, ids) {
  const against = Map.groupBy(links.filter(({ relation }) => relation === "contradicts").flatMap(({ from, to }) => [[to, from], [from, to]]), ([id]) => id);
  const support = Map.groupBy(links.filter(({ relation }) => relation === "supports").map(({ from, to }) => [to, from]), ([id]) => id), others = (map, id) => (map.get(id) ?? []).map(([, other]) => other);
  const replaced = items.filter((entry) => ids.has(entry.id) && (entry.certainty === "outdated" || entry.successor != null))
    .map(({ id, successor: next = null }) => ({ id, next, against: others(against, id), support: item(next) ? others(support, next) : [] }));
  const told = new Set(replaced.map(({ id }) => id));
  // What touches a replaced entry is told with it. A contradiction against its successor is still undecided.
  const open = links.filter(({ relation, from, to }) => relation === "contradicts" && item(from) && item(to) && (ids.has(from) || ids.has(to)) && !told.has(from) && !told.has(to));
  return { replaced, open };
}

/** The panel for a topic or the whole project; nothing when nothing was replaced or contradicted. */
export function standing(within) {
  const inside = within ? [item(within), ...subtree(within)] : S.data.items, line = (label, content) => html`<p><b>${label}</b> ${content}</p>`;
  const { replaced, open } = developments(S.data.items, S.data.links, new Set(inside.map(({ id }) => id)));
  const rows = [...replaced.map(({ id, next, against, support }) => html`<li>${line(t("Earlier"), linked(id))}${against.length > 0 && line(t("Speaks against it"), listed(against))}${support.length > 0 && line(t("Supports the replacement"), listed(support))}${
    line(t("Today"), next === null ? t("It is marked as outdated. No replacement is recorded.") : item(next) ? rich("It was replaced by {entry} ({state}).", { entry: linked(next), state: judged(item(next)) }) : rich("It was replaced by {entry}.", { entry: linked(next) }))}</li>`),
  ...open.map(({ from, to }) => html`<li>${line(t("Unresolved"), rich("{one} contradicts {other}. Which one holds has not been decided.", { one: linked(from), other: linked(to) }))}</li>`)];
  const more = rows.length - LIMIT;
  return rows.length > 0 && html`<h3>${t("Where it stands today")}</h3><ul>${rows.slice(0, LIMIT)}</ul>${more > 0 && html`<p class="cc-quiet">${tn(more, "{n} more development below", "{n} more developments below")}</p>`}`;
}
