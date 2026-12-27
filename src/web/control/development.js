// How the knowledge of a project or of one topic developed, in whole sentences:
// the view above the journal, and the evidence beside a day while it is written.
import { $, ACTIONS, S, api, draw, formatDate, go, html, isTopic, isWebSource, item, msg, pathOf, put, raw, rich, stateLabel, t } from "../core.js";
import { actorName, choice, describe, feed, fieldName, outcomeName, query, stageName, wordsOf } from "./journal-model.js";
import { linked, listed, standing, titled } from "./standing.js";

// ── Evidence ────────────────────────────────────────────────

const LEVEL = { confirmed: msg("confirmed"), uncertain: msg("uncertain"), outdated: msg("outdated") }, level = (value) => t(LEVEL[value] ?? msg("without assessment"));
const SAID = { created: msg("{kind} {entry} was added."), deleted: msg("{kind} {entry} was deleted."), restored: msg("{kind} {entry} was restored."), linked: msg("{from} {relation} {to}."), unlinked: msg("The link “{from} {relation} {to}” was removed.") };

/** A change with all that is known about it. The log says the same in fewer words. */
function told({ item_id, ...rest }, named) {
  const change = { ...rest, item: item_id }, { op, kind, fields, status, certainty, successor, excerpt, previousExcerpt, detail } = change, { title, status: turned, certainty: judged, successor: next, successorTitle } = detail ?? {};
  const words = wordsOf(change, named), state = (value) => stateLabel(kind, value) ?? t("without status"), arrived = op === "created" || op === "restored", text = fields.includes("body"), revised = op === "updated" && text;
  const others = fields.filter((name) => !["body", "certainty", "successor", title && "title", turned && "status"].includes(name)).map(fieldName);
  const said = [
    SAID[op] ? rich(SAID[op], words) : revised ? rich("The text of {entry} was revised.", words) : fields.length && fields.every((name) => name === "certainty" || name === "successor") ? rich("{kind} {entry} was reassessed.", words) : html`${describe(change, named)}.`,
    revised && title && t("It was renamed from “{from}” to “{to}”.", { from: title.from ?? "", to: title.to ?? "" }),
    revised && turned && t("Its status changed from {from} to {to}.", { from: state(turned.from), to: state(turned.to) }),
    revised && others.length > 0 && t("Also changed: {fields}.", { fields: others.join(", ") }),
    op === "created" && kind === "task" && status && t("Status: {status}.", { status: state(status) }),
    judged ? t("Its assessment changed from {from} to {to}.", { from: level(judged.from), to: level(judged.to) }) : arrived && certainty && t("It is marked as {to}.", { to: level(certainty) }),
    successor && (next || arrived) ? rich("It was replaced by {successor}.", { successor: named(successor, successorTitle) }) : next?.from && t("The reference to its replacement #{id} was removed.", { id: next.from }),
  ];
  return html`${raw(said.filter(Boolean).map(put).join(" "))}${text ? html`<div class="dev-text"><b>${t("Previously")}</b> ${previousExcerpt || "—"}<br><b>${t("Now:")}</b> ${excerpt || "—"}</div>` : arrived && excerpt && html`<div class="dev-text">${excerpt}</div>`}`;
}
/** What came of a conversation, and what it rests on. */
const outcome = ({ outcomeNote: { kind, stage, text, revises, sources = [], items = [] }, previousOutcome: before, sources: then = [] }, named) => [
  revises && (before ? t("This revises an earlier statement: “{text}”", before) : t("This revises an earlier statement that is no longer readable.")), html`<b>${outcomeName(kind)} (${stageName(stage)}):</b> ${text}`,
  sources.length > 0 && rich("Based on: {entries}", { entries: listed(sources, (id) => named(id, then.find((source) => source.id === id)?.title)) }), items.length > 0 && rich("Concerns: {entries}", { entries: listed(items, named) }),
];
/** The versions of every entry that an event names, and the sources among them. */
function ways({ outcomeNote: { items = [], sources = [] } = {}, changes }) {
  const ids = new Set([...items, ...sources, ...changes.flatMap(({ item_id, detail, successor }) => [item_id, detail?.relation && detail.to, successor])].filter(Boolean));
  return ids.size > 0 && html`<div class="dev-links">${Array.from(ids, (id) => html`<button class="link" data-act="versions" data-id="${id}" data-title="${item(id)?.title}">${t("Versions of {entry}", { entry: titled(id) })}</button>${
    isWebSource(item(id)) && html`<a class="link" href="${item(id).url}" target="_blank" rel="noopener noreferrer">${t("Open source {entry}", { entry: titled(id) })}</a>`}`)}</div>`;
}
/** An event line by line: what changed, what for and why. A missing reason is said, never guessed. For `reading`, entries can be opened. */
export function evidence(event, reading = false) {
  const { changes, outcomeNote: note, legacy, visionAtVersion, more, purpose, reason } = event, named = reading ? linked : titled, why = note?.rationale || reason, lines = changes.map((change) => told(change, named));
  if (note) lines.push(...outcome(event, named));
  if (!lines.length) lines.push(legacy || t("No individual changes were provided."));
  lines.push(visionAtVersion, more && t("Further changes in version history."), purpose && html`<b>${t("Purpose")}</b> ${purpose}`, why ? html`<b>${t("Rationale")}</b> ${why}` : html`<span class="unknown">${t("Reason not documented.")}</span>`, reading && ways(event));
  return lines.map((line) => line && html`<div>${line}</div>`);
}

// ── The view above the journal ──────────────────────────────

const DAYS = 30;
/** What is chosen and read here. Every visit begins with the topic the map stood on. */
let view = null, requested = null;
ACTIONS["topic-development"] = () => { requested = S.topic; go("control", "diary"); };

/** The view draws itself. */
export function developmentPanel() {
  const project = S.data.project.id;
  if (requested || view?.project !== project || !$(".development")) {
    const own = view = { project, open: !!requested, within: requested ?? S.lastFocus ?? "", category: "", recent: false };
    own.list = feed((before) => api("GET", `/api/projects/${project}/diary/development?${query({ within: own.within, category: own.category, since: own.recent && new Date(Date.now() - DAYS * 86_400_000).toISOString(), before })}`), ({ zone }) => { own.zone = zone; }, show);
    requested = null;
  }
  return html`<details class="development" ${view.open && "open"}></details>`;
}
function choose(filter) {
  Object.assign(view, filter);
  view.list.restart();
}
function content({ list: { events, failed }, zone }) {
  if (!events) return failed?.message;
  if (!events.length) return t("No documented changes in this selection.");
  return html`${events.map((event, k) => html`${event.day !== events[k - 1]?.day && html`<h3>${formatDate(`${event.day}T12:00Z`, { dateStyle: "long", timeZone: "UTC" })}</h3>`}<section data-key="e${event.id}"><small>${
    formatDate(event.at, { timeStyle: "short", timeZone: zone })} · ${actorName(event.actor) || t("Unknown participant")}</small>${evidence(event, true)}</section>`)}${failed && html`<p class="error-box">${failed.message}</p>`}`;
}
function show() {
  const root = $(".development"), { project, within, category, recent, list, signal } = view;
  if (!root || S.data?.project.id !== project) return;
  // The chosen topic may have been deleted since.
  if (within && !item(within)) return choose({ within: "" });
  draw(root, html`<summary>${t("Knowledge development")}</summary><div class="diary-bar">
      ${choice(html`name="within"`, t("Topic filter"), [["", t("Entire project")], ...S.data.items.filter(isTopic).map(({ id }) => [id, pathOf(id)])], within)}
      ${choice(html`name="category"`, t("Change type"), [["", t("All changes")], ["knowledge", t("Findings and decisions")], ["relations", t("Evidence, inconsistencies and links")], ["work", t("Questions and tasks")], ["outcomes", t("Conversation outcomes")]], category)}
      <label><input type="checkbox" value="${DAYS}" ${recent && "checked"}> ${t("Last 30 days")}</label></div>
    <p class="cc-quiet">${t("Newest first, grouped by current topic. Each excerpt shows up to 400 characters. A link alone does not explain the reason for a change.")}</p>
    <div class="dev-standing">${root.open && standing(within)}</div><div class="dev-list" aria-live="polite">${content(view)}</div><button class="btn small dev-more" ${!list.next && "hidden"}>${t("Older events")}</button>`);
  if (root.open) list.follow([S.data.project.rev, signal].join());
}
/** After every drawing of the page; `info` tells of events that leave the project as it is. */
export function bindDevelopment(page, info) {
  const root = $(".development", page);
  if (!root) return;
  view.signal = info && [info.pending, info.zone].join();
  root.onchange = ({ target: { name, value, checked } }) => choose(name ? { [name]: Number(value) || value } : { recent: checked });
  root.onclick = ({ target }) => { if (target.matches(".dev-more")) view.list.read(true); };
  root.ontoggle = show;
  show();
}
