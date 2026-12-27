// The first steps: one sheet beside the map that asks for one thing at a time –
// which AI you use, then one good answer – and ends when the first own map is
// there. Creating a project is no step: the AI does that, and a pasted answer
// brings its own. The sheet never blocks the board and can be put away. Its
// progress comes from real data, an allowed connection or a stored entry, and
// nothing is offered that this Astwerk cannot do.
import { $, ACTIONS, S, account, api, appLabel, beginAt, browserChats, connectionsAvailable, createOnce, draw, go, guard, html, isTopic, lastStep, publicView, reload, render, retryable, scoped, stored, sync, t, tn, toast } from "../core.js";
import { answerFrom } from "../core/paste.js";
import { closeEditor } from "../parts.js";
import { FIRST_PROJECT } from "./add.js";
import { example } from "./help.js";

const KEY = scoped("astwerk:start"), narrow = matchMedia("(max-width: 640px)");
/** { status: active | done, ai: "later" or nothing, known: projects that were there, restart: { project, last } } */
let state = stored.read(KEY);
/** What /api/connect answered, or why there is nothing to connect. */
let connect = null, unreachable = false, chosen = null;
/** The answer being pasted, and the plan the server made of it. */
const draft = { text: "", name: null, plan: null, message: "", retry: false, saving: false };

const sheet = document.createElement("aside");
Object.assign(sheet, { id: "start", hidden: true });
document.body.append(sheet);
// On a phone the map ends where the sheet begins.
new ResizeObserver(() => document.body.style.setProperty("--start-height", `${sheet.offsetHeight}px`)).observe(sheet);

function save(patch) {
  state = { ...state, ...patch };
  stored.write(KEY, state);
  show();
}
/** Only a workspace nobody has used yet starts with the sheet; a page without a project cannot tell. */
function decide() {
  if (S.projects.length > 1 || S.archive.length || S.trash.length) return "done";
  return !S.projects.length ? "active" : S.data && (own().length ? "done" : "active");
}

// ── What is there already ───────────────────────────────────

/** What this person or their AI stored here. The guide of a first project does not count, nor what was there when the sheet was opened again. */
function own() {
  const { id, setup } = S.data?.project ?? {}, before = Math.max(state?.restart?.project === id ? state?.restart?.last ?? 0 : 0, ...Object.values(setup ?? {}));
  return (S.data?.items ?? []).filter((entry) => entry.id > before);
}
const byApp = ({ origin }) => origin?.endsWith("(MCP)");
function first() {
  const entries = own().filter((entry) => !isTopic(entry)).sort((a, b) => a.id - b.id);
  return entries.find(byApp) ?? entries[0];
}
const appIn = (condition) => connect?.apps.find(({ state, through }) => state === condition && !through); // what works through another app is named there
/** The AI that may work here: { name, canCreate }. */
function connected() {
  const app = appIn("verbunden"), grant = app && connect.grants.find((each) => each.app === app.id);
  return app && { name: appLabel(app), canCreate: !grant || (grant.write && !grant.projects) };
}
/** What can be connected from here: Claude and ChatGPT where they are installed, else what the page of the connections offers. */
function ways() {
  const apps = connect?.apps.filter(({ installed }) => installed) ?? [];
  return { direct: apps.filter(({ kind, through }) => kind !== "entry" && !through), possible: !!apps.length };
}
let checking;
/** Asks for the state of the connections, once at a time. */
const check = () => (checking ??= connectionsAvailable && api("GET", "/api/connect").then((answer) => { connect = answer; unreachable = false; }, () => { connect = null; unreachable = true; }).finally(() => { checking = null; show(); }));

// ── The steps ───────────────────────────────────────────────

const link = (act, text, more) => html`<button type="button" class="link" data-act="${act}" ${more}>${text}</button>`, integrations = html`data-page="integrations"`;
const amount = ({ branches, entries, tasks }) => [branches && tn(branches, "{n} branch", "{n} branches"), entries && tn(entries, "{n} entry", "{n} entries"), tasks && tn(tasks, "{n} to-do", "{n} to-dos")].filter(Boolean).join(", ");

const STEPS = {
  ai: ({ direct }) => html`<h2>${t("Which AI do you use?")}</h2><p>${t("Keep using it. Astwerk gives it a place for the parts worth keeping.")}</p>
    <div class="start-apps"><button type="button" class="btn big" data-act="start-paste">${t("I use a web chat")}</button>${direct.length ? direct.map((app) => html`<button type="button" class="btn big" data-act="connect-app" data-app="${app.id}">${app.name}</button>`)
      : html`<button type="button" class="btn big" data-act="start-app">${t("Choose an app on this computer")}</button>`}</div>
    <p class="start-note">${t("You decide what it may see. You can disconnect it at any time.")}</p>
    <p class="start-links">${!!direct.length && link("page", t("Another one"), integrations)}${link("start-later", t("Start without connecting"))}</p>`,
  wait: ({ waits }) => html`<h2>${waits.installed ? t("One step in {name}", { name: waits.name }) : t("Where do you use your AI?")}</h2><p>${waits.installed ? lastStep(waits) : t("Desktop app not detected. To use the browser, paste a chat reply instead.")}</p>
    ${waits.installed && html`<p class="start-wait" role="status">${t("Listening for {name}. It shows up here by itself.", { name: appLabel(waits) })}</p>`}
    <p class="start-links">${link("start-paste", t("I use a web chat"))}${waits.canRefresh && link("connect-app", t("Refresh plugin"), html`data-app="${waits.id}" data-way="refresh"`)}${waits.installed && (!waits.entry || waits.kind === "plugin" && !waits.pluginCopy) && link("connect-app", t("Open again"), html`data-app="${waits.id}" data-again`)}${link("page", t("Setup instructions"), integrations)}${link("cancel-app", t("Cancel"), html`data-app="${waits.id}"`)}</p>`,
  paste({ possible }) {
    const { text, name, plan, message, retry, saving } = draft, fits = !!(plan?.entries || plan?.tasks);
    return html`<h2>${t("Bring one good answer")}</h2><p>${t("Paste a reply from any chat. Headings become branches in a new project.")}</p>
      ${connectionsAvailable && browserChats()}
      <form data-start-paste ${saving && html`aria-busy="true"`}><textarea id="start-text" rows="5" aria-label="${t("Your answer")}" placeholder="${t("Paste it here")}" ${saving && "readonly"}>${text}</textarea>
        <label class="start-name" ${!fits && "hidden"}><span>${t("What is it about?")}</span><input id="start-name" maxlength="200" autocomplete="off" value="${name ?? (plan?.name || FIRST_PROJECT())}" ${saving && "readonly"}></label>
        <p class="start-plan" role="status">${message || (fits ? amount(plan) : plan && t("Add a sentence or a list under the heading."))}</p>
        <button type="button" class="link" data-act="start-retry" ${!retry && "hidden"}>${t("Try again")}</button>
        <button type="submit" class="btn big primary" ${(saving || !fits) && "disabled"}>${t("Put it on the map")}</button></form>
      <p class="start-links">${link("new-project", t("Start blank"))} ${possible ? link("start-ai", t("Connect my AI instead")) : connect && !account && link("page", t("Connect my AI instead"), integrations)}</p>
      ${!possible && html`<p class="start-note">${unreachable ? html`${t("Couldn’t check your connections.")} ${link("start-check", t("Try again"))}` : connect ? t("Astwerk found neither Claude nor ChatGPT on this computer. Pasting always works.") : t("ChatGPT and Claude cannot reach this Astwerk directly yet. Pasting always works.")}</p>`}`;
  },
  say: ({ ai: { name, canCreate } }) => html`<h2>${t("Now tell {name}", { name })}</h2>${canCreate
    ? html`<p>${t("Start a new chat there. When something is worth keeping, write:")}</p>${example(t("Create an Astwerk project for our work and save the key points of this conversation."))}
      <p class="start-wait" role="status">${t("Listening for {name}. It shows up here by itself.", { name })}</p><p class="start-links">${link("start-paste", t("Paste an answer instead"))}</p>`
    : html`<p>${t("This connection can use shared projects. Ask in your chat which ones it can see.")}</p>${example(t("Which Astwerk projects can you see?"))}
      <p class="start-links">${link("page", t("Change access"), integrations)} ${link("start-paste", t("Paste an answer instead"))}</p>`}`,
  done({ ai, possible, entry }) {
    const list = own(), tasks = list.filter(({ kind }) => kind === "task").length, entries = list.filter((each) => !isTopic(each)).length - tasks;
    return html`<h2>${t("There it is")}</h2>
      <p>${amount({ branches: list.filter((each) => isTopic(each) && !each.parent).length, entries, tasks })}.${byApp(entry) && ` ${t("Saved by {name}", { name: entry.origin.slice(0, -6) })}.`} ${t("Open a branch to read on, or drag things where they make sense to you.")}</p>
      ${ai && html`<p>${t("Next time, start your chat with:")}</p>${example(t("Open the Astwerk project “{name}” and continue where we left off.", { name: S.data.project.name }))}`}
      <div class="row-btns"><button type="button" class="btn big primary" data-act="start-done">${t("Look around")}</button>${!ai && possible && html`<button type="button" class="btn big" data-act="start-ai">${t("Connect my AI")}</button>`}</div>`;
  },
};
/** How far this person is, drawn as a branch that grows a node per step. */
const strand = (at) => html`<svg class="start-strand" viewBox="0 0 104 18" aria-hidden="true"><path d="M7 10C22 3 36 15 52 8S82 5 97 9"/>${[[7, 10], [52, 8], [97, 9]].map(([x, y], k) => html`<circle cx="${x}" cy="${y}" r="${k === at ? 5 : 4}" class="${k < at || at === 2 ? "past" : k === at && "now"}"/>`)}</svg>`;

function show() {
  if (publicView) return;
  if (!state) {
    const status = decide();
    if (status) save({ status, known: S.projects.map(({ id }) => id) });
    return;
  }
  const active = state.status === "active" && S.view === "tree" && (!!S.data || !S.projects.length);
  sheet.hidden = !active;
  sheet.setAttribute("aria-label", t("Getting started"));
  document.body.classList.toggle("starting", active);
  if (!active) return;
  if (connectionsAvailable && !connect && !unreachable) { check(); if (!sheet.childElementCount) draw(sheet, html`<p class="start-note" role="status">${t("Checking connections…")}</p>`); return; }
  const entry = first(), ai = connected(), waits = appIn("wartet"), way = ways(), { activeElement } = document, inside = sheet.contains(activeElement);
  const step = chosen === "paste" ? "paste" : entry && chosen !== "ai" ? "done" : ai ? (entry ? "done" : "say") : waits ? "wait" : way.possible && (chosen === "ai" || state.ai !== "later") ? "ai" : "paste";
  draw(sheet, html`<header>${strand({ ai: 0, done: 2 }[step] ?? 1)}<button type="button" class="link" data-act="start-skip">${step === "done" ? t("Close") : t("Not now")}</button></header>
    <div class="start-body fresh" data-key="${step}" data-step="${step}">${STEPS[step]({ ...way, ai, waits, entry })}</div>`);
  // The next step begins where the last one was left.
  if (inside && !activeElement.isConnected) $("#start-text, .start-body button, .start-body pre", sheet)?.focus();
}

// ── The pasted answer ───────────────────────────────────────

let reading, asked = 0;
function tell(message, patch) { Object.assign(draft, { message, retry: false }, patch); show(); }
async function read() {
  const mine = ++asked;
  try {
    const plan = await api("POST", "/api/projects/from-answer", { text: draft.text, dry: true });
    if (mine === asked) tell("", { plan });
  } catch (error) { if (mine === asked) tell(error.message, { retry: retryable(error) }); }
}
sheet.addEventListener("input", ({ target }) => {
  if (target.id === "start-name") draft.name = target.value;
  if (target.id !== "start-text") return;
  chosen = "paste";
  asked++;
  clearTimeout(reading);
  if (!target.value.trim()) return tell("", { text: target.value, plan: null, name: null });
  tell(t("Checking …"), { text: target.value, plan: null });
  reading = setTimeout(read, 250);
});
// Copied from the page of a chat, headings and lists arrive as formatting.
sheet.addEventListener("paste", (e) => {
  const field = e.target, text = field.id === "start-text" && answerFrom(e.clipboardData);
  if (!text) return;
  e.preventDefault();
  field.setRangeText(text, field.selectionStart, field.selectionEnd, "end");
  field.dispatchEvent(new Event("input", { bubbles: true }));
});
sheet.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (draft.saving || !(draft.plan?.entries || draft.plan?.tasks)) return;
  const name = $("#start-name").value.trim() || FIRST_PROJECT();
  tell(t("Creating project…"), { saving: true });
  try {
    const { id } = await createOnce("POST", "/api/projects/from-answer", { text: draft.text, name, origin: t("Pasted from a chat") });
    chosen = null;
    tell("", { text: "", name: null, plan: null, saving: false });
    try { await go("tree", null, id); } catch { return toast(t("The project could not be loaded"), "error", { label: t("Try again"), run: guard(() => go("tree", null, id)) }); }
    progress();
    $("[data-act=start-done]", sheet)?.focus();
  } catch (error) { tell(error.message, { saving: false }); }
});

// ── What happens meanwhile ──────────────────────────────────

/** A project the AI just created opens by itself while nothing is stored yet. */
let looking = false;
async function follow() {
  const waits = () => !sheet.hidden && !document.hidden && !$("#dialog").open && !draft.text && !draft.saving;
  if (looking || !waits() || !connected() || first()) return;
  looking = true;
  try {
    const known = new Set(state.known ?? S.projects.map(({ id }) => id)), fresh = (await api("GET", "/api/projects")).find(({ id }) => !known.has(id));
    if (fresh && waits()) await (S.data ? go("tree", null, fresh.id) : sync());
  } catch { /* the next look */ } finally { looking = false; }
}
setInterval(follow, 2000);
setInterval(() => { if (!sheet.hidden && !document.hidden && !unreachable && !connected()) check(); }, 3000);
// A connection shows without a reload, also when it happened in another window or in the app itself.
document.addEventListener("astwerk:connections", check);
addEventListener("focus", () => { if (!sheet.hidden) { check(); follow(); } });

/** An online account keeps its first steps as tasks of its first project; the server ticks off what has happened. */
const progress = guard(async () => {
  const { id, setup, archived } = S.data?.project ?? {};
  if (account && setup && !archived && (await api("POST", "/api/connect/progress", {})).changed && S.data?.project.id === id) await reload();
});
if (account) addEventListener("focus", progress);
const goToStep = guard(async (step) => {
  if (publicView) return location.assign(beginAt(step));
  if (step === "test" && connectionsAvailable) return go("integrations");
  if (step === "account") return go("settings");
  // The sheet lies beside the map, not inside a room.
  if (S.view !== "tree" || $(".stage[data-room]")) { await go("tree"); ACTIONS.zone({ dataset: { key: "map" } }); }
  chosen = step === "project" && !connected() ? "paste" : "ai";
  save({ status: "active" });
});
let greeted = null;
function renderSheet() {
  if (account && S.data) {
    if (S.data.project.setup && greeted !== S.data.project.id) { greeted = S.data.project.id; progress(); }
    // What somebody wanted when they signed up is offered once.
    const next = sessionStorage.getItem("astwerk:next");
    sessionStorage.removeItem("astwerk:next");
    if (next && !["tasks", "account"].includes(next)) queueMicrotask(() => goToStep(next));
  }
  show();
}
export { renderSheet as render };
/** Somebody created a project by hand: they are on their way. */
export const begun = () => { if (state?.status === "active") save({ status: "done" }); };

function finish() {
  save({ status: "done" });
  if (narrow.matches) render();
  $("#stage")?.focus({ preventScroll: true });
}
Object.assign(ACTIONS, {
  "setup-step": (el) => goToStep(el.dataset.step), "start-check": check, "start-done": finish,
  "start-skip": () => { finish(); toast(t("You can reopen the introduction under Help.")); },
  "start-retry": () => { tell(t("Checking …")); read(); },
  "start-later": () => { chosen = null; save({ ai: "later" }); },
  "start-ai": () => { chosen = "ai"; save({ ai: null }); check(); },
  // Only programs of the terminal and editors are left here: Claude and ChatGPT have a button of their own.
  "start-app": guard(async () => (await import("../settings/connect.js")).openApps("local")),
  "start-paste": () => { chosen = "paste"; show(); $("#start-text")?.focus(); },
  "start-restart": guard(() => restart()),
});

/** Reopen the guide even when a pending or live connection already exists. */
export async function restart(step = null) {
  $("#dialog").close();
  if (S.view !== "tree") await go("tree");
  if (S.view !== "tree") return;
  if (S.open !== null) await closeEditor();
  document.body.classList.remove("immersive", "side-open");
  if ($("#stage")) ACTIONS["map-home"]();
  chosen = step;
  save({ status: "active", ai: null, known: S.projects.map(({ id }) => id), restart: S.data && { project: S.data.project.id, last: S.data.items.reduce((last, { id }) => Math.max(last, id), 0) } });
  if (narrow.matches) render();
  await check();
  $(chosen === "paste" ? "#start-text" : "[data-act=start-skip]", sheet)?.focus({ preventScroll: true });
}
