// Literature lists as BibTeX, read and written.
import { MAX_BIBLIOGRAPHY, citationKey, toCsl, uniqueKeys, yearOf } from "./bibliography.mjs";
import { UserError } from "./errors.mjs";

const MAX_RECORDS = 2000, MAX_EXPANDED = 10_000_000;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const validKey = (key) => typeof key === "string" && /^[^\s,{}()="#%\\]{1,200}$/.test(key);

// ── Writing ─────────────────────────────────────────────────

const TYPE = {
  "article-journal": "article", "article-magazine": "article", "article-newspaper": "article", article: "article", book: "book", chapter: "incollection",
  "paper-conference": "inproceedings", thesis: "phdthesis", report: "techreport", manuscript: "unpublished", webpage: "online",
};
const ESCAPE = { "\\": "\\textbackslash{}", "~": "\\textasciitilde{}", "^": "\\textasciicircum{}" };
const escape = (value) => String(value).replace(/[\\{}&%$#_~^]/g, (sign) => ESCAPE[sign] ?? `\\${sign}`);
/** Addresses and identifiers stay as they are; reserve braces, spaces and command delimiters. */
const verbatim = (value) => String(value).replace(/[{}\s\\]/g, encodeURIComponent);

// Preserve grouping only inside a bounded subset of inline math. Unknown
// commands, TeX character escapes and unbalanced groups stay literal.
const formulas = /((?<!\\)\$[^$\r\n]{1,512}\$)/g;
const mathToken = /[a-zA-Z0-9+ =.\-_^/*,()[\]{}]|\\(?:alpha|beta|gamma|delta|epsilon|theta|lambda|mu|pi|sigma|phi|omega|frac|sqrt|sum|prod|int|times|pm|cdot|leq|geq)(?![A-Za-z])/y;
function simpleMath(value) {
  if (value.includes("^^")) return false;
  let depth = 0;
  for (let at = 1; at < value.length - 1;) {
    mathToken.lastIndex = at;
    if (!mathToken.test(value)) return false;
    if (value[at] === "{" && ++depth > 16) return false;
    if (value[at] === "}" && --depth < 0) return false;
    at = mathToken.lastIndex;
  }
  return !depth;
}
function writeTitle(value) {
  return String(value).split(formulas).map((part, i) => i % 2 && simpleMath(part) ? part
    : escape(part).replace(/\b[A-Za-z][A-Za-z0-9]*[A-Z][A-Za-z0-9]*\b/g, "{$&}")).join("");
}

function writeName(name) {
  const given = [name.given, name["dropping-particle"]].filter(Boolean).join(" ");
  const family = [name["non-dropping-particle"], name.family].filter(Boolean).join(" ");
  if (name.literal || !family) return `{${escape(name.literal || given)}}`;
  return [family, name.suffix, given].filter(Boolean).map(escape).join(", ");
}
const writeDate = (date) => date?.["date-parts"]?.[0]?.map((part, index) => String(part).padStart(index ? 2 : 4, "0")).join("-") ?? date?.raw ?? date?.literal ?? "";

/** The entries from `offset` on; all of them count for the keys, so pages fit together. */
export function toBibtex(items, offset = 0) {
  const unique = uniqueKeys((n) => String.fromCharCode(98 + (n % 25)) + (n >= 25 ? n : ""));
  return toCsl(items).map((record, index) => {
    let type = (Object.hasOwn(TYPE, record.type) && TYPE[record.type]) || "misc";
    if (type === "phdthesis" && /master/i.test(record.genre ?? "")) type = "mastersthesis";
    const key = unique([record["citation-key"], record.id].find((each) => validKey(each) && !each.includes("://")) ?? citationKey(record) ?? `astwerk${items[index].id}`);
    if (index < offset) return null;
    const lines = [];
    const raw = (name, value) => lines.push(`  ${name} = ${value}`);
    const add = (name, value, encode = escape) => { if ((value ?? "") !== "") raw(name, `{${encode(value)}}`); };
    for (const role of ["author", "editor", "translator"]) if (record[role]) raw(role, `{${record[role].map(writeName).join(" and ")}}`);
    add("title", record.title, writeTitle);
    add("shorttitle", record["title-short"]);
    add(type === "article" || type === "online" ? "journal" : "booktitle", record["container-title"]);
    add("series", record["collection-title"]);
    add("year", yearOf(record.issued) ?? writeDate(record.issued));
    const parts = record.issued?.["date-parts"]?.[0] ?? [];
    if (MONTHS[parts[1] - 1]) raw("month", MONTHS[parts[1] - 1]);
    // Classic BibTeX stops at the month; BibLaTeX and Zotero read the day from `date`.
    if (parts.length === 3) add("date", writeDate(record.issued));
    add(type === "techreport" ? "institution" : type.endsWith("thesis") ? "school" : "publisher", record.publisher);
    add("address", record["publisher-place"]);
    add("edition", record.edition);
    add("volume", record.volume);
    add("number", record.issue ?? record.number ?? record["collection-number"]);
    add("pagetotal", record["number-of-pages"]);
    if (record.page !== undefined) add("pages", String(record.page).replace(/(\d)\s*[-–]+\s*(\d)/g, "$1--$2"));
    add("doi", record.DOI, verbatim);
    add("isbn", record.ISBN);
    add("issn", record.ISSN);
    add("url", record.URL, verbatim);
    if (record.accessed) add("urldate", writeDate(record.accessed));
    add("language", record.language);
    add("keywords", record.keyword);
    add("abstract", record.abstract);
    add("note", record.note);
    return `@${type}{${key},\n${lines.join(",\n")}\n}\n`;
  }).slice(offset).join("\n");
}

// ── Reading ─────────────────────────────────────────────────

const ACCENT = { '"': "\u0308", "'": "\u0301", "`": "\u0300", "^": "\u0302", "~": "\u0303", "=": "\u0304", ".": "\u0307", c: "\u0327", v: "\u030c", u: "\u0306", H: "\u030b", r: "\u030a", k: "\u0328" };
const SYMBOL = { ss: "ß", o: "ø", O: "Ø", l: "ł", L: "Ł", ae: "æ", AE: "Æ", oe: "œ", OE: "Œ", aa: "å", AA: "Å", i: "ı", textbackslash: "\\", textasciitilde: "~", textasciicircum: "^", textendash: "–", textemdash: "—" };
const SYMBOLS = new RegExp(`\\\\(${Object.keys(SYMBOL).sort((a, b) => b.length - a.length).join("|")})(?![A-Za-z])(?:\\{\\}|\\s)?`, "g");

/** LaTeX markup as plain text; `lines` keeps line breaks (abstracts, notes). */
export function unlatex(value, { lines = false } = {}) {
  const held = [];
  // Signs meant literally must survive the removal of braces and ties.
  const hold = (sign) => `\0${held.push(sign) - 1}\0`;
  const accent = (_, mark, braced, bare) => `${braced ?? bare}${ACCENT[mark]}`.normalize("NFC");
  return String(value)
    .replace(formulas, value => simpleMath(value) ? hold(value) : value)
    .replace(/\\([&%$#_{}])/g, (_, sign) => hold(sign))
    .replace(/\\([`'^"~=.])\s*(?:\{\\?([A-Za-z])\}|\\?([A-Za-z]))/g, accent)
    .replace(/\\([cvuHrk])(?:\s*\{\\?([A-Za-z])\}|\s+([A-Za-z]))/g, accent)
    .replace(SYMBOLS, (_, symbol) => hold(SYMBOL[symbol]))
    .replace(/\\(?:emph|textit|textbf|textsc|texttt|mbox|url)\s*(?=\{)/g, "")
    .replace(/---/g, "—").replace(/--/g, "–").replace(/(?<!\\)~/g, "\u00a0").replace(/[{}]/g, "")
    .replace(/\0(\d+)\0/g, (_, index) => held[index])
    .replace(lines ? /[ \t]+/g : /[ \t\r\n]+/g, " ").replace(/ ?\r?\n ?/g, "\n").trim();
}

/** The entries of a file: [{ type, key, fields: { name: raw value } }]. */
function scan(source) {
  const strings = new Map(MONTHS.map((month, index) => [month, String(index + 1)])), entries = [];
  let at = 0, expanded = 0;
  // Every pattern is tried at the current place only.
  const take = (pattern) => { pattern.lastIndex = at; const match = pattern.exec(source); if (match) at = pattern.lastIndex; return match; };
  const braced = (open, close) => {
    const start = ++at;
    for (let depth = 1; at < source.length; at++) {
      if (source[at] === "\\") at++;
      else if (source[at] === open) depth++;
      else if (source[at] === close && !--depth) return source.slice(start, at++);
    }
    throw new UserError("BibTeX-Datei ist unvollständig (Klammer nicht geschlossen).");
  };
  const quoted = () => {
    const start = ++at;
    for (let depth = 0; at < source.length && (depth || source[at] !== '"'); at++) {
      if (source[at] === "\\") at++;
      else depth += { "{": 1, "}": -1 }[source[at]] ?? 0;
    }
    return source.slice(start, at++);
  };
  const readValue = () => {
    let value = "";
    do {
      take(/\s*/y);
      if (source[at] === "{") value += braced("{", "}");
      else if (source[at] === '"') value += quoted();
      else { const [word] = take(/[^\s,#{}()"=]{0,200}/y); value += strings.get(word.toLowerCase()) ?? word; }
      if (value.length > MAX_BIBLIOGRAPHY || expanded + value.length > MAX_EXPANDED) throw new UserError("Die aufgelösten BibTeX-Angaben sind zu umfangreich.");
    } while (take(/\s*#/y));
    expanded += value.length;
    return value;
  };
  while ((at = source.indexOf("@", at)) >= 0) {
    const head = take(/@\s*([A-Za-z]+)\s*([{(])/y);
    if (!head) { at++; continue; }
    const type = head[1].toLowerCase(), close = head[2] === "{" ? "}" : ")";
    if (type === "comment" || type === "preamble") { at--; braced(head[2], close); continue; }
    const key = type === "string" ? "" : take(/\s*([^,\s{}()]*)\s*,/y)?.[1] ?? "";
    const fields = new Map();
    for (;;) {
      take(/[\s,]*/y);
      if (source[at] === close) { at++; break; }
      const field = take(/([^\s=,{}()"]+)\s*=/y);
      if (!field) throw new UserError(`BibTeX-Eintrag „${key || type}“ ist nicht lesbar.`);
      const name = field[1].toLowerCase();
      if (fields.has(name)) throw new UserError(`BibTeX-Eintrag „${key || type}“ ist nicht lesbar.`);
      fields.set(name, readValue());
    }
    if (type === "string") for (const [name, value] of fields) strings.set(name, value);
    else if (entries.push({ type, key, fields: Object.assign(Object.create(null), Object.fromEntries(fields)) }) > MAX_RECORDS) throw new UserError(`Höchstens ${MAX_RECORDS} Einträge je BibTeX-Datei.`);
  }
  return entries;
}

/** Splits at the separator outside of braces. */
function split(value, separator) {
  const parts = [];
  let depth = 0, from = 0;
  for (const match of value.matchAll(new RegExp(`[{}]|${separator}`, "g"))) {
    if (match[0] === "{") depth++;
    else if (match[0] === "}") depth--;
    else if (!depth) { parts.push(value.slice(from, match.index)); from = match.index + match[0].length; }
  }
  return [...parts, value.slice(from)];
}
/** One pair of braces around the whole name marks an institution. */
function isGroup(text) {
  if (!text.startsWith("{") || !text.endsWith("}")) return false;
  let depth = 0;
  return !Array.from(text.slice(0, -1)).some((sign) => (sign === "{" ? (depth++, false) : sign === "}" && !--depth));
}
function readName(raw) {
  const text = raw.trim();
  if (!text) return null;
  const parts = split(text, ",").map((part) => part.trim());
  const words = parts.length > 1 ? [] : split(text, "\\s+").filter(Boolean);
  if (isGroup(text) || words.length === 1) return { literal: unlatex(text) };
  let [family, suffix, given] = parts.length > 2 ? parts : [parts[0], "", parts[1]];
  if (words.length) {
    const particle = words.findIndex((word, index) => index > 0 && index < words.length - 1 && /^[a-zäöü]/.test(word));
    const start = particle < 0 ? words.length - 1 : particle;
    family = words.slice(start).join(" ");
    given = words.slice(0, start).join(" ");
  }
  const [, particle, rest = family] = /^((?:[a-zäöü]+\s+)+)(.+)$/.exec(family) ?? [];
  const name = { family: unlatex(rest), ...(particle && { "non-dropping-particle": particle.trim() }), ...(given && { given: unlatex(given) }), ...(suffix && { suffix: unlatex(suffix) }) };
  return name.family ? name : null;
}

const CSL_TYPE = {
  article: "article-journal", book: "book", booklet: "pamphlet", inbook: "chapter", incollection: "chapter", inproceedings: "paper-conference", conference: "paper-conference", proceedings: "book",
  phdthesis: "thesis", mastersthesis: "thesis", thesis: "thesis", techreport: "report", report: "report", online: "webpage", electronic: "webpage", www: "webpage", unpublished: "manuscript",
};
const SAME = {
  journal: "container-title", journaltitle: "container-title", booktitle: "container-title", series: "collection-title", publisher: "publisher", institution: "publisher", school: "publisher",
  organization: "publisher", address: "publisher-place", location: "publisher-place", edition: "edition", volume: "volume", isbn: "ISBN", issn: "ISSN", language: "language", keywords: "keyword",
  note: "note", genre: "genre", shorttitle: "title-short", pagetotal: "number-of-pages",
};
const LANGUAGE = { german: "de", ngerman: "de", austrian: "de-AT", swissgerman: "de-CH", english: "en", american: "en-US", british: "en-GB", french: "fr", italian: "it", spanish: "es", dutch: "nl" };
const lookup = (table, key) => (Object.hasOwn(table, key) ? table[key] : undefined);

function toRecord({ type, key, fields }) {
  const record = {}, plain = (name, options) => unlatex(fields[name], options);
  if (lookup(CSL_TYPE, type)) record.type = CSL_TYPE[type];
  if (type === "mastersthesis") record.genre = "Master's thesis";
  if (validKey(key)) record["citation-key"] = key;
  for (const name of Object.keys(fields)) if (lookup(SAME, name)) record[SAME[name]] = plain(name, { lines: name === "note" });
  if (!record.language && fields.langid) record.language = lookup(LANGUAGE, plain("langid").toLowerCase()) ?? plain("langid");
  if (fields.titleaddon && !record["container-title"] && record.type === "webpage") record["container-title"] = plain("titleaddon");
  if (fields.type && ["thesis", "report"].includes(record.type)) record.genre = plain("type");
  for (const role of ["author", "editor", "translator"]) if (fields[role]) record[role] = split(fields[role].replace(/\s+/g, " "), "\\s+and\\s+").filter(name => name.trim().toLowerCase() !== "others").map(readName).filter(Boolean);
  if (fields.title) record.title = plain("title") + (fields.subtitle ? `: ${plain("subtitle")}` : "");
  if (fields.date) record.issued = plain("date");
  else if (fields.year) {
    const year = plain("year"), named = unlatex(fields.month ?? "");
    const month = Number(named) || MONTHS.indexOf(named.slice(0, 3).toLowerCase()) + 1;
    record.issued = /^\d{4}$/.test(year) ? { "date-parts": [[Number(year), ...(month ? [month] : [])]] } : { literal: year };
  }
  // For books and their parts, `number` counts within the series.
  if (fields.number) record[type === "article" ? "issue" : fields.series && ["book", "chapter"].includes(record.type) ? "collection-number" : "number"] = plain("number");
  else if (fields.issue) record.issue = plain("issue");
  if (fields.pages) record.page = plain("pages").replace(/–/g, "-");
  // Identifiers are no prose: "--" must not become a dash.
  if (fields.doi) record.DOI = fields.doi.replace(/\\([&%#_])/g, "$1").replace(/[{}]/g, "").trim();
  const url = fields.url ?? /\\url\{([^}]*)\}/.exec(fields.howpublished ?? "")?.[1];
  if (url) record.URL = url.replace(/^\\url\{|\}$/g, "").replace(/\\([%&#_])/g, "$1").trim();
  if (fields.urldate) record.accessed = plain("urldate");
  if (fields.abstract) record.abstract = plain("abstract", { lines: true });
  return record;
}

/** A .bib file as CSL-JSON records. Fields without a counterpart, such as local file paths, are left out. */
export function parseBibtex(text) {
  const entries = scan(String(text).replace(/^\uFEFF/, ""));
  const byKey = new Map(), resolved = new Set();
  for (const entry of entries) byKey.set(entry.key, byKey.has(entry.key) ? null : entry);
  let remaining = MAX_EXPANDED;
  for (const entry of entries) {
    const chain = [], visiting = new Set();
    let current = entry;
    while (current.fields.crossref !== undefined && !resolved.has(current)) {
      const parent = byKey.get(current.fields.crossref.trim());
      if (!parent || visiting.has(parent)) throw new UserError("BibTeX-crossref fehlt, ist mehrdeutig oder bildet einen Kreis.");
      visiting.add(current);
      chain.push(current);
      current = parent;
    }
    while (chain.length) {
      const child = chain.pop(), fields = child.fields, parent = current.fields;
      for (const key of ["booktitle", "date", "year", "month", "editor", "volume", "number", "series", "publisher", "address", "location", "isbn", "issn", "edition"]) {
        if (fields[key] !== undefined || (key === "date" && fields.year) || (key === "booktitle" && (fields.journal || fields.journaltitle))) continue;
        if ((key === "location" && fields.address) || (key === "address" && fields.location)) continue;
        const value = parent[key] ?? (key === "booktitle" ? parent.title : undefined);
        if (!value) continue;
        if ((remaining -= value.length) < 0) throw new UserError("Die aufgelösten BibTeX-Angaben sind zu umfangreich.");
        fields[key] = value;
      }
      resolved.add(child);
      current = child;
    }
  }
  return entries.map(toRecord);
}
