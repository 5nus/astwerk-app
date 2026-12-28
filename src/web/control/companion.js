// The project assistant: asking for a review, handing tasks to agents, and
// what a companion program may do by itself. Nothing here calls a model; a
// connected AI or the companion on this computer does the work.
import { $, $$, ACTIONS, S, account, api, guard, html, item, locale, msg, reload, t, toast } from "../core.js";
import { button, count, fold, forget, joined, repaint, slot, typed } from "./state.js";

const CLIENTS = { codex: "Codex · ChatGPT", claude: "Claude Code · Claude", ollama: msg("Ollama · local") };
const clientName = (provider) => t(CLIENTS[provider]), clients = (none) => [["", none], ...Object.keys(CLIENTS).map((name) => [name, clientName(name)])];
export const when = (at) => new Date(at).toLocaleString(locale());

/** `ref` is the suggestion or delegation the command is about. */
export const command = (name, label, ref = "", primary = false) => button("project-review", label, { command: name, ref, key: name }, primary ? "btn small accent" : "btn small");
export const line = (...parts) => html`<div class="pr-line">${parts}</div>`;
export const said = (label, text) => text && html`<p><b>${label}</b> ${text}</p>`;
const note = (text, live = false) => html`<p class="pr-note" ${live && html`role="status"`}>${text}</p>`;

const check = (id, label, stored) => html`<label><input type="checkbox" id="${id}" ${typed(id, stored) && "checked"}> ${label}</label>`;
// A line break right behind the tag is not part of the text.
const area = (id, label, longest, rows, stored) => html`<label for="${id}">${label}</label><textarea id="${id}" maxlength="${longest}" rows="${rows}">
${typed(id, stored)}</textarea>`;
function select(id, choices, stored, client) {
  const chosen = typed(id, stored, client);
  return html`<select id="${id}" ${client && html`data-client="${client}"`}>${choices.map(([value, label]) => html`<option value="${value}" ${value === chosen && "selected"}>${label}</option>`)}</select>`;
}
const number = (id, label, stored, min, max, more = "required") => html`<label>${label} <input id="${id}" type="number" min="${min}" max="${max}" value="${typed(id, stored)}" ${more}></label>`;

const companion = ({ companions = [] }, provider) => companions.find((each) => each.provider === provider);
const nobody = (provider) => note(t("No companion for {provider} is running. A sent request waits until one asks for it. Copying the request always works.", { provider: clientName(provider) }), true);
const start = (provider, model, mode = " --watch") => html`<code>node bin/companion.mjs --data DATENORDNER --project ${S.data.project.id} --provider ${provider}${provider === "ollama" && ` --model ${model || "MODELL"}`}${mode}</code>`;

// ── A request ───────────────────────────────────────────────

/** Questions to start from: the button and what it writes into the field. */
const QUICK = {
  vision: [msg("Compare with the vision"), msg("Compare progress with the project vision. What is covered, what contradicts it and what is missing?")],
  status: [msg("Project status"), msg("Which results are verified and what remains open?")],
  next: [msg("Next steps"), msg("Which steps should come next, and why now?")],
  gaps: [msg("Missing goals"), msg("What objectives are not yet covered? Which tasks are missing or out of date?")],
  conflicts: [msg("Contradictions and outdated sources"), msg("Check notes, documents and sources for contradictions and outdated information. Name both passages as evidence, say what is only an assumption, and change nothing.")],
};
function composer(review) {
  const { provider, model, relay } = review.assistant ?? {}, sends = !account && relay;
  return html`${line(Object.entries(QUICK).map(([name, [label]]) => command(name, t(label))))}
    ${area("pr-focus", t("Request to the assistant"), 500, 3, t("Compare progress with the project vision. Which steps should come next?"))}
    ${line(command("request", review.last ? t("Review again") : t("Request review"), "", !sends), sends && command("send", joined(t("Send to companion"), model), "", true))}
    ${sends && !companion(review, provider)?.running ? nobody(provider) : note(sends ? t("Your companion {provider} is running and picks up requests within five minutes.", { provider: clientName(provider) })
      : account ? t("Copy the request into an AI connected to this account. The local companion only works with a single-user board.")
      : t("Copy the request into a connected AI. To have your local companion pick it up instead, allow this under Assistant settings."), true)}`;
}
function request(review) {
  const { auto, claimed, relay, at, focus } = review.pending, late = Date.now() - (claimed ?? (auto ? at : Infinity)) > 1_800_000;
  return html`<p><b>${auto || claimed ? t("Picked up by the agent") : relay ? t("Waiting for the companion") : t("Waiting for results")}</b> · ${joined(when(at), relay && clientName(relay.provider), relay?.model, late && t("Expired"))}</p><p>${focus}</p>
    ${relay && !claimed && !companion(review, relay.provider)?.running && [nobody(relay.provider), start(relay.provider, relay.model)]}
    ${!auto && html`<p id="pr-prompt">${t("Call get_project_review for project {id}. Follow astwerk-review for the pending request only. Return your result with submit_project_review. Make no other changes.", S.data.project)}</p>`}
    ${line(!auto && command("copy", t("Copy prompt"), "", !relay), command("cancel", t("Cancel")), command("refresh", t("Update")))}`;
}

// ── Tasks for agents ────────────────────────────────────────

const STATES = {
  waiting: msg("Waiting for an agent"), working: msg("Claimed by an agent"), stalled: msg("Claim expired"), released: msg("Claim released"), implemented: msg("Implemented, not verified"),
  verified: msg("Verified"), completed: msg("Ended"), withdrawn: msg("Withdrawn"), revoked: msg("Revoked"), removed: msg("Task removed"),
};
const ended = ({ status }) => ["withdrawn", "revoked", "completed"].includes(status);

function delegation(own) {
  const { id, task, title, status, agent, agentAt, until, changed, merge, deploy, result = {}, evidence } = own, over = ended(own), open = !over && status !== "removed";
  const allowed = (yes) => (yes ? t("approved") : t("not approved")), each = (list, words) => list?.map(words).join("\n"), done = own.result || ["implemented", "verified"].includes(status);
  return html`<article class="pr-proposal pr-delegation" data-key="${id}">
    <small>${joined(t(STATES[status]), agent, agent && t("last report {time}", { time: when(agentAt) }), until && t("claim until {time}", { time: when(until) }))}</small>
    <h3>${item(task) ? button("open", title, { id: task }, "link") : title}</h3>${own.note && html`<p>${own.note}</p>`}
    ${said(t("Done"), result.completed)}${said(t("Next"), result.next)}${said(t("Blockers"), result.blockers)}${said(t("Still open"), result.questions)}${said(t("Tests"), each(result.tests, ({ test, result }) => `${test}: ${result}`))}
    ${said(t("References"), each(result.refs, ({ type, value }) => `${type} ${value}`))}${said(t("Evidence"), each(evidence, ({ text, evidence }) => [text, evidence].filter(Boolean).join(": ")))}
    ${open && [changed && note(t("The task has changed since the approval. Please approve again."), true), note(t("Merge: {merge} · Deployment: {deploy}", { merge: allowed(merge), deploy: allowed(deploy) }))]}
    ${line(open && command("delegation-copy", t("Copy prompt for the agent"), id), (status === "completed" || (open && done)) && command("delegation-review", t("Request a review of the result"), id),
      open && [command("merge", merge ? t("Revoke merge approval") : t("Approve merge"), id), command("deploy", deploy ? t("Revoke deployment approval") : t("Approve deployment"), id)], !over && command("withdraw", t("Withdraw"), id))}</article>`;
}
function delegations({ delegations: list = [] }) {
  const running = list.filter((own) => !ended(own)), taken = new Set(running.map(({ task }) => task)), tasks = S.data.items.filter(({ id, kind, status }) => kind === "task" && status !== "done" && !taken.has(id));
  return fold("delegation", html`${t("Delegate to an agent")}${list.length > 0 && count(running.filter(({ status }) => status !== "removed").length)}`, html`
    ${note(t("A connected agent fetches the task over MCP. Astwerk does not start agents and only shows what an agent has recorded. Approvals are instructions to the agent; Astwerk cannot block a merge or deployment outside itself."))}
    ${S.data.project.aiAccess !== "write" ? note(t("Delegating a task needs AI write access.")) : !tasks.length ? note(t("There is no open task to delegate."))
      : html`<label for="dl-task">${t("Open task")}</label>${select("dl-task", tasks.map(({ id, title }) => [String(id), title]), String(tasks[0].id))}${area("dl-note", t("Instructions for the agent"), 1000, 3, "")}
        ${check("dl-merge", t("Approve merging"))}${check("dl-deploy", t("Approve deployment"))}${line(command("delegate", t("Delegate task")))}`}${list.map(delegation)}`, "pr-section");
}

// ── Settings ────────────────────────────────────────────────

export const skillSlot = () => slot("skills", 0, () => api("GET", "/api/workspace/skills"));
/** When an AI application gets a skill. */
export const DELIVERY = { always: msg("delivered automatically"), "with-tools": msg("with the matching tool"), review: msg("during review"), "on-request": msg("on request") };

function assistantSettings(review) {
  const { provider: kept = "", model = "", relay, skills = [], prompt = "" } = review.assistant ?? {}, provider = typed("as-provider", kept), seen = companion(review, provider), own = provider === kept ? model : "";
  const models = [...new Set([...(seen?.models ?? []), own])].filter(Boolean), chosen = typed("as-model", own, provider);
  return fold("assistant", t("Assistant settings"), html`${!account && html`${check("as-relay", t("Let my companion pick up the requests I send"), relay)}
      <label for="as-provider">${t("Clients")}</label>${select("as-provider", clients(t("None")), kept)}
      ${provider && html`<label for="as-model">${t("Model")}</label>${select("as-model", [["", t("The companion's default")], ...models.map((name) => [name, name])], own, provider)}
        ${note(seen ? t("Last asked {time}.", { time: when(seen.at) }) : t("No companion has reported yet. Start it once; the models it offers appear here."))}
        ${provider === "ollama" ? [note(t("Ollama runs on this computer and needs neither a subscription nor a key. Run the check without --model to list the installed models.")), html`<code>node bin/companion.mjs --doctor --provider ollama</code>`] : note(t("Name selectable models at start with --models."))}${start(provider, models.includes(chosen) && chosen)}`}`}
    ${area("as-prompt", t("Your instruction for this project"), 2000, 4, prompt)}${note(t("Sent along with each request as your preference. It grants no rights; the permissions of the server always take precedence."))}
    <fieldset><legend>${t("Additional skills, up to four")}</legend><div id="as-skills">${skillSlot().value?.filter(({ name, delivery }) => delivery === "on-request" || name === "astwerk-structure").map(({ name }) =>
      html`<label data-key="${name}"><input type="checkbox" name="as-skill" value="${name}" ${typed(`as-skill:${name}`, skills.includes(name)) && "checked"}> ${name}</label>`)}</div></fieldset>
    ${note(t("The vision, your working rules and these skills go along. The assistant reads a limited selection, never the whole project."))}${line(command("assistant", t("Save assistant settings")))}`, "pr-section");
}

const FAILURES = { too_large: msg("This review is too large for the companion. Shorten the request or select fewer skills."), login: msg("Sign in to your subscription"), quota: msg("Quota exhausted"), client: msg("Client not available"), invalid: msg("Unusable response"), timeout: msg("Request timed out"), conflict: msg("Request denied or project changed") };
export const failureReason = reason => Object.hasOwn(FAILURES, reason) ? t(FAILURES[reason]) : reason;
function autonomy({ policy, usage, failure, assistant }) {
  if (account) return note(t("Automatic reviews require a separate client and are unavailable on web accounts."));
  const { trigger = "off", hours = 24, limit = 1, tasks, companion: own } = policy ?? {}, { provider = "", daily = 1, always, journal } = own ?? {}, on = trigger !== "off";
  return html`${on && provider && html`<p><b>Companion · ${provider}</b> ${t("· Today {n} of {limit} Runs (UTC)", { n: usage?.day === new Date().toISOString().slice(0, 10) ? usage.attempts : 0, limit: daily })}</p>`}
  ${on && failure && html`<p role="status">${failureReason(failure.reason)} · ${when(failure.at)}. ${failure.paused && t("Once resolved, save the settings again and start the companion.")}</p>`}
  ${fold("autonomy", on ? t("Autonomous access · configured") : t("Autonomous access · off"), html`<p>${t("Run the companion separately on your computer. It uses your signed-in client and its quota. Only the approved context is sent to your chosen provider for analysis. Astwerk itself calls no model for this.")}</p>
    <label>${t("Clients")} ${select("pr-provider", clients(t("Your own MCP agent")), provider)}</label>
    <label>${t("Trigger")} ${select("pr-trigger", [["off", t("Off")], ["startup", t("When the companion starts or signs in")], ["session", t("At session start via a hook")], ["interval", t("Regularly")], ["change", t("New content")], ["open", t("When opening a changed project")]], trigger)}</label>
    <p>${t("Startup, session and scheduled reviews require the companion. They check the current state on the first run and track changes after that. Other triggers count changes from the time you save.")}</p>
    ${check("pr-always", t("Review even if nothing has changed at startup, at session start or on schedule"), always)}
    ${number("pr-hours", t("Minimum interval in hours"), hours, 0, 168)}<small>${t("Use 0 for startup and session triggers only. Set a daily limit for repeated starts.")}</small>
    ${number("pr-quiet", t("Wait until the project has been quiet for minutes"), policy?.quiet ?? (on ? 0 : 2), 0, 60, "")}
    ${number("pr-daily", t("Runs per UTC day"), provider || !on ? daily : policy.daily ?? "", 1, 24, html`placeholder="${t("No limit")}" ${typed("pr-provider", provider) && "required"}`)}
    ${number("pr-limit", t("Suggestions per run"), limit, 1, 5)}
    ${check("pr-journal", t("Allow the companion to add a diary entry"), journal)}${check("pr-tasks", t("Create new tasks directly"), tasks)}
    <small>${t("Requires a project vision. Limited to six open and six completed tasks. Existing tasks stay unchanged.")}</small>
    <p>${t("Project ID {id} · Requires AI write access. Saving does not start the companion.", S.data.project)}</p>${command("configure", t("Save settings"))}
    ${on && provider && html`<p><b>${t("Start locally with the saved settings")}</b></p>${start(provider, assistant?.provider === provider && assistant.model, { session: " --session", startup: "" }[trigger])}<p>${t("Replace the data directory placeholder with your local board folder. The daily limit counts calls. Disable paid overages separately with your provider.")}</p>`}`, "pr-section pr-settings")}`;
}

export const assistantPart = (review) => html`<section><h2>${t("Project assistant")}</h2>
  <p>${account ? t("Ask a connected AI about this project. You decide which suggestions to accept.") : t("Ask about this project. A connected AI or your companion answers with suggestions; you decide what becomes of them.")}</p>
  ${S.data.project.aiAccess !== "write" && html`<p class="error-box">${t("The connection needs write access to submit results.")}</p>`}${review.pending ? request(review) : composer(review)}${delegations(review)}${assistantSettings(review)}${autonomy(review)}</section>`;

// ── Commands ────────────────────────────────────────────────

/** The form around a button, by the ids of its fields without their first three letters. */
const formOf = (el) => Object.fromEntries($$("input[id], select[id], textarea[id]", el.closest("details, section") ?? el).map(({ id, type, checked, valueAsNumber, value }) => [id.slice(3), type === "checkbox" ? checked : type === "number" ? valueAsNumber : value.trim()]));
/** Only giving an approval asks; taking one back goes through at once. */
const approved = (body) => (!body.merge && !body.deploy ? body : confirm(t("Approve merge or deployment for this delegated task? The agent is told it may carry this out.")) && { ...body, confirmed: true });
// An approval that is clicked says nothing about the other one: the page may no longer be right about that.
const release = (name) => ({ ref, own }) => approved({ action: "release", delegation: ref, [name]: !own[name] });
const decide = ({ ref }) => ({ suggestion: ref });
/** What each form sends. */
const FORMS = {
  delegate: ({ task, ...more }) => approved({ task: Number(task), ...more }),
  // Until the list of skills is here, the stored choice stays as it is.
  assistant: ({ relay = false, provider = "", model = "", prompt }, kept) => ({ relay, provider, agent_model: model, prompt, skills: skillSlot().value ? $$("[name=as-skill]:checked").map(({ value }) => value) : kept?.skills ?? [] }),
  configure({ provider, trigger, tasks, always, journal, hours, quiet, daily, limit }) {
    const on = trigger !== "off";
    // The browser points at a number that is missing or impossible.
    if (!$$(".pr-settings input").every((field) => field.reportValidity())) return null;
    if (on && !provider && (journal || always)) throw new Error(t("Please select a companion client."));
    return { trigger, tasks: on && tasks, hours: on ? hours : Math.max(1, hours), limit, quiet: quiet || 0, ...(on && (provider ? { companion: { provider, daily, always, journal } } : daily && { daily })) };
  },
};
/** What the other commands send. */
const SENDS = {
  request: ({ form: { focus } }) => ({ focus }), send: ({ form: { focus } }) => ({ action: "request", focus, relay: true }), cancel: () => ({}), skills: ({ review }) => ({ enabled: !review.skills }), accept: decide, later: decide, reject: decide,
  "delegation-review": ({ review, own: { task } }) => ({ action: "request", task, focus: t("Review the recorded result of task #{task}. What is proven, what is missing?", { task }), relay: (!account && review.assistant?.relay) || undefined }),
  merge: release("merge"), deploy: release("deploy"), withdraw: ({ ref }) => ({ delegation: ref }),
};
const copy = async (text) => { await navigator.clipboard.writeText(text); toast(t("Prompt copied")); };

ACTIONS["project-review"] = guard(async (el) => {
  const { command: name, ref } = el.dataset, { project, review = {} } = S.data, form = formOf(el), own = review.delegations?.find(({ id }) => id === ref);
  if (name === "refresh") return reload();
  if (name === "copy") return copy($("#pr-prompt").textContent);
  if (name === "delegation-copy") return copy(t("Work on the delegated task #{task} in Astwerk project {project}. Read task_context first, claim it with task_claim and record results with task_progress. Do not merge or deploy unless its delegation.release allows it.", { task: own.task, project: project.id }));
  if (QUICK[name]) {
    const field = $("#pr-focus");
    field.value = t(QUICK[name][1]);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    return field.focus();
  }
  const body = FORMS[name] ? FORMS[name](form, review.assistant) : SENDS[name]({ ref, own, review, form });
  if (!body) return;
  await api("POST", `/api/projects/${project.id}/review-request`, { action: name, expected_revision: project.rev, ...body });
  if (FORMS[name]) forget(el.closest("details"));
  await reload();
});
// Each client has its own models, and only one that runs by itself needs a limit.
document.addEventListener("change", ({ target }) => { if (target.matches("#as-provider, #as-model, #pr-provider")) repaint(); });
