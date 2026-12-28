// A caption is reviewed before saving. Neither a suggestion nor an excerpt
// replaces the text of the document or any notes on the original file.
import { $, ACTIONS, S, actions, api, assistantAvailable, fill, guard, html, item, openDialog, patchEntry, publicView, reload, t } from "../core.js";
import { descriptionOf, isSummary, meaningfulDescription, needsDescription, summaryOf } from "../../shared/descriptions.mjs";
import { flush } from "./drafts.js";

export const question = entry => entry.mime?.startsWith("image/") ? t("What does this image show and how does it relate to the topic?") : t("What is the main point of this document and why is it useful here?");
export function descriptionBlock(entry, library = false) {
  const value = descriptionOf(entry);
  if (!value) return "";
  const missing = needsDescription(value), explicit = value.source === "summary";
  const show = library || explicit;
  if (publicView && (!value.text || !show)) return "";
  const image = entry.mime?.startsWith("image/"), label = image ? t("Description") : t("Summary");
  const action = image ? explicit ? t("Edit description") : t("Add description") : explicit ? t("Edit summary") : t("Add summary");
  const caption = value.source === "excerpt" ? t("From the document") : label;
  return html`<section class="ed-summary ${!publicView && missing && "needed"}" data-key="entry-summary">
    ${value.text && show && html`<p><b>${caption}</b> · ${value.text}</p>`}
    ${!publicView && missing && html`<p>${question(entry)}</p>`}
    ${!publicView && html`<button class="link" type="button" data-act="describe-entry" data-id="${entry.id}">${action}</button>`}</section>`;
}

async function offerAssistant(box, entry, project, revision) {
  if (!assistantAvailable) return;
  const url = `/api/assistant/${project}`;
  const access = await api("GET", url + "/filing").catch(() => null);
  if (!access?.allowed || !box.isConnected) return;
  const image = entry.mime?.startsWith("image/");
  if (image && (["codex", "claude"].includes(access.provider) || !["image/png", "image/jpeg", "image/webp"].includes(entry.mime))) return;
  const model = [access.provider, access.model].filter(Boolean).join(" · ");
  fill(box, html`<p class="hint">${image
    ? t("For a draft, {model} will receive the image, its title and topic, the project vision and working rules. Charges may apply.", { model })
    : t("For a draft, {model} will receive a text excerpt, the title and topic, the project vision and working rules. Charges may apply.", { model })}</p>
    <button class="btn small" type="button">${t("Ask for a draft")}</button><div role="status"></div>`);
  const button = $("button", box), status = $("[role=status]", box);
  button.onclick = async () => {
    button.disabled = true;
    status.textContent = t("Reading the original …");
    try {
      const { suggestion } = await api("POST", url + "/description", { generation: access.generation, expected_revision: revision, item: entry.id, item_revision: entry.item_revision, confirmed: true });
      if (!box.isConnected) return;
      if (!suggestion) { status.textContent = t("There is not enough readable information for a reliable draft.") + " " + question(entry); return; }
      fill(status, html`<p>${suggestion.description}</p>${suggestion.quote && html`<q>${suggestion.quote}</q>`}
        <button type="button" class="link">${t("Use this draft")}</button>`);
      $("button", status).onclick = () => {
        const field = $("#entry-description");
        if (field.value.trim() && !window.confirm(t("Replace the text in the field with this draft?"))) return;
        field.value = suggestion.description;
        field.dispatchEvent(new Event("input", { bubbles: true }));
        field.focus();
      };
    } catch (error) { status.textContent = error.message + " " + question(entry); }
    finally { button.disabled = false; }
  };
}

ACTIONS["describe-entry"] = guard(async ({ dataset: { id } }) => {
  const { project: { id: project }, generation } = S.data;
  await flush();
  if (S.data?.project.id !== project || S.data.generation !== generation) return;
  const entry = item(id);
  if (!entry || !descriptionOf(entry)) return;
  const closed = openDialog(html`<h2>${entry.title}</h2><label class="field"><span>${question(entry)}</span>
    <textarea id="entry-description" maxlength="1000" required autofocus rows="4">${(summaryOf(entry) ?? entry.metadata?.find(isSummary))?.value ?? ""}</textarea></label>
    <div class="summary-assistant"></div>${actions(t("Save"))}`, false, async () => {
    const description = $("#entry-description").value.trim();
    if (!meaningfulDescription(description, entry)) throw new Error(t("Describe the content and its relevance in a short sentence. The title alone is not enough."));
    await patchEntry(entry.id, { description, expected_revision: entry.item_revision });
    await reload();
  });
  await offerAssistant($(".summary-assistant"), entry, project, S.data.project.rev);
  await closed;
});
