// What can be done with an entry from anywhere: its menu, moving, downloading, deleting.
import { $, ACTIONS, S, actions, api, deletionBasis, downloadFile, fileUrl, guard, html, hueOf, icon, isPinned, isTopic, item, openDialog, pathOf, popMenu, reload, remove, splitView, subtree, t, toast, topicPaths } from "../core.js";
import { part } from "../parts.js";
import { flush } from "./drafts.js";
import { choice, mayRemove, narrow } from "./links.js";

/** Asks for a topic; resolves with its id, null for the project level, or undefined if cancelled. */
export async function pickTopic(title, current, exclude = null) {
  const { project: { id: project, rev }, generation } = S.data;
  const branch = new Set(exclude ? [exclude, ...subtree(exclude).map(({ id }) => id)] : []);
  const closed = openDialog(html`<h2>${title}</h2><input id="pick-filter" type="search" placeholder="${t("Search topics …")}" autocomplete="off">
    <div class="pick-list" id="pick-list" role="listbox">${choice({ name: "pick", value: "", title: t("Project level"), line: S.data.project.name, checked: current === null })}
      ${topicPaths().filter(({ id }) => !branch.has(id)).map(({ id, path }) => choice({ name: "pick", value: id, title: html`${icon("folder", 14)} ${item(id).title}`, line: `#${id} · ${pathOf(item(id).parent) || t("Main topic")}`, hue: hueOf(id), find: `#${id} ${path}`, checked: id === current }))}</div><p role="status" id="pick-empty" hidden>${t("No matching entries.")}</p>${actions(t("Move here"))}`);
  narrow();
  const chosen = await closed === "go" && $("#dialog [name=pick]:checked:not(:disabled)");
  if (chosen && (project !== S.data?.project.id || rev !== S.data.project.rev || generation !== S.data.generation))
    throw new Error(t("The project has changed in the meantime. Check the current state and confirm again."));
  return chosen ? Number(chosen.value) || null : undefined;
}
export const moveItem = guard(async (id) => {
  const { project: { id: project, rev }, generation } = S.data;
  const { title, parent } = item(id), target = await pickTopic(t("Move “{title}”", { title }), parent, isTopic(item(id)) ? id : null);
  if (target === undefined || target === parent) return;
  try { await api("PUT", `/api/projects/${project}/place`, { ids: [id], parent: target, expected_revision: rev }, undefined, generation); }
  finally { await reload(); }
  if (project !== S.data?.project.id || generation !== S.data.generation) return;
  toast(t("Moved to “{title}”", { title: item(target)?.title ?? S.data.project.name }));
});

export async function itemMenu(anchor, which) {
  const basis = deletionBasis(which);
  const [sources, present] = await Promise.all([part("sources"), part("present")]), i = item(which), { id, kind, file } = i, open = S.open === id;
  const entry = (label, icon, act, offered = true, danger = false) => offered && { label, icon, act, data: { id, ...(danger && basis) }, danger };
  popMenu(anchor, [
    entry(t("Open"), "edit", "open", !open), entry(open ? t("Keep alongside") : t("Open alongside"), "columns", "open-beside", !isTopic(i) && splitView.matches),
    entry(isPinned(id) ? t("Unpin") : t("Pin"), "pin", "pin"), entry(t("Links …"), "source", "manage-links"), entry(t("Fields…"), "panel", "fields"),
    entry(t("Save as template…"), "copy", "template-save-document", kind === "document"),
    // A file can be cited once it has its data; sources offer this in the sheet itself.
    entry(t("Source details…"), "document", "src-edit", !!file && !sources.hasSourcePanel(i)),
    entry(t("Version history"), "back", "versions"), entry(t("Assign topics…"), "topic", "task-topics", kind === "task"), entry(t("Move …"), "move", "item-move"),
    entry(t("Present slides"), "expand", "present", present.canShow(i)), entry(t("Print or save as PDF"), "document", "print-text", present.canPrint(i)),
    entry(t("Merge with …"), "tree", "item-merge"), entry(t("Show in another project…"), "external", "item-include", S.projects.length > 1 && !["task", "topic"].includes(kind)),
    entry(t("Download file"), "download", "item-download", !!file), "-", entry(t("Delete"), "trash", "item-delete", true, true),
  ].filter(Boolean));
}

Object.assign(ACTIONS, {
  "ed-menu": (el) => itemMenu(el, S.open), "item-menu": (el) => itemMenu(el, el.dataset.id), "item-move": ({ dataset: { id } }) => moveItem(Number(id)),
  "item-download": ({ dataset: { id } }) => { const i = item(id); downloadFile(fileUrl(i), i.fileName ?? ""); },
  "item-delete": guard(async ({ dataset }) => {
    const id = Number(dataset.id), basis = dataset.project ? dataset : deletionBasis(id);
    if (!await mayRemove(id)) return;
    await flush();
    return remove(id, basis);
  }),
});
