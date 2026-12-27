// Literature data of an entry: one object with CSL-JSON field names. Title and
// address belong to the entry itself, so no second copy can drift apart. A
// field nobody stated is absent; nothing here fills one in.
import { UserError } from "./errors.mjs";
import { isObject, text as checkedText } from "./values.mjs";

export const MAX_BIBLIOGRAPHY = 100_000;
const NAMES = new Set(["author", "editor", "translator", "container-author", "collection-editor", "composer", "contributor", "director", "interviewer", "recipient", "reviewed-author", "illustrator", "original-author"]);
const DATES = new Set(["issued", "accessed", "original-date", "event-date", "submitted", "available-date"]);
const NAME_PARTS = ["family", "given", "literal", "suffix", "dropping-particle", "non-dropping-particle", "comma-suffix", "static-ordering", "parse-names"];
const SCALARS = new Set(["id", "citation-key", "title-short", "container-title", "collection-title", "publisher", "publisher-place", "edition", "volume", "issue", "number", "collection-number", "number-of-pages", "page", "ISBN", "ISSN", "language", "keyword", "note", "genre"]);
const NAME_FLAGS = new Set(["comma-suffix", "static-ordering", "parse-names"]);
const NEVER = new Set(["title", "URL", "__proto__", "constructor", "prototype"]);
const isWeb = (value) => typeof value === "string" && /^\s*https?:\/\//i.test(value);
const trimmed = value => typeof value === "string" ? value.trim() : "";
const invalid = () => new UserError("Ungültige Angaben zur Quelle.");
const tooLarge = () => new UserError("Die Angaben zur Quelle sind zu umfangreich.");

// Validate nested CSL data before cloning it or using any of it to build
// names, links or dates. The serialized object has its own final limit.
function checkSource(value, depth = 0, budget = { left: 2 * MAX_BIBLIOGRAPHY }) {
  if (typeof value === "string") {
    if (value.length > MAX_BIBLIOGRAPHY || (budget.left -= value.length) < 0) throw tooLarge();
    checkedText(value, "Text", MAX_BIBLIOGRAPHY);
  } else if (value && typeof value === "object") {
    if (depth > 64 || (Array.isArray(value) && value.length > MAX_BIBLIOGRAPHY)) throw tooLarge();
    for (const key of Object.keys(value)) {
      if ((budget.left -= key.length + 1) < 0) throw tooLarge();
      checkedText(key, "Text", MAX_BIBLIOGRAPHY);
      checkSource(value[key], depth + 1, budget);
    }
  } else if (typeof value === "number" && !Number.isFinite(value)) throw invalid();
}
const isPlain = (value) => ["number", "boolean"].includes(typeof value);

/** "Family, Given" is taken apart; anything else stays as written rather than being guessed apart. */
function nameOf(value) {
  if (typeof value === "string") {
    const text = trimmed(value), parts = text.split(",").map((part) => part.trim()).filter(Boolean);
    return !text ? null : parts.length === 2 ? { family: parts[0], given: parts[1] } : { literal: text };
  }
  if (!isObject(value)) throw invalid();
  const name = {};
  for (const part of NAME_PARTS) {
    if (value[part] != null && typeof value[part] !== "string" && !(NAME_FLAGS.has(part) && typeof value[part] === "boolean")) throw invalid();
    const given = isPlain(value[part]) ? value[part] : trimmed(value[part]);
    if (given !== "") name[part] = given;
  }
  if (!name.family && !name.literal && !name.given) throw invalid();
  return name;
}
function namesOf(value) {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(";") : [value];
  const names = list.map(nameOf).filter(Boolean);
  return names.length ? names : null;
}

function dateOf(value) {
  if (Number.isSafeInteger(value)) return { "date-parts": [[value]] };
  if (typeof value === "string") {
    const text = trimmed(value);
    const [year, month, day] = /^(\d{4})(?:[-/](\d{1,2})(?:[-/](\d{1,2}))?)?(?:[T ].*)?$/.exec(text)?.slice(1).map((part) => part && Number(part)) ?? [];
    const within = (part, max) => part === undefined || (part >= 1 && part <= max);
    if (year !== undefined && within(month, 12) && within(day, 31)) return { "date-parts": [[year, month, day].filter((part) => part !== undefined)] };
    return text ? { literal: text } : null;
  }
  if (!isObject(value)) throw invalid();
  const date = {};
  if (Array.isArray(value["date-parts"])) {
    if (value["date-parts"].length > 2) throw invalid();
    const range = value["date-parts"].map(parts => {
      if (!Array.isArray(parts) || parts.length > 3) throw invalid();
      return parts.map(part => {
        if (typeof part === "string" && /^-?\d+$/.test(part)) part = Number(part);
        if (!Number.isSafeInteger(part)) throw invalid();
        return part;
      });
    }).filter(parts => parts.length);
    if (range.length) date["date-parts"] = range;
  } else if (value["date-parts"] !== undefined) throw invalid();
  for (const key of ["raw", "literal", "season", "circa"]) {
    if (value[key] != null && typeof value[key] !== "string" && !isPlain(value[key])) throw invalid();
    const given = isPlain(value[key]) ? value[key] : trimmed(value[key]);
    if (given !== "") date[key] = given;
  }
  return date["date-parts"] || date.raw || date.literal ? date : null;
}

export const doiOf = (value) => {
  const text = trimmed(value).replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, "");
  return /^10\.\d{4,9}\/\S+$/.test(text) ? text : null;
};
export const doiUrl = (doi) => `https://doi.org/${encodeURI(doi)}`;
export function doiFromUrl(url) {
  const path = /^https?:\/\/(?:dx\.)?doi\.org\/(10\..+)$/i.exec(url ?? "")?.[1];
  try { return path ? doiOf(decodeURIComponent(path)) : null; } catch { return doiOf(path); }
}

function fieldOf(key, value) {
  if (value === null || value === undefined) return null;
  if (SCALARS.has(key) && typeof value !== "string" && !Number.isFinite(value)) throw invalid();
  if (["DOI", "type", "abstract"].includes(key) && typeof value !== "string") throw invalid();
  if (NAMES.has(key)) return namesOf(value);
  if (DATES.has(key)) return dateOf(value);
  if (key === "DOI") return doiOf(value) ?? (trimmed(value) || null);
  if (key === "type") {
    const type = trimmed(value);
    if (type.length > 60) throw invalid();
    if (type && !/^[a-z][a-z0-9_-]*$/.test(type)) throw new UserError(`Unbekannter Publikationstyp: ${type}`);
    return type || null;
  }
  if (typeof value === "string") return trimmed(value) || null;
  if (typeof value === "boolean" || Number.isFinite(value)) return value;
  // Structured values of other CSL fields stay as they came.
  return typeof value === "object" ? structuredClone(value) : null;
}

/** Each key of `patch` replaces that field, null or an empty value removes it; a null patch removes everything. Returns null when nothing is left. */
export function mergeBibliography(current, patch) {
  if (patch === null) return null;
  if (patch === undefined) return current ?? null;
  if (!isObject(patch)) throw new UserError("Angaben zur Quelle müssen ein Objekt mit CSL-JSON-Feldern sein.");
  checkSource(patch);
  const merged = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    // An address the entry cannot hold ("www.…", ftp) stays with the literature data.
    const elsewhere = key === "URL" && (value === null || (typeof value === "string" && !isWeb(value)));
    if (NEVER.has(key) && !elsewhere) {
      if (key === "title" || key === "URL") throw new UserError(`„${key}“ gehört zum Eintrag selbst, nicht zu den Angaben zur Quelle.`);
      throw invalid();
    }
    if (key.length > 60) throw new UserError("Unbekanntes Feld in den Angaben zur Quelle.");
    const next = fieldOf(key, value);
    if (next === null) delete merged[key];
    else merged[key] = next;
  }
  if (!Object.keys(merged).length) return null;
  if (JSON.stringify(merged).length > MAX_BIBLIOGRAPHY) throw tooLarge();
  return merged;
}

export const sourceEntries = (items) => items.filter((entry) => entry.kind === "source" || entry.bibliography);

/** One record succeeds as a whole. A failed field must not silently disappear. */
export function fromCsl(record) {
  if (!isObject(record)) throw invalid();
  const { title, URL, ...fields } = record;
  const heading = checkedText(title ?? "", "Titel", 500).trim() || "Ohne Titel";
  const link = checkedText(URL ?? "", "URL", 2000).trim(), web = /^https?:\/\/\S+$/i.test(link) ? link : null;
  if (link && !web) fields.URL = link;
  const bibliography = mergeBibliography(null, fields), doi = doiOf(bibliography?.DOI);
  return { title: heading, url: web ?? (doi ? doiUrl(doi) : null), abstract: trimmed(record.abstract), bibliography };
}

const ascii = (text) => text.replace(/ß/g, "ss").replace(/[äöü]/gi, (letter) => `${{ ä: "a", ö: "o", ü: "u" }[letter.toLowerCase()]}e`)
  .normalize("NFKD").replace(/[^A-Za-z0-9]/g, "").toLowerCase();
export const yearOf = (date) => Number(date?.["date-parts"]?.[0]?.[0] ?? /\b(1[5-9]|20)\d\d\b/.exec(date?.raw ?? date?.literal ?? "")?.[0]) || null;

/** A key to cite by, from author and year; a lone word of the title says too little. */
export function citationKey(record) {
  const lead = record.author?.[0] ?? record.editor?.[0];
  const name = ascii(lead?.family ?? lead?.literal ?? "") || ascii(String(record.title).split(/\s+/).find((word) => word.length > 3) ?? "");
  const year = yearOf(record.issued) ?? "";
  return name && (lead || year) ? `${name}${year}` : null;
}
/** Gives every key once. The next suffix is kept per key, so thousands of works of one year do not search all earlier ones. */
export function uniqueKeys(suffix) {
  const taken = new Set(), next = new Map();
  return (base) => {
    let key = base, n = next.get(base) ?? 0;
    while (taken.has(key)) key = base + suffix(n++);
    if (n) next.set(base, n);
    taken.add(key);
    return key;
  };
}

/** Entries as CSL-JSON records with ids that are unique within the list. */
export function toCsl(items) {
  const unique = uniqueKeys((n) => `-${n + 2}`);
  return items.map((entry) => {
    const { bibliography } = entry;
    const record = { id: null, type: bibliography?.type ?? "document", title: entry.title, ...bibliography };
    const stated = !record.DOI && doiFromUrl(entry.url);
    if (stated) record.DOI = stated;
    // A doi.org address that only repeats the DOI is left out.
    const doi = doiOf(record.DOI);
    if (entry.url && !(doi && entry.url === doiUrl(doi))) record.URL = entry.url;
    record.id = unique(String(bibliography?.["citation-key"] ?? bibliography?.id ?? citationKey(record) ?? `astwerk-${entry.id}`));
    return record;
  });
}
