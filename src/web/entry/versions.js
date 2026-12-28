// The versions of an entry, one below the other, and what others have changed
// that nobody has looked at yet.
import { $, ACTIONS, S, api, fill, formatDateTime, guard, html, isTopic, item, kindIcon, msg, openDialog, popMenu, reload, serverText, t, tc, toast } from "../core.js";
import { openItem, showInTree } from "../parts.js";

const OPERATIONS = { created: msg("Created"), restored: msg("Restored"), updated: msg("Edited"), moved: msg("Moved"), deleted: msg("Deleted"), initial: msg("Initial state") }, PAGE = 8;
const FIELDS = { title: msg("Title"), body: msg("Text"), url: msg("Address"), file: msg("File"), status: msg("Status"), kind: msg("Kind"), position: msg("Order"), bibliography: msg("Source information"), certainty: msg("Label"), metadata: msg("Fields") };
/** How sure somebody was of an entry stood apart from its text before. Older versions still say it that way. */
const CERTAINTY = { confirmed: msg("confirmed"), uncertain: msg("uncertain"), outdated: msg("outdated") };
const fieldName = (name) => ({ parent: tc("history", "Location"), successor: tc("feature", "Successor") })[name] ?? t(FIELDS[name] ?? name);
const contentOf = ({ title, fileName, url, status, certainty, successor, bibliography, metadata, parent, body, bodyLength }) => [title, fileName, url, status, certainty && t(CERTAINTY[certainty] ?? certainty), successor && t("Replaced by #{id}", { id: successor }), bibliography,
  ...(metadata ? JSON.parse(metadata).map(({ name, value }) => `${name}: ${value}`) : []), parent ? t("Across projects · #{id}", { id: parent }) : t("Project level"), body, bodyLength && t("Excerpt of the stored text")].filter(Boolean).join("\n");
const revision = ({ op, at, actors = [], fields = [], state }, open) => html`<details class="revision" ${open && "open"}><summary>${[t(OPERATIONS[op] ?? op), fields.map(fieldName).join(", ")].filter(Boolean).join(" · ")}<small>${[formatDateTime(at), ...actors.map(serverText)].join(" · ")}</small></summary>
  ${state && html`<pre>${contentOf(state)}</pre>`}</details>`;

/** An entry in the trash, or deleted for good, keeps its versions; the journal and other projects link to them. */
async function versions({ dataset: { id, title, project = S.data.project.id } }) {
  const { rev } = S.data.project, entry = item(id) ?? { title: title || t("Removed entry") };
  const closed = openDialog(html`<h2>${entry.title}</h2><div class="history-list" aria-live="polite">${t("Loading versions …")}</div>
    <div class="actions"><button value="cancel" class="btn">${t("Close")}</button>${entry.review && html`<button class="btn primary" value="seen" disabled>${t("Mark as reviewed")}</button>`}</div>`, true);
  const list = $(".history-list"), seen = $("#dialog [value=seen]");
  const load = async (offset, latest = false) => {
    try {
      const { timeline, total, nextOffset } = await api("GET", `/api/projects/${project}/history/items/${id}?offset=${offset}`), step = (name, to, label) => html`<button type="button" class="btn small ${name}" data-to="${to}">${label}</button>`;
      if (!list.isConnected) return;
      if (latest && nextOffset) return load(Math.floor((total - 1) / PAGE) * PAGE);
      fill(list, html`${timeline.reverse().map((version, n) => revision(version, n < 2))}<div class="row-btns">${offset > 0 && step("older", Math.max(0, offset - PAGE), t("Older"))}${nextOffset && step("newer", nextOffset, t("Newer"))}</div>`);
      list.scrollTop = 0;
      if (seen) seen.disabled = false;
    } catch (error) { list.textContent = error.message; }
  };
  list.onclick = ({ target }) => { const to = target.closest("[data-to]")?.dataset.to; if (to) load(Number(to)); };
  load(0, true);
  if (await closed !== "seen") return;
  // The revision from the opening: what changed while somebody read has not been seen.
  try { await api("POST", `/api/projects/${project}/review`, { ids: [Number(id)], expected_revision: rev }); toast(t("Marked as reviewed")); }
  finally { if (S.data?.project.id === Number(project)) await reload(); }
}

Object.assign(ACTIONS, {
  versions: guard(versions),
  incoming: (el) => popMenu(el, S.data.items.filter(({ review }) => review).sort((a, b) => b.updated.localeCompare(a.updated)).map((i) => ({ label: i.title, icon: kindIcon(i), act: "inspect-change", data: { id: i.id } }))),
  "inspect-change": guard(async (el) => {
    const entry = item(el.dataset.id);
    if (!isTopic(entry)) return entry && openItem(entry.id);
    await showInTree(entry.id);
    return versions(el);
  }),
});
