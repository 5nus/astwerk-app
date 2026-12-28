// The header: the one line that says where you are, the switch between the
// views of a project, and the menu of what the line names. Every step before
// the last leads back out, the same way zooming out does.
import { ACTIONS, $, S, SCOPED, SETTLE, draw, html, hueOf, icon, integrations, isTopic, item, kids, moves, popMenu, publicView, t, tc, trail } from "../core.js";

/** What the board shows: the topic at its centre, an open room, or all of it at once. The board reports it. */
let at = { center: null, room: null, label: "", whole: false };
export const placeOnBoard = () => at;

/** The views in the order of the switch, which is also that of their keys. */
export const VIEWS = () => [["tree", "Whiteboard", "tree"], ["dashboard", "Dashboard", "dashboard"], ["control", t("Control Center"), "compass"], ["contents", t("Contents"), "outline"]];
/** Entries of the project level that wait to be sorted. */
const unsorted = () => kids(null).filter((entry) => !isTopic(entry) && entry.kind !== "task").length;

/** The steps behind the project: the topics down to where you are, or the open room. */
function steps() {
  if (S.view === "tree" && (at.whole || at.room)) return at.whole ? [] : [{ key: at.room, room: at.room, label: at.label }];
  const topic = S.view === "tree" ? at.center : S.view === "topic" || SCOPED.includes(S.view) ? S.topic : null;
  return trail(topic).map(({ id, title }) => ({ key: `t${id}`, id, label: title, hue: hueOf(id) }));
}

let seen = new Set(), project = null;
function path() {
  const all = steps(), last = all.at(-1);
  // Entering a project is no journey through its topics.
  if (project !== S.data.project.id) seen = new Set(all.map(({ key }) => key));
  project = S.data.project.id;
  const between = all.length > 3 ? all.slice(0, -2) : [], shown = all.slice(between.length), fresh = ({ key }) => !seen.has(key) && " new";
  const markup = html`${between.length > 0 && html`<span class="loc-step"><button type="button" data-act="place-between" aria-haspopup="menu" title="${between.map(({ label }) => label).join(" › ")}" aria-label="${t("More parent topics")}">…</button></span>`}${shown.map((step) => (step.room
    ? html`<span class="loc-step room${fresh(step)}"><button type="button" data-act="zone" data-key="${step.room}" data-room-key="${step.room}" aria-current="page">${step.label}</button></span>`
    : html`<span class="loc-step${fresh(step)}" style="--h:${step.hue}"><button type="button" data-act="${step !== last ? "place" : S.view !== "tree" ? "node" : publicView ? "topic-open" : "topic-menu"}" ${step === last && html`aria-current="page"`} data-id="${step.id}" title="${step.label}">${step.label}</button></span>`))}`;
  seen = new Set(all.map(({ key }) => key));
  return { deep: all.length > 0, markup };
}

function drawPlace() {
  const { name, archived } = S.data.project, { deep, markup } = path();
  const tool = (act, label, sign, more) => html`<button type="button" class="loc-tool" data-act="${act}" ${more} aria-label="${label}" title="${label}">${icon(sign, 15)}</button>`;
  draw($("#top-left"), html`<button type="button" class="btn ghost icon-only side-toggle" data-act="toggle-side" title="${t("Projects (S)")}" aria-label="${t("Projects")}">${icon("side", 18)}</button><nav class="locator${deep && " deep"}" aria-label="${t("Location in project")}">
    <h1 class="proj-title"><button type="button" data-act="home" title="${name}" aria-label="${name}">${icon("back", 18)}<span>${name}</span></button></h1><span class="loc-path">${markup}</span>
    ${S.view === "tree" && html`${tool("areas", t("Areas"), "down", html`aria-haspopup="menu"`)}${tool("board-all", t("Whole whiteboard"), "fit")}`}</nav>${
    archived && html`<button type="button" class="archived-chip" data-act="unarchive-project" title="${t("This project is in the archive. AI apps can only read it.")}" aria-label="${t("Restore from archive")}">${icon("archive", 14)}<span>${t("Archived")}</span></button>`}`);
  // The website introduces every place in a line of its own.
  if (publicView) document.dispatchEvent(new CustomEvent("astwerk:place", { detail: at }));
}
/** The board moved to another place. */
export function showPlace(next) {
  at = { ...at, ...next };
  if (S.data) drawPlace();
}

/** The mark under the open view glides over from the one before. */
let marked = null;
function glideMark(on) {
  const before = marked;
  marked = on;
  if (!before || before === on || !moves()) return;
  requestAnimationFrame(() => {
    const from = $(`#top-center [data-view="${before}"]`)?.getBoundingClientRect(), button = $("#top-center .on"), to = button?.getBoundingClientRect();
    if (from?.width && to?.width) button.animate([{ transform: `translateX(${from.left - to.left}px) scaleX(${from.width / to.width})`, clipPath: "inset(0)" }, { transform: "none", clipPath: "inset(0)" }], { duration: 460, easing: SETTLE, pseudoElement: "::after" });
  });
}

export function renderTop() {
  const listing = S.view === "trash" || S.view === "archive";
  $("#top").hidden = !S.data && !listing;
  if (!S.data) {
    if (listing) {
      draw($("#top-left"), html`<button type="button" class="btn ghost icon-only side-toggle" data-act="toggle-side" aria-label="${t("Projects")}">${icon("side", 18)}</button>`);
      draw($("#top-center"), "");
      draw($("#top-more"), "");
    }
    return;
  }
  drawPlace();
  const on = S.view === "topic" ? S.topicHome : SCOPED.includes(S.view) ? "contents" : S.view;
  draw($("#top-center"), html`<div class="switch" role="tablist" aria-label="${t("View")}">${VIEWS().map(([view, label, sign], k) =>
    html`<button type="button" role="tab" aria-selected="${on === view}" tabindex="${on === view ? 0 : -1}" class="${on === view && "on"}" data-act="view" data-view="${view}" aria-label="${label}" title="${label} (${k + 1})">${icon(sign, 16)}<span>${label}</span></button>`)}</div>`);
  glideMark(on);
  // The last button always holds the actions for what the line on the left names.
  const topic = S.view === "topic", [act, title, label] = topic ? ["topic-menu", t("Topic"), t("Topic actions")] : ["project-menu", t("Project"), t("Project actions")];
  draw($("#top-more"), html`<button type="button" class="btn ghost icon-only" data-act="${act}" ${topic && html`data-id="${S.topic}"`} title="${title}" aria-label="${label}">${icon("more", 18)}</button>`);
}

const entry = (label, sign, act, more) => ({ label, icon: sign, act, ...more });
Object.assign(ACTIONS, {
  "place-between": (el) => popMenu(el, trail(S.view === "tree" ? at.center : S.topic).slice(0, -2).map(({ id }) => entry(item(id).title, "topic", "place", { data: { id } }))),
  "project-menu": (el) => {
    const waiting = unsorted(), unreviewed = S.data.items.filter(({ review }) => review).length;
    popMenu(el, [
      waiting && entry(`${t("Inbox")} · ${waiting}`, "upload", "inbox"),
      unreviewed && entry(`${t("Unreviewed changes")} · ${unreviewed}`, "check", "incoming"),
      entry(t("Save temporarily…"), "clock", "temp-add"), entry(t("Scratchpad"), "note", "scratchpad"), entry(t("Source overview…"), "source", "sources-overview"),
      entry(t("Help"), "question", "help"), entry(t("Import files or text …"), "upload", "capture"), entry(t("Create document…"), "document", "compose"),
      entry(t("Learn"), "sparkle", "learn"), entry(t("Save as template…"), "copy", "template-save-project"), entry(t("Check for duplicates…"), "search", "duplicates"), "-",
      entry(t("Rename"), "edit", "rename-project"), entry(t("Export"), "download", "export-project"), entry(t("Markdown folder (ZIP)"), "download", "export-markdown"),
      integrations && entry(t("AI access and integrations"), "plug", "page", { data: { page: "integrations" } }), "-",
      S.data.project.archived ? entry(t("Restore from archive"), "archive", "unarchive-project") : entry(tc("feature", "Archive"), "archive", "archive-project"),
      entry(t("Move to trash"), "trash", "trash-project", { danger: true }),
    ].filter(Boolean));
  },
});
