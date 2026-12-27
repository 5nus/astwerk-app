// How entries lead to each other: links and the dialog that makes them,
// references written into a text, texts shown in another place or project, and
// the way to where something lives. A link never changes where an entry stands.
import { $, $$, ACTIONS, S, anywhere, api, ask, createOnce, projectLabel, topicPaths, fill, flat, forgetUsers, go, guard, hueOf, html, isTopic, item, markdown, openDialog, pathOf, references, relationLabel, reload, sectionLine, sectionOf, sectionsOf, t, tc, toast, trail, withoutTitle } from "../core.js";
import { closeEditor, openItem, showInTree } from "../parts.js";
import { mapMentions, mentionOf } from "../../shared/references.mjs";
import { RELATIONS } from "../../shared/vocabulary.mjs";

const low = (text) => text.toLocaleLowerCase("de");
export const certaintyLabel = (certainty) => ({ confirmed: t("confirmed"), uncertain: t("uncertain"), outdated: t("outdated") })[certainty];
/** The entries of other projects that refer to this one. */
const elsewhere = async (id) => (await api("GET", `/api/items/${id}/elsewhere`)).entries;
/** What is known of an entry of any project: from here, or from the server. */
const fetched = async (id, texts = "") => (await api("GET", `/api/references?ids=${id}${texts && `&texts=${id}`}`)).entries[0];

// ── A list to choose from ───────────────────────────────────

/** One entry of the list #pick-list; `find` is what the field above it looks for. */
export const choice = ({ name, value, title, line, hue, find, checked, required }) => html`<label class="pick" ${hue !== undefined && html`style="--h:${hue}"`} ${find && html`data-text="${low(find)}"`}>
  <input type="radio" name="${name}" value="${value}" ${checked && "checked"} ${required && "required"}><span><b>${title}</b><small>${line}</small></span></label>`;
/** Lets the field #pick-filter narrow the list down. */
export function narrow() {
  const list = $("#pick-list"), confirm = $("#dialog .actions .btn.primary");
  const ready = () => { confirm.disabled = !$("input:checked:not(:disabled)", list); };
  list.addEventListener("change", ready);
  ready();
  $("#pick-filter").addEventListener("input", ({ target }) => {
    const filter = low(target.value.trim());
    for (const row of $$(".pick", list)) {
      const radio = $("input", row);
      radio.checked = false;
      radio.disabled = row.hidden = row.dataset.text !== undefined && !row.dataset.text.includes(filter);
    }
    $("#pick-empty").hidden = !!$(".pick:not([hidden])", list);
    ready();
  });
}

// ── Links ───────────────────────────────────────────────────

async function connect(id) {
  const others = S.data.items.filter((other) => other.id !== id), { id: project, rev } = S.data.project, { generation } = S.data, links = references(id);
  if (!others.length) return toast(t("Create a second entry first."));
  const chosen = () => $("#dialog [name=peer]:checked:not(:disabled)"), send = ({ from, to, relation }) => api("POST", "/api/links", { from, to, relation }, undefined, generation);
  const closed = openDialog(html`<h2>${item(id).title}</h2>
    ${links.map(({ peer, label, link }) => html`<div class="existing-link"><span>${label} · <b>${peer.title}</b></span><button type="button" class="btn small" data-unlink="${link.id}">${t("Unlink")}</button></div>`)}
    <select id="link-kind" aria-label="${t("Relationship")}">${RELATIONS.map((relation) => html`<option value="${relation}">${relationLabel(relation)}</option>`)}</select>
    <input id="pick-filter" type="search" placeholder="${t("Search entries or topics …")}" autocomplete="off" autofocus>
    <div class="pick-list" id="pick-list">${others.map((other) => {
      const path = pathOf(other.parent) || S.data.project.name;
      return choice({ name: "peer", value: other.id, title: other.title, line: `#${other.id} · ${path}`, hue: hueOf(other.id), find: `#${other.id} ${path} ${other.title}`, required: true });
    })}</div><p role="status" hidden id="pick-empty">${t("No matching entries.")}</p>
    <div class="actions"><button value="cancel" class="btn" formnovalidate>${t("Close")}</button><button value="link" class="btn primary">${tc("action", "Link")}</button></div>`,
  false, () => send({ from: id, to: Number(chosen().value), relation: $("#link-kind").value }));
  narrow();
  for (const button of $$("#dialog [data-unlink]")) button.onclick = guard(async () => {
    const { link } = links.find((each) => each.link.id === Number(button.dataset.unlink));
    $("#dialog").close("cancel");
    await api("DELETE", `/api/links/${link.id}?project=${project}&expected_revision=${rev}`, undefined, undefined, generation);
    await reload();
    toast(t("Link removed"), "", { label: t("Undo"), run: guard(async () => { await send(link); await reload(); }) });
  });
  if (await closed !== "link") return;
  await reload();
  toast(t("Linked"));
}

/** Goes where a reference leads: to the entry, to a section of it, or to a topic on the map. */
async function follow({ dataset: { id, section } }) {
  const entry = item(id);
  if (!entry) return openElsewhere(Number(id), section);
  if (!isTopic(entry) || section) { await openItem(entry.id); return section && showSection(entry.id, section); }
  // On a phone the sheet would lie on the map.
  if (matchMedia("(max-width: 900px)").matches) await closeEditor();
  return showInTree(entry.id);
}
function showSection(id, name) {
  const line = sectionLine(item(id)?.body ?? "", name);
  if (S.open === id && line !== null) $(`#ed-doc [data-l="${line}"]`)?.scrollIntoView({ block: "start" });
}
/** Opens an entry of another project where it lives, and offers the way back. */
async function openElsewhere(id, section) {
  const { gone, title, project, projectName } = await fetched(id);
  if (gone) return toast(gone === "trash" ? t("“{title}” is in the trash.", { title }) : t("Entry #{id} does not exist.", { id }), "error");
  const { data, open, view, topic } = S;
  await closeEditor(false);
  await go("tree", null, project);
  await openItem(id);
  if (section) showSection(id, section);
  toast(t("You’re now in “{project}”", { project: projectName }), "", { label: t("Back to “{project}”", { project: data.project.name }), run: guard(async () => {
    await closeEditor(false);
    await go(view, view === "topic" ? topic : null, data.project.id);
    if (open !== null) openItem(open);
  }) });
}

// ── References in a text ────────────────────────────────────

/** A [[title]] just finished at the cursor becomes a reference. One written earlier stays: a new entry may only happen to have that name. */
export function completeMention(field) {
  const { value, selectionStart: end, selectionEnd } = field, name = (text) => low(text.trim().normalize("NFC"));
  if (end !== selectionEnd || value.slice(end - 2, end) !== "]]") return;
  let found = null;
  mapMentions(value, (id, title, at, written, { embed }) => { if (!id && at + written.length === end) found = { title, at, embed }; });
  if (!found) return;
  const hits = S.data.items.filter(({ title }) => name(title) === name(found.title));
  if (hits.length === 1) field.setRangeText(mentionOf(hits[0].id, { embed: found.embed }), found.at, end, "end");
  // A picture is named by its file, as in Obsidian.
  else if (!found.embed || !/\.\w{2,5}$/.test(found.title)) toast(hits.length ? t("More than one entry has this title. Choose the entry using “Insert reference”.") : t("Title not found. The text remains unlinked."));
}

async function insertReference() {
  const { value: before, selectionStart: start, selectionEnd: end } = $("#ed-body"), owner = S.open, begun = /\[\[([^[\]\n]{0,500})(?:\]\])?$/.exec(before.slice(0, end));
  const closed = openDialog(html`<h2>${t("Insert reference")}</h2>
    <input type="search" id="reference-search" aria-label="${t("Title or number")}" placeholder="${t("Title or #number")}" value="${begun?.[1]}" autofocus>
    <div class="pick-list" id="reference-results"></div>
    <div class="actions"><button value="cancel" class="btn">${t("Cancel")}</button></div>`);
  const input = $("#reference-search"), list = $("#reference-results"), query = () => low(input.value.trim());
  const row = (entry, path) => html`<div class="ref-row"><button class="pick" value="${entry.id}"><span><b>${entry.title}</b><small>#${entry.id} · ${path}</small></span></button>${
    !isTopic(entry) && html`<button class="btn small" value="embed-${entry.id}" title="${t("Show the text here without copying it")}">${t("Embed")}</button>`}</div>`;
  let later;
  const look = () => {
    const words = query(), hits = S.data.items.filter((entry) => entry.id !== owner && low(`${entry.title} #${entry.id}`).includes(words)).slice(0, 40).map((entry) => row(entry, pathOf(entry.parent) || S.data.project.name));
    fill(list, html`${hits.length ? hits : t("No matching entries.")}`);
    clearTimeout(later);
    if (words && S.projects.length > 1) later = setTimeout(async () => {
      const { entries } = await api("GET", `/api/projects/${S.data.project.id}/elsewhere?q=${encodeURIComponent(words)}`).catch(() => ({ entries: [] }));
      if (entries.length && query() === words) fill(list, html`${hits}<h3>${t("Other projects")}</h3>${entries.map((entry) => row(entry, [entry.projectName, ...entry.path].join(" › ")))}`);
    }, 180);
  };
  input.addEventListener("input", look);
  look();
  const [, embed, id] = /^(embed-)?(\d+)$/.exec(await closed) ?? [], written = id && (embed ? await chooseEmbed(Number(id)) : mentionOf(Number(id)));
  if (!written) return;
  const field = $("#ed-body");
  if (owner !== S.open || field?.value !== before) return toast(t("The text has changed. Select the reference again."));
  // A shown text needs a line of its own.
  const from = begun ? end - begun[0].length : start, above = before.slice(0, from);
  const lead = !embed || !above.trim() || /\n\s*\n$/.test(above) ? "" : above.endsWith("\n") ? "\n" : "\n\n", tail = !embed || /^\s*\n/.test(before.slice(end)) ? "" : "\n\n";
  field.setRangeText(lead + written + tail, from, end, "end");
  field.focus();
  field.dispatchEvent(new Event("input", { bubbles: true }));
}
/** Asks which part of an entry to show; resolves with the reference, or nothing. Without sections there is nothing to ask. */
async function chooseEmbed(id) {
  const entry = item(id) ?? await fetched(id, "with text");
  if (entry.gone) return null;
  const text = withoutTitle(entry), sections = sectionsOf(text), top = sections.reduce((least, { level }) => Math.min(least, level), 6);
  if (!sections.length) return mentionOf(id, { embed: true });
  const asked = ask(t("Embed “{title}”", { title: entry.title }), html`<p class="hint">${t("The original stays in place. The embedded text updates automatically.")}</p>
    <div class="pick-list embed-parts" role="radiogroup" aria-label="${tc("feature", "Scope")}"><label class="pick"><input type="radio" name="part" value="" checked><span><b>${t("Full entry")}</b></span></label>
      ${sections.map(({ name, level }) => html`<label class="pick" style="--in:${level - top}"><input type="radio" name="part" value="${name}"><span><b>${name}</b></span></label>`)}</div>
    <div class="embed-try md" tabindex="0" aria-label="${t("Preview")}"></div>`, t("Embed"));
  const section = () => $("#dialog [name=part]:checked").value, show = () => fill($("#dialog .embed-try"), flat(markdown(section() ? sectionOf(text, section()) : text, { lookup: item })));
  $("#dialog .embed-parts").addEventListener("change", show);
  show();
  return await asked && mentionOf(id, { embed: true, section: section() || null });
}

// ── Other projects ──────────────────────────────────────────

/** Puts an entry into another project without copying it: a new entry there shows the text of this one. */
async function include(id) {
  const { project: { id: owner }, generation } = S.data, { title, item_revision } = item(id);
  const others = S.projects.filter(project => project.id !== owner);
  if (!others.length) return toast(t("Create a second project first."));
  const users = await elsewhere(id);
  const changed = () => new Error(t("The project has changed in the meantime. Check the current state and confirm again."));
  if (S.data?.generation !== generation || S.data?.project.id !== owner) throw changed();
  let made, target, request = 0;
  const asked = ask(t("Show “{title}” in another project", { title }), html`<p class="hint">${t("The other project will show the latest text from this entry. There is only one original.")}</p>
    <label class="field"><span>${t("Project")}</span><select id="inc-project">${others.map((project) => html`<option value="${project.id}">${projectLabel(project)}</option>`)}</select></label>
    <label class="field"><span>${t("Topic")}</span><select id="inc-topic"></select></label>
    <p class="hint" id="inc-had" role="status"></p>`, t("Show there"), { save: async () => {
    if (!target || target.id !== Number(project.value)) throw changed();
    made = await createOnce("POST", `/api/projects/${target.id}/include`, {
      source: id, source_project: owner, source_revision: item_revision,
      expected_revision: target.rev, parent: Number(topic.value) || null,
    });
  } });
  const project = $("#inc-project"), topic = $("#inc-topic"), confirm = $("#dialog [value=go]");
  const offer = guard(async () => {
    const wanted = Number(project.value), turn = ++request;
    target = null;
    confirm.disabled = true;
    fill(topic, "");
    const { items, project: seen, generation: loaded } = await api("GET", `/api/projects/${wanted}`);
    if (!project.isConnected || turn !== request || Number(project.value) !== wanted) return;
    if (loaded !== generation || seen.id !== wanted || seen.archived || seen.name !== others.find(p => p.id === wanted)?.name) throw changed();
    target = seen;
    const topics = topicPaths(items).map(({ id, path }) => [id, path]), had = users.find((user) => user.embed && user.project === wanted);
    fill(topic, html`<option value="">${t("Project level")}</option>${topics.map(([value, name]) => html`<option value="${value}">${name}</option>`)}`);
    $("#inc-had").textContent = had ? t("Already shown in “{title}”.", { title: had.title }) : "";
    confirm.disabled = false;
  });
  project.addEventListener("change", offer);
  await offer();
  if (!await asked) return;
  forgetUsers(id);
  toast(t("“{title}” is now also shown in “{project}”", { title, project: project.selectedOptions[0].text }), "", { label: t("View there"), run: guard(() => openElsewhere(made.id)) });
}

/** Deleting an entry that other projects show leaves a gap there; that is worth a question. */
export async function mayRemove(id) {
  const users = await elsewhere(id), rest = users.length - 8;
  return !users.length || ask(t("“{title}” — delete this entry?", { title: item(id).title }), html`<p>${t("Other projects link to this entry. After deletion, those links will show that the entry is missing.")}</p>
    <ul class="used-in">${users.slice(0, 8).map(({ title, projectName }) => html`<li>${title} <small>${projectName}</small></li>`)}${rest > 0 && html`<li>${t("and {n} more", { n: rest })}</li>`}</ul>`, t("Delete"), { danger: true });
}

Object.assign(ACTIONS, {
  "manage-links": guard(({ dataset: { id } }) => connect(Number(id))), "item-include": guard(({ dataset: { id } }) => include(Number(id))),
  "insert-reference": guard(insertReference), follow: guard(follow),
});

// ── What a reference leads to, before it is followed ────────

let tip = null;
const dismiss = () => { tip?.remove(); tip = null; };
function preview({ target, relatedTarget }) {
  const button = target.closest?.("[data-act=follow]"), entry = button && !button.contains(relatedTarget) && anywhere(Number(button.dataset.id));
  if (!entry || entry.pending || entry.gone) return;
  dismiss();
  const { id, title, body, fileName, url, certainty, projectName } = entry, path = projectName ? [projectName, ...entry.path] : trail(entry.parent).map((topic) => topic.title);
  tip = Object.assign(document.createElement("aside"), { className: "ref-preview", role: "tooltip" });
  fill(tip, html`<small>${[`#${id}`, path.join(" › "), certaintyLabel(certainty)].filter(Boolean).join(" · ")}</small><strong>${title}</strong>${(body || fileName || url || "").slice(0, 240)}`);
  document.body.append(tip);
  const { left, top, bottom } = button.getBoundingClientRect(), { offsetWidth: width, offsetHeight: height } = tip;
  tip.style.left = `${Math.max(8, Math.min(left, innerWidth - width - 8))}px`;
  tip.style.top = `${bottom + height + 12 < innerHeight ? bottom + 5 : Math.max(8, top - height - 5)}px`;
}
for (const name of ["mouseover", "focusin"]) document.addEventListener(name, preview);
for (const name of ["mouseout", "focusout"]) document.addEventListener(name, ({ target, relatedTarget }) => { const button = target.closest?.("[data-act=follow]"); if (button && !button.contains(relatedTarget)) dismiss(); });
for (const name of ["scroll", "click", "keydown"]) document.addEventListener(name, dismiss, true);
