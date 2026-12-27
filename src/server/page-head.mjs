// What a web page says about itself in its head. Pages are often broken and
// may be hostile, so every part of them is looked at a few times at most.
import { decodeXml } from "./xml.mjs";

const SIGNS = new Map(Object.entries({ nbsp: " ", ndash: "–", mdash: "—", hellip: "…", laquo: "«", raquo: "»", bdquo: "„", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", sbquo: "‚", szlig: "ß", euro: "€", copy: "©", reg: "®", trade: "™", middot: "·", bull: "•", deg: "°", shy: "" }));
const ACCENTS = { uml: "\u0308", acute: "\u0301", grave: "\u0300", circ: "\u0302", tilde: "\u0303", cedil: "\u0327", ring: "\u030a", caron: "\u030c" };
const decoded = (text) => decodeXml(text.replace(/&(?:([a-z])(uml|acute|grave|circ|tilde|cedil|ring|caron)|([a-z]+));/gi, (whole, letter, accent, name) => (letter ? (letter + ACCENTS[accent.toLowerCase()]).normalize() : SIGNS.get(name) ?? whole)));

/** A value as people read it, at most `most` signs. */
export function plain(value, most = 2000) {
  let text = decoded(value.slice(0, 20_000));
  // Some pages put formatting into their descriptions. Others are about a tag and only name it.
  if (/<\/|<br|\/>/i.test(text)) text = text.replace(/<[^<>]*>/g, "");
  text = text.replace(/\s+/g, " ").trim();
  return text.length > most ? `${text.slice(0, most - 2).replace(/\s+\S*$/, "")} …` : text || null;
}

/** The HTML of an answer in the character set it names. */
export function decodePage({ headers, body }) {
  const charset = /charset=["']?([\w-]+)/i.exec(headers["content-type"])?.[1] ?? /<meta[^<>]+charset=["']?([\w-]+)/i.exec(body.toString("latin1", 0, 4096))?.[1];
  try { return new TextDecoder(charset).decode(body); } catch { return new TextDecoder().decode(body); }
}

// Outside of quotes a "<" ends the attempt. So no part of a broken page is tried again and again.
const TAG = /<(?:(!--)|(\/?[a-z][\w:-]{0,127}(?![\w:-]))((?:"[^"]*"|'[^']*'|[^"'<>])*)>)/gi, ATTRIBUTE = /(?<![\w:-])([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/g;
const attributesOf = (text) => Object.fromEntries(Array.from(text.matchAll(ATTRIBUTE), ([, name, double, single, bare]) => [name.toLowerCase(), double ?? single ?? bare]));

/** What a page states: its title and language, `all(...names)` the values of the first of these tags it has, `one(most, ...names)` the first of them that says something, `linked(rel)` where its links of that kind lead. */
export function headOf(html) {
  const values = new Map(), links = [], tags = new RegExp(TAG);
  let title = null, lang = null;
  for (let tag; (tag = tags.exec(html));) {
    const [, comment, written, text] = tag, name = written?.toLowerCase();
    if (name === "/head") break;
    if (comment || /^(script|style|title)$/.test(name)) {
      // There are no tags inside. Without an end it goes on to the end of the page.
      const end = new RegExp(comment ? "-->" : `</${name}`, "gi"), start = tags.lastIndex;
      end.lastIndex = comment ? start - 2 : start;
      const close = end.exec(html);
      if (!close) break;
      if (name === "title") title ??= plain(html.slice(start, close.index), 300);
      tags.lastIndex = end.lastIndex;
    } else if (/^(html|meta|link)$/.test(name)) {
      const given = attributesOf(text), key = (given.property ?? given.name ?? given.itemprop)?.toLowerCase();
      if (name === "html") lang ??= /^[\w-]+/.exec(given.lang ?? given["xml:lang"] ?? "")?.[0] ?? null;
      else if (name === "link") links.push(given);
      else if (key && given.content?.trim()) (values.get(key) ?? values.set(key, []).get(key)).push(given.content);
    }
  }
  return {
    title, lang,
    all: (...names) => names.map((name) => values.get(name)).find(Boolean) ?? [],
    one: (most, ...names) => names.flatMap((name) => values.get(name) ?? []).values().map((value) => plain(value, most)).find(Boolean) ?? null,
    linked: (rel) => links.filter((link) => link.href && link.rel?.toLowerCase().split(/\s+/).includes(rel)).map(({ href }) => href),
  };
}
