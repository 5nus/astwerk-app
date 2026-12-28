// Literal excerpts in the journal and the review queue. Never parse markup
// in a diff. The surrounding punctuation can be part of the change itself.
import { excerpt, html, t } from "../core.js";
import { editSpans } from "./journal-model.js";

function mark({ removed, added, shared }) {
  return shared ?? html`${removed && html`<del><span class="vh">${t("Previously")}&nbsp;</span>${removed}</del>`}${removed && added && " "}${added && html`<ins><span class="vh">${t("Now:")}&nbsp;</span>${added}</ins>`}`;
}
function difference({ leading, removed, added, trailing }) {
  if (!(removed + added).trim()) return t("Spacing or line breaks changed.");
  return html`${leading}${editSpans(removed, added).map(mark)}${trailing}`;
}
export function changeText({ preview, summaryPreview, excerpt: after, previousExcerpt: before, fields = [], op }) {
  const arrived = ["created", "restored"].includes(op);
  const summary = summaryPreview && html`<span class="change-text"><b>${t("Summary")}</b> · ${arrived ? summaryPreview.added : difference(summaryPreview)}</span>`;
  if (preview) return html`<span class="change-text">${difference(preview)}</span>${summary}`;
  if (summary) return summary;
  if (fields.includes("body") && before === after) return html`<span class="change-text">${t("The change is outside the excerpt.")}</span>`;
  if (!arrived && !fields.includes("body")) return "";
  const sample = excerpt(after || before, 140);
  return sample && html`<span class="change-text">${sample}</span>`;
}
