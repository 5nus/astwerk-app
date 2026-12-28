// How the knowledge of a project or of one topic developed, in whole sentences:
// the view above the journal, and the evidence beside a day while it is written.
import { $, ACTIONS, S, api, draw, formatDate, go, html, isTopic, isWebSource, item, msg, pathOf, put, raw, rich, stateLabel, t, tn } from "../core.js";
import { actorName, choice, describe, feed, fieldLines, fieldName, outcomeName, query, stageName, tally, wordsOf } from "./journal-model.js";
import { changeText } from "./changes.js";

// ── Evidence ────────────────────────────────────────────────

/** An entry in the middle of a sentence, by the title it had then or else has now; `linked` is also the way to it. */
const titled = (id, title) => { const name = title ?? item(id)?.title; return name ? t("“{title}”", { title: name }) : id ? `#${id}` : t("an entry without a recorded title"); };
const linked = (id, title) => (item(id) ? html`<button class="jr-ref" data-act="jr-open" data-id="${id}">${titled(id, title)}</button>` : id ? html`<span class="unknown">${t("{entry} (not available)", { entry: titled(id, title) })}</span>` : titled(id, title));
const listed = (ids, named) => ids.map((id, k) => [k > 0 && ", ", named(id)]);
const SAID = { created: msg("{kind} {entry} was added."), deleted: msg("{kind} {entry} was deleted."), restored: msg("{kind} {entry} was restored."), linked: msg("{from} {relation} {to}."), unlinked: msg("The link “{from} {relation} {to}” was removed.") };

/** A change with all that is known about it. The log says the same in fewer words. */
function told({ item_id, ...rest }, named) {
  const change = { ...rest, item: item_id }, { op, kind, fields, status, detail } = change, { title, status: turned } = detail ?? {};
  const words = wordsOf(change, named), state = (value) => stateLabel(value) ?? t("without status"), arrived = op === "created" || op === "restored", text = fields.includes("body"), revised = op === "updated" && text;
  const others = fields.filter((name) => !["body", title && "title", turned && "status"].includes(name)).map(fieldName);
  const targets = { [detail?.parent?.from]: item(detail?.parent?.from), [detail?.parent?.to]: item(detail?.parent?.to) };
  const transitions = op === "updated" && !revised && fields.length > 1 ? fieldLines(change, targets) : [];
  const said = [
    SAID[op] ? rich(SAID[op], words) : transitions.length ? html`${words.entry} · ${transitions.join(" · ")}` : revised ? rich("The text of {entry} was revised.", words) : html`${describe(change, named)}.`,
    transitions.length > 0 && fields.filter(name => !detail?.[name]).map(fieldName).join(", "),
    revised && title && t("It was renamed from “{from}” to “{to}”.", { from: title.from ?? "", to: title.to ?? "" }),
    revised && turned && t("Its status changed from {from} to {to}.", { from: state(turned.from), to: state(turned.to) }),
    revised && others.length > 0 && t("Also changed: {fields}.", { fields: others.join(", ") }),
    op === "created" && kind === "task" && status && t("Status: {status}.", { status: state(status) }),
  ];
  return html`<div class="dev-change">${raw(said.filter(Boolean).map(put).join(" "))}${changeText(change)}</div>`;
}
/** What came of a conversation, and what it rests on. Earlier ones also say of which kind it was and how far it had got. */
const outcome = ({ outcomeNote: { kind, stage, text, revises, sources = [], items = [] }, previousOutcome: before, sources: then = [] }, named) => [
  revises && (before ? t("This revises an earlier statement: “{text}”", before) : t("This revises an earlier statement that is no longer readable.")), kind ? html`<b>${outcomeName(kind)} (${stageName(stage)}):</b> ${text}` : text,
  sources.length > 0 && rich("Based on: {entries}", { entries: listed(sources, (id) => named(id, then.find((source) => source.id === id)?.title)) }), items.length > 0 && rich("Concerns: {entries}", { entries: listed(items, named) }),
];
/** The versions of every entry that an event names, and the sources among them. */
function ways({ outcomeNote: { items = [], sources = [] } = {}, changes }) {
  const ids = new Set([...items, ...sources, ...changes.flatMap(({ item_id, detail }) => [item_id, detail?.relation && detail.to])].filter(Boolean));
  return ids.size > 0 && html`<div class="dev-links">${Array.from(ids, (id) => html`<button class="link" data-act="versions" data-id="${id}" data-title="${item(id)?.title}">${t("Versions of {entry}", { entry: titled(id) })}</button>${
    isWebSource(item(id)) && html`<a class="link" href="${item(id).url}" target="_blank" rel="noopener noreferrer">${t("Open source {entry}", { entry: titled(id) })}</a>`}`)}</div>`;
}
const totalOf = event => event.totals ? Object.values(event.totals).reduce((sum, n) => sum + n, 0) : event.changes.length;
/** An event line by line: what changed, what for and why. A missing reason is said, never guessed. For `reading`, entries can be opened. */
export function evidence(event, reading = false) {
  const { changes, outcomeNote: note, legacy, visionAtVersion, more, purpose, reason } = event, named = reading ? linked : titled, why = note?.rationale || reason, lines = changes.map((change) => told(change, named));
  if (note) lines.push(...outcome(event, named));
  if (!lines.length) lines.push(legacy || t("No individual changes were provided."));
  const reasonLine = why ? html`<b>${t("Rationale")}</b> ${why}` : html`<span class="unknown">${t("Reason not documented.")}</span>`;
  const context = [visionAtVersion, more && t("Further changes in version history."), purpose && html`<b>${t("Purpose")}</b> ${purpose}`];
  if (!reading) return [...lines, ...context, reasonLine].map((line) => line && html`<div>${line}</div>`);
  const extra = changes.length > 4 ? lines.splice(4, changes.length - 4) : [];
  return html`${why && html`<p class="dev-why">${reasonLine}</p>`}
    ${lines.map(line => line && html`<div>${line}</div>`)}
    ${extra.length > 0 && html`<details class="dev-extra"><summary>${tn(totalOf(event) - 4, "One more change", "{n} more changes")}</summary>${extra}
      ${more && html`<button type="button" class="btn small" data-dev-page="${event.id}" ${event.loading && "disabled"}>${event.loading ? t("Loading…") : t("Load more changes")}</button>`}
      ${event.error && html`<p role="alert">${event.error}</p>`}</details>`}
    <details class="dev-evidence"><summary>${t("Details and versions")}</summary>
      ${!why && reasonLine}${context[2] && html`<p>${context[2]}</p>`}${visionAtVersion && html`<p>${visionAtVersion}</p>`}${ways(event)}
    </details>`;
}

// ── The view above the journal ──────────────────────────────

const DAYS = 30;
/** What is chosen and read here. Every visit begins with the topic the map stood on. */
let view = null, requested = null;
ACTIONS["topic-development"] = () => { requested = S.topic; go("control", "diary"); };

/** The view draws itself. */
export function developmentPanel() {
  const project = S.data.project.id, generation = S.data.generation;
  if (requested || view?.project !== project || view.generation !== generation || !$(".development")) {
    const own = view = { project, generation, open: !!requested, within: requested ?? S.lastFocus ?? "", category: "", recent: false };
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
    formatDate(event.at, { timeStyle: "short", timeZone: zone })} · ${actorName(event.actor) || t("Unknown participant")}${event.changes.length > 1 && html` · ${tally({ changes: event.changes, total: totalOf(event), totals: event.totals })}`}</small>${evidence(event, true)}</section>`)}${failed && html`<p class="error-box">${failed.message}</p>`}`;
}
async function loadChanges(id) {
  const own = view, { list, project, generation, within, category } = own;
  const event = list.events?.find(row => row.id === id);
  if (!event?.more || event.loading) return;
  event.loading = true;
  event.error = null;
  show();
  try {
    const params = query({ event: id, offset: event.offset, within, category });
    const { events: [next] } = await api("GET", `/api/projects/${project}/diary/development?${params}`);
    if (own !== view || !list.events?.includes(event) || S.data?.generation !== generation) return;
    if (!next?.changes.length || next.version !== event.version) return list.restart();
    event.changes.push(...next.changes);
    event.more = next.more;
    event.offset = next.offset;
  } catch (error) { event.error = error.message; }
  finally {
    event.loading = false;
    if (own === view && list.events?.includes(event)) show();
  }
}
function show() {
  const root = $(".development"), { project, within, category, recent, list, signal } = view;
  if (!root || S.data?.project.id !== project || S.data.generation !== view.generation) return;
  // The chosen topic may have been deleted since.
  if (within && !item(within)) return choose({ within: "" });
  draw(root, html`<summary>${t("Knowledge development")}</summary><div class="diary-bar">
      ${choice(html`name="within"`, t("Topic filter"), [["", t("Entire project")], ...S.data.items.filter(isTopic).map(({ id }) => [id, pathOf(id)])], within)}
      ${choice(html`name="category"`, t("Change type"), [["", t("All changes")], ["knowledge", t("Notes, documents and sources")], ["work", t("Tasks")], ["relations", t("Links")], ["outcomes", t("Conversation outcomes")]], category)}
      <label><input type="checkbox" value="${DAYS}" ${recent && "checked"}> ${t("Last 30 days")}</label></div>
    <p class="cc-quiet">${t("Newest first. Deleted text is crossed out, new text is underlined. Open the versions for the full context.")}</p>
    <div class="dev-list" aria-live="polite">${content(view)}</div><button class="btn small dev-more" ${!list.next && "hidden"}>${t("Older events")}</button>`);
  if (root.open) list.follow([S.data.project.rev, signal].join());
}
/** After every drawing of the page; `info` tells of events that leave the project as it is. */
export function bindDevelopment(page, info) {
  const root = $(".development", page);
  if (!root) return;
  view.signal = info && [info.pending, info.zone].join();
  root.onchange = ({ target: { name, value, checked } }) => choose(name ? { [name]: Number(value) || value } : { recent: checked });
  root.onclick = ({ target }) => {
    if (target.matches(".dev-more")) view.list.read(true);
    if (target.dataset.devPage) loadChanges(Number(target.dataset.devPage));
  };
  root.ontoggle = show;
  show();
}
