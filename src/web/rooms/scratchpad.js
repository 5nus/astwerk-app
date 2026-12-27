// The scratchpad: one lasting page of loose notes for each project. What cannot
// be saved stays in the window.
import { $, ACTIONS, S, actions, api, guard, html, openDialog, scoped, stored, t } from "../core.js";
import { mountUnassigned } from "./assign.js";

const BULLET = "• ";

export async function openScratchpad() {
  const { id, created } = S.data.project, url = `/api/projects/${id}/scratchpad`, dialog = $("#dialog");
  if (dialog.open) return;
  // Earlier versions could keep the page in the browser only. Such a draft is still offered.
  const key = scoped(`astwerk:scratchpad:${id}:${created}`), draft = stored.get(key);
  let previous;
  const save = async () => {
    field.readOnly = true;
    try { if (field.value !== previous) await api("PUT", url, { body: field.value, previous }); } finally { field.readOnly = false; }
    if (draft !== null) localStorage.removeItem(key);
  };
  openDialog(html`<h2>${t("Scratchpad")}</h2><textarea id="scratch-body" aria-label="${t("Loose notes")}" placeholder="${t("An idea, a thought …")}" maxlength="100000" readonly></textarea><p id="scratch-status" role="status" hidden></p>
    <details id="scratch-previous" hidden><summary>${t("Version saved on the board")}</summary><pre></pre></details><div class="scratch-tasks" hidden></div>${actions(t("Save"), { disabled: true })}`, false, save);
  const form = $("form", dialog), field = $("#scratch-body", form), confirm = $("[value=go]", form);
  const tell = (message, error = false) => Object.assign($("#scratch-status", form), { textContent: message, className: error ? "error" : "", hidden: false });
  mountUnassigned($(".scratch-tasks", form));
  field.onkeydown = (e) => {
    if (e.key !== "Enter" || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || field.readOnly) return;
    e.preventDefault();
    if (e.shiftKey) field.setRangeText(`\n${BULLET}`, field.selectionStart, field.selectionEnd, "end");
    else confirm.click();
  };
  try { ({ body: previous } = await api("GET", url)); } catch ({ message }) { return tell(message, true); }
  if (!dialog.open || !form.isConnected) return;
  if (draft !== null && draft !== previous) {
    tell(t("A draft from this browser is open. Saving moves it to the board."));
    $("#scratch-previous", form).hidden = !previous;
    $("#scratch-previous pre", form).textContent = previous;
  }
  field.value = draft ?? (previous || BULLET);
  field.readOnly = confirm.disabled = false;
  field.focus();
}
ACTIONS.scratchpad = guard(openScratchpad);
