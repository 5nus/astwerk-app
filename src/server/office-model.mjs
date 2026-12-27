// What Word documents, presentations and tables have in common when they are
// shown: windows of long content, runs of formatted text, and the rule that
// nothing outside the file is ever followed.
import { isDeepStrictEqual } from "node:util";

const POINT = 12_700;
/** The pictures of a document: its own media folder and its thumbnail. */
export const MEDIA = /^(word|ppt|xl)\/media\/[^/\\]{1,200}$|^docProps\/thumbnail\.(jpeg|jpg|png)$/;
/** Only links to web pages and mail addresses leave a document. */
export const outward = (address) => (/^(https?:|mailto:)/i.test(address ?? "") ? address : null);
/** Lengths in Office files as points. */
export const points = (length) => (length === null || length === undefined || length === "" || Number.isNaN(Number(length)) ? null : Math.round((Number(length) / POINT) * 100) / 100);

/** The part of a long content a request asks for. */
export const windowOf = ({ offset, limit } = {}, usual, most) => ({ offset: Math.max(0, Math.floor(Number(offset) || 0)), limit: Math.min(most, Math.max(1, Math.floor(Number(limit) || usual))) });
export const after = (end, count) => (end < count ? end : null);

/** Adds text to a list of runs. Programs cut text anywhere, so what looks the same becomes one run. */
export function append(runs, text, format) {
  if (!text) return;
  const { text: before, ...last } = runs.at(-1) ?? {};
  if (before !== undefined && isDeepStrictEqual(last, format)) runs.at(-1).text += text;
  else runs.push({ text, ...format });
}
export const wordsOf = (paragraphs = []) => paragraphs.map(({ runs }) => runs.map(({ text = "" }) => text).join("")).join("\n");

/** Title, author and dates a file states about itself. */
export function propertiesOf(office) {
  const core = office.xml("docProps/core.xml", { local: true });
  return Object.fromEntries(["title", "subject", "creator", "lastModifiedBy", "created", "modified"].map((name) => [name, core?.first(name)?.text.trim()]).filter(([, value]) => value));
}
