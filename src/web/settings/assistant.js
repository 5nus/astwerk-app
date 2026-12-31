// The project assistant, a model that writes notes at the map: its card, and
// the question whether an app on this computer may become it. It stays off
// until a model has passed a test, projects are picked and reading is allowed.
import { $, $$, S, allProjects, api, ask, draw, formatDate, guard, html, loading, msg, onResume, openDialog, serverText, t, toast, user } from "../core.js";

import { checksPanel, mountAssistantChecks } from "./assistant-checks.js";

const API = "/api/assistant", MODES = { chatbot: "Chatbot", agent: "Agent" };
/** `app` answers through a subscription, a service with `keys` asks for one from there. */
const PROVIDERS = {
  ollama: { label: "Ollama" },
  codex: { label: msg("ChatGPT subscription (Codex)"), app: "Codex", company: "OpenAI" },
  claude: { label: msg("Claude subscription (Claude Code)"), app: "Claude Code", company: "Anthropic" },
  openai: { label: "OpenAI (GPT)", keys: "https://platform.openai.com/api-keys" },
  anthropic: { label: "Anthropic (Claude)", keys: "https://platform.claude.com/settings/keys" },
  openrouter: { label: "OpenRouter", keys: "https://openrouter.ai/settings/keys" },
};
const when = (at) => formatDate(at, { dateStyle: "medium", timeStyle: "short" }), seen = (at) => t("Last looked at on {time}", { time: when(at) });
const disclosure = (summary, id) => html`<details class="assistant-scope" id="${id}-detail">
  <summary title="${t("What goes to the AI")}" aria-describedby="${id}">${summary}</summary>
  <p id="${id}">${t("The model gets current excerpts of entries, the vision, confirmed working rules, links, to-do folders and text from up to two new or changed files. In agent mode it can also look up entries and their files in this project. Previous notes stay local. The scratchpad and other projects are excluded.")}</p></details>`;

/** The section on the page, what is saved, the choice as it stands there, what its provider offers, the choice that passed a test, and what goes on or went wrong. */
let recheck, card = null, saved = null, choice = null, offer = null, tested = null, news = null;
const known = () => !!offer?.models.includes(choice.model), testedAt = () => tested && ["provider", "model", "mode"].every((key) => tested[key] === choice[key]) && tested.at;
const projects = () => allProjects().filter(({ archived }) => !archived), picked = () => projects().filter(({ id, aiAccess }) => aiAccess !== "none" && choice.projects.includes(id)).map(({ id }) => id);

// ── The card ────────────────────────────────────────────────

const note = (text) => html`<p class="set-note">${text}</p>`, button = (attributes, label) => html`<button type="button" class="btn small" ${attributes}>${label}</button>`;
const check = (name, on, label, more = "") => html`<label><input type="checkbox" name="${name}" ${on && "checked"} ${more}> ${label}</label>`;
const select = (name, label, options, more = "") => html`<label>${label}<select name="${name}" ${more}>${options.map(([value, text]) => html`<option value="${value}" ${value === choice[name] && "selected"}>${text}</option>`)}</select></label>`;

function projectRow({ id, name, aiAccess }) {
  const { lastSuccess, running, error, automatic, hiddenNotes = [] } = saved.analyses.find(({ project }) => project === id) ?? {}, blocked = aiAccess === "none";
  return html`<div>${check("project", picked().includes(id), html`<span>${name}${blocked && html` <small>${t("(blocked under “AI access per project”)")}</small>`}</span>`, html`value="${id}" ${blocked && "disabled"}`)}
    ${automatic && html`<small>${t("Automatic filing is on for this project.")}</small>`}
    ${lastSuccess && html`<small>${seen(lastSuccess)}</small>`}${running && html`<small>${t("The assistant is reading …")}</small>`}${error && html`<small class="assistant-error">${serverText(error)}</small>`}
    ${!!hiddenNotes.length && !blocked && html`<details class="grant-more"><summary>${t("Hidden margin notes ({n})", { n: hiddenNotes.length })}</summary>
      ${hiddenNotes.map(({ id: ink, text }) => html`<div class="row-btns"><span>${text}</span>${button(html`data-restore="${id}" data-note="${ink}"`, t("Show again"))}</div>`)}</details>`}</div>`;
}
/** Who gets to read the projects, and what that costs. */
function reader({ label, app, company, keys }, locked) {
  if (app) return [note(html`${offer && t(offer.connected ? "Subscription sign-in found." : "Sign in to {app} on this computer first.", { app })}
      ${t("{app} answers with the model you choose. With “Standard” the program decides. Astwerk sends excerpts of the chosen projects to {company}.", { app, company })}`),
    note(t("Tests and notes use your subscription quota. Astwerk never switches to a paid API. Check with the provider whether paid extra usage is on."))];
  if (keys) return [note(html`${t("{provider} needs an API key; a chat subscription is not enough.", { provider: label })} <a href="${keys}" target="_blank" rel="noreferrer">${t("Get an API key")}</a>
      ${t("You enter it in a system dialog on the computer running Astwerk. It is kept in that computer’s keyring.")}`),
    note(html`${label === "OpenRouter" ? t("OpenRouter passes the excerpts on to the operator of the model.") : t("Astwerk sends excerpts of the chosen projects to {company}.", { company: label })} ${t("Tests and notes can cost money.")}`),
    locked && note(t("To change the key, switch the assistant off and save first."))];
  return note(html`${t("Ollama runs on this computer. Nothing leaves it.")}${!saved.cloudAvailable && ` ${t("API providers need Zenity and the Linux keyring.")}`}`);
}
function options() {
  const { provider, mode, model, read } = choice, own = PROVIDERS[provider], locked = saved.enabled && provider === saved.provider, { models = [], modelLabels = {}, connected, error } = offer ?? {}, at = testedAt();
  const problem = error ? serverText(error) : offer && (model && !known() ? t("This model is not available.") : provider === "ollama" && !models.length && t("Ollama has no suitable model on this computer."));
  return html`<div class="assistant-options"><div class="assistant-selectors">${select("mode", t("Mode"), Object.entries(MODES))}
      ${select("provider", t("Provider"), Object.entries(PROVIDERS).filter(([id, { app, keys }]) => id === saved.provider || (app ? saved.subscriptions?.includes(id) : !keys || saved.cloudAvailable)).map(([id, { label }]) => [id, t(label)]))}
      ${select("model", t("Model"), [...(known() ? [] : [["", t(models.length ? "Choose a model" : news?.busy ? "Loading …" : "No model available")]]), ...models.map((id) => [id, modelLabels[id] ?? id])], !models.length && "disabled")}</div>
    <p class="set-lead" data-mode-info>${mode === "agent" ? t("The agent can look up more in the same project when it needs to. It has no internet access.") : t("The chatbot judges the changes from the excerpts Astwerk selects.")}</p>
    <div data-provider-info>${reader(own, locked)}</div>
    <div class="row-btns">${own.keys && !locked && [button("data-key", t(connected ? "Replace key" : "Connect API key")), (connected || error) && button("data-forget", t("Remove key"))]}${button("data-refresh", t("Reload models"))}</div>
    ${problem && html`<p class="assistant-error" data-catalog-error>${problem}</p>`}
    <fieldset class="grant-projects"><legend>${t("Projects it may look at")}</legend>${projects().length ? projects().map(projectRow) : note(t("Create a project first."))}</fieldset>
    ${check("ideas", choice.ideas, t("Also suggest improvements supported by the project"))}
    ${check("read", read, t("Allow the model to read the chosen projects"), html`aria-describedby="read-scope"`)}
    ${disclosure(t("By default, the assistant only leaves margin notes. You can separately allow automatic filing and task creation under “Organize tasks” in each project’s to-do list."), "read-scope")}
    <div class="row-btns">${button(html`name="test" ${(!known() || !read) && "disabled"}`, t("Test connection"))}<span class="set-note" data-test-result>${at ? t("Tested on {time}", { time: when(at) }) : t("The test sends no project content.")}</span></div></div>`;
}
// Asking for a test code does not need a project, read access or a saved assistant.
function subscriptionTests(subscriptions) {
  if (saved.enabled || choice.enabled || !subscriptions?.length) return "";
  return html`${note(t("Test your subscription with a random number. This uses a little of your quota. No project data is sent and the assistant stays off."))}
    <div class="row-btns">${subscriptions.map(id => button(html`data-subscription="${id}"`, t("Test {provider}", { provider: t(PROVIDERS[id].label) })))}</div>
    ${tested?.sample && html`<p class="test-result ok" data-subscription-result>${t("{provider} replied. To get notes, switch on the assistant, choose projects, allow reading and save.", { provider: t(PROVIDERS[tested.provider].label) })}</p>`}`;
}
function setup() {
  if (!saved) return news ? html`<span class="assistant-error">${news.text}</span>${button("data-reload", t("Try again"))}` : t("Loading …");
  const { enabled, analyses, subscriptions } = saved, last = analyses.map(({ lastSuccess }) => lastSuccess).filter(Boolean).sort().at(-1), failure = enabled && analyses.find(({ project, error }) => error && saved.projects.includes(project));
  const lack = choice.enabled && (!known() ? t("Choose an available model.") : !picked().length ? t("Choose at least one project.") : !choice.read ? t("Allow reading first.") : !testedAt() && t("Test the connection first."));
  return html`<p class="set-note" data-state>${enabled ? html`<b>${t("On")}</b> · ${MODES[saved.mode]} · ${t(PROVIDERS[saved.provider].label)} · ${saved.model}` : t("Off")}${last ? ` · ${seen(last)}` : enabled && ` · ${t("Nothing looked at yet")}`}</p>
    ${failure && html`<p class="assistant-error">${t("The last attempt failed.")} ${serverText(failure.error)}</p>`}
    <form><fieldset class="assistant-controls" ${news?.busy && "disabled"}>
    ${subscriptionTests(subscriptions)}
    ${!!subscriptions?.length && html`<details><summary>${t("Ask from Codex or Claude Code")}</summary>
      <p>${t("If the tool “astwerk-assistent” is set up there, write for example “Become my project assistant in Astwerk for Garden”. Confirm the request here within ten minutes.")}</p></details>`}
    ${check("enabled", choice.enabled, t("Switch on the project assistant"))}${choice.enabled && options()}
      ${(enabled || choice.enabled) && html`<div class="row-btns" data-save><button class="btn primary" type="submit" ${lack && "disabled"}>${t("Save")}</button><span class="set-note" data-hint>${lack}</span></div>`}
      <p role="status" class="${news?.busy ? "set-note" : "assistant-error"}">${news?.text}</p></fieldset></form>`;
}
export const assistantCard = () => html`<section class="set-card" data-key="assistant" data-section="assistant"><h2>${t("Project assistant on the board")}</h2>
  <p class="set-lead">${t("The assistant checks changes when you open a project. It stays quiet unless it can point to a specific problem and suggest a next step. Open the pen to see the note and its sources.")}</p>
  <div class="assistant-setup" aria-live="polite">${setup()}</div>${checksPanel()}</section>`;
const show = () => draw($(".assistant-setup", card), setup());

// ── What it does ────────────────────────────────────────────

// Reopening the settings starts a new draft. Late replies belong to the previous one.
let request = 0;
async function receive(send, accept) {
  const ticket = ++request;
  try {
    const reply = await send();
    if (ticket !== request) return false;
    accept(reply);
    news = null;
  } catch ({ message }) {
    if (ticket !== request) return false;
    news = { text: message };
  }
  return true;
}
/** Locks the card while something runs. Whoever works with the keyboard then goes on where they were. */
async function run(text, send, accept) {
  const { activeElement: focused } = document, places = card.contains(focused) ? [focused, $("[name=enabled]", card)] : [];
  news = { text, busy: true };
  show();
  if (!await receive(send, accept)) return;
  show();
  for (const el of places) if (document.activeElement === document.body) el.focus({ preventScroll: true });
}
function take(list) {
  offer = list;
  // The first model is as good as any, unless it costs money.
  if (!PROVIDERS[choice.provider].keys) choice.model ||= list.models[0] ?? "";
}
/** Asks the provider for its models, also after its key was given ("key") or taken away ("forget"). */
const look = (after) => run(after === "key" ? t("Enter the key in the system dialog on the computer running Astwerk …") : t("Checking the connection …"),
  () => api("POST", `${API}/${after ? "key" : "models"}`, { provider: choice.provider, ...(after === "forget" && { remove: true }) }), list => {
    if (after) { choice.model = ""; tested = null; }
    take(list);
  });
/** Nobody is asked for models before the assistant is meant to be on. */
const ready = () => (choice.enabled && !offer ? look() : show());
function keep(answer) {
  const { enabled, provider = "ollama", mode, model, read, ideas = false, projects: ids, testedAt: at } = saved = answer;
  choice = { enabled, provider, mode, model, read, ideas, projects: ids };
  tested = at && { ...choice, at };
  if (answer.models) take(answer);
}
/** What was chosen and never saved is given up. */
async function load() {
  saved = offer = news = null;
  show();
  if (!await receive(() => api("GET", API), keep)) return;
  if (saved) ready(); else show();
}
const save = () => run(t("Saving …"), () => api("PUT", API, { ...choice, projects: picked() }), reply => {
  keep(reply);
  recheck?.();
  toast(saved.enabled ? t("Project assistant saved") : t("Project assistant switched off"));
});
const test = () => {
  const { provider, mode, model, read } = choice;
  tested = null;
  return run(t("The model may take a while to answer …"), () => api("POST", `${API}/test`, { provider, mode, model, read }),
    ({ testedAt: at }) => { tested = { provider, mode, model, at }; });
};
const restore = ({ dataset }) => {
  const id = Number(dataset.restore);
  return run(t("Bringing the note back …"), () => api("POST", `${API}/${id}/restore`, { id: Number(dataset.note) }), ({ hidden }) => {
    saved.analyses.find(({ project }) => project === id).hiddenNotes = hidden;
    toast(t("The note is back on the board"));
  });
};
const forget = async () => await ask(t("Remove this provider’s API key from the keyring?"), "", t("Remove key"), { danger: true }) && look("forget");
function subscription({ dataset: { subscription: provider } }) {
  if (saved.enabled || choice.enabled || news?.busy || !saved.subscriptions?.includes(provider)) return;
  tested = null;
  const mode = "chatbot";
  return run(t("The model may take a while to answer …"), async () => {
    const current = request, list = await api("POST", `${API}/models`, { provider });
    if (current !== request) return;
    if (!list.connected || !list.models.length) throw new Error(list.error ? serverText(list.error) : t("No model available"));
    const [model] = list.models; // The subscription's default, also checked by the server.
    const { testedAt: at } = await api("POST", `${API}/test`, { provider, mode, model, read: false });
    return { list, model, at };
  }, ({ list, model, at }) => {
    Object.assign(choice, { provider, mode, model, read: false, projects: [] });
    tested = { provider, mode, model, at, sample: true };
    take(list);
  });
}
const PRESS = { subscription, reload: load, refresh: () => look(), key: () => look("key"), forget, test, restore };

function chosen({ target: { name, type, value, checked } }) {
  if (name === "project") choice.projects = $$("[name=project]:checked", card).map((box) => Number(box.value));
  else choice[name] = type === "checkbox" ? checked : value;
  // Reading is allowed to one provider. Another one asks again.
  if (name === "provider") { Object.assign(choice, { model: "", read: false }); offer = null; }
  news = null;
  ready();
}
/** Brings the card of a new page to life; one that is there already goes on as it is. */
export function mountAssistant(section) {
  if (section === card) return;
  card = section;
  recheck = mountAssistantChecks(section);
  section.onchange = chosen;
  section.onsubmit = (e) => { e.preventDefault(); save(); };
  section.onclick = ({ target }) => { const el = target.closest("button"); if (el) PRESS[el.name || Object.keys(el.dataset)[0]]?.(el); };
  load();
}

// ── An app asks ─────────────────────────────────────────────

/** Codex or Claude Code wants to become the assistant. Only the person picks the project and allows it; closing the question is a no. */
const answer = guard(async ({ id, provider, project, projects: open, model, mode, generation, active }) => {
  const { app, company } = PROVIDERS[provider], send = (body) => api("POST", `${API}/requests/${id}`, body);
  const current = active && PROVIDERS[active.provider];
  const account = current?.app ? t(current.label) : active?.provider;
  const [likely, other] = open.filter((each) => (project ? each.name === project : each.id === S.data?.project.id || open.length === 1)), own = !other && likely?.id;
  const said = await openDialog(html`<h2>${t("{app} as your project assistant?", { app: provider === "codex" ? "ChatGPT · Codex" : app })}</h2><p>${t("Confirm only if you asked for this yourself.")}</p>
    ${project && !own && html`<p>${t("There is no single project “{name}” that AI apps may read. Choose the right one.", { name: project })}</p>`}
    <label class="field"><span>${t("Project")}</span><select id="assistant-project" required><option value="">${t("Choose a project")}</option>${open.map((each) => html`<option value="${each.id}" ${each.id === own && "selected"}>${each.name} · #${each.id}</option>`)}</select></label>
    <p>${mode === "agent" ? t("Agent, may look up more in the project") : t("Chatbot, sees the excerpts Astwerk selects")} · ${model} · ${user || t("Local board")}</p>
    ${disclosure(t("Astwerk tests the connection first. After that it sends excerpts of the project to {company} whenever you open it and something has changed. This uses your subscription quota. This request only allows reading and margin notes.", { company }), "request-scope")}
    ${active && html`<p>${t("Active now: {current}. Confirming replaces this setting.", { current: `${account} · ${active.model}` })}</p>`}
    <div class="actions"><button value="deny" formnovalidate class="btn">${t("Deny")}</button><button value="go" class="btn primary" aria-describedby="request-scope" ${!open.length && "disabled"}>${t("Confirm")}</button></div>`, false, async (value) => {
    if (value !== "go") return;
    $("#dialog .actions").insertAdjacentHTML("beforebegin", loading(t("Astwerk tests the connection …")));
    try { await send({ allow: true, project: Number($("#assistant-project").value), generation }); } finally { $("#dialog .loading")?.remove(); }
    toast(t("Project assistant switched on. It looks at the project the next time you open it."));
    if (card?.isConnected) { recheck?.(); load(); }
  });
  if (said === "go") return;
  await send({ allow: false });
  toast(t("Request denied."));
});
let asked = null;
async function listen() {
  if (S.restoring || document.hidden || $("#dialog").open) return;
  const { request } = await api("GET", `${API}/pending`).catch(() => ({})); // the server stopped; the next time tells
  if (!request || request.id === asked || $("#dialog").open) return;
  asked = request.id;
  answer(request);
}
/** Asks wherever the person is, as soon as an app does. */
export function watchAssistantRequests() {
  listen();
  setInterval(listen, 4000);
  onResume(listen);
}
