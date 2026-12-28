// The journal of a project: its cloth-bound cover, the archive that leads by
// year, month and day to a page in any of its versions, and writing one.
import { $, $$, ACTIONS, FOLDER, S, api, download, draw, fileSign, fill, formatDate, formatDateTime, go, guard, html, icon, item, markdown, msg, openDialog, publicView, scoped, spelledOut, stored, t, tn, toast, waiting } from "../core.js";
import { column, folderRow, rowFor } from "../core/columns.js";
import { bindDevelopment, developmentPanel, evidence } from "./development.js";
import { actorName, query } from "./journal-model.js";
import { ask, slot } from "./state.js";

const address = (name, project = S.data.project.id) => `/api/projects/${project}/diary/${name}`, get = (name) => api("GET", address(name));
const dayName = (day, options = { dateStyle: "long" }) => formatDate(`${day}T12:00Z`, { ...options, timeZone: "UTC" });
const isDaily = (row) => row?.entry === "daily", titleOf = (row) => (isDaily(row) ? t("Daily summary") : t("Personal entry"));

/** What the server said about the journal last, and how to ask it again. */
let info, reload;

// ── Cover ───────────────────────────────────────────────────

/** Growth rings, engraved in the cloth. */
const RINGS = Array.from({ length: 24 }, (_, k) => { const r = 5 + k * 4.4; return html`<ellipse cx="${139 + k * 0.6}" cy="${104 + k * 0.4}" rx="${r}" ry="${r * 0.78}" transform="rotate(${-46 + k * 0.88} 140 104)"/>`; });
const standOf = (info) => html`<div class="diary-meta">${info && html`<span>${info.updated ? t("Updated {time}", { time: formatDate(info.updated, { dateStyle: "medium", timeStyle: "short" }) }) : t("No entries yet")}</span>${
  !publicView && html`<span>${info.pending ? tn(info.pending, "{n} change not written up yet", "{n} changes not written up yet") : t("All events processed")}</span>`}`}</div>`;

export const book = (name, info) => html`<aside class="folio"><button class="binding" data-act="cc-section" data-section="diary" aria-label="${t("Open project journal · {name}", { name })}"><span class="cloth"><small>${t("Project journal")}</small>
    <strong style="font-size:${name.length > 60 ? 15 : name.length > 26 ? 21 : 29}px">${name}</strong><svg viewBox="0 0 220 145" fill="none" stroke="currentColor" stroke-width=".76" aria-hidden="true">${RINGS}</svg><span class="imprint">Astwerk</span></span></button>
  ${standOf(info)}<button class="link" data-act="diary-update">${t("Update journal")} ${icon("chevron", 14)}</button></aside>`;

// ── Archive ─────────────────────────────────────────────────

/** `#diary` draws itself, so that the open page stays through every drawing around it. */
export const reader = (info) => html`<div class="diary-bar">${standOf(info)}<button class="btn small" data-act="diary-update">${icon("edit", 14)} ${t("Update")}</button>
    <button class="btn small accent" data-act="diary-new" ${!info && "disabled"}>${icon("plus", 14)} ${t("Personal entry")}</button></div>${developmentPanel()}<div id="diary"></div>`;

const LEVELS = [["year", msg("Year"), 4, (id) => id], ["month", msg("Month"), 7, (id) => dayName(`${id}-01`, { month: "long" })], ["day", msg("Day"), 10, (id) => `${Number(id.slice(8))}.`]];
const CHOSEN = "[aria-expanded=true], [aria-selected=true]", spot = (project) => scoped(`astwerk:diary:${project}`);
/** What is open: { project, day, entry, version, level }, and what is on the page: { rows, row, page }. The entry is remembered, an older version of it and the column in view last for one visit. */
let at = null;

/** Every level is what is in the folder chosen before it. A single year is none. */
function columnsFor(chosen, rows) {
  const columns = LEVELS.flatMap(([key, name, length, label]) => {
    const folders = Map.groupBy(rows, ({ day }) => day.slice(0, length)), open = chosen.day.slice(0, length);
    rows = folders.get(open);
    return key === "year" && folders.size === 1 ? [] : [[key, t(name), Array.from(folders, ([id, { length: count }]) => folderRow({ id, name: label(id), count, sign: FOLDER, active: id === open }))]];
  });
  return [...columns, ["entry", t("Entry"), rows.map((row, k) => html`<button class="collection-entry" data-entry="${row.entry}" aria-selected="${row === chosen}">
      ${fileSign({ kind: isDaily(row) ? "source" : "note" })} ${titleOf(row)}${!isDaily(row) && rows.length > 2 && ` · ${k + 1}`}</button>`)]];
}
function paper(row, page) {
  const newest = Math.max(page.revision, row.revision), save = t("Download Markdown");
  return html`<div class="diary-heading"><span>${titleOf(row)}${!!page.protected && isDaily(row) && ` · ${t("protected")}`}</span>
      <select aria-label="${t("Version")}">${Array.from({ length: newest }, (_, k) => newest - k).map((version) => html`<option value="${version}" ${version === (at.version ?? newest) && "selected"}>${t("Version {version}", { version })}</option>`)}</select>
      ${page.revision < row.revision ? t("Archive") : html`<button class="link" data-diary-edit>${t("Edit")}</button>`} <button title="${save}" aria-label="${save}" data-diary-download>${icon("download", 16)}</button></div>
    <h2>${dayName(row.day)}</h2><article class="md" data-key="${row.day}/${row.entry}/${page.revision}">${markdown(page.markdown, { lookup: item })}</article>${page.legacy && html`<p class="cc-quiet">${t("Based on older log data. Conversation context and motives are only partly preserved.")}</p>`}
    <footer>${actorName(page.actor) || t("Unknown")} · ${formatDateTime(page.at)}${page.sources.length > 0 && ` · ${t("Events in this version {events}", { events: page.sources.join(", ") })}`}</footer>`;
}
function show() {
  const root = $("#diary"), project = S.data.project.id;
  if (!root.firstChild || at?.project !== project) at = { ...stored.read(spot(project)), project };
  const { value: rows, error } = info ? slot("diary-index", info.updated, () => get("index")) : {};
  if (!rows) return draw(root, html`<p class="cc-quiet">${error?.message ?? t("Opening journal …")}</p>`);
  if (!rows.length) return draw(root, html`<div class="diary-empty"><h2>${t("The first page is still blank.")}</h2><p>${t("Write a personal entry or summarize the events so far with “Update”.")}</p></div>`);
  const find = (sought) => rows.find(({ day, entry }) => day === sought?.day && entry === sought.entry);
  // A page just written is not in the list before the next answer; until then the last one stays.
  const row = find(at) ?? find(at.row) ?? rows[0], { day, entry, revision } = row, columns = columnsFor(row, rows), turned = at.row?.day !== day || at.row.entry !== entry;
  const { value, error: failure } = slot("diary-page", [day, entry, revision, at.version].join(), () => get(`entry?${query({ day, entry, revision: at.version })}`)), page = value?.day === day && value.entry === entry && value;
  at.level ??= columns.length - 1;
  Object.assign(at, { rows, row, page });
  draw(root, html`<div class="diary-levels">${columns.map(([, name], k) => html`<button data-level-button="${k}" aria-pressed="${k === at.level}">${name}</button>`)}</div>
    <nav class="lib-track" aria-label="${t("Journal folders")}">${columns.map((each) => column(...each))}</nav><div class="paper" aria-live="polite">${failure ? failure.message : page && paper(row, page)}</div>`);
  for (const [k, el] of $$(".lib-column", root).entries()) el.classList.toggle("current", k === at.level);
  if (turned) for (const chosen of $$(CHOSEN, root)) chosen.parentElement.scrollTop = chosen.offsetTop - 8;
}

/** Opens an entry; an older version of the last one is no longer meant. */
function choose({ day, entry }, project = at.project) {
  stored.write(spot(project), { day, entry });
  if (at?.project === project) Object.assign(at, { day, entry, version: undefined });
}
/** Leads to a column, the only one in view on a narrow page, and there to the chosen row. */
function lead(level, row) {
  // A page that could not be read is asked for again.
  if (row) { choose(row); ask(); }
  at.level = level;
  show();
  const chosen = $(CHOSEN, $$("#diary .lib-column")[level]), list = chosen.parentElement, top = chosen.offsetTop - list.scrollTop;
  chosen.focus({ preventScroll: true });
  if (top < 0 || top + chosen.offsetHeight > list.clientHeight) list.scrollTop = chosen.offsetTop - 8;
}
function clicked({ target, detail }) {
  const button = target.closest("button"), { rows, row, page } = at;
  if (!button) return;
  const { folderId, entry, levelButton, diaryEdit, diaryDownload } = button.dataset, level = $$("#diary .lib-column").indexOf(button.closest(".lib-column"));
  if (levelButton) lead(Number(levelButton));
  // Where one column fills the page, a tap leads on to the next. A folder opens at the chosen day, else at its newest.
  else if (folderId) lead(level + Number(detail > 0 && $(".diary-levels").offsetWidth > 0), row.day.startsWith(folderId) ? row : rows.find(({ day }) => day.startsWith(folderId)));
  else if (entry) lead(level, { day: row.day, entry });
  else if (page && diaryEdit !== undefined) compose({ page });
  else if (page && diaryDownload !== undefined) download(`${page.day}-${page.entry}.md`, spelledOut({ id: null, body: page.markdown }), "text/markdown");
}
function keyed(e) {
  const here = e.target.closest(".lib-column"), columns = $$("#diary .lib-column"), level = columns.indexOf(here), rows = here ? $$("button", here) : [];
  if (!here || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key === "ArrowLeft") lead(Math.max(0, level - 1));
  else if (e.key === "ArrowRight" && columns[level + 1]) lead(level + 1);
  else if (e.key === "ArrowRight") $(".paper select")?.focus();
  else if (/^(Arrow(Up|Down)|Home|End)$/.test(e.key)) rowFor(e.key, rows, rows.indexOf(e.target))?.click();
  else return;
  e.preventDefault();
  e.stopPropagation();
}
/** After every drawing of the page. */
export function bindDiary(page, state, again) {
  [info, reload] = [state, again];
  bindDevelopment(page, info);
  const root = $("#diary", page);
  if (!root) return;
  show();
  Object.assign(root, { onclick: clicked, onkeydown: keyed, onchange: ({ target: { value } }) => { at.version = Number(value) < at.row.revision ? Number(value) : undefined; show(); } });
}

// ── Writing ─────────────────────────────────────────────────

/** What was typed stays here until it is saved or given up with "Cancel". */
const drafts = new Map();

/** A personal entry, a new version of `page`, or the summary of the events in `group`. */
const compose = guard(async ({ page, group }) => {
  const dialog = $("#dialog"), project = S.data.project.id, day = group?.day ?? page?.day ?? info.today, daily = group || isDaily(page), request_id = crypto.randomUUID(), draft = [project, group ? day : page?.stamp].join();
  if (dialog.open) return;
  let saved;
  const closed = openDialog(html`<h2>${daily ? t("Daily summary") : t("Personal entry")}</h2>${page || daily ? dayName(day) : html`<label>${t("Day")} <input type="date" id="diary-date" value="${day}" required></label>`}
    ${group && html`<p>${t("Summarize the recorded developments yourself or leave them to a connected AI with history permission. They stay pending until saved.")}</p><details open><summary>${tn(group.events.length, "{n} event", "{n} events")}</summary>
      <ul class="diary-evidence">${group.events.map((event) => html`<li>E${event.id} · ${actorName(event.actor) || t("Unknown")}${evidence(event)}</li>`)}</ul></details>`}
    <textarea id="diary-write" aria-label="${t("Entry in Markdown")}" placeholder="${t("What remains of this day?")}" maxlength="60000" required>${drafts.get(draft) ?? page?.markdown}</textarea>
    ${group ? html`<p>${t("The manual version is protected from AI changes. You can release it again under Edit.")}</p>` : daily && html`<label><input id="diary-lock" type="checkbox" checked> ${t("Protect from AI changes")}</label>`}
    <p role="alert"></p><div class="diary-bar"><button type="button" class="btn" id="diary-cancel">${t("Cancel")}</button><button class="btn accent">${t("Save")}</button></div>`, true, async () => {
    const text = $("#diary-write").value, date = $("#diary-date")?.value ?? day, protect = $("#diary-lock")?.checked;
    try {
      saved = await api("PUT", address(group ? "update" : "edit", project), group ? { batch: group.batch, through: group.through, markdown: text } : { request_id, day: date, entry: page?.entry, stamp: page?.stamp, markdown: text, protect });
    } catch ({ message, status }) {
      const said = $("[role=alert]", dialog);
      if (!dialog.open || !said) toast(message, "error");
      else fill(said, html`${message}${status === 409 && html` <button type="button" class="link">${t("Save draft as Markdown")}</button>`}`);
      if (status === 409 && said) $("button", said).onclick = () => download(`${date}-${t("Draft")}.md`, $("#diary-write").value, "text/markdown");
      return false;
    }
  });
  $("#diary-write").oninput = ({ target }) => drafts.set(draft, target.value);
  $("#diary-cancel").onclick = () => { drafts.delete(draft); dialog.close(); };
  await closed;
  if (!saved) return;
  drafts.delete(draft);
  choose(saved, project);
  if (project !== S.data?.project.id) return;
  reload();
  await go("control", "diary");
});

Object.assign(ACTIONS, {
  "diary-new": () => compose({}),
  "diary-update": guard(async () => {
    const project = S.data.project.id, group = await get("context");
    if (project !== S.data?.project.id) return;
    if (group.events.length) return compose({ page: group.current, group });
    reload();
    toast(t("All events have been processed."));
  }),
  "diary-zone": guard(async () => {
    await api("PUT", address("edit"), { zone: $("#diary-zone").value.trim(), previous: info.zone });
    reload();
    toast(t("Time zone saved"));
  }),
  "diary-inspect": guard(async () => {
    const project = S.data.project.id, { events } = await api("GET", `/api/projects/${project}/context/activity?limit=100`);
    if (project === S.data?.project.id) await openDialog(html`<h2>${t("Activity log · last 100 events")}</h2><pre>${JSON.stringify(events, null, 2)}</pre><button class="btn">${t("Close")}</button>`, true);
  }),
  "diary-json": guard(async () => {
    const project = S.data.project.id, done = waiting(t("Collecting the activity log …")), events = [];
    let page;
    try { do events.push(...(page = await api("GET", `/api/projects/${project}/context/activity?${query({ limit: 100, before: page?.next_before })}`)).events); while (page.next_before); } finally { done(); }
    download(`${t("activity")}-${project}.json`, JSON.stringify(events, null, 2), "application/json");
  }),
});
