// Area switches live in Configuration. Filled areas stay visible, and the
// board menu goes straight to the content.
import { $, ACTIONS, S, api, areaHeld, go, guard, html, msg, reload, shows, t, tc } from "../core.js";

const BOARD = [["todo", msg("To-dos")], ["sources", msg("Sources")], ["documents", msg("Files")], ["temporary", msg("Temporary")], ["suggestions", msg("Suggestions")]];
const CONTROL = [["journal", msg("Journal")], ["review", msg("Project review")], ["work", msg("Work")]];

const row = (name, state, button) => html`<li><span><b>${name}</b><small>${state}</small></span>${button}</li>`;
function area([key, label]) {
  const name = t(label), on = shows(key);
  if (on && areaHeld(key)) return row(name, t("Has content, always visible"));
  return row(name, on ? t("Visible") : t("Hidden"), html`<button type="button" class="btn small" data-act="area-set" data-area="${key}" data-enabled="${!on}" aria-label="${on ? t("Hide {name}", { name }) : t("Show {name}", { name })}">${on ? t("Hide") : tc("area", "Show")}</button>`);
}
export const areaSettings = () => html`<details id="area-groups" data-project="${S.data.project.id}" data-revision="${S.data.project.rev}" data-generation="${S.data.generation}">
  <summary>${t("Areas")}</summary><p class="cc-small">${t("Show only what you need. An area with content stays visible, and hiding never deletes anything.")}</p>
  <div class="area-switches"><div><h4>${t("Whiteboard")}</h4><ul class="area-list">${BOARD.map(area)}</ul></div>
    <div><h4>${t("Control Center")}</h4><ul class="area-list">${CONTROL.map(area)}</ul></div></div></details>`;

const queues = new WeakMap();
const same = scope => S.data?.project.id === scope.id && String(S.data.generation) === scope.generation;
async function setArea(area, enabled, scope) {
  if (!same(scope)) throw new Error(t("The project has changed in the meantime. Check the current state and confirm again."));
  const result = await api("POST", `/api/projects/${scope.id}/review-request`, {
    action: "area", area, enabled, expected_revision: scope.rev,
  }, undefined, S.data.generation);
  // Only our own confirmed change advances the next queued operation.
  scope.rev = result.revision;
}

async function changeArea(button) {
  const root = button.closest("#area-groups");
  if (!root?.isConnected) return;
  const { project, revision, generation } = root.dataset;
  const scope = queues.get(root) ?? { id: Number(project), rev: Number(revision), generation };
  queues.set(root, scope);
  const { area, enabled } = button.dataset;
  const work = (scope.queue ?? Promise.resolve()).then(() => setArea(area, enabled === "true", scope));
  scope.queue = work;
  try { await work; }
  catch (error) {
    // All following switches depended on this one. Stop them and report once.
    if (scope.queue === work) throw error;
  } finally {
    if (scope.queue === work) {
      try { if (same(scope)) await reload(); }
      finally { if (scope.queue === work) queues.delete(root); }
    }
  }
}

export const reviewDescriptions = guard(async () => {
  const { project, generation } = S.data;
  await go("tree");
  if (S.data?.project.id === project.id && S.data.generation === generation) ACTIONS.area({ dataset: { section: "documents", filter: "missing" } });
});

Object.assign(ACTIONS, {
  "configure-areas": async () => {
    await go("control", "rules");
    const settings = $("#area-groups");
    if (settings) { settings.open = true; $("summary", settings).focus(); }
  },
  "area-set": changeArea,
});
