// A Markdown note as Obsidian writes it: properties on top, then the text.
// Astwerk's own fields travel as properties named `astwerk_…`. Properties it
// has no field for stay, word for word, in a fenced block at the end of the
// text and return to the top on export.
import { hash } from "node:crypto";
import { mergeBibliography } from "./bibliography.mjs";
import { CERTAINTY, KNOWN_KINDS, KNOWN_RELATIONS, hadStatus, settled } from "./former-kinds.mjs";
import { normalizeMetadata } from "./metadata.mjs";
import { prefix } from "./values.mjs";
import { STATUS } from "../shared/vocabulary.mjs";

const BLOCK = "obsidian-eigenschaften";
/** Obsidian hides `%% … %%`; everything from here on is written by the export and removed by the import. */
export const bodyHash = body => hash("sha256", body).slice(0, 16);
export const APPENDIX = "%% astwerk: ab hier vom Export ergänzt %%";

function scalar(raw) {
  const value = raw.trim(), [quote] = value;
  if (quote !== '"' && quote !== "'") return value.replace(/(?<!\s)\s+#.*$/s, "");
  if (quote === '"') try { return JSON.parse(value); } catch { /* read as written */ }
  const inner = value.slice(1, value.endsWith(quote) ? -1 : undefined);
  return quote === "'" ? inner.replace(/''/g, "'") : inner;
}
const inlineList = (raw) => (raw.trim().slice(1, -1).match(/(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^,"'])+/g) ?? []).map(scalar).filter((value) => value !== "");

/**
 * { properties, unreadable, blocks, body, hasFrontmatter }. Reads what Obsidian
 * writes: `key: value`, quoted texts and lists. Nested maps and multi-line
 * texts are named in `unreadable` instead of being guessed. `blocks` holds the
 * raw lines of each property.
 */
export function parseNote(text) {
  const raw = String(text ?? "").replace(/^\uFEFF/, "");
  // The text of a note this app exported is kept byte for byte, CRLF included.
  const own = /^---\n(?:(?!---)[^\n]*\n)*?astwerk_id:/.test(raw);
  const source = own ? raw : raw.replace(/\r\n?/g, "\n");
  const match = /^---\n((?:(?!---(?:\n|$))[^\n]*\n)*)---(?:\n|$)/.exec(source);
  const properties = Object.create(null), unreadable = [], blocks = [];
  // An opening rule followed by ordinary Markdown is not a property block.
  if (!match || !/^[^\s:#-][^:\n]*:(?:\s|$)/.test(match[1].replace(/^\n+/, "")) ||
      match[1].split("\n").some((line) => line && !/^(?:[ \t#]|-\s|[^\s:#-][^:]*:(?:\s|$))/.test(line))) return { properties, unreadable, blocks, body: source, hasFrontmatter: false };
  let list = null, skipping = false;
  for (const line of match[1].split("\n").filter((each) => each.trim())) {
    if (/^[^\s#-]/.test(line)) blocks.push({ key: line.split(":")[0].trim().replace(/^(["'])(.*)\1$/, "$2"), lines: [line] });
    else blocks.at(-1)?.lines.push(line);
    if (/^\s*#/.test(line) || (skipping && /^\s/.test(line))) continue;
    skipping = false;
    const point = (list ? /^\s*-\s*(.*)$/ : /^(?!)/).exec(line);
    if (point) { if (scalar(point[1]) !== "") list.push(scalar(point[1])); continue; }
    list = null;
    const [, key, value = ""] = /^([^\s:#][^:]*?):(?:\s+(.*))?$/s.exec(line) ?? [], stated = value.trim();
    if (key !== undefined && !stated) properties[key] = list = [];
    else if (key === undefined || /^[|>{&*!]/.test(stated)) { unreadable.push(line); skipping = true; }
    else properties[key] = /^\[.*\]$/.test(stated) ? inlineList(stated) : scalar(stated);
  }
  return { properties, unreadable, blocks, body: source.slice(match[0].length), hasFrontmatter: true };
}

/** Properties as YAML, empty ones left out, and below them `more` lines as they are. */
export function frontmatter(properties, more = []) {
  const yaml = (value) => (typeof value === "string" ? JSON.stringify(value) : String(value));
  const lines = Object.entries(properties).flatMap(([key, value]) => (value === null || value === undefined || value.length === 0 && Array.isArray(value) ? []
    : Array.isArray(value) ? [`${key}:`, ...value.map((each) => `  - ${yaml(each)}`)] : [`${key}: ${yaml(value)}`]));
  return ["---", ...lines, ...more, "---", ""].join("\n");
}

export const validUrl = (url) => typeof url === "string" && url.length <= 2000 && /^https?:\/\/\S+$/i.test(url);
const FIELDS = new Set(["id", "kind", "status", "file", "file_sha256", "filename", "origin", "review", "position", "certainty", "successor",
  "bibliography", "metadata", "body", "appendix", ...KNOWN_RELATIONS].map(key => "astwerk_" + key));
/** Properties without a field here. `created` and `updated` are ours in notes an export wrote, but only above `astwerk_body`, its last line. */
export function foreignBlocks({ properties, blocks }, kind = properties.astwerk_kind, details = noteDetails(properties, kind)) {
  const exported = properties.astwerk_id !== undefined || properties.astwerk_kind !== undefined, last = blocks.findIndex(({ key }) => key === "astwerk_body");
  const counts = new Map();
  for (const { key } of blocks) counts.set(key, (counts.get(key) ?? 0) + 1);
  const handled = key => {
    const value = properties[key];
    if (value === undefined) return false;
    switch (key) {
      case "astwerk_metadata": return !!details.metadata;
      case "astwerk_bibliography": return !!details.bibliography;
      case "astwerk_certainty": return !!details.certainty;
      case "astwerk_successor": return details.certainty === "outdated" && titlesIn(value).length === 1;
      case "astwerk_kind": return KNOWN_KINDS.includes(value);
      case "astwerk_status": return hadStatus(kind) && STATUS.includes(value);
      case "astwerk_origin": return typeof value === "string" && value.length <= 200;
      case "astwerk_review": return value === "true" || value === "false";
      case "astwerk_body": case "astwerk_appendix": return typeof value === "string" && /^[a-f0-9]{16}$/.test(value);
      case "astwerk_id": case "astwerk_position": return typeof value === "string" && /^\d{1,15}$/.test(value);
      default: return FIELDS.has(key);
    }
  };
  return blocks.filter(({ key, lines }, at) => counts.get(key) > 1 ||
    (lines.length > 1 && (!Array.isArray(properties[key]) || lines.some(line => /^\s*#/.test(line)))) || !(handled(key) ||
    (key === "title" && typeof properties.title === "string" && properties.title.trim()) || (key === "url" && validUrl(properties.url))
    || (exported && (key === "created" || key === "updated") && (last < 0 || at < last))));
}
export function withProperties(body, blocks) {
  if (!blocks.length) return body;
  const yaml = blocks.flatMap(({ lines }) => lines).join("\n");
  const fence = "`".repeat(yaml.matchAll(/`+/g).reduce((max, [ticks]) => Math.max(max, ticks.length + 1), 3));
  return `${body}${body ? "\n\n" : ""}${fence}yaml ${BLOCK}\n${yaml}\n${fence}`;
}
/** Takes that block off again; only one at the very end counts. */
export function splitProperties(text) {
  const open = [...text.matchAll(new RegExp(`(?:^|\\n\\n)(\`{3,})yaml ${BLOCK}\\n`, "g"))].at(-1);
  const rest = open && text.slice(open.index + open[0].length);
  return rest?.endsWith(`\n${open[1]}`) ? { body: text.slice(0, open.index), lines: rest.slice(0, -open[1].length - 1).split("\n") } : { body: text, lines: [] };
}
export const stripAppendix = (body) => { const at = body.lastIndexOf(`\n\n${APPENDIX}\n`); return at < 0 ? body : body.slice(0, at); };

const readable = (read) => { try { return read() ?? undefined; } catch { return undefined; } };
/** Literature data and details a note carries as properties, and how certain an earlier version called it. */
export function noteDetails(properties, kind) {
  const certainty = ["finding", "decision"].includes(kind) && CERTAINTY.includes(properties.astwerk_certainty) ? properties.astwerk_certainty : undefined;
  return { bibliography: readable(() => mergeBibliography(null, JSON.parse(properties.astwerk_bibliography))),
    metadata: readable(() => normalizeMetadata(JSON.parse(properties.astwerk_metadata))), ...(certainty && { certainty }) };
}
export const headingOf = (body) => /^#\s+(.+)$/m.exec(body)?.[1].trim();
/** A literal divider in an ordinary note is part of the text. */
export function noteBody({ properties, body }) {
  if (!properties.astwerk_id || !/^[a-f0-9]{16}$/.test(properties.astwerk_body)) return body;
  const before = stripAppendix(body);
  if (before === body) return body;
  const suffix = body.slice(before.length + APPENDIX.length + 3);
  if (properties.astwerk_appendix !== undefined) return bodyHash(suffix) === properties.astwerk_appendix ? before : body;
  // Older exports have only a body hash. Remove their attachment and
  // reference lists only when the text and the entire list still match.
  if (properties.astwerk_body !== bodyHash(splitProperties(before).body)) return body;
  const lines = suffix.split("\n");
  if (/^!?\[\[Anhänge\/[^\[\]\n]+\]\]$/.test(lines[0])) {
    lines.shift();
    if (lines[0] === "") lines.shift();
  }
  return !suffix || lines.every(line => /^- #\d+: \[\[[^\[\]\n]+\]\]$/.test(line)) ? before : body;
}

/** The titles that `[[file]]`, `[[file#heading]]` and `[[file|title]]` name. */
const titlesIn = (links = []) => [links].flat().flatMap((text) => Array.from(String(text).matchAll(/\[\[([^[\]|#^\n]+)(?:[#^][^[\]|\n]*)?(?:\|([^\]\n]+))?\]\]/g), ([, file, title]) => (title ?? file.split("/").at(-1)).trim())).filter(Boolean);
/** The entry a single Markdown note becomes. Preserve the original value
 * of a title property when a short or user-chosen title takes its place. */
export function noteFields(text, fileName, selected, { preserveBody = false } = {}) {
  const note = parseNote(text), { properties } = note;
  const kind = KNOWN_KINDS.includes(properties.astwerk_kind) ? properties.astwerk_kind : "document";
  const stated = typeof properties.title === "string" && properties.title.trim();
  const title = prefix(stated || headingOf(note.body) || String(fileName ?? "Notiz").replace(/\.\w+$/, ""), 500) || "Ohne Titel";
  let body = noteBody(note);
  if (stated && (selected ?? title) !== stated && !body.includes(stated)) body = [stated, body].filter(Boolean).join("\n\n");
  const { certainty, ...details } = noteDetails(properties, kind), status = hadStatus(kind) && STATUS.includes(properties.astwerk_status) ? properties.astwerk_status : undefined;
  // An earlier version may have named other notes here. They do not come along, so the text says what they are called.
  const [successor] = certainty === "outdated" ? titlesIn(properties.astwerk_successor) : [], against = titlesIn(properties.astwerk_contradicts), others = new Set([...(successor ? [successor] : []), ...against]);
  const { items: [entry], notes } = settled({ items: [{ id: 0, title, body: withProperties(body, foreignBlocks(note, kind, { ...details, certainty })), kind, certainty, status, successor, metadata: details.metadata }, ...Array.from(others, (name) => ({ id: name, kind: "note", title: name, body: "" }))],
    links: [...new Set(against)].map((name) => ({ from: 0, to: name, relation: "contradicts" })) }, { byTitle: true, preserveBody });
  return { title, body: entry.body, kind: entry.kind, status: entry.status ?? undefined, url: validUrl(properties.url) ? properties.url : undefined, ...details, ...(entry.metadata && { metadata: entry.metadata }), ...(notes?.length && { notes }) };
}
