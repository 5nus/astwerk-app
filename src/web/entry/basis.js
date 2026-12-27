// What a composed document rests on, below its text: when it was made, from
// which entries, and which of them changed since. The section itself is plain
// Markdown at the end of the document, so it survives export and other apps.
import { S, date, html, icon, item, kindIcon, t, tc, tn } from "../core.js";
import { basisNow, readBasis } from "../../shared/basis.mjs";

export function basisStrip(i) {
  const basis = !i.file && readBasis(i.body), since = basis?.at ?? i.created;
  if (!basis) return false;
  const now = basisNow(basis, { item, items: S.data.items, since }), changed = now.filter((entry) => entry.changed).length, gone = now.filter(({ missing }) => missing).length;
  const news = [changed > 0 && t("{n} changed since then", { n: changed }), gone > 0 && t("{n} no longer available", { n: gone })].filter(Boolean).join(", ");
  return html`<details class="basis" ${news && "data-news"}><summary>${icon("chevron", 14)}<b>${t("Basis")}</b><span>${tn(now.length, "{n} Entry, as of {date}", "{n} Entries, as of {date}", { date: date(since) })}${news && html` · <em>${news}</em>`}</span></summary>
    <ul>${now.map(({ i: entry, id, title, changed, missing }) => (missing ? html`<li class="gone">${icon("trash", 15)}<span>${title || t("Entry {id}", { id })}</span><em>${t("no longer available")}</em></li>`
      : html`<li><button type="button" data-act="follow" data-id="${entry.id}"><span class="k-${entry.kind}">${icon(kindIcon(entry), 15)}</span><span>${entry.title}</span>${changed && html`<em>${tc("feature", "Modified")}</em>`}</button></li>`))}</ul>
    ${now.length > gone && html`<button type="button" class="btn small" data-act="compose-again" data-id="${i.id}">${icon("refresh", 14)} ${t("Update document…")}</button>`}</details>`;
}
