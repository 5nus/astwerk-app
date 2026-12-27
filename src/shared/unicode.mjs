// A text import replaces the original. Only decode unambiguous Unicode.
// The caller supplies the error in the language and format of its interface.
export function decodeImport(bytes) {
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le" : bytes[0] === 254 && bytes[1] === 255 ? "utf-16be" : "utf-8";
  let decoded;
  try { decoded = new TextDecoder(encoding, { fatal: true }).decode(bytes); } catch { return null; }
  return decoded.includes("\0") ? null : decoded;
}

/** Titles may be shorter than the source. Never leave part of a grapheme
 * behind (surrogate pairs, accents, joined emoji). Limits count UTF-16. */
const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export function prefix(text, limit) {
  return text.length <= limit ? text : text.slice(0, characters.segment(text).containing(limit).index);
}
