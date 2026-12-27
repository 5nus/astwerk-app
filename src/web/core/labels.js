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
export const lastStep = ({ name, kind, entry, installed }) => (kind === "plugin" ? (installed ? t("ChatGPT Desktop opens on the Astwerk plugin. Connect it there and start a new chat. If it is already connected there or another page opens, go to Plugins → Personal first.") : t("In ChatGPT Desktop, go to Plugins → Personal, connect Astwerk and start a new chat.")) : entry ? t("Quit {app} completely and open it again.", { app: appLabel({ name }) }) : t("In Claude Desktop, select “Install” and confirm. If Claude asks you to sign in, do that first."));

// Ordinary links only. The chat receives neither a local path nor project text.
export const browserChats = () => html`<div class="row-btns browser-chats">${[["ChatGPT", "https://chatgpt.com/"], ["Claude", "https://claude.ai/new"]].map(([app, url]) =>
  html`<a class="btn small" href="${url}" target="_blank" rel="noopener noreferrer">${t("Open {app}", { app })} ${icon("external", 14)}</a>`)}
</div>`;
