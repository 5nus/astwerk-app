// The archive, the trash and the backups are three different ways back.
// Project actions always refer to the revision the person last saw.
import { $, $$, ACTIONS, S, api, ask, date, fill, formatDateTime, go, guard, html, loading, openDialog, rich, scoped, stored, sync, t, tn, toast } from "../core.js";
import { showInTree } from "../parts.js";

const count = n => tn(n, "{n} entry", "{n} entries");
const action = (act, id, label, danger = false) => html`<button type="button" class="btn small ${danger && "danger"}" data-act="${act}" data-id="${id}">${label}</button>`;
const list = (rows, empty) => rows.length ? html`<div class="data-rows">${rows}</div>` : html`<p class="set-lead">${empty}</p>`;
const post = ({ id, rev }, verb) => api("POST", `/api/projects/${id}/${verb}`, { expected_revision: rev });

export function collection(view, trash) {
  const title = trash ? t("Trash") : t("Archive");
  const description = trash ? t("Deleted projects stay here with all their entries and files until you restore them or delete them permanently.")
    : t("Archived projects stay readable and searchable. AI apps have read-only access until you restore the project.");
  const rows = (trash ? S.trash : S.archive).map(p => {
    const details = trash ? [p.files && tn(p.files, "{n} file", "{n} files"), t("deleted on {date}", { date: date(p.trashed) })].filter(Boolean).join(" · ") : date(p.archived);
    const buttons = trash ? [action("restore-project", p.id, t("Restore")), action("purge-project", p.id, t("Delete permanently"), true)]
      : [action("project", p.id, t("Open")), action("restore-archived", p.id, t("Restore from archive"))];
    return html`<div class="data-row ${trash && "trash-row"}"><span><b>${p.name}</b><small>${count(p.items)} · ${details}</small></span><span class="row-btns">${buttons}</span></div>`;
  });
  fill(view, html`<div class="settings"><header class="page-head"><h1>${title}</h1><p>${description}</p></header>
    <section class="set-card"><h2>${t("Projects")}</h2>${list(rows, trash ? t("No deleted projects.") : t("In the project menu ⋯, “Archive” puts a completed project here."))}</section>
    ${trash && html`<section class="set-card"><h2>${t("Entries and branches")}</h2><div id="removed-items" aria-live="polite">${loading()}</div></section>`}</div>`);
  if (trash) removed($("#removed-items", view));
}

async function removed(root) {
  try {
    const groups = await api("GET", "/api/trash/items");
    fill(root, list(groups.map(({ id, titles, count: n, project, token }) => html`<div class="data-row">
      <span><b>${titles.join(" · ")}</b><small>${project.name} · ${count(n)}</small></span>
      <button type="button" class="btn small" data-act="restore-items" data-token="${token}" data-id="${id}">${t("Restore")}</button></div>`), t("No deleted entries in active projects.")));
  } catch (error) { root.textContent = error.message; }
}

async function putAway(project, trash) {
  S.trashing = project.id;
  try {
    const result = await post(project, trash ? "trash" : "archive");
    const last = scoped("astwerk:last");
    if (stored.read(last) === project.id) stored.write(last, null);
    if (S.data?.project.id === project.id) await go("tree", null, null, true);
    else await sync();
    toast(trash ? t("“{name}” is in the trash", project) : t("“{name}” is now archived", project), "", {
      label: t("Undo"), run: guard(() => bringBack(result, trash)),
    });
  } finally { S.trashing = null; }
}

async function bringBack(project, trash) {
  if (!project) return;
  const active = await post(project, trash ? "restore" : "unarchive");
  if (S.data?.project.id === active.id) await sync();
  else await go("tree", null, active.id);
  toast(trash ? t("“{name}” restored", active) : t("“{name}” is active again", active));
}
export const archiveProject = project => putAway(project, false);
export const unarchiveProject = project => bringBack(project, false);
export function trashProject(project, items) {
  return ask(t("Move project to trash?"), html`<p>${tn(items,
    "“{name}” and its {n} entry will be moved to the trash and will no longer be visible to AI apps either. You can restore it from the trash or delete it permanently.",
    "“{name}” and its {n} entries will be moved to the trash and will no longer be visible to AI apps either. You can restore it from the trash or delete it permanently.", project)}</p>`,
  t("Move to trash"), { danger: true, save: () => putAway(project, true) });
}

async function purge({ id, name, rev, files, items }) {
  const templates = (await api("GET", "/api/templates")).filter(p => p.project === id && (p.kind === "document" || p.contents));
  const summary = { name, entries: tn(items, "its {n} entry", "its {n} entries"), files: tn(files, "{n} file", "{n} files") };
  const question = openDialog(html`<h2>${t("Delete permanently?")}</h2><p>${files
    ? rich("“{name}” will be <b>permanently</b> deleted with {entries} and {files}. This cannot be undone. Enter the project name to confirm:", summary)
    : rich("“{name}” will be <b>permanently</b> deleted with {entries}. This cannot be undone. Enter the project name to confirm:", summary)}</p>
    ${templates.length > 0 && html`<p class="hint">${t("Saved copies from older versions still contain text from this project ({names}). You can delete them in Settings.", { names: templates.map(p => p.name).join(", ") })}</p>`}
    <input required id="dp-name" autocomplete="off" aria-label="${t("Project name for confirmation")}">
    <div class="actions"><button class="btn" formnovalidate value="cancel">${t("Cancel")}</button>
    <button class="btn danger-solid" value="go" id="dp-go" disabled>${t("Delete permanently")}</button></div>`, false, async () => {
    if (field.value !== name) return false;
    await api("DELETE", `/api/projects/${id}?expected_revision=${rev}`);
  });
  const field = $("#dp-name"), confirm = $("#dp-go");
  field.oninput = () => { confirm.disabled = field.value !== name; };
  if (await question === "go") { await sync(); toast(t("“{name}” permanently deleted", { name })); }
}

const selected = (list, el) => list.find(p => p.id === +el.dataset.id);
Object.assign(ACTIONS, {
  "restore-archived": guard(el => unarchiveProject(selected(S.archive, el))),
  "restore-project": guard(el => bringBack(selected(S.trash, el), true)),
  "purge-project": guard(el => purge(selected(S.trash, el))),
  "restore-items": guard(async ({ dataset: { token, id } }) => {
    const { project } = await api("POST", "/api/restore", { token });
    await go("tree", null, project);
    if (S.data?.project.id === project) await showInTree(+id);
    toast(t("Restored"));
  }),
});

// Backups. The server checks that the preview and the chosen backup still match.
let previous;
const endpoint = "/api/backups";
export const backups = () => api("GET", endpoint).catch(error => ({ problem: error.message, backups: [] }));
export function backupPanel(data) {
  if (!data) return "";
  const { root, latest, problem, skipped, backups: saved } = data;
  return html`<section class="backup-panel" aria-label="${t("Backups")}"><h3>${t("Backups")}</h3>
    ${previous && html`<p role="status">${rich("The backup was restored. The previous state is at {path}.", { path: html`<code>${previous}</code>` })}</p>`}
    ${problem && html`<p class="error-box" role="alert">${problem}</p>`}
    ${skipped?.length > 0 && html`<p class="error-box" role="alert">${t("Skipped unreadable backups: {names}", { names: skipped.join(", ") })}</p>`}
    <dl><dt>${t("Location")}</dt><dd><code>${root}</code></dd><dt>${t("Latest backup")}</dt><dd>${latest ? formatDateTime(latest) : t("No backup yet")}</dd></dl>
    <div class="row-btns">${action("backup-now", "", t("Back up now"))}<button class="btn small" data-act="backup-location" data-path="${root}">${t("Change location")}</button>
    <button class="btn small" data-act="backup-restore" ${!saved.length && "disabled"}>${t("Restore from backup")}</button></div>
    <p class="set-note">${t("Backups include local learning progress when present. Set up AI connections and the backup location again on a new computer.")}</p>
    <p class="set-note">${t("Astwerk keeps up to 7 daily, 4 weekly and 6 monthly backups.")}</p></section>`;
}

async function restore() {
  const { backups: saved, problem } = await backups();
  if (!saved.length) throw new Error(problem ?? t("No backup available"));
  const label = { daily: t("Daily backup"), manual: t("Manual backup"), "before-restore": t("Before restore"), "before-update": t("Before update") };
  let id, preview;
  if (!await ask(t("Restore from backup"), html`<label class="field"><span>${t("Backup")}</span><select id="backup-version" required>
    ${saved.map(b => html`<option value="${b.id}">${formatDateTime(b.createdAt)} · ${label[b.kind] ?? t("Backup")} ${b.differentSource ? t("Other data folder") : ""} ${b.damaged.length ? "⚠" : ""}</option>`)}</select></label>`,
  t("Preview"), { save: async () => {
    id = $("#backup-version").value;
    preview = await api("POST", endpoint + "/preview", { id });
  } })) return;
  const damaged = saved.find(b => b.id === id).damaged;
  if (!await ask(t("Restore preview"), html`<p>${t("Backup from {date}", { date: formatDateTime(preview.createdAt) })}</p>
    ${preview.projects.length ? html`<ul class="backup-projects">${preview.projects.map(p => html`<li>${p.trashed ? t("{name} (in trash)", p) : p.name}</li>`)}</ul>` : t("This backup contains no projects.")}
    ${damaged.length > 0 && html`<p role="alert">${t("Damaged files")} · ${damaged.join(", ")}</p>`}
    ${preview.differentSource && html`<p role="alert">${t("This backup is from another data folder. AI access will be disabled for all restored projects.")}</p>`}
    <p>${preview.learning ? t("This backup includes learning progress for restoration to a new folder.") : t("This backup contains no learning progress.")} ${t("Your current learning progress stays unchanged. Check AI access after restoring and set up the project assistant again.")}</p>
    <p>${t("Astwerk backs up the current state and then replaces it with the selected backup.")}</p>`, t("Restore data"), {
    danger: true, save: async () => {
      // Once the request has been sent, closing the dialog cannot cancel the restore.
      const dialog = $("#dialog"), buttons = $$("button", dialog), hold = (e) => e.preventDefault();
      dialog.addEventListener("cancel", hold);
      dialog.setAttribute("aria-busy", "true");
      for (const button of buttons) button.disabled = true;
      S.restoring = true;
      try { ({ previous } = await api("POST", endpoint + "/restore", { id, confirmation: preview.confirmation })); }
      finally {
        S.restoring = false;
        dialog.removeEventListener("cancel", hold);
        dialog.removeAttribute("aria-busy");
        for (const button of buttons) button.disabled = false;
      }
    },
  })) return;
  await sync();
  document.dispatchEvent(new Event("astwerk:connections"));
}

Object.assign(ACTIONS, {
  "backup-restore": guard(restore),
  "backup-location": guard(async el => {
    if (await ask(t("Backup location"), html`<label class="field"><span>${t("Absolute folder path")}</span><input id="backup-destination" required value="${el.dataset.path}"></label>
      <p class="hint">${t("Existing backups stay in the previous location.")}</p>`, t("Save"), {
      save: () => api("PUT", endpoint + "/location", { path: $("#backup-destination").value }),
    })) { await sync(); toast(t("Location changed")); }
  }),
  "backup-now": guard(async el => {
    el.disabled = true;
    try {
      const { damaged } = await api("POST", endpoint + "/create", {});
      await sync();
      if (damaged.length) toast(`${t("Damaged files")} · ${damaged.join(", ")}`, "error");
      else toast(t("Backup created"));
    } finally { el.disabled = false; }
  }),
});
