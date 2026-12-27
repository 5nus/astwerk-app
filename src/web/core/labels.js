// Kinds, states and relations of entries, and AI apps, in the interface language.
import { msg, t, tc } from "./i18n.js";
import { html } from "./dom.js";
import { icon } from "./icons.js";
import { appLabel } from "../../shared/vocabulary.mjs";

const KINDS = {
  topic: [msg("Topic"), msg("Topics")], note: [msg("Note"), msg("Notes")], document: [msg("Document"), msg("Documents")], source: [msg("Source"), msg("Sources")],
  finding: [msg("Finding"), msg("Findings")], question: [msg("Question"), msg("Questions")], decision: [msg("Decision"), msg("Decisions")], task: [msg("Task"), msg("Tasks")],
};
const OPEN = () => tc("state", "open");
const STATES = {
  task: { open: OPEN, active: () => tc("state", "in progress"), done: () => tc("state", "done") },
  question: { open: OPEN, active: () => tc("state", "being clarified"), done: () => tc("state", "answered") },
  decision: { open: () => tc("state", "proposed"), active: () => tc("state", "under discussion"), done: () => tc("state", "decided") },
};
const RELATED = () => tc("relation", "is related to");
const RELATIONS = {
  relates: [RELATED, RELATED], blocks: [() => tc("relation", "blocks"), () => tc("relation", "is blocked by")],
  supports: [() => tc("relation", "supports"), () => tc("relation", "is supported by")], contradicts: [() => tc("relation", "contradicts"), () => tc("relation", "is contradicted by")],
};

const kindWord = (kind, k) => (KINDS[kind] ? t(KINDS[kind][k]) : kind);
export const kindLabel = (kind) => kindWord(kind, 0);
export const kindPlural = (kind) => kindWord(kind, 1);
export const stateLabel = (kind, status) => STATES[kind]?.[status]?.() ?? status;
export const statusLabel = ({ kind, status }) => (status ? stateLabel(kind, status) : "");
/** `reverse` reads the relation from its target. */
export const relationLabel = (relation, reverse = false) => RELATIONS[relation]?.[Number(reverse)]() ?? relation;

export { appLabel };
/** What is left to do in Claude or ChatGPT once Astwerk has been handed over; `entry`: it stands in the app's configuration instead of an extension. */
export function lastStep({ name, kind, entry, installed, pluginCopy }) {
  if (kind === "plugin") {
    if (pluginCopy === "stale") return t("In ChatGPT Desktop, open Plugins → Personal to reload the plugin list. Then start a new local chat on this computer.");
    if (pluginCopy === "current") return t("The local plugin is up to date. Check that Astwerk is enabled in ChatGPT Desktop and start a new local chat on this computer.");
    return installed ? t("Connect Astwerk in ChatGPT Desktop. If it is already connected or another page opens, open Plugins → Personal first. Start a new local chat on this computer.")
      : t("In ChatGPT Desktop, go to Plugins → Personal, connect Astwerk and start a new local chat on this computer.");
  }
  return entry ? t("Quit {app} completely and open it again.", { app: appLabel({ name }) }) : t("In Claude Desktop, select “Install” and confirm. If Claude asks you to sign in, do that first.");
}

// Ordinary links only. The chat receives neither a local path nor project text.
export const browserChats = () => html`<div class="row-btns browser-chats">${[["ChatGPT", "https://chatgpt.com/"], ["Claude", "https://claude.ai/new"]].map(([app, url]) =>
  html`<a class="btn small" href="${url}" target="_blank" rel="noopener noreferrer">${t("Open {app}", { app })} ${icon("external", 14)}</a>`)}
</div>`;
