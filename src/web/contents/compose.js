// A new document from entries that already exist. Somebody chooses a branch or single entries, and a form.
// The texts can be put together word for word at once, or an order goes to whatever chat app the person
// uses: a connected one reads and files the result itself, any other gets the texts along and its answer
// comes back by paste. Astwerk calls no model.
import { $, $$, ACTIONS, S, api, area, ask, atSamePlace, browserChats, creation, date, download, draw, entryLine, formatNumber, gather, generation as workspaceGeneration, go, guard, html, hueOf, icon, inside, isTopic, item, kids, kindIcon, markdown, paged, reload, rich, scoped, spelledOut, subtree, t, tc, tn, toast, topicPaths, trail, patchEntry, watch } from "../core.js";
import { prefix } from "../../shared/unicode.mjs";
import { answerFrom } from "../core/paste.js";
import { closeEditor, part, pickTopic } from "../parts.js";
import { basisNow, newer, readBasis } from "../../shared/basis.mjs";
import { session } from "./session.js";
import { FORMS, assemble, basisSection, entriesOf, formNamed, inLine, orderFor, outline, readAnswer, wordsIn } from "./writing.js";

/** Long texts are only shown in part; what is copied or filed is always whole. Beyond `MANY` words a chat may not take them at once. */
const SHOWN = 40_000, MANY = 25_000;

// ── What somebody chose and typed ───────────────────────────

/** The draft of the open project; it lasts as long as the tab. `parent` is only there once a place was chosen, `sent` once an order was copied for a chat. */
let ui = null;
const filing = new Map(), filed = new WeakSet();
/** The apps that ever worked here decide which way fits first. */
let apps = null;

const knowledge = (entry) => !isTopic(entry) && area(entry) !== "todo";
const within = (scope) => subtree(scope).filter(knowledge);
/** Documents made from the same entries stay out at first, or the next one would say everything twice. */
const proposal = (scope) => {
  const entries = within(scope);
  return { scope, picked: new Set(entries.filter(({ body }) => !readBasis(body)).map(({ id }) => id)), closed: new Set(entries.length > 60 ? subtree(scope).filter(isTopic).map(({ id }) => id) : []) };
};
const keyOf = () => scoped(`astwerk:compose:${S.data.project.id}`);
const blank = (scope) => ({ ...proposal(scope), key: keyOf(), generation: S.data.generation ?? 0, form: "collection", title: "", purpose: "", answer: "", target: null });
const keep = () => {
  filed.delete(ui);
  const pending = filing.get(ui.key);
  if (pending) pending.changed = true;
  session.write(ui.key, { ...ui, picked: [...ui.picked], closed: [...ui.closed] });
};

const detached = draft => draft.generation !== (S.data.generation ?? 0) || (draft.target && !item(draft.target));
function draft() {
  if (ui?.key !== keyOf() || filed.has(ui)) {
    const { picked, closed, ...typed } = session.read(keyOf());
    ui = { ...blank(S.topic), ...typed, ...(picked && typed.generation === undefined && { generation: 0 }), ...(picked && { picked: new Set(picked), closed: new Set(closed) }) };
  }
  if (detached(ui)) return ui;
  // Another address is another branch with entries of its own. What was typed still counts, and a document keeps what it rests on.
  if (ui.scope !== S.topic) Object.assign(ui, ui.target ? { scope: S.topic } : proposal(S.topic));
  if (ui.parent && !isTopic(item(ui.parent))) delete ui.parent;
  return ui;
}

/** Opens the page for a branch, with some of its entries chosen or, with `target`, to renew a document. */
export function startCompose({ scope = null, ids = null, target = null, form = "collection" } = {}) {
  const previous = session.read(keyOf());
  if ((previous.title || previous.purpose || previous.answer) && !window.confirm(t("Discard draft") + "?")) return go("compose", previous.scope);
  ui = { ...blank(scope), form, target, targetRevision: item(target)?.item_revision };
  if (ids) ui.picked = new Set(ids);
  for (const id of ids ?? []) for (const above of trail(id)) ui.closed.delete(above.id);
  keep();
  return go("compose", scope);
}

/** Enter from Your AI. Keep work in progress, but start a fresh selection empty. */
export function forBrowser() {
  const previous = session.read(ui.key);
  change({ via: "chat", form: ui.form === "collection" ? "summary" : ui.form, ...(!previous.picked && { picked: new Set() }) });
  $(".cp-basis")?.scrollIntoView({ block: "center" });
}

// ── What comes of it ────────────────────────────────────────

const place = (id) => (id === null ? S.data.project.name : item(id).title);
const placeOf = () => (ui.target ? trail(item(ui.target).parent).findLast(isTopic)?.id ?? null : ui.parent === undefined ? ui.scope : ui.parent);
const proposed = () => (ui.form === "collection" ? place(ui.scope) : `${t(FORMS[ui.form].name)}: ${place(ui.scope)}`);
const titleOf = () => item(ui.target)?.title ?? (ui.title.trim() || proposed());
const parts = () => outline(kids, ui.scope, ({ id }) => ui.picked.has(id));
const collected = () => assemble(parts(), ui.scope === null ? "" : item(ui.scope).body);
const byChat = () => ui.form !== "collection" && !(ui.via ? ui.via === "app" : apps?.length);
/** When the document was written that is being renewed. */
const writtenAt = (old) => old && (readBasis(old.body)?.at ?? old.updated);
const news = (entry, since) => (!since || !newer(entry.updated, since) ? "" : newer(entry.created, since) ? tc("feature", "New") : tc("feature", "Modified"));

/** Whoever reads outside of Astwerk cannot follow a number. */
function spelled(outlined) {
  // parts() built a fresh outline. Replace only its references, never the originals.
  for (const part of inLine(outlined)) if (!isTopic(part.entry)) part.entry = { ...part.entry, body: spelledOut(part.entry) };
  return outlined;
}
function order() {
  const chosen = parts(), target = item(ui.target), since = writtenAt(target);
  return orderFor(byChat() ? spelled(chosen) : chosen, { form: ui.form, app: !byChat(), title: titleOf(), purpose: ui.purpose, project: S.data.project, parent: placeOf(), at: new Date().toISOString(),
    links: S.data.links, target, changed: entriesOf(chosen).filter((entry) => news(entry, since)) });
}

// ── The page ────────────────────────────────────────────────

/** The entries of the branch with their boxes; `partly` collects the boxes that speak for several entries of which only some are chosen. */
function tree(outlined, since, partly) {
  const flat = inLine(outlined), counts = new Map(), visible = [];
  // Count each subtree once, including entries folded out of sight.
  for (let i = flat.length - 1; i >= 0; i--) {
    const { entry, below } = flat[i];
    let total = Number(!isTopic(entry)), n = Number(!isTopic(entry) && ui.picked.has(entry.id));
    for (const part of below) {
      const child = counts.get(part.entry.id);
      total += child.total;
      n += child.n;
    }
    counts.set(entry.id, { total, n });
  }
  let folded = Infinity;
  for (const part of flat) {
    if (part.level > folded) continue;
    folded = ui.closed.has(part.entry.id) ? part.level : Infinity;
    visible.push(part);
  }
  return paged(`compose-${ui.key}-${ui.scope}`, visible, ({ entry, level }) => {
    const indent = Math.min(level - 2, 8);
    const { id, kind, title } = entry;
    if (!isTopic(entry)) {
      const mark = news(entry, since) || (readBasis(entry.body) && t("Created from entries"));
      return html`<li data-key="${id}" style="--level:${indent}"><label class="cp-entry"><input type="checkbox" data-entry="${id}" ${ui.picked.has(id) && "checked"}><span class="k-${kind}">${icon(kindIcon(entry), 15)}</span><span>${title}</span>${mark && html`<em>${mark}</em>`}</label></li>`;
    }
    const { total, n } = counts.get(id);
    if (n && n < total) partly.add(id);
    return html`<li data-key="${id}" style="--level:${indent};--h:${hueOf(id)}"><details data-topic="${id}" ${!ui.closed.has(id) && "open"}><summary><input type="checkbox" data-branch="${id}" ${n === total && "checked"} aria-label="${t("{name} and all its contents", { name: title })}">
      <i class="cp-dot"></i><span>${title}</span><small>${n === total ? n : t("{n} of {total}", { n, total })}</small></summary></details></li>`;
  });
}

function hints(chat, words, old) {
  const { aiAccess } = S.data.project;
  return [
    chat ? t("Paste this prompt with the selected texts into a chat, then bring the response back here.")
      : old ? t("Paste this prompt into a connected app. It will read the entries and update the document.")
        : t("Paste this prompt into a connected app. It will read the entries and save the document under “{name}”.", { name: place(placeOf()) }),
    !chat && aiAccess !== "write" && html`<b>${aiAccess === "none" ? t("This project is blocked for AI apps.") : t("AI apps may only read this project.")}</b> <button type="button" class="link" data-act="page" data-page="integrations">${t("Change access")}</button>`,
    chat && words > MANY && rich("<b>Approximately {n} words.</b> This may exceed the chat’s limit. Choose fewer entries or use a connected app.", { n: formatNumber(words) }),
  ];
}

export function render(view) {
  const { scope, form, target, title, purpose, answer } = draft();
  if (detached(ui)) {
    draw(view, html`<section class="compose topic-page">
      <header class="page-head"><h1>${t("Unsaved draft")}</h1>
      <p role="alert">${t("The workspace or document has changed. Copy your draft before starting a new document.")}</p></header>
      <textarea id="cp-rescue" readonly rows="12" aria-label="${t("Your draft")}">${[title, purpose, answer].filter(Boolean).join("\n\n")}</textarea>
      <button class="btn" data-act="compose-discard">${t("Discard draft")}</button></section>`);
    return;
  }
  const old = item(target), since = writtenAt(old), own = form === "collection", chat = byChat(), partly = new Set();
  if (!apps) { apps = []; api("GET", "/api/clients").then((list) => { apps = list; again(); }, () => { /* then a chat fits first */ }); }
  const offered = outline(kids, scope, (entry) => knowledge(entry) && entry !== old), all = entriesOf(offered), entries = entriesOf(parts()), none = !entries.length && "disabled";
  const words = entries.reduce((sum, { body }) => sum + wordsIn(body), 0), whole = entries.length > 0 && (own ? collected() : order()), cut = whole.length > SHOWN, shown = cut ? whole.slice(0, whole.lastIndexOf("\n", SHOWN)) : whole;
  if (entries.length && entries.length < all.length) partly.add("all");
  draw(view, html`<div class="compose topic-page" data-key="compose-${S.data.project.id}">
    <header class="page-head"><h1>${old ? t("Update document") : t("Create document")}</h1><p>${old ? t("“{title}” was last updated on {date}. The sources below show what has changed since then.", { title: old.title, date: date(since) })
      : t("Create a document from existing entries. The originals stay unchanged.")}</p></header>
    <div class="cp-grid"><div class="cp-set">
        <fieldset class="cp-forms"><legend>${t("Format")}</legend>${Object.entries(FORMS).map(([key, { name, line }]) => html`<label><input type="radio" name="cp-form" value="${key}" ${form === key && "checked"}><span><b>${t(name)}</b><small>${t(line)}</small></span></label>`)}</fieldset>
        <section class="cp-fields">${!old && html`<label>${t("Title")}<input id="cp-title" value="${title}" placeholder="${proposed()}" maxlength="300" autocomplete="off"></label>
          <div class="cp-place"><span>${t("Location")}</span><button type="button" class="btn small" data-act="compose-place">${icon("folder", 14)} ${place(placeOf())}</button></div>`}
          <label class="cp-purpose" ${own && "hidden"}>${t("For what and for whom?")}<textarea id="cp-purpose" rows="3" placeholder="${t("For example, help the board decide whether to continue funding the project.")}">${purpose}</textarea></label></section>
        <section class="cp-basis"><h2>${t("Basis")}</h2>
          <select id="cp-scope" class="cn-choice" aria-label="${t("Topic")}"><option value="">${S.data.project.name}</option>${topicPaths().map(({ id, path }) => html`<option value="${id}" ${id === scope && "selected"}>${path}</option>`)}</select>
          <label class="cp-all"><input type="checkbox" data-all aria-label="${t("All entries")}" ${entries.length > 0 && entries.length === all.length && "checked"}><span class="cp-count" role="status">${tn(words, "{entries}, about {n} word", "{entries}, about {n} words", { entries: entryLine(entries.length) })}</span></label>
          <ul class="cp-tree">${offered.length ? tree(offered, since, partly) : html`<li class="cp-none">${t("There is nothing here yet.")}</li>`}</ul></section></div>
      <section class="cp-out" data-key="results-${old?.id ?? "new"}" aria-label="${tc("feature", "Results")}">
        <header class="cp-bar">${own ? html`<h2>${t("Preview")}</h2><span class="gap"></span>
            <button type="button" class="btn small" data-act="compose-save" ${none}>${icon("download", 15)} ${t("As Markdown")}</button>
            <button type="button" class="btn small primary" data-act="compose-file" ${none}>${old ? t("Update document") : t("Create a document")}</button>`
          : html`<h2>${t("Prompt")}</h2><div class="seg" role="group" aria-label="${t("For")}">${[["app", t("Connected AI app")], ["chat", t("Other chat")]].map(([via, label]) => html`<button type="button" class="${chat === (via === "chat") && "on"}" aria-pressed="${chat === (via === "chat")}" data-act="compose-via" data-via="${via}">${label}</button>`)}</div><span class="gap"></span>
            <button type="button" class="btn small primary" data-act="compose-copy" ${none}>${t("Copy prompt")}</button>`}</header>
        <div class="cp-hint">${(own ? [old && t("This replaces the document text. The previous version stays in the version history.")] : none ? [] : hints(chat, words, old)).map((hint) => hint && html`<p>${hint}</p>`)}</div>
        ${chat && browserChats()}
        <div class="cp-back" ${!chat && "hidden"}><label for="cp-answer">${t("Chat response")}</label><textarea id="cp-answer" rows="4" placeholder="${t("Paste here")}">${answer}</textarea>
          <button type="button" class="btn small primary" data-act="compose-answer" ${(none || !answer.trim()) && "disabled"}>${old ? t("Update document") : t("Save as a document")}</button></div>
        <div class="cp-sheet" tabindex="0" role="region" aria-label="Text">${none ? html`<p class="cp-none">${t("Select at least one entry on the left.")}</p>` : own ? html`<h1>${titleOf()}</h1><div class="md">${markdown(shown, inside({ id: null, updated: new Date().toISOString() }))}</div>` : html`<pre>${shown}</pre>`}
          ${cut && html`<p class="cp-none">${t("The preview stops here. The full text will be copied or saved.")}</p>`}</div>
      </section></div></div>`);
  for (const box of $$("[data-branch], [data-all]", view)) box.indeterminate = partly.has(Number(box.dataset.branch) || "all");
  watch(view.firstElementChild, again);
}
function again() { if (S.view === "compose") render($("#view")); }
const change = (fields) => { Object.assign(ui, fields); keep(); again(); };

const TYPED = { "cp-title": "title", "cp-purpose": "purpose", "cp-answer": "answer" };
let typing;
document.addEventListener("input", ({ target }) => {
  if (!TYPED[target.id]) return;
  ui[TYPED[target.id]] = target.value;
  keep();
  clearTimeout(typing);
  typing = setTimeout(again, 150);
});
// Copied from the page of a chat, headings and lists arrive as formatting.
document.addEventListener("paste", (e) => {
  const field = e.target, text = field.id === "cp-answer" && answerFrom(e.clipboardData);
  if (!text) return;
  e.preventDefault();
  field.setRangeText(text, field.selectionStart, field.selectionEnd, "end");
  field.dispatchEvent(new Event("input", { bubbles: true }));
});
document.addEventListener("change", ({ target }) => {
  if (!target.closest(".compose")) return;
  const { entry, branch, all } = target.dataset;
  if (target.id === "cp-scope") return go("compose", Number(target.value) || null);
  if (target.name === "cp-form") return change({ form: target.value });
  if (!entry && !branch && all === undefined) return;
  for (const id of entry ? [Number(entry)] : within(Number(branch) || ui.scope).map((each) => each.id)) if (id !== ui.target) ui.picked[target.checked ? "add" : "delete"](id);
  change();
});
document.addEventListener("toggle", ({ target }) => {
  if (!target.matches(".compose [data-topic]")) return;
  const id = Number(target.dataset.topic);
  if (!target.isConnected || ui.closed.has(id) !== target.open) return;
  ui.closed[target.open ? "delete" : "add"](id);
  change();
}, true);

// ── Filing it ───────────────────────────────────────────────

/** Puts a text away as a document with what it rests on, or in the place of the one that is being renewed. */
const file = guard(async (text, { title = titleOf(), at, ...fields } = {}) => {
  const mine = ui, { target, form, generation } = mine, project = S.data.project.id;
  if (filing.has(mine.key) || filed.has(mine) || detached(mine)) return;
  const parent = placeOf(), entries = entriesOf(parts()), old = item(target);
  const pending = { changed: false }, here = atSamePlace();
  filing.set(mine.key, pending);
  try {
    const body = time => `${text.trim()}\n\n${basisSection(entries, at ?? time, form)}`;
    let made;
    if (old) {
      // Only the revision shown before confirmation may be replaced.
      const revision = form === "collection" ? mine.targetRevision : mine.sent?.revision ?? mine.targetRevision;
      if (revision !== old.item_revision && !await ask(t("Replace the newer text?"),
        html`<p>${t("The document has changed since you started. Check the current text before replacing it.")}</p>`, t("Replace"))) return;
      if (ui !== mine || mine.key !== keyOf() || detached(mine) || pending.changed) return;
      made = (await patchEntry(target, { body: body(new Date().toISOString()), expected_revision: old.item_revision })).next;
      mine.targetRevision = made.item_revision;
    } else {
      const input = [text, title, parent, fields, form, at, entries.map(({ id, title }) => [id, title])];
      made = await creation("compose " + project, input, ({ request_id, stamp }, seen) =>
        api("POST", `/api/projects/${project}/items`, {
          kind: "document", title: prefix(title, 500), body: body(new Date(stamp).toISOString()), parent, ...fields, request_id,
        }, undefined, seen), { seen: generation });
    }
    if (S.data?.project.id === project && S.data.generation === generation)
      await reload().catch(error => toast(t("The board could not be updated. {error}", { error: error.message }), "error"));
    // A successful write into the old workspace may have disappeared in
    // the restore. Keep the original text available for manual recovery.
    if (workspaceGeneration !== generation)
      return toast(t("The workspace or document has changed. Copy your draft before starting a new document."), "error");
    if (pending.changed || (ui !== mine && ui?.key === mine.key)) {
      toast(target ? t("Document updated") : t("Document created"));
      return;
    }
    session.write(mine.key, {});
    // Meanwhile the person may have begun another document or gone elsewhere.
    const stays = here() && ui === mine && S.view === "compose" && S.data?.project.id === project;
    // Keep the text fields usable until they leave the screen. A last
    // keystroke during navigation starts a new draft in keep().
    filed.add(mine);
    if (stays) {
      const moving = parent === null ? go("contents") : go("topic", parent), there = atSamePlace();
      await moving;
      const editor = await part("editor");
      if (there() && S.data?.project.id === project && S.data.generation === generation) await editor.openItem(made.id);
    }
    toast(target ? t("Document updated") : t("Document created"));
  } finally { filing.delete(mine.key); }
});

Object.assign(ACTIONS, {
  "compose-discard": () => {
    if (!detached(ui) || !window.confirm(t("Discard draft") + "?")) return;
    session.write(ui.key, {});
    ui = null;
    again();
  },
  // From a menu: the branch with everything in it. From a document: what it rests on.
  compose: ({ dataset: { id } }) => startCompose({ scope: Number(id) || null }),
  "compose-again": guard(async ({ dataset: { id } }) => {
    await closeEditor();
    const target = item(id), basis = readBasis(target.body), ids = basisNow(basis, { item, items: S.data.items }).flatMap(({ i }) => i?.id ?? []);
    // The smallest branch that holds all of them; what came into it since shows up beside them.
    const [first, ...others] = ids.map((each) => trail(item(each).parent).filter(isTopic).map((topic) => topic.id));
    return startCompose({ scope: first?.findLast((topic) => others.every((path) => path.includes(topic))) ?? null, ids, target: target.id, form: formNamed(basis.form) });
  }),
  "compose-via": ({ dataset: { via } }) => change({ via }),
  "compose-place": guard(async () => {
    const parent = await pickTopic(t("Save document under"), placeOf());
    if (parent !== undefined) change({ parent });
  }),
  "compose-file": () => file(collected()),
  "compose-save": guard(async () => {
    const name = titleOf(), text = collected();
    await gather([text]);
    download(`${name.replace(/[\\/:*?"<>|\p{Cc}\s]+/gu, " ").trim().slice(0, 120) || t("Document")}.md`, `# ${name}\n\n${spelledOut({ id: null, body: text })}\n`, "text/markdown");
  }),
  "compose-copy": guard(async () => {
    const chat = byChat();
    if (chat) await gather(entriesOf(parts()).map(({ body }) => body));
    await navigator.clipboard.writeText(order());
    toast(chat ? t("Prompt copied") : t("The document will appear here when the app saves it."));
    if (!chat) return;
    change({ sent: { at: new Date().toISOString(), revision: item(ui.target)?.item_revision } });
    $("#cp-answer").focus();
  }),
  "compose-answer": guard(async () => {
    const { title, body } = readAnswer(ui.answer, item(ui.target)?.title ?? ui.title.trim()), { sent } = ui;
    if (!body) return toast(t("The response contains no text."), "error");
    // The document rests on the entries as they were when the chat got them.
    return file(body, { title: ui.title.trim() || title || proposed(), at: sent?.at, origin: "KI-Chat", review: true });
  }),
});
