// Showing and hiding the areas of a project by hand: one dialog for the
// whiteboard and the control center. Hiding only takes an empty area away.
import { $, $$, ACTIONS, S, api, areaHeld, draw, html, msg, openDialog, reload, shows, t, tc } from "../core.js";

const BOARD = [["todo", msg("To-dos")], ["sources", msg("Sources")], ["documents", msg("Files")], ["temporary", msg("Temporary")], ["suggestions", msg("Suggestions")], ["skills", "Skills"]];
const CONTROL = [["journal", msg("Journal")], ["review", msg("Project review")], ["work", msg("Work")]];

const row = (name, state, button) => html`<li><span><b>${name}</b><small>${state}</small></span>${button}</li>`;
function area([key, label]) {
  const name = t(label), on = shows(key);
  if (on && areaHeld(key)) return row(name, t("Has content, always visible"));
  return row(name, on ? t("Visible") : t("Hidden"), html`<button type="button" class="btn small" data-act="area-set" data-area="${key}" data-enabled="${!on}" aria-label="${on ? t("Hide {name}", { name }) : t("Show {name}", { name })}">${on ? t("Hide") : tc("area", "Show")}</button>`);
}
const groups = () => html`<h3>${t("Whiteboard")}</h3><ul class="area-list">${BOARD.map(area)}${row(t("Scratchpad"), t("Opens as its own window"), html`<button type="button" class="btn small" data-act="area-scratchpad">${tc("area", "Open")}</button>`)}</ul>
  <h3>${t("Control Center")}</h3><ul class="area-list">${CONTROL.map(area)}</ul>`;

const dialogs = new WeakMap();
function current() {
  const { project: { id, rev }, generation } = S.data;
  return { id, rev, generation };
}
const same = scope => S.data?.project.id === scope.id && S.data.generation === scope.generation;
export async function openAreas() {
  const scope = current(), closed = openDialog(html`<h2>${t("Areas of this project")}</h2><p class="hint">${t("Show only what you need. An area with content stays visible, and hiding never deletes anything.")}</p>
    <div id="area-groups">${groups()}</div><div class="actions"><button class="btn primary" value="done">${tc("arrange", "Done")}</button></div>`);
  dialogs.set($("#area-groups"), scope);
  await closed;
  // The view behind the dialog may have replaced the button that opened it; the focus then goes to one that does the same.
  const { activeElement: active } = document;
  if (!active || active === document.body || active.closest("#dialog")) $$("[data-act=areas], [data-act=areas-manage]").find((el) => el.getClientRects().length)?.focus();
}
async function setArea(area, enabled, scope) {
  if (!same(scope)) throw new Error(t("The project has changed in the meantime. Check the current state and confirm again."));
  const result = await api("POST", `/api/projects/${scope.id}/review-request`, {
    action: "area", area, enabled, expected_revision: scope.rev,
  }, undefined, scope.generation);
  // Only our own confirmed change advances the next queued operation.
  scope.rev = result.revision;
}

async function changeArea(button) {
  const root = button.closest("#area-groups"), scope = dialogs.get(root);
  if (!scope) return;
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
      finally {
        if (scope.queue === work) {
          scope.queue = null;
          if (same(scope) && root.isConnected && dialogs.get(root) === scope) {
            scope.rev = S.data.project.rev;
            draw(root, groups());
          }
        }
      }
    }
  }
}

Object.assign(ACTIONS, {
  "areas-manage": openAreas,
  "area-scratchpad": () => { $("#dialog").close(); ACTIONS.scratchpad(); },
  "area-set": changeArea,
});
