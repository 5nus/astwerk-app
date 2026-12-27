// Help: what the kinds of entries are for, what to say to a connected AI, the
// keys, the way back to the first steps, and what helps when something fails.
import { $, ACTIONS, account, api, connectionsAvailable, formatNumber, guard, html, icon, kindLabel, language, msg, openDialog, problems, publicView, t, tc } from "../core.js";
import { installable, openInstall } from "./install.js";

const KINDS = [["topic", msg("an area that holds entries together")], ["note", msg("Ideas, meeting notes and answers")], ["document", msg("A longer piece of writing")], ["source", msg("Website, article or file")],
  ["task", msg("is in the to-do list")], ["decision", msg("What applies and why")], ["question", msg("still open")]];
const KEYS = () => [["?", t("This help page")], ["N", t("new entry")], [t("Ctrl K"), tc("feature", "Search")], ["1 2 3 4", t("Whiteboard, dashboard, control center, contents")], ["0", t("Fit area")], ["E", t("Edit text")], ["Esc", t("close")]];
const SAY = [msg("Read my project in Astwerk and summarize where we stand."), msg("Save this decision and the reasoning behind it in Astwerk."), msg("Save the open questions from this conversation as tasks in Astwerk.")];
/** A sentence to copy; the click is handled in input.js. */
export const example = (text) => html`<pre class="copy example" tabindex="0" role="button" title="${t("Click to copy")}">${text}</pre>`;

/** On this computer nobody else sees what fails. */
const local = !account && !publicView;

/** Everything a report says is on the page before anybody passes it on. */
async function reportProblem() {
  const { system, problems: core, contact } = await api("GET", "/api/support"), time = (at) => new Date(at).toLocaleTimeString(language(), { hour: "2-digit", minute: "2-digit" });
  const found = [...core, ...problems.list()].sort((a, b) => a.at.localeCompare(b.at));
  const lines = [...system, `${t("Window")} ${innerWidth} × ${innerHeight}, ${language()}`, "", found.length ? t("Unexpected errors since the start:") : t("No unexpected errors since the start."),
    ...found.map(({ at, text, times }) => `${time(at)}  ${text}${times > 1 ? `  × ${formatNumber(times)}` : ""}`)];
  const mail = contact?.includes("@") && `mailto:${contact}?subject=${encodeURIComponent(system[0])}`;
  $("#dialog").close();
  await openDialog(html`<h2 tabindex="-1" autofocus>${t("Report a problem")}</h2>
    <p>${t("Astwerk sends nothing by itself. Copy these details and describe what you did last.")} ${!contact && t("Send both to the person you got Astwerk from.")}</p>
    <pre class="copy" id="problem-details" tabindex="0" role="button" title="${t("Click to copy")}">${lines.join("\n")}</pre>
    <p class="hint">${t("The details leave out texts from your projects. Still, read them before you pass them on.")}</p>
    <div class="actions">${contact && html`<a class="btn" href="${mail || contact}" target="_blank" rel="noopener">${mail ? t("Write an email") : t("Open the feedback page")}</a>`}
      <button type="button" class="btn" data-act="copy-problem">${t("Copy details")}</button><button class="btn primary" value="close">${t("Close")}</button></div>`, true);
}

async function openHelp() {
  if ($("#dialog").open) return;
  await openDialog(html`<h2 tabindex="-1" autofocus>${t("Help")}</h2>
    <p>${t("Open a branch to read its entries. Use the dashboard to find notes and to-dos, or search for a word you remember.")}</p>
    ${account && html`<p class="help-contact">${t("For help with your account, contact the person who gave you access. Describe the last step and the error. Leave out passwords, invitation codes and private content.")}</p>`}
    <h3>${t("Contents")}</h3><dl class="help-list">${KINDS.map(([kind, what]) => html`<dt class="k-${kind}">${icon(kind, 14)} ${kindLabel(kind)}</dt><dd>${t(what)}</dd>`)}</dl>
    ${connectionsAvailable && html`<h3>${t("With a connected AI app")}</h3>${SAY.map((text) => example(t(text)))}`}
    <h3>${t("Keyboard")}</h3><dl class="help-list">${KEYS().map(([key, what]) => html`<dt><kbd>${key}</kbd></dt><dd>${what}</dd>`)}</dl>
    ${local && html`<p class="hint">${t("Something doesn’t work?")} <button type="button" class="link" data-act="report-problem">${t("Report a problem")}</button></p>`}
    <div class="actions">${installable() && html`<button type="button" class="btn ghost" data-act="install-help">${t("Install as an app")}</button>`}
      <button type="button" class="btn" data-act="start-restart">${t("Show getting started")}</button>
      <button class="btn primary" value="close">${t("Close")}</button></div>`);
}
Object.assign(ACTIONS, { help: guard(openHelp), "install-help": guard(() => { $("#dialog").close(); return openInstall(); }),
  "report-problem": guard(reportProblem), "copy-problem": () => $("#problem-details").click() });

// The sentences to copy are reachable without a mouse.
document.addEventListener("keydown", (e) => {
  if (["Enter", " "].includes(e.key) && e.target.matches?.("pre.copy[role=button]")) { e.preventDefault(); e.target.click(); }
});
