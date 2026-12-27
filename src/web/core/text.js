// Short forms of texts, dates and addresses.
import { esc, raw } from "./dom.js";
import { formatDate, formatDay, language, t } from "./i18n.js";
import { linkLabels } from "../../shared/markdown-fences.mjs";

export const domain = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };

/** Markdown as one line of plain text: no table rules, list or task marks, link targets or formatting. */
export const plain = (text) => linkLabels(String(text ?? "")
  .replace(/^(?=[ \t:|]*-)[ \t:|-]+$/gm, "")
  .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gm, ""))
  .replace(/!?\[\[#\d[^\[\]\n]*\]\]/g, " ")
  .replace(/\|/g, " ").replace(/[#*_`>~[\]]/g, "").replace(/\s+/g, " ").trim();
export function excerpt(text, length = 160) {
  const line = plain(text);
  return line.length > length ? `${line.slice(0, length).replace(/\s+\S*$/, "")} …` : line;
}

/** The text as markup with every one of the words marked. */
export function highlight(text, words = []) {
  const value = String(text ?? ""), lower = value.toLocaleLowerCase("de"), marks = [];
  for (const word of words ?? []) for (let at = lower.indexOf(word); at >= 0; at = lower.indexOf(word, at + word.length)) marks.push([at, at + word.length]);
  let out = "", done = 0;
  for (const [from, to] of marks.sort((a, b) => a[0] - b[0])) {
    if (from < done) continue;
    out += `${esc(value.slice(done, from))}<mark>${esc(value.slice(from, to))}</mark>`;
    done = to;
  }
  return raw(out + esc(value.slice(done)));
}

export const date = (at) => formatDay(at);
const MINUTE = 60_000;
export function ago(at) {
  const minutes = Math.round((Date.now() - Date.parse(at)) / MINUTE);
  if (minutes < 1) return t("just now");
  if (minutes < 60) return t("{n} min ago", { n: minutes });
  return minutes < 1440 ? t("{n} h ago", { n: Math.round(minutes / 60) }) : formatDate(at, { day: "numeric", month: "short" });
}
/** "Today", "Yesterday", "Jan 12": when something changed, as lists say it. */
export function shortDate(at) {
  const day = new Date(at), today = new Date();
  const days = Math.round((new Date(today.toDateString()) - new Date(day.toDateString())) / (1440 * MINUTE));
  if (days < 2) return days === 1 ? t("Yesterday") : t("Today");
  return formatDate(at, { day: "numeric", month: "short", ...(day.getFullYear() !== today.getFullYear() && { year: "2-digit" }) });
}

/** Names in the order people expect in their language. */
export const byName = (a, b) => a.localeCompare(b, language());
