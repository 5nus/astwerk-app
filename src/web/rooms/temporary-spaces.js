// The choice belongs to this tab. Changing it must never change where a
// second window puts its next drop. Only the ID survives a reload.
import { $, ACTIONS, S, api, ask, go, guard, html, icon, item, popMenu, publicView, reload, render, scoped, t, toast, topicPaths, trail } from "../core.js";

const key = () => S.data && scoped(`astwerk:temporary:${S.data.generation}:${S.data.project.id}`);
const choices = new Map(), spaces = () => S.temporary?.workspaces ?? [];
export const spaceFor = id => spaces().find(space => space.id === id);
export function selectedSpace() {
  const name = key();
  if (!choices.has(name)) {
    try { choices.set(name, sessionStorage.getItem(name)); } catch { choices.set(name, null); }
  }
  return spaceFor(choices.get(name));
}
export function selectSpace(id) {
  choices.set(key(), id);
  try { sessionStorage.setItem(key(), id ?? ""); } catch { /* In memory only. */ }
}

function options(id, counts = null) {
  const option = (value, label) => html`<option value="${value}" ${value === id && "selected"}>${label}${counts && ` (${counts.get(value) ?? 0})`}</option>`;
  return html`${option(null, t("Shared inbox"))}${spaces().map(space => option(space.id, space.name))}`;
}
export const spaceField = id => spaces().length > 0 && html`<label class="field"><span>${t("Temporary workspace")}</span><select id="tp-workspace">${options(id ?? null)}</select></label>`;
export const chosenSpace = () => $("#tp-workspace")?.value || null;

export function spaceBar(list) {
  if (publicView) return "";
  const current = selectedSpace(), counts = new Map();
  for (const { workspace } of S.temporary.items) counts.set(workspace, (counts.get(workspace) ?? 0) + 1);
  const title = current && (item(current.topic)?.kind === "topic" ? trail(current.topic).map(entry => entry.title).join(" › ") : t("Choose a new branch"));
  const button = (act, label, sign, text = false) => html`<button type="button" class="btn" data-act="${act}" aria-label="${label}" title="${label}">${icon(sign, 16)}${text && html`<span>${label}</span>`}</button>`;
  return html`<div class="temp-spaces">
    <select id="tp-current" aria-label="${t("Temporary workspace")}">${options(current?.id ?? null, counts)}</select>
    ${current && html`<span class="temp-branch" title="${title}">${icon("topic", 15)}<span>${title}</span></span>
      ${button("temp-space-edit", t("Edit workspace"), "edit")}${!list.length && button("temp-space-delete", t("Delete empty workspace"), "trash")}`}
    ${button("temp-space-new", t("New workspace"), "plus", true)}</div>`;
}
globalThis.document?.addEventListener("change", ({ target }) => {
  if (target.id !== "tp-current") return;
  selectSpace(target.value || null);
  S.temporary = { ...S.temporary };
  render();
});

async function show(id) {
  const before = key();
  selectSpace(id);
  if (S.view !== "tree") await go("tree");
  else await reload();
  if (before === key() && S.view === "tree" && spaceFor(id) && $("#stage")?.dataset.room !== "temp") ACTIONS.zone({ dataset: { key: "temp" } });
}

function updater() {
  const before = key(), url = `/api/projects/${S.data.project.id}/temporary/spaces`, expected_revision = S.temporary.revision;
  return async fields => {
    if (before !== key()) throw new Error(t("The project has changed in the meantime. Check the current state and confirm again."));
    try {
      const result = await api("POST", url, { ...fields, expected_revision });
      if (before === key()) return result.workspace;
    } catch (error) {
      if (error.status === 409 || error.status === 404) await reload();
      throw error;
    }
  };
}
async function edit(current, branch = S.focus) {
  const topics = topicPaths(), topic = current?.topic ?? branch;
  if (!topics.length) {
    if (await ask(t("New workspace"), html`<p>${t("Each workspace needs a branch. Create a topic first.")}</p>`, t("New topic"))) await ACTIONS["new-topic"]({ dataset: {} });
    return;
  }
  let created;
  const update = updater(), save = async () => {
    created = await update({ op: current ? "edit_workspace" : "create_workspace", workspace: current?.id, name: $("#tp-name").value, topic: Number($("#tp-topic").value) });
  };
  if (await ask(current ? t("Edit workspace") : t("New workspace"), html`
    <label class="field"><span>${t("Name")}</span><input id="tp-name" required autocomplete="off" maxlength="200" value="${current?.name}" autofocus></label>
    <label class="field"><span>${t("Branch")}</span><select id="tp-topic" required><option value="">${t("Choose a branch")}</option>${topics.map(({ id, path }) => html`<option value="${id}" ${id === topic && "selected"}>${path}</option>`)}</select></label>
    <p class="hint">${t("When you keep an entry, this branch will be selected. Temporary entries still expire individually.")}</p>`,
    current ? t("Save") : t("Create"), { save }) && created) await show(created);
}
async function remove() {
  const current = selectedSpace(), update = updater();
  if (!current) return;
  if (!await ask(t("Delete empty workspace"), html`<p>${t("Delete “{name}”? The branch stays in the project.", current)}</p>`, t("Delete"),
    { danger: true, save: () => update({ op: "delete_workspace", workspace: current.id }) })) return;
  selectSpace(null);
  await reload();
  toast(t("Deleted"));
}
Object.assign(ACTIONS, {
  "temp-space-new": guard(el => edit(null, Number(el.dataset.id) || S.focus)),
  "temp-space-edit": guard(() => edit(selectedSpace())),
  "temp-space-delete": guard(remove),
  "temp-space-show": guard(el => show(el.dataset.workspace)),
  "temp-space-topic": guard(el => {
    const id = Number(el.dataset.id), targets = spaces().filter(space => space.topic === id);
    if (!targets.length) return edit(null, id);
    if (targets.length === 1) return show(targets[0].id);
    popMenu(el, [...targets.map(space => ({ label: space.name, icon: "clock", act: "temp-space-show", data: { workspace: space.id } })),
      "-", { label: t("New workspace"), icon: "plus", act: "temp-space-new", data: { id } }]);
  }),
});
