// The work of AI apps on a project: what they changed and nobody has looked
// at yet. Development samples are kept separate from the actual work.
import { S, ago, api, excerpt, html, icon, t } from "../core.js";
import { unseen } from "./figures.js";
import { reviewList } from "./review-list.js";
import { count, repaint, slot } from "./state.js";

let wanted = false;
document.addEventListener("change", ({ target }) => { if (target.matches("[data-cc-sample]")) { wanted = target.checked; repaint(); } });

export const part = (id, title, lede, n, body, classes = "") => html`<section class="cc-part ${classes}" aria-labelledby="cc-${id}">
  <header><h3 id="cc-${id}">${title}${n > 0 && count(n)}</h3>${lede && html`<p>${lede}</p>`}</header>${body}</section>`;

function ongoing() {
  const { id, rev } = S.data.project, { value, error } = slot("ongoing", rev, () => api("GET", `/api/projects/${id}/work`));
  if (error) return html`<p class="error-box">${error.message}</p>`;
  if (!value) return "";
  const { items, total } = value;
  const state = ({ stage, expires, handoff, stale }) => expires != null && expires <= Date.now() ? t("Claim expired") : handoff ? t("Handoff pending")
    : stale ? t("Needs rechecking") : stage === "verified" ? t("Verified") : stage === "implemented" ? t("Implemented, awaiting review") : t("In progress");
  const rows = items.map(entry => html`<li data-key="${entry.id}"><button type="button" class="cc-row review-line" data-act="open" data-id="${entry.id}">
    <span class="review-heading"><b>${entry.title}</b><small>${state(entry)} · ${ago(entry.at)}</small></span>
    ${entry.next && html`<span>${t("Next step")} · ${excerpt(entry.next, 180)}</span>`}</button></li>`);
  return part("pending", t("Ongoing work"), total > items.length && t("Showing the {count} most recent assignments.", { count: items.length }), total,
    total ? html`<ul class="cc-rows">${rows}</ul>` : html`<p class="cc-quiet">${t("No tasks are currently assigned to an AI app.")}</p>`, "cc-pending");
}

export function workPart() {
  const { env } = slot("info", 0, () => api("GET", "/api/info")).value ?? {}, offered = !!env && env !== "production", review = unseen(S.data.items);
  const samples = offered && wanted && slot("samples", 0, () => import("./samples.js")).value?.samples();
  return html`<div class="cc-work">
    ${samples && html`<p class="cc-sample-banner" role="note">${icon("sparkle", 15)}<span><b>${t("Sample data.")}</b> ${t("The work states below are invented and only serve design purposes. They do not come from this project.")}</span></p>`}
    ${part("review", t("What your AI changed"), t("Each entry shows its latest AI change. Open an entry to compare versions and mark it as reviewed."), review.length + (samples ? samples.finished : 0), html`${review.length > 0 && reviewList(review)}${samples ? samples.signOff : !review.length && html`<p class="cc-quiet">${t("Nothing is waiting for your review.")}</p>`}`)}
    ${samples ? samples.parts : ongoing()}
    ${offered && html`<label class="cc-sample-toggle"><input type="checkbox" data-cc-sample ${wanted && "checked"}><span>${t("Show sample data for design")} <span class="cc-dim">${t("(development server only)")}</span></span></label>`}</div>`;
}
