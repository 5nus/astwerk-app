// Everything that adds something: a new entry or project, files and copied text
// that already exist, and whole projects from a file.
import { $, ACTIONS, FILE_MIB, PROJECT_MIB, S, projectLabel, ZIP_MIB, todoSaver, actions, allProjects, api, ask, create, quickAdd, createOnce, creation, generation, draw, fill, go, guard, html, icon, insertItem, isTopic, item, jsonFile, kindLabel, msg, openDialog, popMenu, reload, rich, saveAndReload, scoped, serverText, stored, sync, t, tc, tn, toast, topicOptions, uploadOnce } from "../core.js";
import { addEntries, addOwnTemplates, createTask, here, hintSimilar, openItem, showInTree, taskChoices } from "../parts.js";
import { answerFrom } from "../core/paste.js";
import { contextTopic } from "./input.js";

const MIB = 1024 * 1024;
/** The place a button names: a topic, null for the project itself, or what applies without one. */
const parentOf = ({ dataset: { parent } }, otherwise) => (parent === undefined ? otherwise : Number(parent) || null);
/** One of the person's own templates stands in a list of templates as "own:ID". */
const ownTemplate = (value) => (value.startsWith("own:") ? Number(value.slice(4)) : undefined);

// ── New entries ─────────────────────────────────────────────

const NEW = [["note", msg("Thoughts, ideas, minutes")], ["source", msg("Article, web page, post")], ["task", msg("For the to-do list")], ["topic", msg("A new area on the mind map")],
  ["document", msg("A longer piece of writing")], ["finding", msg("Finding and evidence")], ["decision", msg("Proposal or decision")], ["question", msg("Open question")]];
/** Starting texts for a document: headings to write into, nothing that has to be filled in. */
const DOCUMENTS = {
  talk: [msg("Conversation note"), msg("## Context\n\n## Discussion\n\n## Agreements\n\n## Open questions\n")],
  decision: [msg("Decision brief"), msg("## Question\n\n## Options\n\n## Recommendation\n\n## Consequences\n")],
  research: [msg("Research"), msg("## Research question\n\n## Results\n\n## Sources\n\n## Next steps\n")],
};

async function newEntry(kind, parent, keepPlace) {
  const saveTask = todoSaver();
  let created;
  const closed = openDialog(html`<h2>${t("New")}</h2>
    <div class="kind-grid" role="radiogroup">${NEW.map(([name, what]) => html`<label class="kind-opt k-${name}"><input type="radio" name="kind" value="${name}" ${name === kind && "checked"}><span class="kicon">${icon(name, 18)}</span><b>${kindLabel(name)}</b><small>${t(what)}</small></label>`)}</div>
    <input id="nw-title" placeholder="${t("Title")}" autocomplete="off" required autofocus aria-label="${t("Title")}">
    <input id="nw-url" type="url" placeholder="${t("https://… Address of the source")}" aria-label="${t("Address")}">
    <label class="field" id="nw-template-field"><span>${t("Template")}</span><select id="nw-template"><option value="">${t("Empty")}</option>${Object.entries(DOCUMENTS).map(([name, [title]]) => html`<option value="${name}">${t(title)}</option>`)}</select></label>
    <div id="nw-todos"></div>
    <label class="field"><span>${t("File in")}</span><select id="nw-parent">${topicOptions(parent)}</select></label>
    <p class="hint">${rich("Just drag files and images into the window. Existing material: {link}.", { link: html`<a href="#" data-act="capture">${t("Import files or text")}</a>` })}</p>
    ${actions(t("Create"))}`, false, save);
  const chosen = () => $("#dialog [name=kind]:checked").value;
  const adapt = async () => {
    const task = chosen() === "task", todos = $("#nw-todos");
    $("#nw-url").disabled = $("#nw-url").hidden = chosen() !== "source";
    $("#nw-template-field").hidden = chosen() !== "document";
    $("#nw-parent").parentElement.hidden = task;
    todos.hidden = !task;
    if (task && !todos.childElementCount) fill(todos, await taskChoices());
  };
  $("#dialog .kind-grid").addEventListener("change", adapt);
  adapt();
  addOwnTemplates($("#nw-template"), "document");
  async function save() {
    const title = $("#nw-title").value, place = $("#nw-parent").value, template = $("#nw-template").value;
    kind = chosen();
    if (kind === "task") {
      created = { id: await createTask(title, "", undefined, undefined, saveTask) };
      return !!created.id;
    }
    created = await saveAndReload(insertItem({ kind, title, url: (kind === "source" && $("#nw-url").value) || null, parent: place === "auto" ? place : Number(place) || null,
      ...(kind === "document" && (DOCUMENTS[template] ? { body: t(DOCUMENTS[template][1]) } : { templateId: ownTemplate(template) })) }));
  }
  if (await closed !== "go" || !created || !item(created.id)) return;
  const { id, placedUnder } = created;
  if (kind === "task") return openItem(id);
  if (kind === "topic") return showInTree(id);
  openItem(id, { keepPlace });
  if (!await hintSimilar(id) && placedUnder) toast(t("Filed in “{title}”", { title: item(placedUnder.id).title }));
}
const quick = (kind, title) => quickAdd(async (el) => { const { id } = await create({ kind, title: title(), parent: parentOf(el, null) }); if (item(id)) openItem(id, { select: true }); });

// ── Files and text ──────────────────────────────────────────

const ORIGIN = scoped("astwerk:origin");
const capture = (fields) => createOnce("POST", `/api/projects/${S.data.project.id}/capture`, fields);
const countIn = (list) => list.reduce((sum, { children }) => sum + 1 + countIn(children), 0);
const planned = ({ kind, title, parentTitle, children }) => html`<li><span class="kicon k-${kind}">${icon(kind, 13)}</span><b>${title}</b>${parentTitle !== undefined && html`<span class="to">→ ${parentTitle ?? t("Project level")}</span>`}${children.length > 0 && html`<ul>${children.map(planned)}</ul>`}</li>`;

/**
 * The one way in for what already exists: files as they are, or a copied text that is split into entries.
 * `under` is the place it was opened from (null: the project itself); without one, Astwerk suggests where it belongs.
 */
export async function importText(prefill = "", under = undefined, chat = "") {
  const place = under === undefined ? contextTopic() : under, named = typeof place === "number";
  const closed = openDialog(html`<h2>${chat ? t("Paste reply into “{project}”", { project: S.data.project.name }) : t("Import files or text")}</h2>
    <label class="field"><span>${t("File in")}</span><select id="cap-target"><option value="auto">${t("Automatic filing")}</option>${named && html`<option value="here" ${under !== undefined && "selected"}>${item(place).title}</option>`}<option value="root" ${under === null && "selected"}>${t("Inbox (sort later)")}</option></select></label>
    <label class="cap-files" ${chat && "hidden"}>${icon("upload", 20)}<span><b>${t("Choose files or images")}</b><small>${t("or drag them here")} · CSL-JSON, BibTeX</small></span><input type="file" id="cap-files" multiple aria-label="${t("Choose files or images")}"></label>
    <textarea id="cap-text" rows="7" aria-label="${t("Text")}" placeholder="${t("Or paste text here…")}">${prefill}</textarea>
    <p class="hint">${rich("Text is split up: headings, lines such as <code>Decision: …</code> or <code>Question: …</code> and checkboxes <code>- [ ] …</code> become separate entries. You see a preview before anything is saved.")}</p>
    <label class="field"><span>${t("Origin of the text")}</span><input id="cap-origin" list="origins" value="${chat || stored.read(ORIGIN, "ChatGPT")}"></label>
    <datalist id="origins">${["ChatGPT", "Claude", "Gemini", "Obsidian", t("Email"), t("Conversation"), t("Own note")].map((origin) => html`<option value="${origin}">`)}</datalist>
    <div id="cap-preview" class="plan"></div>
    <div class="actions"><button value="cancel" class="btn" formnovalidate>${t("Cancel")}</button><button class="btn primary" id="cap-go" value="go" disabled>${t("Add")}</button></div>`, true, async () => {
    if (confirm.disabled) return false;
    const origin = $("#cap-origin").value.trim() || t("Pasted");
    created = await saveAndReload(capture({ text: text.value, parent: parent(), origin }));
    if (!chat) stored.write(ORIGIN, origin);
  });
  const text = $("#cap-text"), target = $("#cap-target"), confirm = $("#cap-go"), planBox = $("#cap-preview");
  const parent = () => ({ auto: "auto", root: null, here: place })[target.value];
  let timer, created, version = 0, files = [];
  const preview = async (request) => {
    try {
      const plan = await capture({ text: text.value, parent: parent(), dry: true }), n = countIn(plan);
      if (request !== version) return;
      draw(planBox, html`<h4>${tn(n, "Preview: {n} entry", "Preview: {n} entries")}</h4><ul>${plan.map(planned)}</ul>`);
      confirm.disabled = false;
      confirm.textContent = t("Add {n}", { n });
    } catch (error) { if (request === version) draw(planBox, html`<p class="error-box">${error.message}</p>`); }
  };
  const changed = (delay = 0) => {
    clearTimeout(timer);
    version++;
    confirm.disabled = true;
    confirm.textContent = t("Add");
    fill(planBox, "");
    if (text.value.trim()) timer = setTimeout(preview, delay, version);
  };
  const take = (list) => { files = [...list]; if (files.length) $("#dialog").close("files"); };
  if (chat) text.addEventListener("paste", (event) => {
    const reply = answerFrom(event.clipboardData);
    if (!reply) return;
    event.preventDefault();
    text.setRangeText(reply, text.selectionStart, text.selectionEnd, "end");
    changed();
  });
  text.addEventListener("input", () => changed(250));
  target.addEventListener("change", () => changed());
  if (prefill) changed();
  $("#cap-files").addEventListener("change", ({ target: input }) => take(input.files));
  // A screenshot or a PDF from the clipboard goes the same way as a chosen file.
  $("#dialog form").addEventListener("paste", (e) => { if (!chat && e.clipboardData.files.length) { e.preventDefault(); take(e.clipboardData.files); } });
  setTimeout(() => text.focus());
  const answer = await closed;
  clearTimeout(timer);
  version++;
  if (answer === "files") return upload(files, parent());
  if (answer !== "go" || !created) return;
  toast(tn(created.length, "{n} entry added", "{n} entries added"), "", { label: tc("toast", "Show"), run: () => openItem(created[0].id) });
}

export const upload = guard(async (files, parent = contextTopic()) => {
  const { id } = S.data.project, { generation } = S.data, created = [], failed = [], open = () => S.data?.project.id === id && S.data.generation === generation;
  if (files.some(({ name }) => /\.astwerk\.json$/i.test(name))) return files.length === 1 ? importProject(files[0]) : toast(t("Please import one project at a time."), "error");
  for (const file of files) {
    try {
      // The limits of the server: said before sending, not after a transfer it cannot take.
      if (file.size > FILE_MIB * MIB) throw new Error(t("Maximum {n} MiB per file.", { n: FILE_MIB }));
      created.push(...await uploadOnce(`/api/projects/${id}/files`, new URLSearchParams({ name: file.name, parent: parent === "auto" ? "" : parent ?? "root" }), file, generation));
    } catch (error) { failed.push(`${file.name} – ${error.message}`); }
  }
  if (open() && created.length) await reload();
  if (open() && created.length === 1) openItem(created[0].id);
  else if (open() && created.length) {
    if (S.view === "tree") showInTree(created[0].id);
    toast(tn(created.length, "{n} entry filed", "{n} entries filed"));
  }
  if (failed.length) toast(failed.join(" · "), "error");
});

// ── Projects ────────────────────────────────────────────────

export const FIRST_PROJECT = () => t("My first project");
async function newProject() {
  let created;
  const others = allProjects(), closed = openDialog(html`<h2>${t("New project")}</h2><label class="field"><span>${t("Project name")}</span><input id="np-name" required autofocus maxlength="200" autocomplete="off"></label>
    <label class="field"><span>${t("Structure")}</span><select id="np-structure"><option value="">${t("Start blank")}</option>
      <option value="basic">${t("Basic structure: goals, research, decisions, implementation, open questions")}</option>
      ${others.length > 0 && html`<optgroup label="${t("Copy topics only from")}">${others.map(project => html`<option value="${project.id}">${projectLabel(project)}</option>`)}</optgroup>`}</select></label>
    ${actions(t("Create"))}`, false, async () => {
    const structure = $("#np-structure").value, source = others.find(project => project.id === Number(structure));
    created = await createOnce("POST", "/api/projects", { name: $("#np-name").value, template: structure === "basic", templateId: ownTemplate(structure), topicsFrom: source?.id, expected_revision: source?.rev });
  });
  addOwnTemplates($("#np-structure"), "project");
  if (await closed !== "go") return;
  here.start?.begun();
  await go("tree", null, created.id);
}

export async function importProject(file) {
  if (file.size > PROJECT_MIB * MIB) return toast(t("Maximum {n} MiB per project import.", { n: PROJECT_MIB }), "error");
  const data = await jsonFile(file);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error(t("Invalid JSON file."));
  // Import content only. An export cannot choose how a later request is retried.
  delete data.request_id;
  delete data.expected_revision;
  delete data.dry;
  const { id, name } = await createOnce("POST", "/api/import", data);
  await go("tree", null, id);
  toast(t("Project “{name}” imported", { name }) + ". " + t("AI access is off for imported projects. You can enable it in Settings."));
}

const listed = (label, values, hint, open = false) => values.length > 0 && html`<details${open && html` open`}><summary>${label} (${values.length})</summary>${hint && html`<p class="hint">${hint}</p>`}<ul class="import-list">${values.map((value) => html`<li>${value}</li>`)}</ul></details>`;
const vault = (plan, account) => html`<section><h3>${plan.name}</h3>
  <p>${t("{items} Entries: {notes} notes, {topics} folders as topics, {attachments} other files, {links} links.", plan)}</p>
  ${plan.damaged?.length > 0 && listed(t("Missing or damaged attachments"), plan.damaged)}
  ${listed(t("Skipped"), plan.skipped.map(serverText))}${listed(tc("feature", "Notes"), plan.warnings.map(serverText), "", account)}
  ${listed(t("Custom properties"), plan.properties, t("These properties stay at the end of each entry and are restored on export."))}
  ${listed(t("Unresolved links"), plan.unresolved, t("These links will remain as plain text."))}${listed(t("Ambiguous links"), plan.ambiguous, t("The file with the shortest path was selected."))}
  ${plan.hidden > 0 && html`<p class="hint">${t("{n} Files from hidden folders (e.g. .obsidian, .trash) are omitted.", { n: plan.hidden })}</p>`}</section>`;
/** Shows what a ZIP of Markdown folders would become, and imports it only after that. */
export async function importFolder(file) {
  if (file.size > ZIP_MIB * MIB) return toast(t("Choose a file up to {limit} MiB.", { limit: ZIP_MIB }), "error");
  const seen = generation;
  const send = (more) => api("POST", `/api/import/markdown?${new URLSearchParams({ file: file.name, ...more })}`, new Blob([file], { type: "application/zip" }), undefined, seen);
  toast(t("Checking folder…"));
  const { projects, restorable, fingerprint, confirmation, account } = await send({ preview: "1" });
  if (!await ask(account ? t("Import account data") : t("Import Markdown folders"), html`<p>${projects.length === 1 ? t("This will create a new project.") : t("This will create {n} new projects.", { n: projects.length })} ${t("Your existing projects will stay unchanged.")}</p>
    <p>${t("AI access is off for imported projects. You can enable it in Settings.")}</p>
    ${account && html`<section><h3>${t("What stays in the ZIP file")}</h3><p>${t("Astwerk imports the current state of your projects. The following is not imported, so please keep the file.")}</p>
      <ul class="import-list">${account.map((each) => html`<li>${serverText(each)}</li>`)}</ul></section>`}
    ${projects.map((plan) => vault(plan, !!account))}
    ${restorable && html`<label class="check"><input type="checkbox" id="import-exact"> ${t("Restore exactly from the Astwerk copy in the ZIP file. Changes to the Markdown files are ignored.")}</label>`}`, t("Import"), { wide: true })) return;
  const options = { expected: fingerprint, ...($("#import-exact")?.checked && { exact: "1" }) };
  if (confirmation && !options.exact) {
    if (!await ask(t("Incomplete import"), html`<p role="alert">${t("These attachments will be missing from the imported projects. Keep the original archive.")}</p>
      ${projects.filter(plan => plan.damaged?.length).map(plan => html`<h3>${plan.name}</h3><ul class="import-list">${plan.damaged.map(file => html`<li>${file}</li>`)}</ul>`)}`,
      t("Import without these attachments"), { danger: true, wide: true })) return;
    options.confirmation = confirmation;
  }
  const { projects: [first, ...more], incomplete } = await creation("import/markdown", [file.name, options],
    ({ request_id }) => send({ ...options, request_id }), { seen });
  await sync();
  await go("tree", null, first.id);
  if (incomplete) return toast(t("Incomplete import"), "error");
  toast(more.length ? t("{n} Projects imported", { n: more.length + 1 }) : t("Imported project “{name}”", { name: first.name }));
}

Object.assign(ACTIONS, {
  new: guard((el) => newEntry(el.dataset.kind || "note", parentOf(el, contextTopic()), !!el.closest?.(".library"))),
  "add-menu": async (el) => popMenu(el, await addEntries(parentOf(el, null))),
  "quick-note": quick("note", () => t("New note")), "quick-source": quick("source", () => t("New source")),
  capture: guard((el) => importText("", parentOf(el))),
  "new-project": guard(newProject),
  "rename-project": guard(async () => {
    const { id, rev, name } = S.data.project;
    await ask(t("Rename project"), html`<input id="rp-name" value="${name}" required autocomplete="off">`, t("Save"), {
      save: () => saveAndReload(api("PATCH", `/api/projects/${id}`, { expected_revision: rev, name: $("#rp-name").value })),
    });
  }),
});
