// The project review: an AI holds the vision against the state of the project
// and answers with an assessment and suggestions, and the person decides about
// those. The whiteboard shows open suggestions and the skills as rooms.
import { S, api, draw, html, item, msg, t, tc } from "../core.js";
import { assistantPart, command, line, said, when } from "./companion.js";
import { button, count, fold, joined } from "./state.js";

const KINDS = { gap: msg("Missing goal"), obsolete: msg("Outdated task"), conflict: msg("Conflict"), next: msg("Next step") };
const STATES = { accept: msg("Accepted"), reject: msg("Rejected"), later: msg("Deferred"), open: msg("Proposal") };
const waiting = ({ status }) => status === "open" || status === "later";
const stamp = ({ actor, at, revision, auto }) => joined(actor, when(at), `R${revision}${auto ? `· ${t("Automatically")}` : ""}`);
const evidence = ({ id, title, item_revision }) => (item(id) ? button("open", `${title} · R${item_revision}`, { id }, "link") : html`<span>${t("{title} (No longer available)", { title })}</span>`);

function proposal(own) {
  const { id, status, category, action, goal, reason, benefit, uncertainty, stale } = own, task = own.task && item(own.task), sources = own.evidence.filter((entry) => entry.id !== task?.id);
  return html`<article class="pr-proposal" data-key="${id}">
    <small>${joined(t(STATES[status]), KINDS[category] ? t(KINDS[category]) : tc("feature", "Open question"), stamp(own))}</small><h3>${action}</h3>
    ${said(t("Goal"), goal)}<p>${reason}</p>${said(t("Benefits"), benefit)}${said(t("Unresolved"), uncertainty)}
    ${(sources.length > 0 || !task) && line(t("Supporting evidence"), " ", sources.length ? sources.map(evidence) : t("Project vision"))}${task && line(t("Task"), " ", evidence(task))}
    ${waiting(own) && [stale && html`<p><b>${t("The project has changed. Review this suggestion again before accepting it.")}</b></p>`,
      line(!stale && command("accept", task ? t("Accept · Keep the task") : t("Accept as task"), id, true), status === "open" && command("later", t("Defer"), id), command("reject", t("Discard"), id))]}</article>`;
}
function report({ last, stale, suggestions }) {
  const decided = suggestions.filter((own) => !waiting(own));
  return html`<h2>${t("Last review")}</h2><small>${joined(stamp(last), last.provider, last.history ? t("with activity") : t("Without history access"))}</small>
    ${stale && html`<p><b>${t("The project has changed since the last review.")}</b></p>`}<p>${last.focus}</p><p>${last.assessment}</p>
    ${suggestions.filter(waiting).map(proposal)}${decided.length > 0 && fold("decisions", t("Final decisions"), decided.map(proposal), "pr-section")}`;
}

const REQUESTS = { waiting: msg("Waiting"), running: msg("Running"), done: msg("Completed"), failed: msg("Failed"), cancelled: msg("Cancelled"), expired: msg("Expired") };
const VIA = { copy: msg("Copied prompt"), companion: msg("Companion"), automatic: msg("Automatic") };
const history = (requests) => fold("history", html`${t("Request history")}${count(requests.length)}`, html`<ol class="pr-history">${requests.map(({ id, state, at, via, actor, model, focus, assessment, suggestions, reason }) => html`<li data-key="${id}">
  <small>${joined(t(REQUESTS[state]), when(at), t(VIA[via]), actor, model)}</small><p>${focus}</p>${assessment && html`<p>${assessment}</p><small>${t("Suggestions: {n}", { n: suggestions })}</small>`}${reason && html`<small>${reason}</small>`}</li>`)}</ol>`, "pr-section");

export function reviewPanel() {
  const { review = {} } = S.data, { last, requests = [] } = review;
  return html`<div class="pr-panel">${assistantPart(review)}<section class="pr-report">${last && report(review)}${requests.length > 0 && history(requests)}</section></div>`;
}

// ── Rooms on the whiteboard ─────────────────────────────────

const room = (el, title, content) => draw(el, html`<div class="pr-area"><h2>${title}</h2>${content}</div>`);
/** The skills with their whole text, asked for again whenever the room is new. */
let skills = null;
const asked = new WeakSet();
async function skillRoom(el) {
  const show = () => room(el, "Skills", skills.map(({ name, delivery, origin, description, body }) =>
    fold(`skill:${name}`, joined(name, delivery === "review" ? t("during project review") : origin === "native" ? t("native") : t("on request")), html`<p>${description}</p><pre>${body}</pre>`)));
  if (skills) show(); else draw(el, html`${t("Loading skills…")}`);
  if (asked.has(el)) return;
  asked.add(el);
  try { skills = await api("GET", "/api/workspace/skills?full=1"); show(); } catch (error) { asked.delete(el); if (!skills) draw(el, html`${error.message}`); }
}
/** Fills the room "suggestions" or "skills"; called again it brings the room up to date. */
export function reviewRoom(el, key) {
  if (key === "skills") return skillRoom(el);
  const open = S.data.review?.suggestions.filter(waiting) ?? [];
  room(el, t("Suggestions"), open.length ? open.map(proposal) : html`<p>${t("No open suggestions.")}</p>${button("cc-section", t("Request a project review"), { section: "review" })}`);
}
