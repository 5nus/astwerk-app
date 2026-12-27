// The work of AI apps on a project: what they changed and nobody has looked
// at yet. Who works on which task is not stored so far. A development board
// can show invented samples of it, and every part of them says so.
import { S, ago, api, html, icon, kindIcon, serverText, t } from "../core.js";
import { attention } from "./figures.js";
import { count, facts, repaint, row, slot } from "./state.js";

let wanted = false;
document.addEventListener("change", ({ target }) => { if (target.matches("[data-cc-sample]")) { wanted = target.checked; repaint(); } });

export const part = (id, title, lede, n, body, classes = "") => html`<section class="cc-part ${classes}" aria-labelledby="cc-${id}">
  <header><h3 id="cc-${id}">${title}${n > 0 && count(n)}</h3>${lede && html`<p>${lede}</p>`}</header>${body}</section>`;

export function workPart() {
  const { env } = slot("info", 0, () => api("GET", "/api/info")).value ?? {}, offered = !!env && env !== "production", { review } = attention(S.data.items);
  const samples = offered && wanted && slot("samples", 0, () => import("./samples.js")).value?.samples();
  return html`<div class="cc-work">
    ${samples && html`<p class="cc-sample-banner" role="note">${icon("sparkle", 15)}<span><b>${t("Sample data.")}</b> ${t("The work states below are invented and only serve design purposes. They do not come from this project.")}</span></p>`}
    ${part("review", t("What your AI changed"), t("Open a change to compare the versions and mark it as reviewed."), review.length + (samples ? samples.finished : 0), html`${review.length > 0 && html`<ul class="cc-rows">${review.map((entry) =>
      row(entry, "versions", html`<span class="kicon k-${entry.kind}">${icon(kindIcon(entry), 13)}</span>`, facts(serverText(entry.origin), ago(entry.updated))))}</ul>`}${samples ? samples.signOff : !review.length && html`<p class="cc-quiet">${t("Nothing is waiting for your review.")}</p>`}`)}
    ${samples ? samples.parts : html`<section class="cc-part cc-pending" aria-labelledby="cc-pending"><header><h3 id="cc-pending">${t("Ongoing work")}</h3></header>
      <p>${t("Once Astwerk stores the work state of tasks, this shows which work instance is working on what, where work was interrupted, which handoffs between models are open and what was recorded last.")}</p>
      <p class="cc-dim">${t("This version does not store work states yet. Nothing is shown that is not in the project.")}</p></section>`}
    ${offered && html`<label class="cc-sample-toggle"><input type="checkbox" data-cc-sample ${wanted && "checked"}><span>${t("Show sample data for design")} <span class="cc-dim">${t("(development server only)")}</span></span></label>`}</div>`;
}
