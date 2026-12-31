// Local installation and connection checks stay separate from the model and the settings draft.
import { $, account, allProjects, api, connectionsAvailable, draw, hashFor, html, icon, projectLabel, t, tn } from "../core.js";

export const checksPanel = () => !account && html`<div class="assistant-checks" data-section="assistant-checks"></div>`;

function appWarning({ id, name, state, through, pluginCopy, installed, preparing }) {
  if (through || preparing) return []; // one shared entry, or a status still being determined
  const message = state === "anderer-stand" ? t("The entry for {app} does not match this Astwerk.", { app: name })
    : state === "unlesbar" ? t("Astwerk cannot read the settings of {app}.", { app: name })
    : state === "verschoben" ? t("Astwerk has moved. No longer connected: {apps}", { apps: name })
    : state === "wartet" && installed && pluginCopy === "stale" && t("ChatGPT has an older copy of the plugin");
  return message ? html`<div class="data-row check-app"><span>${message}</span>
    <button class="link" type="button" data-check-app="${id}">${t("Show {app}", { app: name })}${icon("chevron", 14)}</button></div>` : [];
}

function restoreSkill(skill) {
  if (skill === "board-ideas") return t("Restore this skill or turn off ideas to continue checking for problems.");
  if (skill === "board-decisions") return t("Restore this skill so the assistant can compare conflicting decisions.");
  if (skill === "board-calendar") return t("Restore this skill so the assistant can check invalid dates.");
  return t("Restore the bundled skill so the assistant can check project changes again.");
}

function finding(issue, project) {
  const { code, skill, tool, view, count, reference } = issue;
  switch (code) {
    case "tool-input":
      return [t("Astwerk rejected the last {count} requests to “{tool}” in “{project}” (400).", { count, tool, project }),
        t("Ask the AI to compare its inputs with the current tool description before retrying.")];
    case "tool-errors":
      return [t("The last {count} calls to “{tool}” in “{project}” returned server errors.", { count, tool, project }),
        t("Check the technical activity log in the project configuration before retrying.")];
    case "tool-conflicts":
      return [t("The last {count} calls to “{tool}” in “{project}” returned conflicts (409).", { count, tool, project }),
        t("Ask the AI to read the current state and compare it with the intended change before retrying.")];
    case "skills-off":
      return [t("Skill delivery is off."),
        t("AI apps receive no skills from this server. If this was unintentional, restart it without ASTWERK_SKILL=off.")];
    case "assistant-skill-invalid":
      return [t("The project assistant cannot load “{skill}”.", { skill }), restoreSkill(skill)];
    case "skill-missing":
    case "skill-invalid":
      return [code === "skill-missing" ? t("The skill “{skill}” is missing.", { skill }) : t("The skill “{skill}” is invalid.", { skill }),
        t("AI apps may fail to connect. Restore the skills that came with this version of Astwerk.")];
    case "skill-reload":
      return [t("The installed copy of “{skill}” differs from the one in use.", { skill }),
        t("Astwerk will check the installed copy automatically on the next request.")];
    case "unknown-skill":
      return [t("“{skill}” refers to “{reference}”, which is not a built-in skill in this version.", { skill, reference }),
        t("Check the skill name and whether the instructions belong to this version of Astwerk.")];
    case "unknown-tool":
    case "unknown-view":
      return [code === "unknown-tool"
        ? t("“{skill}” refers to the unavailable tool “{tool}”.", { skill, tool })
        : t("“{skill}” names the view “{view}”, which “{tool}” does not offer.", { skill, tool, view }),
      t("Calls following this instruction can fail. Check that the skill and Astwerk are from the same release.")];
  }
}

function reports(issues) {
  const projects = new Map(allProjects().filter(p => !p.archived && p.aiAccess !== "none").map(p => [p.id, projectLabel(p)]));
  return issues.flatMap(issue => {
    const name = projects.get(issue.project);
    if (issue.project != null && !name) return [];
    const result = finding(issue, name);
    if (!result) return [];
    const [title, hint] = result;
    return html`<div class="data-row check-finding"><span><b>${title}</b><small>${hint}</small></span>
      ${name && html`<a class="link" href="${hashFor("control", "rules", issue.project)}">${t("Project configuration")}${icon("chevron", 14)}</a>`}</div>`;
  });
}

// The connections page can redraw while a check is in flight. Its snapshot
// remains the single source of app state, including changes in another window.
const panels = new WeakMap();
export function updateAssistantChecks(view, apps, failed, refresh) {
  const panel = $("[data-section=assistant-checks]", view);
  if (!panel) return;
  const state = panels.get(panel) ?? {};
  if (state.apps !== apps) state.stale = false;
  Object.assign(state, { apps, failed, refresh });
  panels.set(panel, state);
  state.show?.();
}

export function mountAssistantChecks(section) {
  const panel = $("[data-section=assistant-checks]", section);
  if (!panel) return;
  const state = panels.get(panel);
  let generation = 0, issues, previous = 0;
  function show() {
    const busy = issues === undefined || connectionsAvailable && !state.apps && !state.failed;
    const rows = reports(issues ?? []), warnings = state.failed ? [] : (state.apps ?? []).flatMap(appWarning);
    const total = rows.length + warnings.length, incomplete = issues === null || state.failed || !!state.stale;
    const status = busy ? t("Loading …") : issues === null ? t("The local check could not run.")
      : state.failed ? t("Connections unavailable")
      : state.stale ? t("The app configurations could not be refreshed. Their previous status is shown.")
      : !total && t("No issues found in this check.");
    draw(panel, html`<details class="manual">
      <summary><b>${t("AI tools and skills")}</b> <span data-count>${total > 0 && tn(total, "One finding", "{n} findings")}</span></summary>
      <div class="check-results data-rows" role="status" ${busy && html`aria-busy="true"`}>${rows}${warnings}${status && html`<p class="set-note">${status}</p>`}</div>
      <div class="row-btns"><button class="btn small" type="button" data-recheck ${busy && "disabled"}>${icon("refresh", 14)}${t("Check again")}</button>
        <p class="set-note">${t("Astwerk checks built-in skills locally without a model or entry text. For each project with the assistant enabled, it also checks up to 100 events from the past 24 hours for repeated MCP errors.")}</p></div>
    </details>`);
    if (total > previous || incomplete && !previous) $("details", panel).open = true;
    previous = total || Number(incomplete);
  }
  async function check(manual = false) {
    if (!panel.isConnected) return;
    const ticket = ++generation;
    // Saving may revoke access. Clear findings immediately, including when a previous reply is late.
    issues = undefined;
    show();
    const [answer, refreshed] = await Promise.all([
      api("GET", "/api/assistant/checks").catch(() => null),
      manual && connectionsAvailable ? state.refresh().catch(() => false) : undefined,
    ]);
    if (ticket !== generation || !panel.isConnected) return;
    issues = Array.isArray(answer?.issues) ? answer.issues : null;
    if (refreshed === false) state.stale = true;
    show();
  }
  state.show = show;
  panel.onclick = ({ target }) => {
    if (target.closest("[data-recheck]")) return check(true);
    const link = target.closest("[data-check-app]");
    if (!link) return;
    const card = $(`[data-app-card="${CSS.escape(link.dataset.checkApp)}"]`, section.parentElement);
    if (!card) return;
    card.tabIndex = -1;
    card.focus({ preventScroll: true });
    card.scrollIntoView({ block: "center" });
  };
  check();
  return () => check();
}
