// Invented agent work, to see the work section with something in it. It is
// loaded only on request on a development board. The tasks have no number and
// lead nowhere: nothing here can be taken for an entry of the open project.
import { ago, html, icon, msg, t } from "../core.js";
import { facts, fold } from "./state.js";
import { part } from "./work.js";

const at = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

const UPLOAD = {
  key: "upload", title: "Upload großer Dateien über MCP prüfen", state: msg("In progress"), left: 22, version: 6, at: at(9), by: "Claude Code", revision: 409,
  goal: "Prüfen, ob große Dateien über die MCP-Dateischnittstelle vollständig und nachvollziehbar ankommen.",
  completed: "Lokale Übertragung und Prüfsummenvergleich bis 180 MiB erfolgreich. Upload-Staging räumt abgebrochene Teile auf.",
  next: "Fehlerfall mit einer erneuerten Dateireferenz prüfen.", questions: "Soll nach dem zweiten Fehler automatisch neu angefordert werden?",
  risks: "Der Client stellt eine neue Referenz eventuell nicht bereit – ungeprüfte Annahme.",
  decisions: [["Prüfsumme serverseitig berechnen", "Der Client liefert sie nicht zuverlässig mit."]],
  tests: ["Upload 180 MiB: bestanden, 41 s", "Abbruch nach 50 %: Staging leer, Fehlermeldung verständlich"], refs: ["fix/mcp-large-upload"],
};
const ACCESS = {
  key: "access", title: "Barrierefreiheit der Projektübersicht verbessern", state: msg("Implemented, awaiting review"), left: 5, stale: [msg("Working rules")], version: 11, at: at(14), by: "Codex", revision: 407,
  goal: "Projektübersicht ohne Maus bedienbar und kontrastreich genug.", completed: "Fokusreihenfolge korrigiert, Kontraste der Statuszeilen angehoben.",
  next: "Kontrastmessung als Nachweis anhängen und Prüfung anstoßen.", tests: ["Tastaturdurchlauf Dashboard: bestanden"], refs: ["#712"],
};
const SOURCES = {
  key: "sources", title: "Quellenverzeichnis nach Zitierstil vereinheitlichen", stale: [msg("Sources"), msg("Task")], version: 3, at: at(200), by: "Gemini CLI", revision: 380,
  goal: "Alle Quellen im Verzeichnis folgen APA 7.", completed: "Kapitel 1–3 umgestellt (48 von 112 Quellen).", next: "Kapitel 4 ab Quelle 49 fortsetzen.", blockers: "Für 6 Quellen fehlt das Erscheinungsjahr.",
};
const GLOSSARY = {
  key: "glossary", title: "Begriffsglossar für das Portal ergänzen", to: "Codex", left: 25, version: 8, at: at(36), by: "Claude Code", revision: 405,
  goal: "Fachbegriffe des Archivwesens für Laien erklären.", completed: "32 Begriffe erklärt und mit Quellen belegt.", next: "Restliche 14 Begriffe aus der Liste „Erschließung“ ergänzen.",
  context: "Übergabe, weil Codex die Portaltexte ohnehin bearbeitet.", rejected: "Automatische Übernahme aus Wikipedia verworfen: Lizenz und Fachsprache passen nicht.",
};
const IMPORTS = { key: "imports", title: "Importfehler bei alten Exportdateien beheben", stale: [msg("Prerequisite tasks")], at: at(300), by: "Codex", completed: "Migration ergänzt, Regressionstest grün." };

/** In the order whoever takes over needs it. */
const FIELDS = { goal: msg("Goal"), completed: msg("Achieved"), next: msg("Next step"), questions: msg("Open questions"), blockers: msg("Obstacles"), risks: msg("Risks and assumptions"), context: msg("Context"), rejected: msg("Rejected") };
const list = (classes, entries) => html`<ul class="${classes}">${entries}</ul>`, bullets = (entries) => list("", entries.map((entry) => html`<li>${entry}</li>`));
const line = (label, text) => html`<p class="cc-next"><span>${label}</span>${text}</p>`, left = ({ left: minutes }) => t("{minutes} min left", { minutes });
function checkpoint({ at, by, version, revision, decisions, tests, refs, ...said }) {
  const rows = [...Object.entries(FIELDS).map(([key, label]) => [t(label), said[key]]), [t("Decisions"), decisions && bullets(decisions.map(([decision, reason]) => html`<b>${decision}</b> – ${reason}`))],
    [t("Checks"), tests && bullets(tests)], [t("References"), refs?.map((ref) => html`<code>${ref}</code>`)]];
  return html`<dl class="cc-cp">${rows.map(([label, value]) => value && html`<dt>${label}</dt><dd>${value}</dd>`)}</dl><p class="cc-dim">${t("Checkpoint {version}", { version })} · ${t("Project revision R{revision}", { revision })} · ${by} · ${ago(at)}</p>`;
}
/** `state` names the part to open with everything the checkpoint says. */
const task = (own, about, body, state, note) => html`<li class="cc-task"><div class="cc-task-head"><span class="cc-task-title">${own.title}</span>${about}</div>${body}${
  own.stale && html`<p class="cc-stale">${icon("back", 13)}<span>${t("Changed since the last checkpoint: {parts}", { parts: own.stale.map((each) => t(each)).join(", ") })}</span></p>`}${note && html`<p class="cc-dim">${note}</p>`}${
  state && fold(`${own.key}:${state}`, html`${icon("chevron", 13)} ${state}`, checkpoint(own), "cc-more")}</li>`;
const instance = (name, model, lasting, seen, held) => html`<li class="cc-instance"><div class="cc-instance-head"><span class="cc-avatar" aria-hidden="true">${name[0]}</span><span class="cc-instance-name"><b>${name}</b><small>${model}</small></span>${
  facts(t("for {duration}", { duration: lasting }), t("last active {time}", { time: ago(seen) }))}</div>${list("cc-tasks", held.map((own) => task(own, facts(own.to ? t("Handoff to {name} pending", { name: own.to }) : t(own.state), t("reserved, {remaining}", { remaining: left(own) })), line(t("Next step"), own.next), t("Work state"))))}</li>`;
const some = (id, title, lede, n, body) => part(id, title, lede, n, body, "sample");

export const samples = () => ({
  finished: 2,
  signOff: html`<div class="cc-sub sample"><h4>${t("Tasks waiting for sign-off")}</h4>${list("cc-tasks", [
    task(ACCESS, facts(t("Implemented, awaiting sign-off")), html`<ul class="cc-criteria"><li>Alle Bedienelemente per Tastatur erreichbar</li><li>Kontrast mindestens 4,5:1 <span class="cc-dim">${t("(with evidence)")}</span></li></ul>`), task(IMPORTS, facts(t("Verification outdated: basis changed")))])}</div>`,
  parts: html`${some("active", t("Running now"), t("Work instances and the tasks they have taken on."), 2, list("cc-instances", [instance("Claude Code", "Opus", t("{minutes} min", { minutes: 48 }), at(2), [UPLOAD, GLOSSARY]), instance("Codex", "GPT", t("{hours} h", { hours: 2 }), at(11), [ACCESS])]))}
    ${some("handoffs", t("Handoffs"), t("One work instance passes a task and its work state on to another – even to a different model."), 1, list("cc-tasks", task(GLOSSARY, facts(t("open, {remaining}", { remaining: left(GLOSSARY) })),
      html`<p class="cc-handoff"><b>${GLOSSARY.by}</b>${icon("chevron", 13)}<b>${GLOSSARY.to}</b><span class="cc-dim">${t("waiting for acceptance")}</span></p>${line(t("Next step"), GLOSSARY.next)}`, t("Read handoff"))))}
    ${some("interrupted", t("Interrupted"), t("The reservation expired without the work being completed or released."), 1, list("cc-tasks", task(SOURCES, facts(SOURCES.by, t("stopped {time}", { time: ago(at(180)) })),
      html`${line(t("Last achieved"), SOURCES.completed)}${line(t("Obstacle"), SOURCES.blockers)}`, t("Last work state"), t("Marked as critical: a work instance may only continue it after an explicit check."))))}
    ${some("checkpoints", t("Latest checkpoints"), "", 0, html`<ol class="cc-timeline">${[UPLOAD, ACCESS, GLOSSARY, SOURCES, IMPORTS].map((own) => html`<li><time>${ago(own.at)}</time><div><p><span class="cc-task-title">${own.title}</span> <span class="cc-dim">· ${own.by}</span></p><p class="cc-dim">${own.completed}</p></div></li>`)}</ol>`)}`,
});
