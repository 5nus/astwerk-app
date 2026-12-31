// Quoting a passage of a PDF, for the server and the browser: the form of a
// text in which it is searched, and the note a passage is kept in. Such a note
// is an ordinary entry. It names the file by its checksum, which stays the
// same through export and import, where the ids of entries change:
//
//   > quoted text
//
//   comment
//
//   [report.pdf, S. 3](astwerk:pdf/<sha256>#page=3)

export const MAX_QUOTE = 2000;
// Hyphens at the end of a line and soft ones would hide a word from its search.
const JOINT = "(?<=\\p{L})[-\\u00ad][ \\t]*\\n(?=\\p{Ll})|\\u00ad";
const JOINTS = new RegExp(JOINT, "gu"), PARTS = new RegExp(`(${JOINT})|(\\s+)|[^]`, "gu");

/** The text without ligatures and hyphenation, with single spaces. */
export const searchable = (text) => String(text).normalize("NFKC").replace(JOINTS, "").replace(/\s+/g, " ").trim();
export const folded = (text) => text.toLocaleLowerCase("de");

/** The same form with the place each of its signs has in the original: text[n] stands at from[n] to to[n]. */
export function positioned(original) {
  const place = [], from = [], to = [];
  let even = "", text = "", gap = null;
  for (const { 0: sign, index } of String(original).matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
    const plain = sign.normalize("NFKC");
    even += plain;
    for (let n = 0; n < plain.length; n++) place.push([index, index + sign.length]);
  }
  const keep = (sign, at) => { text += sign; from.push(place[at][0]); to.push(place[at][1]); };
  for (const { 0: part, 1: joint, 2: space, index } of even.matchAll(PARTS)) {
    if (joint) continue;
    if (space) { gap ??= index; continue; }
    if (gap !== null && text) keep(" ", gap);
    gap = null;
    for (let n = 0; n < part.length; n++) keep(part[n], index + n);
  }
  return { text, from, to };
}

/** Every place of `quote` in the original text, as [start, end). */
export function* placesOf(original, quote) {
  const wanted = folded(searchable(quote));
  if (!wanted) return;
  const { text, from, to } = positioned(original), lower = folded(text);
  for (let at = lower.indexOf(wanted); at >= 0; at = lower.indexOf(wanted, at + wanted.length)) yield [from[at], to[Math.min(to.length, at + wanted.length) - 1]];
}
export const findQuote = (original, quote) => placesOf(original, quote).next().value ?? null;

const escaped = (text) => text.replace(/[\\`*_[\]~|]/g, "\\$&").replace(/^(\d+)(?=[.)]\s)/, "$1\\").replace(/^(?=[#>+-])/, "\\");
const unescaped = (text) => text.replace(/\\([\\`*_{}[\]()#+\-.!|~<>])/g, "$1");

// Optional Markdown link titles carry the highlighter settings. Old links
// still work. Coordinates are ten-thousandths of a page, independent of zoom.
const REFERENCE = /\[(?:\\.|[^\\[\]\n])*\]\(astwerk:pdf\/([a-f0-9]{64})#page=([1-9]\d{0,4})(?: "mark:(gold|mint|sky|rose|none)(?::(\d{1,9})|:box(\d{1,5},\d{1,5},\d{1,5},\d{1,5}))?")?\)/g;

function settings(color, at, box) {
  if (!color) return {};
  if (box) {
    const [x, y, w, h] = box.split(",").map(Number);
    if (w && h && x + w <= 10000 && y + h <= 10000) return { color, rect: [x, y, w, h] };
  }
  return at ? { color, at: Number(at) } : { color };
}

// A stored offset disambiguates repeated words. Check it against the text
// before using it, since extraction may change on a different reader.
export function locate(text, { quote, at = 0 }) {
  if (at) {
    const match = findQuote(text.slice(at), quote);
    if (match?.[0] === 0) return [at, at + match[1]];
  }
  return findQuote(text, quote);
}

export function passageBody({ quote = "", comment = "", label, sha, page, color = "mint", at = 0, rect = null }) {
  const words = searchable(quote).slice(0, MAX_QUOTE);
  const position = rect ? `:box${rect.join(",")}` : at ? `:${at}` : "";
  const title = position || color !== "mint" ? ` "mark:${color}${position}"` : "";
  return [words && `> ${escaped(words)}`, comment.trim(), `[${escaped(`${label}, S. ${page}`)}](astwerk:pdf/${sha}#page=${page}${title})`].filter(Boolean).join("\n\n");
}

/** Every passage a text refers to, with the quote above its reference and what was written between them. */
export function passagesOf(body) {
  const text = String(body ?? "").replace(/\r\n?/g, "\n");
  let done = 0;
  return Array.from(text.matchAll(REFERENCE), ({ 0: reference, 1: sha, 2: page, 3: color, 4: at, 5: box, index }) => {
    const lines = text.slice(done, index).split("\n"), quoted = (line) => line.startsWith(">"), end = lines.findLastIndex(quoted) + 1, start = lines.slice(0, end).findLastIndex((line) => !quoted(line)) + 1;
    done = index + reference.length;
    return { sha, page: Number(page), ...settings(color, at, box), quote: unescaped(lines.slice(start, end).map((line) => line.replace(/^>\s?/, "")).join("\n")).trim(), comment: lines.slice(end).join("\n").trim() };
  });
}
