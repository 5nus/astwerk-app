// The sidebar: the projects in the order and the folders the person gave them,
// the pinned entries of the open project, and the pages of the app. The order
// is stored with the projects, so every window and every AI app shares it.
import { $, $$, ACTIONS, FOLDER, S, projectLabel, api, ask, draw, guard, html, hueOf, icon, integrations, item, kindIcon, msg, pinned, popMenu, projectSign, setProjects, t, tc } from "../core.js";
import { archiveProject, trashProject } from "../parts.js";

// Stored key, label and OKLCH hue. Lightness follows the current theme.
const COLORS = [
  ["violet", msg("Violet"), 294], ["blue", msg("Blue"), 244], ["teal", msg("Teal"), 185],
  ["green", msg("Green"), 132], ["amber", msg("Amber"), 80], ["rose", msg("Rose"), 354],
];

/** Keys "p-<project>" and "f-…": `root` in order, folders as { key, name, color, open, children }. */
let layout = { root: [], folders: [] }, revision = 0;
// Saves run one after another. After a failed one those built on it are dropped.
let queue = Promise.resolve(), pending = 0, round = 0;

const keyOf = (id) => `p-${id}`;
const folderOf = (key) => layout.folders.find((folder) => folder.key === key);
const parentOf = (key) => layout.folders.find(({ children }) => children.includes(key))?.key ?? "";
const listOf = (parent) => folderOf(parent)?.children ?? layout.root;
const projectOf = (id) => S.projects.find((project) => project.id === Number(id));

const adopt = (saved) => { layout = { root: saved.root, folders: saved.folders }; revision = saved.revision; };
/** Reads the order; with the revision a window has heard of, only if it is another one. */
export async function loadSidebar(heard) {
  if (heard !== undefined && (heard === revision || pending)) return;
  const [saved, projects, trash] = await Promise.all([api("GET", "/api/workspace/layout"), ...(heard === undefined ? [] : [api("GET", "/api/projects"), api("GET", "/api/trash")])]);
  if (pending || saved.revision < revision) return;
  if (projects) { setProjects(projects); S.trash = trash; }
  adopt(saved);
  if (projects) renderSide();
}
const focusRow = key => $(`#side [data-row="${key}"] .proj`)?.focus({ preventScroll: true });
function save(focus, draft) {
  if (!draft) {
    renderSide();
    if (focus) focusRow(focus);
  }
  const next = draft ?? structuredClone(layout), mine = round;
  pending++;
  queue = queue.catch(() => {}).then(async () => {
    if (mine !== round) return;
    try {
      const saved = await api("PUT", "/api/workspace/layout", { ...next, expected_revision: revision });
      if (draft) { adopt(saved); renderSide(); }
      else revision = saved.revision;
    } catch (error) {
      round++;
      adopt(await api("GET", "/api/workspace/layout"));
      renderSide();
      throw error;
    }
  }).finally(() => { pending--; });
  return queue;
}
// While a dialog is open, keep its changes separate from the visible layout.
// On retry, apply only the requested fields to the latest revision.
async function submitLayout(change) {
  await queue.catch(() => {});
  const draft = structuredClone(layout);
  change(draft);
  await save(null, draft);
}

/** Forgets what is gone for good and places what is new. Archived and deleted projects keep their place, so that they return to it. */
function settle() {
  const known = new Set([...S.projects, ...S.archive, ...S.trash].map(({ id }) => keyOf(id)).concat(layout.folders.map(({ key }) => key)));
  layout.root = layout.root.filter((key) => known.has(key));
  for (const folder of layout.folders) folder.children = folder.children.filter((key) => known.has(key));
  const placed = new Set([...layout.root, ...layout.folders.flatMap(({ children }) => children)]);
  layout.root.push(...S.projects.map(({ id }) => keyOf(id)).filter((key) => !placed.has(key)));
}

function projectRow(project, parent) {
  const { id } = project, name = projectLabel(project);
  const current = S.data?.project.id === id;
  const action = (act, label, title, sign, more = "") => html`<button type="button" class="project-action${more}" data-act="${act}" data-id="${id}" title="${title}" aria-label="${label}">${icon(sign, 13)}</button>`;
  return html`<div class="project-row ol-row folder${current && " sel"}" data-row="${keyOf(id)}" data-key="${keyOf(id)}" data-parent="${parent}">
    <button type="button" class="proj ol-main" draggable="true" data-act="project" data-id="${id}" ${current && html`aria-current="page"`} title="${name}">${projectSign(id)}<span class="ol-name">${name}</span></button>
    ${action("project-move", t("Organize “{name}”", { name }), t("Organize and archive"), "move")}
    ${action("trash-project", t("Move “{name}” to the trash", { name }), t("Move to trash"), "trash", " project-trash")}</div>`;
}
function folderRow({ key, name, color, open, children }) {
  const inside = children.map((child) => projectOf(child.slice(2))).filter(Boolean), current = inside.some(({ id }) => id === S.data?.project.id);
  return html`<section class="project-folder" data-key="folder-${key}" data-color="${color}" style="--folder-hue:${folderHue(color)}">
    <div class="project-row folder-row ol-row folder${open && " open"}${current && !open && " sel"}" data-row="${key}" data-parent="">
      <button type="button" class="proj ol-main" draggable="true" data-act="toggle-project-folder" data-id="${key}" aria-expanded="${!!open}" aria-controls="${key}-contents" title="${name}">${FOLDER}<span class="ol-name">${name}</span><span class="ol-chev">${icon("chevron", 14)}</span></button>
      <button type="button" class="project-action" data-act="project-folder-menu" data-id="${key}" title="${t("Folder actions")}" aria-label="${t("Actions for “{name}”", { name })}">${icon("more", 15)}</button></div>
    <div class="project-children" id="${key}-contents" ${!open && "hidden"}>${inside.map((project) => projectRow(project, key))}</div></section>`;
}
function pins() {
  const list = pinned();
  return list.length > 0 && html`<section class="pins" aria-label="${t("Pinned")}"><div class="side-h"><h2>${t("Pinned")}</h2></div>
    <ul>${list.map((entry) => html`<li style="--h:${hueOf(entry.id)}"><button type="button" class="nav pin-open${S.open === entry.id && " on"}" data-act="pin-open" data-id="${entry.id}" title="${entry.title}"><span class="kicon k-${entry.kind}">${icon(kindIcon(entry), 13)}</span><span>${entry.title}</span></button>
      <button type="button" class="btn icon-only ghost pin-off" data-act="pin" data-id="${entry.id}" title="${t("Unpin")}" aria-label="${t("Unpin “{name}”", { name: entry.title })}">${icon("x", 13)}</button></li>`)}</ul></section>`;
}
export function renderSide() {
  settle();
  const tool = (act, label, sign, title = label, size = 15) => html`<button type="button" class="btn icon-only ghost" data-act="${act}" title="${title}" aria-label="${label}">${icon(sign, size)}</button>`;
  const page = (name, sign, label, within) => html`<button type="button" class="nav${(S.view === name || within) && " on"}" data-act="page" data-page="${name}" ${S.view === name && html`aria-current="page"`}>${icon(sign, 17)}<span>${label}</span></button>`;
  const row = (key) => { const folder = folderOf(key), project = !folder && projectOf(key.slice(2)); return folder ? folderRow(folder) : project && projectRow(project, ""); };
  draw($("#side"), html`<div class="brand"><img src="/astwerk.svg" alt=""><span>Astwerk</span>${tool("fold-side", t("Hide sidebar"), "side", t("Hide sidebar (S)"), 17)}</div>
    <div class="side-h"><h2>${t("Projects")}</h2><span class="side-tools">${tool("new-project-folder", t("New folder"), "folderPlus")}${tool("new-project", t("New project"), "plus")}</span></div>
    <nav class="projects" aria-label="${t("Projects")}">${layout.root.map(row)}<div class="project-drop-root" data-drop-root aria-hidden="true"></div></nav>
    ${pins()}
    <div class="side-foot"><button type="button" class="nav" data-act="help" title="${t("Help (?)")}">${icon("question", 17)}<span>${t("Help")}</span></button>
      ${page("archive", "archive", t("Archive"), S.data?.project.archived)}${page("trash", "trash", t("Trash"))}${integrations && page("integrations", "plug", t("Your AI"))}${page("settings", "settings", t("Settings"))}</div>`);
}

// ── Ordering ────────────────────────────────────────────────

function place(order, key, parent, reference, after = false) {
  const into = order.folders.find(f => f.key === parent);
  if (parent && !into) throw new Error(t("This folder no longer exists."));
  const source = order.folders.find(f => f.children.includes(key))?.children ?? order.root, at = source.indexOf(key);
  if (at < 0) throw new Error(t("Project not found"));
  source.splice(at, 1);
  const target = into?.children ?? order.root;
  target.splice(reference ? target.indexOf(reference) + Number(after) : target.length, 0, key);
  if (into) into.open = true;
}
function move(key, parent, reference, after) {
  place(layout, key, parent, reference, after);
  return save(key);
}
/** The neighbours somebody sees: hidden projects keep their places but are stepped over. */
const visible = (key) => listOf(parentOf(key)).filter((each) => folderOf(each) || projectOf(each.slice(2)));
function step(key, by) {
  const rows = visible(key), reference = rows[rows.indexOf(key) + by];
  return reference && move(key, parentOf(key), reference, by > 0);
}
function steps(key) {
  const rows = visible(key), at = rows.indexOf(key), data = { row: key };
  return [at > 0 && { label: t("Move up"), icon: "up", act: "project-up", data }, at >= 0 && at < rows.length - 1 && { label: t("Move down"), icon: "down", act: "project-down", data }].filter(Boolean);
}

function folderHue(color) {
  const named = COLORS.find(([key]) => key === color);
  return Number(named?.[2] ?? /^hue-(\d{1,3}\.\d{2})$/.exec(color)?.[1] ?? COLORS[0][2]) % 360;
}

function freshColor() {
  const used = new Set(layout.folders.map(({ color }) => color));
  const available = COLORS.find(([color]) => !used.has(color));
  if (available) return available[0];
  // Split the widest gap between existing hues, including the gap across 0°.
  const hues = [...used].map(folderHue).sort((a, b) => a - b);
  let widest = 0, middle = 0;
  for (const [i, hue] of hues.entries()) {
    const gap = (hues[i + 1] ?? hues[0] + 360) - hue;
    if (gap > widest) {
      widest = gap;
      middle = hue + gap / 2;
    }
  }
  return `hue-${(middle % 360).toFixed(2)}`;
}

async function editFolder(folder) {
  const colors = folder && html`<label class="field"><span>${t("Color")}</span><select id="project-folder-color">${!COLORS.some(([color]) => color === folder.color) && html`<option value="" selected>${t("Current hue")}</option>`}
    ${COLORS.map(([color, label]) => html`<option value="${color}" ${color === folder.color && "selected"}>${t(label)}</option>`)}</select></label>`;
  const key = folder?.key ?? `f-${crypto.getRandomValues(new Uint32Array(2)).join("-")}`;
  const submit = () => submitLayout(draft => {
    const name = $("#project-folder-name").value.trim(), current = draft.folders.find(f => f.key === key);
    if (current) {
      if (name !== folder?.name) current.name = name;
      const color = $("#project-folder-color")?.value;
      if (color && color !== folder?.color) current.color = color;
    } else {
      if (folder) throw new Error(t("This folder no longer exists."));
      draft.folders.push({ name, color: freshColor(), key, open: true, children: [] });
      draft.root.push(key);
    }
  });
  if (await ask(folder ? t("Edit folder") : t("New folder"), html`<label class="field"><span>${t("Name")}</span><input id="project-folder-name" value="${folder?.name}" required maxlength="200" pattern=".*\\S.*" autocomplete="off"></label>${colors}`, folder ? t("Save") : t("Create"), { save: submit })) focusRow(key);
}
async function chooseFolder({ id, name }) {
  const key = keyOf(id), current = parentOf(key);
  const submit = () => {
    const target = $("#project-destination").value;
    if (target === parentOf(key)) return;
    return submitLayout(draft => place(draft, key, target));
  };
  if (await ask(t("Move “{name}”", { name }), html`<label class="field"><span>${t("Folders")}</span><select id="project-destination"><option value="">${t("Project level")}</option>
    ${layout.folders.map((folder) => html`<option value="${folder.key}" ${folder.key === current && "selected"}>${folder.name}</option>`)}</select></label>`, t("Move"), { save: submit })) focusRow(key);
}
function toggle(folder, open = !folder.open) {
  folder.open = open;
  return save(folder.key);
}

Object.assign(ACTIONS, {
  "new-project-folder": guard(() => editFolder()),
  "edit-project-folder": guard((el) => editFolder(folderOf(el.dataset.id))),
  "toggle-project-folder": guard((el) => toggle(folderOf(el.dataset.id))),
  "project-folder-menu": (el) => popMenu(el, [...steps(el.dataset.id), { label: t("Change name and color"), icon: "edit", act: "edit-project-folder", data: { id: el.dataset.id } },
    { label: t("Dissolve folder"), icon: "x", act: "dissolve-project-folder", data: { id: el.dataset.id } }]),
  "dissolve-project-folder": guard(async (el) => {
    const folder = folderOf(el.dataset.id);
    layout.root.splice(layout.root.indexOf(folder.key), 1, ...folder.children);
    layout.folders.splice(layout.folders.indexOf(folder), 1);
    await save(folder.children.find((key) => projectOf(key.slice(2))));
    if (!$("#side").contains(document.activeElement)) $('[data-act="new-project-folder"]').focus();
  }),
  "project-move": (el) => popMenu(el, [...steps(keyOf(el.dataset.id)), { label: t("Move to folder…"), icon: "move", act: "project-choose-folder", data: { id: el.dataset.id } }, "-",
    { label: tc("feature", "Archive"), icon: "archive", act: "project-archive", data: { id: el.dataset.id } }]),
  "project-up": guard((el) => step(el.dataset.row, -1)),
  "project-down": guard((el) => step(el.dataset.row, 1)),
  "project-choose-folder": guard((el) => chooseFolder(projectOf(el.dataset.id))),
  "project-archive": guard((el) => {
    const project = S.data?.project.id === Number(el.dataset.id) ? S.data.project : projectOf(el.dataset.id);
    return project && archiveProject(project);
  }),
  "trash-project": guard((el) => {
    const project = el.dataset.id ? projectOf(el.dataset.id) : S.data?.project;
    return project && trashProject(project, project.items ?? S.data?.items.length ?? 0);
  }),
  "pin-open": (el) => { const entry = item(el.dataset.id); if (entry) ACTIONS.open(el); },
});

// ── Dragging and keys ───────────────────────────────────────

export function mountSidebar() {
  const side = $("#side");
  let dragged = null, marked = null;
  const unmark = () => { if (marked) delete marked.dataset.projectDrop; marked = null; };
  const finish = () => { unmark(); side.classList.remove("project-dragging"); dragged = null; };
  /** Where the dragged row would go: { parent, reference, row, position }. */
  function destination({ target, clientY }) {
    const end = target.closest("[data-drop-root], .side-h"), row = target.closest("[data-row]");
    if (end) return { parent: "", row: end.matches("[data-drop-root]") ? end : $(".side-h", side), position: "inside" };
    if (!row || row.dataset.row === dragged || (folderOf(dragged) && row.dataset.parent)) return null;
    if (folderOf(row.dataset.row) && !folderOf(dragged)) return { parent: row.dataset.row, row, position: "inside" };
    const { top, height } = row.getBoundingClientRect();
    return { parent: row.dataset.parent, reference: row.dataset.row, row, position: clientY < top + height / 2 ? "before" : "after" };
  }
  side.addEventListener("dragstart", (e) => {
    const row = e.target.closest("[data-row]");
    if (!row) return;
    dragged = row.dataset.row;
    e.dataTransfer.setData("text/plain", dragged);
    e.dataTransfer.effectAllowed = "move";
    side.classList.add("project-dragging");
  });
  const over = (e) => {
    if (!dragged) return;
    unmark();
    const target = destination(e);
    if (!target) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    marked = target.row;
    marked.dataset.projectDrop = target.position;
  };
  side.addEventListener("dragenter", over);
  side.addEventListener("dragover", over);
  side.addEventListener("dragleave", (e) => { if (!side.contains(e.relatedTarget)) unmark(); });
  side.addEventListener("drop", guard((e) => {
    const key = dragged, target = key && destination(e);
    finish();
    if (!target) return;
    e.preventDefault();
    return move(key, target.parent, target.reference, target.position === "after");
  }));
  document.addEventListener("dragend", finish);
  side.addEventListener("keydown", (e) => {
    if (!e.target.matches(".proj") || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const folder = folderOf(e.target.dataset.id), along = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (folder && ["ArrowRight", "ArrowLeft"].includes(e.key)) guard(toggle)(folder, e.key === "ArrowRight");
    else if (along) {
      const rows = $$(".proj", side).filter((button) => !button.closest("[hidden]"));
      rows[rows.indexOf(e.target) + along]?.focus();
    } else return;
    e.preventDefault();
  });
}
