// The search field in the header. search.js listens on its permanent slot.
import { $, S, SCOPED, draw, html, icon, t } from "../core.js";

/** In a topic the search starts limited to it; elsewhere it covers the project. */
export const searchScope = () => (S.view === "topic" || SCOPED.includes(S.view) ? S.topic : null);

export const drawField = () => draw($("#search-slot"), html`<div class="search" id="search-box">
  ${icon("search", 16)}<input id="search" type="search" role="combobox" aria-autocomplete="list" placeholder="${searchScope() === null ? t("Search…") : t("Search in this topic …")}" autocomplete="off" spellcheck="false" aria-label="${t("Search in project")}" aria-controls="search-pop" aria-expanded="false"><kbd>${t("Ctrl K")}</kbd>
  <button type="button" class="search-close" data-act="sp-close" aria-label="${t("Close search")}">${icon("x", 18)}</button>
  <div class="search-pop" id="search-pop" hidden></div></div>`);
