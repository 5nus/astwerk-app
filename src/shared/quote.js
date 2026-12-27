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

export function passageBody({ quote = "", comment = "", label, sha, page }) {
  const words = searchable(quote).slice(0, MAX_QUOTE);
  return [words && `> ${escaped(words)}`, comment.trim(), `[${escaped(`${label}, S. ${page}`)}](astwerk:pdf/${sha}#page=${page})`].filter(Boolean).join("\n\n");
}

/** Every passage a text refers to, with the quote above its reference and what was written between them. */
export function passagesOf(body) {
  const text = String(body ?? "").replace(/\r\n?/g, "\n");
  let done = 0;
  return Array.from(text.matchAll(/\[(?:\\.|[^\\[\]\n])*\]\(astwerk:pdf\/([a-f0-9]{64})#page=([1-9]\d{0,4})\)/g), ({ 0: reference, 1: sha, 2: page, index }) => {
    const lines = text.slice(done, index).split("\n"), quoted = (line) => line.startsWith(">"), end = lines.findLastIndex(quoted) + 1, start = lines.slice(0, end).findLastIndex((line) => !quoted(line)) + 1;
    done = index + reference.length;
    return { sha, page: Number(page), quote: unescaped(lines.slice(start, end).map((line) => line.replace(/^>\s?/, "")).join("\n")).trim(), comment: lines.slice(end).join("\n").trim() };
  });
}
