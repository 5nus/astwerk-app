// Entries that say the same thing: comparing two and merging them, all likely
// duplicates of the project, and a hint after somebody created one. The server
// previews, merges and undoes; nothing is merged unasked.
import { $, $$, ACTIONS, S, actions, api, date, fill, guard, html, hueOf, icon, item, kids, kindIcon, kindLabel, kindName, markdown, msg, openDialog, pathOf, reload, stateLabel, t, tc, tn, toast, trail } from "../core.js";
import { comparator, compatibleKinds, findDuplicates } from "../../shared/duplicates.mjs";
import { rankItems } from "../../shared/search.mjs";
import { here, openItem } from "../parts.js";

const LEVEL = { exact: msg("Exact duplicate"), probable: msg("Probable duplicate"), related: msg("Related by topic") };
const REASON = { exact: msg("Title, text, kind, address and file match"), sameName: msg("Same name"), similarName: msg("Almost the same name"), sameSpot: msg("In the same place in the tree"), sameTopic: msg("Same topic"),
  sameAddress: msg("Same address"), sameFile: msg("Same file"), sameTitle: msg("Same title"), similarTitle: msg("Almost the same title"), sameWording: msg("Same wording"), contained: msg("One text is almost entirely contained in the other"),
  overlap: msg("{percent}% shared word sequences"), otherNumbers: msg("Different numbers in the title"), otherAddress: msg("Different addresses"), otherFile: msg("Different files"), linked: msg("Already linked"), terms: msg("Shared terms: {terms}"),
  kinds: msg("Different kinds ({first}, {second}) cannot be merged. Change the kind first.") };
const words = { kind: kindLabel, reason: (key, values) => t(REASON[key], values) };
const similar = (id, options) => comparator(S.data.items, { links: S.data.links, words }).similarTo(id, options);
const where = ({ parent }) => pathOf(parent) || S.data.project.name;
const named = (entry, size = 14) => html`${icon(kindIcon(entry), size)} ${entry.title}`;

/** Asks for the second entry: likely ones first, then any that fits. */
async function choosePeer(own) {
  const others = S.data.items.filter((entry) => entry !== own && compatibleKinds(own, entry)).sort((a, b) => b.updated.localeCompare(a.updated));
  if (!others.length) return toast(t("There is no second entry that can be merged with this one."));
  const likely = similar(own.id, { minLevel: "related" }).filter(({ mergeable }) => mergeable);
  let chosen;
  const option = (entry, why) => html`<label class="pick" style="--h:${hueOf(entry.id)}"><input type="radio" name="mg-peer" value="${entry.id}" ${entry.id === chosen && "checked"}>
    <span><b>${named(entry)}</b><small>${where(entry)}</small>${why && html`<em class="mg-why">${why}</em>`}</span></label>`;
  const found = (query) => {
    const list = query ? rankItems(others, { query, limit: 30 }).results.map((hit) => hit.item) : others.slice(0, 30);
    return list.length ? html`${list.map((entry) => option(entry))}` : html`<p class="muted">${t("No matching entries.")}</p>`;
  };
  const closed = openDialog(html`<h2>${t("Merge with …")}</h2>
    <p class="muted">${t("Compare “{title}” with a second entry. Nothing changes until you confirm.", own)}</p>
    ${likely.length > 0 && html`<div class="mg-group"><h3>${t("Similar")}</h3><div class="pick-list">${likely.map(({ a, level, reasons }) => option(a, [t(LEVEL[level]), ...reasons].join(" · ")))}</div></div>`}
    <div class="mg-group"><h3>${t("All entries")}</h3>
      <input id="mg-filter" type="search" placeholder="${t("Search entries …")}" autocomplete="off" aria-label="${t("Search for a second entry")}">
      <div class="pick-list" id="mg-all">${found()}</div></div>
    ${actions(t("Compare"), { disabled: true })}`);
  $("#dialog form").addEventListener("input", ({ target: { name, value } }) => {
    if (name) chosen = Number(value); else fill($("#mg-all"), found(value.trim()));
    $("#dialog [value=go]").disabled = !$("#dialog :checked");
  });
  return await closed === "go" && chosen;
}

const side = (entry, stays) => html`<section class="mg-side ${stays && "keep"}" style="--h:${hueOf(entry.id)}">
    <p class="mg-role">${stays ? html`${icon("check", 13)} ${t("Stays")}` : t("Merged into it")}</p>
    <h3>${named(entry, 15)}</h3>
    <p class="muted">${kindName(entry)} · ${where(entry)} · ${tc("merge", "changed {when}", { when: date(entry.updated) })}</p>
    ${entry.url && html`<p class="mg-url">${entry.url}</p>`}${entry.fileName && html`<p class="mg-url">${icon("file", 13)} ${entry.fileName}</p>`}
    <div class="mg-body md" tabindex="0" aria-label="${t("Text of {title}", entry)}">${entry.body.trim() ? markdown(entry.body) : html`<p class="muted">${t("No text")}</p>`}</div>
  </section>`;

/** What the merge will do, in words; `retained` comes from the server. */
function plan(keep, other, retained) {
  const [stays, added] = [keep, other].map(({ body }) => body.replace(/\r\n/g, "\n").trim()), below = kids(other.id).length, linked = S.data.links.filter(({ from, to }) => from === other.id || to === other.id).length;
  return [!added ? t("The merged entry has no text.") : added === stays ? t("Both texts are identical and will appear only once.") : t("Its text is appended to the remaining one under the heading “{title}”.", other),
    below && t("Sub-entries move along: {count}.", { count: below }), linked && t("Links move along: {count}.", { count: linked }),
    other.file && !keep.file && t("Its file is taken over."), other.url && !keep.url && t("Its address is taken over."),
    retained && t("Because the address, file, details, assessment or a direct link differs, it is also kept as a sub-entry."),
    t("“{title}” goes to the trash. This can be undone; earlier versions stay in the version history.", other)].filter(Boolean);
}

/** The two entries side by side. With a `message` it is the same question again; what was chosen in the dialog before still counts. */
async function compare(into, from, message) {
  await here.editor?.flush();
  await reload();
  let keep = item(into), other = item(from);
  if (!keep || !other) return toast(t("One of the two entries no longer exists."), "error");
  // A branch cannot be merged into its own child.
  if (trail(into).includes(other)) [keep, other] = [other, keep];
  const { project: { id: project, rev: expected_revision }, links } = S.data, pair = [keep, other], both = (key) => [...new Set(pair.map((entry) => entry[key]))], states = both("status");
  const found = similar(other.id, { minLevel: "related", limit: Infinity }).find(({ a }) => a === keep), request = (fields) => api("POST", `/api/projects/${project}/merge`, { target: keep.id, source: other.id, expected_revision, ...fields });

  // The server previews exactly this change, so the dialog promises nothing it will not do.
  let preview = {}, refused = found?.blocker;
  if (!refused) try { preview = await request({ preview: true, ...(states[1] && { status: keep.status }) }); } catch (error) {
    if (error.status === 409) return compare(into, from, message);
    refused = error.message;
  }
  const { references = [], operations = [] } = preview, before = new Set(message && $$("#dialog :checked").map(({ name, value }) => name + value));
  const choice = (legend, name, values, label = String) => values.length > 1 && html`<fieldset><legend>${legend}</legend>${values.map((value, k) => html`<label><input type="radio" name="${name}" value="${value}" ${(!k || before.has(name + value)) && "checked"}> ${label(value)}</label>`)}</fieldset>`;
  const answer = await openDialog(html`<h2>${t("Compare entries")}</h2>
    ${message && html`<p class="mg-alert" role="alert">${message}</p>`}
    <p class="mg-verdict">${found ? html`<b>${t(LEVEL[found.level])}</b> · ${found.reasons.join(" · ")}` : t("No notable similarity in wording.")}</p>
    <div class="mg-columns">${side(keep, true)}${side(other)}</div>
    <div class="mg-options">
      <button value="swap" class="btn small" id="mg-swap" ${trail(other.id).includes(keep) && "disabled"}>${t("Swap direction")}</button>
      ${choice(t("Title afterwards"), "mg-title", both("title"))}${choice(t("Status afterwards"), "mg-status", states, (state) => stateLabel(keep.kind, state))}
    </div>
    ${references.length > 0 && html`<fieldset class="mg-references"><legend>${t("Update references in other projects")}</legend>
      <p class="muted">${t("Unchecked projects will keep the old links. Undo applies to all selected projects.")}</p>
      ${references.map(({ project: id, name, count }) => html`<label><input type="checkbox" name="mg-ref" value="${id}" ${before.has(`mg-ref${id}`) && "checked"}> ${name} · ${tn(count, "{n} reference", "{n} references")}</label>`)}</fieldset>`}
    ${refused ? html`<p class="mg-alert">${refused}</p>` : html`<ul class="mg-plan">${plan(keep, other, operations.some(({ retained }) => retained)).map((line) => html`<li>${line}</li>`)}</ul>`}
    <div class="actions"><button value="cancel" class="btn" formnovalidate>${t("Cancel")}</button>
      ${!links.some((link) => pair.every(({ id }) => link.from === id || link.to === id)) && html`<button value="link" class="btn" title="${t("Keep both and link them as related; they are then no longer suggested as duplicates.")}">${t("Keep both and link")}</button>`}
      <button value="merge" class="btn primary" ${refused && "disabled"}>${t("Merge")}</button></div>`, true);
  if (S.data?.project.id !== project) return;
  if (answer === "swap") return compare(other.id, keep.id);
  if (answer === "link") {
    await api("POST", "/api/links", { from: keep.id, to: other.id, relation: "relates" });
    await reload();
    return toast(t("Linked. Both entries stay."));
  }
  if (answer !== "merge") return;
  const picked = (name) => $$(`#dialog [name=mg-${name}]:checked`).map(({ value }) => value), [title] = picked("title"), [status] = picked("status"), chosen = picked("ref");
  let done;
  try { done = await request({ ...(title !== keep.title && { title }), status, references: references.filter(({ project: id }) => chosen.includes(String(id))) }); } catch (error) {
    return compare(keep.id, other.id, error.status === 409 ? t("The project has changed in the meantime. Check the current state and confirm again.") : error.message);
  }
  if (S.open === other.id) S.open = keep.id;
  await reload();
  openItem(keep.id);
  toast(t("Merged"), "", { label: t("Undo"), run: guard(async () => {
    await api("POST", `/api/projects/${project}/undo`, { undo_token: done.undo_token, related: done.related });
    await reload();
    toast(t("Merge undone"));
  }) });
}

/** All pairs worth a look. Related entries only show on request and are never called duplicates. */
async function overview(minLevel = "probable") {
  await here.editor?.flush();
  const { pairs, counts, total } = findDuplicates(S.data.items, { links: S.data.links, minLevel, limit: 100, words }), certain = counts.exact + counts.probable;
  const label = (entry) => html`<span class="mg-name"><b>${named(entry)}</b><small>${where(entry)}</small></span>`;
  const answer = await openDialog(html`<h2>${t("Check duplicates")}</h2>
    <p class="muted">${certain ? tn(certain, "{n} possible match.", "{n} possible matches.") : t("No duplicates found.")} ${t("Titles, wording, addresses, files and kind are compared, not meaning. Nothing is merged on its own.")}</p>
    <div class="mg-list">${Object.entries(Object.groupBy(pairs, ({ level }) => level)).map(([level, rows]) => html`<h3>${t(LEVEL[level])}${level === "related" && ` · ${t("not a duplicate")}`}</h3><ul>${rows.map((pair) => html`<li class="mg-pair">${label(pair.a)}${label(pair.b)}<em class="mg-why">${pair.reasons.join(" · ")}</em>
      <button value="${pairs.indexOf(pair)}" class="btn small" data-pair="${pairs.indexOf(pair)}">${t("Compare")}</button></li>`)}</ul>`)}
      ${total > pairs.length && html`<p class="muted">${t("Showing the {count} clearest.", { count: pairs.length })}</p>`}</div>
    <div class="actions">${minLevel !== "related" && counts.related > 0 && html`<button value="related" class="btn" id="mg-related">${t("Also show related")} · ${counts.related}</button>`}
      <button value="cancel" class="btn" formnovalidate>${t("Close")}</button></div>`, true), { a, b } = pairs[answer] ?? {};
  if (answer === "related") return overview(answer);
  if (a) await compare(a.id, b.id);
}

/** After somebody created an entry: a quiet note if it is probably there already. Says whether there was something to say. */
export function hintSimilar(id) {
  const [match] = similar(id, { limit: 1 }), { id: project } = S.data.project;
  if (match) toast(t("Something similar already exists: “{title}”", match.a), "", { label: t("Compare"), run: guard(() => S.data?.project.id === project && compare(match.a.id, match.b.id)) });
  return !!match;
}

Object.assign(ACTIONS, {
  "item-merge": guard(async ({ dataset: { id } }) => {
    await here.editor?.flush();
    const own = item(id), peer = own && await choosePeer(own);
    if (peer) await compare(own.id, peer);
  }),
  duplicates: guard(() => overview()),
});
