// "Your AI": connecting the AI apps of this computer, what each of them gets to
// see, where that goes, and taking it back. Every state shown is one Astwerk
// knows itself: what was allowed, whether the app has started Astwerk since,
// and when it last asked for something.
import { $, ACTIONS, S, projectLabel, ago, allProjects, api, appLabel, ask, assistantAvailable, browserChats, connectionsAvailable, date, draw, entryLine, fill, go, guard, html, icon, lastProject, lastStep, msg, onResume, rich, serverText, setProjects, t, tn, toast, waiting } from "../core.js";
import { part } from "../parts.js";
import { assistantCard, mountAssistant } from "./assistant.js";
import { updateAssistantChecks } from "./assistant-checks.js";

/** The last answer of the server, this Astwerk (/api/info), and why the last question failed. */
let state = null, info = null, failure = null, turn = 0, timer;
/** What only this window knows: what came of opening an app, and its last test. */
const opened = new Map(), tests = new Map();

// A probe only starts our own process and lists its tools. It cannot turn a
// pending grant into a connection. A revoked grant invalidates any late reply.
async function check(app) {
  if (tests.get(app)?.running) return;
  const pending = { running: true };
  tests.set(app, pending);
  show();
  const result = await api("POST", "/api/connect/test", { app }).catch(error => ({ error: error.message }));
  if (tests.get(app) !== pending) return;
  tests.set(app, result);
  show();
}

const DAY = 86_400_000;
const when = (at) => (Date.now() - Date.parse(at) < DAY ? ago(at) : t("on {date}", { date: date(at) }));
const WEB = { id: "chatgpt-web", name: "ChatGPT Web", vendor: "OpenAI" };
const appOf = (id) => id === WEB.id ? WEB : state.apps.find((app) => app.id === id), grantOf = (id) => state.grants.find(({ app }) => app === id);
/** Who gets to read what an app looks up. In other apps the person chooses the model and with it the provider. */
const reader = ({ name, vendor }) => (["Anthropic", "OpenAI", "Google"].includes(vendor) ? vendor : t("the provider of the model you use in {app}", { app: name }));
/** Astwerk notes each call under the name on the card, or under the one the app gives itself, where it does not know the app. */
const named = ({ name }) => name.replace(/ \(MCP\)$/, ""), isFrom = (app, client) => named(client) === appLabel(app) || app.match.some(([source, flags]) => new RegExp(source, flags).test(named(client)));
const copyable = (text) => html`<pre class="copy" title="${t("Click to copy")}">${text}</pre>`;
const announce = () => document.dispatchEvent(new Event("astwerk:connections"));

// ── One app ─────────────────────────────────────────────────

/** Claude and ChatGPT talk to Astwerk without anything in between: where they come from, and the way to the last step if they did not open by themselves. */
const DIRECT = {
  "claude-desktop": { get: "https://claude.com/download", prepare: msg("Prepare extension") },
  chatgpt: { get: "https://chatgpt.com/download", prepare: msg("Prepare plugin") },
};
function pendingStep(app) {
  if (app.kind === "plugin") return lastStep(app);
  const attempt = opened.get(app.id);
  if (attempt?.opened || app.entry || !app.extensionFile) return lastStep(app);
  return html`${t("In Claude Desktop, open Settings → Desktop app → Extensions → Manage. Under Advanced settings, choose “Install Extension” and select this file.")} ${copyable(app.extensionFile)}`;
}
const button = (act, { id }, label, { primary = false, data = "" } = {}) => html`<button type="button" class="btn small ${primary && "primary"}" data-act="${act}" data-app="${id}" ${data}>${label}</button>`;
/** ChatGPT Desktop reads the settings of Codex as well. So whoever allows one of them something allows it both. */
const shared = (id) => (id === "codex" ? appOf("chatgpt").installed : appOf(id)?.through) && t("ChatGPT Desktop uses the connection of Codex. What you allow Codex applies to both.");
const manualWarning = () => t("The manual entry remains active regardless of this permission. Remove it in the app and restart the app.");

/** A working launcher alone says nothing about which projects a chat can use. */
function chatAccess(grant, detail) {
  const { sees, adds, reads } = effectiveAccess(grant.write, grant.projects?.map(each => each.id));
  const visible = [adds.length && t("Read and add · {names}", { names: names(adds) }), reads.length && t("Read only · {names}", { names: names(reads) })].filter(Boolean);
  return { detail: html`${detail && html`${detail}<br>`}${visible.join(" · ") || t("No projects are currently visible.")}`,
    next: !sees.length ? t("Check the permissions for {app} and AI access per project below.", { app: grant.name })
      : (grant.app === "codex" || !grant.used) && t("Start a new local chat in ChatGPT Desktop on this computer and ask which Astwerk projects it can see.") };
}

/** What a card says about an app and offers to do: { tone, label, detail, next, buttons }. */
function describe(app) {
  if (app.through) {
    const codex = appOf(app.through), { detail, ...rest } = describe(codex), grant = grantOf(codex.id);
    if (codex.state === "verbunden" && grant) return { ...rest, label: t("Uses Codex access"), ...chatAccess(grant, shared(app.id)),
      buttons: [...rest.buttons, button("edit-grant", codex, t("Change access"))] };
    return { ...rest, detail: html`${shared(app.id)} ${detail}` };
  }
  if (app.preparing) return { label: t("Preparing the local connection …"), buttons: [] };
  const { id, name, kind, entry, installed, restart, folders, problem } = app, direct = DIRECT[id], who = { app: direct ? appLabel(app) : name }, grant = grantOf(id);
  const connect = (label, primary = true) => app.canWrite && button("connect-app", app, label, { primary }), testing = !!tests.get(id)?.running;
  const unable = !app.canWrite && t("Astwerk cannot find {app} in the terminal and therefore cannot write the entry itself. Install {app} so that it starts in the terminal, then reload this page.", who);
  switch (app.state) {
    case "ohne-auswahl": return { tone: "warn", label: t("Manual access without project selection"),
      detail: t("Set up without a choice of projects: it may read and change every project you do not block."),
      next: manualWarning(), buttons: direct ? [] : [connect(t("Choose access"))] };
    case "verbunden": {
      const last = grant ? grant.used : state.clients.find((client) => isFrom(app, client))?.lastSeen, met = last || grant?.started;
      const card = { tone: met ? "ok" : "idle", label: met ? t("Connected") : t("Set up, not used yet"),
        detail: last && t("Last used {when}", { when: when(last) }),
        next: last ? "" : met ? t("Start a new chat in {app} and ask which projects it can see.", who) : restart ? t("Restart {app}. Astwerk will then be available there.", who)
          : t("Start a new session in {app} and ask “Which projects can you see in Astwerk?” Allow the tool call if asked.", who),
        buttons: [button("test-app", app, testing ? t("Testing …") : html`${icon("check", 14)} ${t("Run local test")}`, { data: testing && "disabled" })] };
      return id === "chatgpt" && grant ? { ...card, ...chatAccess(grant, card.detail), buttons: [...card.buttons, button("edit-grant", app, t("Change access"))] } : card;
    }
    case "wartet": {
      if (app.pluginCopy === "stale" && installed) return { tone: "warn", label: t("ChatGPT has an older copy of the plugin"),
        detail: app.canRefresh && t("Refresh the local Astwerk plugin here or in ChatGPT. Your project permissions stay the same."), next: pendingStep(app),
        buttons: [app.canRefresh && button("connect-app", app, t("Refresh plugin"), { primary: true, data: html`data-way="refresh"` }), button("cancel-app", app, t("Cancel"))] };
      return { tone: "warn", label: installed ? t("Waiting for {app}", who) : t("Prepared · desktop app not detected"),
        detail: !installed && t("Using the browser? You can cancel this permission and use copy and paste below."),
        next: pendingStep(app),
        buttons: [installed && (!entry || kind === "plugin" && !app.pluginCopy) && button("connect-app", app, t("Open again"), { primary: true, data: html`data-again` }), kind === "extension" && !entry && installed && button("connect-app", app, t("Set up without the extension"), { data: html`data-way="entry"` }), button("cancel-app", app, t("Cancel"))] };
    }
    case "anderer-stand": return { tone: "warn", label: t("Different configuration"), detail: t("The entry uses different settings, a different data folder or another installation."),
      next: unable || t("“Point to this Astwerk” replaces the entry. The previous file is backed up first."), buttons: [connect(t("Point to this Astwerk"))] };
    case "verschoben": return { tone: "warn", label: t("Astwerk has moved"), detail: rich("{app} still looks for it in the old place: {file}", { ...who, file: html`<code>${app.movedFrom}</code>` }),
      next: unable || t("“Connect again” tells {app} the new place. What it may see stays the same.", who), buttons: [app.canWrite && button("connect-app", app, t("Connect again"), { primary: true, data: html`data-again` })] };
    case "nur-ordner": return { tone: "warn", label: tn(folders, "Set up in one folder only", "Set up in {n} folders only"), detail: t("Astwerk is missing in other folders."),
      next: unable || t("“Set up for all sessions” adds an entry that applies everywhere."), buttons: [connect(t("Set up for all sessions"))] };
    case "unlesbar": return app.invalidGrant
      ? { tone: "warn", label: t("Configuration not readable"), detail: serverText(problem), buttons: [button("revoke-grant", app, t("Disconnect"))] }
      : { tone: "warn", label: t("Configuration not readable"), detail: serverText(problem),
      next: t("Fix the file or add Astwerk manually (below under “Set up another app manually”). Then reload this page."), buttons: [] };
  }
  if (!direct) return { label: t("Not set up"), next: unable || t("“Connect” adds Astwerk."), buttons: [connect(t("Connect"))] };
  if (installed) return { label: t("Not connected"), buttons: [connect(t("Connect"))] };
  return { label: t("Not found on this computer"), next: t("Direct access requires {app}. If you already have it, you can finish setup manually.", { app: name }),
    buttons: [html`<a class="btn small primary" href="${direct.get}" target="_blank" rel="noopener">${t("Get {app}", { app: name })}</a>`, connect(t(direct.prepare), false)] };
}
const nextStep = (text) => html`<div class="app-next"><b>${t("Next step:")}</b> ${text}</div>`;
function result({ id }) {
  const { ok, error, server, tools, ms } = tests.get(id) ?? {};
  if (ok) return html`<p class="test-result ok" role="status">${t("Local test passed. Astwerk {version} offers {tools} tools ({ms} ms). Only a request from your AI confirms access.", { version: server, tools, ms })}</p>`;
  return error && html`<div class="test-result warn" role="alert"><p>${t("Astwerk does not start: {error}", { error: serverText(error) })}</p>
    ${nextStep(t("Add Astwerk again and test once more. If the error persists, the message helps with troubleshooting."))}<div class="row-btns">${button("connect-app", { id }, t("Add again"))}</div></div>`;
}
function skillStatus(grant) {
  const skills = grant?.skills;
  if (!skills?.length) return "";
  return html`<details class="skill-status app-detail" data-key="skills-${grant.app}">
    <summary>${skills.some(s => s.pending) ? t("Skill update pending") : t("Skills last sent")}</summary>
    <ul>${skills.map(s => html`<li>${s.name} ${s.version} · <code>${s.digest}</code>${s.pending && html` · <b>${t("Updated version pending")}</b>`}</li>`)}</ul>
    ${t("Astwerk sends changes automatically with a tool response. The app decides how to use them.")}
  </details>`;
}
function card(app) {
  const { tone = "", label, detail, next, buttons } = describe(app);
  return html`<article class="app-card" data-key="${app.id}" data-app-card="${app.id}" data-state="${app.state}"><header><b>${app.name}</b><small>${app.vendor}</small></header>
    <p class="app-state ${tone}"><span class="dot"></span><span>${label}</span></p>${detail && html`<p class="app-detail">${detail}</p>`}${next && nextStep(next)}
    ${app.state === "verbunden" && skillStatus(grantOf(app.through ?? app.id))}
    ${buttons.some(Boolean) && html`<div class="row-btns">${buttons}</div>`}${app.state === "verbunden" && result(appOf(app.through ?? app.id))}</article>`;
}

// ── The page ────────────────────────────────────────────────

const section = (name, title, content) => html`<section class="set-card" data-key="${name}" data-section="${name}"><h2>${title}</h2>${content}</section>`;
const lead = (text) => html`<p class="set-lead">${text}</p>`, note = (text) => html`<p class="set-note">${text}</p>`, nothing = (text) => html`<p class="set-lead empty-note">${text}</p>`;
/** Some names, and how many more. */
const names = (list, most = 6) => [...list.slice(0, most).map(projectLabel), ...(list.length > most ? [tn(list.length - most, "{n} more", "{n} more")] : [])].join(", ");
/** Rows of a term and what is said about it; rows without anything to say are left out. */
const facts = (rows) => rows.map(([term, text]) => text && html`<div><dt>${term}</dt><dd>${text}</dd></div>`);

let pairing;
function webChat() {
  const grant = grantOf(WEB.id), { status, pending, write } = state.browser;
  const connected = status === "connected", code = pending && pairing?.code, ready = !grant && !pending && status !== "inactive";
  const guidance = {
    connecting: t("Reconnecting to ChatGPT …"),
    offline: t("Offline. Astwerk will try again automatically. Keep the app open."),
    expired: t("The code has expired. Get a new one to try again."),
    revoked: t("Access has ended. Reconnect to use Astwerk in ChatGPT."),
    inactive: t("This connection is inactive or in use elsewhere. Disconnect here before pairing again."),
    waiting: code ? t("Enter this code on the Astwerk approval page within five minutes. Never send it in a chat.") : t("Cancel and try again to get a new code."),
    connected: grant?.used ? t("ChatGPT has used this connection.") : t("In ChatGPT, ask “@Astwerk which projects can you see?” to test access."),
  };
  return html`<div class="app-card web-chat" data-web="${status}">
    <header><b>ChatGPT Web</b>${connected && html`<span class="app-state ok"><span class="dot"></span>${t("Connected")}</span>`}</header>
    ${ready && html`<div>${t("Use your local projects directly on chatgpt.com while Astwerk is open.")}</div>`}
    ${guidance[status] && html`<div role="status">${guidance[status]}</div>`}
    ${code && html`<div class="row-btns"><code data-pairing>${code}</code>
      <button type="button" class="btn small" data-act="copy-web-code">${t("Copy code")}</button></div>`}
    ${skillStatus(grant)}
    ${connected && write === false && grant?.write && note(t("ChatGPT requested read access only."))}
    <div class="row-btns">
      ${ready && html`<button class="btn small primary" type="button" data-act="connect-web">${t("Connect ChatGPT in the browser")}</button>`}
      ${(pending || connected) && html`<a class="btn small" href="https://chatgpt.com/plugins" rel="noopener noreferrer" target="_blank">${t("Open ChatGPT plugins")} ${icon("external", 14)}</a>`}
      ${!ready && (pending ? html`<button class="btn small" type="button" data-act="cancel-app" data-app="chatgpt-web">${t("Cancel")}</button>`
        : html`${grant && html`<button class="btn small" type="button" data-act="edit-grant" data-app="chatgpt-web">${t("Change access")}</button>`}
          <button class="btn small danger" type="button" data-act="revoke-grant" data-app="chatgpt-web">${t("Disconnect")}</button>`)}
    </div>
    ${!connected && html`<details class="manual" ${pending && "open"}><summary>${t("Set up the plugin in ChatGPT")}</summary>
      <p>${t("Open Astwerk in ChatGPT plugins and connect it. If it is missing, choose + → Add custom MCP server, use OAuth and this address, then create and install the plugin.")}</p>
      <pre class="copy">${state.publicUrl}</pre>
      ${note(t("If your workspace does not allow plugins, you can still copy and paste below."))}
    </details>`}
  </div>`;
}

// This path also works with no installed AI, no permissions, or two unfinished setups.
let browserProject;
function browserSection() {
  const project = browserProject === 0 ? null : S.projects.find(({ id }) => id === browserProject) ?? lastProject();
  const canChoose = project?.items > 0 && project.aiAccess !== "none";
  return section("browser", t("In the browser"), html`
    ${state?.publicUrl && !failure && webChat()}
    <div class="chat-fallback">
      <details class="manual"><summary>${t("Copy and paste with any chat")}</summary>
        ${(!state?.publicUrl || failure) && lead(t("ChatGPT and Claude on the web cannot open local projects. You decide what to paste into the chat. No connection or permission is needed."))}
        <ol class="chat-steps">
          <li><div>${t("Open your chat and sign in there.")}${browserChats()}</div></li>
          <li>${t("Ask a question, then copy the reply.")}</li>
          <li>${t("Paste the reply here and check the preview before saving.")}</li>
        </ol>
      </details>
      ${canChoose && html`<button type="button" class="link" data-act="browser-prompt" data-id="${project.id}">${t("Choose texts from “{project}” for a prompt", { project: projectLabel(project) })}</button>`}
      <div class="row-btns">${!!S.projects.length && html`<select id="chat-project" aria-label="${t("Destination project")}">${S.projects.map(({ id, name }) => html`<option value="${id}" ${project?.id === id && "selected"}>${projectLabel({ id, name })}</option>`)}
        <option value="0" ${!project && "selected"}>${t("New project")}</option></select>`}
        <button type="button" class="btn small" data-act="browser-paste" data-id="${project?.id ?? 0}">${t("Paste reply")}</button></div>
    </div>`);
}
document.addEventListener("change", ({ target }) => {
  if (target.id !== "chat-project") return;
  browserProject = Number(target.value);
  show();
});

const directSection = (apps) => section("direct", t("Desktop apps"), html`${lead(t("To let a chat read or update projects directly, sign in to a compatible desktop app. Choose its access here and finish the installation there."))}
  ${state.sandbox && note(rich("Development environment: entries do not go into your real apps but into {folder}.", { folder: html`<code>${state.sandbox}</code>` }))}
  <div class="app-grid">${apps.map(card)}</div>`);

function flowSection() {
  const blocked = allProjects().filter(({ aiAccess }) => aiAccess === "none");
  return section("flow", t("What goes to the AI"), html`${lead(t("Astwerk sends no project content by itself. The only exception is the project assistant, if you switch it on."))}
  <dl class="facts">${facts([
    [t("Stays on this computer"), rich("All projects, files, versions and backups, in {folder}", { folder: html`<code>${info.data}</code>` })],
    [t("Goes to the provider"), t("What an app looks up for your question, together with your chat: titles, texts, to-dos, sources and file contents of the projects you allow. With Claude that is Anthropic, with ChatGPT OpenAI.")],
    [t("Never goes out"), blocked.length ? t("Blocked projects ({names}), projects you did not select and your personal diary entries.", { names: names(blocked) }) : t("Blocked projects, projects you did not select and your personal diary entries.")],
    [t("You can check it"), t("The control center of a project lists every access under “Changes and access”.")],
  ])}</dl>`);
}

const rights = ({ write, history, projects }) => [write ? t("Read and add") : t("Read only"), history && t("with history"), projects ? names(projects, 20) || t("no projects") : t("all projects")].filter(Boolean).join(" · ");
const grantRow = (grant) => html`<div class="access-row" data-key="${grant.app}" data-grant="${grant.app}"><div class="ar-name"><b>${grant.name}</b><small>${rights(grant)}</small>
  ${appOf(grant.app)?.state === "ohne-auswahl" && html`<small>${manualWarning()}</small>`}${shared(grant.app) && html`<small>${shared(grant.app)}</small>`}
  <small>${t("Allowed {when}", { when: when(grant.created) })} · ${grant.used ? t("last used {when}", { when: when(grant.used) }) : t("not used yet")} · ${t("goes to {provider}", { provider: reader(grant) })}</small></div>
  <span class="row-btns"><button type="button" class="btn small" data-act="edit-grant" data-app="${grant.app}">${t("Change access")}</button><button type="button" class="btn small danger" data-act="revoke-grant" data-app="${grant.app}">${t("Disconnect")}</button></span></div>`;
const grantsSection = () => section("grants", t("Allowed connections"), state.grants.length
  ? html`${lead(t("“Disconnect” withdraws the permission listed here immediately. Separate manual entries can still grant access."))}<div class="access-list grants">${state.grants.map(grantRow)}</div>`
  : nothing(t("No connection allowed yet. Connect an app above and choose what it may see. It then appears here.")));

const ACCESS = [["none", msg("Blocked"), msg("Invisible to AI apps")], ["read", msg("Read only"), msg("Retrieve and search")], ["write", msg("Read and add"), msg("Also create and change entries – never delete permanently")]];
const accessRow = ({ id, name, items, archived, aiAccess }) => html`<div class="access-row" data-key="p-${id}"><div class="ar-name"><b>${projectLabel({ id, name })}</b><small>${entryLine(items)}${archived && ` ${t("· archived, read-only at most")}`}</small></div>
  <div class="seg" role="radiogroup" aria-label="${t("AI access to {name}", { name: projectLabel({ id, name }) })}">${ACCESS.map(([access, label, meaning]) => html`<button type="button" role="radio" aria-checked="${aiAccess === access}" class="${aiAccess === access && "on"} a-${access}" data-act="set-access" data-id="${id}" data-access="${access}" title="${t(meaning)}">${t(label)}</button>`)}</div></div>`;
const accessSection = () => section("access", t("AI access per project"), html`${lead(t("Applies to all connected apps from their next call. New projects are set to “Read and add”."))}
  ${allProjects().length ? html`<div class="access-list">${allProjects().map(accessRow)}</div>` : nothing(t("No projects yet. Once you create one, you decide here whether AI apps may see it."))}
  ${note(ACCESS.map(([, label, meaning]) => html`<b>${t(label)}:</b> ${t(meaning)}. `))}`);

function localSection(apps) {
  const found = apps.filter((app) => app.installed || app.state !== "fehlt"), missing = apps.filter((app) => !found.includes(app)), { start } = state;
  return section("local", t("Terminal and editors"), html`${lead(t("Codex and Claude Code work in the terminal. Connect the tool you use, then start a new session there. Astwerk backs up its configuration before making changes."))}
    ${found.length ? html`<div class="app-grid">${found.map(card)}</div>` : nothing(t("No other known AI app is installed on this computer."))}
    ${!!missing.length && note(t("Not found: {apps}. They appear here once you have installed and opened them.", { apps: names(missing, 20) }))}
    <details class="manual"><summary>${t("Set up another app manually")}</summary>
      ${note(rich("Every app that starts MCP servers itself (stdio) needs this entry under the name {name}. It may then read and change every project you do not block.", { name: html`<code>astwerk</code>` }))}
      ${start ? copyable(JSON.stringify({ mcpServers: { astwerk: { command: start.command, args: start.args, ...(Object.keys(start.env).length && { env: start.env }) } } }, null, 2))
    : note(t("Astwerk still runs from the downloaded package. Quit it, drag it into your Applications folder and open it there. The entry then appears here."))}
      ${info.port && note(rich("Or locally over HTTP while Astwerk is running: {address}", { address: html`<code>http://127.0.0.1:${info.port}/mcp</code>` }))}</details>`);
}
/** Clients that called Astwerk under a name no app above goes by. */
function strangers() {
  const list = state.clients.filter((client) => !state.apps.some((app) => isFrom(app, client)));
  return !!list.length && section("other", t("Other apps"), html`${lead(t("These apps have already used Astwerk but do not belong to any card above."))}<ul class="clients">${list.map((client) =>
    html`<li><span class="client-dot"></span><b>${client.name}</b><span>${tn(client.calls, "{n} call", "{n} calls")} · ${t("last {when}", { when: when(client.lastSeen) })}</span></li>`)}</ul>`);
}
const talking = () => section("example", t("Working with the AI"), html`${lead(t("For example, say in the chat:"))}<pre class="copy example" title="${t("Click to copy")}">${t("Read my project in Astwerk and save this decision under the matching topic.")}</pre>
  ${note(t("The AI acts only on your instruction. Its entries appear right away in the dashboard and the knowledge tree."))}`);
const failed = () => html`<section class="set-card" role="alert"><h2>${t("Connections unavailable")}</h2>${lead(t("Astwerk could not load the state of the connections: {message}", { message: failure.message }))}
  ${nextStep(t("Check that Astwerk is still running and try again."))}<div class="row-btns"><button type="button" class="btn small primary" data-act="reload-integrations">${t("Reload")}</button></div></section>`;

function content() {
  const assistant = assistantAvailable && assistantCard();
  if (!connectionsAvailable) return html`${accessSection()}${assistant}`;
  if (failure) return html`${failed()}${browserSection()}${accessSection()}${assistant}`;
  if (!state) return html`<section class="set-card" aria-busy="true">${lead(t("Loading connections …"))}</section>${assistant}`;
  const { direct, others } = Object.groupBy(state.apps, ({ id }) => (DIRECT[id] ? "direct" : "others"));
  return html`${directSection(direct)}${localSection(others)}${assistant}${browserSection()}${grantsSection()}${accessSection()}${flowSection()}${talking()}${strangers()}`;
}
const page = () => html`<div class="settings" data-page="integrations"><header class="page-head"><h1>${t("Your AI")}</h1>
  <p>${connectionsAvailable ? t("Where do you use your AI?") : t("Decide here which AI may read your projects.")}</p>
  ${connectionsAvailable && html`<div class="set-index">${[["direct", t("Desktop apps")], ["local", t("Terminal and editors")], ...(assistantAvailable ? [["assistant", t("AI in Astwerk")]] : []), ["browser", t("In the browser")], ["access", t("Access")]].map(([key, title]) =>
    html`<button class="link" type="button" data-act="show-connection" data-key="${key}">${title}</button>`)}</div>`}</header>
  ${content()}</div>`;

let place = null;
/** Draws the page if it is open; what does not change stays, and with it the focus. */
function show() {
  if (S.view !== "integrations" || !place) return;
  ($("[data-page=integrations]", place) ? draw : fill)(place, page());
  updateAssistantChecks(place, state?.apps, !!failure, () => load({ diagnostics: true }));
}
/** Asks for the state of the connections. While an app still has to be finished elsewhere, it goes on asking. */
async function load({ diagnostics = false } = {}) {
  if (!connectionsAvailable) return;
  // A recheck must not cancel a pending grant or the next poll for its completion.
  const mine = diagnostics ? turn : ++turn, waited = new Set(state?.apps.filter(({ state: at }) => at === "wartet").map(({ id }) => id));
  if (!diagnostics) clearTimeout(timer);
  try {
    const [connections, about] = await Promise.all([api("GET", "/api/connect"), info ?? api("GET", "/api/info")]);
    if (mine !== turn) return;
    state = connections; info = about; failure = null;
    if (!state.browser?.pending || state.browser.pendingRevision !== pairing?.revision) pairing = null;
  } catch (error) {
    if (mine !== turn) return;
    if (diagnostics) throw error; // keep the previous cards
    failure = error;
  }
  show();
  if (failure || diagnostics) return; // a read-only check never starts a client probe
  for (const app of state.apps) if (app.state === "verbunden" && (waited.has(app.id) || (DIRECT[app.id] && opened.has(app.id)))) {
    opened.delete(app.id);
    toast(t("{app} is connected. You can now use Astwerk in the chat.", { app: appLabel(app) }));
    announce();
    if (DIRECT[app.id]) await check(app.through ?? app.id);
  }
  if (mine !== turn) return;
  if (S.view === "integrations") {
    if (state.apps.some(({ state: at, preparing }) => at === "wartet" || preparing) || state.browser?.pending || (grantOf(WEB.id) && !grantOf(WEB.id).used)) timer = setTimeout(load, 1800);
    else if (state.grants.length) timer = setTimeout(load, 10_000);
  }
}
onResume(() => { if (S.view === "integrations") load(); });

/** Opens the page where these apps are, not where it begins. Which there are is known only after asking. */
export async function openApps(key) {
  await go("integrations");
  await load();
  ACTIONS["show-connection"]({ dataset: { key } });
}

/** An AI app starts Astwerk by its place. Who moved or renamed the file hears of it here, and not only when a chat fails. */
export async function watchPlace(remaining = 80) {
  const { apps } = await api("GET", "/api/connect").catch(() => ({ apps: [] })), lost = apps.filter((app) => app.state === "verschoben"); // “Your AI” says what is wrong
  if (remaining && apps.some(app => app.preparing)) return setTimeout(() => watchPlace(remaining - 1), 2000);
  if (lost.length) toast(t("Astwerk has moved. No longer connected: {apps}", { apps: lost.map(appLabel).join(", ") }), "error", { label: t("Connect again"), run: guard(() => openApps(DIRECT[lost[0].id] ? "direct" : "local")) });
  else if (apps.some(app => app.installed && !app.through && app.pluginCopy === "stale")) toast(t("ChatGPT has an older copy of the plugin"), "error", { label: t("Your AI"), run: guard(() => openApps("direct")) });
}

export function renderConnections(view) {
  place = view;
  show();
  if (assistantAvailable) mountAssistant($("[data-section=assistant]", view));
  load();
}

// ── What an app may see ─────────────────────────────────────

const radio = (name, value, on, label) => html`<label><input type="radio" name="${name}" value="${value}" ${on && "checked"}> ${label}</label>`;
/** What the question about an app starts with. Where there are projects, they have to be picked, and writing has to be allowed. An empty Astwerk has none to pick, and only an app that may add can begin the first one. */
const permission = (id) => grantOf(id) ?? { history: false, ...(allProjects().length ? { write: false, projects: [] } : { write: true, projects: null }) };
const accessFields = ({ write, history, projects }) => html`<details class="grant-more" ${(!write || projects) && "open"}><summary></summary>
  <fieldset class="grant-access"><legend>${t("Access")}</legend>${radio("g-write", "1", write, t("Read and add"))}${radio("g-write", "", !write, t("Read only"))}
    <label><input type="checkbox" name="g-history" ${history && "checked"}> ${t("Read history and daily summaries")}</label>
    ${note(t("Also covers earlier and deleted content and past access. With write permission the AI can update the journal. Personal entries stay private."))}</fieldset>
  <fieldset class="grant-projects"><legend>${t("Projects")}</legend>${radio("g-scope", "all", !projects, t("All projects, including future ones"))}${(allProjects().length > 0 || !!projects) && radio("g-scope", "some", projects, t("Only these:"))}
    <div class="grant-list">${allProjects().map(({ id, name, aiAccess, archived }) => html`<label><input type="checkbox" name="g-project" value="${id}" ${projects?.some((each) => each.id === id) && "checked"}> ${projectLabel({ id, name })}${
      aiAccess === "none" ? html` <small>${t("(blocked for AI)")}</small>` : archived && html` <small>${t("(in the archive)")}</small>`}</label>`)}</div></fieldset></details>`;

/** Project restrictions apply even to a connection allowed to edit everything. */
function effectiveAccess(write, projects) {
  const all = allProjects(), scope = projects && new Set(projects);
  const sees = all.filter(({ id, aiAccess }) => aiAccess !== "none" && (!scope || scope.has(id)));
  const editable = each => write && each.aiAccess === "write" && !each.archived;
  return { all, sees, adds: sees.filter(editable), reads: sees.filter(each => !editable(each)) };
}
/** What a choice means for the projects there are now, and who gets to read it. */
function meaning(app, { write, projects }) {
  const missing = projects && !projects.length && html`<p class="error-box" role="alert">${t("Choose at least one project.")}</p>`;
  const { all, sees, adds, reads } = effectiveAccess(write, projects), back = projects ? [] : S.trash.filter(({ aiAccess }) => aiAccess !== "none");
  /** The choice of all projects also counts for those that do not exist yet. */
  const list = (some, open) => (projects || !open ? names(some) : some.length ? t("{names} and every project you create later", { names: names(some) }) : t("Every project you create later"));
  return html`${missing}<dl class="facts">${facts([[t("Reads and adds to"), list(adds, write)], [t("Only reads"), list(reads, !write)], [t("Once restored from the trash"), names(back)], [t("Never sees"), names(all.filter((each) => !sees.includes(each)))],
    [t("Goes to {provider}", { provider: reader(app) }), t("What {app} looks up for your questions: titles, texts and file contents, together with your chat.", { app: appLabel(app) })]])}</dl>`;
}
/** Asks what an app may see, and says at once what that means. Resolves to { write, history, projects } or null. */
async function chooseAccess(app, title, confirm, given, { before = "", after = "" } = {}) {
  const generation = S.data?.generation ?? state.generation, expectedGrant = given.revision ?? null;
  const shown = allProjects().sort((a, b) => a.id - b.id).map(({ id, name, aiAccess, archived }) => [id, name, aiAccess, !!archived]);
  const answer = ask(title, html`${before}<div class="grant-meaning"></div>${accessFields(given)}${after}`, confirm), form = $("#dialog form"), go = $("[value=go]", form);
  const read = () => {
    const chosen = new FormData(form);
    return { write: chosen.get("g-write") === "1", history: chosen.has("g-history"), projects: chosen.get("g-scope") === "all" ? null : chosen.getAll("g-project").map(Number) };
  };
  const reflect = (e) => {
    // Ticking a project says that not all of them are meant.
    if (e?.target.name === "g-project") $("[name=g-scope][value=some]", form).checked = true;
    const access = read();
    draw($(".grant-meaning", form), meaning(app, access));
    $("summary", form).textContent = access.write && !access.projects ? t("Access: All projects, read and write · Change access") : t("Access: Restricted · Change access");
    go.disabled = access.projects?.length === 0;
  };
  form.addEventListener("change", reflect);
  reflect();
  if (!await answer) return null;
  const access = read(), scope = access.projects && new Set(access.projects);
  const expectedProjects = shown.filter(([id]) => !scope || scope.has(id));
  return { ...access, generation, expectedGrant, expectedProjects };
}

/** Where Astwerk adds itself, for the apps that keep a list of such programs. */
function manner({ id, file }) {
  const command = { "claude-code": "claude mcp add", codex: "codex mcp add" }[id];
  return command ? rich("Astwerk adds itself using the {command} command for all sessions. Other entries remain unchanged, and the previous file is backed up first.", { command: html`<code>${command}</code>` })
    : rich("Astwerk adds itself in {file}. Other entries remain unchanged, and the previous file is backed up first.", { file: html`<code>${file}</code>` });
}
function removalOf(id) {
  const { generation, browser } = state;
  const revision = (id === WEB.id && browser?.pendingRevision) || grantOf(id)?.revision || (appOf(id)?.invalidGrant ? "unreadable" : "absent");
  return async () => {
    try {
      await api("DELETE", `/api/connect/grants/${id}?expected_grant=${encodeURIComponent(revision)}`, undefined, undefined, generation);
      opened.delete(id);
      tests.delete(id);
    } finally { await load(); announce(); }
  };
}

Object.assign(ACTIONS, {
  "reload-integrations": load,
  "show-connection": ({ dataset: { key } }) => {
    const heading = $(`[data-section="${key}"] h2`, place);
    if (!heading) return;
    if (key === "browser" && !state?.publicUrl) $(".chat-fallback details", place).open = true;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: "start" });
  },
  "connect-web": guard(async () => {
    const access = await chooseAccess(WEB, t("Connect ChatGPT in the browser"), t("Get one-time code"), { write: false, projects: [] }, {
      before: note(t("Only connect your own ChatGPT account. The Astwerk server relays requests and replies to OpenAI. Project data stays on this device until requested.")),
    });
    if (!access) return;
    const done = waiting(t("Getting code …"));
    try { pairing = await api("POST", "/api/connect/web", { access }); }
    finally { done(); await load(); announce(); }
  }),
  "copy-web-code": guard(async () => {
    if (!pairing || pairing.expires <= Date.now()) return load();
    await navigator.clipboard.writeText(pairing.code);
    toast(t("Copied to clipboard"));
  }),
  "browser-prompt": guard(async ({ dataset: { id } }) => {
    await go("compose", null, Number(id));
    if (S.view === "compose" && S.data?.project.id === Number(id) && S.data.project.aiAccess !== "none") (await part("compose")).forBrowser();
  }),
  "browser-paste": guard(async ({ dataset: { id } }) => {
    if (!Number(id)) return (await part("start")).restart("paste");
    await go("tree", null, Number(id));
    if (S.view === "tree" && S.data?.project.id === Number(id) && !S.data.project.archived) return (await part("add")).importText("", null, t("Pasted from a chat"));
  }),
  /** Allows the app what the person chooses and sets Astwerk up in it. data-again and data-way repeat the last step with what is allowed already. */
  "connect-app": guard(async ({ dataset: { app: id, again, way } }) => {
    if (!state || failure) await load();
    if (failure) throw failure;
    const app = appOf(id), direct = DIRECT[id], name = app.name, given = permission(id);
    const repeat = again !== undefined || !!way, replaces = app.state === "anderer-stand" && t("The existing Astwerk entry and its settings will be replaced after a backup.");
    const access = repeat ? undefined : await chooseAccess(app, t("Connect {app}", { app: name }), direct && !app.installed ? t(direct.prepare) : t("Connect"), given, {
      after: direct ? html`${!app.installed && note(t("Only continue if you have the desktop app. This permission cannot connect a web chat."))}${app.kind === "plugin" && replaces && note(replaces)}${nextStep(lastStep({ ...app, entry: app.entry && given.extension !== true }))}` : html`<p class="set-note">${manner(app)}${replaces && ` ${replaces}`}</p>${shared(id) && note(shared(id))}` });
    if (!repeat && !access) return;
    const done = waiting(way === "refresh" ? t("Refreshing plugin …") : direct && app.installed ? t("Opening {app} …", { app: name }) : t("Adding Astwerk to {app} …", { app: name }));
    tests.delete(id);
    try { opened.set(id, await api("POST", "/api/connect/app", { app: id, access, way })); }
    finally { done(); await load(); announce(); }
    if (!direct) toast(app.restart ? t("{app} is set up. Restart {app} so that Astwerk appears.", { app: name }) : t("{app} is set up.", { app: name }));
  }),
  "cancel-app": guard(({ dataset: { app } }) => removalOf(app)()),
  "test-app": ({ dataset: { app } }) => check(app),
  "edit-grant": guard(async ({ dataset: { app: id } }) => {
    const app = appOf(id), access = await chooseAccess(app, t("Change access for {app}", { app: app.name }), t("Save"), permission(id), { before: html`${note(app.state === "ohne-auswahl" ? manualWarning() : t("The change applies from the next call. The connection itself stays."))}${shared(id) && note(shared(id))}` });
    if (!access) return;
    await api("PATCH", `/api/connect/grants/${id}`, access);
    await load();
    toast(t("Access for {app} changed.", { app: app.name }));
  }),
  "revoke-grant": guard(async ({ dataset: { app: id } }) => {
    const { name, kind, state, through } = appOf(id), app = { app: name }, remove = removalOf(id);
    if (!await ask(t("Disconnect {app}?", app), state === "ohne-auswahl" ? note(manualWarning())
      : through ? note(t("ChatGPT Desktop still works through the connection of Codex. Disconnect Codex as well to end its access."))
      : state === "anderer-stand" ? note(t("The customized entry stays in place. This permission will be withdrawn. Check access to any other installations separately."))
      : html`<p>${t("{app} loses access to Astwerk immediately. Your projects remain unchanged.", app)}</p>
      ${note(id === WEB.id ? t("The plugin stays in ChatGPT. You can remove it there. Previously retrieved information may remain in your chats.")
        : kind === "extension" ? t("The extension stays in {app} but can no longer read or save anything. Remove it there under Settings → Desktop app → Extensions if you no longer need it.", app)
        : t("Astwerk also removes its entry from {app}. If it still shows up there, it can no longer read or save anything.", app))}`, t("Disconnect"), { danger: true })) return;
    await remove();
    toast(t("{app} is disconnected.", app));
  }),
  "set-access": guard(async ({ dataset: { id, access } }) => {
    const project = allProjects().find((each) => each.id === Number(id)), name = projectLabel(project);
    await api("PATCH", `/api/projects/${id}`, { expected_revision: project.rev, aiAccess: access });
    setProjects(await api("GET", "/api/projects"));
    show();
    toast(t("AI access to “{name}”: {access}", { name, access: t(ACCESS.find(([each]) => each === access)[1]) }));
  }),
});
