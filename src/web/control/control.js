// The control center: where a project stands and where it is going, drawn from
// the open project and from what the server adds to it.
import { $, $$, ACTIONS, S, ago, api, connectionsAvailable, draw, fill, formatNumber, go, html, icon, isTopic, kindLabel, markdown, msg, publicView, rich, t, tc, tn } from "../core.js";
import { skillSlot } from "./companion.js";
import { bindDiary, book, reader } from "./diary.js";
import { documentKey, documentPart, followOutline, rulesText, visionDraft, visionSlot } from "./documents.js";
import { attention, criteria, nextSteps, opening, openWork, progress } from "./figures.js";
import { journalPanel } from "./journal.js";
import { reviewPanel } from "./review.js";
import { ask, button, count, facts, repaint, row, slot } from "./state.js";
import { workPart } from "./work.js";

const SECTIONS = { overview: msg("Overview"), diary: msg("Journal"), vision: msg("Vision"), review: msg("Project review"), work: msg("Work"), rules: msg("Configuration") };
/** Visitors see what the project wants to become and how it went. */
const sections = publicView ? ["diary", "vision"] : Object.keys(SECTIONS), sectionNow = () => (sections.includes(S.section) ? S.section : publicView ? "vision" : "overview");
/** An empty module stays away until somebody wants it. */
const shown = (key) => S.data.areas?.modules[key] ?? true;
const diarySlot = () => slot("diary", S.data.project.rev, () => api("GET", `/api/projects/${S.data.project.id}/diary/status`));

const quiet = (text) => html`<p class="cc-quiet">${text}</p>`;
const block = (id, title, body) => html`<section class="cc-block" aria-labelledby="cc-${id}"><h3 id="cc-${id}">${title}</h3>${body}</section>`;
const more = (section, label) => button("cc-section", label, { section }, "link"), chevron = (label, size = 13) => html`${label} ${icon("chevron", size)}`;
const loaded = ({ value, error }, waiting, failure, show) => (value ? show(value) : error ? html`<p class="error-box">${failure} ${error.message}</p>` : waiting && html`<p class="cc-quiet" role="status">${waiting}</p>`);
const withVision = (show) => loaded(visionSlot(), t("Loading vision …"), t("The vision could not be loaded."), show);
const withDiary = (diary, show) => (diary.value || !diary.error ? show(diary.value) : loaded(diary, "", t("The journal could not be loaded.")));
const entryRow = (entry, waits) => row(entry, "open", html`<span class="cc-state ${entry.status}" aria-hidden="true"></span>`, html`${waits && html`<span class="cc-waits">${waits}</span>`}${facts(ago(entry.updated))}`);

// ── Overview ────────────────────────────────────────────────

/** Formatted text as the words somebody reads. Two lines are not one word. */
const words = (source) => new DOMParser().parseFromString(markdown(source).replace(/<br>|<\/(?:li|td|th)>/g, " $&"), "text/html").body.textContent.replace(/\s+/g, " ").trim();
function visionLead({ body }) {
  const text = visionDraft() ?? body, lead = words(opening(text));
  return text.trim() ? html`<div class="cc-lead"><p class="cc-lead-text">${lead.length > 420 ? `${lead.slice(0, 420).replace(/\s+\S*$/, "")} …` : lead}</p>${more("vision", chevron(t("Read the vision")))}</div>`
    : html`<div class="cc-lead empty"><p>${t("No vision yet. What should the project achieve, for whom, and how will you recognize success?")}</p>${button("cc-edit-in", html`${icon("edit", 14)} ${t("Describe the vision")}`, { doc: "vision" }, "btn small accent")}</div>`;
}
function progressPart(items) {
  const { tasks, decisions, questions, entries: n } = progress(items), entries = tn(n, "{n} entry", "{n} entries"), topics = items.filter(isTopic).length;
  if (!tasks.total && !decisions.total && !questions.total) return quiet(t("No tasks, decisions or questions yet. {entries} in the project.", { entries }));
  const share = (state) => (tasks[state] / tasks.total) * 100, bar = (state) => html`<span class="${state}" style="width:${share(state)}%"></span>`, legend = (state, text) => html`<span class="${state}">${t(text, { count: tasks[state] })}</span>`;
  const line = (label, { total, done, active }, text) => total > 0 && html`<li><span>${label}</span><span>${rich(text, { done: html`<b>${formatNumber(done)}</b>`, total: formatNumber(total) })}${active > 0 && `, ${t("{count} in progress", { count: active })}`}</span></li>`;
  return html`${tasks.total > 0 && html`<p class="cc-progress-head">${rich("{percent} of tasks done", { percent: html`<b>${t("{value}%", { value: Math.round(share("done")) })}</b>` })}</p>
      <div class="cc-bar" role="img" aria-label="${t("{done} done, {active} in progress, {open} open", tasks)}">${bar("done")}${bar("active")}</div>
      <p class="cc-legend">${legend("done", msg("{count} done"))}${legend("active", msg("{count} in progress"))}${legend("open", msg("{count} open"))}</p>`}
    <ul class="cc-figures">${line(t("Decisions"), decisions, msg("{done} of {total} made"))}${line(t("Questions"), questions, msg("{done} of {total} answered"))}
      <li><span>${tc("project", "Scope")}</span><span>${topics ? t("{entries} in {topics}", { entries, topics: tn(topics, "{n} topic", "{n} topics") }) : t("{entries}, no topics yet", { entries })}</span></li></ul>`;
}
function tasksPart({ items, links }) {
  const { waiting, active, open, total } = openWork(items, links);
  if (!total) return quiet(items.some(({ kind }) => kind === "task") ? t("All tasks are done.") : t("No tasks yet."));
  const group = (title, list, limit, show = (entry) => entryRow(entry)) => list.length > 0 && html`<div class="cc-group"><h4>${title}${count(list.length)}</h4><ul class="cc-rows">${list.slice(0, limit).map(show)}</ul>${list.length > limit && html`<p class="cc-dim">${t("and {count} more", { count: list.length - limit })}</p>`}</div>`;
  return html`${group(t("Waiting on others"), waiting, 5, ({ task, waitsFor }) => entryRow(task, t("waiting for {tasks}", { tasks: waitsFor.map((entry) => t("“{title}”", entry)).join(", ") })))}
    ${group(t("In progress"), active, 5)}${group(tc("group", "Open"), open, waiting.length || active.length ? 4 : 7)}${button("view", chevron(total === 1 ? t("Go to the to-do list") : t("All {count} open tasks in the to-do list", { count: total })), { view: "dashboard" }, "link")}`;
}
function stepsPart({ items, links, areas }) {
  const steps = nextSteps({ items, links, vision: visionSlot().value?.body, rules: rulesText() });
  return steps.length > 0 ? html`<ol class="cc-steps">${steps.map(({ key, title, why, act, data }) => html`<li data-key="${key}">${button(act, html`<b>${title}</b><small>${why}</small>`, data, "cc-step")}</li>`)}</ol>` : !areas?.demand && quiet(t("There is no obvious next step right now."));
}
/** Open questions of the project, and what the journal still has to ask. */
function questions({ questions: asked = [] } = {}, limit = Infinity) {
  const rows = [...attention(S.data.items).questions.map((entry) => entryRow(entry)), ...asked.map(({ kind, text }) => html`<li class="cc-outcome"><b>${kind === "blocker" ? t("Blocker") : kindLabel("question")}</b> ${text}</li>`)];
  return rows.length > 0 && block("questions", t("Still to clarify"), html`<ul class="cc-rows">${rows.slice(0, limit)}</ul>${rows.length > limit && more("work", t("All open points"))}`);
}
function overview(diary) {
  const { data } = S, steps = stepsPart(data), journal = shown("journal");
  return html`<div class="cc-overview${!journal && " alone"}"><div class="cc-main">${block("vision-lead", t("Vision"), withVision(visionLead))}
      ${(data.items.length > 0 || shown("work")) && block("progress", t("Progress"), progressPart(data.items))}${questions(diary.value, 3)}${steps && block("steps", t("Next steps"), steps)}
      ${shown("work") && block("open", t("Open tasks and blockers"), tasksPart(data))}</div>${journal && withDiary(diary, (info) => book(data.project.name, info))}</div>`;
}

// ── Vision and configuration ────────────────────────────────

function alignment(text) {
  const { met, total } = criteria(text), { items, links } = S.data;
  return html`<section class="cc-alignment"><h3>${t("Alignment with the project status")}</h3>
    <p>${total ? t("{met} of {total} criteria in the vision confirmed.", { met, total }) : t("Give the vision goals you can tick off. How many are met shows up here.")}</p>
    <p>${t("{done} of {total} tasks done · {blocked} blocked", { ...progress(items).tasks, blocked: openWork(items, links).waiting.length })}</p>${more("work", chevron(t("Review work"), 14))}</section>`;
}
/** Other skills describe themselves. */
const SKILLS = {
  astwerk: msg("Working standard for reading, creating, organizing and changing knowledge."), "astwerk-history": msg("Analysis of the version history, only when explicitly requested."),
  "astwerk-review": msg("Review goals, evidence and next steps for an authorized project review."), "astwerk-tasks": msg("Describe tasks clearly, with the necessary context."),
  "astwerk-continuity": msg("Preserve conversation results and continue the journal after substantial work."), "astwerk-verification": msg("Compare the documented state with the work actually verified."),
  "astwerk-titles": msg("Short, descriptive titles for entries and attachments."),
};
const DELIVERY = { always: msg("delivered automatically"), review: msg("during review"), "on-request": msg("on request") };
const skillsPart = () => loaded(skillSlot(), t("Loading skills…"), t("The skills could not be loaded."), (list) => (!list.length ? quiet(t("This server lists no skills."))
  : html`${button("project-review", S.data.review?.skills ? t("Hide skills on the Whiteboard") : t("Show skills on the Whiteboard"), { command: "skills" })}
    <ul class="cc-skills">${list.map(({ name, version, delivery, origin, description }) => html`<li><p><b>${name}</b>${version && html`<span class="cc-dim"> ${version}</span>`}${facts(t(DELIVERY[delivery]))}</p>
      <p class="cc-small">${origin === "native" && SKILLS[name] ? t(SKILLS[name]) : description}</p></li>`)}</ul><p class="cc-dim">${t("Skills are the working instructions Astwerk gives to AI apps.")}</p>`));
const configuration = (info) => html`<div class="cc-config">${block("journal-config", t("Project journal"), html`<p class="cc-small">${t("After the work, a connected AI with write and history permission can summarize the day. Without a model you can process pending events in the journal yourself.")}</p>
    ${info && html`<div class="diary-bar"><label>${t("Project time zone")} <input id="diary-zone" list="zones" value="${info.zone}"></label><datalist id="zones">${Intl.supportedValuesOf("timeZone").map((zone) => html`<option value="${zone}"></option>`)}</datalist>
      ${button("diary-zone", t("Apply"))}</div><p class="cc-dim">${t("Applies to events not yet processed.")}</p>`}`)}
  ${block("skills", t("Agent connections and skills"), html`${connectionsAvailable && button("page", t("Manage connections"), { page: "integrations" })}${skillsPart()}`)}
  ${block("log", t("Technical activity log"), html`<div class="diary-bar">${button("diary-json", t("Export JSON"))}${button("diary-inspect", t("View JSON"))}</div>${journalPanel(info && [info.updated, info.pending, info.zone].join("/"))}`)}</div>`;

// ── The page ────────────────────────────────────────────────

const BODY = {
  overview, review: reviewPanel, diary: (diary) => withDiary(diary, reader),
  vision: () => withVision((data) => html`${documentPart("vision", data)}${!publicView && alignment(data.body)}`),
  work: ({ value }) => html`${block("open", t("Tasks and blockers"), tasksPart(S.data))}${questions(value)}${workPart()}`,
  rules: ({ value }) => html`${documentPart("rules", { body: rulesText() })}${configuration(value)}`,
};
// AI apps add to the journal without changing the project.
const again = () => { ask("diary"); repaint(); };
export function render(view) {
  const { project } = S.data, section = sectionNow(), current = $(".cc", view), before = current?.dataset, moved = before?.section !== section;
  // Patching the field removes its measured height. Read the position before the page can shrink.
  const top = !moved && current.querySelector(".cc-write") ? current.scrollTop : undefined;
  if (!before) fill(view, "");
  if (before?.key !== String(project.id)) ask("diary");
  if (moved) ask();
  const diary = diarySlot(), tabs = sections.filter((key) => key === section || shown(key === "diary" ? "journal" : key));
  draw(view, html`<div class="cc" data-key="${project.id}" data-section="${section}"><header class="cc-head">
      <div class="cc-head-text"><h1>${t("Control Center")}</h1>${section === "vision" && html`<p title="R${project.rev}">${t("Last changed {when}", { when: ago(project.updated) })}</p>`}${!publicView && button("areas-manage", t("Areas"), {}, "link cc-areas")}</div>
      <nav class="cc-tabs" aria-label="${t("Control Center sections")}">${tabs.map((key) => button("cc-section", t(SECTIONS[key]), { section: key, key }, key === section ? "on" : "", key === section && html`aria-current="page"`))}</nav></header>
    <div class="cc-body" data-key="${section}">${BODY[section](diary)}</div></div>`);
  if (moved) {
    const tab = $(".cc-tabs .on", view), page = $(".cc", view);
    tab.parentElement.scrollLeft = tab.offsetLeft - tab.parentElement.offsetLeft - 30;
    // Only after this the frame puts the page back to where it was; another section starts at its beginning.
    queueMicrotask(() => { page.scrollTop = 0; });
  }
  followOutline(top);
  bindDiary(view, diary.value, again);
}
if (!publicView) setInterval(() => { if (S.data && !document.hidden && !$("#dialog").open && !document.activeElement.matches("textarea, input, select")) { ask(); again(); } }, 15_000);

Object.assign(ACTIONS, {
  "cc-section": ({ dataset: { section } }) => go("control", section === "overview" ? null : section), "cc-journal": () => go("control", "diary"),
  "todo-add": async () => { await go("dashboard"); $('[data-act="todo-new"]')?.click(); },
});
function pageKey({ key, ctrlKey, metaKey, altKey }) {
  const { activeElement: el } = document, tabs = $$(".cc-tabs button"), at = tabs.indexOf(el), to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[key], section = sectionNow();
  if (ctrlKey || metaKey || altKey) return false;
  if (at >= 0 && to !== undefined) {
    const next = tabs.at(to % tabs.length);
    next.focus();
    next.click();
  } else if (key.toLowerCase() === "e" && !publicView && ["vision", "rules"].includes(section) && !el.matches("input, textarea, select") && !$("#dialog").open && S.open === null) ACTIONS["cc-edit"]({ dataset: { doc: section } });
  else return false;
  return true;
}
document.addEventListener("keydown", (e) => {
  if (S.view !== "control" || !S.data || (!documentKey(e) && !pageKey(e))) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);
