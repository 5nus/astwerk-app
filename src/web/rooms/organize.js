// The task filing preview and the separate, revocable permission for future work.
import { $, ACTIONS, S, api, assistantAvailable, createOnce, draw, formatDate, go, guard, html, icon, item, openDialog, reload, serverText, t, tc, tn, toast } from "../core.js";
import { openItem } from "../parts.js";

export function organizeButton() {
  const title = t("Organize tasks");
  return assistantAvailable && !S.data.project.archived && html`<button type="button" class="td-organize" data-act="td-organize" title="${title}" aria-label="${title}">
    ${icon("sort", 16)}<span>${title}</span></button>`;
}

const button = (action, label, disabled = false, style = "") => html`<button type="button" class="btn ${style}" data-organize="${action}" ${disabled && "disabled"}>${label}</button>`;
const model = state => `${state.provider} · ${state.model}`;
const summary = last => [last.filed && tn(last.filed, "{n} task filed", "{n} tasks filed"),
  last.created && tn(last.created, "{n} task added", "{n} tasks added"),
  last.createdTopics && tn(last.createdTopics, "{n} new topic", "{n} new topics"),
  last.checked && tn(last.checked, "{n} upload checked", "{n} uploads checked")].filter(Boolean).join(" · ") || t("No changes");

async function organize(trigger) {
  const { project: { id, name }, generation } = S.data, url = `/api/assistant/${id}/filing`;
  const dialog = $("#dialog"), onProject = () => S.data?.project.id === id && S.data.generation === generation;
  let rev = S.data.project.rev, state = await api("GET", url), auto = trigger?.dataset?.mode === "automatic", working = "", error = "", notice = "", applied;
  if (!onProject()) return;
  const seen = () => ({ expected_revision: rev, generation: state.generation });
  const selected = new Set();
  let plan, consulted;
  async function load(offset = 0, use_model = false) {
    const next = await api("POST", `${url}/preview`, { ...seen(), offset, use_model });
    // Preserve opt-outs on the current page when filling the remaining gaps.
    const off = new Set(use_model ? plan.rows.filter(row => row.targets.length && !selected.has(row.id)).map(row => row.id) : []);
    plan = next;
    consulted = use_model;
    selected.clear();
    for (const row of plan.rows) if (row.targets.length && !off.has(row.id)) selected.add(row.id);
  }
  await load();
  if (!onProject()) return;

  const lastChange = () => applied ?? state.last;
  function outcome(last) {
    if (!last) return;
    return html`<div class="filing-result" role="status"><div><strong>${summary(last)}</strong>
      ${last.undo_token && last.revision === rev && button("undo", t("Undo"), working, "small")}</div>
      ${last.newTasks.map(id => item(id) && html`<button type="button" class="link" data-organize="show" data-item="${id}">${icon("task", 15)} ${item(id).title}</button>`)}
      ${!!last.remaining && html`<p>${tn(last.remaining, "{n} task still needs a topic.", "{n} tasks still need a topic.")}</p>`}
      ${!!last.unreadable && html`<p>${tn(last.unreadable, "{n} upload had no readable excerpt.", "{n} uploads had no readable excerpt.")}</p>`}
      ${last.incomplete && html`<p>${t("The project was too large for a full comparison. No tasks were added.")}</p>`}
      ${last.checks?.map(({ id, topic }) => item(id) && item(topic) && html`<p>${t("Check whether “{entry}” fits better under “{topic}”.", { entry: item(id).title, topic: item(topic).title })}</p>`)}
    </div>`;
  }
  function automation() {
    const { automatic, writable, allowed, pending, last } = state;
    return html`<section class="filing-permission"><strong>${name}</strong>
      ${!writable && html`<p>${t("Automatic filing needs write access for AI in this project.")}</p>`}
      ${!allowed ? html`<p>${t("Set up the project assistant and select this project under “Your AI”.")}</p>` : html`
        <p>${t("While Astwerk is running, the assistant files new to-dos, checks new uploads and adds missing tasks with a link to the source. It can create branches, topics and folders.")}</p>
        <p>${t("Completed tasks and manual assignments stay as they are. Select the tasks to file in the preview.")}</p>
        <p>${t("When needed, {model} receives task and topic details, folder names, file excerpts, the vision and active working rules. This may use quota or incur charges.", { model: model(state) })}</p>
        ${writable && html`<div class="filing-controls">${automatic ? button("off", t("Turn off automatic filing"), working)
          : button("on", t("Allow automatic filing for this project"), working, "primary")}</div>`}`}
      ${(!allowed || !writable) && html`<div>${button("setup", t("Your AI"), working)}</div>`}
      ${automatic && html`<div class="filing-controls"><small>${state.paused ? t("Model requests paused after three failed attempts.") : state.error ? t("Astwerk will retry automatically.") : pending ? t("New work is waiting for review.") :
        last ? t("Last checked {when}", { when: formatDate(last.at, { dateStyle: "medium", timeStyle: "short" }) }) : t("Ready for new tasks and uploads.")}</small>${button("reload", t("Refresh"), working, "small")}</div>
        ${state.error && html`<p class="error-box">${serverText(state.error)} ${button("retry", t("Try again"), working, "small")}</p>`}${outcome(last)}`}
    </section>`;
  }
  function row({ id, source, targets }) {
    const title = item(id)?.title;
    if (!title) return;
    return html`<li data-task="${id}"><label><input type="checkbox" aria-label="${t("Select “{title}”", { title })}" value="${id}" ${selected.has(id) && "checked"} ${(!targets.length || working) && "disabled"}>
      <bdi>${title}</bdi><span>${targets.length ? targets.map(target => html`<span class="filing-path">${target.path.join(" › ")}
        ${!target.topic ? html`<small>${t("New topic")}</small>` : source === "assistant" ? html`<small>${t("AI suggestion")}</small>` : source === "title" && html`<small>${t("Title match")}</small>`}</span>`)
        : html`<span class="filing-unmatched">${t("No clear match")}</span>`}</span></label></li>`;
  }
  function preview() {
    const { rows, total, size, offset } = plan, available = rows.filter(row => row.targets.length);
    const missing = rows.some(row => !row.targets.length && row.source !== "assigned");
    return html`${outcome(applied)}
      ${total ? html`<p class="hint">${t("Selected tasks go into matching topic folders. New topic assignments also appear on the mind map.")}</p>
      <div class="filing-controls"><strong>${tn(total, "{n} open task without a folder", "{n} open tasks without a folder")}</strong>
        ${available.length > 0 && button("all", selected.size === available.length ? t("Clear selection") : t("Select all"), working, "small ghost")}</div>
      <ul class="filing-list">${rows.map(row)}</ul>
      ${total > size && html`<div class="filing-controls">${button("previous", t("Previous"), working || !offset, "small")}
        <span>${t("{from}–{to} of {total}", { from: offset + 1, to: offset + rows.length, total })}</span>${button("next", t("Next"), working || offset + size >= total, "small")}</div>`}
      ${missing && !consulted && html`<div class="filing-controls filing-assist"><p>${state.allowed
        ? t("{model} can suggest branches using tasks, topics, the vision and active working rules. Charges may apply.", { model: model(state) })
        : t("Set up the project assistant to suggest topics for the rest.")}</p>${state.allowed
        ? button("suggest", t("Suggest topics"), working, "small") : button("setup", t("Your AI"), working, "small")}</div>`}
      ${missing && consulted && html`<p class="hint">${t("Tasks without a clear match stay where they are.")}</p>`}`
      : html`<p class="filing-empty">${t("There are no open tasks to file.")}</p>`}`;
  }
  function content() {
    return html`<h2 id="dialog-heading">${t("Organize tasks")}</h2>
      <div class="filing-modes"><button type="button" data-organize="preview" aria-pressed="${!auto}">${t("Preview")}</button>
        <button type="button" data-organize="automatic" aria-pressed="${auto}">${tc("tasks", "Automatic filing")} <small class="${state.automatic && "on"}">${state.automatic ? t("On") : t("Off")}</small></button></div>
      ${auto ? automation() : preview()}
      ${working && html`<p class="hint" role="status">${working}</p>`}
      ${error && html`<p role="alert" class="error-box">${error} ${button("reload", t("Refresh"), working, "small")}</p>`}
      ${notice && html`<p role="status" class="hint">${notice}</p>`}
      <div class="actions"><button type="button" class="btn" data-organize="close">${t("Close")}</button>
        ${!auto && plan.total > 0 && button("apply", t("File selected ({n})", { n: selected.size }), working || !selected.size, "primary")}</div>`;
  }

  const closed = openDialog(content(), true), form = $("form", dialog);
  const here = () => dialog.open && form.isConnected && onProject();
  const paint = () => { if (here()) draw(form, content()); };
  async function refresh() {
    if (!onProject()) return;
    await reload();
    if (!here()) return;
    rev = S.data.project.rev;
    state = await api("GET", url);
    if (here()) await load();
  }
  async function undo(result) {
    await api("POST", `/api/projects/${id}/undo`, { undo_token: result.undo_token });
    applied = null;
    notice = t("Filing undone.");
    await refresh();
    if (!here()) toast(notice);
  }
  const offer = () => {
    const saved = applied;
    if (saved && onProject()) toast(summary(saved), "", { label: t("Undo"), run: guard(() => undo(saved)) });
  };
  form.addEventListener("change", ({ target }) => {
    if (!target.matches(".filing-list input")) return;
    if (target.checked) selected.add(Number(target.value));
    else selected.delete(Number(target.value));
    paint();
  });
  form.addEventListener("click", guard(async event => {
    const action = event.target.closest("[data-organize]")?.dataset.organize;
    if (action === "close") return dialog.close("cancel");
    if (!action || working || !here()) return;
    notice = error = "";
    if (action === "show") { dialog.close("cancel"); return openItem(Number(event.target.closest("[data-item]").dataset.item)); }
    if (action === "setup") { dialog.close("cancel"); return go("integrations"); }
    if (["preview", "automatic"].includes(action)) { auto = action === "automatic"; return paint(); }
    if (action === "all") {
      const ready = plan.rows.filter(row => row.targets.length), clear = selected.size === ready.length;
      selected.clear();
      if (!clear) for (const { id } of ready) selected.add(id);
      return paint();
    }
    working = action === "suggest" ? t("The assistant is comparing topics …") : t("Loading …");
    paint();
    try {
      if (action === "undo") await undo(auto ? state.last : lastChange());
      if (action === "reload") await refresh();
      if (action === "retry") state = await api("POST", `${url}/retry`, seen());
      if (action === "apply") {
        applied = await createOnce("POST", `${url}/apply`, { token: plan.token, expected_revision: rev, confirmed: true, selected: [...selected] });
        await refresh();
        if (!here()) offer();
      }
      if (action === "on" || action === "off") {
        state = await api("PUT", url, { ...seen(), enabled: action === "on", confirmed: true });
        notice = state.automatic ? t("Automatic filing is on for this project.") : t("Automatic filing is off.");
        if (consulted && here()) await load(plan.offset);
        if (!here()) toast(notice);
      }
      if (action === "suggest") await load(plan.offset, true);
      if (action === "next" || action === "previous") {
        await load(plan.offset + (action === "next" ? plan.size : -plan.size));
        if (here()) $(".filing-list", form).scrollTop = 0;
      }
    } catch (problem) {
      if (!here()) throw problem;
      error = problem.message;
    } finally { working = ""; paint(); }
  }));
  await closed;
  offer();
}
ACTIONS["td-organize"] = guard(organize);
