// References in texts: [[#12]] an entry, [[#12#Heading]] a section of it, and
// with a leading ! its text shown in place. Entry numbers hold across projects.

import { codeSpans, mapLines, quotedFences } from "./markdown-fences.mjs";

const MENTION = /(!?)\[\[([^\[\]\r\n]+)\]\]/g;
const TARGET = /^#([1-9]\d{0,15})(?:#(.+))?$/;
/** Calls `replace(id, title, position, raw, { embed, section })` for every reference outside of code; undefined keeps it. */
export function mapMentions(body, replace) {
  if (!body?.includes("[[")) return body;
  const fenced = quotedFences();
  return mapLines(body, (line, start) => {
    if (fenced(line) || !line.includes("[[")) return line;
    const spans = codeSpans(line);
    let code = spans.next().value;
    return line.replace(MENTION, (raw, bang, title, at) => {
      while (code && code[1] <= at) code = spans.next().value;
      if (code && code[0] <= at) return raw;
      let slashes = 0;
      while (line[at - 1 - slashes] === "\\") slashes++;
      if (slashes % 2 && !bang) return raw;
      // An escaped exclamation mark leaves an ordinary link next to it.
      const escaped = slashes % 2 && bang;
      const [, number, section] = TARGET.exec(title) ?? [], id = Number(number);
      if (!number && title.length > 500) return raw;
      const written = escaped ? raw.slice(1) : raw;
      const replacement = replace(Number.isSafeInteger(id) ? id : null, title, start + at + (escaped ? 1 : 0), written,
        { embed: !!bang && !escaped, section: section?.trim() || null });
      return (escaped ? "!" : "") + (replacement ?? written);
    });
  });
}
export function mentions(body) {
  const ids = new Set();
  mapMentions(body, (id) => { if (id) ids.add(id); });
  return ids;
}
export const backlinks = (items, id) => items.filter((item) => item.id !== id && item.body.includes(`[[#${id}`) && mentions(item.body).has(id));
export const mentionOf = (id, { embed = false, section = null } = {}) => `${embed ? "!" : ""}[[#${id}${section ? `#${section}` : ""}]]`;

/** Points references at new numbers. In another database an unknown number means a different entry, so it is marked as missing. */
export const remapMentions = (body, ids, sameDatabase = false) => mapMentions(body, (id, _title, _at, _raw, form) =>
  !id ? undefined : ids.has(id) ? mentionOf(ids.get(id), form) : sameDatabase ? undefined : `[[fehlender Verweis #${id}]]`);
