// The technical log: who changed what, when and, where it was stated, why. Day
// by day, newest first, as the project recorded it; reads only when asked for.
import { $, $$, ACTIONS, S, api, draw, formatDate, html, icon, isWebSource, item, language, msg, scoped, t, tc, toast } from "../core.js";
import { actorName, choice, dayKey, describe, enter, feed, fieldLines, operationName, query, readBy, reasons, stageName, tally } from "./journal-model.js";
import { fold } from "./state.js";

const CHANNEL = { mcp: ["plug", msg("AI app via MCP")], board: ["edit", msg("Board")], legacy: ["back", msg("Older log")] }, channelOf = ({ channel }) => CHANNEL[channel] ?? ["back", msg("Unknown")];
const PAGE = 40, BRIEF = 3, UNFILTERED = { range: "all", from: "", to: "", type: "", agent: "", reads: false };

// ── What is chosen and what has been read ───────────────────

/** The log of the open project; what is chosen lasts as long as the window. */
let log = null;
function current() {
  const project = S.data.project.id;
  if (log?.project === project) return log;
  const own = { project, kept: scoped(`astwerk:journal:${project}`), filter: { ...UNFILTERED }, versions: {}, targets: {}, days: [], agents: [] }, { filter } = own;
  try { Object.assign(filter, JSON.parse(sessionStorage.getItem(own.kept))?.filter); } catch { /* nothing kept */ }
  own.list = feed((before) => api("GET", `/api/projects/${project}/journal?${query({ limit: PAGE, ...bounds(filter), type: filter.type, agent: filter.agent, reads: filter.reads && 1, before })}`), (page, older) => {
    if (older) own.days.at(-1).text = null;
    else Object.assign(own, { days: [], told: new Set(), agents: page.agents });
    Object.assign(own.versions, page.versions);
    Object.assign(own.targets, page.targets);
    enter(older ? page.events : own.list.events, own);
  }, show);
  return log = own;
}
/** The chosen time as moments. A day begins at midnight where the person is. */
function bounds({ range, from, to }) {
  const start = (day, add = 0) => { const at = new Date(`${day}T00:00`); at.setDate(at.getDate() + add); return isNaN(at) ? null : at.toISOString(); };
  return range === "custom" ? { since: start(from), until: start(to, 1) } : { since: range !== "all" && start(dayKey(Date.now()), range === "today" ? 0 : 1 - range) };
}
function choose(filter) {
  Object.assign(log.filter, filter);
  try { sessionStorage.setItem(log.kept, JSON.stringify({ filter: log.filter })); } catch { /* only in this view */ }
  $(".jr-scroll").scrollTop = 0;
  return log.list.restart();
}

// ── Drawing ─────────────────────────────────────────────────

const clock = (at) => formatDate(at, { hour: "2-digit", minute: "2-digit" }), once = (list) => [...new Set(list)].filter(Boolean);
const span = (events) => once([clock(events.at(-1).at), clock(events[0].at)]).join("–");
// A legacy record may only have its operation. Do not infer a category from part of the name.
const eventName = ({ operation, channel }, precise) => operationName(operation, precise || !channel || channel === "legacy");
const operations = (events, precise) => once(events.map(event => eventName(event, precise))).join(", ");
const dim = (text) => html`<p class="jr-dim">${text}</p>`;

function dayTitle(day) {
  const name = formatDate(`${day}T12:00`, { weekday: "long", day: "numeric", month: "long", year: "numeric" }), now = new Date();
  return day === dayKey(now) ? t("Today · {day}", { day: name }) : day === dayKey(now.setDate(now.getDate() - 1)) ? t("Yesterday · {day}", { day: name }) : name;
}
/** An entry in a sentence, by the title it had then. Only what is still there can be opened. */
function named(id, then) {
  const { state, title = null } = log.targets[id] ?? {}, label = then ?? title ? t("“{title}”", { title: then ?? title }) : t("an entry without a recorded title");
  return id == null ? label : state === "live" ? html`<button type="button" class="jr-ref" data-act="jr-open" data-id="${id}" title="${t("Open")}">${label}</button>`
    : html`<span class="jr-ref off" title="${state === "trash" ? t("is in the trash") : t("no longer exists")}">${label}</span>`;
}
/** Where an entry leads from here. */
function ways(id) {
  const { state, ...entry } = log.targets[id] ?? {}, live = state === "live";
  return html`<span class="jr-actions">${live && html`<button type="button" class="jr-link" data-act="jr-open" data-id="${id}">${icon(entry.kind === "topic" ? "tree" : "edit", 13)} ${t("Open")}</button>`}${
    live && isWebSource(entry) && html`<a class="jr-link" href="${entry.url}" target="_blank" rel="noopener">${icon("external", 13)} ${t("Source")}</a>`}<button type="button" class="jr-link" data-act="versions" data-id="${id}" data-title="${entry.title}">${icon("back", 13)} ${t("Versions")}</button>${
    !live && html`<span class="jr-dim">${state === "trash" ? t("in the trash") : t("no longer exists")}</span>`}</span>`;
}

/** What happened, in one line: the change itself, a count, or the access. */
function headline({ events, changes, total }) {
  const [{ outcome, errorStatus: status, outcomeNote: note, journal, changed, contentChanged }] = events, operation = eventName(events[0]);
  if (outcome === "error") return html`${t("Failed attempt: {operation}", { operation })}${status && html` <span class="jr-dim">${t("(status {status})", { status })}</span>`}`;
  if (outcome === "preview") return t("Preview, not saved: {operation}", { operation });
  if (note) return note.stage ? `${stageName(note.stage)} · ${note.text}` : note.text;
  if (journal) return journal.zone ? t("Project time zone changed") : t("Journal saved · version {version}", { version: journal.revision });
  if (!changed) return t("Read: {operations}", { operations: operations(events) });
  if (total) return total > 1 ? tally({ changes, total }) : describe(changes[0], named);
  return contentChanged ? t("Content changed. Details are listed with a newer entry.") : t("{operation}: project state changed. The details are not versioned (such as scratchpad, to-do folders or AI access).", { operation });
}
function details({ key, events, changes, total }, read, why) {
  const row = (id, line, fields = "") => html`<li><span class="jr-line">${line}</span>${fields && html`<span class="jr-fields">${fields}</span>`}${id && ways(id)}</li>`, reads = !events[0].contentChanged && !changes.length;
  const rows = reads ? read.ids.map((id) => row(id, named(id))) : changes.map((change) => row(change.item, describe(change, named), fieldLines(change, log.targets).join(" · ")));
  const facts = { [t("Time")]: span(events), [t("Channel")]: once(events.map((event) => t(channelOf(event)[1]))).join(", "), [t("Program")]: once(events.map(({ client }) => client)).join(", "), [t("Operations")]: `${events.length} · ${operations(events, true)}`,
    [t("Version")]: once(events.map(({ version }) => version)).sort((a, b) => a - b).join(", "), [t("Rationale")]: why.join(" / ") || t("not stated") };
  return fold(key, html`${icon("chevron", 13)} ${t("Details")}`, html`${rows.length > 0 && html`<ul class="jr-list">${rows}</ul>`}${reads && read.cut && dim(t("The log lists only the first entries of each access."))}${
    total > changes.length && dim(t("{count} more changes of this version are listed in the version history of the entries.", { count: total - changes.length }))}
    ${events.map(({ visionCheck: check }) => check && html`<dl class="jr-meta jr-vision"><dt>${t("Project vision")}</dt><dd><q>${check.reference}</q></dd>
      <dt>${t("Approach")}</dt><dd>${check.approach}</dd><dt>${t("Result")}</dt><dd>${check.result}</dd></dl>`)}
    <dl class="jr-meta">${Object.entries(facts).map(([name, fact]) => fact && html`<dt>${name}</dt><dd>${fact}</dd>`)}</dl>`, "jr-more");
}
function entry(group) {
  const { events, changes, total } = group, [last] = events, who = actorName(last.actor) || last.client, why = reasons(events), read = readBy(events);
  // Newer events may still join it, so it is known by its oldest one.
  group.key ??= `e${events.at(-1).id}`;
  return html`<li class="jr-entry${!last.changed && " read"}${last.outcome !== "ok" && " aside"}" data-key="${group.key}"><time class="jr-time" datetime="${last.at}">${span(events)}</time><div class="jr-body">
    <p class="jr-head"><span class="jr-who${!who && " unknown"}" title="${!who && t("No name is recorded in the log")}">${icon(channelOf(last)[0], 13)}${who || t("Unknown")}</span> <span class="jr-what">${headline(group)}</span></p>
    ${why.length > 0 && html`<p class="jr-why">${why.map((text) => html`<q>${text}</q> `)}</p>`}${changes.length > 1 && html`<ul class="jr-summary">${changes.slice(0, BRIEF).map((change) => html`<li>${describe(change, named)}</li>`)}${
    total > BRIEF && html`<li class="jr-dim">${t("and {count} more", { count: total - BRIEF })}</li>`}</ul>`}${!last.changed && read.said && dim(read.said)}${details(group, read, why)}</div></li>`;
}

const filtered = ({ range, type, agent, reads }) => range !== "all" || !!type || !!agent || reads;
function filters({ filter, agents }) {
  const select = (name, label, options) => choice(html`id="jr-${name}"`, label, options, filter[name]);
  const date = (name) => html`<label class="jr-date">${name === "from" ? tc("date", "from") : tc("date", "to")} <input type="date" id="jr-${name}" value="${filter[name]}"></label>`, people = once([...agents.map(({ actor }) => actor), filter.agent]);
  return html`<div class="jr-filters" role="group" aria-label="${t("Filter log")}">${
    select("range", t("Time range"), [["all", t("Entire history")], ["today", t("Today")], ["7", t("Last 7 days")], ["30", t("Last 30 days")], ["custom", t("Choose range …")]])}${filter.range === "custom" && ["from", "to"].map(date)}${
    select("type", t("Change type"), [["", t("All change types")], ["created", t("Created")], ["updated", t("Edited")], ["status", t("Status changed")], ["moved", t("Moved")], ["deleted", t("Deleted")], ["restored", t("Restored")], ["linked", t("Links")], ["vision", t("Project vision")], ["project", t("Project")]])}${
    people.length > 0 && select("agent", t("Agent"), [["", t("Everyone involved")], ...people.map((actor) => [actor, actorName(actor)])])}
    <label class="jr-check"><input type="checkbox" id="jr-reads" ${filter.reads && "checked"}> ${t("Show reads")}</label>${filtered(filter) && html`<button type="button" class="btn ghost small" data-act="jr-reset">${t("Reset")}</button>`}</div>`;
}
/** The days are empty places here. What could not be read says so beside what is there. */
function content({ days, filter, list: { events, next, busy, failed } }) {
  if (!events && !failed) return html`<p class="jr-empty" role="status">${t("Loading log …")}</p>`;
  if (!events?.length && !failed) return html`<div class="jr-empty">${icon("document", 26)}<p>${filtered(filter) ? t("Nothing is recorded for this selection.") : t("No changes recorded yet. As soon as you or an AI app creates or changes something, it appears here.")}</p></div>`;
  const problem = failed && html`<p class="error-box">${t("The log could not be loaded.")} ${failed.message}</p>`, again = failed && !failed.older;
  return html`${again && problem}${events && days.map(({ day }) => html`<section class="jr-day" data-key="${day}"></section>`)}${!again && problem}${
    (next || failed) && html`<div class="jr-foot"><button type="button" class="btn small" data-act="jr-more">${busy === "older" ? t("Loading …") : again ? t("Try again") : t("Load older entries")}</button></div>`}`;
}
function show() {
  const panel = $(".journal");
  if (!panel || S.data?.project.id !== log?.project) return;
  const { days, list, signal } = log;
  draw(panel, html`<header class="panel-head jr-top"><h2 id="jr-title">${t("Activity log")}</h2><p class="jr-lede">${t("Changes and access")}</p></header>
    ${filters(log)}<div class="jr-scroll" aria-live="polite" aria-busy="${list.busy === "newest"}">${content(log)}</div>`);
  // Each day is drawn on its own: however long the log is, an older page only adds to it.
  for (const [k, el] of $$(".jr-day", panel).entries()) draw(el, days[k].text ??= html`<h3>${dayTitle(days[k].day)}</h3><ol class="jr-entries">${days[k].groups.map(entry)}</ol>`);
  panel.onchange = ({ target: { id, type, checked, value } }) => choose({ [id.slice(3)]: type === "checkbox" ? checked : value });
  // After midnight "today" is another day.
  list.follow([S.data.project.rev, signal, language(), dayKey(Date.now())].join(" "));
}

/** The panel of the open project; it draws itself. `signal` tells of events that leave the project as it is. */
export function journalPanel(signal) {
  current().signal = signal;
  queueMicrotask(show);
  return html`<section class="panel journal" aria-labelledby="jr-title"></section>`;
}

Object.assign(ACTIONS, {
  "jr-more": () => log.list.read(!log.list.failed || log.list.failed.older),
  "jr-reset": () => choose(UNFILTERED),
  "jr-open": (el) => (item(el.dataset.id) ? ACTIONS.open(el) : toast(t("This entry no longer exists."))),
});
