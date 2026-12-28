// The temporary area: prompts, drafts and files that are not knowledge yet. It
// lies apart from the map. Each entry is deleted at its time, seven days unless
// chosen otherwise, if nobody keeps it; the server sees to that.
import { $, $$, ACTIONS, FILE_MIB, S, api, ask, createOnce, date, entryLine, excerpt, fileUrl, formatDate, go, guard, html, icon, kindLabel, msg, openDialog, popMenu, publicView, reload, rich, serverText, t, tc, tn, toast, topicOptions, uploadOnce, item } from "../core.js";
import { openItem } from "../parts.js";
import { missingDescription } from "../../shared/descriptions.mjs";
import { roomMark } from "./rooms.js";
import { chosenSpace, selectedSpace, selectSpace, spaceBar, spaceField, spaceFor } from "./temporary-spaces.js";

const WEEK = 10080, MINUTE = 60_000;
/** How long an entry stays, in minutes: as a choice, and as something to do. */
const LIVES = [[60, msg("1 hour"), msg("Delete in 1 hour")], [1440, msg("1 day"), msg("Delete in 1 day")], [WEEK, msg("7 days"), msg("Delete in 7 days")], [43200, msg("30 days"), msg("Delete in 30 days")]];
const entries = () => S.temporary?.items ?? [];
const find = (id) => entries().find((entry) => entry.id === Number(id));
const url = (id, more = "") => `/api/projects/${S.data.project.id}/temporary${id ? `/${id}` : ""}${more}`;

/** How long an entry still stays. The words move on by themselves. */
function remaining(until) {
  const n = Math.max(1, Math.round((Date.parse(until) - Date.now()) / MINUTE));
  if (n < 60) return t("in {n} min", { n });
  return n < 36 * 60 ? t("in {n} h", { n: Math.round(n / 60) }) : t("in {n} days", { n: Math.round(n / 1440) });
}
const clock = (until) => html`<span data-expires="${until}">${remaining(until)}</span>`;
globalThis.document && setInterval(() => { for (const el of $$("[data-expires]")) el.textContent = remaining(el.dataset.expires); }, 30_000);
/** Who else brought an entry, or "". */
export const bringer = (origin) => (!origin || ["Du", "Astwerk"].includes(origin) ? "" : serverText(origin));
const exact = (at) => formatDate(at, { weekday: "short", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });

// ── On the board ────────────────────────────────────────────

export function temporaryRoom() {
  const list = entries();
  return { key: "temp", label: t("Temporary"), sign: "clock", list, summary: list.length ? tn(list.length, "{n} entry", "{n} entries") : !publicView && t("Add something") };
}

function card(entry) {
  const { id, title, body, file, fileName, expires } = entry, text = excerpt(body || entry.url || fileName, 220);
  const act = (name, sign, label) => html`<button type="button" data-act="${name}" data-id="${id}" title="${label}" aria-label="${label}: ${title}">${icon(sign, 15)}</button>`;
  return html`<li class="temp-card" data-temp="${id}"><button type="button" class="temp-open" data-act="temp-open" data-id="${id}"><b>${icon(file ? "file" : entry.url && !body ? "source" : "note", 15)}<span>${title}</span></b>${
      text && text !== title && html`<span class="temp-text">${text}</span>`}</button>
    <footer><button type="button" class="temp-expiry" data-act="temp-expiry" data-id="${id}" aria-haspopup="menu" title="${t("Expires on {name} · change", { name: exact(expires) })}">${icon("clock", 14)}${clock(expires)}</button>
      ${file && html`<a href="${fileUrl(entry)}" download="${fileName}" title="${t("Download")}" aria-label="${t("Download")}: ${title}">${icon("download", 15)}</a>`}
      ${(body || entry.url) && act("temp-copy", "copy", t("Copy text"))}${act("temp-keep", "keep", t("Keep in project"))}${act("temp-delete", "trash", t("Delete"))}</footer></li>`;
}

export function temporarySurface({ list: all }, { style }) {
  const id = selectedSpace()?.id ?? null, list = all.filter(entry => (entry.workspace ?? null) === id);
  const first = list.length > 0 && list.reduce((a, b) => (a.expires < b.expires ? a : b)).expires, add = html`type="button" data-act="temp-add"`;
  const summary = first ? rich("{entries} · Next expiry {time}", { entries: entryLine(list.length), time: clock(first) }) : t("Empty");
  return html`<section class="board-temp" aria-label="${t("Temporary work area")}" style="${style}"><div class="task-surface"><header><div class="room-title">${roomMark("temp")}<div><h2>${t("Temporary")}</h2> <span>${summary}</span></div></div>
      <span class="temp-summary">${first ? summary : t("For later · not part of the knowledge tree")}</span>${!publicView && html`<button type="button" data-act="scratchpad" title="${t("Scratchpad for permanent notes")}">${icon("note", 16)}<span>${t("Scratchpad")}</span></button>
      <button class="temp-add" ${add} title="${t("Add something")}">${icon("plus", 17)}<span>${tc("temporary", "Save")}</span></button>`}</header>
    ${spaceBar(list)}<div class="temp-list" data-scroll-column>${first ? html`<div class="board-scroll"><ul class="temp-grid">${list.map(card)}</ul></div>` : html`<div class="temp-empty">
      <p>${t("Keep prompts, drafts and files here until you’re ready to file them. They expire after seven days by default.")}</p>${!publicView && html`<button class="btn" ${add}>${icon("plus", 15)} ${t("Add something")}</button>`}</div>`}</div></div></section>`;
}

// ── Dialogs ─────────────────────────────────────────────────

const lifetimes = (label, unchanged = false) => html`<label class="field"><span>${label}</span><select id="tp-life">${unchanged && html`<option value="">${t("Unchanged")}</option>`}${
    LIVES.map(([minutes, name]) => html`<option value="${minutes}" ${!unchanged && minutes === WEEK && "selected"}>${t(name)}</option>`)}<option value="at">${t("At a specific time…")}</option></select></label>
  <input type="datetime-local" id="tp-at" aria-label="${t("Deletion time")}" disabled hidden>`;
globalThis.document?.addEventListener("change", ({ target }) => {
  if (target.id !== "tp-life") return;
  const time = $("#tp-at");
  time.required = target.value === "at";
  time.hidden = time.disabled = !time.required;
});
/** The chosen time as the server takes it. The field holds local time; what counts is the moment it names. */
function lifetime() {
  const { value } = $("#tp-life"), at = new Date($("#tp-at").value);
  return value === "at" ? { expiresAt: Number.isNaN(at.getTime()) ? undefined : at.toISOString() } : value ? { expiresInMinutes: Number(value) } : {};
}

/** Saves files, each as an entry of its own, and says how many arrived and what is wrong with the others. */
async function send(files, fields, target = url("files"), generation = S.data.generation) {
  const failed = [];
  for (const file of files) {
    try {
      if (file.size > FILE_MIB * 1024 * 1024) throw new Error(t("Maximum {n} MiB per file.", { n: FILE_MIB }));
      const query = new URLSearchParams({ name: file.name || t("File"), ...fields });
      await uploadOnce(target, query, file, generation);
    } catch ({ message }) { failed.push(`${file.name} – ${message}`); }
  }
  return { count: files.length - failed.length, failed: failed.join(" · ") };
}
async function added({ count, failed }) {
  if (count) {
    await reload();
    toast(count === 1 ? t("Saved temporarily") : t("{n} files saved temporarily", { n: count }), "", S.view !== "tree" && { label: tc("toast", "Show"), run: guard(async () => { await go("tree"); ACTIONS.zone({ dataset: { key: "temp" } }); }) });
  }
  if (failed) toast(failed, "error");
}
/** Files dropped or pasted into the temporary area, with the usual lifetime. */
export const temporaryFiles = guard(async (files) => {
  const workspace = selectedSpace()?.id;
  await added(await send(files, workspace ? { workspace } : {}));
});

export async function addTemporaryDialog(prefill = "") {
  const target = url(), generation = S.data.generation;
  let done, workspace;
  const save = async () => {
    workspace = chosenSpace();
    const title = $("#tp-title").value.trim(), body = $("#tp-body").value, files = [...$("#tp-files").files], life = lifetime(), text = !!body.trim() || (!!title && !files.length);
    if (workspace) life.workspace = workspace;
    if (text) await createOnce("POST", target, { title: title || undefined, body, ...life });
    done = await send(files, { ...life, ...(!text && title && files.length === 1 && { title }) }, target + "/files", generation);
    done.count += Number(text);
    if (!done.count) throw new Error(done.failed);
  };
  const closed = openDialog(html`<h2>${t("Save temporarily")}</h2><p class="hint">${t("This item stays outside the mind map and expires at the selected time.")}</p>
    ${spaceField(selectedSpace()?.id)}<input id="tp-title" placeholder="${t("Title (optional)")}" autocomplete="off" aria-label="${t("Title")}">
    <textarea id="tp-body" rows="9" placeholder="${t("Prompt, draft or note…")}" aria-label="${t("Text")}">${prefill}</textarea>
    <label class="field"><span>${t("Files")}</span><input type="file" id="tp-files" multiple></label>${lifetimes(t("Delete after"))}
    <div class="actions"><button value="cancel" formnovalidate class="btn">${t("Cancel")}</button><button value="go" class="btn primary" id="tp-go" disabled>${tc("temporary", "Save")}</button></div>`, true, save);
  const ready = () => { $("#tp-go").disabled = !$("#tp-body").value.trim() && !$("#tp-title").value.trim() && !$("#tp-files").files.length; };
  $("#dialog form").addEventListener("input", ready);
  ready();
  $(prefill ? "#tp-title" : "#tp-body").focus();
  if (await closed === "go") { selectSpace(workspace); await added(done); }
}

// ── One entry ───────────────────────────────────────────────

/** Changes an entry as `run(revision)` says. Show a conflict without promoting unseen work to the basis of the next attempt. */
function changing({ id, revision }, told = () => {}) {
  const { project, generation } = S.data;
  return async (run) => {
    if (project.id !== S.data?.project.id || generation !== S.data.generation)
      throw new Error(t("The project has changed in the meantime. Check the current state and confirm again."));
    try { return await run(revision); } catch (error) {
      if (error.status !== 409 && error.status !== 404) throw error;
      await reload();
      const now = find(id);
      if (!now || project.id !== S.data?.project.id || generation !== S.data.generation) throw error;
      told(now);
      throw new Error(t("This entry has changed. Copy your draft and reopen the entry to review the current version."));
    }
  };
}
async function copy(...parts) {
  try {
    await navigator.clipboard.writeText(parts.filter(Boolean).join("\n\n"));
    toast(t("Copied to clipboard"));
  } catch { toast(t("Your browser can’t copy this text. Open the entry and select the text."), "error"); }
}

async function open(entry) {
  const { project, generation } = S.data;
  const { id, title, body, file, fileName, created, expires } = entry, name = bringer(entry.origin), when = { name, date: date(created), time: exact(expires) };
  // The other version stands beside what was typed.
  const change = changing(entry, (now) => { $("#tp-now").hidden = false; $("#tp-now pre").textContent = [now.title, now.body, now.url].filter(Boolean).join("\n\n"); });
  let next;
  const save = async (value) => {
    if (value === "delete") {
      // Keep the editor, including any unsaved change, through cancellation or a failed delete.
      if (!window.confirm(t("“{title}” will be permanently deleted now.", entry))) return false;
      await change(revision => api("DELETE", url(id, `?revision=${revision}`)));
      return;
    }
    next = await change(revision => api("PATCH", url(id), { revision, title: $("#tp-title").value, body: $("#tp-body").value, url: $("#tp-url").value || null, workspace: chosenSpace(), ...lifetime() }));
  };
  const closed = openDialog(html`<h2>${t("Temporary entry")}</h2><input id="tp-title" value="${title}" required autocomplete="off" aria-label="${t("Title")}">
    <textarea id="tp-body" rows="12" aria-label="${t("Text")}" placeholder="${t("Text…")}">${body}</textarea>
    <input id="tp-url" type="url" value="${entry.url}" placeholder="${t("Web address (optional)")}" aria-label="${t("Address")}">${file && html`<p><a href="${fileUrl(entry)}" download="${fileName}">${icon("download", 14)} ${fileName}</a></p>`}
    ${spaceField(entry.workspace)}<p class="hint">${name ? t("Filed by {name} on {date} · Expires on {time}", when) : t("Filed on {date} · Expires on {time}", when)}</p>${lifetimes(t("Deletion time"), true)}
    <details id="tp-now" hidden><summary>${t("Version saved on the board")}</summary><pre></pre></details>
    <div class="actions temp-actions"><button value="delete" formnovalidate class="btn danger">${t("Delete")}</button><button type="button" class="btn" id="tp-copy">${icon("copy", 15)} ${t("Copy text")}</button>
      <button value="keep" class="btn">${t("Keep in project…")}</button><button value="cancel" formnovalidate class="btn">${t("Cancel")}</button><button value="go" class="btn primary">${t("Save")}</button></div>`, true, save);
  $("#tp-copy").onclick = () => { const [name, text, address] = ["title", "body", "url"].map((field) => $(`#tp-${field}`).value); copy(...(text || address ? [text, address] : [name])); };
  const value = await closed;
  if (value === "delete") { await reload(); return toast(t("Deleted")); }
  if (!next) return;
  selectSpace(next.workspace);
  await reload();
  if (value === "keep" && (project.id !== S.data?.project.id || generation !== S.data.generation))
    throw new Error(t("The project has changed in the meantime. Check the current state and confirm again."));
  if (value === "keep") return keep(next);
  if (next.revision !== entry.revision) toast(t("Saved"));
}

async function keep(entry) {
  const change = changing(entry), space = spaceFor(entry.workspace);
  if (space && item(space.topic)?.kind !== "topic") {
    toast(t("Choose a new branch"), "error");
    return ACTIONS["temp-space-edit"]();
  }
  const { project, generation } = S.data;
  let made;
  const save = async () => {
    const parent = $("#tk-parent").value;
    const description = field.disabled ? undefined : field.value.trim() || undefined;
    made = await change((revision) => api("POST", url(entry.id, "/keep"), { revision, title: $("#tk-title").value, kind: kind.value || undefined, description, parent: parent === "auto" ? parent : Number(parent) || null }));
  };
  const confirmation = ask(t("Keep in project"), html`<p class="hint">${t("This entry will stay in the project and will no longer expire.")}</p><input id="tk-title" value="${entry.title}" required autocomplete="off" aria-label="${t("Title")}">
    <label class="field"><span>${t("File in")}</span><select id="tk-parent">${topicOptions(space?.topic ?? "auto")}</select></label>
    <label class="field"><span>${t("Kind")}</span><select id="tk-kind"><option value="">${t("Automatic")}</option>${["document", "note", "source", "task"].map((kind) => html`<option value="${kind}">${kindLabel(kind)}</option>`)}</select></label>
    <label class="field"><span>${t("Description for a file or document (optional)")}</span><textarea rows="2" id="tk-description" maxlength="1000"></textarea></label>`, t("Apply"), { save });
  const field = $("#tk-description"), kind = $("#tk-kind");
  kind.onchange = () => {
    const document = kind.value ? kind.value === "document" : !!entry.body || !entry.url;
    field.parentElement.hidden = field.disabled = !entry.file && !document;
  };
  kind.onchange();
  if (!await confirmation) return;
  await reload();
  if (project.id !== S.data?.project.id || generation !== S.data.generation) return;
  const message = t("“{title}” saved to the project", made), missing = missingDescription(made);
  toast(missing ? message + " · " + t("Description needed") : message, "", { label: missing ? t("Review") : t("Open"),
    run: () => { if (project.id === S.data?.project.id && generation === S.data.generation) openItem(made.id); } });
}

async function remove(entry) {
  const change = changing(entry);
  if (!await ask(t("Delete temporary entry?"), html`<p>${t("“{title}” will be permanently deleted now.", entry)}</p>`, t("Delete"), { danger: true, save: () => change((revision) => api("DELETE", url(entry.id, `?revision=${revision}`))) })) return;
  await reload();
  toast(t("Deleted"));
}

async function expire({ id }, life, change) {
  const { title, expires } = await change((revision) => api("PATCH", url(id), { revision, ...life }));
  await reload();
  toast(t("“{title}” will be deleted on {date}.", { title, date: exact(expires) }));
}
function chooseExpiry(entry) {
  const change = changing(entry);
  return ask(t("Deletion time"), html`<p class="hint">${t("So far: {date}", { date: exact(entry.expires) })}</p>${lifetimes(t("Delete"))}`, t("Save"), { save: () => expire(entry, lifetime(), change) });
}

const on = (run) => guard(async (el) => { const entry = find(el.dataset.id); if (entry) await run(entry, el); });
Object.assign(ACTIONS, {
  "temp-add": guard(() => addTemporaryDialog()), "temp-open": on(open), "temp-keep": on(keep), "temp-delete": on(remove), "temp-expire-at": on(chooseExpiry),
  "temp-copy": on(({ title, body, url: address }) => copy(...(body || address ? [body, address] : [title]))),
  "temp-expire": on((entry, el) => expire(entry, { expiresInMinutes: Number(el.dataset.minutes) }, changing(entry))),
  "temp-expiry": on(({ id }, el) => popMenu(el, [...LIVES.map(([minutes, , label]) => ({ label: t(label), icon: "clock", act: "temp-expire", data: { id, minutes } })), { label: t("Select time…"), icon: "edit", act: "temp-expire-at", data: { id } }])),
});
