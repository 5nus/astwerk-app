// The inbox: what was captured and lies on the project level without a topic.
// Entries go under a topic one by one or all that are ticked, and the last step
// can be taken back. A suggestion is only chosen beforehand, nothing moves by itself.
import { $, $$, ACTIONS, S, api, date, draw, guard, html, icon, isTopic, item, kindIcon, kindLabel, openDialog, reload, t, tn, toast, topicPaths } from "../core.js";
import { openItem } from "../parts.js";
import { bringer } from "./temporary.js";

const why = ({ source, suggestion: { actor, reason, words } }) => (source === "assistant" ? t("Suggested by {name}: {reason}", { name: bringer(actor), reason })
  : words.length ? t("Suggested: shares the words {words}", { words: words.join(", ") }) : t("Suggested: the topic is about this kind of entry"));

async function openInbox() {
  const project = `/api/projects/${S.data.project.id}`, chosen = new Map();
  let { items, revision } = await api("GET", `${project}/inbox`), last = null, said = "", moving = false;
  /** The topic and the tick of an entry. What somebody chose stays, whatever happens to the others. */
  const choice = ({ id, suggestion }) => { const { parent = suggestion?.parent, ticked = false } = chosen.get(id) ?? {}; return isTopic(item(parent)) ? { parent, ticked } : { ticked: false }; };
  const ticked = () => items.filter((entry) => choice(entry).ticked).map(({ id }) => id);

  function row(entry, topics) {
    const { id, suggestion } = entry, own = item(id), { parent, ticked: on } = choice(entry), idle = (!parent || moving) && "disabled";
    return own && html`<li class="inbox-row" data-id="${id}"><input type="checkbox" class="inbox-pick" aria-label="${t("Select “{title}”", own)}" ${on && "checked"} ${idle}>
      <div class="inbox-entry"><button type="button" class="inbox-open">${icon(kindIcon(own), 15)}<span>${own.title}</span></button> <small>${[kindLabel(own.kind), bringer(own.origin), date(own.created)].filter(Boolean).join(" · ")}</small></div>
      <select class="inbox-target" aria-label="${t("Topic for “{title}”", own)}"><option value="">${t("Choose a topic …")}</option>${topics.map((topic) => html`<option value="${topic.id}" ${topic.id === parent && "selected"}>${topic.path}</option>`)}</select>
      <button type="button" class="btn small inbox-move" ${idle}>${t("Move")}</button>${suggestion && html`<p class="inbox-why">${why(entry)}</p>`}</li>`;
  }
  function content() {
    const topics = topicPaths(), n = ticked().length, note = (text) => html`<li class="inbox-done">${text}</li>`;
    return html`<h2 id="dialog-heading">${t("Inbox")}</h2><p class="hint">${t("Captured entries that are not filed under a topic yet. Nothing moves until you choose.")}</p>
      <div class="inbox-status" role="status">${last ? html`<span>${last.label}</span>${last.token && html`<button type="button" class="btn small">${t("Undo")}</button>`}` : said}</div>
      <ul class="inbox-list">${items.length > 0 && !topics.length && note(t("Create a topic first; then entries can be filed under it."))}${items.length ? items.map((entry) => row(entry, topics)) : note(t("Everything is filed."))}</ul>
      <div class="actions inbox-actions"><button type="button" class="btn ghost inbox-add">${icon("plus", 15)} ${t("Capture something")}</button>
        <button type="button" class="btn inbox-all" ${items.filter((entry) => choice(entry).parent).length < 2 && "hidden"}>${t("Select all with a topic")}</button>
        <button type="button" class="btn primary inbox-selected" ${(!n || moving) && "disabled"}>${t("Move selected ({n})", { n })}</button><button type="button" value="cancel" formnovalidate class="btn">${t("Close")}</button></div>`;
  }
  const dialog = $("#dialog"), closed = openDialog(content(), true), form = $("form", dialog), here = () => dialog.open && form.isConnected;
  const paint = () => draw(form, content());
  async function refresh() {
    await reload();
    ({ items, revision } = await api("GET", `${project}/inbox`));
  }
  const offer = () => { if (last?.token) toast(last.label, "", { label: t("Undo"), run: undo }); };
  const undo = guard(async () => {
    await api("POST", `${project}/undo`, { undo_token: last.token });
    last = null;
    said = t("Move undone.");
    await refresh();
    if (here()) paint();
    else toast(said);
  });
  const move = guard(async (ids) => {
    const rows = $$(".inbox-row", form), at = rows.findIndex(({ dataset }) => dataset.id === String(ids[0]));
    moving = true;
    paint();
    try {
      const { undo_token: token } = await api("PUT", `${project}/inbox`, { expected_revision: revision, moves: ids.map((id) => ({ id, parent: choice(items.find((entry) => entry.id === id)).parent })) });
      last = { label: tn(ids.length, "{n} entry filed", "{n} entries filed"), token };
      for (const id of ids) chosen.delete(id);
      await refresh();
    } catch (error) {
      if (error.status === 409) await refresh();
      throw error;
    } finally {
      moving = false;
      if (here()) {
        paint();
        // The row is gone; the focus goes on to the one after it.
        const next = $$(".inbox-row", form)[at] ?? $$(".inbox-row", form).at(-1);
        if (!form.contains(document.activeElement)) (next ? $$(":is(.inbox-target, .inbox-move):enabled", next).at(-1) : $("[value=cancel]", form)).focus();
      }
    }
    if (!here()) offer();
  });

  form.addEventListener("change", ({ target }) => {
    const id = Number(target.closest(".inbox-row")?.dataset.id), before = chosen.get(id);
    if (!id) return;
    chosen.set(id, target.matches(".inbox-pick") ? { ...before, ticked: target.checked } : { ticked: before?.ticked, parent: Number(target.value) || null });
    paint();
  });
  form.addEventListener("click", ({ target }) => {
    const id = Number(target.closest(".inbox-row")?.dataset.id), on = (name) => target.closest(`.inbox-${name}`);
    if (on("move")) move([id]);
    else if (on("selected")) move(ticked());
    else if (target.closest(".inbox-status button")) undo();
    else if (on("all")) { for (const entry of items) if (choice(entry).parent) chosen.set(entry.id, { ...chosen.get(entry.id), ticked: true }); paint(); }
    else if (on("open") || on("add")) {
      dialog.close("cancel");
      if (id) openItem(id);
      else ACTIONS.capture({ dataset: { parent: "" } });
    }
  });
  await closed;
  offer();
}
ACTIONS.inbox = guard(openInbox);
